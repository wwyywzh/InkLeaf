import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { listAllHighlights } from "@/lib/db";
import { HighlightColor } from "@/lib/types";

export const runtime = "nodejs";

const VALID_COLORS = new Set<HighlightColor>(["yellow", "green", "blue", "pink"]);

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const sp = req.nextUrl.searchParams;
  const q = sp.get("q")?.trim().toLowerCase() || "";
  const bookId = sp.get("bookId") || "";
  const rawColor = sp.get("color");
  const hasNote = sp.get("hasNote") === "1" || sp.get("hasNote") === "true";

  let color: HighlightColor | undefined;
  if (rawColor && rawColor !== "all") {
    if (!VALID_COLORS.has(rawColor as HighlightColor)) {
      return NextResponse.json({ error: "无效的高亮颜色筛选" }, { status: 400 });
    }
    color = rawColor as HighlightColor;
  }

  try {
    // Single DB query — derive summaries and filtered view from one snapshot
    const allHighlights = listAllHighlights();

    const filtered =
      q || bookId || color || hasNote
        ? allHighlights.filter((h) => {
            if (bookId && h.book_id !== bookId) return false;
            if (color && h.color !== color) return false;
            if (hasNote && !h.note.trim()) return false;
            if (!q) return true;
            return (
              h.text.toLowerCase().includes(q) ||
              h.note.toLowerCase().includes(q) ||
              h.chapter_title.toLowerCase().includes(q) ||
              h.book_title.toLowerCase().includes(q) ||
              h.book_author.toLowerCase().includes(q)
            );
          })
        : allHighlights;

    const bookSummaryMap = new Map<
      string,
      {
        id: string;
        title: string;
        author: string;
        cover_path: string | null;
        format: string;
        count: number;
        note_count: number;
        latest_at: number;
      }
    >();

    let totalNotes = 0;
    for (const h of allHighlights) {
      if (h.note.trim().length > 0) totalNotes += 1;
      const cur = bookSummaryMap.get(h.book_id);
      const ts = Math.max(h.updated_at || 0, h.created_at || 0);
      if (!cur) {
        bookSummaryMap.set(h.book_id, {
          id: h.book_id,
          title: h.book_title,
          author: h.book_author,
          cover_path: h.book_cover_path,
          format: h.book_format,
          count: 1,
          note_count: h.note.trim().length > 0 ? 1 : 0,
          latest_at: ts,
        });
      } else {
        cur.count += 1;
        if (h.note.trim().length > 0) cur.note_count += 1;
        if (ts > cur.latest_at) cur.latest_at = ts;
      }
    }

    const books = Array.from(bookSummaryMap.values()).sort(
      (a, b) => b.latest_at - a.latest_at
    );

    return NextResponse.json({
      highlights: filtered,
      books,
      stats: {
        totalHighlights: allHighlights.length,
        totalNotes,
        totalBooks: books.length,
        filteredCount: filtered.length,
      },
    });
  } catch (err) {
    console.error("Failed to load global notes:", err);
    return NextResponse.json({ error: "加载笔记失败" }, { status: 500 });
  }
}
