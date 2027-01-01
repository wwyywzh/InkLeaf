"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  BookA,
  Bookmark as BookmarkIcon,
  BookmarkCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  Cloud,
  CloudOff,
  Download,
  Headphones,
  Image as ImageIcon,
  Keyboard,
  Languages,
  List,
  Loader2,
  Maximize,
  Minimize,
  NotebookPen,
  Search,
  Sparkles,
  Type,
  Undo2,
  X,
} from "lucide-react";
import type BookType from "epubjs/types/book";
import type RenditionType from "epubjs/types/rendition";
import type { NavItem } from "epubjs/types/navigation";
import {
  Book,
  Bookmark,
  CustomFontInfo,
  DEFAULT_READER_SETTINGS,
  DeviceLayoutSettings,
  FooterProgressMode,
  Highlight,
  HighlightColor,
  LookupMode,
  ReaderSettings,
  ReadingAnchor,
  ReadingProgress,
} from "@/lib/types";
import {
  buildEpubPositionAnchor,
  extractBlockIndex,
  extractTextQuoteFromRange,
  locateAnchorInDocument,
} from "@/lib/epub-anchor-dom";
import {
  ensureBuiltinFontsInDocument,
  getActiveBuiltinFontUrls,
  getCompositeReaderFontStack,
} from "@/lib/reader-fonts";
import { applyReaderEnhancements } from "@/lib/reader-enhancements";
import {
  cacheEpub,
  getCachedEpub,
  getLocalProgress,
  saveLocalProgress,
} from "@/lib/offline-db";
import type { QuoteCardData } from "@/lib/quote-card";
import { useReadingTracker } from "@/lib/use-reading-tracker";
import { AuthGate } from "../AuthGate";
import { QuoteCardModal } from "../QuoteCardModal";
import { SettingsModal } from "../SettingsModal";
import type { SettingsSectionId } from "../SettingsWorkspace";
import { AppearancePanel } from "./AppearancePanel";
import { BilingualDrawer } from "./BilingualDrawer";
import { ImageLightbox } from "./ImageLightbox";
import { LookupPopover } from "./LookupPopover";
import { NavTab, NavigationDrawer, TocEntry } from "./NavigationDrawer";
import { AiDrawer, PendingAiAction } from "./AiDrawer";
import {
  BrightnessDragHud,
  ReaderDisplayOverlay,
} from "./ReaderDisplayOverlay";
import { ShortcutsModal } from "./ShortcutsModal";
import { TtsPlayerBar } from "./TtsPlayerBar";
import {
  getSwipeThresholdPx,
  resolveTapZoneAction,
  useFullscreen,
  useWakeLock,
} from "./useReaderDisplayControls";

interface EpubReaderProps {
  bookId: string;
}

interface NavHistoryEntry {
  cfi: string;
  anchor?: ReadingAnchor | null;
  label: string;
  percentage: number;
}

interface FootnotePreview {
  title: string;
  text: string;
  targetHref?: string;
}

const NAV_PIN_STORAGE_KEY = "inkleaf_nav_pinned";
const CUSTOM_FONT_FAMILY_NAME = "InkLeafCustomFont";

/**
 * Applies the user's preferred body alignment to ordinary paragraphs while
 * preserving explicit centered/right-aligned book elements (titles, captions,
 * dedications, epigraph attributions, image wrappers). Marks touched elements
 * so disabling overrideBookStyles restores book styles cleanly.
 */
function applyPreferredBodyTextAlign(doc: Document, align: string | null): void {
  if (!doc?.body) return;
  const win = doc.defaultView;
  for (const p of Array.from(doc.querySelectorAll("p"))) {
    const marked = p.hasAttribute("data-inkleaf-align");
    if (!align) {
      if (marked) {
        p.style.removeProperty("text-align");
        p.removeAttribute("data-inkleaf-align");
      }
      continue;
    }
    const cur = win?.getComputedStyle(p).textAlign || "left";
    // Preserve book's explicit center/right (including marked ones? No: if we
    // previously forced left on a paragraph, cur is 'left' and stays updatable).
    if ((cur === "center" || cur === "right") && !marked) continue;
    if (cur === "left" || cur === "justify" || cur === "start" || marked) {
      if (p.style.textAlign !== align) p.style.textAlign = align;
      p.setAttribute("data-inkleaf-align", "1");
    }
  }
}

const THEME_STYLES: Record<
  ReaderSettings["theme"],
  { bg: string; fg: string; link: string; chromeBg: string; border: string }
> = {
  light: {
    bg: "#ffffff",
    fg: "#18181b",
    link: "#27272a",
    chromeBg: "rgba(255,255,255,0.94)",
    border: "rgba(24,24,27,0.1)",
  },
  sepia: {
    bg: "#f4ecd8",
    fg: "#3f3222",
    link: "#6b4f2b",
    chromeBg: "rgba(244,236,216,0.95)",
    border: "rgba(63,50,34,0.14)",
  },
  dark: {
    bg: "#121214",
    fg: "#e4e4e7",
    link: "#d4d4d8",
    chromeBg: "rgba(20,20,22,0.94)",
    border: "rgba(255,255,255,0.1)",
  },
};

const HIGHLIGHT_FILLS: Record<HighlightColor, string> = {
  yellow: "rgba(250, 204, 21, 0.35)",
  green: "rgba(74, 222, 128, 0.32)",
  blue: "rgba(96, 165, 250, 0.32)",
  pink: "rgba(251, 113, 133, 0.32)",
};

const FOOTER_MODE_ORDER: FooterProgressMode[] = [
  "chapter",
  "percentage",
  "pages",
  "time",
  "hidden",
];

const FOOTER_MODE_LABELS: Record<FooterProgressMode, string> = {
  chapter: "本章页数",
  percentage: "百分比",
  pages: "全书页码",
  time: "预计用时",
  hidden: "隐藏",
};

function formatEpubFooterProgress(
  mode: FooterProgressMode,
  stats: {
    chapterPage: number;
    chapterTotalPages: number;
    bookPage: number;
    bookTotalPages: number;
    percentage: number;
  }
): string {
  const { chapterPage, chapterTotalPages, bookPage, bookTotalPages, percentage } =
    stats;
  if (mode === "hidden") return "";
  if (mode === "percentage") {
    return `${percentage.toFixed(1)}%`;
  }
  if (mode === "pages") {
    if (bookTotalPages > 0 && bookPage > 0) {
      return `${bookPage} / ${bookTotalPages} 页`;
    }
    return `${percentage.toFixed(1)}%`;
  }
  if (mode === "time") {
    if (chapterTotalPages > 0 && chapterPage > 0) {
      const remPages = Math.max(0, chapterTotalPages - chapterPage);
      if (remPages === 0) return "本章约 1 分钟";
      const mins = Math.max(1, Math.round((remPages + 1) * 0.9));
      return `本章约 ${mins} 分钟`;
    }
    if (bookTotalPages > 0 && bookPage > 0) {
      const remBookPages = Math.max(1, bookTotalPages - bookPage + 1);
      const mins = Math.max(1, Math.round(remBookPages * 0.9));
      if (mins >= 60) {
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return m > 0 ? `全书约 ${h} 小时 ${m} 分` : `全书约 ${h} 小时`;
      }
      return `全书约 ${mins} 分钟`;
    }
    return `${percentage.toFixed(1)}%`;
  }
  // Default: "chapter"
  if (chapterTotalPages > 0 && chapterPage > 0) {
    const rem = chapterTotalPages - chapterPage;
    if (rem <= 0) return "本章末页";
    return `本章剩 ${rem} 页`;
  }
  return `${percentage.toFixed(1)}%`;
}

function detectDeviceProfile(): "mobile" | "desktop" {
  if (typeof window === "undefined") return "desktop";
  return window.innerWidth < 640 ? "mobile" : "desktop";
}

function resolveSettingsForDevice(
  raw: ReaderSettings,
  profile: "mobile" | "desktop"
): ReaderSettings {
  const layoutOverride: Partial<DeviceLayoutSettings> | undefined =
    profile === "mobile" ? raw.mobileLayout : raw.desktopLayout;
  const fallbackMargin = profile === "mobile" ? 12 : 40;
  const fallbackVertical = profile === "mobile" ? 28 : 36;
  const fallbackSpread = profile === "mobile" ? "none" : "auto";
  return {
    ...DEFAULT_READER_SETTINGS,
    ...raw,
    fontSize: layoutOverride?.fontSize ?? raw.fontSize ?? 18,
    lineHeight: layoutOverride?.lineHeight ?? raw.lineHeight ?? 1.75,
    marginHorizontal:
      layoutOverride?.marginHorizontal ?? raw.marginHorizontal ?? fallbackMargin,
    marginVertical:
      layoutOverride?.marginVertical ?? raw.marginVertical ?? fallbackVertical,
    spread:
      profile === "mobile"
        ? "none"
        : layoutOverride?.spread ?? raw.spread ?? fallbackSpread,
    footerProgressMode:
      raw.footerProgressMode ?? DEFAULT_READER_SETTINGS.footerProgressMode,
    brightness: raw.brightness ?? DEFAULT_READER_SETTINGS.brightness,
    warmth: raw.warmth ?? DEFAULT_READER_SETTINGS.warmth,
    keepScreenAwake:
      raw.keepScreenAwake ?? DEFAULT_READER_SETTINGS.keepScreenAwake,
    mobileGestures: {
      ...DEFAULT_READER_SETTINGS.mobileGestures!,
      ...(raw.mobileGestures || {}),
    },
  };
}

function getFontFormatForCss(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".woff2")) return "woff2";
  if (lower.endsWith(".woff")) return "woff";
  if (lower.endsWith(".otf")) return "opentype";
  return "truetype";
}

function injectCustomFontIntoDoc(
  doc: Document | undefined,
  customFont: string,
  fontUrl?: string
) {
  if (!doc || !doc.head) return;
  const existing = doc.getElementById("inkleaf-custom-font");
  if (!customFont) {
    existing?.remove();
    return;
  }
  const relUrl = fontUrl || `/api/fonts/${encodeURIComponent(customFont)}`;
  const absUrl =
    typeof window !== "undefined" && relUrl.startsWith("/")
      ? `${window.location.origin}${relUrl}`
      : relUrl;
  const fmt = getFontFormatForCss(customFont);
  const css = `@font-face { font-family: "${CUSTOM_FONT_FAMILY_NAME}"; src: url("${absUrl}") format("${fmt}"); font-display: swap; }`;
  if (existing) {
    if (existing.textContent !== css) existing.textContent = css;
  } else {
    const style = doc.createElement("style");
    style.id = "inkleaf-custom-font";
    style.textContent = css;
    doc.head.appendChild(style);
  }
}

function isSafeLightboxUrl(url: string): boolean {
  return url.startsWith("blob:") || url.startsWith("data:image/");
}

function isFootnoteAnchor(anchor: HTMLAnchorElement): boolean {
  const href = anchor.getAttribute("href") || "";
  if (!href || /^https?:\/\//i.test(href) || href.startsWith("mailto:")) {
    return false;
  }
  const epubType =
    anchor.getAttribute("epub:type") || anchor.getAttribute("type") || "";
  const role = anchor.getAttribute("role") || "";
  const className = (anchor.getAttribute("class") || "").toLowerCase();
  if (
    /\bnoteref\b/i.test(epubType) ||
    /doc-noteref/i.test(role) ||
    /(?:^|\s)(duokan-footnote|footnote-ref|noteref|footnoteref|zhushi)(?:\s|$)/.test(
      className
    )
  ) {
    return true;
  }

  const hashIdx = href.indexOf("#");
  if (hashIdx < 0) return false;
  const hash = href.slice(hashIdx + 1).toLowerCase();
  const text = (anchor.textContent || "").trim();
  const isFootnoteHash =
    /(?:^|[-_])(fn|ftn|note|footnote|endnote|ref|zhu|zhushi|comment|ch_?fn)(?:\d*|[-_]\d+|$)/i.test(
      hash
    ) && !/(?:^|[-_])(chapter|chap|sec|section|fig|figure|table|part|reference|references|comments)(?:[-_]|$)/i.test(hash);

  // Icon-only footnote buttons (common in Duokan / Kindle Chinese EPUBs)
  if (!text) {
    const img = anchor.querySelector("img");
    if (img) {
      const imgCls = `${img.getAttribute("class") || ""} ${img.getAttribute("alt") || ""}`.toLowerCase();
      if (/(note|zhu|fn|duokan|注释|注)/.test(imgCls) || isFootnoteHash) {
        return true;
      }
    }
    return false;
  }

  if (anchor.closest("sup") || anchor.querySelector("sup")) {
    return text.length > 0 && text.length <= 14;
  }
  if (
    /^(\[\s*注?\s*\d+\s*\]|\(\s*注?\s*\d+\s*\)|（\s*注?\s*\d+\s*）|〔\s*注?\s*\d+\s*〕|【\s*注?\s*\d+\s*】|[①-⑳]|[⑴-⒇]|注\s*\d+|\*+|†+|‡+)$/.test(
      text
    )
  ) {
    // Bracketed numeric markers should not hijack figure/chapter links
    return !/(?:^|[-_])(chapter|chap|sec|section|fig|figure|table|part)(?:[-_]|$)/i.test(hash);
  }
  if (/^\d{1,3}$/.test(text)) {
    return isFootnoteHash;
  }
  if (isFootnoteHash && text.length <= 16) {
    return true;
  }
  return false;
}

function extractFootnoteText(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  // Remove back-links like "↩", "[返回]", "回到正文"
  clone.querySelectorAll("a").forEach((a) => {
    const t = (a.textContent || "").trim();
    if (/^[↩↵↑←]/.test(t) || /返回|回到正文|back/i.test(t)) a.remove();
  });
  return (clone.textContent || "").replace(/\s+/g, " ").trim();
}

function resolveTocHref(
  href: string,
  navPath: string | undefined,
  spineGet?: (target: string) => unknown
): string {
  if (
    !href ||
    href.startsWith("#") ||
    /^[a-z][a-z0-9+.-]*:/i.test(href)
  ) {
    return href;
  }
  const [pathPart, ...rest] = href.split("#");
  const suffix = rest.length > 0 ? `#${rest.join("#")}` : "";
  if (!pathPart) return href;

  const baseDir = navPath
    ? navPath.split("?")[0].split("#")[0].split("/").slice(0, -1).join("/")
    : "";
  const candidates: string[] = [];
  if (baseDir) {
    const parts: string[] = [];
    for (const seg of `${baseDir}/${pathPart}`.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") parts.pop();
      else parts.push(seg);
    }
    candidates.push(parts.join("/"));
  }
  candidates.push(pathPart);

  for (const candidate of candidates) {
    try {
      if (spineGet?.(candidate)) return `${candidate}${suffix}`;
    } catch {
      // try next candidate
    }
  }
  return `${candidates[0]}${suffix}`;
}

function mapToc(
  items: NavItem[] | undefined,
  resolveHref?: (href: string) => string
): TocEntry[] {
  if (!items) return [];
  return items.map((item) => ({
    id: item.id,
    href: resolveHref ? resolveHref(item.href) : item.href,
    label: item.label,
    subitems: item.subitems ? mapToc(item.subitems, resolveHref) : [],
  }));
}

function normalizeHref(href: string): string {
  const raw = href.split("#")[0].split("?")[0];
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // keep raw
  }
  const parts: string[] = [];
  for (const seg of decoded.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

function findChapterLabel(toc: TocEntry[], href: string): string {
  if (!href) return "";
  const target = normalizeHref(href);
  if (!target) return "";
  for (const item of toc) {
    if (item.href) {
      const candidate = normalizeHref(item.href);
      if (
        candidate &&
        (target === candidate ||
          target.endsWith(`/${candidate}`) ||
          candidate.endsWith(`/${target}`))
      ) {
        return item.label.trim();
      }
    }
    if (item.subitems?.length) {
      const found = findChapterLabel(item.subitems, href);
      if (found) return found;
    }
  }
  return "";
}

export function EpubReader({ bookId }: EpubReaderProps) {
  const [authLocked, setAuthLocked] = useState(false);
  const [bookMeta, setBookMeta] = useState<Book | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [deviceProfile, setDeviceProfile] = useState<"mobile" | "desktop">(
    "desktop"
  );
  const [settings, setSettings] = useState<ReaderSettings>(
    DEFAULT_READER_SETTINGS
  );
  const [customFonts, setCustomFonts] = useState<CustomFontInfo[]>([]);
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [highlights, setHighlights] = useState<Highlight[]>([]);

  const [currentCfi, setCurrentCfi] = useState("");
  const [currentHref, setCurrentHref] = useState("");
  const [chapterTitle, setChapterTitle] = useState("");
  const [spineIndex, setSpineIndex] = useState(0);
  const [percentage, setPercentage] = useState(0);
  const [chapterPage, setChapterPage] = useState(0);
  const [chapterTotalPages, setChapterTotalPages] = useState(0);
  const [bookPage, setBookPage] = useState(0);
  const [bookTotalPages, setBookTotalPages] = useState(0);
  const [locationsReady, setLocationsReady] = useState(false);

  const [barsVisible, setBarsVisible] = useState(false);
  const [syncState, setSyncState] = useState<
    "synced" | "syncing" | "offline" | "conflict"
  >("synced");
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [remoteSyncPrompt, setRemoteSyncPrompt] = useState<{
    cfi: string;
    anchor?: ReadingAnchor | null;
    percentage: number;
    chapter_title: string;
    updated_at: number;
  } | null>(null);

  // Panels
  const [navOpen, setNavOpen] = useState(false);
  const [navPinned, setNavPinned] = useState(false);
  const [navTab, setNavTab] = useState<NavTab>("toc");
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [ttsOpen, setTtsOpen] = useState(false);
  const [bilingualOpen, setBilingualOpen] = useState(false);
  const [lookupState, setLookupState] = useState<{
    query: string;
    context?: string;
    initialMode: LookupMode;
    cfiRange?: string;
    anchor?: ReadingAnchor | null;
    chapterTitle?: string;
  } | null>(null);
  const [ttsStartFromText, setTtsStartFromText] = useState<{
    text: string;
    ts: number;
  } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] =
    useState<SettingsSectionId>("reading");
  const [settingsVersion, setSettingsVersion] = useState(0);
  const [pageSyncVersion, setPageSyncVersion] = useState(0);
  const [pendingAiAction, setPendingAiAction] =
    useState<PendingAiAction | null>(null);

  // Micro-interaction states
  const [navHistory, setNavHistory] = useState<NavHistoryEntry[]>([]);
  const [jumpPillVisible, setJumpPillVisible] = useState(false);
  const [lightbox, setLightbox] = useState<{
    src: string;
    caption?: string;
  } | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [dragBrightnessHud, setDragBrightnessHud] = useState<number | null>(null);
  const [footnote, setFootnote] = useState<FootnotePreview | null>(null);

  const { isFullscreen, fullscreenSupported, toggleFullscreen } = useFullscreen();
  const { wakeLockSupported, wakeLockActive } = useWakeLock(
    Boolean(settings.keepScreenAwake)
  );
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const [pageTurnCount, setPageTurnCount] = useState(0);
  const lastTrackedCfiRef = useRef<string | null>(null);
  const notifyReadingActivityRef = useRef<() => void>(() => {});
  const { notifyActivity } = useReadingTracker({
    bookId,
    active: !loading && !error && !authLocked,
    ttsActive: ttsPlaying,
    pageSignal: pageTurnCount,
  });
  notifyReadingActivityRef.current = notifyActivity;

  // Text selection popover + inline note composer
  const [selection, setSelection] = useState<{
    cfiRange: string;
    text: string;
    anchor?: ReadingAnchor | null;
  } | null>(null);
  const [selectionNoteOpen, setSelectionNoteOpen] = useState(false);
  const [selectionNoteText, setSelectionNoteText] = useState("");
  const [selectionNoteColor, setSelectionNoteColor] =
    useState<HighlightColor>("yellow");
  const [selectionError, setSelectionError] = useState("");
  const [quoteCardData, setQuoteCardData] = useState<QuoteCardData | null>(null);

  // Refs for epubjs lifecycle
  const viewerRef = useRef<HTMLDivElement>(null);
  const epubBookRef = useRef<BookType | null>(null);
  const renditionRef = useRef<RenditionType | null>(null);
  const tocRef = useRef<TocEntry[]>([]);
  const currentCfiRef = useRef("");
  const currentHrefRef = useRef("");
  const currentAnchorRef = useRef<ReadingAnchor | null>(null);
  const chapterTitleRef = useRef("");
  const percentageRef = useRef(0);
  const spineIndexRef = useRef(0);
  const ttsDrivingUntilRef = useRef(0);
  const suppressInitialRelocatedSyncRef = useRef(false);
  const lastLocalProgressAtRef = useRef(0);
  const lastRemoteCheckRef = useRef(0);
  const latestProgressRef = useRef<{
    cfi: string;
    percentage: number;
    chapter_title: string;
    spine_index: number;
    updated_at: number;
    anchor?: ReadingAnchor | null;
  } | null>(null);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasUnsyncedProgressRef = useRef(false);
  const locationsReadyRef = useRef(false);
  const settingsSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const brightnessHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpPillTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSettingsPatchRef = useRef<Partial<ReaderSettings>>({});
  const settingsRef = useRef(settings);
  const customFontsRef = useRef(customFonts);
  const deviceProfileRef = useRef(deviceProfile);
  const highlightsRef = useRef(highlights);
  const appliedHighlightCfisRef = useRef<Set<string>>(new Set());
  const pendingMarkCfiRef = useRef<string | null>(null);
  const ttsMarkCfiRef = useRef<string | null>(null);
  const navPinnedRef = useRef(navPinned);
  const navHistoryRef = useRef(navHistory);
  const modalOpenRef = useRef(false);
  const sliderStartCfiRef = useRef<string | null>(null);
  const toggleBookmarkRef = useRef<() => void>(() => {});
  const jumpBackRef = useRef<() => void>(() => {});
  const handleUpdateSettingsRef = useRef<(patch: Partial<ReaderSettings>) => void>(
    () => {}
  );
  const toggleFullscreenRef = useRef<() => void>(() => {});

  settingsRef.current = settings;
  customFontsRef.current = customFonts;
  deviceProfileRef.current = deviceProfile;
  highlightsRef.current = highlights;
  percentageRef.current = percentage;
  spineIndexRef.current = spineIndex;
  navPinnedRef.current = navPinned;
  navHistoryRef.current = navHistory;
  toggleFullscreenRef.current = () => {
    void toggleFullscreen();
  };
  modalOpenRef.current =
    settingsOpen ||
    appearanceOpen ||
    shortcutsOpen ||
    bilingualOpen ||
    Boolean(lookupState) ||
    Boolean(lightbox) ||
    Boolean(quoteCardData);

  // Sync deviceProfile & desktop pinned sidebar preference on client mount (SSR-safe)
  useEffect(() => {
    setDeviceProfile(detectDeviceProfile());
    try {
      const savedPin = localStorage.getItem(NAV_PIN_STORAGE_KEY) === "true";
      if (savedPin && window.innerWidth >= 1024) {
        setNavPinned(true);
        setNavOpen(true);
      }
    } catch {
      // ignore
    }
  }, []);

  const clearPendingSelectionMark = useCallback(() => {
    const rendition = renditionRef.current;
    const prevPending = pendingMarkCfiRef.current;
    if (prevPending && rendition) {
      if (prevPending !== ttsMarkCfiRef.current) {
        try {
          rendition.annotations.remove(prevPending, "underline");
        } catch {
          // ignore
        }
      }
      pendingMarkCfiRef.current = null;
    }
  }, []);

  const clearTtsHighlightMark = useCallback(() => {
    const rendition = renditionRef.current;
    const prevTts = ttsMarkCfiRef.current;
    if (prevTts && rendition) {
      if (prevTts !== pendingMarkCfiRef.current) {
        try {
          rendition.annotations.remove(prevTts, "underline");
        } catch {
          // ignore
        }
      }
      ttsMarkCfiRef.current = null;
    }
  }, []);

  const activeTtsSentenceRef = useRef<{
    sentence: string;
    chunkIndex: number;
    totalChunks: number;
  } | null>(null);
  const activeTtsHandlerRef = useRef<
    (sentence: string | null, chunkIndex: number, totalChunks: number) => void
  >(() => {});

  // Paint a temporary underline mark (separate type from permanent "highlight" so it never collides)
  // while the selection bar / note composer is open
  useEffect(() => {
    clearPendingSelectionMark();
    const rendition = renditionRef.current;

    if (selection?.cfiRange && rendition) {
      setSelectionError("");
      // If selecting the exact sentence currently underlined by TTS, remove TTS mark first
      // so epub.js does not overwrite its hash entry and orphan an SVG element in the DOM
      if (ttsMarkCfiRef.current === selection.cfiRange) {
        try {
          rendition.annotations.remove(ttsMarkCfiRef.current, "underline");
        } catch {
          // ignore
        }
        ttsMarkCfiRef.current = null;
      }
      try {
        rendition.annotations.underline(
          selection.cfiRange,
          {},
          undefined,
          "inkleaf-pending-hl",
          {
            stroke: "rgba(96, 165, 250, 0.9)",
            "stroke-width": "2px",
            fill: "rgba(96, 165, 250, 0.2)",
            "fill-opacity": "1",
          }
        );
        pendingMarkCfiRef.current = selection.cfiRange;
      } catch {
        // ignore
      }
    } else {
      setSelectionNoteOpen(false);
      setSelectionNoteText("");
      setSelectionError("");
    }
  }, [selection, clearPendingSelectionMark]);

  const pushNavHistory = useCallback((overrideCfi?: string) => {
    const cfi = overrideCfi || currentCfiRef.current;
    if (!cfi) return;
    setNavHistory((prev) => {
      if (prev.length > 0 && prev[prev.length - 1].cfi === cfi) return prev;
      return [
        ...prev.slice(-19),
        {
          cfi,
          anchor: overrideCfi ? null : currentAnchorRef.current,
          label: chapterTitleRef.current || "上一位置",
          percentage: percentageRef.current,
        },
      ];
    });
  }, []);

  const scheduleFontReadyReflow = useCallback(
    (doc: Document | undefined, rendition: RenditionType) => {
      const fonts = doc?.fonts;
      if (!fonts?.ready) return;
      fonts.ready
        .then(() => {
          if (renditionRef.current !== rendition) return;
          const viewer = viewerRef.current;
          const r = rendition as unknown as {
            resize?: (w?: number, h?: number, cfi?: string) => void;
          };
          if (viewer && viewer.clientWidth > 0 && viewer.clientHeight > 0) {
            r.resize?.(
              viewer.clientWidth,
              viewer.clientHeight,
              currentCfiRef.current || undefined
            );
          }
        })
        .catch(() => {});
    },
    []
  );

  const applyThemeToRendition = useCallback(
    (rendition: RenditionType, s: ReaderSettings) => {
      const t = THEME_STYLES[s.theme] ?? THEME_STYLES.light;
      const useCustom = s.fontFamily === "custom" && Boolean(s.customFont);
      const customFontEntry = useCustom
        ? customFontsRef.current.find((f) => f.file === s.customFont)
        : undefined;
      const { body: font, mono: monoFont } = getCompositeReaderFontStack(
        s,
        CUSTOM_FONT_FAMILY_NAME
      );
      const origin =
        typeof window !== "undefined" ? window.location.origin : "";
      const builtinUrls = getActiveBuiltinFontUrls(s, origin);
      const weight = s.fontWeight || 400;
      const paraSpacing = s.paragraphSpacing ?? 0.75;
      const indent = s.textIndent ?? 0;
      const align = s.textAlign || "left";
      const force = s.overrideBookStyles ?? true;

      const contents = rendition.getContents() as unknown as Array<{
        document?: Document;
      }>;
      contents?.forEach((c) => {
        // Remove the old CSSOM stylesheet element so insertRule() rules don't accumulate or linger
        c.document?.getElementById("epubjs-inserted-css-default")?.remove();
        ensureBuiltinFontsInDocument(c.document, builtinUrls);
        injectCustomFontIntoDoc(
          c.document,
          useCustom ? s.customFont : "",
          customFontEntry?.url
        );
        if (c.document) {
          void applyReaderEnhancements(c.document, {
            theme: s.theme,
            codeHighlight: s.codeHighlight !== false,
            customCssEnabled: Boolean(s.customCssEnabled),
            customCss: s.customCss || "",
            textFilterRules: s.textFilterRules,
            chineseConversion: s.chineseConversion || "none",
          });
        }
        if (useCustom || builtinUrls.length > 0) {
          scheduleFontReadyReflow(c.document, rendition);
        }
      });

      const isScrolled = s.flow === "scrolled";
      const bodyRules: Record<string, string> = {
        background: `${t.bg} !important`,
        color: `${t.fg} !important`,
        "font-size": `${s.fontSize}px${force ? " !important" : ""}`,
        "margin-top": "0 !important",
        "margin-bottom": "0 !important",
        "margin-left": "0 !important",
        "margin-right": "0 !important",
        "max-width": "none !important",
        "padding-top": isScrolled ? "8px !important" : "4px !important",
        "padding-bottom": isScrolled ? "24px !important" : "4px !important",
        "-webkit-font-smoothing": "antialiased",
      };

      if (isScrolled) {
        // Override epub.js's built-in `padding: 0 ${width/12}px` in scrolled-doc mode
        bodyRules["padding-left"] = "0px !important";
        bodyRules["padding-right"] = "0px !important";
      }

      if (force) {
        bodyRules["font-family"] = `${font} !important`;
        bodyRules["font-weight"] = `${weight} !important`;
        bodyRules["line-height"] = `${s.lineHeight} !important`;
        bodyRules["text-align"] = align;
      }

      const rules: Record<string, Record<string, string>> = {
        html: {
          background: `${t.bg} !important`,
          "max-width": "none !important",
        },
        body: bodyRules,
        a: {
          color: `${t.link} !important`,
          "text-decoration-color": "rgba(113,113,122,0.45)",
        },
        img: {
          "max-width": "100% !important",
          height: "auto !important",
          cursor: "zoom-in",
        },
        "code, pre, kbd, samp": {
          "font-family": `${monoFont} !important`,
        },
        ".inkleaf-table-scroll": {
          display: "block !important",
          width: "100% !important",
          "max-width": "100% !important",
          "overflow-x": "auto !important",
          "-webkit-overflow-scrolling": "touch",
          "overscroll-behavior-x": "contain",
          "touch-action": "pan-x pan-y",
          margin: "0.9em 0 !important",
        },
        ".inkleaf-table-scroll table": {
          "border-collapse": "collapse",
          "min-width": "100%",
          "max-width": "none !important",
          margin: "0 !important",
        },
        ".inkleaf-table-scroll th, .inkleaf-table-scroll td": {
          border: `1px solid ${t.border}`,
          padding: "0.35em 0.6em",
          "min-width": "4.5em",
          "vertical-align": "top",
          color: `${t.fg}${force ? " !important" : ""}`,
          background: force ? "transparent !important" : "transparent",
        },
        ".inkleaf-table-scroll th": {
          "font-weight": "600",
          background:
            s.theme === "dark"
              ? "rgba(255,255,255,0.06) !important"
              : "rgba(0,0,0,0.04) !important",
        },
      };

      if (force) {
        rules["main, article, section"] = {
          "max-width": "none !important",
        };
        rules['p, div, li, blockquote'] = {
          color: `${t.fg} !important`,
          "font-family": `${font} !important`,
          "font-weight": `${weight} !important`,
          "line-height": `${s.lineHeight} !important`,
        };
        // Do not force font-weight on spans: books often style bold via
        // <span class="bold2"> / inline font-weight, which !important would erase.
        rules['span:not([class^="inkleaf-tok-"])'] = {
          color: `${t.fg} !important`,
          "font-family": `${font} !important`,
          "line-height": `${s.lineHeight} !important`,
        };
        rules["p"] = {
          "margin-bottom": `${paraSpacing}em !important`,
          "text-indent": `${indent}em !important`,
          // Non-important text-align: still sets default body alignment (theme
          // sheet loads after book CSS) without overriding book classes/inline
          // styles for centered titles, captions, dedications or right-aligned
          // epigraph attributions.
          "text-align": align,
          "max-width": "none !important",
        };
      } else {
        rules["p"] = {
          "margin-bottom": `${paraSpacing}em`,
        };
      }

      rendition.themes.default(rules);

      const themesApi = rendition.themes as unknown as {
        override: (name: string, value: string, priority?: boolean) => void;
        removeOverride?: (name: string) => void;
      };
      themesApi.override("font-size", `${s.fontSize}px`, force);
      if (force) {
        themesApi.override("line-height", String(s.lineHeight), true);
        themesApi.override("font-family", font, true);
      } else {
        themesApi.removeOverride?.("line-height");
        themesApi.removeOverride?.("font-family");
      }
      themesApi.override("color", t.fg, true);
      themesApi.override("background", t.bg, true);

      const alignTarget = force ? align : null;
      contents?.forEach((c) => {
        if (c.document) applyPreferredBodyTextAlign(c.document, alignTarget);
      });
    },
    [scheduleFontReadyReflow]
  );

  const syncHighlightsToRendition = useCallback(
    (rendition: RenditionType, list: Highlight[]) => {
      for (const hl of list) {
        if (appliedHighlightCfisRef.current.has(hl.cfi_range)) continue;
        try {
          rendition.annotations.highlight(
            hl.cfi_range,
            { id: hl.id },
            () => {
              setNavTab("highlights");
              setNavOpen(true);
            },
            "inkleaf-hl",
            {
              fill: HIGHLIGHT_FILLS[hl.color] || HIGHLIGHT_FILLS.yellow,
              "fill-opacity": "1",
              "mix-blend-mode": "multiply",
            }
          );
          appliedHighlightCfisRef.current.add(hl.cfi_range);
        } catch {
          // ignore invalid CFI ranges
        }
      }
    },
    []
  );

  const pushProgressNow = useCallback(
    async (
      payload: {
        cfi: string;
        percentage: number;
        chapter_title: string;
        spine_index: number;
        updated_at: number;
        anchor?: ReadingAnchor | null;
      },
      keepalive = false
    ) => {
      lastLocalProgressAtRef.current = Math.max(
        lastLocalProgressAtRef.current,
        payload.updated_at
      );
      await saveLocalProgress({
        bookId,
        ...payload,
        synced: 0,
      });

      if (!navigator.onLine) {
        hasUnsyncedProgressRef.current = true;
        setSyncState("offline");
        return;
      }

      setSyncState("syncing");
      try {
        const res = await fetch(`/api/books/${bookId}/progress`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          keepalive,
        });
        if (res.ok) {
          const data = (await res.json().catch(() => null)) as {
            skipped?: boolean;
            progress?: ReadingProgress | null;
          } | null;
          const serverProg = data?.progress;
          if (data?.skipped && serverProg) {
            // Server holds a newer position: do not report the stale local one as synced.
            hasUnsyncedProgressRef.current = false;
            lastLocalProgressAtRef.current = Math.max(
              lastLocalProgressAtRef.current,
              serverProg.updated_at
            );
            await saveLocalProgress({
              bookId,
              cfi: serverProg.cfi || serverProg.anchor?.cfi || "",
              percentage: serverProg.percentage,
              chapter_title: serverProg.chapter_title || "",
              spine_index: serverProg.spine_index,
              updated_at: serverProg.updated_at,
              anchor: serverProg.anchor ?? null,
              synced: 1,
            });
            setSyncState("conflict");
            setRemoteSyncPrompt({
              cfi: serverProg.cfi || serverProg.anchor?.cfi || "",
              anchor: serverProg.anchor ?? null,
              percentage: serverProg.percentage,
              chapter_title: serverProg.chapter_title || "",
              updated_at: serverProg.updated_at,
            });
            return;
          }
          if (latestProgressRef.current?.updated_at === payload.updated_at) {
            hasUnsyncedProgressRef.current = false;
            await saveLocalProgress({ bookId, ...payload, synced: 1 });
            setSyncState("synced");
          }
        } else {
          setSyncState("offline");
        }
      } catch {
        setSyncState("offline");
      }
    },
    [bookId]
  );

  const scheduleProgressSync = useCallback(
    (payload: {
      cfi: string;
      percentage: number;
      chapter_title: string;
      spine_index: number;
      anchor?: ReadingAnchor | null;
    }) => {
      const record = { ...payload, updated_at: Date.now() };
      latestProgressRef.current = record;
      hasUnsyncedProgressRef.current = true;
      lastLocalProgressAtRef.current = record.updated_at;
      // Persist locally right away so quick exits never lose the local position.
      void saveLocalProgress({ bookId, ...record, synced: 0 });
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      syncTimerRef.current = setTimeout(() => {
        syncTimerRef.current = null;
        void pushProgressNow(record);
      }, 800);
    },
    [bookId, pushProgressNow]
  );

  // Flush progress on page hide / SPA unmount & check for newer cross-device progress on tab refocus
  useEffect(() => {
    const flush = (useKeepalive = true) => {
      if (syncTimerRef.current) {
        clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      const latest = latestProgressRef.current;
      if (!latest || !hasUnsyncedProgressRef.current) return;
      hasUnsyncedProgressRef.current = false;
      void saveLocalProgress({ bookId, ...latest, synced: 0 });
      if (!navigator.onLine) {
        hasUnsyncedProgressRef.current = true;
        return;
      }
      fetch(`/api/books/${bookId}/progress`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(latest),
        keepalive: useKeepalive,
      })
        .then((res) => {
          if (res.ok) {
            void saveLocalProgress({ bookId, ...latest, synced: 1 });
          } else {
            hasUnsyncedProgressRef.current = true;
          }
        })
        .catch(() => {
          hasUnsyncedProgressRef.current = true;
        });
    };
    const onPageHide = () => flush(true);
    const onOnline = () => flush(false);
    const checkRemoteSync = async () => {
      if (!navigator.onLine) return;
      const now = Date.now();
      if (now - lastRemoteCheckRef.current < 20000) return;
      lastRemoteCheckRef.current = now;
      try {
        const res = await fetch(`/api/books/${bookId}/progress`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = (await res.json()) as { progress: ReadingProgress | null };
        const remote = data?.progress;
        if (!remote || (!remote.cfi && !remote.anchor)) return;
        const isNewer = remote.updated_at > lastLocalProgressAtRef.current + 8000;
        const isDifferent =
          (Boolean(remote.cfi) && remote.cfi !== currentCfiRef.current) ||
          Math.abs(remote.percentage - percentageRef.current) >= 0.5;
        if (isNewer && isDifferent) {
          setRemoteSyncPrompt({
            cfi: remote.cfi || remote.anchor?.cfi || "",
            anchor: remote.anchor ?? null,
            percentage: remote.percentage,
            chapter_title: remote.chapter_title || "",
            updated_at: remote.updated_at,
          });
        }
      } catch {
        // ignore network hiccups
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush(true);
      else if (document.visibilityState === "visible") checkRemoteSync();
    };
    window.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("online", onOnline);
      // Flush any pending debounced progress when navigating away via SPA <Link>.
      flush(true);
    };
  }, [bookId]);

  /**
   * Multi-tier location restoration:
   * 1. Primary target (CFI or href) — if epubcfi resolves to null range inside the
   *    chapter (epub.js silently jumps to page 1 without throwing), immediately
   *    refine via DOM textQuote / blockIndex.
   * 2. Anchor chapter candidates (href, then spineIndex) + DOM textQuote / blockIndex
   * 3. Whole-book percentage fallback (locations CFI, or spine-ratio before locations load)
   * 4. Book start
   */
  const displayWithAnchorFallback = useCallback(
    async (
      rendition: RenditionType,
      book: BookType,
      target: string | undefined,
      anchor?: ReadingAnchor | null,
      fallbackPercentage?: number
    ) => {
      const refineInRenderedDoc = async (): Promise<boolean> => {
        if (!anchor) return false;
        const contents = rendition.getContents() as unknown as Array<{
          document?: Document;
          cfiFromRange?: (range: Range) => string;
          cfiFromNode?: (node: Node) => string;
        }>;
        const activeContent = contents?.[0];
        const found = locateAnchorInDocument(activeContent?.document, anchor);
        if (found?.range && activeContent?.cfiFromRange) {
          try {
            const recoveredCfi = activeContent.cfiFromRange(found.range);
            if (recoveredCfi) {
              await rendition.display(recoveredCfi);
              return true;
            }
          } catch {
            // fall through
          }
        }
        if (found?.element) {
          if (activeContent?.cfiFromNode) {
            try {
              const recoveredCfi = activeContent.cfiFromNode(found.element);
              if (recoveredCfi) {
                await rendition.display(recoveredCfi);
                return true;
              }
            } catch {
              // fall back to scrollIntoView
            }
          }
          found.element.scrollIntoView({ block: "start" });
          return true;
        }
        return false;
      };

      if (target) {
        try {
          await rendition.display(target);
          // epub.js silently falls back to top-of-chapter when an in-chapter CFI path is stale
          if (target.startsWith("epubcfi(") && anchor) {
            let resolvedRange: Range | null = null;
            try {
              const getRange = (
                rendition as unknown as {
                  getRange?: (cfi: string) => Range | undefined;
                }
              ).getRange;
              resolvedRange = getRange
                ? getRange.call(rendition, target) ?? null
                : null;
            } catch {
              resolvedRange = null;
            }
            if (!resolvedRange) {
              const refined = await refineInRenderedDoc();
              if (refined) return;
            } else {
              return;
            }
          } else {
            return;
          }
        } catch {
          // CFI or target threw; continue to redundant anchor fallback
        }
      }

      // Tier 2: Try all unique chapter candidates (anchor.href, then anchor.spineIndex)
      const chapterCandidates: string[] = [];
      if (anchor?.href) chapterCandidates.push(anchor.href);
      if (typeof anchor?.spineIndex === "number") {
        const spineItem = book.spine.get(anchor.spineIndex) as
          | { href?: string }
          | null;
        if (spineItem?.href && !chapterCandidates.includes(spineItem.href)) {
          chapterCandidates.push(spineItem.href);
        }
      }

      const hasGranularAnchor = Boolean(
        anchor?.textQuote?.exact || typeof anchor?.blockIndex === "number"
      );
      for (const chapterHref of chapterCandidates) {
        try {
          await rendition.display(chapterHref);
          const refined = await refineInRenderedDoc();
          if (refined || !hasGranularAnchor) return;
          // Granular anchor did not match in this chapter; fall through to totalProgression.
        } catch {
          // try next candidate
        }
      }

      // Tier 3: Whole-book percentage fallback (locations CFI, or spine-ratio on initial load)
      const pct =
        typeof anchor?.totalProgression === "number"
          ? anchor.totalProgression
          : typeof fallbackPercentage === "number" && fallbackPercentage > 0
          ? fallbackPercentage / 100
          : 0;
      const locationsTotal =
        (book.locations as unknown as { total?: number } | undefined)?.total ?? 0;
      if (pct > 0) {
        const clampedPct = Math.max(0, Math.min(1, pct));
        if (book.locations && locationsTotal > 0) {
          const pctCfi = book.locations.cfiFromPercentage(clampedPct);
          if (pctCfi) {
            try {
              await rendition.display(pctCfi);
              return;
            } catch {
              // fall through to spine ratio
            }
          }
        }
        const spineItems = (
          book.spine as unknown as { items?: Array<{ href?: string }> }
        )?.items;
        if (spineItems?.length) {
          const idx = Math.min(
            spineItems.length - 1,
            Math.floor(clampedPct * spineItems.length)
          );
          const href = spineItems[idx]?.href;
          if (href) {
            try {
              await rendition.display(href);
              return;
            } catch {
              // fall through to book start
            }
          }
        }
      }

      // Tier 4: Safe default
      await rendition.display();
    },
    []
  );

  const handleJumpBack = useCallback(() => {
    const cur = navHistoryRef.current;
    if (cur.length === 0) return;
    const last = cur[cur.length - 1];
    setNavHistory(cur.slice(0, -1));
    if (renditionRef.current && epubBookRef.current) {
      displayWithAnchorFallback(
        renditionRef.current,
        epubBookRef.current,
        last.cfi,
        last.anchor,
        last.percentage
      ).catch(() => {});
    }
  }, [displayWithAnchorFallback]);
  jumpBackRef.current = handleJumpBack;

  const mountRendition = useCallback(
    (
      book: BookType,
      initialCfi: string | undefined,
      s: ReaderSettings,
      initialAnchor?: ReadingAnchor | null,
      initialPercentage?: number
    ) => {
      if (!viewerRef.current) return;
      if (renditionRef.current) {
        try {
          renditionRef.current.destroy();
        } catch {
          // ignore
        }
        renditionRef.current = null;
      }
      viewerRef.current.innerHTML = "";
      appliedHighlightCfisRef.current.clear();
      pendingMarkCfiRef.current = null;
      ttsMarkCfiRef.current = null;
      setSelection(null);

      const isScrolled = s.flow === "scrolled";
      const renderOptions: Record<string, unknown> = {
        width: "100%",
        height: "100%",
        flow: isScrolled ? "scrolled-doc" : "paginated",
        spread: isScrolled ? "none" : s.spread,
        // Override epub.js default gap (width / 12, which wastes 30-160px on each page).
        // Single-column keeps an 8px gap (4px/side) to avoid WebKit italic glyph bleed;
        // 2-column spread keeps a crisp 40px center gutter.
        gap: isScrolled ? 0 : s.spread === "auto" ? 40 : 8,
        // Required so WebKit/iOS Safari fires click/touch/keydown listeners inside the iframe.
        // Untrusted EPUB <script> tags are stripped via book.spine.hooks.content on book load.
        allowScriptedContent: true,
      };
      const rendition = book.renderTo(
        viewerRef.current,
        renderOptions as Parameters<BookType["renderTo"]>[1]
      );

      renditionRef.current = rendition;
      applyThemeToRendition(rendition, s);

      // Register relocated handler
      rendition.on("relocated", (location: {
        start?: {
          cfi?: string;
          href?: string;
          index?: number;
          percentage?: number;
          displayed?: { page?: number; total?: number };
        };
      }) => {
        const start = location?.start;
        if (!start?.cfi) return;
        currentCfiRef.current = start.cfi;
        setCurrentCfi(start.cfi);

        const href = start.href || "";
        currentHrefRef.current = href;
        setCurrentHref(href);
        const label = findChapterLabel(tocRef.current, href);
        if (label) {
          chapterTitleRef.current = label;
          setChapterTitle(label);
        }

        const sIdx = typeof start.index === "number" ? start.index : 0;
        spineIndexRef.current = sIdx; // update ref synchronously; React state ref lags a render
        setSpineIndex(sIdx);

        if (
          typeof start.displayed?.page === "number" &&
          typeof start.displayed?.total === "number" &&
          start.displayed.total > 0
        ) {
          setChapterPage(start.displayed.page);
          setChapterTotalPages(start.displayed.total);
        }

        const locationsTotal =
          (book.locations as unknown as { total?: number } | undefined)?.total ??
          0;
        let pct = 0;
        if (locationsReadyRef.current && book.locations && locationsTotal > 0) {
          const totalLocs = book.locations.length();
          setBookTotalPages(totalLocs);
          const locPct = book.locations.percentageFromCfi(start.cfi);
          if (typeof locPct === "number" && Number.isFinite(locPct)) {
            pct = Math.max(0, Math.round(locPct * 1000) / 10);
          }
          const locIdx = (
            book.locations as unknown as {
              locationFromCfi?: (cfi: string) => number;
            }
          ).locationFromCfi?.(start.cfi);
          if (typeof locIdx === "number" && Number.isFinite(locIdx) && locIdx >= 0) {
            setBookPage(locIdx + 1);
          }
        } else {
          // While locations are still generating, percentageFromCfi returns 0 because
          // locations.total is unset. Estimate from spine index + chapter progress instead.
          const spineItems = (book.spine as unknown as { items?: unknown[] })?.items;
          const total = spineItems?.length || 1;
          let chapterFrac = 0;
          if (
            typeof start.displayed?.page === "number" &&
            typeof start.displayed?.total === "number" &&
            start.displayed.total > 0
          ) {
            chapterFrac = Math.max(
              0,
              Math.min(
                1,
                (start.displayed.page - 1) / start.displayed.total
              )
            );
          }
          pct = Math.round(((sIdx + chapterFrac) / total) * 1000) / 10;
        }
        percentageRef.current = pct;
        setPercentage(pct);

        let startRange: Range | null = null;
        try {
          const getRange = (
            rendition as unknown as { getRange?: (cfi: string) => Range | undefined }
          ).getRange;
          startRange = getRange ? getRange.call(rendition, start.cfi) ?? null : null;
        } catch {
          startRange = null;
        }

        const positionAnchor = buildEpubPositionAnchor({
          cfi: start.cfi,
          href,
          spineIndex: sIdx,
          displayedPage: start.displayed?.page,
          displayedTotal: start.displayed?.total,
          totalPercentage: pct,
          startRange,
        });
        currentAnchorRef.current = positionAnchor;

        if (suppressInitialRelocatedSyncRef.current) {
          suppressInitialRelocatedSyncRef.current = false;
          lastTrackedCfiRef.current = start.cfi;
        } else {
          if (lastTrackedCfiRef.current && start.cfi !== lastTrackedCfiRef.current) {
            setPageTurnCount((v) => v + 1);
          }
          lastTrackedCfiRef.current = start.cfi;
          scheduleProgressSync({
            cfi: start.cfi,
            percentage: pct,
            chapter_title: label || chapterTitleRef.current,
            spine_index: sIdx,
            anchor: positionAnchor,
          });
        }

        if (Date.now() > ttsDrivingUntilRef.current) {
          setPageSyncVersion((v) => v + 1);
        }
      });

      // Text selection handler (also captures redundant TextQuote + blockIndex anchor)
      rendition.on(
        "selected",
        (cfiRange: string, contents: { window: Window; document?: Document }) => {
          const sel = contents.window.getSelection();
          const text = sel?.toString()?.trim() || "";
          if (text.length > 0) {
            const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
            const doc = contents.document || range?.startContainer?.ownerDocument;
            const textQuote = extractTextQuoteFromRange(doc, range, text);
            const blockIndex = extractBlockIndex(doc, range?.startContainer);
            const hlAnchor: ReadingAnchor = {
              version: 1,
              format: "epub",
              cfi: cfiRange,
              spineIndex: spineIndexRef.current,
              ...(currentHrefRef.current ? { href: currentHrefRef.current } : {}),
              totalProgression:
                Math.round((percentageRef.current / 100) * 10000) / 10000,
              ...(blockIndex !== undefined ? { blockIndex } : {}),
              ...(textQuote ? { textQuote } : {}),
            };
            setSelection({ cfiRange, text, anchor: hlAnchor });
          }
        }
      );

      // Attach keyboard, touch swipe, iOS-safe tap, lightbox, footnotes & click inside rendered iframe
      rendition.on(
        "rendered",
        (
          section: { href?: string } | undefined,
          view: {
            document?: Document;
            window?: Window;
            iframe?: HTMLIFrameElement;
          }
        ) => {
          const doc = view?.document;
          const win = view?.window;
          if (!doc || !win) return;

          // Inject active bundled & custom fonts into newly rendered chapter iframe & reflow on load
          const curS = settingsRef.current;
          const useCustom =
            curS.fontFamily === "custom" && Boolean(curS.customFont);
          const customFontEntry = useCustom
            ? customFontsRef.current.find((f) => f.file === curS.customFont)
            : undefined;
          const builtinUrls = getActiveBuiltinFontUrls(
            curS,
            typeof window !== "undefined" ? window.location.origin : ""
          );
          ensureBuiltinFontsInDocument(doc, builtinUrls);
          injectCustomFontIntoDoc(
            doc,
            useCustom ? curS.customFont : "",
            customFontEntry?.url
          );
          void applyReaderEnhancements(doc, {
            theme: curS.theme,
            codeHighlight: curS.codeHighlight !== false,
            customCssEnabled: Boolean(curS.customCssEnabled),
            customCss: curS.customCss || "",
            textFilterRules: curS.textFilterRules,
            chineseConversion: curS.chineseConversion || "none",
          });
          if (activeTtsSentenceRef.current) {
            const snap = activeTtsSentenceRef.current;
            setTimeout(() => {
              if (activeTtsSentenceRef.current === snap) {
                activeTtsHandlerRef.current(
                  snap.sentence,
                  snap.chunkIndex,
                  snap.totalChunks
                );
              }
            }, 80);
          }
          if (useCustom || builtinUrls.length > 0) {
            scheduleFontReadyReflow(doc, rendition);
          }

          // Wrap complex top-level tables in horizontal-scroll containers (safe & idempotent)
          try {
            const tables = Array.from(doc.querySelectorAll("table"));
            for (const table of tables) {
              if (table.closest(".inkleaf-table-scroll")) continue;
              if (table.parentElement?.closest("table")) continue; // nested table
              // Skip full-page layout wrapper tables containing many paragraphs/headings
              if (table.querySelectorAll("p, h1, h2, h3").length > 8) continue;
              const parent = table.parentNode;
              if (!parent) continue;
              const wrapper = doc.createElement("div");
              wrapper.className = "inkleaf-table-scroll";
              parent.insertBefore(wrapper, table);
              wrapper.appendChild(table);
            }
          } catch {
            // ignore DOM errors on malformed XHTML
          }

          applyPreferredBodyTextAlign(
            doc,
            (curS.overrideBookStyles ?? true) ? curS.textAlign || "left" : null
          );

          // Prevent duplicate listener binding if epubjs re-emits rendered for same doc
          const flaggedDoc = doc as Document & { __inkleafBound?: boolean };
          if (flaggedDoc.__inkleafBound) {
            syncHighlightsToRendition(rendition, highlightsRef.current);
            return;
          }
          flaggedDoc.__inkleafBound = true;

          let touchStartScreenX = 0;
          let touchStartScreenY = 0;
          let touchStartTime = 0;
          let touchMoved = false;
          let lastTouchHandledAt = 0;
          let touchStartTableEl: HTMLElement | null = null;
          let touchStartTableScrollLeft = 0;
          let edgeDragEligible = false;
          let edgeDragActive = false;
          let edgeDragStartBrightness = 100;

          const resolveSectionRelativeHref = (rawHref: string): string => {
            const hashIdx = rawHref.indexOf("#");
            const filePart = hashIdx >= 0 ? rawHref.slice(0, hashIdx) : rawHref;
            const fragPart = hashIdx >= 0 ? rawHref.slice(hashIdx) : "";
            const baseHref = section?.href || "";
            if (!filePart) {
              return baseHref ? `${baseHref}${fragPart}` : rawHref;
            }
            const baseDir = baseHref.includes("/")
              ? baseHref.slice(0, baseHref.lastIndexOf("/") + 1)
              : "";
            const resolvedPath = normalizeHref(baseDir + filePart);
            return `${resolvedPath}${fragPart}`;
          };

          const computeViewportRatio = (clientX: number, screenX?: number): number => {
            const containerEl = viewerRef.current;
            const iframeEl = view?.iframe;
            if (containerEl && iframeEl) {
              const containerRect = containerEl.getBoundingClientRect();
              const iframeRect = iframeEl.getBoundingClientRect();
              const parentX = iframeRect.left + clientX;
              if (containerRect.width > 0) {
                const r = (parentX - containerRect.left) / containerRect.width;
                if (Number.isFinite(r) && r >= -0.05 && r <= 1.05) {
                  return Math.max(0, Math.min(1, r));
                }
              }
            }
            if (typeof screenX === "number" && window.innerWidth > 0) {
              return Math.max(0, Math.min(1, screenX / window.innerWidth));
            }
            return 0.5;
          };

          const handleZoneTap = (clientX: number, screenX?: number) => {
            setSelection(null);
            setFootnote(null);
            if (settingsRef.current.flow !== "paginated") {
              setBarsVisible((v) => !v);
              return;
            }
            const ratio = computeViewportRatio(clientX, screenX);
            const action = resolveTapZoneAction(
              ratio,
              settingsRef.current.mobileGestures?.tapZones
            );
            if (action === "prev") {
              rendition.prev();
            } else if (action === "next") {
              rendition.next();
            } else {
              setBarsVisible((v) => !v);
            }
          };

          const extractImageCaption = (el: Element): string | undefined => {
            const figcaption = el
              .closest("figure")
              ?.querySelector("figcaption")
              ?.textContent?.trim();
            if (figcaption) return figcaption.slice(0, 200);
            const alt = el.getAttribute("alt")?.trim();
            if (alt) return alt.slice(0, 200);
            const svgTitle = el
              .closest("svg")
              ?.querySelector("title")
              ?.textContent?.trim();
            if (svgTitle) return svgTitle.slice(0, 200);
            return undefined;
          };

          const tryOpenImage = (target: HTMLElement | null): boolean => {
            const imgEl = target?.closest("img") as HTMLImageElement | null;
            if (imgEl && imgEl.src) {
              if (isSafeLightboxUrl(imgEl.src)) {
                setLightbox({
                  src: imgEl.src,
                  caption: extractImageCaption(imgEl),
                });
                return true;
              }
              return false;
            }
            const svgImage = target?.closest("image") as SVGImageElement | null;
            if (svgImage) {
              const rawHref =
                svgImage.getAttribute("href") ||
                svgImage.getAttribute("xlink:href") ||
                "";
              if (!rawHref) return false;
              const caption = extractImageCaption(svgImage);
              if (isSafeLightboxUrl(rawHref)) {
                setLightbox({ src: rawHref, caption });
                return true;
              }
              // Resolve relative EPUB archive path for SVG <image>
              const resolvedPath = resolveSectionRelativeHref(rawHref).split("#")[0];
              const archive = (
                book as unknown as {
                  archive?: { createUrl?: (path: string) => Promise<string> };
                }
              ).archive;
              if (archive?.createUrl && resolvedPath) {
                archive
                  .createUrl(resolvedPath)
                  .then((blobUrl) => {
                    if (blobUrl && isSafeLightboxUrl(blobUrl)) {
                      setLightbox({ src: blobUrl, caption });
                    }
                  })
                  .catch(() => {});
                return true;
              }
            }
            return false;
          };

          const findElementByIdOrName = (
            targetDoc: Document | null,
            id: string
          ): Element | null => {
            if (!targetDoc) return null;
            const byId = targetDoc.getElementById(id);
            if (byId) return byId;
            // Fallback for EPUB 2 <a name="..."> anchors
            const anchors = targetDoc.getElementsByTagName("a");
            for (let i = 0; i < anchors.length; i++) {
              if (anchors[i].getAttribute("name") === id) return anchors[i];
            }
            return null;
          };

          const resolveFootnotePreview = async (
            anchor: HTMLAnchorElement
          ): Promise<boolean> => {
            const rawHref = anchor.getAttribute("href") || "";
            const hashIdx = rawHref.indexOf("#");
            if (hashIdx < 0) return false;
            const filePart = rawHref.slice(0, hashIdx);
            const rawFrag = rawHref.slice(hashIdx + 1);
            let targetId = rawFrag;
            try {
              targetId = decodeURIComponent(rawFrag);
            } catch {
              // keep raw fragment
            }
            if (!targetId) return false;

            const rawAnchorLabel = (anchor.textContent || "").trim();
            const titleLabel = rawAnchorLabel || "注释";
            let foundText = "";
            const resolvedTargetHref = resolveSectionRelativeHref(rawHref);

            // 1. Same-document footnote lookup
            if (!filePart) {
              const el = findElementByIdOrName(doc, targetId);
              if (el) {
                const container = el.closest("aside, li, dd, p, div") || el;
                foundText = extractFootnoteText(container);
              }
            } else {
              // 2. Cross-document footnote lookup via epubjs book.load
              try {
                const resolvedPath = resolvedTargetHref.split("#")[0];
                const loaded = (await book.load(resolvedPath)) as
                  | Document
                  | string
                  | null;
                let targetDoc: Document | null = null;
                if (typeof loaded === "string") {
                  targetDoc = new DOMParser().parseFromString(
                    loaded,
                    "application/xhtml+xml"
                  );
                } else if (loaded && typeof loaded.getElementById === "function") {
                  targetDoc = loaded;
                }
                const el = findElementByIdOrName(targetDoc, targetId);
                if (el) {
                  const container = el.closest("aside, li, dd, p, div") || el;
                  foundText = extractFootnoteText(container);
                }
              } catch {
                // fallback to normal navigation
              }
            }

            if (foundText) {
              setFootnote({
                title: `注释 ${titleLabel}`,
                text: foundText.slice(0, 1200),
                targetHref: resolvedTargetHref,
              });
              return true;
            }
            return false;
          };

          doc.addEventListener(
            "touchstart",
            (e: TouchEvent) => {
              if (e.touches.length === 1) {
                const t = e.touches[0];
                touchStartScreenX = t.screenX;
                touchStartScreenY = t.screenY;
                touchStartTime = Date.now();
                touchMoved = false;
                const targetEl = e.target as HTMLElement | null;
                const tableWrapper = targetEl?.closest(
                  ".inkleaf-table-scroll"
                ) as HTMLElement | null;
                touchStartTableEl =
                  tableWrapper &&
                  tableWrapper.scrollWidth > tableWrapper.clientWidth + 2
                    ? tableWrapper
                    : null;
                touchStartTableScrollLeft = touchStartTableEl?.scrollLeft ?? 0;

                const startRatio = computeViewportRatio(t.clientX, t.screenX);
                edgeDragEligible =
                  Boolean(settingsRef.current.mobileGestures?.edgeBrightnessDrag) &&
                  !touchStartTableEl &&
                  startRatio <= 0.14;
                edgeDragActive = false;
                edgeDragStartBrightness = settingsRef.current.brightness ?? 100;
              } else {
                edgeDragEligible = false;
                edgeDragActive = false;
              }
            },
            { passive: true }
          );

          doc.addEventListener(
            "touchmove",
            (e: TouchEvent) => {
              if (e.touches.length !== 1) return;
              const rawDx = e.touches[0].screenX - touchStartScreenX;
              const rawDy = e.touches[0].screenY - touchStartScreenY;
              const absDx = Math.abs(rawDx);
              const absDy = Math.abs(rawDy);
              if (absDx > 12 || absDy > 12) {
                touchMoved = true;
              }

              if (edgeDragEligible) {
                if (win.getSelection()?.toString()?.trim()) {
                  edgeDragEligible = false;
                  edgeDragActive = false;
                  return;
                }
                if (!edgeDragActive && absDy > 16 && absDy > absDx * 1.4) {
                  edgeDragActive = true;
                }
                if (edgeDragActive) {
                  e.preventDefault();
                  const deltaBrightness = (-rawDy / 220) * 60;
                  const nextBrightness = Math.max(
                    40,
                    Math.min(100, Math.round(edgeDragStartBrightness + deltaBrightness))
                  );
                  if (nextBrightness !== settingsRef.current.brightness) {
                    handleUpdateSettingsRef.current({ brightness: nextBrightness });
                  }
                  setDragBrightnessHud(nextBrightness);
                }
              }
            },
            { passive: false }
          );

          const finishEdgeDrag = () => {
            if (!edgeDragActive) return false;
            edgeDragActive = false;
            edgeDragEligible = false;
            lastTouchHandledAt = Date.now();
            if (brightnessHudTimerRef.current) {
              clearTimeout(brightnessHudTimerRef.current);
            }
            brightnessHudTimerRef.current = setTimeout(() => {
              setDragBrightnessHud(null);
            }, 500);
            return true;
          };

          doc.addEventListener("touchcancel", () => {
            finishEdgeDrag();
            edgeDragEligible = false;
            touchStartTableEl = null;
          });

          doc.addEventListener(
            "touchend",
            (e: TouchEvent) => {
              if (finishEdgeDrag()) return;
              edgeDragEligible = false;
              const startedInScrollableTable = touchStartTableEl;
              const tableScrollDelta = startedInScrollableTable
                ? Math.abs(
                    startedInScrollableTable.scrollLeft - touchStartTableScrollLeft
                  )
                : 0;
              touchStartTableEl = null;

              if (e.changedTouches.length !== 1) return;
              const target = e.target as HTMLElement | null;
              // Only real links should swallow page-turn gestures. Some EPUBs
              // (e.g. print-page markers like <a id="page_14" />) parse into
              // large anchor elements without href wrapping body text.
              if (target?.closest("a[href]")) return;

              const touch = e.changedTouches[0];
              const dx = touch.screenX - touchStartScreenX;
              const dy = touch.screenY - touchStartScreenY;
              const dt = Date.now() - touchStartTime;

              // Check text selection (user may be dragging selection handles)
              const selText = win.getSelection()?.toString()?.trim();
              if (selText) return;

              // If user scrolled inside a wide horizontal table, do not turn page or tap
              if (tableScrollDelta > 4) {
                lastTouchHandledAt = Date.now();
                return;
              }

              // 1. Horizontal swipe in paginated mode (respects mobileGestures settings & wide tables)
              const gestureCfg = settingsRef.current.mobileGestures;
              const swipeEnabled = gestureCfg?.swipeTurnPage ?? true;
              const swipeThreshold = getSwipeThresholdPx(gestureCfg?.swipeSensitivity);
              if (
                settingsRef.current.flow === "paginated" &&
                swipeEnabled &&
                !startedInScrollableTable &&
                Math.abs(dx) > swipeThreshold &&
                Math.abs(dx) > Math.abs(dy) * 1.25
              ) {
                lastTouchHandledAt = Date.now();
                if (dx < 0) rendition.next();
                else rendition.prev();
                return;
              }

              // 2. Direct tap detection (reliable on iPhone Safari where click may not fire)
              if (!touchMoved && Math.abs(dx) < 14 && Math.abs(dy) < 14 && dt < 400) {
                lastTouchHandledAt = Date.now();
                if (tryOpenImage(target)) return;
                handleZoneTap(touch.clientX, touch.screenX);
              }
            },
            { passive: true }
          );

          // Capture phase ensures footnote interception runs BEFORE epubjs's link.onclick handler
          doc.addEventListener(
            "click",
            (e: MouseEvent) => {
              const target = e.target as HTMLElement | null;
              const anchor = target?.closest("a[href]") as HTMLAnchorElement | null;
              if (anchor) {
                if (isFootnoteAnchor(anchor)) {
                  e.preventDefault();
                  e.stopImmediatePropagation();
                  resolveFootnotePreview(anchor).then((shown) => {
                    if (!shown) {
                      const rawHref = anchor.getAttribute("href");
                      if (rawHref) {
                        pushNavHistory();
                        rendition.display(resolveSectionRelativeHref(rawHref));
                      }
                    }
                  });
                  return;
                }
                // Regular internal book link: record jump-back location before epubjs navigates
                const href = anchor.getAttribute("href") || "";
                if (href && !/^https?:\/\//i.test(href)) {
                  pushNavHistory();
                }
                return;
              }

              // Skip synthetic click fired right after touch handling
              if (Date.now() - lastTouchHandledAt < 500) return;

              const selText = win.getSelection()?.toString()?.trim();
              if (selText) return;

              if (tryOpenImage(target)) {
                e.preventDefault();
                return;
              }

              handleZoneTap(e.clientX, e.screenX);
            },
            true
          );

          const reportIframeActivity = () => {
            notifyReadingActivityRef.current();
          };
          doc.addEventListener("pointerdown", reportIframeActivity, { passive: true });
          doc.addEventListener("wheel", reportIframeActivity, { passive: true });
          doc.addEventListener("touchstart", reportIframeActivity, { passive: true });
          doc.defaultView?.addEventListener("scroll", reportIframeActivity, {
            passive: true,
          });

          doc.addEventListener("keydown", (e: KeyboardEvent) => {
            notifyReadingActivityRef.current();
            if (e.isComposing || e.metaKey || e.ctrlKey || modalOpenRef.current)
              return;
            if (e.key === "?") {
              e.preventDefault();
              setShortcutsOpen(true);
            } else if (e.shiftKey && !e.altKey && (e.key === "F" || e.key === "f")) {
              e.preventDefault();
              toggleFullscreenRef.current();
            } else if (
              e.key === "Backspace" ||
              (e.altKey && e.key === "ArrowLeft")
            ) {
              e.preventDefault();
              jumpBackRef.current();
            } else if (
              !e.altKey &&
              (e.key === "ArrowRight" ||
                e.key === "PageDown" ||
                (e.key === " " && !e.shiftKey))
            ) {
              e.preventDefault();
              rendition.next();
            } else if (
              !e.altKey &&
              (e.key === "ArrowLeft" ||
                e.key === "PageUp" ||
                (e.key === " " && e.shiftKey))
            ) {
              e.preventDefault();
              rendition.prev();
            } else if (!e.altKey && (e.key === "t" || e.key === "T")) {
              e.preventDefault();
              setNavTab("toc");
              setNavOpen((v) => !v);
            } else if (
              !e.altKey &&
              ((!e.shiftKey && e.key === "f") || e.key === "/")
            ) {
              e.preventDefault();
              setNavTab("search");
              setNavOpen(true);
            } else if (!e.altKey && (e.key === "b" || e.key === "B")) {
              e.preventDefault();
              toggleBookmarkRef.current();
            } else if (e.key === "[") {
              e.preventDefault();
              if (spineIndexRef.current <= 0) return;
              const prevIdx = spineIndexRef.current - 1;
              const item = book.spine.get(prevIdx) as { href?: string } | null;
              if (item?.href) {
                pushNavHistory();
                rendition.display(item.href);
              }
            } else if (e.key === "]") {
              e.preventDefault();
              const nextIdx = spineIndexRef.current + 1;
              const item = book.spine.get(nextIdx) as { href?: string } | null;
              if (item?.href) {
                pushNavHistory();
                rendition.display(item.href);
              }
            } else if (e.key === "Escape") {
              setLightbox(null);
              setShortcutsOpen(false);
              setFootnote(null);
              setAiOpen(false);
              setAppearanceOpen(false);
              setSelection(null);
              if (!navPinnedRef.current) setNavOpen(false);
            }
          });

          syncHighlightsToRendition(rendition, highlightsRef.current);
        }
      );

      displayWithAnchorFallback(
        rendition,
        book,
        initialCfi,
        initialAnchor,
        initialPercentage
      ).catch(() => rendition.display());
    },
    [
      applyThemeToRendition,
      displayWithAnchorFallback,
      pushNavHistory,
      scheduleFontReadyReflow,
      scheduleProgressSync,
      syncHighlightsToRendition,
    ]
  );

  // Reapply typography or remount spread when window crosses mobile/desktop breakpoint
  useEffect(() => {
    const onResize = () => {
      const nextProfile = detectDeviceProfile();
      if (nextProfile === deviceProfileRef.current) return;
      deviceProfileRef.current = nextProfile;
      setDeviceProfile(nextProfile);

      const prev = settingsRef.current;
      const next = resolveSettingsForDevice(prev, nextProfile);
      setSettings(next);

      if (epubBookRef.current && next.spread !== prev.spread) {
        mountRendition(
          epubBookRef.current,
          currentCfiRef.current || undefined,
          next,
          currentAnchorRef.current,
          percentageRef.current
        );
      } else if (renditionRef.current) {
        applyThemeToRendition(renditionRef.current, next);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [applyThemeToRendition, mountRendition]);

  // Initial load: fetch metadata + settings + local custom fonts + EPUB binary
  useEffect(() => {
    let cancelled = false;

    async function init() {
      setLoading(true);
      setError("");

      try {
        const [metaRes, settingsRes, fontsRes] = await Promise.all([
          fetch(`/api/books/${bookId}`, { cache: "no-store" }),
          fetch("/api/settings", { cache: "no-store" }),
          fetch("/api/fonts", { cache: "no-store" }),
        ]);

        if (metaRes.status === 401 || settingsRes.status === 401) {
          if (!cancelled) setAuthLocked(true);
          return;
        }

        if (!metaRes.ok) {
          throw new Error("无法加载书籍信息");
        }

        const metaData: {
          book: Book;
          progress: ReadingProgress | null;
          bookmarks: Bookmark[];
          highlights: Highlight[];
        } = await metaRes.json();

        const settingsData = settingsRes.ok ? await settingsRes.json() : null;
        const fontsData = fontsRes.ok ? await fontsRes.json() : null;
        const availableFonts: CustomFontInfo[] = fontsData?.fonts || [];
        const rawSettings: ReaderSettings = settingsData?.reader
          ? { ...DEFAULT_READER_SETTINGS, ...settingsData.reader }
          : DEFAULT_READER_SETTINGS;
        const profile = detectDeviceProfile();
        const loadedSettings = resolveSettingsForDevice(rawSettings, profile);

        // Fallback gracefully if customFont was deleted on another device
        if (
          loadedSettings.fontFamily === "custom" &&
          (!loadedSettings.customFont ||
            !availableFonts.some((f) => f.file === loadedSettings.customFont))
        ) {
          loadedSettings.fontFamily = "serif";
          loadedSettings.customFont = "";
        }

        if (cancelled) return;
        customFontsRef.current = availableFonts;
        deviceProfileRef.current = profile;
        setDeviceProfile(profile);
        setCustomFonts(availableFonts);
        setBookMeta(metaData.book);
        setBookmarks(metaData.bookmarks || []);
        setHighlights(metaData.highlights || []);
        setSettings(loadedSettings);

        // Determine latest progress between server SQLite & local IndexedDB
        const localProg = await getLocalProgress(bookId);
        const serverProg = metaData.progress;

        let startCfi: string | undefined;
        let startAnchor: ReadingAnchor | null | undefined;
        let startPercentage = 0;
        let initialTitle = "";
        if (serverProg && localProg) {
          if (serverProg.updated_at >= localProg.updated_at) {
            startCfi = serverProg.cfi;
            startAnchor = serverProg.anchor;
            startPercentage = serverProg.percentage || 0;
            initialTitle = serverProg.chapter_title || "";
            lastLocalProgressAtRef.current = serverProg.updated_at;
            if (
              (serverProg.cfi !== localProg.cfi ||
                Math.abs((serverProg.percentage || 0) - (localProg.percentage || 0)) >=
                  0.5) &&
              serverProg.updated_at - localProg.updated_at > 5000
            ) {
              // Keep local position in jump-back history so the reader can undo if needed
              if (localProg.cfi) {
                setNavHistory((prev) => [
                  ...prev.slice(-19),
                  {
                    cfi: localProg.cfi,
                    anchor: localProg.anchor ?? null,
                    label: localProg.chapter_title || "本地原位置",
                    percentage: localProg.percentage || 0,
                  },
                ]);
              }
              setSyncNotice(
                `已同步另一设备的最新进度（${Math.round(serverProg.percentage)}%）`
              );
              setTimeout(() => setSyncNotice(null), 4500);
            }
          } else {
            startCfi = localProg.cfi;
            startAnchor = localProg.anchor;
            startPercentage = localProg.percentage || 0;
            initialTitle = localProg.chapter_title || "";
            lastLocalProgressAtRef.current = localProg.updated_at;
            // Push newer local offline progress to server
            pushProgressNow({
              cfi: localProg.cfi,
              percentage: localProg.percentage,
              chapter_title: localProg.chapter_title,
              spine_index: localProg.spine_index,
              updated_at: localProg.updated_at,
              anchor: localProg.anchor ?? null,
            });
          }
        } else if (serverProg) {
          startCfi = serverProg.cfi;
          startAnchor = serverProg.anchor;
          startPercentage = serverProg.percentage || 0;
          initialTitle = serverProg.chapter_title || "";
          lastLocalProgressAtRef.current = serverProg.updated_at;
        } else if (localProg) {
          startCfi = localProg.cfi;
          startAnchor = localProg.anchor;
          startPercentage = localProg.percentage || 0;
          initialTitle = localProg.chapter_title || "";
          lastLocalProgressAtRef.current = localProg.updated_at;
        }

        // Support deep-link jump from Global Notes page (?highlight=<id>)
        const targetHighlightId =
          typeof window !== "undefined"
            ? new URLSearchParams(window.location.search).get("highlight")
            : null;
        if (targetHighlightId && Array.isArray(metaData.highlights)) {
          const targetHl = (metaData.highlights as Highlight[]).find(
            (h) => h.id === targetHighlightId
          );
          if (targetHl) {
            if (startCfi) {
              setNavHistory((prev) => [
                ...prev.slice(-19),
                {
                  cfi: startCfi!,
                  anchor: startAnchor ?? null,
                  label: initialTitle || "原阅读位置",
                  percentage: startPercentage || 0,
                },
              ]);
            }
            suppressInitialRelocatedSyncRef.current = true;
            startCfi = targetHl.cfi_range;
            startAnchor = targetHl.anchor ?? null;
            if (typeof targetHl.anchor?.totalProgression === "number") {
              startPercentage = Math.round(targetHl.anchor.totalProgression * 1000) / 10;
            }
            if (targetHl.chapter_title) initialTitle = targetHl.chapter_title;
            setSyncNotice("已定位至摘录位置");
            setTimeout(() => setSyncNotice(null), 3200);
          }
          try {
            window.history.replaceState(null, "", window.location.pathname);
          } catch {
            // ignore
          }
        }

        if (initialTitle) {
          chapterTitleRef.current = initialTitle;
          setChapterTitle(initialTitle);
        }

        // Load EPUB binary (IndexedDB cache first, then server)
        let epubData = await getCachedEpub(bookId);
        if (!epubData) {
          const fileRes = await fetch(`/api/books/${bookId}/file`);
          if (!fileRes.ok) throw new Error("无法下载 EPUB 文件");
          epubData = await fileRes.arrayBuffer();
          await cacheEpub(bookId, epubData);
        }

        if (cancelled) return;

        const ePub = (await import("epubjs")).default;
        const book = ePub(epubData);
        epubBookRef.current = book;

        await book.ready;
        if (cancelled) {
          book.destroy();
          return;
        }

        // Strip any untrusted <script> tags from EPUB content so allowScriptedContent stays safe
        const spineHooks = (
          book.spine as unknown as {
            hooks?: { content?: { register: (fn: (doc: Document) => void) => void } };
          }
        )?.hooks;
        spineHooks?.content?.register((doc: Document) => {
          doc.querySelectorAll("script").forEach((el) => el.remove());
        });

        const nav = await book.loaded.navigation;
        const packaging = (
          book as unknown as {
            packaging?: { navPath?: string; ncxPath?: string };
          }
        ).packaging;
        const navPath = packaging?.navPath || packaging?.ncxPath;
        const spine = book.spine as unknown as {
          get?: (target: string) => unknown;
        };
        const resolveTocHrefForSpine = (href: string) =>
          resolveTocHref(href, navPath, spine?.get ? (t) => spine.get?.(t) : undefined);
        const mappedToc = mapToc(nav?.toc, resolveTocHrefForSpine);
        tocRef.current = mappedToc;
        setToc(mappedToc);

        locationsReadyRef.current = false;
        setLocationsReady(false);
        currentCfiRef.current = "";
        currentAnchorRef.current = null;
        latestProgressRef.current = null;
        hasUnsyncedProgressRef.current = false;

        mountRendition(
          book,
          startCfi,
          loadedSettings,
          startAnchor,
          startPercentage
        );
        setLoading(false);

        // Generate locations in background for accurate percentage, page count & slider
        book.locations
          .generate(1200)
          .then(() => {
            if (cancelled || epubBookRef.current !== book) return;
            locationsReadyRef.current = true;
            setLocationsReady(true);
            const totalLocs = book.locations.length();
            if (totalLocs > 0) {
              setBookTotalPages(totalLocs);
            }
            if (currentCfiRef.current) {
              const activeCfi = currentCfiRef.current;
              const p = book.locations.percentageFromCfi(activeCfi);
              if (typeof p === "number" && Number.isFinite(p)) {
                const exactPct = Math.max(0, Math.round(p * 1000) / 10);
                percentageRef.current = exactPct;
                setPercentage(exactPct);

                // Persist the corrected percentage immediately without requiring a page turn
                // (heals positions saved before locations finished generating).
                const prevAnchor = currentAnchorRef.current;
                // Only reuse anchor fields (textQuote/blockIndex/spineIndex) when the
                // anchor belongs to this exact CFI; never mix stale anchor with new CFI.
                const prevSpine = prevAnchor?.spineIndex;
                const consistentAnchor =
                  prevAnchor &&
                  (prevAnchor.cfi === activeCfi ||
                    (typeof prevSpine === "number" && prevSpine === spineIndexRef.current))
                    ? prevAnchor
                    : null;
                const healSpine =
                  typeof prevAnchor?.spineIndex === "number" &&
                  (consistentAnchor || prevAnchor.cfi === activeCfi)
                    ? prevAnchor.spineIndex
                    : spineIndexRef.current;
                const nextAnchor: ReadingAnchor = {
                  ...(consistentAnchor || {}),
                  version: 1,
                  format: "epub",
                  spineIndex: healSpine,
                  cfi: activeCfi,
                  totalProgression:
                    Math.round((exactPct / 100) * 10000) / 10000,
                };
                currentAnchorRef.current = nextAnchor;
                scheduleProgressSync({
                  cfi: activeCfi,
                  percentage: exactPct,
                  chapter_title: chapterTitleRef.current,
                  spine_index: healSpine,
                  anchor: nextAnchor,
                });
              }
              const locIdx = (
                book.locations as unknown as {
                  locationFromCfi?: (cfi: string) => number;
                }
              ).locationFromCfi?.(currentCfiRef.current);
              if (typeof locIdx === "number" && Number.isFinite(locIdx) && locIdx >= 0) {
                setBookPage(locIdx + 1);
              }
            }
          })
          .catch(() => {});
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "打开书籍失败");
          setLoading(false);
        }
      }
    }

    init();

    return () => {
      cancelled = true;
      if (renditionRef.current) {
        try {
          renditionRef.current.destroy();
        } catch {
          // ignore
        }
        renditionRef.current = null;
      }
      if (epubBookRef.current) {
        try {
          epubBookRef.current.destroy();
        } catch {
          // ignore
        }
        epubBookRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId]);

  // Global keyboard shortcuts when focus is outside iframe
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable
      ) {
        if (e.key === "Escape") {
          (target as HTMLElement).blur?.();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey) return;

      if (e.key === "Escape") {
        setLookupState(null);
        setBilingualOpen(false);
        setLightbox(null);
        setShortcutsOpen(false);
        setFootnote(null);
        setAiOpen(false);
        setAppearanceOpen(false);
        setSelection(null);
        if (!navPinnedRef.current) setNavOpen(false);
        return;
      }

      // Don't hijack reader shortcuts while a modal/popover/lightbox is open
      if (modalOpenRef.current) return;

      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (e.shiftKey && !e.altKey && (e.key === "F" || e.key === "f")) {
        e.preventDefault();
        toggleFullscreenRef.current();
      } else if (e.key === "Backspace" || (e.altKey && e.key === "ArrowLeft")) {
        e.preventDefault();
        jumpBackRef.current();
      } else if (
        !e.altKey &&
        (e.key === "ArrowRight" ||
          e.key === "PageDown" ||
          (e.key === " " && !e.shiftKey && tag !== "BUTTON" && tag !== "A"))
      ) {
        e.preventDefault();
        renditionRef.current?.next();
      } else if (
        !e.altKey &&
        (e.key === "ArrowLeft" ||
          e.key === "PageUp" ||
          (e.key === " " && e.shiftKey && tag !== "BUTTON" && tag !== "A"))
      ) {
        e.preventDefault();
        renditionRef.current?.prev();
      } else if (!e.altKey && (e.key === "t" || e.key === "T")) {
        e.preventDefault();
        setNavTab("toc");
        setNavOpen((v) => !v);
      } else if (
        !e.altKey &&
        ((!e.shiftKey && e.key === "f") || e.key === "/")
      ) {
        e.preventDefault();
        setNavTab("search");
        setNavOpen(true);
      } else if (!e.altKey && (e.key === "b" || e.key === "B")) {
        e.preventDefault();
        toggleBookmarkRef.current();
      } else if (e.key === "[") {
        e.preventDefault();
        const book = epubBookRef.current;
        if (book && spineIndexRef.current > 0) {
          const prevIdx = spineIndexRef.current - 1;
          const item = book.spine.get(prevIdx) as { href?: string } | null;
          if (item?.href) {
            pushNavHistory();
            renditionRef.current?.display(item.href);
          }
        }
      } else if (e.key === "]") {
        e.preventDefault();
        const book = epubBookRef.current;
        if (book) {
          const nextIdx = spineIndexRef.current + 1;
          const item = book.spine.get(nextIdx) as { href?: string } | null;
          if (item?.href) {
            pushNavHistory();
            renditionRef.current?.display(item.href);
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pushNavHistory]);

  // Show the jump-back pill briefly after a jump (including sync-conflict
  // notices), then auto-dismiss so it never stays on screen forever.
  useEffect(() => {
    if (jumpPillTimerRef.current) {
      clearTimeout(jumpPillTimerRef.current);
      jumpPillTimerRef.current = null;
    }
    if (navHistory.length === 0) {
      setJumpPillVisible(false);
      return;
    }
    setJumpPillVisible(true);
    jumpPillTimerRef.current = setTimeout(() => {
      setJumpPillVisible(false);
      jumpPillTimerRef.current = null;
    }, 8000);
    return () => {
      if (jumpPillTimerRef.current) {
        clearTimeout(jumpPillTimerRef.current);
        jumpPillTimerRef.current = null;
      }
    };
  }, [navHistory]);

  // Clean up debounced settings & HUD timers on unmount
  useEffect(() => {
    return () => {
      if (settingsSaveTimerRef.current) {
        clearTimeout(settingsSaveTimerRef.current);
      }
      if (brightnessHudTimerRef.current) {
        clearTimeout(brightnessHudTimerRef.current);
      }
      if (jumpPillTimerRef.current) {
        clearTimeout(jumpPillTimerRef.current);
      }
    };
  }, []);

  // Update appearance settings (layout properties saved per device profile: mobile vs desktop)
  async function handleUpdateSettings(patch: Partial<ReaderSettings>) {
    const cur = settingsRef.current;
    const profile = detectDeviceProfile();
    const layoutKeys: Array<keyof DeviceLayoutSettings> = [
      "fontSize",
      "lineHeight",
      "marginHorizontal",
      "marginVertical",
      "spread",
    ];
    const layoutPatch: Partial<DeviceLayoutSettings> = {};
    for (const key of layoutKeys) {
      if (patch[key] !== undefined) {
        (layoutPatch as Record<string, unknown>)[key] = patch[key];
      }
    }

    const nextMobileLayout =
      profile === "mobile"
        ? { ...(cur.mobileLayout || {}), ...layoutPatch }
        : cur.mobileLayout;
    const nextDesktopLayout =
      profile === "desktop"
        ? { ...(cur.desktopLayout || {}), ...layoutPatch }
        : cur.desktopLayout;

    const nextMobileGestures = patch.mobileGestures
      ? {
          ...DEFAULT_READER_SETTINGS.mobileGestures!,
          ...(cur.mobileGestures || {}),
          ...patch.mobileGestures,
        }
      : cur.mobileGestures;

    const next: ReaderSettings = {
      ...cur,
      ...patch,
      mobileLayout: nextMobileLayout,
      desktopLayout: nextDesktopLayout,
      mobileGestures: nextMobileGestures,
    };

    const needRemount =
      (patch.flow !== undefined && patch.flow !== cur.flow) ||
      (patch.spread !== undefined && patch.spread !== cur.spread);

    const needThemeApply =
      patch.theme !== undefined ||
      patch.fontSize !== undefined ||
      patch.lineHeight !== undefined ||
      patch.fontFamily !== undefined ||
      patch.cjkFont !== undefined ||
      patch.serifFont !== undefined ||
      patch.sansFont !== undefined ||
      patch.monoFont !== undefined ||
      patch.customFont !== undefined ||
      patch.fontWeight !== undefined ||
      patch.paragraphSpacing !== undefined ||
      patch.textIndent !== undefined ||
      patch.textAlign !== undefined ||
      patch.overrideBookStyles !== undefined ||
      patch.marginHorizontal !== undefined ||
      patch.marginVertical !== undefined ||
      patch.chineseConversion !== undefined ||
      patch.codeHighlight !== undefined ||
      patch.customCssEnabled !== undefined ||
      patch.customCss !== undefined ||
      patch.textFilterRules !== undefined;

    settingsRef.current = next;
    setSettings(next);

    if (needRemount && epubBookRef.current) {
      mountRendition(
        epubBookRef.current,
        currentCfiRef.current || undefined,
        next,
        currentAnchorRef.current,
        percentageRef.current
      );
    } else if (needThemeApply && renditionRef.current) {
      applyThemeToRendition(renditionRef.current, next);
    }

    // Merge and debounce PUT /api/settings so rapid slider drags never race out-of-order
    const serverPatch: Partial<ReaderSettings> = {
      ...pendingSettingsPatchRef.current,
    };
    if (patch.theme !== undefined) serverPatch.theme = patch.theme;
    if (patch.flow !== undefined) serverPatch.flow = patch.flow;
    if (patch.fontFamily !== undefined) serverPatch.fontFamily = patch.fontFamily;
    if (patch.cjkFont !== undefined) serverPatch.cjkFont = patch.cjkFont;
    if (patch.serifFont !== undefined) serverPatch.serifFont = patch.serifFont;
    if (patch.sansFont !== undefined) serverPatch.sansFont = patch.sansFont;
    if (patch.monoFont !== undefined) serverPatch.monoFont = patch.monoFont;
    if (patch.customFont !== undefined) serverPatch.customFont = patch.customFont;
    if (patch.fontWeight !== undefined) serverPatch.fontWeight = patch.fontWeight;
    if (patch.paragraphSpacing !== undefined)
      serverPatch.paragraphSpacing = patch.paragraphSpacing;
    if (patch.textIndent !== undefined) serverPatch.textIndent = patch.textIndent;
    if (patch.textAlign !== undefined) serverPatch.textAlign = patch.textAlign;
    if (patch.overrideBookStyles !== undefined)
      serverPatch.overrideBookStyles = patch.overrideBookStyles;
    if (patch.footerProgressMode !== undefined)
      serverPatch.footerProgressMode = patch.footerProgressMode;
    if (patch.brightness !== undefined) serverPatch.brightness = patch.brightness;
    if (patch.warmth !== undefined) serverPatch.warmth = patch.warmth;
    if (patch.keepScreenAwake !== undefined)
      serverPatch.keepScreenAwake = patch.keepScreenAwake;
    if (patch.mobileGestures !== undefined)
      serverPatch.mobileGestures = nextMobileGestures;
    if (patch.chineseConversion !== undefined)
      serverPatch.chineseConversion = patch.chineseConversion;
    if (patch.codeHighlight !== undefined)
      serverPatch.codeHighlight = patch.codeHighlight;
    if (patch.customCssEnabled !== undefined)
      serverPatch.customCssEnabled = patch.customCssEnabled;
    if (patch.customCss !== undefined)
      serverPatch.customCss = patch.customCss;
    if (patch.textFilterRules !== undefined)
      serverPatch.textFilterRules = patch.textFilterRules;

    if (Object.keys(layoutPatch).length > 0) {
      if (profile === "mobile") {
        serverPatch.mobileLayout = nextMobileLayout;
      } else {
        serverPatch.desktopLayout = nextDesktopLayout;
      }
    }

    pendingSettingsPatchRef.current = serverPatch;
    if (settingsSaveTimerRef.current) clearTimeout(settingsSaveTimerRef.current);
    settingsSaveTimerRef.current = setTimeout(() => {
      const payload = pendingSettingsPatchRef.current;
      pendingSettingsPatchRef.current = {};
      if (Object.keys(payload).length === 0) return;
      fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reader: payload }),
      }).catch(() => {});
    }, 300);
  }
  handleUpdateSettingsRef.current = handleUpdateSettings;

  function cycleFooterProgressMode() {
    const curMode: FooterProgressMode = settingsRef.current.footerProgressMode || "chapter";
    const nextIdx = (FOOTER_MODE_ORDER.indexOf(curMode) + 1) % FOOTER_MODE_ORDER.length;
    const nextMode = FOOTER_MODE_ORDER[nextIdx];
    handleUpdateSettings({ footerProgressMode: nextMode });
    if (nextMode === "hidden") {
      setSyncNotice("已隐藏纸书页脚，点击屏幕中央可随时重新开启");
      setTimeout(() => setSyncNotice(null), 2600);
    }
  }

  function openSettingsAt(section: SettingsSectionId) {
    setSettingsSection(section);
    setSettingsOpen(true);
  }

  async function reloadSettingsFromServer() {
    try {
      const [settingsRes, fontsRes] = await Promise.all([
        fetch("/api/settings"),
        fetch("/api/fonts"),
      ]);
      if (fontsRes.ok) {
        const fontsData = await fontsRes.json();
        const nextFonts: CustomFontInfo[] = fontsData.fonts || [];
        customFontsRef.current = nextFonts;
        setCustomFonts(nextFonts);
      }
      if (settingsRes.ok) {
        const data = await settingsRes.json();
        if (data?.reader) {
          const prev = settingsRef.current;
          const resolved = resolveSettingsForDevice(
            data.reader,
            deviceProfileRef.current
          );
          const needRemount =
            resolved.flow !== prev.flow || resolved.spread !== prev.spread;
          settingsRef.current = resolved;
          setSettings(resolved);
          if (needRemount && epubBookRef.current) {
            mountRendition(
              epubBookRef.current,
              currentCfiRef.current || undefined,
              resolved,
              currentAnchorRef.current,
              percentageRef.current
            );
          } else if (renditionRef.current) {
            applyThemeToRendition(renditionRef.current, resolved);
          }
        }
      }
      setSettingsVersion((v) => v + 1);
    } catch {
      // ignore transient reload failures
    }
  }

  function handleToggleNavPin() {
    setNavPinned((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(NAV_PIN_STORAGE_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }

  // Resize epub.js rendition after React commits updated horizontal/vertical margin or pinned sidebar width
  useEffect(() => {
    const rendition = renditionRef.current as unknown as {
      resize?: (w?: number, h?: number, cfi?: string) => void;
    } | null;
    const viewer = viewerRef.current;
    if (!rendition?.resize || !viewer) return;

    const timer = setTimeout(() => {
      const w = viewer.clientWidth;
      const h = viewer.clientHeight;
      if (w > 0 && h > 0) {
        rendition.resize?.(w, h, currentCfiRef.current || undefined);
      }
    }, 60);

    return () => clearTimeout(timer);
  }, [settings.marginHorizontal, settings.marginVertical, navPinned, navOpen]);

  // Bookmarks
  const existingBookmark = bookmarks.find((b) => b.cfi === currentCfi);

  async function handleToggleBookmark() {
    if (!currentCfi) return;
    if (existingBookmark) {
      await handleDeleteBookmark(existingBookmark.id);
      return;
    }
    const res = await fetch(`/api/books/${bookId}/bookmarks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi: currentCfi,
        label: chapterTitle || `位置 ${Math.round(percentage)}%`,
        percentage,
        anchor: currentAnchorRef.current ?? undefined,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setBookmarks((prev) => [data.bookmark, ...prev]);
    }
  }
  toggleBookmarkRef.current = handleToggleBookmark;

  async function handleDeleteBookmark(id: string) {
    const res = await fetch(
      `/api/books/${bookId}/bookmarks?bookmarkId=${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
    if (res.ok) {
      setBookmarks((prev) => prev.filter((b) => b.id !== id));
    }
  }

  function clearIframeSelection() {
    const rendition = renditionRef.current;
    if (!rendition) return;
    const contents = rendition.getContents() as unknown as Array<{
      window?: Window;
    }>;
    contents?.forEach((c) => {
      try {
        c.window?.getSelection()?.removeAllRanges();
      } catch {
        // ignore
      }
    });
  }

  // Highlights
  async function handleCreateHighlight(color: HighlightColor, note = "") {
    if (!selection) return;
    const { cfiRange, text, anchor } = selection;
    setSelectionError("");

    try {
      const res = await fetch(`/api/books/${bookId}/highlights`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cfi_range: cfiRange,
          text,
          note: note.trim(),
          color,
          chapter_title: chapterTitle,
          anchor: anchor ?? undefined,
        }),
      });
      if (!res.ok) {
        setSelectionError("保存划线失败，请重试");
        return;
      }

      const data = await res.json();
      const created: Highlight = data.highlight;

      clearPendingSelectionMark();
      clearIframeSelection();
      setSelection(null);
      setSelectionNoteOpen(false);
      setSelectionNoteText("");

      setHighlights((prev) => {
        const exists = prev.some(
          (h) => h.id === created.id || h.cfi_range === created.cfi_range
        );
        if (exists) {
          return prev.map((h) =>
            h.id === created.id || h.cfi_range === created.cfi_range
              ? created
              : h
          );
        }
        return [created, ...prev];
      });
      if (renditionRef.current) {
        if (appliedHighlightCfisRef.current.has(created.cfi_range)) {
          try {
            renditionRef.current.annotations.remove(
              created.cfi_range,
              "highlight"
            );
          } catch {
            // ignore
          }
          appliedHighlightCfisRef.current.delete(created.cfi_range);
        }
        syncHighlightsToRendition(renditionRef.current, [created]);
      }
    } catch {
      setSelectionError("网络异常，保存失败");
    }
  }

  async function handleDeleteHighlight(id: string) {
    const target = highlights.find((h) => h.id === id);
    const res = await fetch(
      `/api/books/${bookId}/highlights?highlightId=${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
    if (res.ok) {
      setHighlights((prev) => prev.filter((h) => h.id !== id));
      if (target && renditionRef.current) {
        try {
          renditionRef.current.annotations.remove(target.cfi_range, "highlight");
        } catch {
          // ignore
        } finally {
          appliedHighlightCfisRef.current.delete(target.cfi_range);
        }
      }
    }
  }

  async function handleUpdateHighlightNote(id: string, note: string) {
    const res = await fetch(`/api/books/${bookId}/highlights`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, note }),
    });
    if (res.ok) {
      const data = await res.json();
      setHighlights((prev) =>
        prev.map((h) => (h.id === id ? data.highlight : h))
      );
    }
  }

  async function handleUpdateHighlightColor(id: string, color: HighlightColor) {
    const existing = highlights.find((h) => h.id === id);
    if (existing?.color === color) return;
    const res = await fetch(`/api/books/${bookId}/highlights`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, color }),
    });
    if (res.ok) {
      const data = await res.json();
      const updated = data.highlight as Highlight | undefined;
      if (updated) {
        setHighlights((prev) =>
          prev.map((h) => (h.id === id ? updated : h))
        );
        if (renditionRef.current) {
          try {
            renditionRef.current.annotations.remove(updated.cfi_range, "highlight");
          } catch {
            // ignore
          } finally {
            appliedHighlightCfisRef.current.delete(updated.cfi_range);
          }
          syncHighlightsToRendition(renditionRef.current, [updated]);
        }
      }
    }
  }

  function handleNavigate(
    target: string,
    anchor?: ReadingAnchor | null,
    fallbackPercentage?: number
  ) {
    pushNavHistory();
    if (
      renditionRef.current &&
      epubBookRef.current &&
      (anchor || fallbackPercentage !== undefined)
    ) {
      displayWithAnchorFallback(
        renditionRef.current,
        epubBookRef.current,
        target,
        anchor,
        fallbackPercentage
      ).catch(() => {});
      return;
    }
    renditionRef.current?.display(target);
  }

  function handleSliderStart() {
    if (!sliderStartCfiRef.current && currentCfiRef.current) {
      sliderStartCfiRef.current = currentCfiRef.current;
    }
  }

  function handleSliderInput(nextPct: number) {
    setPercentage(nextPct);
  }

  function handleSliderCommit(nextPct: number) {
    const preDragCfi = sliderStartCfiRef.current || currentCfiRef.current;
    sliderStartCfiRef.current = null;
    if (preDragCfi) pushNavHistory(preDragCfi);

    setPercentage(nextPct);
    const book = epubBookRef.current;
    if (!book) return;
    if (locationsReady && book.locations.length() > 0) {
      const cfi = book.locations.cfiFromPercentage(nextPct / 100);
      if (cfi) renditionRef.current?.display(cfi);
    } else {
      const spineItems = (book.spine as unknown as { items?: Array<{ href: string }> })?.items;
      if (spineItems?.length) {
        const idx = Math.min(
          spineItems.length - 1,
          Math.floor((nextPct / 100) * spineItems.length)
        );
        renditionRef.current?.display(spineItems[idx].href);
      }
    }
  }

  function triggerSelectionAi(mode: PendingAiAction["mode"]) {
    if (!selection) return;
    setPendingAiAction({
      mode,
      selectedText: selection.text,
      ts: Date.now(),
    });
    setSelection(null);
    setAiOpen(true);
  }

  // Extract visible text & page ratio on the currently rendered screen for TTS alignment
  const getVisiblePageAnchor = useCallback((): {
    visibleText: string;
    pageRatio: number;
  } => {
    const rendition = renditionRef.current as unknown as {
      location?: {
        start?: { cfi?: string; displayed?: { page?: number; total?: number } };
        end?: { cfi?: string };
      };
      getRange?: (cfi: string) => Range | undefined;
    } | null;

    const loc = rendition?.location;
    const page = loc?.start?.displayed?.page ?? 1;
    const total = loc?.start?.displayed?.total ?? 1;
    const pageRatio =
      total > 1 ? Math.max(0, Math.min(1, (page - 1) / total)) : 0;

    let visibleText = "";
    try {
      if (loc?.start?.cfi && rendition?.getRange) {
        const startRange = rendition.getRange(loc.start.cfi);
        const endRange = loc.end?.cfi
          ? rendition.getRange(loc.end.cfi)
          : undefined;
        if (startRange) {
          const doc = startRange.startContainer.ownerDocument;
          if (doc) {
            if (
              endRange &&
              endRange.endContainer.ownerDocument === doc
            ) {
              const range = doc.createRange();
              range.setStart(startRange.startContainer, startRange.startOffset);
              range.setEnd(endRange.endContainer, endRange.endOffset);
              visibleText = range.toString().trim();
            } else {
              // Fallback: collect text from startRange forward
              const walker = doc.createTreeWalker(
                doc.body,
                NodeFilter.SHOW_TEXT
              );
              let started = false;
              let collected = "";
              let node: Node | null;
              while ((node = walker.nextNode()) && collected.length < 300) {
                const parentEl = node.parentElement;
                if (
                  parentEl?.closest(
                    '[data-inkleaf-filter-hidden="1"], [data-inkleaf-filter-match="1"]'
                  )
                ) {
                  continue;
                }
                if (node === startRange.startContainer) {
                  started = true;
                  collected += (node.textContent || "").slice(
                    startRange.startOffset
                  );
                } else if (started) {
                  collected += node.textContent || "";
                }
              }
              visibleText = collected.trim();
            }
          }
        }
      }
    } catch {
      // ignore range extraction errors and rely on pageRatio fallback
    }

    return { visibleText, pageRatio };
  }, []);

  const locateSentenceCfi = useCallback(
    (
      sentence: string,
      chunkIndex: number,
      totalChunks: number
    ): { startCfi: string; rangeCfi: string } | null => {
      const rendition = renditionRef.current as unknown as {
        getContents?: () => Array<{
          document?: Document;
          cfiFromRange?: (range: Range) => string;
        }>;
      } | null;

      if (!rendition?.getContents) return null;
      const content = rendition.getContents()[0];
      const doc = content?.document;
      if (!doc?.body || !content.cfiFromRange) return null;

      const normSentence = sentence.replace(/\s+/g, "");
      if (normSentence.length < 2) return null;

      // Build normalized text map across visible text nodes in current chapter
      const nodes: Array<{ node: Text; start: number; offsets: number[] }> = [];
      let fullNorm = "";
      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
      let cur: Node | null;
      while ((cur = walker.nextNode())) {
        const parentEl = cur.parentElement;
        if (
          parentEl?.closest(
            '[data-inkleaf-filter-hidden="1"], [data-inkleaf-filter-match="1"]'
          )
        ) {
          continue;
        }
        const raw = cur.textContent || "";
        if (!raw) continue;
        const offsets: number[] = [];
        const start = fullNorm.length;
        for (let i = 0; i < raw.length; i++) {
          if (!/\s/.test(raw[i])) {
            fullNorm += raw[i];
            offsets.push(i);
          }
        }
        if (offsets.length > 0) {
          nodes.push({ node: cur as Text, start, offsets });
        }
      }
      if (!fullNorm) return null;

      const probe = normSentence.slice(0, Math.min(24, normSentence.length));
      const fallbackProbe = normSentence.slice(
        0,
        Math.min(12, normSentence.length)
      );
      const expectedPos =
        totalChunks > 0 ? (chunkIndex / totalChunks) * fullNorm.length : 0;

      const findClosest = (needle: string): number => {
        if (!needle) return -1;
        let bestIdx = -1;
        let bestDist = Infinity;
        let searchFrom = 0;
        while (searchFrom < fullNorm.length) {
          const idx = fullNorm.indexOf(needle, searchFrom);
          if (idx === -1) break;
          const dist = Math.abs(idx - expectedPos);
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = idx;
          }
          searchFrom = idx + Math.max(1, Math.floor(needle.length / 2));
        }
        return bestIdx;
      };

      let matchIdx = findClosest(probe);
      if (matchIdx === -1 && fallbackProbe !== probe) {
        matchIdx = findClosest(fallbackProbe);
      }
      if (matchIdx === -1) return null;

      const startEntry = nodes.find(
        (n) => matchIdx >= n.start && matchIdx < n.start + n.offsets.length
      );
      if (!startEntry) return null;

      const endNormIdx = Math.min(
        fullNorm.length - 1,
        matchIdx + normSentence.length - 1
      );
      const endEntry =
        nodes.find(
          (n) => endNormIdx >= n.start && endNormIdx < n.start + n.offsets.length
        ) ?? startEntry;

      try {
        const startOffset = startEntry.offsets[matchIdx - startEntry.start];
        const pointRange = doc.createRange();
        pointRange.setStart(startEntry.node, startOffset);
        pointRange.setEnd(
          startEntry.node,
          Math.min(startEntry.node.length, startOffset + 1)
        );
        const startCfi = content.cfiFromRange(pointRange);
        if (!startCfi) return null;

        let rangeCfi = startCfi;
        try {
          const endOffset = endEntry.offsets[endNormIdx - endEntry.start];
          const fullRange = doc.createRange();
          fullRange.setStart(startEntry.node, startOffset);
          fullRange.setEnd(
            endEntry.node,
            Math.min(endEntry.node.length, endOffset + 1)
          );
          const computed = content.cfiFromRange(fullRange);
          if (computed) rangeCfi = computed;
        } catch {
          // fallback to point CFI
        }

        return { startCfi, rangeCfi };
      } catch {
        return null;
      }
    },
    []
  );

  // Turn the reader page to keep up with the sentence currently being spoken by TTS
  const syncPageToSentence = useCallback(
    (sentence: string, chunkIndex: number, totalChunks: number) => {
      const rendition = renditionRef.current as unknown as {
        location?: { start?: { cfi?: string }; end?: { cfi?: string } };
        epubcfi?: { compare: (a: string, b: string) => number };
        display?: (target: string) => Promise<void>;
      } | null;

      if (!rendition?.display) return;
      const located = locateSentenceCfi(sentence, chunkIndex, totalChunks);
      if (!located) return;

      try {
        const loc = rendition.location;
        if (
          loc?.start?.cfi &&
          loc?.end?.cfi &&
          rendition.epubcfi?.compare
        ) {
          const cmpStart = rendition.epubcfi.compare(
            located.startCfi,
            loc.start.cfi
          );
          const cmpEnd = rendition.epubcfi.compare(
            located.startCfi,
            loc.end.cfi
          );
          if (cmpStart >= 0 && cmpEnd <= 0) {
            return; // Already visible on screen
          }
        }

        ttsDrivingUntilRef.current = Date.now() + 1400;
        rendition.display(located.startCfi).catch(() => {});
      } catch {
        // ignore CFI comparison/display errors
      }
    },
    [locateSentenceCfi]
  );

  // Highlight the actively spoken TTS sentence inside the EPUB rendition
  const handleActiveTtsSentence = useCallback(
    (sentence: string | null, chunkIndex: number, totalChunks: number) => {
      clearTtsHighlightMark();
      if (!sentence) {
        activeTtsSentenceRef.current = null;
        setTtsPlaying(false);
        return;
      }
      activeTtsSentenceRef.current = { sentence, chunkIndex, totalChunks };
      setTtsPlaying(true);

      const rendition = renditionRef.current;
      if (!rendition) return;
      const located = locateSentenceCfi(sentence, chunkIndex, totalChunks);
      if (!located?.rangeCfi) return;
      if (located.rangeCfi === pendingMarkCfiRef.current) return;

      try {
        rendition.annotations.underline(
          located.rangeCfi,
          {},
          undefined,
          "inkleaf-tts-hl",
          {
            stroke: "rgba(59, 130, 246, 0.9)",
            "stroke-width": "2px",
            fill: "rgba(59, 130, 246, 0.18)",
            "fill-opacity": "1",
          }
        );
        ttsMarkCfiRef.current = located.rangeCfi;
      } catch {
        // ignore annotation errors
      }
    },
    [clearTtsHighlightMark, locateSentenceCfi]
  );
  activeTtsHandlerRef.current = handleActiveTtsSentence;

  const handleCloseTts = useCallback(() => {
    setTtsOpen(false);
    setTtsPlaying(false);
    activeTtsSentenceRef.current = null;
    clearTtsHighlightMark();
  }, [clearTtsHighlightMark]);

  const handleTtsAdvanceChapter = useCallback(
    (href: string, nextIdx: number) => {
      clearTtsHighlightMark();
      ttsDrivingUntilRef.current = Date.now() + 1800;
      setSpineIndex(nextIdx);
      renditionRef.current?.display(href);
    },
    [clearTtsHighlightMark]
  );

  if (authLocked) {
    return (
      <AuthGate
        onUnlocked={() => {
          window.location.reload();
        }}
      />
    );
  }

  const themeStyle = THEME_STYLES[settings.theme] ?? THEME_STYLES.light;

  const lastJump = navHistory.length > 0 ? navHistory[navHistory.length - 1] : null;

  const paperFooterProgressText = formatEpubFooterProgress(
    settings.footerProgressMode || "chapter",
    {
      chapterPage,
      chapterTotalPages,
      bookPage,
      bookTotalPages,
      percentage,
    }
  );

  return (
    <div
      data-reader-theme={settings.theme}
      className="fixed inset-0 flex overflow-hidden transition-colors duration-200"
      style={{ backgroundColor: themeStyle.bg, color: themeStyle.fg }}
    >
      {/* Left Navigation Sidebar (docks inline on desktop when pinned) */}
      <NavigationDrawer
        open={navOpen}
        pinned={navPinned}
        onTogglePin={handleToggleNavPin}
        activeTab={navTab}
        onTabChange={setNavTab}
        onClose={() => setNavOpen(false)}
        bookId={bookId}
        toc={toc}
        currentHref={currentHref}
        bookmarks={bookmarks}
        highlights={highlights}
        onNavigate={handleNavigate}
        onDeleteBookmark={handleDeleteBookmark}
        onDeleteHighlight={handleDeleteHighlight}
        onUpdateHighlightNote={handleUpdateHighlightNote}
        onUpdateHighlightColor={handleUpdateHighlightColor}
        onOpenQuoteCard={(hl) =>
          setQuoteCardData({
            text: hl.text,
            note: hl.note,
            bookTitle: bookMeta?.title || "",
            bookAuthor: bookMeta?.author || "",
            chapterTitle: hl.chapter_title || chapterTitle,
            color: hl.color,
            createdAt: hl.created_at,
          })
        }
      />

      {/* Reader Column */}
      <div className="relative flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        {/* Top Toolbar */}
        <header
          style={{
            backgroundColor: themeStyle.chromeBg,
            borderColor: themeStyle.border,
          }}
          className={`absolute top-0 inset-x-0 z-30 border-b backdrop-blur-md transition-transform duration-200 safe-top ${
            barsVisible ? "translate-y-0" : "-translate-y-full"
          }`}
        >
          <div className="h-13 px-2 sm:px-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Link
                href="/"
                className="p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors shrink-0"
                title="返回书架"
              >
                <ArrowLeft className="w-4 h-4 sm:w-5 sm:h-5" />
              </Link>
              <div className="min-w-0">
                <h1 className="text-[13px] sm:text-sm font-medium truncate">
                  {bookMeta?.title || "加载中…"}
                </h1>
                <div className="flex items-center gap-1.5 text-[11px] opacity-60 truncate">
                  <span className="truncate">{chapterTitle || "正文"}</span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-0.5 shrink-0">
                    {syncState === "synced" && (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        已同步
                      </>
                    )}
                    {syncState === "syncing" && (
                      <>
                        <Cloud className="w-3 h-3 animate-pulse opacity-70" />
                        同步中
                      </>
                    )}
                    {syncState === "offline" && (
                      <>
                        <CloudOff className="w-3 h-3 opacity-70" />
                        离线
                      </>
                    )}
                    {syncState === "conflict" && (
                      <>
                        <Cloud className="w-3 h-3 text-amber-500" />
                        <span className="text-amber-600">有新进度</span>
                      </>
                    )}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
              <button
                onClick={() => {
                  if (navOpen && navTab === "toc") {
                    setNavOpen(false);
                  } else {
                    setNavTab("toc");
                    setNavOpen(true);
                  }
                }}
                className={`p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  navOpen && navTab === "toc" ? "bg-[var(--accent-soft)]" : ""
                }`}
                title="目录与笔记 (T)"
              >
                <List className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </button>
              <button
                onClick={() => {
                  setNavTab("search");
                  setNavOpen(true);
                }}
                className={`p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  navOpen && navTab === "search" ? "bg-[var(--accent-soft)]" : ""
                }`}
                title="全书搜索 (/)"
              >
                <Search className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </button>
              <button
                onClick={handleToggleBookmark}
                className={`p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  existingBookmark ? "bg-[var(--accent-soft)]" : ""
                }`}
                title={existingBookmark ? "取消书签 (B)" : "添加书签 (B)"}
              >
                {existingBookmark ? (
                  <BookmarkCheck className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                ) : (
                  <BookmarkIcon className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                )}
              </button>
              <button
                onClick={() => setTtsOpen((v) => !v)}
                className={`p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  ttsOpen ? "bg-[var(--accent-soft)]" : ""
                }`}
                title="听书 (TTS 朗读)"
              >
                <Headphones className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </button>
              <button
                onClick={() => setBilingualOpen((v) => !v)}
                className={`p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  bilingualOpen ? "bg-[var(--accent-soft)]" : ""
                }`}
                title="本章双语对照"
              >
                <Languages className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </button>
              <button
                onClick={() => setAppearanceOpen((v) => !v)}
                className={`p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  appearanceOpen ? "bg-[var(--accent-soft)]" : ""
                }`}
                title="排版、护眼与手势"
              >
                <Type className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </button>
              {fullscreenSupported && (
                <button
                  onClick={() => void toggleFullscreen()}
                  className={`p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                    isFullscreen ? "bg-[var(--accent-soft)]" : ""
                  }`}
                  title={isFullscreen ? "退出全屏 (Shift+F)" : "进入全屏 (Shift+F)"}
                >
                  {isFullscreen ? (
                    <Minimize className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                  ) : (
                    <Maximize className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                  )}
                </button>
              )}
              <button
                onClick={() => setShortcutsOpen(true)}
                className="hidden sm:inline-flex p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                title="快捷键帮助 (?)"
              >
                <Keyboard className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </button>
              <a
                href={`/api/books/${bookId}/file?download=1`}
                download
                className="p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                title="下载电子书"
              >
                <Download className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </a>
              <button
                onClick={() => setAiOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 ml-0.5 rounded-lg bg-[var(--accent-soft)] hover:bg-[var(--bg-muted)] text-xs font-medium transition-colors cursor-pointer"
                title="AI 伴读助手"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">AI 伴读</span>
              </button>
            </div>
          </div>
        </header>

        {/* Sync Toast Notice */}
        {syncNotice && !remoteSyncPrompt && (
          <div className="absolute top-16 left-1/2 -translate-x-1/2 z-40 px-4 py-1.5 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs shadow-lg">
            {syncNotice}
          </div>
        )}

        {/* Cross-device Remote Sync Conflict Guard */}
        {remoteSyncPrompt && (
          <div className="absolute top-16 left-1/2 -translate-x-1/2 z-40 max-w-[92vw] flex items-center gap-2.5 pl-3.5 pr-2 py-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-ink)] text-xs shadow-xl">
            <span className="truncate max-w-[200px] sm:max-w-xs">
              另一设备读至{" "}
              <strong className="font-medium">
                {remoteSyncPrompt.chapter_title || "新位置"} ·{" "}
                {Math.round(remoteSyncPrompt.percentage)}%
              </strong>
            </span>
            <button
              onClick={() => {
                const target = remoteSyncPrompt;
                setRemoteSyncPrompt(null);
                lastLocalProgressAtRef.current = Math.max(
                  lastLocalProgressAtRef.current,
                  target.updated_at
                );
                handleNavigate(target.cfi, target.anchor, target.percentage);
              }}
              className="shrink-0 px-2.5 py-1 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-[11px] font-medium transition-colors cursor-pointer"
            >
              跳至最新
            </button>
            <button
              onClick={() => {
                lastLocalProgressAtRef.current = Math.max(
                  lastLocalProgressAtRef.current,
                  remoteSyncPrompt.updated_at
                );
                setRemoteSyncPrompt(null);
              }}
              className="shrink-0 p-1 rounded-full text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
              title="留在当前位置"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Paper-book Subtle Running Header (visible during calm reading when band is wide enough) */}
        {!barsVisible &&
          !loading &&
          !error &&
          (settings.marginVertical ?? 36) >= 22 &&
          (settings.footerProgressMode || "chapter") !== "hidden" && (
            <div
              style={{
                height: `calc(${settings.marginVertical ?? 36}px + env(safe-area-inset-top, 0px))`,
                paddingTop: "env(safe-area-inset-top, 0px)",
              }}
              className="pointer-events-none absolute top-0 inset-x-0 z-20 flex items-center"
            >
              <div
                className="w-full flex items-center justify-between gap-4 text-[11px] leading-none"
                style={{
                  paddingLeft: `max(12px, min(${settings.marginHorizontal}px, 38vw))`,
                  paddingRight: `max(12px, min(${settings.marginHorizontal}px, 38vw))`,
                }}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setBarsVisible(true);
                  }}
                  className="pointer-events-auto truncate opacity-40 hover:opacity-80 transition-opacity py-1 -my-1 cursor-pointer text-left"
                  title="点击唤出顶部工具栏"
                >
                  {bookMeta?.title || ""}
                </button>
              </div>
            </div>
          )}

        {/* Main Reader Viewport */}
        <div
          className="relative flex-1 w-full h-full"
          style={{
            paddingTop: `calc(${settings.marginVertical ?? 36}px + env(safe-area-inset-top, 0px))`,
            paddingBottom: `calc(${settings.marginVertical ?? 36}px + env(safe-area-inset-bottom, 0px))`,
          }}
          onClick={(e) => {
            const target = e.target as HTMLElement | null;
            if (
              target?.closest(
                "button, a, input, textarea, svg, .inkleaf-hl, .inkleaf-pending-hl"
              )
            ) {
              return;
            }
            setFootnote(null);
            if (settingsRef.current.flow !== "paginated") {
              setBarsVisible((v) => !v);
              return;
            }
            const rect = e.currentTarget.getBoundingClientRect();
            if (rect.width <= 0) return;
            const ratio = (e.clientX - rect.left) / rect.width;
            if (ratio < 0.3) renditionRef.current?.prev();
            else if (ratio > 0.7) renditionRef.current?.next();
            else setBarsVisible((v) => !v);
          }}
        >
          {loading && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 opacity-70">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span className="text-sm">正在打开电子书…</span>
            </div>
          )}

          {error && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center p-6 text-center">
              <p className="text-sm text-red-500 mb-4">{error}</p>
              <Link
                href="/"
                className="px-4 py-2 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-sm"
              >
                返回书架
              </Link>
            </div>
          )}

          {/* Desktop Left/Right Page Turn Buttons (reveal on edge hover so full-width text stays unobstructed) */}
          {settings.flow === "paginated" && !loading && !error && (
            <>
              <button
                onClick={() => renditionRef.current?.prev()}
                className="hidden sm:flex absolute left-1 top-1/2 -translate-y-1/2 z-20 w-8 h-24 items-center justify-center rounded-lg opacity-0 hover:opacity-80 focus-visible:opacity-80 hover:bg-[var(--bg-hover)] transition-all cursor-pointer"
                aria-label="上一页"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button
                onClick={() => renditionRef.current?.next()}
                className="hidden sm:flex absolute right-1 top-1/2 -translate-y-1/2 z-20 w-8 h-24 items-center justify-center rounded-lg opacity-0 hover:opacity-80 focus-visible:opacity-80 hover:bg-[var(--bg-hover)] transition-all cursor-pointer"
                aria-label="下一页"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            </>
          )}

          <div
            className="w-full h-full"
            style={{
              paddingLeft: `min(${settings.marginHorizontal}px, 38vw)`,
              paddingRight: `min(${settings.marginHorizontal}px, 38vw)`,
            }}
          >
            <div ref={viewerRef} className="w-full h-full" />
          </div>
        </div>

        {/* Jump-back Floating Pill (Kindle-style Back) */}
        {lastJump && jumpPillVisible && !selection && !footnote && (
          <button
            onClick={handleJumpBack}
            className={`absolute left-4 z-30 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-md hover:bg-[var(--bg-muted)] text-xs font-medium transition-all cursor-pointer ${
              ttsOpen ? "bottom-44" : barsVisible ? "bottom-24" : "bottom-11"
            }`}
            title="返回跳转前的位置 (Backspace)"
          >
            <Undo2 className="w-3.5 h-3.5" />
            <span className="max-w-[160px] truncate">
              返回 · {lastJump.label}
            </span>
          </button>
        )}

        {/* Footnote Preview Popover */}
        {footnote && (
          <div
            className={`absolute left-1/2 -translate-x-1/2 z-40 w-[92vw] max-w-md rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl p-4 space-y-2.5 ${
              ttsOpen ? "bottom-44" : barsVisible ? "bottom-24" : "bottom-14"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--text-ink)]">
                {footnote.title}
              </span>
              <button
                onClick={() => setFootnote(null)}
                className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <p className="text-[13px] leading-relaxed text-[var(--text-soft)] max-h-44 overflow-y-auto">
              {footnote.text}
            </p>
            {footnote.targetHref && (
              <div className="flex justify-end pt-1 border-t border-[var(--border-subtle)]">
                <button
                  onClick={() => {
                    const href = footnote.targetHref;
                    setFootnote(null);
                    if (href) handleNavigate(href);
                  }}
                  className="text-xs text-[var(--text-muted)] hover:text-[var(--text-ink)] underline cursor-pointer"
                >
                  跳转到注释原处
                </button>
              </div>
            )}
          </div>
        )}

        {/* Text Selection Floating Action Bar + Inline Note Composer */}
        {selection && (
          <div
            className={`absolute left-1/2 -translate-x-1/2 z-40 w-[94vw] max-w-md rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl p-3 space-y-2.5 ${
              ttsOpen ? "bottom-44" : barsVisible ? "bottom-24" : "bottom-14"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <p className="text-xs text-[var(--text-muted)] line-clamp-2">
                「{selection.text}」
              </p>
              <button
                onClick={() => setSelection(null)}
                className="p-0.5 text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap">
              {/* Highlight colors + Note button */}
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[var(--text-muted)] mr-0.5">
                  划线
                </span>
                {(
                  [
                    { id: "yellow", cls: "bg-amber-300" },
                    { id: "green", cls: "bg-emerald-300" },
                    { id: "blue", cls: "bg-sky-300" },
                    { id: "pink", cls: "bg-rose-300" },
                  ] as Array<{ id: HighlightColor; cls: string }>
                ).map((c) => (
                  <button
                    key={c.id}
                    onClick={() => {
                      if (selectionNoteOpen) {
                        setSelectionNoteColor(c.id);
                      } else {
                        handleCreateHighlight(c.id);
                      }
                    }}
                    className={`w-5 h-5 rounded-full ${c.cls} ring-1 ring-black/15 hover:scale-110 transition-transform cursor-pointer ${
                      selectionNoteOpen && selectionNoteColor === c.id
                        ? "ring-2 ring-[var(--accent)] ring-offset-1"
                        : ""
                    }`}
                    title="添加高亮"
                  />
                ))}
                <button
                  onClick={() => setSelectionNoteOpen((v) => !v)}
                  className={`inline-flex items-center gap-1 ml-1 px-2 py-1 rounded-md text-xs transition-colors cursor-pointer ${
                    selectionNoteOpen
                      ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                      : "bg-[var(--accent-soft)] text-[var(--text-ink)] hover:bg-[var(--bg-muted)]"
                  }`}
                >
                  <NotebookPen className="w-3 h-3" />
                  笔记
                </button>
                <button
                  onClick={() => {
                    setQuoteCardData({
                      text: selection.text,
                      note: selectionNoteText,
                      bookTitle: bookMeta?.title || "",
                      bookAuthor: bookMeta?.author || "",
                      chapterTitle,
                      color: selectionNoteColor,
                      createdAt: Date.now(),
                    });
                    setSelection(null);
                    setSelectionNoteOpen(false);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[var(--accent-soft)] text-[var(--text-ink)] hover:bg-[var(--bg-muted)] text-xs transition-colors cursor-pointer"
                  title="生成书摘卡片图片"
                >
                  <ImageIcon className="w-3 h-3" />
                  书摘卡
                </button>
                <button
                  onClick={() => {
                    const text = selection.text;
                    setTtsStartFromText({ text, ts: Date.now() });
                    setTtsOpen(true);
                    setSelection(null);
                    setSelectionNoteOpen(false);
                    clearIframeSelection();
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[var(--accent-soft)] text-[var(--text-ink)] hover:bg-[var(--bg-muted)] text-xs transition-colors cursor-pointer"
                  title="从当前选中句子开始听书"
                >
                  <Headphones className="w-3 h-3" />
                  从此听书
                </button>
                <button
                  onClick={() => {
                    setLookupState({
                      query: selection.text,
                      context: selection.anchor?.textQuote
                        ? `${selection.anchor.textQuote.prefix || ""}${selection.text}${selection.anchor.textQuote.suffix || ""}`
                        : undefined,
                      initialMode: "dictionary",
                      cfiRange: selection.cfiRange,
                      anchor: selection.anchor ?? null,
                      chapterTitle: chapterTitleRef.current || chapterTitle,
                    });
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[var(--accent-soft)] text-[var(--text-ink)] hover:bg-[var(--bg-muted)] text-xs transition-colors cursor-pointer"
                  title="查词典、精准翻译与语境百科"
                >
                  <BookA className="w-3 h-3" />
                  查词
                </button>
              </div>

              {/* AI quick actions */}
              <div className="flex items-center gap-1">
                <button
                  onClick={() => triggerSelectionAi("explain")}
                  className="px-2 py-1 rounded-md bg-[var(--accent-soft)] text-[var(--text-ink)] text-xs font-medium hover:bg-[var(--bg-muted)] cursor-pointer"
                >
                  解释
                </button>
                <button
                  onClick={() => triggerSelectionAi("translate")}
                  className="px-2 py-1 rounded-md bg-[var(--accent-soft)] text-[var(--text-ink)] text-xs font-medium hover:bg-[var(--bg-muted)] cursor-pointer"
                >
                  翻译
                </button>
                <button
                  onClick={() => triggerSelectionAi("simplify")}
                  className="px-2 py-1 rounded-md bg-[var(--accent-soft)] text-[var(--text-ink)] text-xs font-medium hover:bg-[var(--bg-muted)] cursor-pointer"
                >
                  提炼
                </button>
                <button
                  onClick={() => triggerSelectionAi("chat")}
                  className="px-2 py-1 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-medium hover:bg-[var(--accent-hover)] cursor-pointer"
                >
                  问 AI
                </button>
              </div>
            </div>

            {selectionNoteOpen && (
              <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                <textarea
                  autoFocus
                  rows={2}
                  value={selectionNoteText}
                  onChange={(e) => setSelectionNoteText(e.target.value)}
                  placeholder="写下你的想法或批注…（选中文本将保持高亮）"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-transparent text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    onClick={() => {
                      setSelectionNoteOpen(false);
                      setSelectionNoteText("");
                    }}
                    className="px-2.5 py-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    onClick={() =>
                      handleCreateHighlight(
                        selectionNoteColor,
                        selectionNoteText
                      )
                    }
                    className="px-3 py-1 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-xs font-medium cursor-pointer"
                  >
                    保存划线与笔记
                  </button>
                </div>
              </div>
            )}

            {selectionError && (
              <p className="text-[11px] text-red-500">{selectionError}</p>
            )}
          </div>
        )}

        {/* TTS Player docked inside reader column so pinned sidebar never overlaps it */}
        <TtsPlayerBar
          open={ttsOpen}
          onClose={handleCloseTts}
          bookId={bookId}
          bookTitle={bookMeta?.title || ""}
          bookAuthor={bookMeta?.author || ""}
          hasCover={Boolean(bookMeta?.cover_path)}
          spineIndex={spineIndex}
          settingsVersion={settingsVersion}
          pageSyncVersion={pageSyncVersion}
          startFromText={ttsStartFromText}
          getVisiblePageAnchor={getVisiblePageAnchor}
          onSentenceChange={syncPageToSentence}
          onActiveSentenceChange={handleActiveTtsSentence}
          onAdvanceChapter={handleTtsAdvanceChapter}
          onOpenSettings={() => openSettingsAt("tts")}
        />

        {/* Paper-book Minimalist Running Footer (Scheme 1 — visible during calm reading) */}
        {!barsVisible &&
          !loading &&
          !error &&
          (settings.marginVertical ?? 36) >= 20 &&
          (settings.footerProgressMode || "chapter") !== "hidden" && (
            <div
              style={{
                height: `calc(${settings.marginVertical ?? 36}px + env(safe-area-inset-bottom, 0px))`,
                paddingBottom: "env(safe-area-inset-bottom, 0px)",
              }}
              className="pointer-events-none absolute bottom-0 inset-x-0 z-20 flex items-center"
            >
              <div
                className="w-full flex items-center justify-between gap-4 text-[11px] leading-none"
                style={{
                  paddingLeft: `max(12px, min(${settings.marginHorizontal}px, 38vw))`,
                  paddingRight: `max(12px, min(${settings.marginHorizontal}px, 38vw))`,
                }}
              >
                <span className="truncate opacity-45">
                  {chapterTitle || bookMeta?.title || ""}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    cycleFooterProgressMode();
                  }}
                  className="pointer-events-auto shrink-0 tabular-nums opacity-55 hover:opacity-100 transition-opacity py-1 -my-1 cursor-pointer"
                  title="点击切换进度显示方式（本章页数 / 百分比 / 全书页码 / 预计用时 / 隐藏）"
                >
                  {paperFooterProgressText}
                </button>
              </div>
            </div>
          )}

        {/* Lightweight Floating Jump Capsule (only shown when chrome bars are open) */}
        <div
          className={`pointer-events-none absolute bottom-3 inset-x-0 z-30 flex justify-center px-3 transition-all duration-200 safe-bottom ${
            barsVisible
              ? "translate-y-0 opacity-100"
              : "translate-y-6 opacity-0"
          }`}
        >
          <div
            style={{
              backgroundColor: themeStyle.chromeBg,
              borderColor: themeStyle.border,
            }}
            className={`w-full max-w-xl rounded-2xl border shadow-xl backdrop-blur-md px-3.5 py-2 space-y-1.5 ${
              barsVisible ? "pointer-events-auto" : "pointer-events-none"
            }`}
          >
            <div className="flex items-center justify-between gap-3 text-[11px]">
              <span className="truncate opacity-70">
                {chapterTitle || bookMeta?.title || "阅读进度"}
              </span>
              <button
                type="button"
                onClick={cycleFooterProgressMode}
                className="shrink-0 px-2 py-0.5 rounded-full border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[10px] opacity-80 hover:opacity-100 transition-colors cursor-pointer"
                title="切换纸书页脚进度显示方式"
              >
                页脚：{FOOTER_MODE_LABELS[settings.footerProgressMode || "chapter"]}
              </button>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                onClick={() => renditionRef.current?.prev()}
                className="p-1 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                title="上一页"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <input
                type="range"
                min={0}
                max={100}
                step={0.5}
                value={percentage}
                onPointerDown={handleSliderStart}
                onTouchStart={handleSliderStart}
                onKeyDown={handleSliderStart}
                onChange={(e) => handleSliderInput(Number(e.target.value))}
                onPointerUp={(e) =>
                  handleSliderCommit(Number((e.target as HTMLInputElement).value))
                }
                onTouchEnd={(e) =>
                  handleSliderCommit(Number((e.target as HTMLInputElement).value))
                }
                onKeyUp={(e) =>
                  handleSliderCommit(Number((e.target as HTMLInputElement).value))
                }
                className="flex-1 accent-[var(--accent)] h-1"
                aria-label="阅读进度"
              />

              <span className="text-[11px] font-medium tabular-nums w-11 text-right opacity-75">
                {percentage.toFixed(1)}%
              </span>

              <button
                onClick={() => renditionRef.current?.next()}
                className="p-1 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                title="下一页"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <ImageLightbox
        src={lightbox?.src ?? null}
        caption={lightbox?.caption}
        onClose={() => setLightbox(null)}
      />

      <AppearancePanel
        open={appearanceOpen}
        settings={settings}
        deviceProfile={deviceProfile}
        customFonts={customFonts}
        onFontsChange={setCustomFonts}
        onChange={handleUpdateSettings}
        onOpenFontSettings={() => {
          setAppearanceOpen(false);
          openSettingsAt("fonts");
        }}
        onOpenShortcuts={() => {
          setAppearanceOpen(false);
          setShortcutsOpen(true);
        }}
        fullscreen={{
          supported: fullscreenSupported,
          active: isFullscreen,
          onToggle: () => {
            void toggleFullscreen();
          },
        }}
        wakeLock={{
          supported: wakeLockSupported,
          active: wakeLockActive,
        }}
        onClose={() => setAppearanceOpen(false)}
      />

      <AiDrawer
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        bookId={bookId}
        bookTitle={bookMeta?.title || ""}
        chapterTitle={chapterTitle}
        spineIndex={spineIndex}
        pendingAction={pendingAiAction}
        onPendingActionConsumed={() => setPendingAiAction(null)}
        onOpenSettings={() => openSettingsAt("ai")}
        settingsVersion={settingsVersion}
        getVisibleText={() => getVisiblePageAnchor().visibleText}
        onNavigateToCitation={(citation) => {
          handleNavigate("", citation.anchor);
          if (typeof window !== "undefined" && window.innerWidth < 1024) {
            setAiOpen(false);
          }
        }}
      />

      <SettingsModal
        open={settingsOpen}
        initialSection={settingsSection}
        onSaved={reloadSettingsFromServer}
        onClose={() => {
          setSettingsOpen(false);
          setSettingsVersion((v) => v + 1);
        }}
      />

      <QuoteCardModal
        data={quoteCardData}
        onClose={() => setQuoteCardData(null)}
      />

      <BilingualDrawer
        open={bilingualOpen}
        onClose={() => setBilingualOpen(false)}
        bookId={bookId}
        spineIndex={spineIndex}
        onNavigateChapter={(href, nextIdx) => {
          pushNavHistory();
          setSpineIndex(nextIdx);
          renditionRef.current?.display(href);
        }}
        onOpenSettings={() => openSettingsAt("ai")}
      />

      {lookupState && (
        <LookupPopover
          query={lookupState.query}
          context={lookupState.context}
          bookTitle={bookMeta?.title || ""}
          bookId={bookId}
          chapterTitle={lookupState.chapterTitle || chapterTitle}
          cfiRange={lookupState.cfiRange}
          anchor={lookupState.anchor ?? null}
          initialMode={lookupState.initialMode}
          onClose={() => setLookupState(null)}
          onSaveAsNote={
            selection && selection.text.trim() === lookupState.query.trim()
              ? (noteText) => {
                  void handleCreateHighlight("yellow", noteText);
                  setLookupState(null);
                }
              : undefined
          }
          onOpenSettings={() => openSettingsAt("ai")}
        />
      )}

      <ShortcutsModal
        open={shortcutsOpen}
        mode="epub"
        onClose={() => setShortcutsOpen(false)}
      />

      <ReaderDisplayOverlay
        brightness={settings.brightness ?? 100}
        warmth={settings.warmth ?? 0}
        theme={settings.theme}
      />

      <BrightnessDragHud brightness={dragBrightnessHud} />
    </div>
  );
}
