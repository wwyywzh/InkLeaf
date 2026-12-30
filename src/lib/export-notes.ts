import {
  Book,
  Bookmark,
  Highlight,
  HighlightColor,
  HighlightWithBook,
  NotesExportFormat,
} from "./types";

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

function formatIso(ts: number): string {
  try {
    return new Date(ts).toISOString();
  } catch {
    return "";
  }
}

function formatBlockquote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
}

function sortHighlightsByLocation<T extends Highlight>(highlights: T[]): T[] {
  return [...highlights].sort((a, b) => {
    const sa = a.anchor?.spineIndex ?? a.anchor?.page ?? Number.MAX_SAFE_INTEGER;
    const sb = b.anchor?.spineIndex ?? b.anchor?.page ?? Number.MAX_SAFE_INTEGER;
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
}

function csvCell(value: unknown): string {
  let str = value == null ? "" : String(value);
  // Mitigate spreadsheet formula injection (including leading-whitespace-prefixed formulas)
  if (/^[\t\r]|^\s*[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function stripLoneSurrogates(input: string): string {
  const maybeWellFormed = (
    input as string & { toWellFormed?: () => string }
  ).toWellFormed;
  if (typeof maybeWellFormed === "function") {
    return maybeWellFormed.call(input);
  }
  // Replace unpaired UTF-16 surrogates manually
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += input[i] + input[i + 1];
        i++;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // skip lone low surrogate
    } else {
      out += input[i];
    }
  }
  return out;
}

export function safeDownloadBasename(title: string, fallback = "book-notes"): string {
  const cleaned = stripLoneSurrogates(title)
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  const sliced = Array.from(cleaned).slice(0, 80).join("").trim();
  return sliced || fallback;
}

export function encodeRfc5987Value(value: string): string {
  const safe = stripLoneSurrogates(value);
  return encodeURIComponent(safe).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function parseExportFormat(raw: string | null): NotesExportFormat | null {
  if (!raw) return "md";
  const lower = raw.trim().toLowerCase();
  if (lower === "md" || lower === "markdown") return "md";
  if (lower === "json") return "json";
  if (lower === "csv") return "csv";
  return null;
}

export function getExportMeta(format: NotesExportFormat): {
  contentType: string;
  extension: string;
} {
  if (format === "json") {
    return { contentType: "application/json; charset=utf-8", extension: "json" };
  }
  if (format === "csv") {
    return { contentType: "text/csv; charset=utf-8", extension: "csv" };
  }
  return { contentType: "text/markdown; charset=utf-8", extension: "md" };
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
  if (book.series) {
    const idx = book.series_index != null ? ` #${book.series_index}` : "";
    lines.push(`- **系列**：${sanitizeInline(book.series)}${idx}`);
  }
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
    const ordered = sortHighlightsByLocation(highlights);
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

export function formatBookNotesJson(input: {
  book: Book;
  highlights: Highlight[];
  bookmarks: Bookmark[];
}): string {
  const { book, highlights, bookmarks } = input;
  const orderedHighlights = sortHighlightsByLocation(highlights);
  const orderedBookmarks = [...bookmarks].sort(
    (a, b) => a.percentage - b.percentage || a.created_at - b.created_at
  );
  return JSON.stringify(
    {
      version: 1,
      scope: "book",
      exportedAt: formatIso(Date.now()),
      book: {
        id: book.id,
        title: book.title,
        author: book.author,
        format: book.format || "epub",
        language: book.language || "",
        series: book.series || "",
        series_index: book.series_index ?? null,
        tags: book.tags || [],
        percentage: Math.round(book.percentage || 0),
      },
      highlights: orderedHighlights.map((h) => ({
        id: h.id,
        chapter_title: h.chapter_title,
        color: h.color,
        color_label: COLOR_LABEL[h.color] || h.color,
        text: h.text,
        note: h.note,
        cfi_range: h.cfi_range,
        created_at: formatIso(h.created_at),
        updated_at: formatIso(h.updated_at),
      })),
      bookmarks: orderedBookmarks.map((bm) => ({
        id: bm.id,
        label: bm.label,
        percentage: Math.round(bm.percentage || 0),
        cfi: bm.cfi,
        created_at: formatIso(bm.created_at),
      })),
    },
    null,
    2
  );
}

const CSV_HEADERS = [
  "类型",
  "书名",
  "作者",
  "章节",
  "颜色",
  "摘录内容",
  "批注笔记",
  "进度",
  "创建时间",
  "更新时间",
];

export function formatBookNotesCsv(input: {
  book: Book;
  highlights: Highlight[];
  bookmarks: Bookmark[];
}): string {
  const { book, highlights, bookmarks } = input;
  const rows: string[] = [CSV_HEADERS.map(csvCell).join(",")];

  for (const h of sortHighlightsByLocation(highlights)) {
    rows.push(
      [
        "划线",
        book.title,
        book.author || "未知作者",
        h.chapter_title || "",
        COLOR_LABEL[h.color] || h.color,
        h.text,
        h.note || "",
        h.anchor?.totalProgression != null
          ? `${Math.round(h.anchor.totalProgression * 100)}%`
          : "",
        formatDate(h.created_at),
        formatDate(h.updated_at),
      ]
        .map(csvCell)
        .join(",")
    );
  }

  const orderedBookmarks = [...bookmarks].sort(
    (a, b) => a.percentage - b.percentage || a.created_at - b.created_at
  );
  for (const bm of orderedBookmarks) {
    rows.push(
      [
        "书签",
        book.title,
        book.author || "未知作者",
        bm.label || "书签",
        "",
        "",
        "",
        `${Math.round(bm.percentage || 0)}%`,
        formatDate(bm.created_at),
        formatDate(bm.created_at),
      ]
        .map(csvCell)
        .join(",")
    );
  }

  return `\uFEFF${rows.join("\r\n")}\r\n`;
}

export function formatBookNotesExport(input: {
  book: Book;
  highlights: Highlight[];
  bookmarks: Bookmark[];
  format: NotesExportFormat;
}): { content: string; contentType: string; extension: string } {
  const meta = getExportMeta(input.format);
  if (input.format === "json") {
    return { content: formatBookNotesJson(input), ...meta };
  }
  if (input.format === "csv") {
    return { content: formatBookNotesCsv(input), ...meta };
  }
  return { content: formatBookNotesMarkdown(input), ...meta };
}

export interface LibraryNotesBundle {
  book: Book;
  highlights: Highlight[];
  bookmarks: Bookmark[];
}

export function buildLibraryNotesBundles(input: {
  books: Book[];
  highlights: HighlightWithBook[];
  bookmarks: Bookmark[];
  includeBookmarks?: boolean;
}): LibraryNotesBundle[] {
  const bookMap = new Map<string, Book>();
  for (const b of input.books) {
    bookMap.set(b.id, b);
  }

  const hlByBook = new Map<string, Highlight[]>();
  for (const h of input.highlights) {
    const list = hlByBook.get(h.book_id) || [];
    list.push(h);
    hlByBook.set(h.book_id, list);
  }

  const bmByBook = new Map<string, Bookmark[]>();
  if (input.includeBookmarks !== false) {
    for (const bm of input.bookmarks) {
      const list = bmByBook.get(bm.book_id) || [];
      list.push(bm);
      bmByBook.set(bm.book_id, list);
    }
  }

  const bookIds = new Set<string>([...hlByBook.keys(), ...bmByBook.keys()]);
  const sortable: Array<{ bundle: LibraryNotesBundle; latestAt: number }> = [];
  for (const bid of bookIds) {
    const book = bookMap.get(bid);
    if (!book) continue;
    const hls = sortHighlightsByLocation(hlByBook.get(bid) || []);
    const bms = [...(bmByBook.get(bid) || [])].sort(
      (a, b) => a.percentage - b.percentage || a.created_at - b.created_at
    );
    let latestAt = 0;
    for (const h of hls) {
      const ts = h.updated_at || h.created_at || 0;
      if (ts > latestAt) latestAt = ts;
    }
    for (const bm of bms) {
      const ts = bm.created_at || 0;
      if (ts > latestAt) latestAt = ts;
    }
    sortable.push({
      bundle: { book, highlights: hls, bookmarks: bms },
      latestAt,
    });
  }

  sortable.sort((a, b) => b.latestAt - a.latestAt);
  return sortable.map((item) => item.bundle);
}

export function formatLibraryNotesMarkdown(bundles: LibraryNotesBundle[]): string {
  const totalHighlights = bundles.reduce((sum, b) => sum + b.highlights.length, 0);
  const totalNotes = bundles.reduce(
    (sum, b) => sum + b.highlights.filter((h) => h.note.trim().length > 0).length,
    0
  );
  const totalBookmarks = bundles.reduce((sum, b) => sum + b.bookmarks.length, 0);

  const lines: string[] = [];
  lines.push("# 墨笺阅读 · 全库读书笔记");
  lines.push("");
  lines.push(`- **书籍数量**：${bundles.length} 本`);
  lines.push(`- **划线总数**：${totalHighlights} 条（含批注 ${totalNotes} 条）`);
  if (totalBookmarks > 0) {
    lines.push(`- **书签总数**：${totalBookmarks} 个`);
  }
  lines.push(`- **导出时间**：${formatDate(Date.now())}`);
  lines.push("");

  if (bundles.length === 0) {
    lines.push("*暂无划线、笔记或书签。*");
    lines.push("");
    return lines.join("\n");
  }

  lines.push("---");
  lines.push("");

  for (const { book, highlights, bookmarks } of bundles) {
    lines.push(`## 《${sanitizeInline(book.title) || "未命名书籍"}》`);
    lines.push("");
    lines.push(
      `> 作者：${sanitizeInline(book.author || "未知作者")} · 划线 ${
        highlights.length
      } 条${bookmarks.length > 0 ? ` · 书签 ${bookmarks.length} 个` : ""}`
    );
    lines.push("");

    if (highlights.length > 0) {
      const groups = new Map<string, Highlight[]>();
      for (const h of highlights) {
        const key = sanitizeInline(h.chapter_title || "") || "未分章节";
        const list = groups.get(key) || [];
        list.push(h);
        groups.set(key, list);
      }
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
          lines.push(
            `<sub>标记：${COLOR_LABEL[h.color] || h.color} · 记录于 ${formatDate(
              h.created_at
            )}</sub>`
          );
          lines.push("");
        }
      }
    }

    if (bookmarks.length > 0) {
      lines.push("### 书签");
      lines.push("");
      for (const bm of bookmarks) {
        const pct = Math.round(bm.percentage || 0);
        const label = sanitizeInline(bm.label || "") || "书签";
        lines.push(`- **${label}**（${pct}% · ${formatDate(bm.created_at)}）`);
      }
      lines.push("");
    }

    lines.push("---");
    lines.push("");
  }

  return lines.join("\n");
}

export function formatLibraryNotesJson(bundles: LibraryNotesBundle[]): string {
  const totalHighlights = bundles.reduce((sum, b) => sum + b.highlights.length, 0);
  const totalNotes = bundles.reduce(
    (sum, b) => sum + b.highlights.filter((h) => h.note.trim().length > 0).length,
    0
  );
  const totalBookmarks = bundles.reduce((sum, b) => sum + b.bookmarks.length, 0);

  return JSON.stringify(
    {
      version: 1,
      scope: "library",
      exportedAt: formatIso(Date.now()),
      stats: {
        books: bundles.length,
        highlights: totalHighlights,
        notes: totalNotes,
        bookmarks: totalBookmarks,
      },
      books: bundles.map(({ book, highlights, bookmarks }) => ({
        id: book.id,
        title: book.title,
        author: book.author,
        format: book.format || "epub",
        language: book.language || "",
        series: book.series || "",
        series_index: book.series_index ?? null,
        tags: book.tags || [],
        percentage: Math.round(book.percentage || 0),
        highlights: highlights.map((h) => ({
          id: h.id,
          chapter_title: h.chapter_title,
          color: h.color,
          color_label: COLOR_LABEL[h.color] || h.color,
          text: h.text,
          note: h.note,
          cfi_range: h.cfi_range,
          created_at: formatIso(h.created_at),
          updated_at: formatIso(h.updated_at),
        })),
        bookmarks: bookmarks.map((bm) => ({
          id: bm.id,
          label: bm.label,
          percentage: Math.round(bm.percentage || 0),
          cfi: bm.cfi,
          created_at: formatIso(bm.created_at),
        })),
      })),
    },
    null,
    2
  );
}

export function formatLibraryNotesCsv(bundles: LibraryNotesBundle[]): string {
  const rows: string[] = [CSV_HEADERS.map(csvCell).join(",")];

  for (const { book, highlights, bookmarks } of bundles) {
    for (const h of highlights) {
      rows.push(
        [
          "划线",
          book.title,
          book.author || "未知作者",
          h.chapter_title || "",
          COLOR_LABEL[h.color] || h.color,
          h.text,
          h.note || "",
          h.anchor?.totalProgression != null
            ? `${Math.round(h.anchor.totalProgression * 100)}%`
            : "",
          formatDate(h.created_at),
          formatDate(h.updated_at),
        ]
          .map(csvCell)
          .join(",")
      );
    }
    for (const bm of bookmarks) {
      rows.push(
        [
          "书签",
          book.title,
          book.author || "未知作者",
          bm.label || "书签",
          "",
          "",
          "",
          `${Math.round(bm.percentage || 0)}%`,
          formatDate(bm.created_at),
          formatDate(bm.created_at),
        ]
          .map(csvCell)
          .join(",")
      );
    }
  }

  return `\uFEFF${rows.join("\r\n")}\r\n`;
}

export function formatLibraryNotesExport(input: {
  books: Book[];
  highlights: HighlightWithBook[];
  bookmarks: Bookmark[];
  includeBookmarks?: boolean;
  format: NotesExportFormat;
}): { content: string; contentType: string; extension: string } {
  const bundles = buildLibraryNotesBundles(input);
  const meta = getExportMeta(input.format);
  if (input.format === "json") {
    return { content: formatLibraryNotesJson(bundles), ...meta };
  }
  if (input.format === "csv") {
    return { content: formatLibraryNotesCsv(bundles), ...meta };
  }
  return { content: formatLibraryNotesMarkdown(bundles), ...meta };
}
