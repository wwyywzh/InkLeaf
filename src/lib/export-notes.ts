import { Book, Bookmark, Highlight, HighlightColor } from "./types";

const COLOR_LABEL: Record<HighlightColor, string> = {
  yellow: "琥珀",
  green: "青绿",
  blue: "蔚蓝",
  pink: "绯红",
};

function sanitizeInline(text: string): string {
  return text.replace(/[\r\n]+/g, " ").trim();
}

function formatDate(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function formatBlockquote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
}

/**
 * Formats a book's highlights, notes, and bookmarks as clean, portable Markdown
 * suitable for Obsidian, Notion, Logseq, or plain text archives.
 */
export function formatBookNotesMarkdown(input: {
  book: Book;
  highlights: Highlight[];
  bookmarks: Bookmark[];
}): string {
  const { book, highlights, bookmarks } = input;
  const lines: string[] = [];

  lines.push(`# ${sanitizeInline(book.title) || "未命名书籍"}`);
  lines.push("");
  lines.push(`- **作者**：${sanitizeInline(book.author || "未知作者")}`);
  if (typeof book.percentage === "number" && book.percentage > 0) {
    lines.push(`- **阅读进度**：${Math.round(book.percentage)}%`);
  }
  lines.push(`- **划线 / 笔记**：${highlights.length} 条`);
  if (bookmarks.length > 0) {
    lines.push(`- **书签**：${bookmarks.length} 个`);
  }
  lines.push(`- **导出时间**：${formatDate(Date.now())}`);
  lines.push("");
  lines.push("---");
  lines.push("");

  if (highlights.length === 0 && bookmarks.length === 0) {
    lines.push("*暂无划线、笔记或书签。*");
    lines.push("");
    return lines.join("\n");
  }

  if (highlights.length > 0) {
    // Total strict weak ordering: spineIndex -> blockIndex -> progression/totalProgression -> created_at
    const ordered = [...highlights].sort((a, b) => {
      const sa = a.anchor?.spineIndex ?? Number.MAX_SAFE_INTEGER;
      const sb = b.anchor?.spineIndex ?? Number.MAX_SAFE_INTEGER;
      if (sa !== sb) return sa - sb;

      const ba = a.anchor?.blockIndex ?? Number.MAX_SAFE_INTEGER;
      const bb = b.anchor?.blockIndex ?? Number.MAX_SAFE_INTEGER;
      if (ba !== bb) return ba - bb;

      const pa =
        a.anchor?.progression ??
        a.anchor?.totalProgression ??
        Number.MAX_SAFE_INTEGER;
      const pb =
        b.anchor?.progression ??
        b.anchor?.totalProgression ??
        Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;

      return a.created_at - b.created_at;
    });

    // Group by chapter title preserving first-seen order
    const groups = new Map<string, Highlight[]>();
    for (const h of ordered) {
      const key = sanitizeInline(h.chapter_title || "") || "未分章节";
      const list = groups.get(key) || [];
      list.push(h);
      groups.set(key, list);
    }

    lines.push("## 划线与笔记");
    lines.push("");

    for (const [chapter, items] of groups) {
      lines.push(`### ${chapter}`);
      lines.push("");
      for (const h of items) {
        lines.push(formatBlockquote(h.text));
        lines.push("");
        if (h.note.trim()) {
          lines.push(`**笔记**：${h.note.trim()}`);
          lines.push("");
        }
        const metaParts = [
          `标记：${COLOR_LABEL[h.color] || h.color}`,
          `记录于 ${formatDate(h.created_at)}`,
        ];
        lines.push(`<sub>${metaParts.join(" · ")}</sub>`);
        lines.push("");
      }
    }
  }

  if (bookmarks.length > 0) {
    const orderedBookmarks = [...bookmarks].sort(
      (a, b) => a.percentage - b.percentage || a.created_at - b.created_at
    );
    lines.push("## 书签");
    lines.push("");
    for (const bm of orderedBookmarks) {
      const pct = Math.round(bm.percentage || 0);
      const label = sanitizeInline(bm.label || "") || "书签";
      lines.push(`- **${label}**（${pct}% · ${formatDate(bm.created_at)}）`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
