import type {
  ChineseConversionMode,
  ReaderTheme,
  TextFilterRule,
} from "./types";

// ─── 1. Non-Destructive Chinese Simplified / Traditional Conversion ──

type ConvertFn = (text: string) => string;

let s2tConverterPromise: Promise<ConvertFn> | null = null;
let t2sConverterPromise: Promise<ConvertFn> | null = null;

// Stores each text node's original unmodified text so repeated switches never drift
// and DOM tree / CFI offsets remain untouched.
const originalTextMap = new WeakMap<Text, string>();

async function getChineseConverter(
  mode: Exclude<ChineseConversionMode, "none">
): Promise<ConvertFn> {
  if (mode === "s2t") {
    if (!s2tConverterPromise) {
      s2tConverterPromise = import("opencc-js").then((mod) => {
        const OpenCC = (mod.default || mod) as {
          Converter: (opts: { from: string; to: string }) => ConvertFn;
        };
        return OpenCC.Converter({ from: "cn", to: "twp" });
      });
    }
    return s2tConverterPromise;
  }
  if (!t2sConverterPromise) {
    t2sConverterPromise = import("opencc-js").then((mod) => {
      const OpenCC = (mod.default || mod) as {
        Converter: (opts: { from: string; to: string }) => ConvertFn;
      };
      return OpenCC.Converter({ from: "twp", to: "cn" });
    });
  }
  return t2sConverterPromise;
}

const SKIP_S2T_TAGS = new Set([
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
    if (SKIP_S2T_TAGS.has(cur.tagName)) return true;
    cur = cur.parentElement;
  }
  return false;
}

export async function applyChineseConversion(
  doc: Document,
  mode: ChineseConversionMode
): Promise<void> {
  const body = doc.body;
  if (!body) return;

  const currentApplied = body.getAttribute("data-inkleaf-s2t") || "none";
  if (mode === "none" && currentApplied === "none") return;

  const converter = mode === "none" ? null : await getChineseConverter(mode);
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let cur = walker.nextNode();
  while (cur) {
    const textNode = cur as Text;
    if (textNode.nodeValue && textNode.nodeValue.trim().length > 0 && !isInsideSkippedTag(textNode)) {
      nodes.push(textNode);
    }
    cur = walker.nextNode();
  }

  for (const node of nodes) {
    if (!originalTextMap.has(node)) {
      originalTextMap.set(node, node.nodeValue || "");
    }
    const orig = originalTextMap.get(node) ?? "";
    const next = converter ? converter(orig) : orig;
    if (node.nodeValue !== next) {
      node.nodeValue = next;
    }
  }

  if (mode === "none") {
    body.removeAttribute("data-inkleaf-s2t");
  } else {
    body.setAttribute("data-inkleaf-s2t", mode);
  }
}

// ─── 2. Theme-Aware Lightweight Code Syntax Highlighting ─────────────

const CODE_HL_STYLE_ID = "inkleaf-code-hl-style";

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

const CODE_TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|--[ \t][^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b0x[0-9a-fA-F_]+\b|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

function buildCodeThemeCss(theme: ReaderTheme): string {
  if (theme === "dark") {
    return `
pre.inkleaf-code-block { background: rgba(255,255,255,0.06) !important; border: 1px solid rgba(255,255,255,0.1); border-radius: 6px; padding: 0.85em 1em; overflow-x: auto; }
.inkleaf-tok-comment { color: #71717a; font-style: italic; }
.inkleaf-tok-string { color: #86efac; }
.inkleaf-tok-keyword { color: #c4b5fd; font-weight: 600; }
.inkleaf-tok-number { color: #fdba74; }
.inkleaf-tok-type { color: #7dd3fc; }
.inkleaf-tok-fn { color: #93c5fd; }
`;
  }
  if (theme === "sepia") {
    return `
pre.inkleaf-code-block { background: rgba(63,50,34,0.06) !important; border: 1px solid rgba(63,50,34,0.14); border-radius: 6px; padding: 0.85em 1em; overflow-x: auto; }
.inkleaf-tok-comment { color: #8c785c; font-style: italic; }
.inkleaf-tok-string { color: #2f6f4e; }
.inkleaf-tok-keyword { color: #7c3f1d; font-weight: 600; }
.inkleaf-tok-number { color: #9a5216; }
.inkleaf-tok-type { color: #2e5d7b; }
.inkleaf-tok-fn { color: #4c4a8a; }
`;
  }
  return `
pre.inkleaf-code-block { background: rgba(24,24,27,0.045) !important; border: 1px solid rgba(24,24,27,0.1); border-radius: 6px; padding: 0.85em 1em; overflow-x: auto; }
.inkleaf-tok-comment { color: #71717a; font-style: italic; }
.inkleaf-tok-string { color: #15803d; }
.inkleaf-tok-keyword { color: #6d28d9; font-weight: 600; }
.inkleaf-tok-number { color: #c2410c; }
.inkleaf-tok-type { color: #0369a1; }
.inkleaf-tok-fn { color: #1d4ed8; }
`;
}

function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function highlightCodeString(raw: string): string {
  let out = "";
  let lastIndex = 0;
  CODE_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = CODE_TOKEN_RE.exec(raw)) !== null) {
    if (m.index > lastIndex) {
      out += escapeHtmlText(raw.slice(lastIndex, m.index));
    }
    const tok = m[0];
    let cls = "";
    if (
      tok.startsWith("//") ||
      tok.startsWith("/*") ||
      tok.startsWith("#") ||
      tok.startsWith("--")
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
    doc.querySelectorAll<HTMLElement>("code[data-inkleaf-raw-code]").forEach((el) => {
      const raw = el.getAttribute("data-inkleaf-raw-code");
      if (raw !== null) {
        el.textContent = raw;
      }
      el.removeAttribute("data-inkleaf-raw-code");
      el.closest("pre")?.classList.remove("inkleaf-code-block");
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
    if (
      !codeEl.hasAttribute("data-inkleaf-raw-code") &&
      codeEl.querySelectorAll("span[class]").length >= 4
    ) {
      return;
    }
    const raw =
      codeEl.getAttribute("data-inkleaf-raw-code") ?? (codeEl.textContent || "");
    if (!raw.trim() || raw.length > 60_000) return;

    if (!codeEl.hasAttribute("data-inkleaf-raw-code")) {
      codeEl.setAttribute("data-inkleaf-raw-code", raw);
      codeEl.innerHTML = highlightCodeString(raw);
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
  // Prevent breaking out of <style> element
  const safeCss = trimmed.replace(/<\/style/gi, "<\\/style");
  let styleEl = existing as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement("style");
    styleEl.id = CUSTOM_CSS_STYLE_ID;
    (doc.head || doc.documentElement)?.appendChild(styleEl);
  }
  if (styleEl.textContent !== safeCss) {
    styleEl.textContent = safeCss;
  }
}

// ─── 4. Non-Destructive Regex Text Filtering ─────────────────────────

const FILTER_STYLE_ID = "inkleaf-text-filter-style";

function clearTextFilters(doc: Document): void {
  doc.querySelectorAll<HTMLElement>("[data-inkleaf-filter-hidden]").forEach((el) => {
    el.removeAttribute("data-inkleaf-filter-hidden");
  });

  // Unwrap inline match spans back into plain text nodes
  const spans = Array.from(
    doc.querySelectorAll<HTMLElement>("span[data-inkleaf-filter-match]")
  );
  for (const span of spans) {
    const parent = span.parentNode;
    if (!parent) continue;
    const textNode = doc.createTextNode(span.textContent || "");
    parent.replaceChild(textNode, span);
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
    (r) => r && r.enabled && typeof r.pattern === "string" && r.pattern.trim().length > 0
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

  // Paragraph-level hiding
  if (compiledParagraph.length > 0) {
    const blocks = body.querySelectorAll<HTMLElement>(
      "p, li, blockquote, h1, h2, h3, h4, h5, h6, div"
    );
    blocks.forEach((el) => {
      if (
        el.tagName === "DIV" &&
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
            re.lastIndex++;
            continue;
          }
          ranges.push([m.index, m.index + m[0].length]);
        }
      }
      if (ranges.length === 0) continue;

      // Merge overlapping ranges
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
