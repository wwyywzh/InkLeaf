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
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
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
  if (/^data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml);base64,/i.test(cleaned)) {
    return true;
  }
  return false;
}

/**
 * Decodes a text buffer with BOM detection, strict UTF-8 validation, and GB18030 fallback
 * (common for Chinese .txt ebooks). Rejects binary payloads containing excess NUL bytes.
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
    // Swap bytes for UTF-16BE
    const sliced = buffer.subarray(2);
    const swapped = Buffer.alloc(sliced.length - (sliced.length % 2));
    for (let i = 0; i < swapped.length; i += 2) {
      swapped[i] = sliced[i + 1];
      swapped[i + 1] = sliced[i];
    }
    text = new TextDecoder("utf-16le", { fatal: false }).decode(swapped);
  } else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      try {
        text = new TextDecoder("gb18030", { fatal: false }).decode(buffer);
      } catch {
        text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
      }
    }
  }

  // Guard against binary files disguised with .txt/.md extension
  const sample = text.slice(0, 8192);
  let nulCount = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample.charCodeAt(i) === 0) nulCount++;
  }
  if (sample.length > 0 && nulCount / sample.length > 0.01) {
    throw new Error("无效的文本文件（疑似二进制内容）");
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

function renderMarkdownInline(
  raw: string,
  footnotesMap: Map<string, string>,
  usedFootnotes: Set<string>
): string {
  // 1. Protect inline code spans first
  const codePlaceholders: string[] = [];
  let text = raw.replace(/`([^`]+)`/g, (_m, code: string) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<code>${escapeXml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // 2. Escape remaining XML special chars
  text = escapeXml(text);

  // 3. Images ![alt](url)
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_m, alt: string, src: string) => {
    const decodedSrc = src.replace(/&amp;/g, "&");
    if (!isSafeImageSrc(decodedSrc)) return alt;
    return `<img src="${escapeXml(decodedSrc)}" alt="${alt}" />`;
  });

  // 4. Footnote references [^id]
  text = text.replace(/\[\^([a-zA-Z0-9_-]+)\]/g, (full, fnId: string) => {
    if (!footnotesMap.has(fnId)) return full;
    usedFootnotes.add(fnId);
    const safeId = escapeXml(fnId);
    return `<sup><a id="fnref-${safeId}" href="#fn-${safeId}" epub:type="noteref" role="doc-noteref">[${safeId}]</a></sup>`;
  });

  // 5. Links [label](url)
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, href: string) => {
    const decodedHref = href.replace(/&amp;/g, "&");
    if (!isSafeHref(decodedHref)) return label;
    return `<a href="${escapeXml(decodedHref)}">${label}</a>`;
  });

  // 6. Bold, Italic, Strikethrough
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  text = text.replace(/(^|[^\w])\*([^*\n]+)\*(?!\w)/g, "$1<em>$2</em>");

  // 7. Restore inline code placeholders
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => {
    return codePlaceholders[Number(idx)] || "";
  });

  return text;
}

function renderMarkdownBlocks(
  lines: string[],
  footnotesMap: Map<string, string>
): string {
  const out: string[] = [];
  const usedFootnotes = new Set<string>();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block ```lang
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})\s*([a-zA-Z0-9_+#.-]*)\s*$/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = fenceMatch[2].toLowerCase();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const cls = lang ? ` class="language-${escapeXml(lang)}"` : "";
      out.push(`<pre><code${cls}>${escapeXml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // Heading #..######
    const headingMatch = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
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

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      const inner = renderMarkdownBlocks(quoteLines, footnotesMap);
      out.push(`<blockquote>${inner}</blockquote>`);
      continue;
    }

    // Pipe table (header + separator row)
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])
    ) {
      const parseCells = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = parseCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim() !== "") {
        rows.push(parseCells(lines[i]));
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

    // Paragraph (accumulate consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^\s*(?:#{1,6}\s+|`{3,}|~{3,}|>\s?|[-*+]\s+|\d+\.\s+|(?:[-*_]\s*){3,}$)/.test(
        lines[i]
      )
    ) {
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

  // Append EPUB 3 footnote asides for footnotes referenced in this chapter
  if (usedFootnotes.size > 0) {
    out.push('<section class="footnotes" epub:type="footnotes"><hr />');
    for (const fnId of usedFootnotes) {
      const fnText = footnotesMap.get(fnId) || "";
      const safeId = escapeXml(fnId);
      out.push(
        `<aside id="fn-${safeId}" epub:type="footnote" role="doc-footnote"><p><strong>[${safeId}]</strong> ${escapeXml(
          fnText
        )} <a href="#fnref-${safeId}">↩</a></p></aside>`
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

  // Extract footnote definitions [^id]: text anywhere in document
  const footnotesMap = new Map<string, string>();
  const cleanedLines: string[] = [];
  for (const line of body.split("\n")) {
    const fnDef = line.match(/^\[\^([a-zA-Z0-9_-]+)\]:\s*(.+)$/);
    if (fnDef) {
      footnotesMap.set(fnDef[1], fnDef[2].trim());
    } else {
      cleanedLines.push(line);
    }
  }

  // Determine title from frontmatter or first H1
  let title = meta.title || baseName;
  let firstH1Idx = -1;
  let inFence = false;
  for (let i = 0; i < cleanedLines.length; i++) {
    if (/^\s*(`{3,}|~{3,})/.test(cleanedLines[i])) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) {
      const h1 = cleanedLines[i].match(/^\s*#\s+(.+?)\s*#*\s*$/);
      if (h1) {
        if (!meta.title) title = h1[1].trim();
        firstH1Idx = i;
        break;
      }
    }
  }

  // Split into chapters at H1/H2 boundaries (ignoring headings inside code fences)
  const sections: Array<{ title: string; lines: string[] }> = [];
  let curTitle = title;
  let curLines: string[] = [];
  inFence = false;

  for (let i = 0; i < cleanedLines.length; i++) {
    const line = cleanedLines[i];
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      curLines.push(line);
      continue;
    }
    if (!inFence) {
      const heading = line.match(/^\s*(#{1,2})\s+(.+?)\s*#*\s*$/);
      if (heading) {
        if (i === firstH1Idx && sections.length === 0 && !curLines.some((l) => l.trim())) {
          curTitle = heading[2].trim();
          curLines.push(line);
          continue;
        }
        if (curLines.some((l) => l.trim())) {
          sections.push({ title: curTitle, lines: curLines });
        }
        curTitle = heading[2].trim();
        curLines = [line];
        continue;
      }
    }
    curLines.push(line);
  }
  if (curLines.some((l) => l.trim()) || sections.length === 0) {
    sections.push({ title: curTitle, lines: curLines });
  }

  const chapters: ChapterEntry[] = sections.map((sec, idx) => {
    const num = String(idx + 1).padStart(4, "0");
    const bodyXhtml = renderMarkdownBlocks(sec.lines, footnotesMap);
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
