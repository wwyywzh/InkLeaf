import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { getReadingStatsSummary } from "@/lib/phase12-db";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const daysParam = Number(req.nextUrl.searchParams.get("days") ?? "365");
  const days = Number.isFinite(daysParam) ? daysParam : 365;
  const todayKey = req.nextUrl.searchParams.get("today") || undefined;
  const bookId = req.nextUrl.searchParams.get("bookId") || undefined;

  const summary = getReadingStatsSummary({ days, todayKey, bookId });
  return NextResponse.json(summary);
}
