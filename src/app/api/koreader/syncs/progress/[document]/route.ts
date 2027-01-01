import { NextRequest, NextResponse } from "next/server";
import {
  findBookByKoreaderDocument,
  getKoreaderSyncByDocument,
  getProgress,
} from "@/lib/db";
import { formatWebProgressForKoreader } from "@/lib/koreader";
import { verifyKoreaderRequest } from "@/lib/koreader-auth";

export const runtime = "nodejs";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ document: string }> }
) {
  const auth = verifyKoreaderRequest(req);
  if (!auth.ok) return auth.response;

  const { document: rawDoc } = await context.params;
  const document = decodeURIComponent(rawDoc || "").trim();
  if (!document) {
    return NextResponse.json({}, { status: 200 });
  }

  const koState = getKoreaderSyncByDocument(document);
  const matchedBook = findBookByKoreaderDocument(document);
  const webProgress = matchedBook ? getProgress(matchedBook.id) : null;

  // Pick whichever side (InkLeaf Web or KOReader) has the newer progress timestamp
  const webUpdatedAt = webProgress?.updated_at ?? 0;
  const koUpdatedAt = koState?.updated_at ?? 0;

  if (!koState && !webProgress) {
    // Official koreader-sync-server returns 200 {} when no progress exists yet
    return NextResponse.json({}, { status: 200 });
  }

  if (matchedBook && webProgress && webUpdatedAt > koUpdatedAt) {
    const formatted = await formatWebProgressForKoreader({
      book: matchedBook,
      progress: webProgress,
      lastKoreaderProgress: koState?.progress,
      lastKoreaderPct01: koState?.percentage,
    });
    return NextResponse.json(
      {
        document,
        progress: formatted.progress,
        percentage: formatted.percentage,
        device: "InkLeaf Web",
        device_id: "inkleaf-web",
        timestamp: Math.floor(webUpdatedAt / 1000),
      },
      { status: 200 }
    );
  }

  if (koState) {
    return NextResponse.json(
      {
        document: koState.document,
        progress: koState.progress,
        percentage: koState.percentage,
        device: koState.device || "KOReader",
        device_id: koState.device_id || "",
        timestamp: Math.floor(koState.updated_at / 1000),
      },
      { status: 200 }
    );
  }

  return NextResponse.json({}, { status: 200 });
}
