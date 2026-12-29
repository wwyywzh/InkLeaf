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

  // Next.js already URL-decodes route params
  const { file } = await context.params;
  const fullPath = resolveSafeFontPath(file);
  if (!fullPath) {
    return NextResponse.json({ error: "无效字体文件名" }, { status: 400 });
  }

  try {
    const stat = await fs.promises.stat(fullPath);
    if (!stat.isFile()) {
      return NextResponse.json({ error: "字体文件不存在" }, { status: 404 });
    }

    const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
    if (req.headers.get("if-none-match") === etag) {
      return new NextResponse(null, {
        status: 304,
        headers: {
          ETag: etag,
          "Cache-Control": "private, max-age=86400, must-revalidate",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const data = await fs.promises.readFile(fullPath);
    return new NextResponse(data, {
      status: 200,
      headers: {
        "Content-Type": getFontMimeType(file),
        ETag: etag,
        "Cache-Control": "private, max-age=86400, must-revalidate",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return NextResponse.json({ error: "字体文件不存在" }, { status: 404 });
    }
    return NextResponse.json({ error: "读取字体失败" }, { status: 500 });
  }
}
