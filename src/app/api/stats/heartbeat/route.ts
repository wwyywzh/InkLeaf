import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { recordReadingHeartbeat } from "@/lib/phase12-db";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const bookId = typeof body?.bookId === "string" ? body.bookId.trim() : "";
  const durationSec =
    typeof body?.durationSec === "number" && Number.isFinite(body.durationSec)
      ? Math.round(body.durationSec)
      : 0;

  if (!bookId) {
    return NextResponse.json({ error: "缺少 bookId" }, { status: 400 });
  }
  if (durationSec <= 0) {
    return NextResponse.json({ error: "durationSec 必须大于 0" }, { status: 400 });
  }

  const pagesDelta =
    typeof body?.pagesDelta === "number" && Number.isFinite(body.pagesDelta)
      ? Math.max(0, Math.round(body.pagesDelta))
      : 0;
  const charsDelta =
    typeof body?.charsDelta === "number" && Number.isFinite(body.charsDelta)
      ? Math.max(0, Math.round(body.charsDelta))
      : 0;
  const dateKey =
    typeof body?.dateKey === "string" ? body.dateKey.trim() : undefined;

  const result = recordReadingHeartbeat({
    bookId,
    durationSec,
    pagesDelta,
    charsDelta,
    dateKey,
  });

  if (!result.ok) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  return NextResponse.json(result);
}
