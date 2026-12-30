import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  clearAiMessages,
  ensureActiveAiSession,
  getAiUsageStats,
  listAiMessages,
  listAiSessions,
} from "@/lib/db";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const bookId = req.nextUrl.searchParams.get("bookId");
  if (!bookId) {
    return NextResponse.json({ error: "缺少 bookId" }, { status: 400 });
  }

  const requestedSessionId = req.nextUrl.searchParams.get("sessionId");
  const activeSession = ensureActiveAiSession(bookId, requestedSessionId);
  const messages = listAiMessages(bookId, 120, activeSession.id);
  const sessions = listAiSessions(bookId, true);
  const usage = getAiUsageStats(bookId);

  return NextResponse.json({
    sessionId: activeSession.id,
    session: activeSession,
    messages,
    sessions,
    usage,
  });
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const bookId = req.nextUrl.searchParams.get("bookId");
  if (!bookId) {
    return NextResponse.json({ error: "缺少 bookId" }, { status: 400 });
  }

  const sessionId = req.nextUrl.searchParams.get("sessionId") || undefined;
  clearAiMessages(bookId, sessionId);
  const sessions = listAiSessions(bookId, true);
  const usage = getAiUsageStats(bookId);
  return NextResponse.json({ ok: true, sessions, usage });
}
