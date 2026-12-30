import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  deleteKoreaderSyncRecord,
  listKoreaderSyncRecords,
} from "@/lib/db";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const records = listKoreaderSyncRecords(50);
  return NextResponse.json({ records });
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const doc = req.nextUrl.searchParams.get("document")?.trim() || "";
  if (!doc) {
    return NextResponse.json({ error: "缺少 document 参数" }, { status: 400 });
  }
  const removed = deleteKoreaderSyncRecord(doc);
  return NextResponse.json({
    ok: removed,
    records: listKoreaderSyncRecords(50),
  });
}
