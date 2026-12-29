import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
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

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req, { basicRealm: "InkLeaf OPDS" });
  if (denied) return denied;

  const { id } = await context.params;
  const book = getBookById(id);
  if (!book) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  const baseName = path.basename(book.file_path);
  const filePath = path.join(BOOKS_DIR, baseName);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) {
      return NextResponse.json({ error: "电子书文件丢失" }, { status: 404 });
    }
  } catch {
    return NextResponse.json({ error: "电子书文件丢失" }, { status: 404 });
  }

  const ext = path.extname(baseName).toLowerCase() || ".epub";
  const contentType = FORMAT_MIME[ext] || "application/octet-stream";
  const buffer = await fs.promises.readFile(filePath);

  const isDownload = req.nextUrl.searchParams.get("download") === "1";
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Content-Length": String(buffer.length),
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
    headers[
      "Content-Disposition"
    ] = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeRfc5987Value(
      downloadName
    )}`;
  }

  return new NextResponse(buffer, { status: 200, headers });
}
