import crypto from "node:crypto";
import path from "node:path";
import JSZip from "jszip";

export interface ConvertedTextEpubResult {
  epubBuffer: Buffer;
  title: string;
  author: string;
  language: string;
  chapterCount: number;
  sourceVariant: "txt" | "md";
}

interface ChapterEntry {
  id: string;
  filename: string;
  title: string;
  bodyXhtml: string;
}

function escapeXml(str: string): string {
  return str
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "")
    .replace(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
      ""
    )
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function isSafeHref(raw: string): boolean {
  const cleaned = raw.replace(/[\x00-\x20]/g, "").toLowerCase();
  if (!cleaned) return false;
  if (cleaned.startsWith("#")) return true;
  if (
    cleaned.startsWith("http://") ||
    cleaned.startsWith("https://") ||
    cleaned.startsWith("mailto:")
  ) {
    return true;
  }
  return false;
}

function isSafeImageSrc(raw: string): boolean {
  const cleaned = raw.replace(/[\x00-\x20]/g, "").toLowerCase();
  if (!cleaned) return false;
  if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) {
    return true;
  }
  if (/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,/i.test(cleaned)) {
    return true;
  }
  return false;
}

function looksLikeUtf16WithoutBom(buf: Buffer): "utf-16le" | "utf-16be" | null {
  const len = Math.min(buf.length - (buf.length % 2), 4096);
  if (len < 16) return null;
  let evenZero = 0;
  let oddZero = 0;
  for (let i = 0; i < len; i += 2) {
    if (buf[i] === 0) evenZero++;
    if (buf[i + 1] === 0) oddZero++;
  }
  const pairs = len / 2;
  if (oddZero / pairs > 0.35 && evenZero / pairs < 0.05) return "utf-16le";
  if (evenZero / pairs > 0.35 && oddZero / pairs < 0.05) return "utf-16be";
  return null;
}

/**
 * Decodes a text buffer with BOM detection, strict UTF-8 validation, and GB18030 fallback
 * (common for Chinese .txt ebooks). Rejects binary payloads containing excess NUL bytes
 * anywhere in the file (not just the leading 8 KB).
 */
export function decodeTextBuffer(buffer: Buffer): string {
  if (buffer.length === 0) {
    throw new Error("文本文件为空");
  }

  let text = "";
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xef &&
    buffer[1] === 0xbb &&
    buffer[2] === 0xbf
  ) {
    text = new TextDecoder("utf-8", { fatal: false }).decode(buffer.subarray(3));
  } else if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    text = new TextDecoder("utf-16le", { fatal: false }).decode(buffer.subarray(2));
  } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const sliced = buffer.subarray(2);
    const swapped = Buffer.alloc(sliced.length - (sliced.length % 2));
    for (let i = 0; i < swapped.length; i += 2) {
      swapped[i] = sliced[i + 1];
      swapped[i + 1] = sliced[i];
    }
    text = new TextDecoder("utf-16le", { fatal: false }).decode(swapped);
  } else {
    const sniffedUtf16 = looksLikeUtf16WithoutBom(buffer);
    if (sniffedUtf16 === "utf-16le") {
      text = new TextDecoder("utf-16le", { fatal: false }).decode(buffer);
    } else if (sniffedUtf16 === "utf-16be") {
      const swapped = Buffer.alloc(buffer.length - (buffer.length % 2));
      for (let i = 0; i < swapped.length; i += 2) {
        swapped[i] = buffer[i + 1];
        swapped[i + 1] = buffer[i];
      }
      text = new TextDecoder("utf-16le", { fatal: false }).decode(swapped);
    } else {
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      } catch {
        try {
          const gbText = new TextDecoder("gb18030", { fatal: false }).decode(buffer);
          // Big5 Traditional Chinese TXT is common for older ebooks and cannot be decoded by GB18030
          // (produces non-CJK PUA/radical mojibake silently). Strict Big5 rejects most GBK byte streams;
          // when both succeed, prefer Big5 only if it yields substantially more CJK ideographs.
          let big5Text: string | null = null;
          try {
            big5Text = new TextDecoder("big5", { fatal: true }).decode(buffer);
          } catch {
            big5Text = null;
          }
          if (big5Text) {
            const cjkCount = (s: string) =>
              (s.match(/[\u4e00-\u9fff]/g) || []).length;
            const gbCjk = cjkCount(gbText);
            const biCjk = cjkCount(big5Text);
            text =
              biCjk > gbCjk + Math.max(2, Math.floor(gbCjk * 0.08))
                ? big5Text
                : gbText;
          } else {
            text = gbText;
          }
        } catch {
          text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
        }
      }
    }
  }

  // Guard against binary files disguised with .txt/.md extension (scan entire text in 4 KB windows)
  const windowSize = 4096;
  for (let offset = 0; offset < text.length; offset += windowSize) {
    const end = Math.min(text.length, offset + windowSize);
    let nulCount = 0;
    for (let i = offset; i < end; i++) {
      if (text.charCodeAt(i) === 0) nulCount++;
    }
    if (nulCount >= 4 || (end - offset > 0 && nulCount / (end - offset) > 0.01)) {
      throw new Error("无效的文本文件（疑似二进制内容）");
    }
  }

  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function detectLanguage(text: string): string {
  const sample = text.slice(0, 4000);
  const cjk = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
  return cjk > Math.max(12, sample.length * 0.08) ? "zh" : "en";
}

// ─── TXT Chapter Splitting & Conversion ──────────────────────────────

const TXT_CHAPTER_HEADING_RE =
  /^\s*(?:第\s*[零〇一二三四五六七八九十百千万两\d]{1,9}\s*[章节回卷集部篇话幕节](?:\s+.*|[：:、].*|$)|(?:序章|序言|楔子|引子|前言|后记|尾声|番外|终章|结语)(?:\s+.*|[：:、].*|$)|(?:Chapter|CHAPTER|Part|PART|Book|BOOK|Prologue|Epilogue)\s+(?:[IVXLCDM]+|\d+)(?:[\s.:：-].*|$))/;

function splitParagraphsToXhtml(lines: string[]): string {
  const blocks: string[] = [];
  let acc: string[] = [];

  const flush = () => {
    if (acc.length === 0) return;
    const joined = acc.join(" ").trim();
    if (joined) {
      blocks.push(`<p>${escapeXml(joined)}</p>`);
    }
    acc = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flush();
      continue;
    }
    // In Chinese novels, each line is usually a standalone paragraph; treat each non-empty line as its own <p>
    flush();
    blocks.push(`<p>${escapeXml(trimmed)}</p>`);
  }
  flush();

  return blocks.join("\n");
}

function splitLongChapter(title: string, lines: string[], maxChars = 12000): Array<{ title: string; lines: string[] }> {
  const totalChars = lines.reduce((sum, l) => sum + l.length + 1, 0);
  if (totalChars <= maxChars * 1.4) {
    return [{ title, lines }];
  }
  const chunks: Array<{ title: string; lines: string[] }> = [];
  let buf: string[] = [];
  let bufChars = 0;
  let part = 1;

  for (const line of lines) {
    buf.push(line);
    bufChars += line.length + 1;
    if (bufChars >= maxChars && line.trim() === "") {
      chunks.push({
        title: part === 1 ? title : `${title}（续 ${part}）`,
        lines: buf,
      });
      buf = [];
      bufChars = 0;
      part++;
    } else if (bufChars >= maxChars * 1.25) {
      chunks.push({
        title: part === 1 ? title : `${title}（续 ${part}）`,
        lines: buf,
      });
      buf = [];
      bufChars = 0;
      part++;
    }
  }
  if (buf.length > 0 && buf.some((l) => l.trim().length > 0)) {
    chunks.push({
      title: part === 1 ? title : `${title}（续 ${part}）`,
      lines: buf,
    });
  }
  return chunks.length > 0 ? chunks : [{ title, lines }];
}

export async function convertTxtToEpub(
  buffer: Buffer,
  filename: string
): Promise<ConvertedTextEpubResult> {
  const text = decodeTextBuffer(buffer);
  const trimmedAll = text.trim();
  if (!trimmedAll) {
    throw new Error("文本文件内容为空");
  }

  const baseName =
    path.basename(filename).replace(/\.txt$/i, "").trim() || "未命名文本";
  let title = baseName;
  let author = "未知作者";
  const lines = text.split("\n");

  // Extract optional title/author metadata from leading 12 lines
  for (let i = 0; i < Math.min(12, lines.length); i++) {
    const line = lines[i].trim();
    const titleMatch = line.match(/^(?:书名|書名|Title)\s*[：:]\s*(.+)$/i);
    if (titleMatch && titleMatch[1].trim().length <= 80) {
      title = titleMatch[1].trim();
    }
    const authorMatch = line.match(/^(?:作者|Author)\s*[：:]\s*(.+)$/i);
    if (authorMatch && authorMatch[1].trim().length <= 60) {
      author = authorMatch[1].trim();
    }
  }

  // Detect chapters via heading regex
  const rawChapters: Array<{ title: string; lines: string[] }> = [];
  let currentTitle = "正文";
  let currentLines: string[] = [];

  for (const line of lines) {
    const t = line.trim();
    if (t.length > 0 && t.length <= 60 && TXT_CHAPTER_HEADING_RE.test(t)) {
      if (currentLines.some((l) => l.trim().length > 0)) {
        rawChapters.push({ title: currentTitle, lines: currentLines });
      }
      currentTitle = t;
      currentLines = [];
    } else {
      currentLines.push(line);
    }
  }
  if (currentLines.some((l) => l.trim().length > 0) || rawChapters.length === 0) {
    rawChapters.push({ title: currentTitle, lines: currentLines });
  }

  // If no headings were detected (single chapter), split neatly into readable sections
  const finalRaw: Array<{ title: string; lines: string[] }> = [];
  if (rawChapters.length === 1 && rawChapters[0].title === "正文") {
    const parts = splitLongChapter("正文", rawChapters[0].lines, 10000);
    parts.forEach((p, idx) => {
      finalRaw.push({
        title: parts.length === 1 ? title : `第 ${idx + 1} 节`,
        lines: p.lines,
      });
    });
  } else {
    for (const ch of rawChapters) {
      const split = splitLongChapter(ch.title, ch.lines, 18000);
      finalRaw.push(...split);
    }
  }

  const chapters: ChapterEntry[] = finalRaw.map((ch, idx) => {
    const num = String(idx + 1).padStart(4, "0");
    const body = splitParagraphsToXhtml(ch.lines);
    return {
      id: `ch${num}`,
      filename: `ch${num}.xhtml`,
      title: ch.title,
      bodyXhtml: `<h1>${escapeXml(ch.title)}</h1>\n${body || "<p>&#160;</p>"}`,
    };
  });

  const language = detectLanguage(trimmedAll);
  const epubBuffer = await buildEpub3Archive({
    title,
    author,
    language,
    description: "",
    tags: [],
    chapters,
  });

  return {
    epubBuffer,
    title,
    author,
    language,
    chapterCount: chapters.length,
    sourceVariant: "txt",
  };
}

// ─── Markdown → XHTML & EPUB 3 Conversion ────────────────────────────

interface MarkdownFrontmatter {
  title?: string;
  author?: string;
  language?: string;
  description?: string;
  tags?: string[];
}

function parseFrontmatter(text: string): {
  meta: MarkdownFrontmatter;
  body: string;
} {
  if (!text.startsWith("---\n")) return { meta: {}, body: text };
  const endIdx = text.indexOf("\n---\n", 4);
  if (endIdx < 0) return { meta: {}, body: text };
  const rawYaml = text.slice(4, endIdx);
  const body = text.slice(endIdx + 5);
  const meta: MarkdownFrontmatter = {};

  for (const line of rawYaml.split("\n")) {
    const m = line.match(/^\s*([a-zA-Z_-]+)\s*:\s*(.+?)\s*$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].replace(/^['"]|['"]$/g, "").trim();
    if (!val) continue;
    if (key === "title") meta.title = val;
    else if (key === "author" || key === "creator") meta.author = val;
    else if (key === "lang" || key === "language") meta.language = val;
    else if (key === "description" || key === "summary") meta.description = val;
    else if (key === "tags" || key === "keywords") {
      meta.tags = val
        .replace(/^\[|\]$/g, "")
        .split(/[,，]/)
        .map((s) => s.replace(/^['"]|['"]$/g, "").trim())
        .filter(Boolean);
    }
  }

  return { meta, body };
}

interface FenceState {
  char: "`" | "~";
  length: number;
  lang: string;
}

function matchFenceOpen(line: string): FenceState | null {
  const m = line.match(/^[ ]{0,3}(`{3,}|~{3,})([^\n]*)$/);
  if (!m) return null;
  const fence = m[1];
  const info = m[2].trim();
  const char = fence[0] as "`" | "~";
  // Per CommonMark, backtick fence info strings cannot contain backticks
  if (char === "`" && info.includes("`")) return null;
  const langToken = info.split(/\s+/)[0] || "";
  const lang = /^[a-zA-Z0-9_+#.-]+$/.test(langToken) ? langToken.toLowerCase() : "";
  return { char, length: fence.length, lang };
}

function isFenceClose(line: string, fence: FenceState): boolean {
  const re = new RegExp(`^[ ]{0,3}${fence.char}{${fence.length},}[ \\t]*$`);
  return re.test(line);
}

const MD_HEADING_RE = /^[ ]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;

function stripMarkdownForTitle(raw: string): string {
  return raw
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\[\^[a-zA-Z0-9_-]+\]/g, "")
    .replace(/(\*\*|__|~~|\*)/g, "")
    .trim();
}

function splitTableRow(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === "\\" && trimmed[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (trimmed[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += trimmed[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparatorLine(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

/**
 * Stack-safe emphasis formatter that guarantees balanced, well-formed XHTML even on
 * overlapping markers like `**a *b** c*`.
 */
function formatInlineEmphasis(escaped: string): string {
  const tokens = escaped.split(/(\*\*|__|~~|\*)/g);
  const stack: Array<{ marker: string; tag: string }> = [];
  const out: string[] = [];
  const tagMap: Record<string, string> = {
    "**": "strong",
    __: "strong",
    "~~": "del",
    "*": "em",
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const tag = tagMap[tok];
    if (!tag) {
      out.push(tok);
      continue;
    }

    // Check if an identical marker is already open on the stack
    const openIdx = stack.findLastIndex((s) => s.marker === tok);
    if (openIdx >= 0) {
      // Close inner tags cleanly before closing this marker, avoiding cross-nesting
      const toReopen: Array<{ marker: string; tag: string }> = [];
      for (let j = stack.length - 1; j > openIdx; j--) {
        const inner = stack.pop()!;
        out.push(`</${inner.tag}>`);
        toReopen.push(inner);
      }
      const match = stack.pop()!;
      out.push(`</${match.tag}>`);
      // Reopen unclosed inner tags only if their closing marker appears later
      for (const item of toReopen.reverse()) {
        if (tokens.slice(i + 1).includes(item.marker)) {
          stack.push(item);
          out.push(`<${item.tag}>`);
        }
      }
    } else if (tokens.slice(i + 1).includes(tok)) {
      // Avoid opening single `*` inside identifier-like text such as a*b*c
      if (tok === "*") {
        const prevChar = i > 0 ? tokens[i - 1].slice(-1) : "";
        if (/[a-zA-Z0-9_]/.test(prevChar)) {
          out.push(tok);
          continue;
        }
      }
      stack.push({ marker: tok, tag });
      out.push(`<${tag}>`);
    } else {
      out.push(tok);
    }
  }

  while (stack.length > 0) {
    out.push(`</${stack.pop()!.tag}>`);
  }
  return out.join("");
}

function renderMarkdownInline(
  raw: string,
  footnotesMap: Map<string, string>,
  usedFootnotes: Map<string, number>,
  allowFootnotes = true
): string {
  // Build an ASCII placeholder prefix guaranteed absent from input and safe under escapeXml
  let prefix = "INKLEAFPH";
  while (raw.includes(prefix)) {
    prefix += "X";
  }

  const placeholders: string[] = [];
  const stash = (html: string): string => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `${prefix}_${idx}_END`;
  };

  // 1. Protect inline code spans first (supports double-backtick spans containing single backticks)
  let text = raw.replace(/(`+)([\s\S]*?)\1/g, (full, _ticks: string, code: string) => {
    if (code.includes("\n")) return full;
    const trimmedCode =
      code.length >= 2 && code.startsWith(" ") && code.endsWith(" ")
        ? code.slice(1, -1)
        : code;
    return stash(`<code>${escapeXml(trimmedCode)}</code>`);
  });

  // 2. Escape remaining XML special chars (placeholder tokens use only [A-Z0-9_])
  text = escapeXml(text);

  // 3. Images ![alt](url) -> stash whole <img> so emphasis never mutates src/alt attributes
  text = text.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g,
    (_m, alt: string, src: string) => {
      const decodedSrc = src.replace(/&amp;/g, "&");
      if (!isSafeImageSrc(decodedSrc)) return alt;
      return stash(`<img src="${escapeXml(decodedSrc)}" alt="${alt}" />`);
    }
  );

  // 4. Links [label](url) -> stash whole <a> BEFORE footnotes so [text[^1]](url) never nests <a>
  text = text.replace(
    /\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g,
    (_m, label: string, href: string) => {
      const decodedHref = href.replace(/&amp;/g, "&");
      if (!isSafeHref(decodedHref)) return label;
      const safeLabel = formatInlineEmphasis(label);
      return stash(`<a href="${escapeXml(decodedHref)}">${safeLabel}</a>`);
    }
  );

  // 5. Footnote references [^id] (unique id per occurrence inside chapter)
  if (allowFootnotes) {
    text = text.replace(/\[\^([a-zA-Z0-9_-]+)\]/g, (full, fnId: string) => {
      if (!footnotesMap.has(fnId)) return full;
      const prevCount = usedFootnotes.get(fnId) || 0;
      const nextCount = prevCount + 1;
      usedFootnotes.set(fnId, nextCount);
      const safeId = escapeXml(fnId);
      const refId = nextCount === 1 ? `fnref-${safeId}` : `fnref-${safeId}-${nextCount}`;
      return stash(
        `<sup><a id="${refId}" href="#fn-${safeId}" epub:type="noteref" role="doc-noteref">[${safeId}]</a></sup>`
      );
    });
  }

  // 6. Balanced emphasis formatting on remaining plain text only
  text = formatInlineEmphasis(text);

  // 7. Restore placeholders (loop up to 3 passes for nested placeholders inside link labels)
  const restoreRe = new RegExp(`${prefix}_(\\d+)_END`, "g");
  for (let pass = 0; pass < 3; pass++) {
    if (!text.includes(prefix)) break;
    text = text.replace(restoreRe, (_m, idx: string) => {
      return placeholders[Number(idx)] ?? "";
    });
  }

  return text;
}

function renderMarkdownBlocks(
  lines: string[],
  footnotesMap: Map<string, string>,
  usedFootnotes: Map<string, number>,
  isRoot = true
): string {
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (CommonMark matching char & length)
    const fence = matchFenceOpen(line);
    if (fence) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !isFenceClose(lines[i], fence)) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const cls = fence.lang ? ` class="language-${escapeXml(fence.lang)}"` : "";
      out.push(`<pre><code${cls}>${escapeXml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // Heading #..###### (preserves trailing # without preceding whitespace, e.g. `# C#`)
    const headingMatch = line.match(MD_HEADING_RE);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderMarkdownInline(
        headingMatch[2],
        footnotesMap,
        usedFootnotes
      );
      out.push(`<h${level}>${content}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:[-*_]\s*){3,}$/.test(trimmed)) {
      out.push("<hr />");
      i++;
      continue;
    }

    // Blockquote (shares chapter-level usedFootnotes map; never emits nested footnote section)
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      const inner = renderMarkdownBlocks(
        quoteLines,
        footnotesMap,
        usedFootnotes,
        false
      );
      out.push(`<blockquote>${inner}</blockquote>`);
      continue;
    }

    // Pipe table (header + separator row)
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (
        i < lines.length &&
        lines[i].trim().includes("|") &&
        lines[i].trim() !== ""
      ) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers
        .map(
          (h) =>
            `<th>${renderMarkdownInline(h, footnotesMap, usedFootnotes)}</th>`
        )
        .join("")}</tr></thead>`;
      const tbody =
        rows.length > 0
          ? `<tbody>${rows
              .map(
                (r) =>
                  `<tr>${headers
                    .map(
                      (_h, ci) =>
                        `<td>${renderMarkdownInline(
                          r[ci] || "",
                          footnotesMap,
                          usedFootnotes
                        )}</td>`
                    )
                    .join("")}</tr>`
              )
              .join("")}</tbody>`
          : "";
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(
          `<li>${renderMarkdownInline(
            lines[i].replace(/^\s*[-*+]\s+/, ""),
            footnotesMap,
            usedFootnotes
          )}</li>`
        );
        i++;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(
          `<li>${renderMarkdownInline(
            lines[i].replace(/^\s*\d+\.\s+/, ""),
            footnotesMap,
            usedFootnotes
          )}</li>`
        );
        i++;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph (stop before headings, fences, quotes, lists, hr, or pipe table start)
    const paraLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== "") {
      if (
        matchFenceOpen(lines[i]) ||
        MD_HEADING_RE.test(lines[i]) ||
        /^\s*(?:>\s?|[-*+]\s+|\d+\.\s+|(?:[-*_]\s*){3,}$)/.test(lines[i])
      ) {
        break;
      }
      if (
        paraLines.length > 0 &&
        lines[i].includes("|") &&
        i + 1 < lines.length &&
        isTableSeparatorLine(lines[i + 1])
      ) {
        break;
      }
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length > 0) {
      out.push(
        `<p>${renderMarkdownInline(
          paraLines.join(" "),
          footnotesMap,
          usedFootnotes
        )}</p>`
      );
    } else {
      i++;
    }
  }

  // Emit EPUB 3 footnote section once at chapter root level
  if (isRoot && usedFootnotes.size > 0) {
    const emptyMap = new Map<string, string>();
    const emptyUsed = new Map<string, number>();
    out.push('<section class="footnotes" epub:type="footnotes"><hr />');
    for (const fnId of usedFootnotes.keys()) {
      const fnText = footnotesMap.get(fnId) || "";
      const safeId = escapeXml(fnId);
      const renderedFn = renderMarkdownInline(fnText, emptyMap, emptyUsed, false);
      out.push(
        `<aside id="fn-${safeId}" epub:type="footnote" role="doc-footnote"><p><strong>[${safeId}]</strong> ${renderedFn} <a href="#fnref-${safeId}">↩</a></p></aside>`
      );
    }
    out.push("</section>");
  }

  return out.join("\n");
}

export async function convertMarkdownToEpub(
  buffer: Buffer,
  filename: string
): Promise<ConvertedTextEpubResult> {
  const rawText = decodeTextBuffer(buffer);
  const { meta, body } = parseFrontmatter(rawText);
  if (!body.trim()) {
    throw new Error("Markdown 文件内容为空");
  }

  const baseName =
    path.basename(filename).replace(/\.(md|markdown)$/i, "").trim() ||
    "未命名文档";

  // Extract footnote definitions [^id]: text ONLY outside fenced code blocks
  const footnotesMap = new Map<string, string>();
  const cleanedLines: string[] = [];
  let activeFence: FenceState | null = null;
  for (const line of body.split("\n")) {
    if (activeFence) {
      if (isFenceClose(line, activeFence)) activeFence = null;
      cleanedLines.push(line);
      continue;
    }
    const opened = matchFenceOpen(line);
    if (opened) {
      activeFence = opened;
      cleanedLines.push(line);
      continue;
    }
    const fnDef = line.match(/^\[\^([a-zA-Z0-9_-]+)\]:\s*(.+)$/);
    if (fnDef) {
      footnotesMap.set(fnDef[1], fnDef[2].trim());
    } else {
      cleanedLines.push(line);
    }
  }

  // Determine title from frontmatter or first H1 (respecting CommonMark fences)
  let title = meta.title || baseName;
  let firstH1Idx = -1;
  activeFence = null;
  for (let i = 0; i < cleanedLines.length; i++) {
    const line = cleanedLines[i];
    if (activeFence) {
      if (isFenceClose(line, activeFence)) activeFence = null;
      continue;
    }
    const opened = matchFenceOpen(line);
    if (opened) {
      activeFence = opened;
      continue;
    }
    const h = line.match(MD_HEADING_RE);
    if (h && h[1].length === 1) {
      if (!meta.title) title = stripMarkdownForTitle(h[2]) || baseName;
      firstH1Idx = i;
      break;
    }
  }

  // Split into chapters at H1/H2 boundaries (respecting CommonMark fences)
  const sections: Array<{ title: string; lines: string[] }> = [];
  let curTitle = title;
  let curLines: string[] = [];
  activeFence = null;

  for (let i = 0; i < cleanedLines.length; i++) {
    const line = cleanedLines[i];
    if (activeFence) {
      if (isFenceClose(line, activeFence)) activeFence = null;
      curLines.push(line);
      continue;
    }
    const opened = matchFenceOpen(line);
    if (opened) {
      activeFence = opened;
      curLines.push(line);
      continue;
    }
    const heading = line.match(MD_HEADING_RE);
    if (heading && heading[1].length <= 2) {
      const cleanHeadingTitle = stripMarkdownForTitle(heading[2]) || curTitle;
      if (i === firstH1Idx && sections.length === 0 && !curLines.some((l) => l.trim())) {
        curTitle = cleanHeadingTitle;
        curLines.push(line);
        continue;
      }
      if (curLines.some((l) => l.trim())) {
        sections.push({ title: curTitle, lines: curLines });
      }
      curTitle = cleanHeadingTitle;
      curLines = [line];
      continue;
    }
    curLines.push(line);
  }
  if (curLines.some((l) => l.trim()) || sections.length === 0) {
    sections.push({ title: curTitle, lines: curLines });
  }

  const chapters: ChapterEntry[] = sections.map((sec, idx) => {
    const num = String(idx + 1).padStart(4, "0");
    const usedFootnotes = new Map<string, number>();
    const bodyXhtml = renderMarkdownBlocks(sec.lines, footnotesMap, usedFootnotes, true);
    return {
      id: `ch${num}`,
      filename: `ch${num}.xhtml`,
      title: sec.title,
      bodyXhtml: bodyXhtml || `<h1>${escapeXml(sec.title)}</h1><p>&#160;</p>`,
    };
  });

  const author = meta.author || "未知作者";
  const language = meta.language || detectLanguage(body);
  const epubBuffer = await buildEpub3Archive({
    title,
    author,
    language,
    description: meta.description || "",
    tags: meta.tags || [],
    chapters,
  });

  return {
    epubBuffer,
    title,
    author,
    language,
    chapterCount: chapters.length,
    sourceVariant: "md",
  };
}

// ─── Shared EPUB 3 Archive Builder ───────────────────────────────────

const BASE_EPUB_CSS = `body {
  line-height: 1.75;
  margin: 0;
  padding: 0;
}
h1, h2, h3, h4, h5, h6 {
  line-height: 1.35;
  margin: 1.2em 0 0.6em;
  font-weight: 600;
}
p {
  margin: 0.65em 0;
}
blockquote {
  margin: 0.9em 0;
  padding: 0.4em 1em;
  border-left: 3px solid rgba(128, 128, 128, 0.4);
  opacity: 0.9;
}
pre {
  overflow-x: auto;
  padding: 0.85em 1em;
  border-radius: 6px;
  background: rgba(128, 128, 128, 0.1);
  font-size: 0.88em;
  line-height: 1.55;
}
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
p code, li code {
  padding: 0.12em 0.35em;
  border-radius: 4px;
  background: rgba(128, 128, 128, 0.12);
  font-size: 0.9em;
}
table {
  border-collapse: collapse;
  width: 100%;
  margin: 1em 0;
  font-size: 0.92em;
}
th, td {
  border: 1px solid rgba(128, 128, 128, 0.3);
  padding: 0.45em 0.65em;
  text-align: left;
}
hr {
  border: 0;
  border-top: 1px solid rgba(128, 128, 128, 0.3);
  margin: 1.4em 0;
}
img {
  max-width: 100%;
  height: auto;
}
.footnotes {
  margin-top: 1.8em;
  font-size: 0.88em;
  opacity: 0.85;
}
`;

async function buildEpub3Archive(params: {
  title: string;
  author: string;
  language: string;
  description: string;
  tags: string[];
  chapters: ChapterEntry[];
}): Promise<Buffer> {
  const { title, author, language, description, tags, chapters } = params;
  const bookUid = `urn:uuid:${crypto.randomUUID()}`;
  const modified = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );

  zip.file("OEBPS/styles/base.css", BASE_EPUB_CSS);

  for (const ch of chapters) {
    const xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(
      language
    )}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeXml(ch.title)}</title>
  <link rel="stylesheet" type="text/css" href="styles/base.css" />
</head>
<body>
${ch.bodyXhtml}
</body>
</html>`;
    zip.file(`OEBPS/${ch.filename}`, xhtml);
  }

  // EPUB 3 Navigation Document
  const navItems = chapters
    .map(
      (ch) =>
        `      <li><a href="${escapeXml(ch.filename)}">${escapeXml(
          ch.title
        )}</a></li>`
    )
    .join("\n");
  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(
    language
  )}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeXml(title)}</title>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
${navItems}
    </ol>
  </nav>
</body>
</html>`;
  zip.file("OEBPS/nav.xhtml", navXhtml);

  // EPUB 2 NCX fallback for maximum reader compatibility
  const ncxPoints = chapters
    .map(
      (ch, idx) => `    <navPoint id="np-${idx + 1}" playOrder="${idx + 1}">
      <navLabel><text>${escapeXml(ch.title)}</text></navLabel>
      <content src="${escapeXml(ch.filename)}"/>
    </navPoint>`
    )
    .join("\n");
  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeXml(bookUid)}"/>
    <meta name="dtb:depth" content="1"/>
  </head>
  <docTitle><text>${escapeXml(title)}</text></docTitle>
  <navMap>
${ncxPoints}
  </navMap>
</ncx>`;
  zip.file("OEBPS/toc.ncx", tocNcx);

  const subjectXml = tags
    .map((t) => `    <dc:subject>${escapeXml(t)}</dc:subject>`)
    .join("\n");
  const descXml = description
    ? `    <dc:description>${escapeXml(description)}</dc:description>\n`
    : "";

  const manifestItems = [
    `    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    `    <item id="css-base" href="styles/base.css" media-type="text/css"/>`,
    ...chapters.map(
      (ch) =>
        `    <item id="${escapeXml(ch.id)}" href="${escapeXml(
          ch.filename
        )}" media-type="application/xhtml+xml"/>`
    ),
  ].join("\n");

  const spineItems = chapters
    .map((ch) => `    <itemref idref="${escapeXml(ch.id)}"/>`)
    .join("\n");

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">${escapeXml(bookUid)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:creator>${escapeXml(author)}</dc:creator>
    <dc:language>${escapeXml(language)}</dc:language>
${descXml}${subjectXml ? `${subjectXml}\n` : ""}    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
${manifestItems}
  </manifest>
  <spine toc="ncx">
${spineItems}
  </spine>
</package>`;
  zip.file("OEBPS/content.opf", contentOpf);

  return zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
}
