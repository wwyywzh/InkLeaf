import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { requireAuth } from "@/lib/api-guard";
import { BOOKS_DIR, getBookById } from "@/lib/db";

export const runtime = "nodejs";

const FORMAT_MIME: Record<string, string> = {
  ".epub": "application/epub+zip",
  ".pdf": "application/pdf",
  ".mobi": "application/x-mobipocket-ebook",
  ".azw3": "application/vnd.amazon.ebook",
};

function sanitizeFilenamePart(value: string): string {
  return value
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
}

function encodeRfc5987Value(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function parseSingleByteRange(
  rangeHeader: string,
  fileSize: number
): { start: number; end: number } | "invalid" | null {
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) return null;
  const spec = trimmed.slice(6).trim();
  // Reject multi-range specs gracefully by falling back or returning 416
  if (!spec || spec.includes(",")) return null;

  const dashIdx = spec.indexOf("-");
  if (dashIdx === -1) return "invalid";

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  if (!startStr && !endStr) return "invalid";

  if (!startStr) {
    // Suffix byte range: bytes=-500
    const suffixLen = Number(endStr);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return "invalid";
    const start = Math.max(0, fileSize - suffixLen);
    return { start, end: fileSize - 1 };
  }

  const start = Number(startStr);
  if (!Number.isInteger(start) || start < 0 || start >= fileSize) {
    return "invalid";
  }

  if (!endStr) {
    return { start, end: fileSize - 1 };
  }

  const end = Number(endStr);
  if (!Number.isInteger(end) || end < start) return "invalid";
  return { start, end: Math.min(end, fileSize - 1) };
}

async function resolveBookFile(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req, { basicRealm: "InkLeaf OPDS" });
  if (denied) return { error: denied };

  const { id } = await context.params;
  const book = getBookById(id);
  if (!book) {
    return { error: NextResponse.json({ error: "书籍不存在" }, { status: 404 }) };
  }

  const baseName = path.basename(book.file_path);
  const filePath = path.join(BOOKS_DIR, baseName);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) {
      return {
        error: NextResponse.json({ error: "电子书文件丢失" }, { status: 404 }),
      };
    }
  } catch {
    return {
      error: NextResponse.json({ error: "电子书文件丢失" }, { status: 404 }),
    };
  }

  const ext = path.extname(baseName).toLowerCase() || ".epub";
  const contentType = FORMAT_MIME[ext] || "application/octet-stream";
  const isDownload = req.nextUrl.searchParams.get("download") === "1";

  const baseHeaders: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "X-File-Size": String(stat.size),
    "Cache-Control": isDownload ? "no-store" : "private, max-age=86400",
    "X-Content-Type-Options": "nosniff",
  };

  if (isDownload) {
    const cleanTitle = sanitizeFilenamePart(book.title).slice(0, 80) || "book";
    const cleanAuthor =
      book.author && book.author !== "未知作者"
        ? sanitizeFilenamePart(book.author).slice(0, 40)
        : "";
    const downloadName = cleanAuthor
      ? `${cleanTitle} - ${cleanAuthor}${ext}`
      : `${cleanTitle}${ext}`;
    const asciiFallback = `book${ext}`;
    baseHeaders[
      "Content-Disposition"
    ] = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeRfc5987Value(
      downloadName
    )}`;
  }

  return { filePath, stat, baseHeaders };
}

export async function HEAD(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const resolved = await resolveBookFile(req, context);
  if ("error" in resolved) return resolved.error;
  return new NextResponse(null, {
    status: 200,
    headers: {
      ...resolved.baseHeaders,
      "Content-Length": String(resolved.stat.size),
    },
  });
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const resolved = await resolveBookFile(req, context);
  if ("error" in resolved) return resolved.error;

  const { filePath, stat, baseHeaders } = resolved;
  const fileSize = stat.size;
  const rangeHeader = req.headers.get("range");

  if (rangeHeader && fileSize > 0) {
    const parsed = parseSingleByteRange(rangeHeader, fileSize);
    if (parsed === "invalid") {
      return new NextResponse(null, {
        status: 416,
        headers: {
          "Content-Range": `bytes */${fileSize}`,
          "Accept-Ranges": "bytes",
        },
      });
    }
    if (parsed) {
      const { start, end } = parsed;
      const chunkLength = end - start + 1;
      const stream = fs.createReadStream(filePath, { start, end });
      const webStream = Readable.toWeb(stream) as ReadableStream;
      return new NextResponse(webStream, {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${start}-${end}/${fileSize}`,
          "Content-Length": String(chunkLength),
        },
      });
    }
  }

  const stream = fs.createReadStream(filePath);
  const webStream = Readable.toWeb(stream) as ReadableStream;
  return new NextResponse(webStream, {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(fileSize),
    },
  });
}
