import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  BackupValidationError,
  MAX_TOTAL_RESTORE_BYTES,
  exportLibraryZip,
  importLibraryZip,
} from "@/lib/backup";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  try {
    const includeSecrets = req.nextUrl.searchParams.get("includeSecrets") === "1";
    const zipBuf = await exportLibraryZip({ includeSecrets });
    const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    return new NextResponse(new Uint8Array(zipBuf), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(zipBuf.length),
        "Content-Disposition": `attachment; filename="inkleaf-library-backup-${dateStamp}.zip"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "生成全库备份 ZIP 失败" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "请上传全库备份 ZIP 文件" }, { status: 400 });
    }
    if (file.size === 0) {
      return NextResponse.json({ error: "上传的备份文件为空" }, { status: 400 });
    }
    if (file.size > MAX_TOTAL_RESTORE_BYTES) {
      return NextResponse.json(
        { error: "备份文件体积超出安全上限（最大 600 MB）" },
        { status: 413 }
      );
    }
    const zipBuf = Buffer.from(await file.arrayBuffer());
    const report = await importLibraryZip(zipBuf);
    return NextResponse.json({ ok: true, report });
  } catch (err) {
    if (err instanceof BackupValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "恢复全库备份失败" },
      { status: 500 }
    );
  }
}
