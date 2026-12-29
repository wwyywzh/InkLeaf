import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { FONTS_DIR } from "@/lib/db";
import {
  fontDisplayName,
  isSupportedFontExt,
  listCustomFonts,
  MAX_FONT_FILE_SIZE,
  resolveSafeFontPath,
  sanitizeFontFilename,
} from "@/lib/fonts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  return NextResponse.json({ fonts: listCustomFonts() });
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "请选择字体文件" }, { status: 400 });
    }

    if (!isSupportedFontExt(file.name)) {
      return NextResponse.json(
        { error: "仅支持 .woff2、.woff、.ttf、.otf 格式字体" },
        { status: 400 }
      );
    }

    if (file.size <= 0 || file.size > MAX_FONT_FILE_SIZE) {
      return NextResponse.json(
        { error: "字体文件大小需在 30MB 以内" },
        { status: 400 }
      );
    }

    fs.mkdirSync(FONTS_DIR, { recursive: true });
    const safeName = sanitizeFontFilename(file.name);
    const targetPath = path.join(FONTS_DIR, safeName);
    const buffer = Buffer.from(await file.arrayBuffer());
    fs.writeFileSync(targetPath, buffer);

    return NextResponse.json(
      {
        font: {
          file: safeName,
          name: fontDisplayName(safeName),
          size: buffer.length,
          url: `/api/fonts/${encodeURIComponent(safeName)}`,
        },
        fonts: listCustomFonts(),
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("Upload font error:", err);
    return NextResponse.json({ error: "上传字体失败" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const fileParam = req.nextUrl.searchParams.get("file") || "";
  const fullPath = resolveSafeFontPath(fileParam);
  if (!fullPath || !fs.existsSync(fullPath)) {
    return NextResponse.json({ error: "字体不存在" }, { status: 404 });
  }

  try {
    fs.unlinkSync(fullPath);
    return NextResponse.json({ ok: true, fonts: listCustomFonts() });
  } catch {
    return NextResponse.json({ error: "删除字体失败" }, { status: 500 });
  }
}
