import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { getBookById, listBookmarks, listHighlights } from "@/lib/db";
import { formatBookNotesMarkdown } from "@/lib/export-notes";

export const runtime = "nodejs";

function safeDownloadBasename(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\r\n\t]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "book-notes";
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const book = getBookById(id);
  if (!book) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  const highlights = listHighlights(id);
  const bookmarks = listBookmarks(id);
  const markdown = formatBookNotesMarkdown({ book, highlights, bookmarks });

  const inline = req.nextUrl.searchParams.get("inline") === "1";
  const baseName = `${safeDownloadBasename(book.title)}-笔记.md`;
  const asciiFallback = "book-notes.md";
  const encoded = encodeURIComponent(baseName);

  const headers: Record<string, string> = {
    "Content-Type": "text/markdown; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (!inline) {
    headers[
      "Content-Disposition"
    ] = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
  }

  return new NextResponse(markdown, { status: 200, headers });
}
