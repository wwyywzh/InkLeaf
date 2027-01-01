import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  BackupValidationError,
  exportSettingsBackup,
  importSettingsBackup,
} from "@/lib/backup";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const includeSecrets = req.nextUrl.searchParams.get("includeSecrets") === "1";
  const bundle = exportSettingsBackup({ includeSecrets });
  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const json = JSON.stringify(bundle, null, 2);

  return new NextResponse(json, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="inkleaf-settings-${dateStamp}.json"`,
      "Cache-Control": "no-store",
    },
  });
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  try {
    let payload: unknown;
    const contentType = req.headers.get("content-type") || "";
    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        return NextResponse.json({ error: "请上传 JSON 设置文件" }, { status: 400 });
      }
      if (file.size > 5 * 1024 * 1024) {
        return NextResponse.json({ error: "设置文件过大（上限 5 MB）" }, { status: 400 });
      }
      const text = await file.text();
      payload = JSON.parse(text);
    } else {
      payload = await req.json();
    }

    const report = importSettingsBackup(payload);
    return NextResponse.json({ ok: true, report });
  } catch (err) {
    if (err instanceof BackupValidationError || err instanceof SyntaxError) {
      return NextResponse.json(
        { error: err instanceof SyntaxError ? "JSON 解析失败，请检查文件格式" : err.message },
        { status: 400 }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "导入设置失败" },
      { status: 500 }
    );
  }
}
