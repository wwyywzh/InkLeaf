import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  addBookToShelves,
  BOOKS_DIR,
  COVERS_DIR,
  computeBufferSha256,
  findBookByHash,
  insertBookOrGetDuplicate,
  linkExistingKoreaderSyncForBook,
} from "./db";
import { parseEpubMetadata } from "./epub-parser";
import { computeKoreaderPartialMd5FromBuffer } from "./koreader";
import { convertMobiToEpub } from "./mobi-to-epub";
import { parsePdfMetadata, PdfPasswordError } from "./pdf-parser";
import { convertMarkdownToEpub, convertTxtToEpub } from "./text-to-epub";
import { Book, BookFormat } from "./types";

export const MAX_BOOK_BYTES = 200 * 1024 * 1024; // 200 MB

export const SUPPORTED_UPLOAD_EXTENSIONS = [
  ".epub",
  ".pdf",
  ".mobi",
  ".azw3",
  ".azw",
  ".prc",
  ".txt",
  ".md",
  ".markdown",
] as const;

export type DetectedInputFormat = "epub" | "pdf" | "mobi" | "txt" | "md";

export function detectBookInputFormat(params: {
  filename?: string;
  contentType?: string;
  buffer: Buffer;
}): DetectedInputFormat | null {
  const buf = params.buffer;
  // Sniff magic bytes first so mislabeled/octet-stream OPDS downloads (PDF/MOBI) are never misclassified
  if (buf.length >= 5) {
    const head = buf.subarray(0, Math.min(1024, buf.length)).toString("latin1");
    if (head.includes("%PDF-")) return "pdf";
  }
  if (buf.length >= 68) {
    const palmType = buf.subarray(60, 68).toString("ascii");
    if (palmType === "BOOKMOBI" || palmType === "TEXtREAd") return "mobi";
  }

  const ext = path.extname(params.filename || "").toLowerCase();
  const mime = (params.contentType || "").toLowerCase();

  if (ext === ".epub" || mime.includes("epub")) return "epub";
  if (ext === ".pdf" || mime.includes("application/pdf")) return "pdf";
  if (
    ext === ".mobi" ||
    ext === ".azw3" ||
    ext === ".azw" ||
    ext === ".prc" ||
    mime.includes("mobipocket") ||
    mime.includes("amazon.ebook") ||
    mime.includes("application/x-mobi")
  ) {
    return "mobi";
  }
  if (ext === ".md" || ext === ".markdown" || mime.includes("text/markdown")) {
    return "md";
  }
  if (ext === ".txt" || mime.startsWith("text/plain")) {
    return "txt";
  }

  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) {
    return "epub";
  }
  return null;
}

export class BookIngestError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.name = "BookIngestError";
    this.status = status;
    this.code = code;
  }
}

export function classifyIngestError(
  err: unknown,
  fallbackMessage = "上传解析电子书失败"
): { status: number; message: string; code?: string } {
  if (err instanceof PdfPasswordError) {
    return { status: 422, message: err.message, code: err.code };
  }
  if (err instanceof BookIngestError) {
    return { status: err.status, message: err.message, code: err.code };
  }
  const raw = err instanceof Error ? err.message : "";
  const isClientErr =
    raw.includes("仅支持") ||
    raw.includes("不支持") ||
    raw.includes("无效") ||
    raw.includes("损坏") ||
    raw.includes("DRM") ||
    raw.includes("加密") ||
    raw.includes("密码") ||
    raw.includes("为空") ||
    raw.includes("超过上限") ||
    raw.includes("未能从") ||
    raw.includes("不包含可读取");
  if (isClientErr) {
    return { status: 400, message: raw };
  }
  return { status: 500, message: fallbackMessage };
}

export interface IngestBookResult {
  book: Book;
  duplicate: boolean;
  convertedFrom: string | null;
}

/**
 * Unified ingestion pipeline for local uploads and OPDS imports:
 * - EPUB: stored directly
 * - PDF: validated (with optional user password for encrypted PDFs), metadata extracted, stored directly
 * - MOBI / AZW3 / AZW / PRC: converted directly to EPUB (no raw MOBI backup kept)
 */
export async function ingestBookBuffer(input: {
  buffer: Buffer;
  filename: string;
  contentType?: string;
  fallbackTitle?: string;
  fallbackAuthor?: string;
  shelfIds?: string[];
  pdfPassword?: string;
}): Promise<IngestBookResult> {
  const { buffer, filename, contentType } = input;
  const pdfPassword =
    typeof input.pdfPassword === "string" ? input.pdfPassword : "";
  if (buffer.length === 0) {
    throw new BookIngestError("上传的文件为空", 400);
  }

  const detected = detectBookInputFormat({ filename, contentType, buffer });
  if (!detected) {
    throw new BookIngestError(
      "仅支持 .epub、.pdf、.mobi、.azw3、.txt、.md 格式的电子书文件",
      400
    );
  }

  const inputHash = computeBufferSha256(buffer);
  const existingByInput = findBookByHash(inputHash);
  if (existingByInput) {
    const refreshed =
      input.shelfIds && input.shelfIds.length > 0
        ? addBookToShelves(existingByInput.id, input.shelfIds) ?? existingByInput
        : existingByInput;
    return { book: refreshed, duplicate: true, convertedFrom: null };
  }

  const rawExt = path.extname(filename).toLowerCase();
  const strippedBase =
    filename.replace(/\.(epub|pdf|mobi|azw3|azw|prc|txt|md|markdown)$/i, "").trim() ||
    "未命名书籍";
  const fallbackTitle = (input.fallbackTitle || "").trim() || strippedBase;
  const fallbackAuthor = (input.fallbackAuthor || "").trim();

  let writtenBookPath: string | null = null;
  let writtenCoverPath: string | null = null;
  const cleanupWrittenFiles = () => {
    if (writtenBookPath) {
      try {
        if (fs.existsSync(writtenBookPath)) fs.unlinkSync(writtenBookPath);
      } catch {
        // ignore
      }
      writtenBookPath = null;
    }
    if (writtenCoverPath) {
      try {
        if (fs.existsSync(writtenCoverPath)) fs.unlinkSync(writtenCoverPath);
      } catch {
        // ignore
      }
      writtenCoverPath = null;
    }
  };

  try {
    let finalFormat: BookFormat = "epub";
    let finalExt = ".epub";
    let finalBuffer = buffer;
    let convertedFrom: string | null = null;
    let title = fallbackTitle;
    let author = fallbackAuthor || "未知作者";
    let description = "";
    let language = "";
    let series = "";
    let seriesIndex: number | null = null;
    let tags: string[] = [];
    let coverBuffer: Buffer | null = null;
    let coverExt: string | null = null;
    let storedPdfPassword = "";

    if (detected === "mobi") {
      const converted = await convertMobiToEpub(buffer, filename);
      finalBuffer = converted.epubBuffer;
      finalFormat = "epub";
      finalExt = ".epub";
      convertedFrom =
        rawExt === ".azw3" || converted.sourceVariant === "kf8" ? "AZW3/KF8" : "MOBI";

      const meta = await parseEpubMetadata(finalBuffer, fallbackTitle);
      title = meta.title || fallbackTitle;
      author =
        meta.author && meta.author !== "未知作者"
          ? meta.author
          : fallbackAuthor || "未知作者";
      description = meta.description;
      language = meta.language;
      series = meta.series;
      seriesIndex = meta.seriesIndex;
      tags = meta.tags;
      coverBuffer = meta.coverBuffer;
      coverExt = meta.coverExt;
    } else if (detected === "txt" || detected === "md") {
      const converted =
        detected === "md"
          ? await convertMarkdownToEpub(buffer, filename)
          : await convertTxtToEpub(buffer, filename);
      finalBuffer = converted.epubBuffer;
      finalFormat = "epub";
      finalExt = ".epub";
      convertedFrom = detected === "md" ? "Markdown" : "TXT";

      const meta = await parseEpubMetadata(finalBuffer, converted.title || fallbackTitle);
      title = meta.title || converted.title || fallbackTitle;
      author =
        meta.author && meta.author !== "未知作者"
          ? meta.author
          : fallbackAuthor || converted.author || "未知作者";
      description = meta.description;
      language = meta.language || converted.language;
      series = meta.series;
      seriesIndex = meta.seriesIndex;
      tags = meta.tags;
      coverBuffer = meta.coverBuffer;
      coverExt = meta.coverExt;
    } else if (detected === "pdf") {
      const meta = await parsePdfMetadata(buffer, fallbackTitle, pdfPassword);
      finalFormat = "pdf";
      finalExt = ".pdf";
      finalBuffer = buffer;
      title = meta.title || fallbackTitle;
      author =
        meta.author && meta.author !== "未知作者"
          ? meta.author
          : fallbackAuthor || "未知作者";
      description = meta.description;
      language = meta.language;
      storedPdfPassword = pdfPassword;
    } else {
      const meta = await parseEpubMetadata(buffer, fallbackTitle);
      finalFormat = "epub";
      finalExt = ".epub";
      finalBuffer = buffer;
      title = meta.title || fallbackTitle;
      author =
        meta.author && meta.author !== "未知作者"
          ? meta.author
          : fallbackAuthor || "未知作者";
      description = meta.description;
      language = meta.language;
      series = meta.series;
      seriesIndex = meta.seriesIndex;
      tags = meta.tags;
      coverBuffer = meta.coverBuffer;
      coverExt = meta.coverExt;
    }

    if (finalBuffer.length === 0) {
      throw new BookIngestError("电子书内容异常，已中止写入，请重试", 500);
    }

    const id = crypto.randomUUID();
    const storedFilename = `${id}${finalExt}`;
    fs.mkdirSync(BOOKS_DIR, { recursive: true });
    writtenBookPath = path.join(BOOKS_DIR, storedFilename);
    fs.writeFileSync(writtenBookPath, finalBuffer);

    const writtenSize = fs.statSync(writtenBookPath).size;
    if (writtenSize === 0 || writtenSize !== finalBuffer.length) {
      throw new BookIngestError("电子书写入磁盘校验失败，请重试", 500);
    }

    let coverFilename: string | null = null;
    if (coverBuffer && coverExt) {
      fs.mkdirSync(COVERS_DIR, { recursive: true });
      coverFilename = `${id}.${coverExt}`;
      writtenCoverPath = path.join(COVERS_DIR, coverFilename);
      fs.writeFileSync(writtenCoverPath, coverBuffer);
    }

    const koreaderHash = computeKoreaderPartialMd5FromBuffer(finalBuffer);

    const { book, duplicate } = insertBookOrGetDuplicate({
      id,
      title,
      author,
      description,
      language,
      format: finalFormat,
      content_hash: inputHash,
      koreader_hash: koreaderHash,
      file_path: storedFilename,
      cover_path: coverFilename,
      file_size: writtenSize,
      series,
      series_index: seriesIndex,
      tags,
      shelf_ids: input.shelfIds,
      pdf_password: storedPdfPassword,
    });

    if (duplicate) {
      cleanupWrittenFiles();
      return { book, duplicate: true, convertedFrom: null };
    }

    linkExistingKoreaderSyncForBook(book);
    return { book, duplicate: false, convertedFrom };
  } catch (err) {
    cleanupWrittenFiles();
    throw err;
  }
}
