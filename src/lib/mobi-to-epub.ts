import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import {
  initKf8File,
  initMobiFile,
  type Kf8,
  type Mobi,
  type MobiTocItem,
} from "@lingo-reader/mobi-parser";

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".css": "text/css",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: "&#160;",
  iexcl: "&#161;",
  cent: "&#162;",
  pound: "&#163;",
  curren: "&#164;",
  yen: "&#165;",
  brvbar: "&#166;",
  sect: "&#167;",
  uml: "&#168;",
  copy: "&#169;",
  ordf: "&#170;",
  laquo: "&#171;",
  not: "&#172;",
  shy: "&#173;",
  reg: "&#174;",
  macr: "&#175;",
  deg: "&#176;",
  plusmn: "&#177;",
  middot: "&#183;",
  raquo: "&#187;",
  times: "&#215;",
  divide: "&#247;",
  ndash: "&#8211;",
  mdash: "&#8212;",
  lsquo: "&#8216;",
  rsquo: "&#8217;",
  sbquo: "&#8218;",
  ldquo: "&#8220;",
  rdquo: "&#8221;",
  bdquo: "&#8222;",
  dagger: "&#8224;",
  Dagger: "&#8225;",
  bull: "&#8226;",
  hellip: "&#8230;",
  prime: "&#8242;",
  Prime: "&#8243;",
  lsaquo: "&#8249;",
  rsaquo: "&#8250;",
  euro: "&#8364;",
  trade: "&#8482;",
  larr: "&#8592;",
  uarr: "&#8593;",
  rarr: "&#8594;",
  darr: "&#8595;",
  harr: "&#8596;",
  ensp: "&#8194;",
  emsp: "&#8195;",
  thinsp: "&#8201;",
  zwnj: "&#8204;",
  zwj: "&#8205;",
};

const XML_SAFE_ENTITIES = new Set(["amp", "lt", "gt", "quot", "apos"]);

function escapeXml(str: string): string {
  return str
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function isValidXml10CodePoint(cp: number): boolean {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

function normalizeXmlEntities(html: string): string {
  return html
    .replace(/&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);?/g, (match, name: string) => {
      if (!match.endsWith(";")) {
        return `&amp;${name}`;
      }
      if (name.startsWith("#x") || name.startsWith("#X")) {
        const cp = parseInt(name.slice(2), 16);
        return Number.isFinite(cp) && isValidXml10CodePoint(cp) ? match : "";
      }
      if (name.startsWith("#")) {
        const cp = parseInt(name.slice(1), 10);
        return Number.isFinite(cp) && isValidXml10CodePoint(cp) ? match : "";
      }
      if (XML_SAFE_ENTITIES.has(name)) return match;
      const mapped = NAMED_HTML_ENTITIES[name];
      if (mapped) return mapped;
      return `&amp;${name};`;
    })
    .replace(/&(?!(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);)/g, "&amp;");
}

const URL_ATTRS = new Set([
  "href",
  "src",
  "xlink:href",
  "action",
  "formaction",
  "poster",
  "data",
]);

function isSafeResourceUrl(rawVal: string): boolean {
  const val = rawVal.replace(/[\x00-\x20]/g, "").toLowerCase();
  if (!val) return true;
  if (val.startsWith("#") || val.startsWith("/") || val.startsWith("./") || val.startsWith("../")) {
    return true;
  }
  if (!val.includes(":")) return true;
  if (
    val.startsWith("http:") ||
    val.startsWith("https:") ||
    val.startsWith("mailto:") ||
    val.startsWith("filepos:")
  ) {
    return true;
  }
  if (/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,/i.test(val)) {
    return true;
  }
  return false;
}

function stripDangerousElements(markup: string): string {
  return markup
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi, "")
    .replace(/<iframe\b[^>]*\/?>/gi, "")
    .replace(/<object\b[^>]*>[\s\S]*?<\/object\s*>/gi, "")
    .replace(/<object\b[^>]*\/?>/gi, "")
    .replace(/<embed\b[^>]*\/?>/gi, "")
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject\s*>/gi, "")
    .replace(/<foreignObject\b[^>]*\/?>/gi, "")
    .replace(/<base\b[^>]*\/?>/gi, "")
    .replace(/<meta\b[^>]*\/?>/gi, "")
    .replace(/<\/?form\b[^>]*>/gi, "");
}

function sanitizeSvgMarkup(rawSvg: string): string {
  let svg = stripDangerousElements(
    rawSvg.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
  );
  // Remove inline event handlers and unsafe URL schemes in SVG attributes
  svg = svg.replace(
    /(<[a-zA-Z][a-zA-Z0-9:-]*\b)([^>]*?)(\/?>)/g,
    (_m, open: string, attrs: string, close: string) => {
      if (!attrs.trim()) return `${open}${close}`;
      const out: string[] = [];
      const attrRe =
        /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrs)) !== null) {
        const name = am[1];
        const lowerName = name.toLowerCase();
        if (lowerName.startsWith("on")) continue;
        const val = am[2] ?? am[3] ?? am[4] ?? "";
        if (URL_ATTRS.has(lowerName) && !isSafeResourceUrl(val)) continue;
        const escapedVal = val.replace(/</g, "&lt;").replace(/"/g, "&quot;");
        out.push(`${name}="${escapedVal}"`);
      }
      return out.length > 0 ? `${open} ${out.join(" ")}${close}` : `${open}${close}`;
    }
  );
  return svg;
}

/**
 * Inspects PalmDB + PalmDOC headers before invoking the parser so encrypted
 * or corrupted files fail fast with clear Chinese error messages.
 */
function inspectPalmMobiHeader(buffer: Buffer) {
  if (buffer.length < 96) {
    throw new Error("无效的 MOBI/AZW3 文件（文件过小）");
  }
  const typeCreator = buffer.subarray(60, 68).toString("ascii");
  if (typeCreator !== "BOOKMOBI" && typeCreator !== "TEXtREAd") {
    throw new Error(`不支持的电子书文件头（${typeCreator || "未知格式"}），请确认为未损坏的 MOBI/AZW3 文件`);
  }
  const numRecords = buffer.readUInt16BE(76);
  if (numRecords < 1 || buffer.length < 78 + 8) {
    throw new Error("MOBI/AZW3 记录表已损坏");
  }
  const record0Offset = buffer.readUInt32BE(78);
  if (record0Offset + 16 > buffer.length) {
    throw new Error("MOBI/AZW3 主记录偏移无效");
  }
  const encryption = buffer.readUInt16BE(record0Offset + 12);
  if (encryption !== 0) {
    throw new Error("该电子书受 DRM 加密保护，暂不支持导入，请先解密后再上传");
  }
}

/**
 * Fallback cover extraction directly from PalmDB EXTH (type 201/202) to handle
 * upstream mobi-parser's falsy `if (offset)` bug when coverOffset === 0.
 */
function extractFallbackCoverFromMobiBuffer(
  buffer: Buffer
): { data: Buffer; ext: string } | null {
  try {
    const numRecords = buffer.readUInt16BE(76);
    if (numRecords < 2 || buffer.length < 78 + numRecords * 8) return null;
    const getRecordBounds = (idx: number): [number, number] | null => {
      if (idx < 0 || idx >= numRecords) return null;
      const start = buffer.readUInt32BE(78 + idx * 8);
      const end =
        idx + 1 < numRecords
          ? buffer.readUInt32BE(78 + (idx + 1) * 8)
          : buffer.length;
      if (start >= buffer.length || end <= start || end > buffer.length) return null;
      return [start, end];
    };

    const rec0Bounds = getRecordBounds(0);
    if (!rec0Bounds) return null;
    const rec0 = buffer.subarray(rec0Bounds[0], rec0Bounds[1]);
    if (rec0.length < 132 || rec0.subarray(16, 20).toString("ascii") !== "MOBI") {
      return null;
    }
    const mobiHeaderLen = rec0.readUInt32BE(20);
    const firstImageIndex = rec0.readUInt32BE(108);
    const exthFlags = rec0.readUInt32BE(128);
    if (!(exthFlags & 0x40)) return null;

    const exthOffset = 16 + mobiHeaderLen;
    if (exthOffset + 12 > rec0.length) return null;
    if (rec0.subarray(exthOffset, exthOffset + 4).toString("ascii") !== "EXTH") {
      return null;
    }
    const exthCount = rec0.readUInt32BE(exthOffset + 8);
    let pos = exthOffset + 12;
    let coverOffset: number | null = null;
    let thumbOffset: number | null = null;

    for (let i = 0; i < exthCount && pos + 8 <= rec0.length; i++) {
      const recType = rec0.readUInt32BE(pos);
      const recLen = rec0.readUInt32BE(pos + 4);
      if (recLen < 8 || pos + recLen > rec0.length) break;
      if (recType === 201 && recLen >= 12) {
        const val = rec0.readUInt32BE(pos + 8);
        if (val < 0xffffffff) coverOffset = val;
      } else if (recType === 202 && recLen >= 12) {
        const val = rec0.readUInt32BE(pos + 8);
        if (val < 0xffffffff) thumbOffset = val;
      }
      pos += recLen;
    }

    const chosenOffset = coverOffset ?? thumbOffset;
    if (chosenOffset === null || firstImageIndex === 0xffffffff) return null;
    const imgBounds = getRecordBounds(firstImageIndex + chosenOffset);
    if (!imgBounds) return null;
    const img = buffer.subarray(imgBounds[0], imgBounds[1]);
    if (img.length < 16) return null;

    if (img[0] === 0xff && img[1] === 0xd8 && img[2] === 0xff) {
      return { data: Buffer.from(img), ext: ".jpg" };
    }
    if (img[0] === 0x89 && img[1] === 0x50 && img[2] === 0x4e && img[3] === 0x47) {
      return { data: Buffer.from(img), ext: ".png" };
    }
    if (img.subarray(0, 4).toString("ascii") === "GIF8") {
      return { data: Buffer.from(img), ext: ".gif" };
    }
    if (
      img.subarray(0, 4).toString("ascii") === "RIFF" &&
      img.subarray(8, 12).toString("ascii") === "WEBP"
    ) {
      return { data: Buffer.from(img), ext: ".webp" };
    }
    return null;
  } catch {
    return null;
  }
}

const VOID_TAGS_RE =
  /<(br|hr|img|wbr|col|area|input|param|source|track)\b([^>]*?)(\/?)>/gi;
const VOID_CLOSE_RE =
  /<\/(?:br|hr|img|wbr|col|area|input|param|source|track)\s*>/gi;

function sanitizeAndNormalizeHtmlBody(rawHtml: string): string {
  let html = rawHtml.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");

  // Extract body inner HTML if full HTML document was emitted
  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i);
  if (bodyMatch) {
    html = bodyMatch[1];
  } else {
    html = html
      .replace(/<!DOCTYPE[^>]*>/gi, "")
      .replace(/<\/?(?:html|head|body)\b[^>]*>/gi, "")
      .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, "")
      .replace(/<link\b[^>]*\/?>/gi, "");
  }

  // Strip unsafe active content (paired, whitespace-closing, and self-closing)
  html = stripDangerousElements(html);

  // Strip legacy MOBI-specific non-XHTML tags and undeclared XML namespace prefixes
  html = html
    .replace(/<mbp:pagebreak\s*\/?>/gi, '<hr class="inkleaf-pagebreak"/>')
    .replace(/<\/?mbp:[a-z0-9_-]+\b[^>]*>/gi, "")
    .replace(/<(\/?)[a-zA-Z][a-zA-Z0-9_-]*:([a-zA-Z][a-zA-Z0-9_-]*)\b/g, "<$1$2");

  // Strip stray closing tags for void elements (e.g. </br>, </img>)
  html = html.replace(VOID_CLOSE_RE, "");

  // Ensure HTML void elements are properly self-closed and lowercased for XHTML
  html = html.replace(
    VOID_TAGS_RE,
    (_m, tag: string, attrs: string) => `<${tag.toLowerCase()}${attrs}/>`
  );

  // Lowercase closing tags and strip trailing whitespace before '>'
  html = html.replace(
    /<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/g,
    (_m, tag: string) => `</${tag.toLowerCase()}>`
  );

  // Normalize opening tag casing & attributes in a single pass
  html = html.replace(
    /<([a-zA-Z][a-zA-Z0-9-]*)(\b[^>]*?)(\/?>)/g,
    (_m, tagName: string, attrs: string, close: string) => {
      const lowerTag = tagName.toLowerCase();
      if (!attrs.trim()) return `<${lowerTag}${close}`;
      const seen = new Set<string>();
      let aidSafeVal = "";
      const out: string[] = [];
      const attrRe =
        /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrs)) !== null) {
        const rawName = am[1];
        const lowerName = rawName.toLowerCase();
        // Drop event handlers, undeclared namespace attrs (except xml:lang / xml:space), and duplicates
        if (lowerName.startsWith("on") || lowerName === "xmlns" || lowerName.startsWith("xmlns:")) {
          continue;
        }
        if (lowerName.includes(":") && lowerName !== "xml:lang" && lowerName !== "xml:space") {
          continue;
        }
        if (seen.has(lowerName)) continue;
        seen.add(lowerName);

        const rawVal = am[2] ?? am[3] ?? am[4];
        if (rawVal !== undefined) {
          if (URL_ATTRS.has(lowerName) && !isSafeResourceUrl(rawVal)) {
            continue;
          }
          const safeVal = rawVal.replace(/</g, "&lt;").replace(/"/g, "&quot;");
          out.push(`${lowerName}="${safeVal}"`);
          if (lowerName === "aid") aidSafeVal = safeVal;
        } else {
          out.push(`${lowerName}="${lowerName}"`);
        }
      }
      // KF8 uses aid="..." for fragment anchors; mirror to id="..." so browsers/epub.js resolve #frag
      if (aidSafeVal && !seen.has("id")) {
        out.push(`id="${aidSafeVal}"`);
      }
      return out.length > 0
        ? `<${lowerTag} ${out.join(" ")}${close}`
        : `<${lowerTag}${close}`;
    }
  );

  html = normalizeXmlEntities(html);
  return html.trim() || "<p></p>";
}

const HTML_VOID_TAGS = new Set([
  "br", "hr", "img", "wbr", "col", "area", "input", "param", "source", "track", "meta", "link",
]);

function isLikelyWellFormedXmlFragment(fragment: string): boolean {
  // Lazy [^>]*? ensures trailing "/" of `<img .../>` is captured by group 2, not swallowed by attrs
  const stack: string[] = [];
  const tagRe = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^>]*?)?(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(fragment)) !== null) {
    if (m[0].startsWith("<!--")) continue;
    const isClosing = m[0].startsWith("</");
    const tag = m[1];
    if (isClosing) {
      if (HTML_VOID_TAGS.has(tag)) continue;
      if (stack.length === 0 || stack[stack.length - 1] !== tag) {
        return false;
      }
      stack.pop();
    } else {
      const isSelfClosing = m[2] === "/" || HTML_VOID_TAGS.has(tag);
      if (!isSelfClosing) stack.push(tag);
    }
  }
  return stack.length === 0;
}

/**
 * Forgiving tag balancer for malformed legacy MOBI HTML: preserves inline formatting
 * (<b>, <strong>, <i>, <em>), headings, links and tables while auto-closing optional
 * tags (<p>, <li>, <td>) and ignoring stray closing tags so output is well-formed XHTML.
 */
function repairHtmlTagBalance(html: string): string {
  const pBlockClosers = new Set([
    "address", "article", "aside", "blockquote", "div", "dl", "fieldset", "figcaption",
    "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr",
    "main", "nav", "ol", "p", "pre", "section", "table", "ul",
  ]);
  const stack: string[] = [];
  const out: string[] = [];
  const closeDownTo = (idx: number) => {
    while (stack.length > idx) {
      const t = stack.pop()!;
      out.push(`</${t}>`);
    }
  };
  const findInStack = (tags: string[]) => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (tags.includes(stack[i])) return i;
    }
    return -1;
  };

  const tokenRe = /<!--[\s\S]*?-->|<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^>]*?)?\/?>|[^<]+/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html)) !== null) {
    const tok = m[0];
    if (!tok.startsWith("<") || tok.startsWith("<!--")) {
      out.push(tok);
      continue;
    }
    const tm = tok.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>$/);
    if (!tm) continue;
    const isClosing = tm[1] === "/";
    const tag = tm[2];
    const isSelfClosing = tm[4] === "/" || HTML_VOID_TAGS.has(tag);

    if (HTML_VOID_TAGS.has(tag)) {
      out.push(`<${tag}${tm[3].trim() ? " " + tm[3].trim() : ""}/>`);
      continue;
    }
    if (isClosing) {
      const idx = findInStack([tag]);
      if (idx !== -1) closeDownTo(idx);
      continue;
    }
    // Auto-close HTML optional-close tags before opening the new block/list/table item
    if (tag === "p" || pBlockClosers.has(tag)) {
      const pIdx = findInStack(["p"]);
      if (pIdx !== -1) closeDownTo(pIdx);
    }
    if (tag === "li") {
      const liIdx = findInStack(["li", "ul", "ol"]);
      if (liIdx !== -1 && stack[liIdx] === "li") closeDownTo(liIdx);
    }
    if (tag === "td" || tag === "th") {
      const cellIdx = findInStack(["td", "th", "tr"]);
      if (cellIdx !== -1 && (stack[cellIdx] === "td" || stack[cellIdx] === "th")) closeDownTo(cellIdx);
    } else if (tag === "tr") {
      const prevTr = stack.lastIndexOf("tr");
      if (prevTr !== -1) closeDownTo(prevTr);
    }

    if (isSelfClosing) {
      out.push(`<${tag}${tm[3].trim() ? " " + tm[3].trim() : ""}/>`);
    } else {
      out.push(`<${tag}${tm[3].trim() ? " " + tm[3].trim() : ""}>`);
      stack.push(tag);
    }
  }
  while (stack.length > 0) out.push(`</${stack.pop()!}>`);
  return out.join("");
}

/**
 * Fallback serializer for severely malformed legacy MOBI HTML: preserves
 * paragraphs, headings, and images in guaranteed well-formed XHTML.
 */
function fallbackHtmlToSafeXhtml(html: string): string {
  const blocks: string[] = [];
  const tokens = html
    .replace(/<img\b([^>]*?)\/?>/gi, "\n__IMG__$1__ENDIMG__\n")
    .replace(/<(?:\/p|\/div|\/h[1-6]|\/li|\/blockquote|br\s*\/?|hr\s*\/?)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .split(/\n+/);

  for (const raw of tokens) {
    const line = raw.trim();
    if (!line) continue;
    const imgMatch = line.match(/^__IMG__([\s\S]*?)__ENDIMG__$/);
    if (imgMatch) {
      const srcMatch = imgMatch[1].match(/src\s*=\s*"([^"]+)"/i);
      if (srcMatch?.[1]) {
        blocks.push(`<p class="inkleaf-img"><img src="${escapeXml(srcMatch[1])}" alt=""/></p>`);
      }
      continue;
    }
    // Decode already-normalized XML entities before re-escaping cleanly
    const clean = line
      .replace(/&#160;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'");
    blocks.push(`<p>${escapeXml(clean)}</p>`);
  }
  return blocks.length > 0 ? blocks.join("\n") : "<p></p>";
}

function rewriteResourcePaths(
  content: string,
  resourceUrlMap: Map<string, string>,
  relativePrefix: string
): string {
  if (resourceUrlMap.size === 0) return content;
  let result = content;
  for (const [absPath, safeName] of resourceUrlMap.entries()) {
    const target = `${relativePrefix}${safeName}`;
    if (result.includes(absPath)) {
      result = result.split(absPath).join(target);
    }
    const posixAbs = absPath.replace(/\\/g, "/");
    if (posixAbs !== absPath && result.includes(posixAbs)) {
      result = result.split(posixAbs).join(target);
    }
    const encoded = encodeURI(posixAbs);
    if (encoded !== posixAbs && result.includes(encoded)) {
      result = result.split(encoded).join(target);
    }
  }
  return result;
}

interface ResolvedTocNode {
  label: string;
  href: string;
  children: ResolvedTocNode[];
}

function buildNavLiXml(nodes: ResolvedTocNode[], indent = "      "): string {
  if (nodes.length === 0) return "";
  return nodes
    .map((node) => {
      const childList =
        node.children.length > 0
          ? `\n${indent}  <ol>\n${buildNavLiXml(node.children, `${indent}    `)}\n${indent}  </ol>\n${indent}`
          : "";
      return `${indent}<li><a href="${escapeXml(node.href)}">${escapeXml(
        node.label
      )}</a>${childList}</li>`;
    })
    .join("\n");
}

function buildNcxNavPoints(
  nodes: ResolvedTocNode[],
  counter: { value: number },
  indent = "    "
): string {
  if (nodes.length === 0) return "";
  return nodes
    .map((node) => {
      const order = ++counter.value;
      const childrenXml =
        node.children.length > 0
          ? `\n${buildNcxNavPoints(node.children, counter, `${indent}  `)}\n${indent}`
          : "";
      return `${indent}<navPoint id="navPoint-${order}" playOrder="${order}">
${indent}  <navLabel><text>${escapeXml(node.label)}</text></navLabel>
${indent}  <content src="${escapeXml(node.href)}"/>${childrenXml}
${indent}</navPoint>`;
    })
    .join("\n");
}

export interface MobiConversionResult {
  epubBuffer: Buffer;
  sourceVariant: "kf8" | "mobi6";
  chapterCount: number;
}

/**
 * Converts a MOBI / AZW3 / AZW / PRC buffer directly into a standards-compliant
 * EPUB 3 (with EPUB 2 NCX fallback) Buffer in memory. Temporary parser scratch
 * resources are stored in an isolated os.tmpdir() folder and always deleted.
 */
function resolveSafeContainedFile(rawPath: string, realRootDir: string): string | null {
  if (!rawPath) return null;
  try {
    const candidate = path.resolve(rawPath);
    const lstat = fs.lstatSync(candidate);
    if (!lstat.isFile() || lstat.isSymbolicLink()) return null;
    const realPath = fs.realpathSync(candidate);
    if (!realPath.startsWith(realRootDir + path.sep)) return null;
    return realPath;
  } catch {
    return null;
  }
}

export async function convertMobiToEpub(
  buffer: Buffer,
  originalFilename: string
): Promise<MobiConversionResult> {
  inspectPalmMobiHeader(buffer);

  const ext = path.extname(originalFilename).toLowerCase() || ".mobi";
  const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-mobi-"));
  const tmpResourceDir = path.join(tmpWorkDir, "res");
  fs.mkdirSync(tmpResourceDir, { recursive: true });
  const realResourceDir = fs.realpathSync(tmpResourceDir);

  const tmpInputPath = path.join(tmpWorkDir, `book${ext}`);
  fs.writeFileSync(tmpInputPath, buffer);

  let parser: Kf8 | Mobi | null = null;
  let sourceVariant: "kf8" | "mobi6" = "mobi6";

  try {
    // Try KF8 first (handles AZW3 and combo MOBI+KF8 cleanly with full CSS/HTML)
    let kf8Candidate: Kf8 | null = null;
    try {
      kf8Candidate = await initKf8File(tmpInputPath, tmpResourceDir);
      const kf8Spine = kf8Candidate.getSpine();
      if (kf8Spine && kf8Spine.length > 0) {
        parser = kf8Candidate;
        sourceVariant = "kf8";
      } else {
        kf8Candidate.destroy();
      }
    } catch {
      try {
        kf8Candidate?.destroy();
      } catch {
        // ignore
      }
      // Not KF8 or classic MOBI6 — fall back to initMobiFile
    }

    if (!parser) {
      parser = await initMobiFile(tmpInputPath, tmpResourceDir);
      sourceVariant = "mobi6";
    }

    const meta = parser.getMetadata();
    const spine = parser.getSpine();
    if (!spine || spine.length === 0) {
      throw new Error("未能从该 MOBI/AZW3 文件中提取到任何章节内容");
    }

    const fallbackTitle =
      originalFilename.replace(/\.(mobi|azw3|azw|prc)$/i, "") || "未命名书籍";
    const title = (meta.title || "").trim() || fallbackTitle;
    const authors = (meta.author || [])
      .map((a) => String(a || "").trim())
      .filter(Boolean);
    const author = authors.length > 0 ? authors.join(", ") : "未知作者";
    const description = (meta.description || "").trim();
    const language = (meta.language || "").trim() || "zh-CN";
    const identifier =
      (meta.identifier || "").trim() || `urn:uuid:${crypto.randomUUID()}`;

    // Safely trigger cover extraction (handles missing EXTH and coverOffset === 0 fallback)
    let rawCoverPath = "";
    try {
      rawCoverPath = parser.getCoverImage() || "";
    } catch {
      rawCoverPath = "";
    }
    const containedCoverPath = resolveSafeContainedFile(
      rawCoverPath,
      realResourceDir
    );

    const rawChapters: Array<{
      id: string;
      filename: string;
      html: string;
      cssPaths: string[];
    }> = [];
    const chapterIdToFilename = new Map<string, string>();
    const cssPathToSafeName = new Map<string, string>();
    let cssCounter = 0;

    for (let i = 0; i < spine.length; i++) {
      const item = spine[i];
      let loaded: { html: string; css: Array<{ id: string; href: string }> } | undefined;
      try {
        loaded = parser.loadChapter(item.id);
      } catch {
        continue;
      }
      if (!loaded) continue;

      const filename = `ch_${String(rawChapters.length + 1).padStart(4, "0")}.xhtml`;
      chapterIdToFilename.set(item.id, filename);

      const cssPaths: string[] = [];
      for (const cssPart of loaded.css || []) {
        if (!cssPart?.href) continue;
        // Strict containment check prevents LFI via crafted KF8 <link> hrefs
        const safeAbsCss = resolveSafeContainedFile(cssPart.href, realResourceDir);
        if (!safeAbsCss) continue;
        if (!cssPathToSafeName.has(safeAbsCss)) {
          cssCounter += 1;
          cssPathToSafeName.set(
            safeAbsCss,
            `style_${String(cssCounter).padStart(3, "0")}.css`
          );
        }
        cssPaths.push(safeAbsCss);
      }

      rawChapters.push({
        id: item.id,
        filename,
        html: loaded.html || "",
        cssPaths,
      });
    }

    if (rawChapters.length === 0) {
      throw new Error("该 MOBI/AZW3 文件不包含可读取的章节正文");
    }

    // Scan extracted resources in tmpResourceDir (images, fonts, etc.) with collision-safe names
    const resourceAbsToSafeName = new Map<string, string>();
    const usedSafeNames = new Set<string>();
    const resourceFiles = fs.existsSync(realResourceDir)
      ? fs.readdirSync(realResourceDir)
      : [];

    let coverSafeName: string | null = null;

    for (const fileName of resourceFiles) {
      const safeAbsFile = resolveSafeContainedFile(
        path.join(realResourceDir, fileName),
        realResourceDir
      );
      if (!safeAbsFile) continue;
      if (cssPathToSafeName.has(safeAbsFile)) continue; // CSS handled separately
      const stat = fs.lstatSync(safeAbsFile);
      if (!stat.isFile() || stat.size === 0) continue;

      const fileExt = path.extname(fileName).toLowerCase() || ".bin";
      if (!MIME_BY_EXT[fileExt]) continue;

      const baseStem = path
        .basename(fileName, path.extname(fileName))
        .replace(/[^a-zA-Z0-9._-]/g, "_") || "res";
      let safeName = `${baseStem}${fileExt}`;
      let suffix = 2;
      while (usedSafeNames.has(safeName.toLowerCase())) {
        safeName = `${baseStem}_${suffix++}${fileExt}`;
      }
      usedSafeNames.add(safeName.toLowerCase());

      resourceAbsToSafeName.set(safeAbsFile, safeName);
      // Also map unresolved tmpResourceDir path alias if different (e.g. symlinked /var -> /private/var)
      const aliasPath = path.resolve(tmpResourceDir, fileName);
      if (aliasPath !== safeAbsFile) {
        resourceAbsToSafeName.set(aliasPath, safeName);
      }
      if (containedCoverPath && safeAbsFile === containedCoverPath) {
        coverSafeName = safeName;
      }
    }

    // Build EPUB archive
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

    const manifestItems: string[] = [];
    const spineItemRefs: string[] = [];

    // Add resources (images/fonts), deduplicating alias keys and sanitizing SVG
    let resIdx = 0;
    const packagedSafeNames = new Set<string>();
    for (const [absFile, safeName] of resourceAbsToSafeName.entries()) {
      if (packagedSafeNames.has(safeName)) continue;
      packagedSafeNames.add(safeName);
      const fileExt = path.extname(safeName).toLowerCase();
      if (fileExt === ".svg") {
        let svgText = fs.readFileSync(absFile, "utf8");
        svgText = rewriteResourcePaths(svgText, resourceAbsToSafeName, "./");
        svgText = sanitizeSvgMarkup(svgText);
        zip.file(`OEBPS/resources/${safeName}`, svgText);
      } else {
        const data = fs.readFileSync(absFile);
        zip.file(`OEBPS/resources/${safeName}`, data);
      }
      const mediaType = MIME_BY_EXT[fileExt] || "application/octet-stream";
      const isCover = coverSafeName === safeName;
      const itemId = isCover ? "cover-image" : `res_${++resIdx}`;
      const propsAttr = isCover ? ' properties="cover-image"' : "";
      manifestItems.push(
        `    <item id="${itemId}" href="resources/${escapeXml(safeName)}" media-type="${mediaType}"${propsAttr}/>`
      );
    }

    // Fallback cover extraction for coverOffset === 0 (upstream mobi-parser falsy check)
    if (!coverSafeName) {
      const fallbackCover = extractFallbackCoverFromMobiBuffer(buffer);
      if (fallbackCover) {
        let fallbackName = `cover_fallback${fallbackCover.ext}`;
        let idx = 2;
        while (usedSafeNames.has(fallbackName.toLowerCase())) {
          fallbackName = `cover_fallback_${idx++}${fallbackCover.ext}`;
        }
        coverSafeName = fallbackName;
        zip.file(`OEBPS/resources/${fallbackName}`, fallbackCover.data);
        manifestItems.push(
          `    <item id="cover-image" href="resources/${escapeXml(fallbackName)}" media-type="${
            MIME_BY_EXT[fallbackCover.ext] || "image/jpeg"
          }" properties="cover-image"/>`
        );
      }
    }

    // Add CSS files (rewriting any embedded font/image paths inside CSS)
    let styleManifestIdx = 0;
    for (const [absCss, safeCssName] of cssPathToSafeName.entries()) {
      let cssText = fs.readFileSync(absCss, "utf8");
      cssText = rewriteResourcePaths(cssText, resourceAbsToSafeName, "../resources/");
      zip.file(`OEBPS/styles/${safeCssName}`, cssText);
      manifestItems.push(
        `    <item id="css_${++styleManifestIdx}" href="styles/${escapeXml(safeCssName)}" media-type="text/css"/>`
      );
    }

    // Helper to resolve internal MOBI/KF8 hrefs to EPUB chapter targets
    const resolveInternalHref = (
      rawHref: string,
      prefixTextDir: boolean
    ): string | null => {
      if (!rawHref) return null;
      try {
        const resolved = parser?.resolveHref(rawHref);
        if (!resolved?.id || !chapterIdToFilename.has(resolved.id)) return null;
        const fname = chapterIdToFilename.get(resolved.id)!;
        const base = prefixTextDir ? `text/${fname}` : fname;
        if (sourceVariant === "kf8" && resolved.selector) {
          const anchorMatch = resolved.selector.match(
            /(?:id|name|aid)="([^"]+)"/i
          );
          if (anchorMatch?.[1] && !anchorMatch[1].startsWith("filepos:")) {
            return `${base}#${anchorMatch[1]}`;
          }
        }
        return base;
      } catch {
        return null;
      }
    };

    // Add XHTML chapters
    for (let i = 0; i < rawChapters.length; i++) {
      const ch = rawChapters[i];
      let bodyHtml = rewriteResourcePaths(
        ch.html,
        resourceAbsToSafeName,
        "../resources/"
      );
      // Rewrite internal MOBI (filepos:) and KF8 (kindle:) links to valid EPUB chapter hrefs
      bodyHtml = bodyHtml.replace(
        /\bhref\s*=\s*(?:"((?:filepos:|kindle:)[^"]*)"|'((?:filepos:|kindle:)[^']*)')/gi,
        (full, dq: string | undefined, sq: string | undefined) => {
          const rawLink = dq || sq || "";
          const target = resolveInternalHref(rawLink, false);
          return target ? `href="${escapeXml(target)}"` : full;
        }
      );
      bodyHtml = sanitizeAndNormalizeHtmlBody(bodyHtml);
      if (!isLikelyWellFormedXmlFragment(bodyHtml)) {
        bodyHtml = repairHtmlTagBalance(bodyHtml);
      }
      if (!isLikelyWellFormedXmlFragment(bodyHtml)) {
        bodyHtml = fallbackHtmlToSafeXhtml(bodyHtml);
      }

      const cssLinks = ch.cssPaths
        .map((absCss) => cssPathToSafeName.get(absCss))
        .filter((name): name is string => Boolean(name))
        .map(
          (safeCssName) =>
            `  <link rel="stylesheet" type="text/css" href="../styles/${escapeXml(safeCssName)}"/>`
        )
        .join("\n");

      const xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${escapeXml(language)}">
<head>
  <meta charset="UTF-8"/>
  <title>${escapeXml(title)}</title>
${cssLinks}
</head>
<body>
${bodyHtml}
</body>
</html>`;

      zip.file(`OEBPS/text/${ch.filename}`, xhtml);
      const itemId = `ch_${i + 1}`;
      manifestItems.push(
        `    <item id="${itemId}" href="text/${escapeXml(ch.filename)}" media-type="application/xhtml+xml"/>`
      );
      spineItemRefs.push(`    <itemref idref="${itemId}"/>`);
    }

    // Resolve TOC tree to EPUB text/*.xhtml hrefs
    const resolveTocTree = (items: MobiTocItem[] | undefined): ResolvedTocNode[] => {
      if (!items || items.length === 0) return [];
      const out: ResolvedTocNode[] = [];
      for (const item of items) {
        const label = (item.label || "").trim();
        const targetHref =
          (item.href ? resolveInternalHref(item.href, true) : null) ||
          `text/${rawChapters[0].filename}`;
        const children = resolveTocTree(item.children);
        if (label || children.length > 0) {
          out.push({
            label: label || "章节",
            href: targetHref,
            children,
          });
        }
      }
      return out;
    };

    let tocNodes = resolveTocTree(parser.getToc());
    if (tocNodes.length === 0) {
      tocNodes = rawChapters.map((ch, idx) => ({
        label: rawChapters.length === 1 ? title : `第 ${idx + 1} 节`,
        href: `text/${ch.filename}`,
        children: [],
      }));
    }

    // Add EPUB 3 nav.xhtml
    const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(language)}">
<head>
  <meta charset="UTF-8"/>
  <title>目录</title>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
${buildNavLiXml(tocNodes)}
    </ol>
  </nav>
</body>
</html>`;
    zip.file("OEBPS/nav.xhtml", navXhtml);
    manifestItems.unshift(
      `    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`
    );

    // Add EPUB 2 toc.ncx
    const ncxCounter = { value: 0 };
    const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeXml(identifier)}"/>
    <meta name="dtb:depth" content="2"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(title)}</text></docTitle>
  <navMap>
${buildNcxNavPoints(tocNodes, ncxCounter)}
  </navMap>
</ncx>`;
    zip.file("OEBPS/toc.ncx", tocNcx);
    manifestItems.unshift(
      `    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`
    );

    // Add content.opf
    const modifiedIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const coverMetaTag = coverSafeName
      ? `\n    <meta name="cover" content="cover-image"/>`
      : "";
    const subjectTags = Array.isArray(meta.subject)
      ? meta.subject.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 40)
      : [];
    const subjectXml = subjectTags.length
      ? `\n    ${subjectTags.map((t) => `<dc:subject>${escapeXml(t)}</dc:subject>`).join("\n    ")}`
      : "";
    const opfXml = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${escapeXml(identifier)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:creator>${escapeXml(author)}</dc:creator>
    <dc:language>${escapeXml(language)}</dc:language>
    <dc:description>${escapeXml(description)}</dc:description>${subjectXml}
    <meta property="dcterms:modified">${modifiedIso}</meta>${coverMetaTag}
  </metadata>
  <manifest>
${manifestItems.join("\n")}
  </manifest>
  <spine toc="ncx">
${spineItemRefs.join("\n")}
  </spine>
</package>`;
    zip.file("OEBPS/content.opf", opfXml);

    const epubBuffer = await zip.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });

    return {
      epubBuffer,
      sourceVariant,
      chapterCount: rawChapters.length,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      err instanceof RangeError ||
      /offset is outside|bounds of the dataview|out of range/i.test(msg)
    ) {
      throw new Error("MOBI/AZW3 文件数据已损坏或记录不完整，无法导入");
    }
    throw err;
  } finally {
    try {
      parser?.destroy();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpWorkDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}
