import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { EpubChapter, SearchMatch } from "./types";

const PDFJS_ROOT = path.resolve(process.cwd(), "node_modules", "pdfjs-dist");
const CMAP_URL = `${pathToFileURL(path.join(PDFJS_ROOT, "cmaps")).href}/`;
const STANDARD_FONT_DATA_URL = `${pathToFileURL(
  path.join(PDFJS_ROOT, "standard_fonts")
).href}/`;

export interface ParsedPdfMetadata {
  title: string;
  author: string;
  description: string;
  language: string;
  pageCount: number;
}

type PdfjsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let cachedPdfjs: PdfjsModule | null = null;

async function loadPdfjs(): Promise<PdfjsModule> {
  if (!cachedPdfjs) {
    cachedPdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  }
  return cachedPdfjs;
}

function assertPdfMagic(buffer: Buffer) {
  const head = buffer.subarray(0, Math.min(1024, buffer.length)).toString("latin1");
  if (!head.includes("%PDF-")) {
    throw new Error("无效的 PDF 文件（缺少 %PDF- 文件头）");
  }
}

export type PdfPasswordErrorCode =
  | "PDF_PASSWORD_REQUIRED"
  | "PDF_PASSWORD_INCORRECT";

export class PdfPasswordError extends Error {
  code: PdfPasswordErrorCode;
  constructor(code: PdfPasswordErrorCode, message?: string) {
    super(
      message ||
        (code === "PDF_PASSWORD_INCORRECT"
          ? "PDF 打开密码不正确，请重新输入"
          : "该 PDF 已加密，请输入打开密码")
    );
    this.name = "PdfPasswordError";
    this.code = code;
  }
}

export interface PdfExtractOptions {
  password?: string;
  ocrPages?: Map<number, string>;
}

async function openPdfDocument(buffer: Buffer, password?: string) {
  assertPdfMagic(buffer);
  const pdfjsLib = await loadPdfjs();
  // Copy into a standalone ArrayBuffer so pdf.js worker transfer/detachment
  // can never zero out the caller's Buffer (or Node's shared Buffer pool slab).
  const isolatedCopy = Uint8Array.from(buffer);
  const loadingTask = pdfjsLib.getDocument({
    data: isolatedCopy,
    password: password && password.length > 0 ? password : undefined,
    cMapUrl: CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
    useSystemFonts: false,
    isEvalSupported: false,
    disableFontFace: true,
    verbosity: pdfjsLib.VerbosityLevel.ERRORS,
  });

  try {
    return await loadingTask.promise;
  } catch (err) {
    const errObj = err as { name?: string; code?: number; message?: string };
    const name = errObj?.name || "";
    const msg = err instanceof Error ? err.message : String(err);
    if (
      name === "PasswordException" ||
      msg.toLowerCase().includes("password")
    ) {
      // pdf.js PasswordResponses: NEED_PASSWORD = 1, INCORRECT_PASSWORD = 2
      const isIncorrect =
        errObj?.code === 2 ||
        Boolean(password && password.length > 0) ||
        msg.toLowerCase().includes("incorrect");
      throw new PdfPasswordError(
        isIncorrect ? "PDF_PASSWORD_INCORRECT" : "PDF_PASSWORD_REQUIRED"
      );
    }
    throw new Error("无效或损坏的 PDF 文件");
  }
}

export async function parsePdfMetadata(
  buffer: Buffer,
  fallbackTitle: string,
  password?: string
): Promise<ParsedPdfMetadata> {
  const doc = await openPdfDocument(buffer, password);
  try {
    const pageCount = doc.numPages;
    const meta = await doc.getMetadata().catch(() => null);
    const info = (meta?.info ?? {}) as Record<string, unknown>;

    const rawTitle = typeof info.Title === "string" ? info.Title.trim() : "";
    const rawAuthor = typeof info.Author === "string" ? info.Author.trim() : "";
    const rawSubject = typeof info.Subject === "string" ? info.Subject.trim() : "";
    const rawLang = typeof info.Language === "string" ? info.Language.trim() : "";

    // Some PDF generators write dummy filenames/Untitled as Title
    const cleanedTitle =
      rawTitle &&
      !/^(untitled|microsoft word|document)$/i.test(rawTitle)
        ? rawTitle.slice(0, 300)
        : fallbackTitle.slice(0, 300) || "未命名 PDF";

    const author = rawAuthor ? rawAuthor.slice(0, 200) : "未知作者";
    const description = rawSubject
      ? rawSubject.slice(0, 2000)
      : `PDF 文档 · 共 ${pageCount} 页`;

    return {
      title: cleanedTitle,
      author,
      description,
      language: rawLang.slice(0, 32),
      pageCount,
    };
  } finally {
    await doc.destroy().catch(() => {});
  }
}

export async function getPdfPageCount(
  filePath: string,
  password?: string
): Promise<number> {
  const buffer = fs.readFileSync(filePath);
  const doc = await openPdfDocument(buffer, password);
  try {
    return doc.numPages;
  } finally {
    await doc.destroy().catch(() => {});
  }
}

interface PdfTextItemLike {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
  height?: number;
}

const CJK_CHAR_RE =
  /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]/;

/**
 * Reconstructs natural paragraphs from PDF.js TextContent items by inspecting
 * Y-coordinate line jumps and end-of-line markers.
 */
function textItemsToReadableText(items: unknown[]): string {
  const lines: string[] = [];
  let currentLine = "";
  let prevY: number | null = null;
  let prevHeight = 12;

  for (const raw of items) {
    const item = raw as PdfTextItemLike;
    if (typeof item.str !== "string") continue;
    const text = item.str;
    const hasVisibleText = text.trim().length > 0;
    const y = Array.isArray(item.transform) ? Number(item.transform[5]) : null;
    const h =
      typeof item.height === "number" && item.height > 0 ? item.height : prevHeight;

    if (hasVisibleText && prevY !== null && y !== null) {
      const dy = Math.abs(prevY - y);
      if (dy > Math.max(h, prevHeight) * 1.65) {
        if (currentLine.trim()) lines.push(currentLine.trim());
        lines.push(""); // paragraph break
        currentLine = "";
      } else if (dy > Math.max(h, prevHeight) * 0.55) {
        if (currentLine.trim()) lines.push(currentLine.trim());
        currentLine = "";
      }
    }

    if (text) {
      if (
        currentLine &&
        !currentLine.endsWith(" ") &&
        !text.startsWith(" ") &&
        /[A-Za-z0-9]$/.test(currentLine) &&
        /^[A-Za-z0-9]/.test(text)
      ) {
        currentLine += " " + text;
      } else {
        currentLine += text;
      }
    }

    if (item.hasEOL) {
      if (currentLine.trim()) lines.push(currentLine.trim());
      currentLine = "";
    }

    if (hasVisibleText && y !== null) prevY = y;
    if (hasVisibleText && typeof item.height === "number" && item.height > 0) {
      prevHeight = item.height;
    }
  }

  if (currentLine.trim()) lines.push(currentLine.trim());

  // Join wrapped lines within paragraphs while preserving empty-line paragraph breaks
  const paragraphs: string[] = [];
  let para = "";
  for (const line of lines) {
    if (!line) {
      if (para.trim()) paragraphs.push(para.trim());
      para = "";
      continue;
    }
    if (!para) {
      para = line;
    } else if (para.endsWith("-") && /^[a-z]/.test(line)) {
      para = para.slice(0, -1) + line;
    } else if (
      CJK_CHAR_RE.test(para[para.length - 1] || "") ||
      CJK_CHAR_RE.test(line[0] || "")
    ) {
      para += line;
    } else {
      para += " " + line;
    }
  }
  if (para.trim()) paragraphs.push(para.trim());

  return paragraphs.join("\n\n").trim();
}

const pageCache = new Map<string, { mtimeMs: number; pages: EpubChapter[] }>();
const inFlightPages = new Map<string, Promise<EpubChapter[]>>();

export function evictPdfCache(filePath: string) {
  pageCache.delete(filePath);
}

function mergeOcrFallback(
  pages: EpubChapter[],
  ocrPages?: Map<number, string>
): EpubChapter[] {
  if (!ocrPages || ocrPages.size === 0) return pages;
  return pages.map((p) => {
    const pageNum = p.index + 1;
    const ocrText = ocrPages.get(pageNum);
    if (!ocrText) return p;
    const nativeCompactLen = p.text.replace(/\s+/g, "").length;
    if (nativeCompactLen < 20) {
      return { ...p, text: ocrText };
    }
    return p;
  });
}

/**
 * Extracts only a specific 0-based page range from a PDF (used by single-page
 * TTS & AI page-window context to avoid parsing hundreds of pages upfront).
 * Uses full-book cache immediately when already warm, and overlays OCR fallback text.
 */
export async function extractPdfPageRange(
  filePath: string,
  startIndex: number,
  endIndex: number,
  options?: PdfExtractOptions
): Promise<{ totalPages: number; pages: EpubChapter[] }> {
  const stat = fs.statSync(filePath);
  const cached = pageCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    // Refresh LRU position
    pageCache.delete(filePath);
    pageCache.set(filePath, cached);
    const totalPages = cached.pages.length;
    const from = Math.max(0, Math.min(totalPages - 1, Math.floor(startIndex)));
    const to = Math.max(from, Math.min(totalPages - 1, Math.floor(endIndex)));
    const slice = totalPages > 0 ? cached.pages.slice(from, to + 1) : [];
    return {
      totalPages,
      pages: mergeOcrFallback(slice, options?.ocrPages),
    };
  }

  const buffer = fs.readFileSync(filePath);
  const doc = await openPdfDocument(buffer, options?.password);
  try {
    const totalPages = doc.numPages;
    if (totalPages <= 0) return { totalPages: 0, pages: [] };
    const from = Math.max(0, Math.min(totalPages - 1, Math.floor(startIndex)));
    const to = Math.max(from, Math.min(totalPages - 1, Math.floor(endIndex)));
    const pages: EpubChapter[] = [];

    for (let idx = from; idx <= to; idx++) {
      const pageNum = idx + 1;
      const page = await doc.getPage(pageNum);
      try {
        const textContent = await page.getTextContent();
        const text = textItemsToReadableText(textContent.items as unknown[]);
        pages.push({
          index: idx,
          href: `pdf:page:${pageNum}`,
          title: `第 ${pageNum} 页`,
          text,
        });
      } finally {
        page.cleanup();
      }
    }
    return { totalPages, pages: mergeOcrFallback(pages, options?.ocrPages) };
  } finally {
    await doc.destroy().catch(() => {});
  }
}

/**
 * Extracts per-page text from a PDF file into the unified EpubChapter shape
 * (index = pageNum - 1, href = "pdf:page:<pageNum>", title = "第 N 页") so
 * TTS, AI context, and full-text search work identically across formats.
 */
export async function extractPdfPages(
  filePath: string,
  options?: PdfExtractOptions
): Promise<EpubChapter[]> {
  const stat = fs.statSync(filePath);
  const cached = pageCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    // True LRU: refresh entry position on hit
    pageCache.delete(filePath);
    pageCache.set(filePath, cached);
    return mergeOcrFallback(cached.pages, options?.ocrPages);
  }

  const cacheKey = `${filePath}:${stat.mtimeMs}`;
  const pending = inFlightPages.get(cacheKey);
  if (pending) {
    const resolved = await pending;
    return mergeOcrFallback(resolved, options?.ocrPages);
  }

  const task = (async () => {
    const buffer = fs.readFileSync(filePath);
    const doc = await openPdfDocument(buffer, options?.password);

    try {
      const pages: EpubChapter[] = [];
      const total = doc.numPages;

      for (let pageNum = 1; pageNum <= total; pageNum++) {
        const page = await doc.getPage(pageNum);
        try {
          const textContent = await page.getTextContent();
          const text = textItemsToReadableText(textContent.items as unknown[]);
          pages.push({
            index: pageNum - 1,
            href: `pdf:page:${pageNum}`,
            title: `第 ${pageNum} 页`,
            text,
          });
        } finally {
          page.cleanup();
        }
      }

      if (pageCache.size >= 8) {
        const firstKey = pageCache.keys().next().value;
        if (firstKey) pageCache.delete(firstKey);
      }
      pageCache.set(filePath, { mtimeMs: stat.mtimeMs, pages });
      return pages;
    } finally {
      await doc.destroy().catch(() => {});
    }
  })();

  inFlightPages.set(cacheKey, task);
  try {
    const rawPages = await task;
    return mergeOcrFallback(rawPages, options?.ocrPages);
  } finally {
    inFlightPages.delete(cacheKey);
  }
}

export async function searchPdfText(
  filePath: string,
  query: string,
  maxResults = 60,
  options?: PdfExtractOptions
): Promise<SearchMatch[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const pages = await extractPdfPages(filePath, options);
  const matches: SearchMatch[] = [];

  for (const page of pages) {
    if (!page.text) continue;
    const lower = page.text.toLowerCase();
    let from = 0;
    let pageMatchCount = 0;
    while (matches.length < maxResults && pageMatchCount < 3) {
      const idx = lower.indexOf(q, from);
      if (idx === -1) break;
      const start = Math.max(0, idx - 36);
      const end = Math.min(page.text.length, idx + q.length + 54);
      const excerpt =
        (start > 0 ? "…" : "") +
        page.text.slice(start, end).replace(/\s+/g, " ") +
        (end < page.text.length ? "…" : "");

      matches.push({
        chapterIndex: page.index,
        chapterTitle: page.title,
        href: page.href,
        excerpt,
      });
      pageMatchCount += 1;
      from = idx + Math.max(1, q.length);
    }
    if (matches.length >= maxResults) break;
  }

  return matches;
}
