import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  createAiSession,
  deleteAiSession,
  getAiSessionById,
  getAiUsageStats,
  getBookById,
  listAiSessions,
  updateAiSession,
} from "@/lib/db";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const bookId = req.nextUrl.searchParams.get("bookId");
  const includeArchived =
    req.nextUrl.searchParams.get("includeArchived") !== "0";

  if (!bookId) {
    return NextResponse.json({
      usage: getAiUsageStats(),
    });
  }

  const sessions = listAiSessions(bookId, includeArchived);
  const usage = getAiUsageStats(bookId);
  const globalUsage = getAiUsageStats();
  return NextResponse.json({ sessions, usage, globalUsage });
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const bookId = typeof body?.bookId === "string" ? body.bookId.trim() : "";
  if (!bookId) {
    return NextResponse.json({ error: "缺少 bookId" }, { status: 400 });
  }
  const book = getBookById(bookId);
  if (!book) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  const title =
    typeof body?.title === "string" && body.title.trim()
      ? body.title.trim()
      : "新对话";
  const session = createAiSession(bookId, title);
  const sessions = listAiSessions(bookId, true);
  return NextResponse.json({ session, sessions }, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const sessionId =
    typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
  if (!sessionId) {
    return NextResponse.json({ error: "缺少 sessionId" }, { status: 400 });
  }

  const patch: { title?: string; archived?: boolean } = {};
  if (typeof body?.title === "string") patch.title = body.title;
  if (typeof body?.archived === "boolean") patch.archived = body.archived;

  const updated = updateAiSession(sessionId, patch);
  if (!updated) {
    return NextResponse.json({ error: "会话不存在" }, { status: 404 });
  }

  const sessions = listAiSessions(updated.book_id, true);
  return NextResponse.json({ session: updated, sessions });
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const sessionId = req.nextUrl.searchParams.get("sessionId")?.trim() || "";
  if (!sessionId) {
    return NextResponse.json({ error: "缺少 sessionId" }, { status: 400 });
  }

  const existing = getAiSessionById(sessionId);
  if (!existing) {
    return NextResponse.json({ error: "会话不存在" }, { status: 404 });
  }

  deleteAiSession(sessionId);
  const sessions = listAiSessions(existing.book_id, true);
  const usage = getAiUsageStats(existing.book_id);
  return NextResponse.json({ ok: true, sessions, usage });
}
