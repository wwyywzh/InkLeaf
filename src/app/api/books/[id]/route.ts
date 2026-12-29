import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  deleteBook,
  getBookById,
  getProgress,
  listBookmarks,
  listHighlights,
  touchBookOpened,
  updateBookMetadata,
} from "@/lib/db";

export const runtime = "nodejs";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const book = getBookById(id);
  if (!book) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  touchBookOpened(id);
  const progress = getProgress(id);
  const bookmarks = listBookmarks(id);
  const highlights = listHighlights(id);

  return NextResponse.json({ book, progress, bookmarks, highlights });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "请求参数无效" }, { status: 400 });
  }

  const patch: {
    title?: string;
    author?: string;
    description?: string;
    language?: string;
  } = {};
  if (typeof body.title === "string") {
    if (!body.title.trim()) {
      return NextResponse.json({ error: "书名不能为空" }, { status: 400 });
    }
    patch.title = body.title;
  }
  if (typeof body.author === "string") patch.author = body.author;
  if (typeof body.description === "string") patch.description = body.description;
  if (typeof body.language === "string") patch.language = body.language;

  const updated = updateBookMetadata(id, patch);
  if (!updated) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }
  return NextResponse.json({ book: updated });
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const ok = deleteBook(id);
  if (!ok) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
