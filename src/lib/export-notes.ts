import {
  AiMessage,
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

/** Collapse whitespace & case so the same quoted passage matches across highlights and AI context. */
function normalizeQuoteKey(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Escape Markdown syntax inside a blockquote quote so the quoted source renders literally. */
function escapeMarkdownInQuoteLine(line: string): string {
  let out = line.replace(/\\/g, "\\\\");
  out = out.replace(/([`*_[\]<>#|~])/g, "\\$1");
  out = out.replace(/^(\s*)([-+])(\s)/, "$1\\$2$3");
  out = out.replace(/^(\s*)(\d+)([.)])(\s)/, "$1$2\\$3$4");
  return out;
}

function formatEscapedBlockquote(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${escapeMarkdownInQuoteLine(line)}`)
    .join("\n");
}

/**
 * Prepare note / AI Markdown for embedding under a chapter heading:
 * - demote ATX headings so none rises above the chapter heading (never deeper than ######)
 * - namespace footnote labels/references to avoid collisions between multiple answers
 * - leave fenced code blocks untouched
 */
export function transformEmbeddedMarkdown(
  raw: string,
  minHeadingLevel: number,
  footnotePrefix = ""
): string {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");

  const fenceState = (line: string, cur: { active: boolean; char: string; len: number }) => {
    const m = line.match(/^\s*(`{3,}|~{3,})/);
    if (!m) return;
    if (!cur.active) {
      cur.active = true;
      cur.char = m[1][0];
      cur.len = m[1].length;
    } else if (
      m[1][0] === cur.char &&
      m[1].length >= cur.len &&
      /^\s*(`{3,}|~{3,})\s*$/.test(line)
    ) {
      cur.active = false;
      cur.char = "";
      cur.len = 0;
    }
  };

  let minLevel = 7;
  const scanFence = { active: false, char: "", len: 0 };
  for (const line of lines) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      fenceState(line, scanFence);
      continue;
    }
    if (scanFence.active) continue;
    const h = line.match(/^(#{1,6})(\s+)/);
    if (h) minLevel = Math.min(minLevel, h[1].length);
  }
  const delta = minLevel <= 6 ? Math.max(0, minHeadingLevel - minLevel) : 0;

  const out: string[] = [];
  const outFence = { active: false, char: "", len: 0 };
  for (const line of lines) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      fenceState(line, outFence);
      out.push(line);
      continue;
    }
    if (outFence.active) {
      out.push(line);
      continue;
    }
    let next = line;
    const hm = next.match(/^(#{1,6})(\s+.*)$/);
    if (hm) {
      const level = Math.min(6, hm[1].length + delta);
      next = `${"#".repeat(level)}${hm[2]}`;
    }
    if (footnotePrefix) {
      next = next.replace(/\[\^([^\]\s]+)\]/g, (_m, id: string) => `[^${footnotePrefix}${id}]`);
    }
    out.push(next);
  }
  return out.join("\n");
}

export interface AiQaPair {
  question: string;
  answer: string;
  mode: string;
  model?: string;
  created_at: number;
  chapter_title: string;
  context_text: string;
}

/** Pair each user message that carries quoted context with the following assistant reply in the same session. */
function buildAiQaPairs(messages: AiMessage[]): AiQaPair[] {
  const ordered = [...messages].sort((a, b) => a.created_at - b.created_at);
  const pairs: AiQaPair[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const m = ordered[i];
    if (m.role !== "user") continue;
    const ctx = (m.context_text || "").trim();
    if (!ctx) continue;
    let answer: AiMessage | undefined;
    for (let j = i + 1; j < ordered.length; j++) {
      const n = ordered[j];
      if (n.book_id !== m.book_id) continue;
      if ((n.session_id || "") !== (m.session_id || "")) continue;
      if (n.role === "user") break;
      if (n.role === "assistant" && n.content.trim()) {
        answer = n;
        break;
      }
    }
    if (!answer) continue;
    pairs.push({
      question: m.content.trim(),
      answer: answer.content.trim(),
      mode: m.mode || "chat",
      model: answer.model || m.model,
      created_at: m.created_at,
      chapter_title: m.chapter_title || "",
      context_text: ctx,
    });
  }
  return pairs;
}

interface ExportQuoteGroup {
  key: string;
  text: string;
  chapterTitle: string;
  hasHighlight: boolean;
  minOrder: number;
  blockOrder: number;
  progressionOrder: number;
  createdOrder: number;
  highlights: Highlight[];
  aiPairs: AiQaPair[];
}

function highlightLocationOrder(h: Highlight): number {
  return h.anchor?.spineIndex ?? h.anchor?.page ?? Number.MAX_SAFE_INTEGER;
}

function buildBookQuoteGroups(
  highlights: Highlight[],
  aiMessages: AiMessage[]
): ExportQuoteGroup[] {
  const groups = new Map<string, ExportQuoteGroup>();
  const chapterOrder = new Map<string, number>();

  for (const h of sortHighlightsByLocation(highlights)) {
    const chapter = sanitizeInline(h.chapter_title || "") || "未分章节";
    const chapterLoc = chapter === "未分章节" ? Number.MAX_SAFE_INTEGER : highlightLocationOrder(h);
    const prevChapterOrder = chapterOrder.get(chapter);
    if (prevChapterOrder === undefined || chapterLoc < prevChapterOrder) {
      chapterOrder.set(chapter, chapterLoc);
    }
    const key = `${chapter}\u0000${normalizeQuoteKey(h.text)}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        text: h.text,
        chapterTitle: chapter,
        hasHighlight: true,
        minOrder: highlightLocationOrder(h),
        blockOrder: h.anchor?.blockIndex ?? Number.MAX_SAFE_INTEGER,
        progressionOrder:
          h.anchor?.progression ??
          h.anchor?.totalProgression ??
          Number.MAX_SAFE_INTEGER,
        createdOrder: h.created_at,
        highlights: [],
        aiPairs: [],
      };
      groups.set(key, g);
    }
    g.highlights.push(h);
    g.createdOrder = Math.min(g.createdOrder, h.created_at);
    if (h.created_at && h.created_at < g.createdOrder) g.createdOrder = h.created_at;
  }

  for (const pair of buildAiQaPairs(aiMessages)) {
    const chapter =
      sanitizeInline(pair.chapter_title || "") ||
      "未分章节";
    const normText = normalizeQuoteKey(pair.context_text);
    const key = `${chapter}\u0000${normText}`;
    let g = groups.get(key);
    if (!g) {
      // If the AI question's chapter title was omitted but a highlight with the same quote exists, attach to it
      const anyChapterMatch = Array.from(groups.values()).find(
        (cand) =>
          normalizeQuoteKey(cand.text) === normText &&
          (chapter === "未分章节" || cand.chapterTitle === chapter)
      );
      if (anyChapterMatch) {
        anyChapterMatch.aiPairs.push(pair);
        anyChapterMatch.createdOrder = Math.min(
          anyChapterMatch.createdOrder,
          pair.created_at
        );
        continue;
      }
      g = {
        key,
        text: pair.context_text,
        chapterTitle: chapter,
        hasHighlight: false,
        minOrder: Number.MAX_SAFE_INTEGER,
        blockOrder: Number.MAX_SAFE_INTEGER,
        progressionOrder: Number.MAX_SAFE_INTEGER,
        createdOrder: pair.created_at,
        highlights: [],
        aiPairs: [],
      };
      groups.set(key, g);
      if (!chapterOrder.has(chapter)) {
        chapterOrder.set(chapter, Number.MAX_SAFE_INTEGER);
      }
    }
    g.aiPairs.push(pair);
    g.createdOrder = Math.min(g.createdOrder, pair.created_at);
  }

  return Array.from(groups.values()).sort((a, b) => {
    const ca = chapterOrder.get(a.chapterTitle) ?? Number.MAX_SAFE_INTEGER;
    const cb = chapterOrder.get(b.chapterTitle) ?? Number.MAX_SAFE_INTEGER;
    if (ca !== cb) return ca - cb;
    if (a.chapterTitle !== b.chapterTitle) {
      if (a.chapterTitle === "未分章节") return 1;
      if (b.chapterTitle === "未分章节") return -1;
      return a.chapterTitle.localeCompare(b.chapterTitle, "zh-Hans-CN");
    }
    if (a.hasHighlight !== b.hasHighlight) return a.hasHighlight ? -1 : 1;
    if (a.minOrder !== b.minOrder) return a.minOrder - b.minOrder;
    if (a.blockOrder !== b.blockOrder) return a.blockOrder - b.blockOrder;
    if (a.progressionOrder !== b.progressionOrder) {
      return a.progressionOrder - b.progressionOrder;
    }
    return a.createdOrder - b.createdOrder;
  });
}

function renderQuoteGroupsMarkdown(
  groups: ExportQuoteGroup[],
  lines: string[]
): void {
  let currentChapter = "";
  let embeddedSeq = 0;
  for (const group of groups) {
    if (group.chapterTitle !== currentChapter) {
      if (currentChapter) lines.push("");
      currentChapter = group.chapterTitle;
      lines.push(`### ${currentChapter}`);
      lines.push("");
    }
    lines.push(formatEscapedBlockquote(group.text));
    lines.push("");

    const sortedHighlights = [...group.highlights].sort((a, b) => a.created_at - b.created_at);
    let noteIndex = 0;
    for (const h of sortedHighlights) {
      const note = h.note.trim();
      if (!note) continue;
      noteIndex += 1;
      embeddedSeq += 1;
      const transformed = transformEmbeddedMarkdown(
        note,
        Math.min(6, 4),
        `n${embeddedSeq}-`
      );
      lines.push(`**笔记**：${transformed}`);
      lines.push("");
    }
    if (sortedHighlights.length > 0) {
      const colors: string[] = [];
      for (const h of sortedHighlights) {
        const label = COLOR_LABEL[h.color] || h.color;
        if (!colors.includes(label)) colors.push(label);
      }
      const earliest = Math.min(...sortedHighlights.map((h) => h.created_at));
      lines.push(
        `<sub>标记：${colors.join("、")} · 记录于 ${formatDate(earliest)}${
          sortedHighlights.length > 1 ? ` · 合并 ${sortedHighlights.length} 条同名摘录` : ""
        }</sub>`
      );
      lines.push("");
    }

    if (group.aiPairs.length > 0) {
      lines.push("**AI 问答**");
      lines.push("");
      group.aiPairs.forEach((pair, idx) => {
        embeddedSeq += 1;
        lines.push(`**问**：${sanitizeInline(pair.question)}`);
        lines.push("");
        lines.push(
          `*以下回答由 AI 生成${pair.model ? `（${pair.model}）` : ""}*`
        );
        lines.push("");
        lines.push(
          transformEmbeddedMarkdown(pair.answer, 4, `ai${embeddedSeq}-${idx + 1}-`)
        );
        lines.push("");
      });
    }
  }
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
  aiMessages?: AiMessage[];
}): string {
  const { book, highlights, bookmarks } = input;
  const aiMessages = input.aiMessages || [];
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

  if (highlights.length > 0 || aiMessages.length > 0) {
    const groups = buildBookQuoteGroups(highlights, aiMessages);
    lines.push("## 划线与笔记");
    lines.push("");
    renderQuoteGroupsMarkdown(groups, lines);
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
  aiMessages?: AiMessage[];
  includeAi?: boolean;
}): { content: string; contentType: string; extension: string } {
  const meta = getExportMeta(input.format);
  if (input.format === "json") {
    return { content: formatBookNotesJson(input), ...meta };
  }
  if (input.format === "csv") {
    return { content: formatBookNotesCsv(input), ...meta };
  }
  return {
    content: formatBookNotesMarkdown({
      book: input.book,
      highlights: input.highlights,
      bookmarks: input.bookmarks,
      aiMessages: input.includeAi === false ? [] : input.aiMessages,
    }),
    ...meta,
  };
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

export function formatLibraryNotesMarkdown(
  bundles: LibraryNotesBundle[],
  aiMessages: AiMessage[] = []
): string {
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

    const bookAiMessages = aiMessages.filter((m) => m.book_id === book.id);
    if (highlights.length > 0 || bookAiMessages.length > 0) {
      const groups = buildBookQuoteGroups(highlights, bookAiMessages);
      renderQuoteGroupsMarkdown(groups, lines);
      lines.push("");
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
  aiMessages?: AiMessage[];
  includeAi?: boolean;
}): { content: string; contentType: string; extension: string } {
  const bundles = buildLibraryNotesBundles(input);
  const meta = getExportMeta(input.format);
  if (input.format === "json") {
    return { content: formatLibraryNotesJson(bundles), ...meta };
  }
  if (input.format === "csv") {
    return { content: formatLibraryNotesCsv(bundles), ...meta };
  }
  return {
    content: formatLibraryNotesMarkdown(
      bundles,
      input.includeAi === false ? [] : input.aiMessages || []
    ),
    ...meta,
  };
}
