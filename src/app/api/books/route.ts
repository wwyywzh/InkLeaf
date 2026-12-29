import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { requireAuth } from "@/lib/api-guard";
import {
  BOOKS_DIR,
  COVERS_DIR,
  computeBufferSha256,
  findBookByHash,
  insertBookOrGetDuplicate,
  listBooks,
} from "@/lib/db";
import { parseEpubMetadata } from "@/lib/epub-parser";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const books = listBooks();
  return NextResponse.json({ books });
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  let writtenEpubPath: string | null = null;
  let writtenCoverPath: string | null = null;
  const cleanupWrittenFiles = () => {
    if (writtenEpubPath) {
      try {
        if (fs.existsSync(writtenEpubPath)) fs.unlinkSync(writtenEpubPath);
      } catch {
        // ignore
      }
      writtenEpubPath = null;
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
    const formData = await req.formData();
    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "请选择一个 .epub 文件" }, { status: 400 });
    }

    const originalName = file.name || "untitled.epub";
    if (!originalName.toLowerCase().endsWith(".epub")) {
      return NextResponse.json({ error: "仅支持 .epub 格式文件" }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.length === 0) {
      return NextResponse.json({ error: "上传的文件为空" }, { status: 400 });
    }

    const contentHash = computeBufferSha256(buffer);
    const existing = findBookByHash(contentHash);
    if (existing) {
      return NextResponse.json(
        { book: existing, duplicate: true },
        { status: 200 }
      );
    }

    const fallbackTitle = originalName.replace(/\.epub$/i, "");
    const meta = await parseEpubMetadata(buffer, fallbackTitle);

    const id = crypto.randomUUID();
    const epubFilename = `${id}.epub`;
    fs.mkdirSync(BOOKS_DIR, { recursive: true });
    writtenEpubPath = path.join(BOOKS_DIR, epubFilename);
    fs.writeFileSync(writtenEpubPath, buffer);

    let coverFilename: string | null = null;
    if (meta.coverBuffer && meta.coverExt) {
      fs.mkdirSync(COVERS_DIR, { recursive: true });
      coverFilename = `${id}.${meta.coverExt}`;
      writtenCoverPath = path.join(COVERS_DIR, coverFilename);
      fs.writeFileSync(writtenCoverPath, meta.coverBuffer);
    }

    const { book, duplicate } = insertBookOrGetDuplicate({
      id,
      title: meta.title,
      author: meta.author,
      description: meta.description,
      language: meta.language,
      format: "epub",
      content_hash: contentHash,
      file_path: epubFilename,
      cover_path: coverFilename,
      file_size: buffer.length,
    });

    if (duplicate) {
      cleanupWrittenFiles();
      return NextResponse.json({ book, duplicate: true }, { status: 200 });
    }

    return NextResponse.json({ book, duplicate: false }, { status: 201 });
  } catch (err) {
    cleanupWrittenFiles();
    console.error("Failed to upload EPUB:", err);
    const message = err instanceof Error ? err.message : "上传解析 EPUB 失败";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
