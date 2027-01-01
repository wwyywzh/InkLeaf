import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { getBookById, listAllAiMessages, listBookmarks, listHighlights } from "@/lib/db";
import {
  encodeRfc5987Value,
  formatBookNotesExport,
  parseExportFormat,
  safeDownloadBasename,
} from "@/lib/export-notes";

export const runtime = "nodejs";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const format = parseExportFormat(req.nextUrl.searchParams.get("format"));
  if (!format) {
    return NextResponse.json(
      { error: "不支持的导出格式（仅支持 md、json、csv）" },
      { status: 400 }
    );
  }

  try {
    const book = getBookById(id);
    if (!book) {
      return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
    }

    const highlights = listHighlights(id);
    const bookmarks = listBookmarks(id);
    const includeAi = req.nextUrl.searchParams.get("ai") !== "0";
    const aiMessages =
      format === "md" && includeAi ? listAllAiMessages(id) : [];
    const { content, contentType, extension } = formatBookNotesExport({
      book,
      highlights,
      bookmarks,
      format,
      aiMessages,
      includeAi,
    });

    const inline = req.nextUrl.searchParams.get("inline") === "1";
    const baseName = `${safeDownloadBasename(book.title)}-笔记.${extension}`;
    const asciiFallback = `book-notes.${extension}`;
    const encoded = encodeRfc5987Value(baseName);

    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };
    if (!inline) {
      headers[
        "Content-Disposition"
      ] = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
    }

    return new NextResponse(content, { status: 200, headers });
  } catch (err) {
    console.error("Failed to export book notes:", err);
    return NextResponse.json({ error: "导出笔记失败" }, { status: 500 });
  }
}
