import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { clearTtsCache, getTtsCacheStats } from "@/lib/tts-cache";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  return NextResponse.json(getTtsCacheStats());
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const result = clearTtsCache();
  return NextResponse.json({
    ...result,
    stats: getTtsCacheStats(),
  });
}
