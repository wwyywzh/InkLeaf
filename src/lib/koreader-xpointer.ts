import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { XMLParser } from "fast-xml-parser";
import type { Book, ReadingProgress } from "./types";

/**
 * Builds a real, resolvable crengine (KOReader) XPointer for a Web EPUB progress
 * record by inspecting the actual spine XHTML inside the EPUB archive.
 *
 * Why this exists: the legacy bridge emitted `/body/DocFragment[N]/body/p[K]`,
 * assuming paragraphs are direct children of `<body>` and that Web `blockIndex`
 * counts `<p>` tags. Most EPUBs nest paragraphs in `<div>`/`<section>` and Web
 * `blockIndex` counts all block tags (`p, h1..h6, li, ...`). The fabricated XPath
 * failed to resolve in KOReader and jumped to page 1.
 */

const BLOCK_TAGS = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "blockquote",
  "pre",
  "dd",
  "dt",
  "tr",
]);

interface XNode {
  tag: string; // "" for text nodes
  text?: string;
  attrs: Record<string, string>;
  children: XNode[];
  parent: XNode | null;
}

function buildTree(items: unknown, parent: XNode | null = null): XNode[] {
  if (!Array.isArray(items)) return [];
  const out: XNode[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (obj["#text"] !== undefined) {
      out.push({
        tag: "",
        text: String(obj["#text"]),
        attrs: {},
        children: [],
        parent,
      });
      continue;
    }
    for (const key of Object.keys(obj)) {
      if (key === ":@") continue;
      const attrs: Record<string, string> = {};
      const rawAttrs = obj[":@"];
      if (rawAttrs && typeof rawAttrs === "object") {
        for (const [ak, av] of Object.entries(rawAttrs as Record<string, unknown>)) {
          const name = ak.replace(/^@_/, "");
          attrs[name] = String(av);
        }
      }
      const node: XNode = {
        tag: key.toLowerCase(),
        attrs,
        children: [],
        parent,
      };
      node.children = buildTree(obj[key], node);
      out.push(node);
    }
  }
  return out;
}

function findFirstElement(node: XNode, tag: string): XNode | null {
  if (node.tag === tag) return node;
  for (const child of node.children) {
    if (!child.tag) continue;
    const found = findFirstElement(child, tag);
    if (found) return found;
  }
  return null;
}

function elementChildren(node: XNode): XNode[] {
  return node.children.filter((c) => c.tag !== "");
}

function collectBlocks(body: XNode): XNode[] {
  const blocks: XNode[] = [];
  const visit = (node: XNode) => {
    for (const child of node.children) {
      if (!child.tag) continue;
      if (BLOCK_TAGS.has(child.tag)) blocks.push(child);
      visit(child);
    }
  };
  visit(body);
  return blocks;
}

function normalizedText(node: XNode): string {
  const parts: string[] = [];
  const visit = (n: XNode) => {
    if (!n.tag && n.text) parts.push(n.text);
    for (const c of n.children) visit(c);
  };
  visit(node);
  return parts.join("").replace(/\s+/g, " ");
}

function elementXPathFromBody(body: XNode, target: XNode): string {
  const segments: string[] = [];
  let cur: XNode | null = target;
  while (cur && cur !== body) {
    const parent: XNode | null = cur.parent;
    if (!parent) break;
    const siblings = elementChildren(parent).filter((s) => s.tag === cur!.tag);
    const idx = siblings.indexOf(cur) + 1;
    segments.push(`${cur.tag}[${Math.max(1, idx)}]`);
    cur = parent;
  }
  return segments.reverse().join("/");
}

function resolveCfiElement(body: XNode, cfi: string): XNode | null {
  const m = cfi.match(/epubcfi\(([^)]*)\)/i);
  if (!m) return null;
  const bangIdx = m[1].indexOf("!");
  if (bangIdx < 0) return null;
  const after = m[1].slice(bangIdx + 1).split(",")[0];
  const stepRe = /\/(\d+)(?:\[([^\]]*)\])?/g;
  let match: RegExpExecArray | null;
  let cur: XNode = body;
  while ((match = stepRe.exec(after))) {
    const n = Number(match[1]);
    if (n % 2 === 1) {
      // Odd steps address a text node child; its containing element is `cur`.
      return cur;
    }
    const k = Math.floor(n / 2); // 1-based element-child position in CFI
    const els = elementChildren(cur);
    const next = els[k - 1];
    if (!next) return null;
    const assertion = match[2] || "";
    const idMatch = assertion.match(/id\s*=\s*["']?([^"'\]\s]+)/i);
    if (idMatch && next.attrs.id && next.attrs.id !== idMatch[1]) {
      return null;
    }
    cur = next;
  }
  return cur;
}

function parseCfiSpineIndex(cfi: string): number | null {
  const m = cfi.match(/epubcfi\(([^)]*)\)/i);
  if (!m) return null;
  const bangIdx = m[1].indexOf("!");
  const before = bangIdx >= 0 ? m[1].slice(0, bangIdx) : m[1];
  const nums = Array.from(before.matchAll(/\/(\d+)/g), (x) => Number(x[1]));
  if (nums.length < 2) return null;
  const last = nums[nums.length - 1];
  if (last % 2 !== 0) return null;
  return Math.max(0, Math.floor(last / 2) - 1);
}

function findSpineHrefInOpf(opfXml: string, spineIndex: number): string | null {
  try {
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
      removeNSPrefix: true,
      isArray: (tagName) => tagName === "item" || tagName === "itemref",
    });
    const parsed = parser.parse(opfXml) as {
      package?: {
        manifest?: { item?: Array<{ "@_id"?: string; "@_href"?: string }> };
        spine?: { itemref?: Array<{ "@_idref"?: string }> };
      };
    };
    const pkg = parsed.package;
    const items = pkg?.manifest?.item || [];
    const itemrefs = pkg?.spine?.itemref || [];
    const itemref = itemrefs[spineIndex];
    if (!itemref?.["@_idref"]) return null;
    const idref = itemref["@_idref"];
    const manifestItem = items.find((it) => it["@_id"] === idref);
    return manifestItem?.["@_href"] || null;
  } catch {
    return null;
  }
}

function resolveZipEntryPath(zip: JSZip, rawPath: string): string | null {
  const clean = rawPath.replace(/^\.\//, "");
  const decoded = (() => {
    try {
      return decodeURIComponent(clean);
    } catch {
      return clean;
    }
  })();
  const candidates = [rawPath, clean, decoded];
  for (const c of candidates) {
    if (zip.file(c)) return c;
  }
  const norm = path.posix.normalize(clean).replace(/^(\.\.\/)+/, "");
  if (zip.file(norm)) return norm;
  const lowerMap = new Map<string, string>();
  for (const name of Object.keys(zip.files)) {
    lowerMap.set(name.toLowerCase(), name);
    try {
      lowerMap.set(decodeURIComponent(name).toLowerCase(), name);
    } catch {
      // ignore
    }
  }
  return (
    lowerMap.get(norm.toLowerCase()) ||
    lowerMap.get(decoded.toLowerCase()) ||
    null
  );
}

const xpointerCache = new Map<string, string>();

async function computeRealXPointer(params: {
  filePath: string;
  spineIndex: number;
  progress: ReadingProgress;
}): Promise<string | null> {
  const { filePath, spineIndex, progress } = params;
  const anchor = progress.anchor;
  const cacheKey = `${filePath}:${progress.updated_at}:${progress.cfi}:${anchor?.blockIndex}:${anchor?.textQuote?.exact || ""}:${spineIndex}`;
  const cached = xpointerCache.get(cacheKey);
  if (cached) return cached;

  const zipBuf = await fs.promises.readFile(filePath);
  const zip = await JSZip.loadAsync(zipBuf);

  // Locate OPF via container.xml, falling back to any .opf entry
  let opfPath: string | null = null;
  const containerEntry = zip.file("META-INF/container.xml");
  if (containerEntry) {
    const containerXml = await containerEntry.async("string");
    const m = containerXml.match(/full-path\s*=\s*["']([^"']+\.opf)["']/i);
    if (m?.[1]) {
      opfPath = resolveZipEntryPath(zip, path.posix.normalize(m[1]));
    }
  }
  if (!opfPath) {
    opfPath = Object.keys(zip.files).find((n) => n.toLowerCase().endsWith(".opf")) || null;
  }
  if (!opfPath) return null;

  const opfEntry = zip.file(opfPath);
  if (!opfEntry) return null;
  const opfXml = await opfEntry.async("string");
  const href = findSpineHrefInOpf(opfXml, spineIndex);
  if (!href) return null;

  const cleanHref = href.split("#")[0];
  const entryPath = resolveZipEntryPath(
    zip,
    path.posix.normalize(path.posix.join(path.posix.dirname(opfPath), decodeURIComponentSafe(cleanHref)))
  );
  if (!entryPath) return null;
  const xhtmlEntry = zip.file(entryPath);
  if (!xhtmlEntry) return null;
  const xhtml = await xhtmlEntry.async("string");

  let parsed: unknown;
  const parserOpts = {
    preserveOrder: true,
    ignoreAttributes: false,
    removeNSPrefix: true,
    trimValues: false,
    htmlEntities: true,
  } as const;
  try {
    parsed = new XMLParser({ ...parserOpts, processEntities: true }).parse(xhtml);
  } catch {
    parsed = new XMLParser({ ...parserOpts, processEntities: false }).parse(xhtml);
  }

  const tree = buildTree(parsed);
  const docRoot = tree.find((n) => n.tag === "html") || tree[0];
  if (!docRoot) return null;
  const body = findFirstElement(docRoot, "body") || docRoot;
  const blocks = collectBlocks(body);

  let target: XNode | null = null;

  // 1. Exact CFI resolution inside chapter DOM
  if (progress.cfi) {
    target = resolveCfiElement(body, progress.cfi);
  }

  // 2. TextQuote exact snippet match (prefer candidate nearest to blockIndex)
  const quoteExact = anchor?.textQuote?.exact
    ?.replace(/\s+/g, " ")
    .trim();
  if (!target && quoteExact && quoteExact.length >= 2) {
    const needle = quoteExact.slice(0, 60);
    const matches = blocks.filter((b) => normalizedText(b).includes(needle));
    if (matches.length > 0) {
      if (typeof anchor?.blockIndex === "number" && matches.length > 1) {
        matches.sort(
          (a, b) =>
            Math.abs(blocks.indexOf(a) - anchor.blockIndex!) -
            Math.abs(blocks.indexOf(b) - anchor.blockIndex!)
        );
      }
      target = matches[0];
    }
  }

  // 3. Web blockIndex mapped through the same block set
  if (!target && typeof anchor?.blockIndex === "number") {
    const bi = Math.floor(anchor.blockIndex);
    if (bi >= 0 && bi < blocks.length) target = blocks[bi];
  }

  const relPath = target ? elementXPathFromBody(body, target) : "";
  const xpointer = `/body/DocFragment[${spineIndex + 1}]/body${relPath ? `/${relPath}` : ""}`;
  xpointerCache.set(cacheKey, xpointer);
  if (xpointerCache.size > 40) {
    const oldest = xpointerCache.keys().next().value;
    if (oldest) xpointerCache.delete(oldest);
  }
  return xpointer;
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export async function buildRealKoreaderXPointer(params: {
  book: Book;
  progress: ReadingProgress;
}): Promise<{ xpointer: string; spineIndex: number } | null> {
  const { book, progress } = params;
  if (book.format === "pdf") return null;

  const cfiSpine = progress.cfi ? parseCfiSpineIndex(progress.cfi) : null;
  const spineIndex = Math.max(
    0,
    cfiSpine ??
      anchorSpineOrProgress(anchorSpineOf(progress), progress.spine_index)
  );
  const docFragFallback = `/body/DocFragment[${spineIndex + 1}]/body`;

  try {
    const baseName = path.basename(book.file_path);
    const candidates = [book.file_path, path.resolve("data/books", baseName)];
    const envDataDir = process.env.DATA_DIR;
    if (envDataDir) candidates.push(path.join(envDataDir, "books", baseName));
    const existing = candidates.find((p) => {
      try {
        return fs.statSync(p).isFile();
      } catch {
        return false;
      }
    });
    if (existing) {
      const real = await computeRealXPointer({
        filePath: existing,
        spineIndex,
        progress,
      });
      if (real) return { xpointer: real, spineIndex };
    }
  } catch {
    // Fall back to chapter-root XPointer below
  }

  return { xpointer: docFragFallback, spineIndex };
}

function anchorSpineOf(progress: ReadingProgress): number | undefined {
  return progress.anchor?.spineIndex;
}

function anchorSpineOrProgress(a?: number, b?: number): number {
  if (typeof a === "number" && Number.isFinite(a) && a >= 0) return a;
  return b ?? 0;
}
