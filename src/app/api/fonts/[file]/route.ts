import fs from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { getFontMimeType, resolveSafeFontPath } from "@/lib/fonts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ file: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { file } = await context.params;
  let decoded = file;
  try {
    decoded = decodeURIComponent(file);
  } catch {
    return NextResponse.json({ error: "无效字体文件名" }, { status: 400 });
  }

  const fullPath = resolveSafeFontPath(decoded);
  if (!fullPath || !fs.existsSync(fullPath)) {
    return NextResponse.json({ error: "字体文件不存在" }, { status: 404 });
  }

  const data = fs.readFileSync(fullPath);
  return new NextResponse(data, {
    status: 200,
    headers: {
      "Content-Type": getFontMimeType(decoded),
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
