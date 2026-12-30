import { NextRequest, NextResponse } from "next/server";
import {
  findBookByKoreaderDocument,
  upsertKoreaderSyncState,
  upsertProgress,
} from "@/lib/db";
import {
  clampPercentage01,
  parseKoreaderProgressToWeb,
} from "@/lib/koreader";
import { verifyKoreaderRequest } from "@/lib/koreader-auth";

export const runtime = "nodejs";

export async function PUT(req: NextRequest) {
  const auth = verifyKoreaderRequest(req);
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { message: "Invalid progress payload." },
      { status: 400 }
    );
  }

  const document =
    typeof body.document === "string" ? body.document.trim().slice(0, 128) : "";
  const rawProgress =
    typeof body.progress === "string"
      ? body.progress.trim().slice(0, 1024)
      : typeof body.progress === "number"
      ? String(body.progress)
      : "";
  const percentage = clampPercentage01(Number(body.percentage ?? 0));
  const device =
    typeof body.device === "string" ? body.device.trim().slice(0, 120) : "KOReader";
  const deviceId =
    typeof body.device_id === "string" ? body.device_id.trim().slice(0, 120) : "";

  if (!document || !rawProgress) {
    return NextResponse.json(
      { message: "Missing document or progress." },
      { status: 400 }
    );
  }

  const nowMs = Date.now();
  const matchedBook = findBookByKoreaderDocument(document);

  upsertKoreaderSyncState({
    document,
    book_id: matchedBook?.id ?? null,
    username: auth.username,
    progress: rawProgress,
    percentage,
    device,
    device_id: deviceId,
    updated_at: nowMs,
  });

  // Bridge directly into InkLeaf Web's reading_progress when matched to a library book
  if (matchedBook) {
    const converted = parseKoreaderProgressToWeb({
      progress: rawProgress,
      percentage01: percentage,
      format: matchedBook.format || "epub",
      device,
    });
    upsertProgress({
      book_id: matchedBook.id,
      cfi: converted.cfi,
      percentage: converted.percentage100,
      chapter_title: converted.chapterTitle,
      spine_index: converted.spineIndex,
      updated_at: nowMs,
      anchor: converted.anchor,
    });
  }

  return NextResponse.json(
    {
      document,
      timestamp: Math.floor(nowMs / 1000),
    },
    { status: 200 }
  );
}
