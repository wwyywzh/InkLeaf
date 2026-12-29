import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { sanitizeAnchor } from "@/lib/anchors";
import {
  createBookmark,
  deleteBookmark,
  getBookById,
  listBookmarks,
} from "@/lib/db";

export const runtime = "nodejs";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const bookmarks = listBookmarks(id);
  return NextResponse.json({ bookmarks });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  if (!getBookById(id)) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  const body = await req.json().catch(() => null);
  const anchor = sanitizeAnchor(body?.anchor);
  const rawCfi = typeof body?.cfi === "string" ? body.cfi.trim() : "";
  if (!body || (!rawCfi && !anchor)) {
    return NextResponse.json({ error: "缺少定位信息" }, { status: 400 });
  }

  const bookmark = createBookmark({
    book_id: id,
    cfi: rawCfi || anchor?.cfi || "",
    label: typeof body.label === "string" && body.label.trim() ? body.label.trim() : "书签",
    percentage: typeof body.percentage === "number" && Number.isFinite(body.percentage) ? body.percentage : 0,
    anchor,
  });

  return NextResponse.json({ bookmark }, { status: 201 });
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const bookmarkId = req.nextUrl.searchParams.get("bookmarkId");
  if (!bookmarkId) {
    return NextResponse.json({ error: "缺少 bookmarkId" }, { status: 400 });
  }
  const ok = deleteBookmark(bookmarkId, id);
  if (!ok) {
    return NextResponse.json({ error: "书签不存在" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
