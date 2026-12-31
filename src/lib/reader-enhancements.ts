import { isSafeRegexPattern } from "./regex-safety";
import type {
  ChineseConversionMode,
  ReaderTheme,
  TextFilterRule,
} from "./types";

// ─── 1. Non-Destructive Chinese Simplified / Traditional Conversion ──

type ConvertFn = (text: string) => string;

let s2tConverterPromise: Promise<ConvertFn> | null = null;
let t2sConverterPromise: Promise<ConvertFn> | null = null;

// Stores each text node's original unmodified text so repeated switches never drift.
const originalTextMap = new WeakMap<Text, string>();
// Per-document monotonic generation counter to cancel stale async conversions.
const docConversionGen = new WeakMap<Document, number>();

async function getChineseConverter(
  mode: Exclude<ChineseConversionMode, "none">
): Promise<ConvertFn> {
  if (mode === "s2t") {
    if (!s2tConverterPromise) {
      s2tConverterPromise = import("opencc-js/cn2t")
        .then((mod) => {
          const OpenCC = (mod.default || mod) as {
            Converter: (opts: { from: string; to: string }) => ConvertFn;
          };
          // Use character-level cn -> t mapping so string length & CFI offsets stay intact
          return OpenCC.Converter({ from: "cn", to: "t" });
        })
        .catch((err) => {
          s2tConverterPromise = null;
          throw err;
        });
    }
    return s2tConverterPromise;
  }
  if (!t2sConverterPromise) {
    t2sConverterPromise = import("opencc-js/t2cn")
      .then((mod) => {
        const OpenCC = (mod.default || mod) as {
          Converter: (opts: { from: string; to: string }) => ConvertFn;
        };
        return OpenCC.Converter({ from: "t", to: "cn" });
      })
      .catch((err) => {
        t2sConverterPromise = null;
        throw err;
      });
  }
  return t2sConverterPromise;
}

const SKIP_TEXT_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "CODE",
  "PRE",
  "KBD",
  "SAMP",
  "SVG",
]);

function isInsideSkippedTag(node: Node): boolean {
  let cur: Element | null = node.parentElement;
  while (cur) {
    if (SKIP_TEXT_TAGS.has(cur.tagName)) return true;
    cur = cur.parentElement;
  }
  return false;
}

function restoreOriginalChineseText(doc: Document): void {
  const body = doc.body;
  if (!body || !body.hasAttribute("data-inkleaf-s2t")) return;
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let cur = walker.nextNode();
  while (cur) {
    const textNode = cur as Text;
    if (originalTextMap.has(textNode)) {
      const orig = originalTextMap.get(textNode) ?? "";
      if (textNode.nodeValue !== orig) {
        textNode.nodeValue = orig;
      }
    }
    cur = walker.nextNode();
  }
  body.removeAttribute("data-inkleaf-s2t");
}

export async function applyChineseConversion(
  doc: Document,
  mode: ChineseConversionMode,
  expectedGen?: number
): Promise<void> {
  const body = doc.body;
  if (!body) return;

  const gen = expectedGen ?? (docConversionGen.get(doc) || 0) + 1;
  docConversionGen.set(doc, gen);

  restoreOriginalChineseText(doc);
  if (mode === "none") return;

  const converter = await getChineseConverter(mode);
  // Abort if another conversion / enhancement pass started while loading opencc-js
  if (docConversionGen.get(doc) !== gen) return;

  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let cur = walker.nextNode();
  while (cur) {
    const textNode = cur as Text;
    if (
      textNode.nodeValue &&
      textNode.nodeValue.trim().length > 0 &&
      !isInsideSkippedTag(textNode)
    ) {
      nodes.push(textNode);
    }
    cur = walker.nextNode();
  }

  for (const node of nodes) {
    if (!originalTextMap.has(node)) {
      originalTextMap.set(node, node.nodeValue || "");
    }
    const orig = originalTextMap.get(node) ?? "";
    const next = converter(orig);
    if (node.nodeValue !== next) {
      node.nodeValue = next;
    }
  }

  body.setAttribute("data-inkleaf-s2t", mode);
}

// ─── 2. Theme-Aware Lightweight Code Syntax Highlighting ─────────────

const CODE_HL_STYLE_ID = "inkleaf-code-hl-style";
// Keep raw code in a WeakMap instead of duplicating up to 60 KB in DOM attributes
const rawCodeMap = new WeakMap<HTMLElement, string>();

const CODE_KEYWORDS = new Set([
  "abstract", "as", "async", "await", "break", "case", "catch", "class",
  "const", "continue", "debugger", "default", "defer", "def", "del", "delete",
  "do", "elif", "else", "enum", "except", "export", "extends", "false",
  "finally", "fn", "for", "from", "func", "function", "go", "goto", "if",
  "impl", "import", "in", "instanceof", "interface", "is", "lambda", "let",
  "loop", "match", "mod", "mut", "namespace", "new", "nil", "none", "None",
  "not", "null", "or", "override", "package", "pass", "private", "protected",
  "pub", "public", "raise", "readonly", "return", "self", "Self", "static",
  "struct", "super", "switch", "this", "throw", "trait", "true", "True",
  "False", "try", "type", "typeof", "undefined", "unsafe", "use", "using",
  "val", "var", "void", "where", "while", "with", "yield",
  "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET",
  "DELETE", "CREATE", "TABLE", "INDEX", "JOIN", "LEFT", "RIGHT", "INNER",
  "GROUP", "ORDER", "BY", "LIMIT", "OFFSET", "AND", "OR", "NOT", "NULL",
]);

const HASH_COMMENT_LANGS = new Set([
  "py", "python", "sh", "bash", "zsh", "shell", "yaml", "yml", "rb", "ruby",
  "pl", "perl", "r", "toml", "ini", "cfg", "conf", "makefile", "make", "dockerfile",
  "docker", "nginx", "powershell", "ps1", "awk", "cmake",
]);

const DASH_COMMENT_LANGS = new Set(["sql", "lua", "haskell", "hs", "ada"]);

function buildTokenRegex(lang: string): RegExp {
  const parts = ["\\/\\/[^\\n]*", "\\/\\*[\\s\\S]*?\\*\\/"];
  if (HASH_COMMENT_LANGS.has(lang)) {
    parts.push("#[^\\n]*");
  }
  if (DASH_COMMENT_LANGS.has(lang)) {
    parts.push("--[ \\t][^\\n]*");
  }
  // Keep strings single-line for single/double quotes so apostrophes & Rust lifetimes don't swallow lines
  parts.push(
    '"(?:\\\\.|[^"\\\\\\n])*"',
    "'(?:\\\\.|[^'\\\\\\n])*'",
    "`(?:\\\\.|[^`\\\\])*`",
    "\\b0x[0-9a-fA-F_]+\\b",
    "\\b\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b",
    "\\b[A-Za-z_$][A-Za-z0-9_$]*\\b"
  );
  return new RegExp(`(${parts.join("|")})`, "g");
}

function detectCodeLanguage(codeEl: HTMLElement): string {
  const cls = `${codeEl.className || ""} ${codeEl.parentElement?.className || ""}`.toLowerCase();
  const m = cls.match(/(?:language|lang)-([a-z0-9_+#.-]+)/);
  return m?.[1] || "";
}

function buildCodeThemeCss(theme: ReaderTheme): string {
  const baseBlock = `
pre.inkleaf-code-block { border-radius: 6px; padding: 0.85em 1em; overflow-x: auto; }
pre.inkleaf-code-block code, pre.inkleaf-code-block code span { font-family: inherit !important; line-height: inherit !important; }
`;
  if (theme === "dark") {
    return `${baseBlock}
pre.inkleaf-code-block { background: rgba(255,255,255,0.06) !important; border: 1px solid rgba(255,255,255,0.1); }
pre.inkleaf-code-block .inkleaf-tok-comment { color: #8f96a3 !important; font-style: italic !important; }
pre.inkleaf-code-block .inkleaf-tok-string { color: #86efac !important; }
pre.inkleaf-code-block .inkleaf-tok-keyword { color: #c4b5fd !important; font-weight: 600 !important; }
pre.inkleaf-code-block .inkleaf-tok-number { color: #fdba74 !important; }
pre.inkleaf-code-block .inkleaf-tok-type { color: #7dd3fc !important; }
pre.inkleaf-code-block .inkleaf-tok-fn { color: #93c5fd !important; }
`;
  }
  if (theme === "sepia") {
    return `${baseBlock}
pre.inkleaf-code-block { background: rgba(63,50,34,0.06) !important; border: 1px solid rgba(63,50,34,0.14); }
pre.inkleaf-code-block .inkleaf-tok-comment { color: #8c785c !important; font-style: italic !important; }
pre.inkleaf-code-block .inkleaf-tok-string { color: #2f6f4e !important; }
pre.inkleaf-code-block .inkleaf-tok-keyword { color: #7c3f1d !important; font-weight: 600 !important; }
pre.inkleaf-code-block .inkleaf-tok-number { color: #9a5216 !important; }
pre.inkleaf-code-block .inkleaf-tok-type { color: #2e5d7b !important; }
pre.inkleaf-code-block .inkleaf-tok-fn { color: #4c4a8a !important; }
`;
  }
  return `${baseBlock}
pre.inkleaf-code-block { background: rgba(24,24,27,0.045) !important; border: 1px solid rgba(24,24,27,0.1); }
pre.inkleaf-code-block .inkleaf-tok-comment { color: #71717a !important; font-style: italic !important; }
pre.inkleaf-code-block .inkleaf-tok-string { color: #15803d !important; }
pre.inkleaf-code-block .inkleaf-tok-keyword { color: #6d28d9 !important; font-weight: 600 !important; }
pre.inkleaf-code-block .inkleaf-tok-number { color: #c2410c !important; }
pre.inkleaf-code-block .inkleaf-tok-type { color: #0369a1 !important; }
pre.inkleaf-code-block .inkleaf-tok-fn { color: #1d4ed8 !important; }
`;
}

function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function highlightCodeString(raw: string, lang: string): string {
  const tokenRe = buildTokenRegex(lang);
  let out = "";
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(raw)) !== null) {
    if (m.index > lastIndex) {
      out += escapeHtmlText(raw.slice(lastIndex, m.index));
    }
    const tok = m[0];
    let cls = "";
    if (
      tok.startsWith("//") ||
      tok.startsWith("/*") ||
      (HASH_COMMENT_LANGS.has(lang) && tok.startsWith("#")) ||
      (DASH_COMMENT_LANGS.has(lang) && tok.startsWith("--"))
    ) {
      cls = "inkleaf-tok-comment";
    } else if (
      tok.startsWith('"') ||
      tok.startsWith("'") ||
      tok.startsWith("`")
    ) {
      cls = "inkleaf-tok-string";
    } else if (/^\d|^0x/i.test(tok)) {
      cls = "inkleaf-tok-number";
    } else if (CODE_KEYWORDS.has(tok)) {
      cls = "inkleaf-tok-keyword";
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(tok)) {
      cls = "inkleaf-tok-type";
    } else if (raw[m.index + tok.length] === "(") {
      cls = "inkleaf-tok-fn";
    }

    if (cls) {
      out += `<span class="${cls}">${escapeHtmlText(tok)}</span>`;
    } else {
      out += escapeHtmlText(tok);
    }
    lastIndex = m.index + tok.length;
  }

  if (lastIndex < raw.length) {
    out += escapeHtmlText(raw.slice(lastIndex));
  }
  return out;
}

export function applyCodeSyntaxHighlight(
  doc: Document,
  enabled: boolean,
  theme: ReaderTheme
): void {
  const head = doc.head || doc.documentElement;
  let styleEl = doc.getElementById(CODE_HL_STYLE_ID) as HTMLStyleElement | null;

  if (!enabled) {
    styleEl?.remove();
    doc.querySelectorAll<HTMLElement>("pre code").forEach((el) => {
      if (rawCodeMap.has(el)) {
        el.textContent = rawCodeMap.get(el) ?? "";
        rawCodeMap.delete(el);
        el.removeAttribute("data-inkleaf-hl");
        el.closest("pre")?.classList.remove("inkleaf-code-block");
      }
    });
    return;
  }

  if (!styleEl && head) {
    styleEl = doc.createElement("style");
    styleEl.id = CODE_HL_STYLE_ID;
    head.appendChild(styleEl);
  }
  if (styleEl) {
    styleEl.textContent = buildCodeThemeCss(theme);
  }

  doc.querySelectorAll<HTMLElement>("pre code").forEach((codeEl) => {
    // Respect already-highlighted publisher code blocks unless highlighted by us
    if (!rawCodeMap.has(codeEl) && codeEl.querySelectorAll("span[class]").length >= 4) {
      return;
    }
    const raw = rawCodeMap.get(codeEl) ?? (codeEl.textContent || "");
    if (!raw.trim() || raw.length > 60_000) return;

    if (!rawCodeMap.has(codeEl)) {
      rawCodeMap.set(codeEl, raw);
      codeEl.innerHTML = highlightCodeString(raw, detectCodeLanguage(codeEl));
      codeEl.setAttribute("data-inkleaf-hl", "1");
    }
    codeEl.closest("pre")?.classList.add("inkleaf-code-block");
  });
}

// ─── 3. Custom CSS Injection ─────────────────────────────────────────

const CUSTOM_CSS_STYLE_ID = "inkleaf-custom-css";

export function applyCustomCss(
  doc: Document,
  css: string,
  enabled: boolean
): void {
  const existing = doc.getElementById(CUSTOM_CSS_STYLE_ID);
  const trimmed = (css || "").trim();
  if (!enabled || !trimmed) {
    existing?.remove();
    return;
  }
  let styleEl = existing as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement("style");
    styleEl.id = CUSTOM_CSS_STYLE_ID;
    (doc.head || doc.documentElement)?.appendChild(styleEl);
  }
  if (styleEl.textContent !== trimmed) {
    styleEl.textContent = trimmed;
  }
}

// ─── 4. Non-Destructive Regex Text Filtering ─────────────────────────

const FILTER_STYLE_ID = "inkleaf-text-filter-style";

function clearTextFilters(doc: Document): void {
  doc.querySelectorAll<HTMLElement>("[data-inkleaf-filter-hidden]").forEach((el) => {
    el.removeAttribute("data-inkleaf-filter-hidden");
  });

  const spans = Array.from(
    doc.querySelectorAll<HTMLElement>("span[data-inkleaf-filter-match]")
  );
  if (spans.length === 0) return;

  const affectedParents = new Set<Node>();
  for (const span of spans) {
    const parent = span.parentNode;
    if (!parent) continue;
    parent.replaceChild(doc.createTextNode(span.textContent || ""), span);
    affectedParents.add(parent);
  }
  // Batch normalize() once per parent container instead of O(N^2) per span
  for (const parent of affectedParents) {
    parent.normalize();
  }
}

export function applyTextFilters(
  doc: Document,
  rules: TextFilterRule[] | undefined
): void {
  const body = doc.body;
  if (!body) return;

  clearTextFilters(doc);

  const activeRules = (rules || []).filter(
    (r) =>
      r &&
      r.enabled &&
      typeof r.pattern === "string" &&
      r.pattern.trim().length > 0 &&
      isSafeRegexPattern(r.pattern)
  );
  if (activeRules.length === 0) {
    doc.getElementById(FILTER_STYLE_ID)?.remove();
    return;
  }

  let styleEl = doc.getElementById(FILTER_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement("style");
    styleEl.id = FILTER_STYLE_ID;
    styleEl.textContent = `
[data-inkleaf-filter-hidden="1"],
span[data-inkleaf-filter-match="1"] {
  display: none !important;
}
`;
    (doc.head || doc.documentElement)?.appendChild(styleEl);
  }

  const compiledParagraph: RegExp[] = [];
  const compiledInline: RegExp[] = [];

  for (const rule of activeRules) {
    const flags = (rule.flags || "g").replace(/[^gimsu]/g, "");
    try {
      const re = new RegExp(
        rule.pattern,
        flags.includes("g") ? flags : `${flags}g`
      );
      if (rule.mode === "hide-paragraph") {
        compiledParagraph.push(re);
      } else {
        compiledInline.push(re);
      }
    } catch {
      // Ignore invalid regex safely
    }
  }

  // Paragraph-level hiding: only match leaf text blocks so container blockquotes/lists aren't wiped with nested code/paragraphs
  if (compiledParagraph.length > 0) {
    const blocks = body.querySelectorAll<HTMLElement>(
      "p, li, blockquote, h1, h2, h3, h4, h5, h6, div"
    );
    blocks.forEach((el) => {
      if (
        (el.tagName === "DIV" ||
          el.tagName === "BLOCKQUOTE" ||
          el.tagName === "LI") &&
        el.querySelector("p, div, li, blockquote, table, pre")
      ) {
        return;
      }
      const txt = el.textContent || "";
      if (!txt.trim()) return;
      for (const re of compiledParagraph) {
        re.lastIndex = 0;
        if (re.test(txt)) {
          el.setAttribute("data-inkleaf-filter-hidden", "1");
          break;
        }
      }
    });
  }

  // Inline match hiding (wrap matched ranges in hidden spans)
  if (compiledInline.length > 0) {
    const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let cur = walker.nextNode();
    while (cur) {
      const tn = cur as Text;
      const parentEl = tn.parentElement;
      if (
        tn.nodeValue &&
        tn.nodeValue.trim() &&
        parentEl &&
        !isInsideSkippedTag(tn) &&
        !parentEl.closest("[data-inkleaf-filter-hidden]")
      ) {
        textNodes.push(tn);
      }
      cur = walker.nextNode();
    }

    for (const node of textNodes) {
      const str = node.nodeValue || "";
      const ranges: Array<[number, number]> = [];

      for (const re of compiledInline) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        let guard = 0;
        while ((m = re.exec(str)) !== null && guard < 100) {
          guard++;
          if (m[0].length === 0) {
            // Advance by full Unicode code point to avoid splitting UTF-16 surrogate pairs
            const cp = str.codePointAt(re.lastIndex);
            re.lastIndex += cp !== undefined && cp > 0xffff ? 2 : 1;
            continue;
          }
          ranges.push([m.index, m.index + m[0].length]);
        }
      }
      if (ranges.length === 0) continue;

      ranges.sort((a, b) => a[0] - b[0]);
      const merged: Array<[number, number]> = [];
      for (const r of ranges) {
        const last = merged[merged.length - 1];
        if (last && r[0] <= last[1]) {
          last[1] = Math.max(last[1], r[1]);
        } else {
          merged.push([r[0], r[1]]);
        }
      }

      const frag = doc.createDocumentFragment();
      let pos = 0;
      for (const [start, end] of merged) {
        if (start > pos) {
          frag.appendChild(doc.createTextNode(str.slice(pos, start)));
        }
        const span = doc.createElement("span");
        span.setAttribute("data-inkleaf-filter-match", "1");
        span.textContent = str.slice(start, end);
        frag.appendChild(span);
        pos = end;
      }
      if (pos < str.length) {
        frag.appendChild(doc.createTextNode(str.slice(pos)));
      }
      node.parentNode?.replaceChild(frag, node);
    }
  }
}

// ─── 5. Deterministic Pipeline Entry Point ───────────────────────────

/**
 * Applies all non-destructive reader enhancements in strict deterministic order:
 * 1) Cancel any in-flight Chinese conversion for this doc
 * 2) Restore original unmodified text nodes (undo S2T/T2S BEFORE touching filter spans)
 * 3) Clear previous regex filter wrappers and normalize
 * 4) Apply custom CSS & code syntax highlighting
 * 5) Apply regex text filters against pure original text
 * 6) Apply Chinese conversion asynchronously (checked against generation token)
 */
export function applyReaderEnhancements(
  doc: Document,
  opts: {
    theme: ReaderTheme;
    codeHighlight: boolean;
    customCssEnabled: boolean;
    customCss: string;
    textFilterRules: TextFilterRule[] | undefined;
    chineseConversion: ChineseConversionMode;
  }
): Promise<void> {
  const nextGen = (docConversionGen.get(doc) || 0) + 1;
  docConversionGen.set(doc, nextGen);

  restoreOriginalChineseText(doc);
  applyCustomCss(doc, opts.customCss, opts.customCssEnabled);
  applyCodeSyntaxHighlight(doc, opts.codeHighlight, opts.theme);
  applyTextFilters(doc, opts.textFilterRules);

  return applyChineseConversion(doc, opts.chineseConversion, nextGen).catch(
    () => {}
  );
}
