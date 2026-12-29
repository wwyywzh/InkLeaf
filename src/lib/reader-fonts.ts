import type { ReaderSettings } from "./types";

export type BuiltinFontCategory =
  | "cjk-kai"
  | "cjk-serif"
  | "cjk-sans"
  | "latin-serif"
  | "latin-sans"
  | "mono";

export interface BuiltinFontOption {
  /** Stored font ID / primary CSS family name */
  id: string;
  /** Display name in Chinese UI */
  label: string;
  /** Short classification badge */
  badge: string;
  /** Language group */
  lang: "zh" | "en";
  /** Style classification */
  category: BuiltinFontCategory;
  /** URL slug under /api/builtin-fonts/<slug>/bundle.css */
  slug: string;
  /** CSS font-family stack for this font */
  cssFamily: string;
  /** Sample preview text */
  sample: string;
}

export const CJK_BUILTIN_FONTS: readonly BuiltinFontOption[] = [
  {
    id: "LXGW WenKai GB Screen",
    label: "霞鹜文楷",
    badge: "楷体",
    lang: "zh",
    category: "cjk-kai",
    slug: "lxgw-wenkai",
    cssFamily: '"LXGW WenKai GB Screen"',
    sample: "浮生若梦，为欢几何",
  },
  {
    id: "Noto Serif SC",
    label: "思源宋体",
    badge: "衬线",
    lang: "zh",
    category: "cjk-serif",
    slug: "noto-serif-sc",
    cssFamily: '"Noto Serif SC"',
    sample: "纸墨生香，静水流深",
  },
  {
    id: "Noto Sans SC",
    label: "思源黑体",
    badge: "无衬线",
    lang: "zh",
    category: "cjk-sans",
    slug: "noto-sans-sc",
    cssFamily: '"Noto Sans SC"',
    sample: "清晰克制，现代阅读",
  },
  {
    id: "MiSans",
    label: "MiSans",
    badge: "无衬线",
    lang: "zh",
    category: "cjk-sans",
    slug: "misans",
    cssFamily: '"MiSans", "MiSans L3"',
    sample: "利落均衡，通透耐读",
  },
] as const;

export const LATIN_SERIF_BUILTIN_FONTS: readonly BuiltinFontOption[] = [
  {
    id: "Bitter",
    label: "Bitter",
    badge: "衬线",
    lang: "en",
    category: "latin-serif",
    slug: "bitter",
    cssFamily: '"Bitter"',
    sample: "Quiet ink on warm paper",
  },
  {
    id: "Literata",
    label: "Literata",
    badge: "衬线",
    lang: "en",
    category: "latin-serif",
    slug: "literata",
    cssFamily: '"Literata"',
    sample: "Designed for long reading",
  },
  {
    id: "Merriweather",
    label: "Merriweather",
    badge: "衬线",
    lang: "en",
    category: "latin-serif",
    slug: "merriweather",
    cssFamily: '"Merriweather"',
    sample: "Classic editorial serif",
  },
  {
    id: "Noto Serif",
    label: "Noto Serif",
    badge: "衬线",
    lang: "en",
    category: "latin-serif",
    slug: "noto-serif",
    cssFamily: '"Noto Serif"',
    sample: "Harmonious book typography",
  },
] as const;

export const LATIN_SANS_BUILTIN_FONTS: readonly BuiltinFontOption[] = [
  {
    id: "Roboto",
    label: "Roboto",
    badge: "无衬线",
    lang: "en",
    category: "latin-sans",
    slug: "roboto",
    cssFamily: '"Roboto"',
    sample: "Clean geometric rhythm",
  },
  {
    id: "Noto Sans",
    label: "Noto Sans",
    badge: "无衬线",
    lang: "en",
    category: "latin-sans",
    slug: "noto-sans",
    cssFamily: '"Noto Sans"',
    sample: "Neutral and legible",
  },
  {
    id: "Open Sans",
    label: "Open Sans",
    badge: "无衬线",
    lang: "en",
    category: "latin-sans",
    slug: "open-sans",
    cssFamily: '"Open Sans"',
    sample: "Friendly open counters",
  },
  {
    id: "Inter",
    label: "Inter",
    badge: "无衬线",
    lang: "en",
    category: "latin-sans",
    slug: "inter",
    cssFamily: '"Inter"',
    sample: "Crisp screen typography",
  },
] as const;

export const MONO_BUILTIN_FONTS: readonly BuiltinFontOption[] = [
  {
    id: "Fira Code",
    label: "Fira Code",
    badge: "等宽",
    lang: "en",
    category: "mono",
    slug: "fira-code",
    cssFamily: '"Fira Code"',
    sample: "const ink = read(page);",
  },
  {
    id: "Roboto Mono",
    label: "Roboto Mono",
    badge: "等宽",
    lang: "en",
    category: "mono",
    slug: "roboto-mono",
    cssFamily: '"Roboto Mono"',
    sample: "fn sync(anchor: &str)",
  },
  {
    id: "IBM Plex Mono",
    label: "IBM Plex Mono",
    badge: "等宽",
    lang: "en",
    category: "mono",
    slug: "ibm-plex-mono",
    cssFamily: '"IBM Plex Mono"',
    sample: "0123456789 -> Mono",
  },
] as const;

export const ALL_BUILTIN_FONTS: readonly BuiltinFontOption[] = [
  ...CJK_BUILTIN_FONTS,
  ...LATIN_SERIF_BUILTIN_FONTS,
  ...LATIN_SANS_BUILTIN_FONTS,
  ...MONO_BUILTIN_FONTS,
];

const BUILTIN_FONT_BY_ID = new Map<string, BuiltinFontOption>(
  ALL_BUILTIN_FONTS.map((f) => [f.id, f])
);
// Compatibility alias for torto-web's "MiSans L3" id
BUILTIN_FONT_BY_ID.set("MiSans L3", CJK_BUILTIN_FONTS[3]);

export const VALID_CJK_FONT_IDS = new Set<string>([
  "system",
  "MiSans L3",
  ...CJK_BUILTIN_FONTS.map((f) => f.id),
]);
export const VALID_SERIF_FONT_IDS = new Set<string>([
  "system",
  ...LATIN_SERIF_BUILTIN_FONTS.map((f) => f.id),
]);
export const VALID_SANS_FONT_IDS = new Set<string>([
  "system",
  ...LATIN_SANS_BUILTIN_FONTS.map((f) => f.id),
]);
export const VALID_MONO_FONT_IDS = new Set<string>([
  "system",
  ...MONO_BUILTIN_FONTS.map((f) => f.id),
]);

export function findBuiltinFont(id: string | undefined): BuiltinFontOption | undefined {
  if (!id || id === "system") return undefined;
  return BUILTIN_FONT_BY_ID.get(id);
}

export function getBuiltinFontStylesheetUrl(
  fontId: string | undefined,
  origin?: string
): string | null {
  const font = findBuiltinFont(fontId);
  if (!font) return null;
  const rel = `/api/builtin-fonts/${font.slug}/bundle.css`;
  return origin ? `${origin}${rel}` : rel;
}

export function getActiveBuiltinFontUrls(
  settings: Pick<
    ReaderSettings,
    "fontFamily" | "cjkFont" | "serifFont" | "sansFont" | "monoFont"
  >,
  origin?: string
): string[] {
  if (settings.fontFamily === "system") return [];
  const ids = new Set<string>();
  if (settings.fontFamily === "serif") {
    if (settings.serifFont) ids.add(settings.serifFont);
    if (settings.cjkFont) ids.add(settings.cjkFont);
  } else if (settings.fontFamily === "sans") {
    if (settings.sansFont) ids.add(settings.sansFont);
    if (settings.cjkFont) ids.add(settings.cjkFont);
  }
  if (settings.monoFont) ids.add(settings.monoFont);

  const urls: string[] = [];
  for (const id of ids) {
    const url = getBuiltinFontStylesheetUrl(id, origin);
    if (url) urls.push(url);
  }
  return urls;
}

function uniqueStack(items: Array<string | undefined>): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!item) continue;
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out.join(", ");
}

export function getCompositeReaderFontStack(
  settings: Pick<
    ReaderSettings,
    "fontFamily" | "customFont" | "cjkFont" | "serifFont" | "sansFont" | "monoFont"
  >,
  customFontFamilyName = "InkLeafCustomFont"
): { body: string; mono: string } {
  const cjk = findBuiltinFont(settings.cjkFont)?.cssFamily;
  const serif = findBuiltinFont(settings.serifFont)?.cssFamily;
  const sans = findBuiltinFont(settings.sansFont)?.cssFamily;
  const mono = findBuiltinFont(settings.monoFont)?.cssFamily;

  const monoStack = uniqueStack([
    mono,
    "ui-monospace",
    "SFMono-Regular",
    "Menlo",
    "Consolas",
    "monospace",
  ]);

  if (settings.fontFamily === "custom" && settings.customFont) {
    return {
      body: uniqueStack([
        `"${customFontFamilyName}"`,
        cjk,
        '"Noto Serif SC"',
        "serif",
      ]),
      mono: monoStack,
    };
  }

  if (settings.fontFamily === "system") {
    return {
      body: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif',
      mono: monoStack,
    };
  }

  if (settings.fontFamily === "sans") {
    return {
      body: uniqueStack([
        sans,
        cjk,
        '"Noto Sans SC"',
        '"PingFang SC"',
        '"Hiragino Sans GB"',
        '"Microsoft YaHei"',
        "system-ui",
        "sans-serif",
      ]),
      mono: monoStack,
    };
  }

  // Default: serif
  return {
    body: uniqueStack([
      serif,
      cjk,
      '"Noto Serif SC"',
      '"Songti SC"',
      '"STSong"',
      "Georgia",
      '"Times New Roman"',
      "serif",
    ]),
    mono: monoStack,
  };
}

/**
 * Injects local bundled font <link rel="stylesheet"> elements into a Document
 * (works for both the main browser document and epub.js chapter iframes).
 */
export function ensureBuiltinFontsInDocument(
  doc: Document | undefined,
  urls: string[]
) {
  if (!doc || !doc.head) return;
  const desired = new Set(urls);
  const existingLinks = Array.from(
    doc.head.querySelectorAll<HTMLLinkElement>("link[data-inkleaf-builtin-font]")
  );

  for (const link of existingLinks) {
    const key = link.dataset.inkleafBuiltinFont || "";
    if (!desired.has(key)) {
      link.remove();
    } else {
      desired.delete(key);
    }
  }

  for (const url of desired) {
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = url;
    link.dataset.inkleafBuiltinFont = url;
    doc.head.appendChild(link);
  }
}
