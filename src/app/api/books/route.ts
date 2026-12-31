import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { listBooks, listShelves, listTags } from "@/lib/db";
import {
  classifyIngestError,
  ingestBookBuffer,
  MAX_BOOK_BYTES,
  SUPPORTED_UPLOAD_EXTENSIONS,
} from "@/lib/book-ingest";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const books = listBooks();
  const shelves = listShelves();
  const tags = listTags();
  return NextResponse.json({ books, shelves, tags });
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  try {
    const formData = await req.formData();
    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json(
        { error: "请选择电子书文件（支持 EPUB / PDF / MOBI / AZW3 / TXT / MD）" },
        { status: 400 }
      );
    }

    if (file.size > MAX_BOOK_BYTES) {
      return NextResponse.json(
        { error: "文件体积超过上限（最大支持 200 MB）" },
        { status: 413 }
      );
    }

    const originalName = file.name || "untitled.epub";
    const lowerName = originalName.toLowerCase();
    const hasSupportedExt = SUPPORTED_UPLOAD_EXTENSIONS.some((ext) =>
      lowerName.endsWith(ext)
    );
    if (!hasSupportedExt) {
      return NextResponse.json(
        { error: "仅支持 .epub、.pdf、.mobi、.azw3、.txt、.md 格式文件" },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.length === 0) {
      return NextResponse.json({ error: "上传的文件为空" }, { status: 400 });
    }

    const rawShelfId = formData.get("shelfId");
    const shelfIds =
      typeof rawShelfId === "string" && rawShelfId.trim()
        ? [rawShelfId.trim()]
        : undefined;
    const rawPassword = formData.get("password");
    const pdfPassword =
      typeof rawPassword === "string" ? rawPassword.slice(0, 256) : undefined;

    const result = await ingestBookBuffer({
      buffer,
      filename: originalName,
      contentType: file.type,
      shelfIds,
      pdfPassword,
    });

    return NextResponse.json(
      {
        book: result.book,
        duplicate: result.duplicate,
        convertedFrom: result.convertedFrom,
      },
      { status: result.duplicate ? 200 : 201 }
    );
  } catch (err) {
    console.error("Failed to upload book:", err);
    const { status, message, code } = classifyIngestError(err, "上传解析电子书失败");
    return NextResponse.json(
      { error: message, ...(code ? { code } : {}) },
      { status }
    );
  }
}
