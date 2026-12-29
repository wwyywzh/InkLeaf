import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { requireAuth } from "@/lib/api-guard";
import { COVERS_DIR, getBookById, updateBookCover } from "@/lib/db";

export const runtime = "nodejs";

const MAX_COVER_BYTES = 5 * 1024 * 1024; // 5 MB

const MIME_MAP: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

function detectImageExtension(buffer: Buffer): string | null {
  if (buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpg";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "png";
  }
  // GIF: GIF87a / GIF89a
  const gifSig = buffer.subarray(0, 6).toString("ascii");
  if (gifSig === "GIF87a" || gifSig === "GIF89a") {
    return "gif";
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req, { basicRealm: "InkLeaf OPDS" });
  if (denied) return denied;

  const { id } = await context.params;
  const book = getBookById(id);
  if (!book || !book.cover_path) {
    return NextResponse.json({ error: "无封面" }, { status: 404 });
  }

  const filePath = path.join(COVERS_DIR, path.basename(book.cover_path));
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) {
      return NextResponse.json({ error: "封面文件不存在" }, { status: 404 });
    }
  } catch {
    return NextResponse.json({ error: "封面文件不存在" }, { status: 404 });
  }

  const versionParam = req.nextUrl.searchParams.get("v");
  const isVersioned =
    Boolean(versionParam) && versionParam === path.basename(book.cover_path);
  const cacheControl = isVersioned
    ? "private, max-age=86400, immutable"
    : "private, no-cache";

  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  if (req.headers.get("if-none-match") === etag) {
    return new NextResponse(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": cacheControl,
      },
    });
  }

  const ext = path.extname(filePath).toLowerCase();
  const buffer = await fs.promises.readFile(filePath);
  return new NextResponse(buffer, {
    status: 200,
    headers: {
      "Content-Type": MIME_MAP[ext] || "image/jpeg",
      ETag: etag,
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const existing = getBookById(id);
  if (!existing) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  let writtenPath: string | null = null;
  try {
    const formData = await req.formData();
    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "请选择封面图片" }, { status: 400 });
    }
    if (file.size === 0) {
      return NextResponse.json({ error: "图片文件为空" }, { status: 400 });
    }
    if (file.size > MAX_COVER_BYTES) {
      return NextResponse.json(
        { error: "封面图片不能超过 5 MB" },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const ext = detectImageExtension(buffer);
    if (!ext) {
      return NextResponse.json(
        { error: "仅支持 JPG、PNG、WebP 或 GIF 图片" },
        { status: 400 }
      );
    }

    await fs.promises.mkdir(COVERS_DIR, { recursive: true });
    const suffix = crypto.randomUUID().slice(0, 8);
    const filename = `${id}-${Date.now()}-${suffix}.${ext}`;
    writtenPath = path.join(COVERS_DIR, filename);
    await fs.promises.writeFile(writtenPath, buffer);

    const book = updateBookCover(id, filename);
    if (!book) {
      await fs.promises.unlink(writtenPath).catch(() => {});
      return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
    }
    return NextResponse.json({ book });
  } catch (err) {
    if (writtenPath) {
      await fs.promises.unlink(writtenPath).catch(() => {});
    }
    console.error("Failed to upload cover:", err);
    return NextResponse.json({ error: "封面上传失败" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const book = updateBookCover(id, null);
  if (!book) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }
  return NextResponse.json({ book });
}
