"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlignLeft,
  ArrowLeft,
  BookA,
  Bookmark as BookmarkIcon,
  BookmarkCheck,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Cloud,
  CloudOff,
  Columns2,
  Copy,
  Crop,
  Download,
  FileText,
  Headphones,
  Image as ImageIcon,
  Keyboard,
  Languages,
  LayoutGrid,
  List,
  Loader2,
  Maximize,
  Maximize2,
  MessageSquarePlus,
  Minimize,
  Moon,
  ScanText,
  ScrollText,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type {
  PDFDocumentProxy,
  PDFPageProxy,
} from "pdfjs-dist/types/src/display/api";
import {
  Book,
  Bookmark,
  DEFAULT_PDF_BOOK_PREFERENCES,
  DEFAULT_PDF_CROP_BOX,
  DEFAULT_READER_SETTINGS,
  DeviceLayoutSettings,
  FooterProgressMode,
  Highlight,
  HighlightColor,
  LookupMode,
  PdfBookPreferences,
  PdfCropBox,
  PdfOcrCapabilities,
  PdfReflowMode,
  ReaderSettings,
  ReaderTheme,
  ReadingAnchor,
  ReadingProgress,
} from "@/lib/types";
import {
  applySmartPdfCanvasTheme,
  buildReflowParagraphsFromPdfItems,
  detectContentBoundsFromRgba,
  getNextSpreadPage,
  getPrevSpreadPage,
  getSpreadPages,
  PdfRawTextItem,
  ReflowBlock,
  ResolvedPdfPageTheme,
  resolvePdfPageTheme,
  sanitizePdfBookPreferences,
  unionCropBoxes,
} from "@/lib/pdf-enhancements";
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
import { AiDrawer, PendingAiAction } from "./AiDrawer";
import { BilingualDrawer } from "./BilingualDrawer";
import { DisplayComfortControls } from "./DisplayComfortControls";
import { LookupPopover } from "./LookupPopover";
import { NavigationDrawer, NavTab, TocEntry } from "./NavigationDrawer";
import { PdfEnhancePanel } from "./PdfEnhancePanel";
import { PdfOcrPanel } from "./PdfOcrPanel";
import { PdfReflowPane } from "./PdfReflowPane";
import { PdfThumbnailGrid } from "./PdfThumbnailGrid";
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

const NAV_PIN_STORAGE_KEY = "inkleaf_nav_pinned";
const SCROLL_RENDER_RADIUS = 3;
const LARGE_PDF_STREAM_BYTES = 25 * 1024 * 1024; // 25 MB: use HTTP Range lazy streaming instead of full RAM/IDB buffer
const MAX_CANVAS_PIXELS = 8_000_000; // ~32 MB RGBA upper cap per page canvas (prevents iOS/Safari OOM)

function getAdaptiveScrollRadius(
  numPages: number,
  profile: "mobile" | "desktop"
): number {
  if (profile === "mobile" || numPages > 80) return 2;
  return SCROLL_RENDER_RADIUS;
}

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

function detectDeviceProfile(): "mobile" | "desktop" {
  if (typeof window === "undefined") return "desktop";
  return window.innerWidth < 640 ? "mobile" : "desktop";
}

function resolvePdfSettingsForDevice(
  raw: ReaderSettings,
  profile: "mobile" | "desktop"
): ReaderSettings {
  const layoutOverride: Partial<DeviceLayoutSettings> | undefined =
    profile === "mobile" ? raw.mobileLayout : raw.desktopLayout;
  const fallbackMargin = profile === "mobile" ? 12 : 40;
  const fallbackVertical = profile === "mobile" ? 28 : 36;
  return {
    ...DEFAULT_READER_SETTINGS,
    ...raw,
    marginHorizontal:
      layoutOverride?.marginHorizontal ?? raw.marginHorizontal ?? fallbackMargin,
    marginVertical:
      layoutOverride?.marginVertical ?? raw.marginVertical ?? fallbackVertical,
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

function formatPdfFooterProgress(
  mode: FooterProgressMode,
  currentPage: number,
  numPages: number,
  percentage: number,
  outlinePages: Array<{ page: number; label: string }>,
  spreadPages?: number[]
): string {
  if (mode === "hidden" || numPages <= 0) return "";
  const lastVisiblePage =
    spreadPages && spreadPages.length > 0
      ? spreadPages[spreadPages.length - 1]
      : currentPage;
  const pageLabel =
    spreadPages && spreadPages.length === 2
      ? `${spreadPages[0]}–${spreadPages[1]}`
      : `${currentPage}`;
  if (mode === "percentage") {
    const effectivePct = lastVisiblePage >= numPages ? 100 : percentage;
    return `${effectivePct.toFixed(1)}%`;
  }
  if (mode === "pages") {
    return `${pageLabel} / ${numPages} 页`;
  }
  if (mode === "time") {
    const remPages = Math.max(1, numPages - lastVisiblePage + 1);
    const mins = Math.max(1, Math.round(remPages * 1.2));
    if (mins >= 60) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return m > 0 ? `全书约 ${h} 小时 ${m} 分` : `全书约 ${h} 小时`;
    }
    return `全书约 ${mins} 分钟`;
  }
  // "chapter": if outline has a next section, show remaining pages in section; else show current / total
  if (outlinePages.length > 0) {
    let nextSectionPage: number | null = null;
    for (const item of outlinePages) {
      if (item.page > lastVisiblePage) {
        nextSectionPage = item.page;
        break;
      }
    }
    if (nextSectionPage !== null) {
      const rem = nextSectionPage - lastVisiblePage - 1;
      if (rem <= 0) return "本章末页";
      return `本章剩 ${rem} 页`;
    }
    const remToEnd = numPages - lastVisiblePage;
    if (remToEnd <= 0) return "本章末页";
    return `本章剩 ${remToEnd} 页`;
  }
  return `${pageLabel} / ${numPages} 页`;
}

type PdfZoomMode = "fit-width" | "fit-page" | "custom";
type PdfViewMode = "single" | "scroll";

interface PdfReaderProps {
  bookId: string;
}

const THEME_CHROME: Record<
  ReaderTheme,
  { bg: string; fg: string; chromeBg: string; border: string }
> = {
  light: {
    bg: "#f2f2f0",
    fg: "#18181b",
    chromeBg: "rgba(255,255,255,0.94)",
    border: "rgba(24,24,27,0.1)",
  },
  sepia: {
    bg: "#ebe1ca",
    fg: "#3f3222",
    chromeBg: "rgba(244,236,216,0.95)",
    border: "rgba(63,50,34,0.14)",
  },
  dark: {
    bg: "#0e0e10",
    fg: "#e4e4e7",
    chromeBg: "rgba(20,20,22,0.94)",
    border: "rgba(255,255,255,0.1)",
  },
};

function parsePageFromLocator(
  target: string | undefined | null,
  anchor?: ReadingAnchor | null,
  fallbackPercentage?: number,
  numPages = 1
): number | null {
  if (anchor?.page && Number.isFinite(anchor.page) && anchor.page >= 1) {
    return Math.min(numPages, Math.max(1, Math.floor(anchor.page)));
  }
  if (target) {
    const m = target.match(/pdf:page:(\d+)/i);
    if (m?.[1]) {
      const p = Number(m[1]);
      if (Number.isFinite(p) && p >= 1) {
        return Math.min(numPages, Math.max(1, Math.floor(p)));
      }
    }
    const asNum = Number(target);
    if (Number.isFinite(asNum) && asNum >= 1) {
      return Math.min(numPages, Math.max(1, Math.floor(asNum)));
    }
  }
  if (
    typeof fallbackPercentage === "number" &&
    Number.isFinite(fallbackPercentage) &&
    fallbackPercentage > 0 &&
    numPages > 1
  ) {
    const p = Math.round((fallbackPercentage / 100) * (numPages - 1)) + 1;
    return Math.min(numPages, Math.max(1, p));
  }
  return null;
}

function pageToPercentage(page: number, numPages: number): number {
  if (numPages <= 1) return 100;
  return Math.round(((page - 1) / (numPages - 1)) * 1000) / 10;
}

function normalizeForMatch(text: string): string {
  return text.toLowerCase().replace(/\s+/g, "");
}

function shortTextHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function parseHighlightOffsets(
  cfiRange: string
): { start: number; end: number } | null {
  const m = cfiRange.match(/:off:(\d+)-(\d+)/i);
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start, end };
}

function computeSelectionOffsetsInLayer(
  container: HTMLElement,
  sel: Selection
): { start: number; end: number } | null {
  if (sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return null;
  }
  try {
    const preRange = document.createRange();
    preRange.setStart(container, 0);
    preRange.setEnd(range.startContainer, range.startOffset);
    const start = normalizeForMatch(preRange.toString()).length;
    const len = normalizeForMatch(range.toString()).length;
    if (len <= 0) return null;
    return { start, end: start + len };
  } catch {
    return null;
  }
}

function applyHighlightsToTextLayer(
  container: HTMLElement,
  pageHighlights: Highlight[]
) {
  const spans = Array.from(container.querySelectorAll("span"));
  for (const sp of spans) {
    sp.removeAttribute("data-pdf-hl");
  }
  if (pageHighlights.length === 0 || spans.length === 0) return;

  let fullNorm = "";
  const spanRanges: Array<{ el: HTMLSpanElement; start: number; end: number }> = [];
  for (const sp of spans) {
    const norm = normalizeForMatch(sp.textContent || "");
    if (!norm) continue;
    const start = fullNorm.length;
    fullNorm += norm;
    spanRanges.push({ el: sp, start, end: fullNorm.length });
  }
  if (!fullNorm) return;

  for (const hl of pageHighlights) {
    const needle = normalizeForMatch(hl.text || "");
    if (!needle) continue;
    let matchIdx = -1;
    let matchEnd = -1;

    const offsets = parseHighlightOffsets(hl.cfi_range);
    if (offsets && offsets.end <= fullNorm.length) {
      const slice = fullNorm.slice(offsets.start, offsets.end);
      if (slice === needle) {
        matchIdx = offsets.start;
        matchEnd = offsets.end;
      }
    }

    if (matchIdx === -1) {
      const found = fullNorm.indexOf(needle);
      if (found !== -1) {
        matchIdx = found;
        matchEnd = found + needle.length;
      }
    }

    if (matchIdx === -1) continue;
    for (const sr of spanRanges) {
      if (sr.end > matchIdx && sr.start < matchEnd) {
        sr.el.setAttribute("data-pdf-hl", hl.color || "yellow");
      }
    }
  }
}

interface PdfTtsHighlightInfo {
  sentence: string;
  chunkIndex: number;
  totalChunks: number;
}

function applyTtsHighlightToTextLayer(
  container: HTMLElement,
  ttsInfo: PdfTtsHighlightInfo | null,
  scrollIntoView: boolean,
  onBeforeScroll?: () => void
) {
  const spans = Array.from(container.querySelectorAll("span"));
  for (const sp of spans) {
    sp.removeAttribute("data-pdf-tts");
  }
  if (!ttsInfo?.sentence || spans.length === 0) return;

  const normSentence = normalizeForMatch(ttsInfo.sentence);
  if (normSentence.length < 2) return;

  let fullNorm = "";
  const spanRanges: Array<{ el: HTMLSpanElement; start: number; end: number }> = [];
  for (const sp of spans) {
    const norm = normalizeForMatch(sp.textContent || "");
    if (!norm) continue;
    const start = fullNorm.length;
    fullNorm += norm;
    spanRanges.push({ el: sp, start, end: fullNorm.length });
  }
  if (!fullNorm) return;

  const expectedPos =
    ttsInfo.totalChunks > 0
      ? (ttsInfo.chunkIndex / ttsInfo.totalChunks) * fullNorm.length
      : 0;

  const findClosest = (needle: string): number => {
    if (!needle) return -1;
    let bestIdx = -1;
    let bestDist = Infinity;
    let from = 0;
    while (from < fullNorm.length) {
      const idx = fullNorm.indexOf(needle, from);
      if (idx === -1) break;
      const dist = Math.abs(idx - expectedPos);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
      from = idx + Math.max(1, Math.floor(needle.length / 2));
    }
    return bestIdx;
  };

  let matchIdx = findClosest(normSentence);
  let matchLen = normSentence.length;

  if (matchIdx === -1 && normSentence.length >= 12) {
    const probe = normSentence.slice(0, Math.min(24, normSentence.length));
    matchIdx = findClosest(probe);
    if (matchIdx !== -1) {
      matchLen = Math.min(normSentence.length, fullNorm.length - matchIdx);
    }
  }
  if (matchIdx === -1 && normSentence.length >= 6) {
    const probe = normSentence.slice(0, Math.min(12, normSentence.length));
    matchIdx = findClosest(probe);
    if (matchIdx !== -1) {
      matchLen = Math.min(normSentence.length, fullNorm.length - matchIdx);
    }
  }
  if (matchIdx === -1) return;

  const matchEnd = matchIdx + matchLen;
  let firstMatched: HTMLSpanElement | null = null;
  for (const sr of spanRanges) {
    if (sr.end > matchIdx && sr.start < matchEnd) {
      sr.el.setAttribute("data-pdf-tts", "1");
      if (!firstMatched) firstMatched = sr.el;
    }
  }
  if (scrollIntoView && firstMatched) {
    try {
      onBeforeScroll?.();
      firstMatched.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } catch {
      // ignore scroll errors
    }
  }
}

function buildWindowSet(centerPage: number, numPages: number, radius = SCROLL_RENDER_RADIUS): Set<number> {
  const next = new Set<number>();
  if (numPages <= 0) return next;
  const from = Math.max(1, centerPage - radius);
  const to = Math.min(numPages, centerPage + radius);
  for (let p = from; p <= to; p++) next.add(p);
  return next;
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNum: number;
  scale: number;
  defaultSize: { w: number; h: number };
  cropBox: PdfCropBox;
  pageTheme: ResolvedPdfPageTheme;
  highlights: Highlight[];
  ttsInfo?: PdfTtsHighlightInfo | null;
  scrollTtsIntoView?: boolean;
  onBeforeTtsScroll?: () => void;
  isVisible: boolean;
  onTextSelected: (
    pageNum: number,
    text: string,
    offsets: { start: number; end: number } | null
  ) => void;
  onPageTextChars?: (pageNum: number, charCount: number) => void;
}

function PdfPageCanvas({
  pdfDoc,
  pageNum,
  scale,
  defaultSize,
  cropBox,
  pageTheme,
  highlights,
  ttsInfo = null,
  scrollTtsIntoView = false,
  onBeforeTtsScroll,
  isVisible,
  onTextSelected,
  onPageTextChars,
}: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const activeRenderTaskRef = useRef<{ cancel: () => void; promise: Promise<void> } | null>(null);
  const activePageProxyRef = useRef<PDFPageProxy | null>(null);
  const onPageTextCharsRef = useRef(onPageTextChars);
  onPageTextCharsRef.current = onPageTextChars;
  const [dimensions, setDimensions] = useState<{ w: number; h: number }>({
    w: Math.max(1, Math.floor(defaultSize.w * scale)),
    h: Math.max(1, Math.floor(defaultSize.h * scale)),
  });
  const [rendered, setRendered] = useState(false);
  const [textLayerReady, setTextLayerReady] = useState(false);

  const pageHighlights = useMemo(
    () =>
      highlights.filter((hl) => {
        const p = parsePageFromLocator(hl.cfi_range, hl.anchor, undefined, 999999);
        return p === pageNum;
      }),
    [highlights, pageNum]
  );
  const pageHighlightsRef = useRef(pageHighlights);
  pageHighlightsRef.current = pageHighlights;

  // Keep placeholder box accurately sized when scale changes while off-screen
  useEffect(() => {
    if (!isVisible) {
      setDimensions({
        w: Math.max(1, Math.floor(defaultSize.w * scale)),
        h: Math.max(1, Math.floor(defaultSize.h * scale)),
      });
    }
  }, [defaultSize.w, defaultSize.h, scale, isVisible]);

  useEffect(() => {
    let cancelled = false;
    let textLayerInstance: { cancel: () => void } | null = null;

    // Release off-screen GPU canvas backing store & PDF.js page resources to keep memory bounded
    if (!isVisible) {
      if (activeRenderTaskRef.current) {
        try {
          activeRenderTaskRef.current.cancel();
        } catch {
          // ignore
        }
        activeRenderTaskRef.current = null;
      }
      if (activePageProxyRef.current) {
        try {
          activePageProxyRef.current.cleanup();
        } catch {
          // ignore
        }
        activePageProxyRef.current = null;
      }
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
      if (textLayerRef.current) {
        textLayerRef.current.innerHTML = "";
      }
      setRendered(false);
      setTextLayerReady(false);
      return;
    }

    async function renderPage() {
      // Wait for any previous in-flight canvas render to cancel cleanly (avoids PDF.js canvas lock error)
      if (activeRenderTaskRef.current) {
        const prev = activeRenderTaskRef.current;
        activeRenderTaskRef.current = null;
        try {
          prev.cancel();
          await prev.promise.catch(() => {});
        } catch {
          // ignore
        }
      }
      if (cancelled) return;

      try {
        const pageProxy = await pdfDoc.getPage(pageNum);
        if (cancelled) {
          pageProxy.cleanup();
          return;
        }
        activePageProxyRef.current = pageProxy;

        const viewport = pageProxy.getViewport({ scale });
        const cssW = Math.max(1, Math.floor(viewport.width));
        const cssH = Math.max(1, Math.floor(viewport.height));
        setDimensions({ w: cssW, h: cssH });

        const canvas = canvasRef.current;
        const textLayerDiv = textLayerRef.current;
        if (!canvas || !textLayerDiv) return;

        // Cap DPR dynamically by MAX_CANVAS_PIXELS so high zoom / huge pages never OOM Safari/mobile
        const rawDpr = Math.min(window.devicePixelRatio || 1, 2.25);
        const maxDprForBudget = Math.sqrt(
          MAX_CANVAS_PIXELS / Math.max(1, cssW * cssH)
        );
        const dpr = Math.max(0.5, Math.min(rawDpr, maxDprForBudget));
        canvas.width = Math.max(1, Math.floor(cssW * dpr));
        canvas.height = Math.max(1, Math.floor(cssH * dpr));
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;

        const needsPixelTheme =
          pageTheme === "sepia" ||
          pageTheme === "green" ||
          pageTheme === "dark-smart";
        const ctx = canvas.getContext("2d", {
          willReadFrequently: true,
        });
        if (!ctx) return;

        // Ensure clean white paper base before rendering transparent PDF pages
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined;
        const task = pageProxy.render({
          canvasContext: ctx,
          viewport,
          transform,
        });
        activeRenderTaskRef.current = task;
        await task.promise;
        if (activeRenderTaskRef.current === task) {
          activeRenderTaskRef.current = null;
        }
        if (cancelled) return;

        // Apply color-illustration-preserving theme transform directly on canvas pixels
        if (needsPixelTheme && canvas.width > 0 && canvas.height > 0) {
          try {
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            applySmartPdfCanvasTheme(
              imgData.data,
              canvas.width,
              canvas.height,
              pageTheme
            );
            ctx.putImageData(imgData, 0, 0);
          } catch {
            // ignore if canvas readback fails
          }
        }
        if (cancelled) return;
        setRendered(true);

        const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
        if (cancelled) return;
        textLayerDiv.innerHTML = "";
        textLayerDiv.style.setProperty("--scale-factor", String(viewport.scale));

        const textContent = await pageProxy.getTextContent();
        if (cancelled) return;

        // Report compact text character count so scanned/image-only pages can suggest local OCR
        let compactChars = 0;
        for (const item of textContent.items as Array<{ str?: string }>) {
          if (typeof item.str === "string" && item.str) {
            compactChars += item.str.replace(/\s+/g, "").length;
            if (compactChars >= 200) break;
          }
        }
        onPageTextCharsRef.current?.(pageNum, compactChars);

        const tl = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: textLayerDiv,
          viewport,
        });
        textLayerInstance = tl;
        await tl.render();
        if (cancelled) return;

        setTextLayerReady(true);
        applyHighlightsToTextLayer(textLayerDiv, pageHighlightsRef.current);
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (name !== "RenderingCancelledException" && !cancelled) {
          console.warn(`PDF page ${pageNum} render warning:`, err);
        }
      }
    }

    renderPage();

    return () => {
      cancelled = true;
      if (activeRenderTaskRef.current) {
        try {
          activeRenderTaskRef.current.cancel();
        } catch {
          // ignore
        }
      }
      try {
        textLayerInstance?.cancel();
      } catch {
        // ignore
      }
    };
  }, [pdfDoc, pageNum, scale, pageTheme, isVisible]);

  // Cleanup PageProxy & GPU canvas backing store on unmount
  useEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      if (activePageProxyRef.current) {
        try {
          activePageProxyRef.current.cleanup();
        } catch {
          // ignore
        }
        activePageProxyRef.current = null;
      }
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, []);

  // Re-apply highlight overlays once TextLayer is ready or highlights change
  useEffect(() => {
    if (textLayerRef.current && textLayerReady) {
      applyHighlightsToTextLayer(textLayerRef.current, pageHighlights);
    }
  }, [pageHighlights, textLayerReady]);

  // Re-apply live TTS active sentence highlight on this page's TextLayer
  useEffect(() => {
    if (textLayerRef.current && textLayerReady) {
      applyTtsHighlightToTextLayer(
        textLayerRef.current,
        ttsInfo,
        scrollTtsIntoView,
        onBeforeTtsScroll
      );
    }
  }, [ttsInfo, scrollTtsIntoView, onBeforeTtsScroll, textLayerReady]);

  function handleSelectionEnd() {
    const sel = window.getSelection();
    const text = sel?.toString().trim() || "";
    if (!text || !sel || !textLayerRef.current) return;
    const anchorNode = sel.anchorNode;
    if (anchorNode && textLayerRef.current.contains(anchorNode)) {
      const offsets = computeSelectionOffsetsInLayer(textLayerRef.current, sel);
      onTextSelected(pageNum, text, offsets);
    }
  }

  const visFracW = Math.max(0.35, 1 - cropBox.left - cropBox.right);
  const visFracH = Math.max(0.35, 1 - cropBox.top - cropBox.bottom);
  const cropW = Math.max(1, Math.floor(dimensions.w * visFracW));
  const cropH = Math.max(1, Math.floor(dimensions.h * visFracH));
  const cropOffsetX = Math.round(dimensions.w * cropBox.left);
  const cropOffsetY = Math.round(dimensions.h * cropBox.top);
  const isCropped =
    cropBox.top > 0 || cropBox.right > 0 || cropBox.bottom > 0 || cropBox.left > 0;
  const isDarkSurface = pageTheme === "dark-smart" || pageTheme === "dark-invert";

  return (
    <div
      data-pdf-page={pageNum}
      data-pdf-page-theme={pageTheme}
      data-pdf-rendered={rendered ? "1" : "0"}
      style={{ width: cropW, height: cropH }}
      className="relative shadow-md border border-[var(--border-subtle)] select-text shrink-0 overflow-hidden"
      onMouseUp={handleSelectionEnd}
      onTouchEnd={() => {
        setTimeout(handleSelectionEnd, 120);
      }}
    >
      <div
        style={{
          width: dimensions.w,
          height: dimensions.h,
          transform: isCropped
            ? `translate3d(${-cropOffsetX}px, ${-cropOffsetY}px, 0)`
            : undefined,
        }}
        className="relative"
      >
        <canvas
          ref={canvasRef}
          className="pdf-canvas-surface block w-full h-full"
        />
        <div ref={textLayerRef} className="pdf-text-layer" />
      </div>
      {!rendered && isVisible && (
        <div
          className={`absolute inset-0 flex items-center justify-center ${
            isDarkSurface
              ? "bg-zinc-900/75 text-zinc-400"
              : "bg-white/70 text-zinc-500"
          }`}
        >
          <Loader2 className="w-4 h-4 animate-spin" />
        </div>
      )}
    </div>
  );
}

export function PdfReader({ bookId }: PdfReaderProps) {
  const [authLocked, setAuthLocked] = useState(false);
  const [bookMeta, setBookMeta] = useState<Book | null>(null);
  const [settings, setSettings] = useState<ReaderSettings>(DEFAULT_READER_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [scrubPage, setScrubPage] = useState<number | null>(null);
  const [pageInput, setPageInput] = useState("1");
  const [basePageSize, setBasePageSize] = useState<{ w: number; h: number }>({
    w: 612,
    h: 792,
  });

  const [viewMode, setViewMode] = useState<PdfViewMode>("single");
  const [zoomMode, setZoomMode] = useState<PdfZoomMode>("fit-width");
  const [customScale, setCustomScale] = useState<number>(1.0);
  const [viewportBox, setViewportBox] = useState<{ w: number; h: number }>({
    w: 800,
    h: 900,
  });

  // Outline / TOC, bookmarks, highlights
  const [toc, setToc] = useState<TocEntry[]>([]);
  const [outlinePages, setOutlinePages] = useState<Array<{ page: number; label: string }>>([]);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [highlights, setHighlights] = useState<Highlight[]>([]);

  // Chrome & panels
  const [barsVisible, setBarsVisible] = useState(false);
  const [syncState, setSyncState] = useState<"synced" | "syncing" | "offline">("synced");
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [remoteSyncPrompt, setRemoteSyncPrompt] = useState<{
    cfi: string;
    anchor?: ReadingAnchor | null;
    percentage: number;
    chapter_title: string;
    updated_at: number;
  } | null>(null);

  const [navOpen, setNavOpen] = useState(false);
  const [navPinned, setNavPinned] = useState(false);
  const [navTab, setNavTab] = useState<NavTab>("toc");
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
  const [ttsActiveInfo, setTtsActiveInfo] = useState<PdfTtsHighlightInfo | null>(
    null
  );
  const [ttsStartFromText, setTtsStartFromText] = useState<{
    text: string;
    ts: number;
  } | null>(null);
  const [displayPanelOpen, setDisplayPanelOpen] = useState(false);
  const [enhancePanelOpen, setEnhancePanelOpen] = useState(false);
  const [pdfPrefs, setPdfPrefs] = useState<PdfBookPreferences>(
    DEFAULT_PDF_BOOK_PREFERENCES
  );
  const [autoCropBox, setAutoCropBox] = useState<PdfCropBox>(DEFAULT_PDF_CROP_BOX);
  const [autoCropScanning, setAutoCropScanning] = useState(false);
  const [autoCropTrigger, setAutoCropTrigger] = useState(0);
  const [reflowBlocksByPage, setReflowBlocksByPage] = useState<
    Record<number, ReflowBlock[]>
  >({});
  const [reflowLoading, setReflowLoading] = useState(false);
  const [ocrPanelOpen, setOcrPanelOpen] = useState(false);
  const [ocrCapabilities, setOcrCapabilities] = useState<PdfOcrCapabilities | null>(
    null
  );
  const [ocrPages, setOcrPages] = useState<number[]>([]);
  const [ocrTextsByPage, setOcrTextsByPage] = useState<Record<number, string>>({});
  const [ocrLoading, setOcrLoading] = useState(false);
  const [scannedPages, setScannedPages] = useState<Record<number, boolean>>({});
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [dragBrightnessHud, setDragBrightnessHud] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>("reading");
  const [settingsVersion, setSettingsVersion] = useState(0);
  const [pageSyncVersion, setPageSyncVersion] = useState(0);
  const [pendingAiAction, setPendingAiAction] = useState<PendingAiAction | null>(null);

  const ocrPageSet = useMemo(() => new Set(ocrPages), [ocrPages]);

  const { isFullscreen, fullscreenSupported, toggleFullscreen } = useFullscreen();
  const { wakeLockSupported, wakeLockActive } = useWakeLock(
    Boolean(settings.keepScreenAwake)
  );
  useReadingTracker({
    bookId,
    active: !loading && !error && !authLocked,
    ttsActive: Boolean(ttsActiveInfo),
    pageSignal: currentPage,
  });

  // Selection popover + inline note composer
  const [selection, setSelection] = useState<{
    page: number;
    cfiRange: string;
    text: string;
    anchor: ReadingAnchor;
  } | null>(null);
  const [selectionNoteOpen, setSelectionNoteOpen] = useState(false);
  const [selectionNoteText, setSelectionNoteText] = useState("");
  const [selectionNoteColor, setSelectionNoteColor] = useState<HighlightColor>("yellow");
  const [selectionError, setSelectionError] = useState("");
  const [quoteCardData, setQuoteCardData] = useState<QuoteCardData | null>(null);
  const [deepLinkReturnPage, setDeepLinkReturnPage] = useState<number | null>(null);
  const deepLinkPreviewRef = useRef(false);

  // Reset draft note whenever selection is dismissed or cleared
  useEffect(() => {
    if (!selection) {
      setSelectionNoteOpen(false);
      setSelectionNoteText("");
      setSelectionError("");
    }
  }, [selection]);

  // Bounded sliding window of rendered pages for continuous scroll virtualization
  const [visibleScrollPages, setVisibleScrollPages] = useState<Set<number>>(
    () => new Set([1, 2, 3])
  );

  // Refs
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const currentPageRef = useRef(1);
  const numPagesRef = useRef(0);
  const outlinePagesRef = useRef(outlinePages);
  const rawSettingsRef = useRef<ReaderSettings>(DEFAULT_READER_SETTINGS);
  const settingsRef = useRef<ReaderSettings>(DEFAULT_READER_SETTINGS);
  const pdfPrefsRef = useRef<PdfBookPreferences>(DEFAULT_PDF_BOOK_PREFERENCES);
  const prefsHydratedRef = useRef(false);
  const reflowCacheOrderRef = useRef<number[]>([]);
  const effectiveDoubleSpreadRef = useRef(false);
  const deviceProfileRef = useRef<"mobile" | "desktop">(detectDeviceProfile());
  const effectiveScaleRef = useRef(1);
  const lastLocalProgressAtRef = useRef(0);
  const lastRemoteCheckRef = useRef(0);
  const suppressObserverSyncUntilRef = useRef(0);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settingsSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pdfPrefsSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pdfPrefsSaveAbortRef = useRef<AbortController | null>(null);
  const brightnessHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSettingsPatchRef = useRef<Partial<ReaderSettings>>({});
  const pendingPdfPrefsRef = useRef<PdfBookPreferences | null>(null);
  const hasUnsyncedProgressRef = useRef(false);
  const latestProgressRef = useRef<{
    cfi: string;
    percentage: number;
    chapter_title: string;
    spine_index: number;
    updated_at: number;
    anchor: ReadingAnchor;
  } | null>(null);
  const touchStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const edgeDragRef = useRef<{
    eligible: boolean;
    active: boolean;
    startX: number;
    startY: number;
    startBrightness: number;
  }>({
    eligible: false,
    active: false,
    startX: 0,
    startY: 0,
    startBrightness: 100,
  });
  const lastEdgeDragAtRef = useRef(0);
  const handleUpdateDisplaySettingsRef = useRef<
    (patch: Partial<ReaderSettings>) => void
  >(() => {});

  currentPageRef.current = currentPage;
  numPagesRef.current = numPages;
  outlinePagesRef.current = outlinePages;
  settingsRef.current = settings;
  pdfPrefsRef.current = pdfPrefs;

  // Derived Phase 11 state: active crop box, color-preserving theme & 2-page spread
  const activeCropBox = useMemo<PdfCropBox>(() => {
    if (pdfPrefs.cropMode === "auto") return autoCropBox;
    if (pdfPrefs.cropMode === "manual") return pdfPrefs.manualCrop;
    return DEFAULT_PDF_CROP_BOX;
  }, [pdfPrefs.cropMode, pdfPrefs.manualCrop, autoCropBox]);

  const resolvedPageTheme = useMemo(
    () => resolvePdfPageTheme(pdfPrefs.pageTheme, settings.theme),
    [pdfPrefs.pageTheme, settings.theme]
  );

  const effectiveDoubleSpread = useMemo(
    () =>
      viewMode === "single" &&
      pdfPrefs.reflowMode === "off" &&
      numPages > 1 &&
      (pdfPrefs.spreadMode === "double" ||
        (pdfPrefs.spreadMode === "auto" && viewportBox.w >= 960)),
    [viewMode, pdfPrefs.reflowMode, pdfPrefs.spreadMode, numPages, viewportBox.w]
  );
  effectiveDoubleSpreadRef.current = effectiveDoubleSpread;

  const spreadPages = useMemo(
    () =>
      getSpreadPages(
        currentPage,
        numPages,
        effectiveDoubleSpread,
        pdfPrefs.coverStandalone
      ),
    [currentPage, numPages, effectiveDoubleSpread, pdfPrefs.coverStandalone]
  );

  const canGoPrev = (spreadPages[0] ?? currentPage) > 1;
  const canGoNext = (spreadPages[spreadPages.length - 1] ?? currentPage) < numPages;

  const hasActivePdfEnhancements =
    pdfPrefs.cropMode !== "off" ||
    pdfPrefs.pageTheme !== "follow" ||
    pdfPrefs.spreadMode !== "single" ||
    pdfPrefs.reflowMode !== "off";

  const handleUpdatePdfPrefs = useCallback(
    (patch: Partial<PdfBookPreferences>) => {
      if (!prefsHydratedRef.current) return;
      const next = sanitizePdfBookPreferences(patch, pdfPrefsRef.current);
      pdfPrefsRef.current = next;
      setPdfPrefs(next);
      pendingPdfPrefsRef.current = next;
      if (pdfPrefsSaveTimerRef.current) clearTimeout(pdfPrefsSaveTimerRef.current);
      pdfPrefsSaveTimerRef.current = setTimeout(() => {
        const payload = pendingPdfPrefsRef.current;
        pendingPdfPrefsRef.current = null;
        if (!payload || !prefsHydratedRef.current) return;
        if (pdfPrefsSaveAbortRef.current) {
          try {
            pdfPrefsSaveAbortRef.current.abort();
          } catch {
            // ignore
          }
        }
        const ctrl = new AbortController();
        pdfPrefsSaveAbortRef.current = ctrl;
        fetch(`/api/books/${bookId}/pdf-prefs`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prefs: payload }),
          signal: ctrl.signal,
        })
          .catch(() => {})
          .finally(() => {
            if (pdfPrefsSaveAbortRef.current === ctrl) {
              pdfPrefsSaveAbortRef.current = null;
            }
          });
      }, 300);
    },
    [bookId]
  );

  // Flush pending per-book PDF preferences on pagehide / unmount
  useEffect(() => {
    const flushPrefs = () => {
      const payload = pendingPdfPrefsRef.current;
      if (!payload || !prefsHydratedRef.current) return;
      pendingPdfPrefsRef.current = null;
      try {
        fetch(`/api/books/${bookId}/pdf-prefs`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prefs: payload }),
          keepalive: true,
        }).catch(() => {});
      } catch {
        // ignore
      }
    };
    window.addEventListener("pagehide", flushPrefs);
    return () => {
      window.removeEventListener("pagehide", flushPrefs);
      if (pdfPrefsSaveTimerRef.current) {
        clearTimeout(pdfPrefsSaveTimerRef.current);
        pdfPrefsSaveTimerRef.current = null;
      }
      if (pdfPrefsSaveAbortRef.current) {
        try {
          pdfPrefsSaveAbortRef.current.abort();
        } catch {
          // ignore
        }
        pdfPrefsSaveAbortRef.current = null;
      }
      flushPrefs();
    };
  }, [bookId]);

  // Auto white-margin detection: sample representative pages at low res on offscreen canvas
  useEffect(() => {
    if (pdfPrefs.cropMode !== "auto" || loading || !pdfDoc || numPages <= 0) {
      setAutoCropScanning(false);
      return;
    }
    let cancelled = false;
    let activeRenderTask: { cancel: () => void } | null = null;
    setAutoCropScanning(true);

    async function scanMargins() {
      const cur = Math.min(numPages, Math.max(1, currentPageRef.current));
      const candidates: number[] = [];
      const pushUnique = (p: number) => {
        if (p >= 1 && p <= numPages && !candidates.includes(p)) candidates.push(p);
      };
      // Prefer body pages over a full-bleed cover on page 1 when sampling whole-book margins
      if (cur === 1 && numPages >= 3) {
        pushUnique(2);
        pushUnique(3);
        pushUnique(1);
      } else {
        pushUnique(cur);
        pushUnique(cur + 1);
        pushUnique(cur - 1);
      }

      const offscreen = document.createElement("canvas");
      const boxes: PdfCropBox[] = [];
      try {
        for (const p of candidates.slice(0, 3)) {
          if (cancelled || !pdfDoc) break;
          const pageProxy = await pdfDoc.getPage(p);
          try {
            if (cancelled) break;
            const vp1 = pageProxy.getViewport({ scale: 1 });
            const sampleScale = Math.min(0.45, 280 / Math.max(1, vp1.width));
            const vp = pageProxy.getViewport({ scale: sampleScale });
            const w = Math.max(16, Math.floor(vp.width));
            const h = Math.max(16, Math.floor(vp.height));
            offscreen.width = w;
            offscreen.height = h;
            const ctx = offscreen.getContext("2d", { willReadFrequently: true });
            if (!ctx) continue;
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, w, h);
            const task = pageProxy.render({ canvasContext: ctx, viewport: vp });
            activeRenderTask = task;
            await task.promise;
            if (activeRenderTask === task) activeRenderTask = null;
            if (cancelled) break;
            const img = ctx.getImageData(0, 0, w, h);
            boxes.push(
              detectContentBoundsFromRgba(
                img.data,
                w,
                h,
                pdfPrefs.autoCropPadding
              )
            );
          } finally {
            pageProxy.cleanup();
          }
        }
        if (!cancelled) {
          setAutoCropBox(unionCropBoxes(boxes));
        }
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (!cancelled && name !== "RenderingCancelledException") {
          console.warn("PDF auto-crop scan warning:", err);
        }
      } finally {
        activeRenderTask = null;
        offscreen.width = 0;
        offscreen.height = 0;
        if (!cancelled) setAutoCropScanning(false);
      }
    }

    void scanMargins();
    return () => {
      cancelled = true;
      if (activeRenderTask) {
        try {
          activeRenderTask.cancel();
        } catch {
          // ignore
        }
        activeRenderTask = null;
      }
    };
  }, [pdfPrefs.cropMode, pdfPrefs.autoCropPadding, loading, pdfDoc, numPages, autoCropTrigger]);

  // Extract structured native text paragraphs for single-page reflow / compare view (with viewport rotation & LRU cache)
  useEffect(() => {
    if (
      pdfPrefs.reflowMode === "off" ||
      loading ||
      !pdfDoc ||
      currentPage < 1 ||
      currentPage > numPages
    ) {
      setReflowLoading(false);
      return;
    }
    if (reflowBlocksByPage[currentPage] !== undefined) {
      // Touch LRU recency
      reflowCacheOrderRef.current = [
        ...reflowCacheOrderRef.current.filter((p) => p !== currentPage),
        currentPage,
      ];
      setReflowLoading(false);
      return;
    }
    let cancelled = false;
    setReflowLoading(true);
    pdfDoc
      .getPage(currentPage)
      .then(async (pageProxy) => {
        try {
          if (cancelled) return;
          const vp1 = pageProxy.getViewport({ scale: 1 });
          const tc = await pageProxy.getTextContent();
          if (cancelled) return;
          const blocks = buildReflowParagraphsFromPdfItems(
            tc.items as PdfRawTextItem[],
            vp1.transform
          );
          setReflowBlocksByPage((prev) => {
            const nextOrder = [
              ...reflowCacheOrderRef.current.filter((p) => p !== currentPage),
              currentPage,
            ];
            const keptOrder = nextOrder.slice(-20);
            reflowCacheOrderRef.current = keptOrder;
            const keptSet = new Set(keptOrder);
            const next: Record<number, ReflowBlock[]> = {};
            for (const p of keptOrder) {
              if (p === currentPage) next[p] = blocks;
              else if (prev[p] !== undefined && keptSet.has(p)) next[p] = prev[p];
            }
            return next;
          });
        } finally {
          pageProxy.cleanup();
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReflowBlocksByPage((prev) => ({ ...prev, [currentPage]: [] }));
        }
      })
      .finally(() => {
        if (!cancelled) setReflowLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pdfPrefs.reflowMode, loading, pdfDoc, currentPage, numPages, reflowBlocksByPage]);

  // Track mobile/desktop device profile for per-device marginVertical
  useEffect(() => {
    const onResize = () => {
      const next = detectDeviceProfile();
      if (next !== deviceProfileRef.current) {
        deviceProfileRef.current = next;
        setSettings(resolvePdfSettingsForDevice(rawSettingsRef.current, next));
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Restore desktop pinned sidebar preference
  useEffect(() => {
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

  // Measure viewport container cleanly for fit-width / fit-page zoom
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const measure = () => {
      setViewportBox({
        w: Math.max(280, el.clientWidth),
        h: Math.max(320, el.clientHeight),
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [navPinned, navOpen]);

  // Compute effective render scale (incorporates active crop box, 2-page spread & compare split)
  const effectiveScale = useMemo(() => {
    const sidePad = Math.min(
      settings.marginHorizontal ?? 40,
      Math.round(viewportBox.w * 0.38)
    );
    const padX = sidePad * 2;
    const padY = Math.max(8, (settings.marginVertical ?? 36) * 2 + 8);
    const rawAvailW = Math.max(240, viewportBox.w - padX);
    const isCompareDesktop = pdfPrefs.reflowMode === "compare" && viewportBox.w >= 1024;
    const availW = isCompareDesktop
      ? Math.max(240, Math.floor((rawAvailW - 16) * 0.5))
      : spreadPages.length === 2
        ? Math.max(200, Math.floor((rawAvailW - 12) / 2))
        : rawAvailW;
    const availH = Math.max(260, viewportBox.h - padY);

    const visFracW = Math.max(0.35, 1 - activeCropBox.left - activeCropBox.right);
    const visFracH = Math.max(0.35, 1 - activeCropBox.top - activeCropBox.bottom);
    const croppedBaseW = Math.max(1, basePageSize.w * visFracW);
    const croppedBaseH = Math.max(1, basePageSize.h * visFracH);

    if (zoomMode === "fit-width") {
      const fitW = availW / croppedBaseW;
      return Math.max(0.45, Math.min(3.5, Math.round(fitW * 100) / 100));
    }
    if (zoomMode === "fit-page") {
      const fitW = availW / croppedBaseW;
      const fitH = availH / croppedBaseH;
      return Math.max(0.45, Math.min(3.5, Math.round(Math.min(fitW, fitH) * 100) / 100));
    }
    return Math.max(0.5, Math.min(3.5, customScale));
  }, [
    zoomMode,
    customScale,
    viewportBox,
    basePageSize,
    settings.marginHorizontal,
    settings.marginVertical,
    activeCropBox,
    spreadPages.length,
    pdfPrefs.reflowMode,
  ]);
  effectiveScaleRef.current = effectiveScale;

  const getSectionTitleForPage = useCallback((page: number, total: number): string => {
    if (total <= 0) return "";
    const outlines = outlinePagesRef.current;
    if (outlines.length === 0) return `第 ${page} / ${total} 页`;
    let active = "";
    for (const item of outlines) {
      if (item.page <= page) active = item.label;
      else break;
    }
    return active ? `${active} · 第 ${page} 页` : `第 ${page} / ${total} 页`;
  }, []);

  const currentSectionTitle = useMemo(
    () => getSectionTitleForPage(currentPage, numPages),
    [getSectionTitleForPage, currentPage, numPages, outlinePages]
  );

  const percentage = useMemo(
    () => pageToPercentage(currentPage, numPages),
    [currentPage, numPages]
  );

  // Sync progress to Dexie + server (debounced)
  const scheduleProgressSync = useCallback(
    (page: number, total: number, titleLabel?: string) => {
      if (total <= 0) return;
      const pct = pageToPercentage(page, total);
      const cfi = `pdf:page:${page}`;
      const label = titleLabel || getSectionTitleForPage(page, total);
      const now = Date.now();
      const anchor: ReadingAnchor = {
        version: 1,
        format: "pdf",
        cfi,
        page,
        spineIndex: page - 1,
        totalProgression: Math.round((pct / 100) * 10000) / 10000,
      };
      lastLocalProgressAtRef.current = now;
      hasUnsyncedProgressRef.current = true;
      latestProgressRef.current = {
        cfi,
        percentage: pct,
        chapter_title: label,
        spine_index: page - 1,
        updated_at: now,
        anchor,
      };

      saveLocalProgress({
        bookId,
        cfi,
        percentage: pct,
        chapter_title: label,
        spine_index: page - 1,
        updated_at: now,
        synced: 0,
        anchor,
      });

      setSyncState("syncing");
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      syncTimerRef.current = setTimeout(async () => {
        const latest = latestProgressRef.current;
        if (!latest) return;
        try {
          const res = await fetch(`/api/books/${bookId}/progress`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(latest),
          });
          if (res.ok) {
            if (latestProgressRef.current === latest) {
              hasUnsyncedProgressRef.current = false;
            }
            setSyncState("synced");
            await saveLocalProgress({
              bookId,
              cfi: latest.cfi,
              percentage: latest.percentage,
              chapter_title: latest.chapter_title,
              spine_index: latest.spine_index,
              updated_at: latest.updated_at,
              synced: 1,
              anchor: latest.anchor,
            });
          } else {
            setSyncState("offline");
          }
        } catch {
          setSyncState("offline");
        }
      }, 900);
    },
    [bookId, getSectionTitleForPage]
  );

  // Flush unsynced progress on pagehide, network reconnect, AND SPA unmount
  useEffect(() => {
    const flush = () => {
      const latest = latestProgressRef.current;
      if (!latest || !hasUnsyncedProgressRef.current) return;
      hasUnsyncedProgressRef.current = false;
      try {
        fetch(`/api/books/${bookId}/progress`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(latest),
          keepalive: true,
        }).catch(() => {});
      } catch {
        // ignore
      }
    };
    const onOnline = () => {
      const latest = latestProgressRef.current;
      if (!latest || !hasUnsyncedProgressRef.current) return;
      fetch(`/api/books/${bookId}/progress`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(latest),
      })
        .then((res) => {
          if (res.ok) {
            hasUnsyncedProgressRef.current = false;
            setSyncState("synced");
          }
        })
        .catch(() => {});
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("online", onOnline);
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      if (syncNoticeTimerRef.current) clearTimeout(syncNoticeTimerRef.current);
      flush();
    };
  }, [bookId]);

  const scrollPageIntoView = useCallback((page: number, smooth = false) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    suppressObserverSyncUntilRef.current = Date.now() + 700;
    const pageEl = container.querySelector(
      `[data-pdf-page="${page}"]`
    ) as HTMLElement | null;
    if (pageEl) {
      pageEl.scrollIntoView({
        behavior: smooth ? "smooth" : "auto",
        block: "start",
      });
    }
  }, []);

  // Go to page helper (works in both single & scroll modes)
  const goToPage = useCallback(
    (targetPage: number, opts?: { skipSync?: boolean; smooth?: boolean }) => {
      const total = numPagesRef.current;
      if (total <= 0) return;
      deepLinkPreviewRef.current = false;
      setDeepLinkReturnPage(null);
      const clamped = Math.min(total, Math.max(1, Math.floor(targetPage)));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      setScrubPage(null);
      setSelection(null);
      setSelectionNoteOpen(false);
      setPageSyncVersion((v) => v + 1);

      if (viewMode === "scroll" && pdfPrefsRef.current.reflowMode === "off") {
        const radius = getAdaptiveScrollRadius(total, deviceProfileRef.current);
        setVisibleScrollPages(buildWindowSet(clamped, total, radius));
        scrollPageIntoView(clamped, Boolean(opts?.smooth));
      } else if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTo({ top: 0 });
      }

      if (!opts?.skipSync) {
        scheduleProgressSync(clamped, total);
      }
    },
    [viewMode, scheduleProgressSync, scrollPageIntoView]
  );

  const goNextPage = useCallback(() => {
    const total = numPagesRef.current;
    if (total <= 0) return;
    const next = getNextSpreadPage(
      currentPageRef.current,
      total,
      effectiveDoubleSpreadRef.current,
      pdfPrefsRef.current.coverStandalone
    );
    if (next !== currentPageRef.current) {
      goToPage(next);
    }
  }, [goToPage]);

  const goPrevPage = useCallback(() => {
    const total = numPagesRef.current;
    if (total <= 0) return;
    const prev = getPrevSpreadPage(
      currentPageRef.current,
      total,
      effectiveDoubleSpreadRef.current,
      pdfPrefsRef.current.coverStandalone
    );
    if (prev !== currentPageRef.current) {
      goToPage(prev);
    }
  }, [goToPage]);

  // Fetch local Tesseract OCR capabilities & indexed pages (non-blocking)
  const fetchOcrStatus = useCallback(
    async (refresh = false) => {
      try {
        const res = await fetch(
          `/api/books/${bookId}/ocr${refresh ? "?refresh=1" : ""}`,
          { cache: "no-store" }
        );
        if (!res.ok) return;
        const data = await res.json();
        if (data.capabilities) setOcrCapabilities(data.capabilities);
        if (Array.isArray(data.ocrPages)) setOcrPages(data.ocrPages);
      } catch {
        // ignore offline OCR check
      }
    },
    [bookId]
  );

  useEffect(() => {
    void fetchOcrStatus(false);
  }, [fetchOcrStatus]);

  // Lazily fetch saved OCR text for the currently viewed page when available
  useEffect(() => {
    if (!ocrPageSet.has(currentPage) || ocrTextsByPage[currentPage] !== undefined) {
      setOcrLoading(false);
      return;
    }
    let cancelled = false;
    setOcrLoading(true);
    fetch(`/api/books/${bookId}/ocr?page=${currentPage}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data?.pageOcr) {
          setOcrTextsByPage((prev) => ({
            ...prev,
            [currentPage]: data.pageOcr.text || "",
          }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setOcrLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bookId, currentPage, ocrPageSet, ocrTextsByPage]);

  const handlePageTextChars = useCallback((pageNum: number, charCount: number) => {
    const looksScanned = charCount < 15;
    setScannedPages((prev) =>
      prev[pageNum] === looksScanned ? prev : { ...prev, [pageNum]: looksScanned }
    );
  }, []);

  // Initial load: book metadata, settings, bookmarks, highlights, and PDF document
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: PDFDocumentProxy | null = null;
    let activeLoadingTask: { destroy: () => Promise<void> } | null = null;

    async function init() {
      prefsHydratedRef.current = false;
      if (pdfPrefsSaveTimerRef.current) {
        clearTimeout(pdfPrefsSaveTimerRef.current);
        pdfPrefsSaveTimerRef.current = null;
      }
      pendingPdfPrefsRef.current = null;
      if (pdfPrefsSaveAbortRef.current) {
        try {
          pdfPrefsSaveAbortRef.current.abort();
        } catch {
          // ignore
        }
        pdfPrefsSaveAbortRef.current = null;
      }

      setLoading(true);
      setError("");
      setPdfDoc(null);
      setNumPages(0);
      numPagesRef.current = 0;
      setPdfPrefs(DEFAULT_PDF_BOOK_PREFERENCES);
      pdfPrefsRef.current = DEFAULT_PDF_BOOK_PREFERENCES;
      setReflowBlocksByPage({});
      reflowCacheOrderRef.current = [];
      setAutoCropBox(DEFAULT_PDF_CROP_BOX);
      setOcrPages([]);
      setOcrTextsByPage({});
      setOcrLoading(false);
      setScannedPages({});
      setTtsActiveInfo(null);
      setTtsStartFromText(null);

      try {
        const [metaRes, settingsRes] = await Promise.all([
          fetch(`/api/books/${bookId}`, { cache: "no-store" }),
          fetch("/api/settings", { cache: "no-store" }),
        ]);

        if (metaRes.status === 401 || settingsRes.status === 401) {
          setAuthLocked(true);
          setLoading(false);
          return;
        }
        if (!metaRes.ok) {
          throw new Error("未找到该书籍或加载失败");
        }

        const metaData = await metaRes.json();
        if (cancelled) return;

        setBookMeta(metaData.book);
        setBookmarks(metaData.bookmarks || []);
        setHighlights(metaData.highlights || []);
        const hydratedPrefs = sanitizePdfBookPreferences(
          metaData.pdfPrefs,
          DEFAULT_PDF_BOOK_PREFERENCES
        );
        pdfPrefsRef.current = hydratedPrefs;
        setPdfPrefs(hydratedPrefs);
        prefsHydratedRef.current = true;
        const storedPdfPassword =
          typeof metaData.pdfPassword === "string" ? metaData.pdfPassword : "";

        if (settingsRes.ok) {
          const sData = await settingsRes.json();
          if (sData?.reader) {
            rawSettingsRef.current = { ...DEFAULT_READER_SETTINGS, ...sData.reader };
            const resolved = resolvePdfSettingsForDevice(
              rawSettingsRef.current,
              deviceProfileRef.current
            );
            setSettings(resolved);
            if (sData.reader.flow === "scrolled") {
              setViewMode("scroll");
            }
          }
        }

        const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
        pdfjsLib.GlobalWorkerOptions.workerSrc = `/api/pdf-assets/pdf.worker.min.mjs?v=${encodeURIComponent(
          pdfjsLib.version || "4.10.38"
        )}`;

        const fileSizeBytes = Number(metaData.book?.file_size || 0);
        const useLazyRangeStreaming = fileSizeBytes > LARGE_PDF_STREAM_BYTES;

        let loadingTask;
        if (useLazyRangeStreaming) {
          // Large PDF (> 25 MB): custom PDFDataRangeTransport issues strict HTTP 206 Range requests
          // on demand without downloading the full file into RAM/IDB (and works even when Next.js strips Content-Length).
          class HttpPdfRangeTransport extends pdfjsLib.PDFDataRangeTransport {
            private url: string;
            private controllers = new Set<AbortController>();
            private aborted = false;

            constructor(length: number, url: string) {
              super(length, null, false);
              this.url = url;
            }

            requestDataRange(begin: number, end: number) {
              if (this.aborted) return;
              const inclusiveEnd = Math.max(
                begin,
                Math.min(this.length - 1, end - 1)
              );
              const ctrl = new AbortController();
              this.controllers.add(ctrl);
              fetch(this.url, {
                headers: { Range: `bytes=${begin}-${inclusiveEnd}` },
                credentials: "same-origin",
                signal: ctrl.signal,
              })
                .then(async (res) => {
                  if (!res.ok) {
                    throw new Error(`HTTP ${res.status}`);
                  }
                  const buf = await res.arrayBuffer();
                  if (!this.aborted) {
                    this.onDataRange(begin, new Uint8Array(buf));
                  }
                })
                .catch((err) => {
                  if ((err as { name?: string })?.name !== "AbortError") {
                    console.warn("PDF range request failed:", err);
                  }
                })
                .finally(() => {
                  this.controllers.delete(ctrl);
                });
            }

            abort() {
              this.aborted = true;
              for (const ctrl of this.controllers) {
                try {
                  ctrl.abort();
                } catch {
                  // ignore
                }
              }
              this.controllers.clear();
            }
          }

          const rangeTransport = new HttpPdfRangeTransport(
            fileSizeBytes,
            `/api/books/${bookId}/file`
          );

          loadingTask = pdfjsLib.getDocument({
            range: rangeTransport,
            length: fileSizeBytes,
            password: storedPdfPassword || undefined,
            rangeChunkSize: 262144,
            disableAutoFetch: true,
            disableStream: true,
            cMapUrl: "/api/pdf-assets/cmaps/",
            cMapPacked: true,
            standardFontDataUrl: "/api/pdf-assets/standard_fonts/",
            isEvalSupported: false,
          });
        } else {
          // Standard PDF (<= 25 MB): cache in IndexedDB for instant offline re-opening
          let pdfBytes = await getCachedEpub(bookId);
          if (!pdfBytes) {
            const fileRes = await fetch(`/api/books/${bookId}/file`);
            if (!fileRes.ok) {
              throw new Error(`下载 PDF 文件失败 (${fileRes.status})`);
            }
            pdfBytes = await fileRes.arrayBuffer();
            await cacheEpub(bookId, pdfBytes.slice(0));
          }
          if (cancelled) return;

          loadingTask = pdfjsLib.getDocument({
            data: new Uint8Array(pdfBytes),
            password: storedPdfPassword || undefined,
            cMapUrl: "/api/pdf-assets/cmaps/",
            cMapPacked: true,
            standardFontDataUrl: "/api/pdf-assets/standard_fonts/",
            isEvalSupported: false,
          });
        }

        activeLoadingTask = loadingTask;
        loadedDoc = await loadingTask.promise;
        activeLoadingTask = null;
        if (cancelled) {
          await loadedDoc.destroy().catch(() => {});
          return;
        }

        const total = loadedDoc.numPages;
        setPdfDoc(loadedDoc);
        setNumPages(total);
        numPagesRef.current = total;

        // Read page 1 intrinsic dimensions and release page proxy immediately
        const firstPage = await loadedDoc.getPage(1);
        try {
          const vp1 = firstPage.getViewport({ scale: 1 });
          if (!cancelled) {
            setBasePageSize({ w: vp1.width || 612, h: vp1.height || 792 });
          }
        } finally {
          firstPage.cleanup();
        }

        // Resolve PDF Outline / TOC
        const rawOutline = await loadedDoc.getOutline().catch(() => null);
        if (rawOutline && rawOutline.length > 0 && !cancelled) {
          const flatOutline: Array<{ page: number; label: string }> = [];
          let oid = 0;

          const resolveOutlineNodes = async (
            items: Array<{ title: string; dest: unknown; items?: unknown[] }>
          ): Promise<TocEntry[]> => {
            const entries: TocEntry[] = [];
            for (const item of items) {
              let targetPage = 1;
              try {
                let dest = item.dest;
                if (typeof dest === "string") {
                  dest = await loadedDoc!.getDestination(dest);
                }
                if (Array.isArray(dest) && dest[0]) {
                  const ref = dest[0];
                  const idx =
                    typeof ref === "number"
                      ? ref
                      : await loadedDoc!.getPageIndex(ref);
                  if (Number.isFinite(idx) && idx >= 0) {
                    targetPage = Math.min(total, idx + 1);
                  }
                }
              } catch {
                // fallback to page 1
              }
              const label = (item.title || `第 ${targetPage} 页`).trim();
              flatOutline.push({ page: targetPage, label });
              const subitems =
                Array.isArray(item.items) && item.items.length > 0
                  ? await resolveOutlineNodes(
                      item.items as Array<{
                        title: string;
                        dest: unknown;
                        items?: unknown[];
                      }>
                    )
                  : undefined;
              entries.push({
                id: `pdf-outline-${++oid}`,
                href: `pdf:page:${targetPage}`,
                label,
                subitems,
              });
            }
            return entries;
          };

          const resolvedToc = await resolveOutlineNodes(
            rawOutline as Array<{ title: string; dest: unknown; items?: unknown[] }>
          );
          if (!cancelled) {
            setToc(resolvedToc);
            flatOutline.sort((a, b) => a.page - b.page);
            setOutlinePages(flatOutline);
            outlinePagesRef.current = flatOutline;
          }
        } else if (!cancelled) {
          const step = total > 80 ? 10 : total > 30 ? 5 : 1;
          const autoToc: TocEntry[] = [];
          for (let p = 1; p <= total; p += step) {
            autoToc.push({
              id: `pdf-auto-${p}`,
              href: `pdf:page:${p}`,
              label:
                step === 1
                  ? `第 ${p} 页`
                  : `第 ${p} – ${Math.min(total, p + step - 1)} 页`,
            });
          }
          setToc(autoToc);
        }

        // Determine initial page by comparing remote progress vs local Dexie progress
        const remoteProgress: ReadingProgress | null = metaData.progress || null;
        const localProgress = await getLocalProgress(bookId);
        let chosenPage = 1;
        let notice: string | null = null;
        let localWinsOffline = false;

        if (remoteProgress && localProgress) {
          if (remoteProgress.updated_at >= localProgress.updated_at) {
            chosenPage =
              parsePageFromLocator(
                remoteProgress.cfi,
                remoteProgress.anchor,
                remoteProgress.percentage,
                total
              ) ?? 1;
            lastLocalProgressAtRef.current = remoteProgress.updated_at;
            if (remoteProgress.updated_at > localProgress.updated_at) {
              notice = `已同步进度至第 ${chosenPage} 页`;
            }
          } else {
            chosenPage =
              parsePageFromLocator(
                localProgress.cfi,
                localProgress.anchor,
                localProgress.percentage,
                total
              ) ?? 1;
            lastLocalProgressAtRef.current = localProgress.updated_at;
            localWinsOffline = true;
          }
        } else if (remoteProgress) {
          chosenPage =
            parsePageFromLocator(
              remoteProgress.cfi,
              remoteProgress.anchor,
              remoteProgress.percentage,
              total
            ) ?? 1;
          lastLocalProgressAtRef.current = remoteProgress.updated_at;
        } else if (localProgress) {
          chosenPage =
            parsePageFromLocator(
              localProgress.cfi,
              localProgress.anchor,
              localProgress.percentage,
              total
            ) ?? 1;
          lastLocalProgressAtRef.current = localProgress.updated_at;
          localWinsOffline = true;
        }

        // Push offline-newer local progress back to server so other devices catch up immediately
        if (localWinsOffline && localProgress && !cancelled) {
          const pct = pageToPercentage(chosenPage, total);
          const pushPayload = {
            cfi: `pdf:page:${chosenPage}`,
            percentage: pct,
            chapter_title: localProgress.chapter_title || `第 ${chosenPage} 页`,
            spine_index: chosenPage - 1,
            updated_at: localProgress.updated_at,
            anchor: localProgress.anchor ?? {
              version: 1 as const,
              format: "pdf" as const,
              cfi: `pdf:page:${chosenPage}`,
              page: chosenPage,
              spineIndex: chosenPage - 1,
              totalProgression: Math.round((pct / 100) * 10000) / 10000,
            },
          };
          fetch(`/api/books/${bookId}/progress`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(pushPayload),
          })
            .then((r) => {
              if (r.ok && !cancelled) {
                void saveLocalProgress({
                  bookId,
                  ...pushPayload,
                  synced: 1,
                });
              }
            })
            .catch(() => {});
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
            const hlPage = parsePageFromLocator(
              targetHl.cfi_range,
              targetHl.anchor,
              undefined,
              total
            );
            if (hlPage) {
              if (hlPage !== chosenPage) {
                deepLinkPreviewRef.current = true;
                setDeepLinkReturnPage(chosenPage);
              }
              chosenPage = hlPage;
              notice = `已定位至摘录位置（第 ${hlPage} 页）`;
            }
          }
          try {
            window.history.replaceState(null, "", window.location.pathname);
          } catch {
            // ignore
          }
        }

        if (!cancelled) {
          suppressObserverSyncUntilRef.current = Date.now() + 900;
          setCurrentPage(chosenPage);
          setPageInput(String(chosenPage));
          const radius = getAdaptiveScrollRadius(total, deviceProfileRef.current);
          setVisibleScrollPages(buildWindowSet(chosenPage, total, radius));
          if (notice) {
            setSyncNotice(notice);
            if (syncNoticeTimerRef.current) clearTimeout(syncNoticeTimerRef.current);
            syncNoticeTimerRef.current = setTimeout(() => setSyncNotice(null), 3200);
          }
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          const errName = (err as { name?: string })?.name || "";
          const rawMsg = err instanceof Error ? err.message : "";
          const friendlyMsg =
            errName === "PasswordException" ||
            rawMsg.toLowerCase().includes("password")
              ? "该 PDF 受密码保护或已保存的解锁密码失效，请返回书架重新上传并输入打开密码。"
              : rawMsg || "加载 PDF 失败";
          setError(friendlyMsg);
          setLoading(false);
        }
      }
    }

    init();

    return () => {
      cancelled = true;
      if (loadedDoc) {
        loadedDoc.destroy().catch(() => {});
      } else if (activeLoadingTask) {
        activeLoadingTask.destroy().catch(() => {});
      }
    };
  }, [bookId]);

  // When entering continuous scroll mode (on initial load, exiting reflow/compare, or changing crop),
  // jump directly to currentPage BEFORE letting the active-page observer sync progress.
  useEffect(() => {
    if (
      viewMode !== "scroll" ||
      pdfPrefs.reflowMode !== "off" ||
      loading ||
      !pdfDoc ||
      numPages <= 0
    ) {
      return;
    }
    const target = currentPageRef.current;
    const radius = getAdaptiveScrollRadius(numPages, deviceProfileRef.current);
    setVisibleScrollPages(buildWindowSet(target, numPages, radius));
    suppressObserverSyncUntilRef.current = Date.now() + 800;
    const rafId = requestAnimationFrame(() => {
      scrollPageIntoView(target, false);
    });
    return () => cancelAnimationFrame(rafId);
  }, [viewMode, pdfPrefs.reflowMode, activeCropBox, loading, pdfDoc, numPages, scrollPageIntoView]);

  // Continuous scroll mode: separate active-page tracking (0px margin + persistent ratio map)
  // and bounded sliding-window rendering so memory stays constant on 150+ page PDFs.
  useEffect(() => {
    if (
      viewMode !== "scroll" ||
      pdfPrefs.reflowMode !== "off" ||
      loading ||
      !pdfDoc ||
      numPages <= 0 ||
      !scrollContainerRef.current
    ) {
      return;
    }
    const root = scrollContainerRef.current;
    const ratios = new Map<number, number>();

    const onUserScrollIntent = () => {
      if (deepLinkPreviewRef.current) {
        deepLinkPreviewRef.current = false;
        setDeepLinkReturnPage(null);
      }
    };
    root.addEventListener("wheel", onUserScrollIntent, { passive: true });
    root.addEventListener("touchmove", onUserScrollIntent, { passive: true });
    root.addEventListener("pointerdown", onUserScrollIntent, { passive: true });

    const activeObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const p = Number((entry.target as HTMLElement).dataset.pdfPage);
          if (!Number.isFinite(p)) continue;
          if (entry.isIntersecting && entry.intersectionRatio > 0) {
            ratios.set(p, entry.intersectionRatio);
          } else {
            ratios.delete(p);
          }
        }

        if (Date.now() < suppressObserverSyncUntilRef.current) return;

        let bestPage: number | null = null;
        let bestRatio = 0;
        for (const [p, ratio] of ratios.entries()) {
          if (ratio > bestRatio) {
            bestRatio = ratio;
            bestPage = p;
          }
        }

        if (bestPage) {
          const radius = getAdaptiveScrollRadius(numPages, deviceProfileRef.current);
          setVisibleScrollPages(buildWindowSet(bestPage, numPages, radius));
          if (bestPage !== currentPageRef.current) {
            setCurrentPage(bestPage);
            setPageInput(String(bestPage));
            if (!deepLinkPreviewRef.current) {
              scheduleProgressSync(bestPage, numPages);
            }
          }
        }
      },
      { root, rootMargin: "0px", threshold: [0, 0.15, 0.35, 0.6, 0.85] }
    );

    const nodes = root.querySelectorAll("[data-pdf-page]");
    nodes.forEach((n) => activeObserver.observe(n));

    return () => {
      root.removeEventListener("wheel", onUserScrollIntent);
      root.removeEventListener("touchmove", onUserScrollIntent);
      root.removeEventListener("pointerdown", onUserScrollIntent);
      activeObserver.disconnect();
    };
  }, [viewMode, pdfPrefs.reflowMode, loading, pdfDoc, numPages, scheduleProgressSync]);

  // Cross-device remote progress check on tab focus / visibilitychange
  useEffect(() => {
    const checkRemote = async () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastRemoteCheckRef.current < 8000) return;
      lastRemoteCheckRef.current = now;
      try {
        const res = await fetch(`/api/books/${bookId}/progress`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        const remote: ReadingProgress | null = data?.progress || null;
        if (!remote) return;
        if (remote.updated_at > lastLocalProgressAtRef.current + 3000) {
          const remotePage = parsePageFromLocator(
            remote.cfi,
            remote.anchor,
            remote.percentage,
            numPagesRef.current
          );
          if (remotePage && remotePage !== currentPageRef.current) {
            setRemoteSyncPrompt({
              cfi: remote.cfi,
              anchor: remote.anchor,
              percentage: remote.percentage,
              chapter_title: remote.chapter_title || `第 ${remotePage} 页`,
              updated_at: remote.updated_at,
            });
          }
        }
      } catch {
        // ignore offline check
      }
    };
    document.addEventListener("visibilitychange", checkRemote);
    window.addEventListener("focus", checkRemote);
    return () => {
      document.removeEventListener("visibilitychange", checkRemote);
      window.removeEventListener("focus", checkRemote);
    };
  }, [bookId]);

  // Bookmark toggle for current page (checks any visible page in 2-page spread)
  const existingBookmark = useMemo(
    () =>
      bookmarks.find((b) => {
        const p = parsePageFromLocator(b.cfi, b.anchor, b.percentage, numPages);
        return p !== null && (p === currentPage || spreadPages.includes(p));
      }) || null,
    [bookmarks, currentPage, numPages, spreadPages]
  );

  const handleToggleBookmark = useCallback(async () => {
    if (existingBookmark) {
      const res = await fetch(
        `/api/books/${bookId}/bookmarks?bookmarkId=${encodeURIComponent(existingBookmark.id)}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        setBookmarks((prev) => prev.filter((b) => b.id !== existingBookmark.id));
      }
      return;
    }

    const cfi = `pdf:page:${currentPage}`;
    const anchor: ReadingAnchor = {
      version: 1,
      format: "pdf",
      cfi,
      page: currentPage,
      spineIndex: currentPage - 1,
      totalProgression: Math.round((percentage / 100) * 10000) / 10000,
    };
    const res = await fetch(`/api/books/${bookId}/bookmarks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi,
        label: currentSectionTitle || `第 ${currentPage} 页`,
        percentage,
        anchor,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.bookmark) {
        setBookmarks((prev) => [data.bookmark, ...prev]);
      }
    }
  }, [existingBookmark, bookId, currentPage, percentage, currentSectionTitle]);

  async function handleDeleteBookmark(id: string) {
    const res = await fetch(
      `/api/books/${bookId}/bookmarks?bookmarkId=${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
    if (res.ok) {
      setBookmarks((prev) => prev.filter((b) => b.id !== id));
    }
  }

  async function handleCreateHighlight(color: HighlightColor, note = "") {
    if (!selection) return;
    setSelectionError("");
    try {
      const res = await fetch(`/api/books/${bookId}/highlights`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cfi_range: selection.cfiRange,
          text: selection.text,
          note: note.trim(),
          color,
          chapter_title: `第 ${selection.page} 页`,
          anchor: selection.anchor,
        }),
      });
      if (!res.ok) {
        setSelectionError("保存划线失败，请重试");
        return;
      }
      const data = await res.json();
      if (data.highlight) {
        setHighlights((prev) => {
          const exists = prev.some((h) => h.id === data.highlight.id);
          return exists
            ? prev.map((h) => (h.id === data.highlight.id ? data.highlight : h))
            : [data.highlight, ...prev];
        });
      }
      window.getSelection()?.removeAllRanges();
      setSelection(null);
      setSelectionNoteOpen(false);
      setSelectionNoteText("");
    } catch {
      setSelectionError("网络异常，保存失败");
    }
  }

  async function handleDeleteHighlight(id: string) {
    const res = await fetch(
      `/api/books/${bookId}/highlights?highlightId=${encodeURIComponent(id)}`,
      { method: "DELETE" }
    );
    if (res.ok) {
      setHighlights((prev) => prev.filter((h) => h.id !== id));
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
      if (data.highlight) {
        setHighlights((prev) =>
          prev.map((h) => (h.id === id ? data.highlight : h))
        );
      }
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
      if (data.highlight) {
        setHighlights((prev) =>
          prev.map((h) => (h.id === id ? data.highlight : h))
        );
      }
    }
  }

  // Clean up debounced settings & HUD timers on unmount
  useEffect(() => {
    return () => {
      if (settingsSaveTimerRef.current) {
        clearTimeout(settingsSaveTimerRef.current);
      }
      if (brightnessHudTimerRef.current) {
        clearTimeout(brightnessHudTimerRef.current);
      }
    };
  }, []);

  function handleUpdateDisplaySettings(patch: Partial<ReaderSettings>) {
    const cur = settingsRef.current;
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
      mobileGestures: nextMobileGestures,
    };

    rawSettingsRef.current = {
      ...rawSettingsRef.current,
      ...patch,
      mobileGestures: nextMobileGestures,
    };
    settingsRef.current = next;
    setSettings(next);

    const serverPatch: Partial<ReaderSettings> = {
      ...pendingSettingsPatchRef.current,
    };
    if (patch.theme !== undefined) serverPatch.theme = patch.theme;
    if (patch.footerProgressMode !== undefined)
      serverPatch.footerProgressMode = patch.footerProgressMode;
    if (patch.brightness !== undefined) serverPatch.brightness = patch.brightness;
    if (patch.warmth !== undefined) serverPatch.warmth = patch.warmth;
    if (patch.keepScreenAwake !== undefined)
      serverPatch.keepScreenAwake = patch.keepScreenAwake;
    if (patch.mobileGestures !== undefined)
      serverPatch.mobileGestures = nextMobileGestures;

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
  handleUpdateDisplaySettingsRef.current = handleUpdateDisplaySettings;

  // Non-passive touchmove listener on PDF viewport for smooth left-edge brightness drag
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const onTouchMove = (e: TouchEvent) => {
      const drag = edgeDragRef.current;
      if (edgeDragRef.current.eligible && e.touches.length === 1) {
        if (window.getSelection()?.toString().trim()) {
          drag.eligible = false;
          drag.active = false;
          return;
        }
        const dx = e.touches[0].clientX - drag.startX;
        const dy = e.touches[0].clientY - drag.startY;
        if (!drag.active && Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx) * 1.4) {
          drag.active = true;
        }
        if (drag.active) {
          e.preventDefault();
          const deltaBrightness = (-dy / 220) * 60;
          const nextBrightness = Math.max(
            40,
            Math.min(100, Math.round(drag.startBrightness + deltaBrightness))
          );
          if (nextBrightness !== settingsRef.current.brightness) {
            handleUpdateDisplaySettingsRef.current({ brightness: nextBrightness });
          }
          setDragBrightnessHud(nextBrightness);
        }
      }
    };
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => el.removeEventListener("touchmove", onTouchMove);
  }, [authLocked]);

  function handleCycleTheme(nextTheme: ReaderTheme) {
    handleUpdateDisplaySettings({ theme: nextTheme });
  }

  function cycleFooterProgressMode() {
    const curMode: FooterProgressMode =
      settingsRef.current.footerProgressMode || "chapter";
    const nextIdx =
      (FOOTER_MODE_ORDER.indexOf(curMode) + 1) % FOOTER_MODE_ORDER.length;
    const nextMode = FOOTER_MODE_ORDER[nextIdx];
    handleUpdateDisplaySettings({ footerProgressMode: nextMode });
    if (nextMode === "hidden") {
      setSyncNotice("已隐藏纸书页脚，点击屏幕中央可随时重新开启");
      if (syncNoticeTimerRef.current) clearTimeout(syncNoticeTimerRef.current);
      syncNoticeTimerRef.current = setTimeout(() => setSyncNotice(null), 2600);
    }
  }

  async function reloadSettingsFromServer() {
    try {
      const res = await fetch("/api/settings", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (data?.reader) {
          rawSettingsRef.current = { ...DEFAULT_READER_SETTINGS, ...data.reader };
          setSettings(
            resolvePdfSettingsForDevice(
              rawSettingsRef.current,
              deviceProfileRef.current
            )
          );
        }
      }
    } catch {
      // ignore transient failures
    } finally {
      setSettingsVersion((v) => v + 1);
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

  function handleNavigate(
    target: string,
    anchor?: ReadingAnchor | null,
    fallbackPercentage?: number
  ) {
    const p = parsePageFromLocator(target, anchor, fallbackPercentage, numPages);
    if (p) goToPage(p);
  }

  function openSettingsAt(section: SettingsSectionId) {
    setSettingsSection(section);
    setSettingsOpen(true);
  }

  const handleZoomIn = useCallback(() => {
    setZoomMode("custom");
    setCustomScale(
      Math.min(3.5, Math.round((effectiveScaleRef.current + 0.2) * 100) / 100)
    );
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoomMode("custom");
    setCustomScale(
      Math.max(0.5, Math.round((effectiveScaleRef.current - 0.2) * 100) / 100)
    );
  }, []);

  // Keyboard shortcuts (ignore browser modifier combos & editable targets)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        targetEl?.isContentEditable
      ) {
        return;
      }

      if (e.key === "Escape") {
        if (enhancePanelOpen) {
          setEnhancePanelOpen(false);
          return;
        }
        if (ocrPanelOpen) {
          setOcrPanelOpen(false);
          return;
        }
        if (displayPanelOpen) {
          setDisplayPanelOpen(false);
          return;
        }
        if (lookupState) {
          setLookupState(null);
          return;
        }
        if (bilingualOpen) {
          setBilingualOpen(false);
          return;
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        setSelection(null);
        setSelectionNoteOpen(false);
        return;
      }

      if (
        loading ||
        settingsOpen ||
        shortcutsOpen ||
        bilingualOpen ||
        Boolean(lookupState) ||
        displayPanelOpen ||
        enhancePanelOpen ||
        ocrPanelOpen ||
        Boolean(quoteCardData)
      ) {
        return;
      }

      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (e.shiftKey && (e.key === "F" || e.key === "f")) {
        e.preventDefault();
        void toggleFullscreen();
      } else if (
        e.key === "ArrowRight" ||
        e.key === "PageDown" ||
        (e.key === " " && !e.shiftKey && viewMode === "single" && pdfPrefsRef.current.reflowMode === "off")
      ) {
        e.preventDefault();
        goNextPage();
      } else if (
        e.key === "ArrowLeft" ||
        e.key === "PageUp" ||
        (e.key === " " && e.shiftKey && viewMode === "single" && pdfPrefsRef.current.reflowMode === "off")
      ) {
        e.preventDefault();
        goPrevPage();
      } else if (e.key === "b" || e.key === "B") {
        e.preventDefault();
        handleToggleBookmark();
      } else if (e.key === "c" || e.key === "C") {
        e.preventDefault();
        setEnhancePanelOpen((v) => !v);
      } else if (e.key === "d" || e.key === "D") {
        e.preventDefault();
        const cur = pdfPrefsRef.current.spreadMode;
        if (cur === "single" || pdfPrefsRef.current.reflowMode !== "off" || viewMode === "scroll") {
          if (viewMode === "scroll") setViewMode("single");
          handleUpdatePdfPrefs({
            reflowMode: "off",
            spreadMode: "auto",
          });
        } else {
          handleUpdatePdfPrefs({ spreadMode: "single" });
        }
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        const order: PdfReflowMode[] = ["off", "compare", "reflow"];
        const nextMode =
          order[(order.indexOf(pdfPrefsRef.current.reflowMode) + 1) % order.length];
        handleUpdatePdfPrefs({ reflowMode: nextMode });
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        setNavTab("toc");
        setNavOpen((v) => !v);
      } else if (e.key === "/") {
        e.preventDefault();
        setNavTab("search");
        setNavOpen(true);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        handleZoomIn();
      } else if (e.key === "-") {
        e.preventDefault();
        handleZoomOut();
      } else if (e.key === "0") {
        e.preventDefault();
        setZoomMode("fit-width");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    bilingualOpen,
    displayPanelOpen,
    enhancePanelOpen,
    goNextPage,
    goPrevPage,
    handleToggleBookmark,
    handleUpdatePdfPrefs,
    handleZoomIn,
    handleZoomOut,
    loading,
    lookupState,
    ocrPanelOpen,
    quoteCardData,
    settingsOpen,
    shortcutsOpen,
    toggleFullscreen,
    viewMode,
  ]);

  const handleTextSelected = useCallback(
    (
      pageNum: number,
      text: string,
      offsets: { start: number; end: number } | null
    ) => {
      const clean = text.trim();
      if (!clean) return;
      const hash = shortTextHash(clean);
      const cfiRange = offsets
        ? `pdf:page:${pageNum}:off:${offsets.start}-${offsets.end}:${hash}`
        : `pdf:page:${pageNum}:hl:${hash}`;
      setSelectionNoteOpen(false);
      setSelectionNoteText("");
      setSelectionError("");
      setSelection({
        page: pageNum,
        cfiRange,
        text: clean.slice(0, 1200),
        anchor: {
          version: 1,
          format: "pdf",
          cfi: `pdf:page:${pageNum}`,
          page: pageNum,
          spineIndex: pageNum - 1,
          totalProgression:
            Math.round((pageToPercentage(pageNum, numPagesRef.current) / 100) * 10000) /
            10000,
          textQuote: { exact: clean.slice(0, 400) },
        },
      });
      setSelectionNoteOpen(false);
      setSelectionError("");
    },
    []
  );

  const handleBeforeTtsScroll = useCallback(() => {
    suppressObserverSyncUntilRef.current = Date.now() + 800;
  }, []);

  const handleActiveTtsSentence = useCallback(
    (sentence: string | null, chunkIndex: number, totalChunks: number) => {
      if (!sentence) {
        setTtsActiveInfo(null);
      } else {
        setTtsActiveInfo({ sentence, chunkIndex, totalChunks });
      }
    },
    []
  );

  const handleCloseTts = useCallback(() => {
    setTtsOpen(false);
    setTtsActiveInfo(null);
  }, []);

  const handleTtsAdvanceChapter = useCallback(
    (_href: string, nextIdx: number) => {
      goToPage(nextIdx + 1);
    },
    [goToPage]
  );

  if (authLocked) {
    return (
      <AuthGate
        onUnlocked={() => {
          setAuthLocked(false);
          window.location.reload();
        }}
      />
    );
  }

  const themeStyle = THEME_CHROME[settings.theme] || THEME_CHROME.light;
  const displayedSliderPage = scrubPage ?? currentPage;
  const paperFooterProgressText = formatPdfFooterProgress(
    settings.footerProgressMode || "chapter",
    currentPage,
    numPages,
    percentage,
    outlinePages,
    spreadPages
  );

  return (
    <div
      data-reader-theme={settings.theme}
      style={{ backgroundColor: themeStyle.bg, color: themeStyle.fg }}
      className="fixed inset-0 flex overflow-hidden select-none transition-colors duration-200"
    >
      {/* Left Navigation Sidebar */}
      <NavigationDrawer
        open={navOpen}
        pinned={navPinned}
        onTogglePin={handleToggleNavPin}
        activeTab={navTab}
        onTabChange={setNavTab}
        onClose={() => setNavOpen(false)}
        bookId={bookId}
        toc={toc}
        currentHref={`pdf:page:${currentPage}`}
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
            chapterTitle: hl.chapter_title || currentSectionTitle || `第 ${currentPage} 页`,
            color: hl.color,
            createdAt: hl.created_at,
          })
        }
        renderThumbnails={(closeIfUnpinned) => (
          <PdfThumbnailGrid
            pdfDoc={pdfDoc}
            numPages={numPages}
            currentPage={currentPage}
            basePageSize={basePageSize}
            outlinePages={outlinePages}
            ocrPageSet={ocrPageSet}
            onSelectPage={(page) => {
              goToPage(page);
              closeIfUnpinned();
            }}
          />
        )}
      />

      {/* Main Reader Column */}
      <div className="relative flex-1 min-w-0 h-full flex flex-col overflow-hidden">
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
          <div className="max-w-6xl mx-auto px-2 sm:px-4 h-13 flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <Link
                href="/"
                className="p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors shrink-0"
                title="返回书架"
              >
                <ArrowLeft className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </Link>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs sm:text-sm font-medium truncate">
                    {bookMeta?.title || "PDF 阅读"}
                  </span>
                  <span className="hidden sm:inline-block shrink-0 px-1.5 py-0.5 rounded border border-[var(--border-subtle)] text-[10px] font-medium opacity-70">
                    PDF
                  </span>
                </div>
                <div className="text-[11px] opacity-65 truncate flex items-center gap-1.5">
                  <span>{currentSectionTitle || "正在加载…"}</span>
                  {syncState === "synced" ? (
                    <Cloud className="w-3 h-3 opacity-70 shrink-0" />
                  ) : syncState === "offline" ? (
                    <CloudOff className="w-3 h-3 opacity-70 shrink-0" />
                  ) : null}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
              {/* Zoom Controls (Desktop) */}
              <div className="hidden md:flex items-center gap-0.5 mr-1 px-1 py-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)]/60">
                <button
                  onClick={handleZoomOut}
                  className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="缩小 (-)"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() =>
                    setZoomMode((m) => (m === "fit-width" ? "fit-page" : "fit-width"))
                  }
                  className="px-1.5 py-1 text-[11px] tabular-nums hover:bg-[var(--bg-hover)] rounded-md cursor-pointer"
                  title="切换适应宽度 / 适应整页 (0)"
                >
                  {zoomMode === "fit-width"
                    ? "适宽"
                    : zoomMode === "fit-page"
                      ? "适页"
                      : `${Math.round(effectiveScale * 100)}%`}
                </button>
                <button
                  onClick={handleZoomIn}
                  className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="放大 (+)"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Single / Continuous scroll toggle */}
              <button
                onClick={() =>
                  setViewMode((m) => (m === "single" ? "scroll" : "single"))
                }
                className="p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                title={viewMode === "single" ? "切换连续滚动" : "切换单页翻页"}
              >
                {viewMode === "single" ? (
                  <ScrollText className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                ) : (
                  <FileText className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                )}
              </button>

              {/* Wide-screen 2-page spread quick toggle */}
              <button
                onClick={() => {
                  if (viewMode === "scroll") setViewMode("single");
                  if (pdfPrefs.reflowMode !== "off") {
                    handleUpdatePdfPrefs({ reflowMode: "off", spreadMode: "auto" });
                    return;
                  }
                  handleUpdatePdfPrefs({
                    spreadMode: pdfPrefs.spreadMode === "single" ? "auto" : "single",
                  });
                }}
                className={`hidden md:inline-flex p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  effectiveDoubleSpread ? "bg-[var(--accent-soft)]" : ""
                }`}
                title={
                  effectiveDoubleSpread
                    ? "当前宽屏双页对开，点击切回单页 (D)"
                    : "切换宽屏双页对开 (D)"
                }
              >
                <Columns2 className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </button>

              {/* Single-page text / OCR reflow & compare quick cycle */}
              <button
                onClick={() => {
                  const order: PdfReflowMode[] = ["off", "compare", "reflow"];
                  const nextMode =
                    order[(order.indexOf(pdfPrefs.reflowMode) + 1) % order.length];
                  handleUpdatePdfPrefs({ reflowMode: nextMode });
                }}
                className={`p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  pdfPrefs.reflowMode !== "off" ? "bg-[var(--accent-soft)]" : ""
                }`}
                title={`文字重排对照（当前：${
                  pdfPrefs.reflowMode === "compare"
                    ? "对照视图"
                    : pdfPrefs.reflowMode === "reflow"
                      ? "纯文字重排"
                      : "原始版面"
                }，按 R 切换）`}
              >
                <AlignLeft className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </button>

              {/* Per-book PDF deep layout panel (Crop, Color-Preserving Theme, Spread, Reflow) */}
              <button
                onClick={() => setEnhancePanelOpen((v) => !v)}
                className={`relative p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  enhancePanelOpen ? "bg-[var(--accent-soft)]" : ""
                }`}
                title="PDF 深度排版：去白边、独立底色保彩、双页与重排 (C)"
              >
                <Crop className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                {hasActivePdfEnhancements && (
                  <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-emerald-500" />
                )}
              </button>

              {/* Theme quick toggle */}
              <button
                onClick={() => {
                  const order: ReaderTheme[] = ["light", "sepia", "dark"];
                  const next = order[(order.indexOf(settings.theme) + 1) % order.length];
                  handleCycleTheme(next);
                }}
                className="p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                title={`切换阅读主题（当前：${
                  settings.theme === "dark"
                    ? "夜间"
                    : settings.theme === "sepia"
                      ? "护眼"
                      : "日间"
                }）`}
              >
                {settings.theme === "dark" ? (
                  <Moon className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                ) : settings.theme === "sepia" ? (
                  <BookOpen className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                ) : (
                  <Sun className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                )}
              </button>

              <button
                onClick={() => {
                  if (navOpen && navTab === "toc") setNavOpen(false);
                  else {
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
                  if (navOpen && navTab === "thumbs") setNavOpen(false);
                  else {
                    setNavTab("thumbs");
                    setNavOpen(true);
                  }
                }}
                className={`hidden sm:inline-flex p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  navOpen && navTab === "thumbs" ? "bg-[var(--accent-soft)]" : ""
                }`}
                title="页面缩略图侧栏"
              >
                <LayoutGrid className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </button>

              <button
                onClick={() => {
                  setNavTab("search");
                  setNavOpen(true);
                }}
                className={`p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  navOpen && navTab === "search" ? "bg-[var(--accent-soft)]" : ""
                }`}
                title="全文搜索 (/)"
              >
                <Search className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </button>

              <button
                onClick={() => setOcrPanelOpen((v) => !v)}
                className={`relative p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  ocrPanelOpen ? "bg-[var(--accent-soft)]" : ""
                }`}
                title="扫描版 PDF OCR 识别 (Tesseract)"
              >
                <ScanText className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                {spreadPages.some((p) => ocrPageSet.has(p) || scannedPages[p]) && (
                  <span
                    className={`absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full ${
                      spreadPages.some((p) => ocrPageSet.has(p))
                        ? "bg-emerald-500"
                        : "bg-amber-500"
                    }`}
                  />
                )}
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
                title="当前页双语对照"
              >
                <Languages className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </button>

              <button
                onClick={() => setDisplayPanelOpen((v) => !v)}
                className={`p-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                  displayPanelOpen ? "bg-[var(--accent-soft)]" : ""
                }`}
                title="护眼、亮度与手势设置"
              >
                <SlidersHorizontal className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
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
                title="下载 PDF"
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
        {syncNotice && !remoteSyncPrompt && !deepLinkReturnPage && (
          <div className="absolute top-16 left-1/2 -translate-x-1/2 z-40 px-4 py-1.5 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs shadow-lg">
            {syncNotice}
          </div>
        )}

        {/* Deep-link Return Pill */}
        {deepLinkReturnPage !== null && !remoteSyncPrompt && (
          <div className="absolute top-16 left-1/2 -translate-x-1/2 z-40 max-w-[92vw] flex items-center gap-2 pl-3.5 pr-2 py-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-ink)] text-xs shadow-xl">
            <span className="truncate">
              已定位至摘录 · 原读至第 {deepLinkReturnPage} 页
            </span>
            <button
              type="button"
              onClick={() => {
                const backPage = deepLinkReturnPage;
                goToPage(backPage, { skipSync: true });
              }}
              className="shrink-0 px-2.5 py-1 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-[11px] font-medium cursor-pointer"
            >
              返回原位置
            </button>
            <button
              type="button"
              onClick={() => setDeepLinkReturnPage(null)}
              className="shrink-0 p-1 rounded-full text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
              aria-label="关闭提示"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Remote Sync Conflict Prompt */}
        {remoteSyncPrompt && (
          <div className="absolute top-16 left-1/2 -translate-x-1/2 z-40 max-w-[92vw] flex items-center gap-2.5 pl-3.5 pr-2 py-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-ink)] text-xs shadow-xl">
            <span className="truncate max-w-[200px] sm:max-w-xs">
              另一设备读至{" "}
              <strong className="font-medium">
                {remoteSyncPrompt.chapter_title} ·{" "}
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
              className="shrink-0 px-2.5 py-1 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-[11px] font-medium cursor-pointer"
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

        {/* Desktop Single-page / Spread Prev/Next Buttons (reveal on edge hover so full-width pages stay unobstructed) */}
        {(viewMode === "single" || pdfPrefs.reflowMode !== "off") &&
          !loading &&
          !error &&
          numPages > 1 && (
            <>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  goPrevPage();
                }}
                disabled={!canGoPrev}
                className="hidden sm:flex absolute left-1 top-1/2 -translate-y-1/2 z-20 w-8 h-24 items-center justify-center rounded-lg opacity-0 hover:opacity-85 focus-visible:opacity-85 hover:bg-[var(--bg-hover)] disabled:opacity-0 transition-all cursor-pointer"
                aria-label="上一页"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  goNextPage();
                }}
                disabled={!canGoNext}
                className="hidden sm:flex absolute right-1 top-1/2 -translate-y-1/2 z-20 w-8 h-24 items-center justify-center rounded-lg opacity-0 hover:opacity-85 focus-visible:opacity-85 hover:bg-[var(--bg-hover)] disabled:opacity-0 transition-all cursor-pointer"
                aria-label="下一页"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            </>
          )}

        {/* Mobile Compact Zoom Pill (column-relative) */}
        {!loading && !error && barsVisible && !ttsOpen && pdfPrefs.reflowMode !== "reflow" && (
          <div className="md:hidden absolute right-3 bottom-24 z-30 flex items-center gap-0.5 px-1 py-0.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-card)]/95 shadow-lg text-[var(--text-ink)]">
            <button
              onClick={(e) => {
                e.stopPropagation();
                handleZoomOut();
              }}
              className="p-1.5 rounded-full hover:bg-[var(--bg-hover)]"
              aria-label="缩小"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setZoomMode("fit-width");
              }}
              className="p-1.5 rounded-full hover:bg-[var(--bg-hover)]"
              aria-label="适应宽度"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                handleZoomIn();
              }}
              className="p-1.5 rounded-full hover:bg-[var(--bg-hover)]"
              aria-label="放大"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Main PDF Scrollable Viewport */}
        <div
          ref={scrollContainerRef}
          className="relative flex-1 w-full h-full overflow-auto"
          style={{
            paddingTop: `calc(${settings.marginVertical ?? 36}px + env(safe-area-inset-top, 0px))`,
            paddingBottom: `calc(${settings.marginVertical ?? 36}px + env(safe-area-inset-bottom, 0px))`,
          }}
          onTouchStart={(e) => {
            if (e.touches.length === 1) {
              const t = e.touches[0];
              touchStartRef.current = {
                x: t.clientX,
                y: t.clientY,
                t: Date.now(),
              };
              const rect = e.currentTarget.getBoundingClientRect();
              const startRatio = (t.clientX - rect.left) / Math.max(1, rect.width);
              edgeDragRef.current = {
                eligible:
                  Boolean(settingsRef.current.mobileGestures?.edgeBrightnessDrag) &&
                  startRatio <= 0.14,
                active: false,
                startX: t.clientX,
                startY: t.clientY,
                startBrightness: settingsRef.current.brightness ?? 100,
              };
            } else {
              // Cancel swipe & edge-drag tracking on multi-touch pinch gestures
              touchStartRef.current = null;
              edgeDragRef.current.eligible = false;
              edgeDragRef.current.active = false;
            }
          }}
          onTouchCancel={() => {
            touchStartRef.current = null;
            if (edgeDragRef.current.active) {
              lastEdgeDragAtRef.current = Date.now();
              if (brightnessHudTimerRef.current) {
                clearTimeout(brightnessHudTimerRef.current);
              }
              brightnessHudTimerRef.current = setTimeout(() => {
                setDragBrightnessHud(null);
              }, 500);
            }
            edgeDragRef.current.eligible = false;
            edgeDragRef.current.active = false;
          }}
          onTouchEnd={(e) => {
            const start = touchStartRef.current;
            touchStartRef.current = null;
            if (edgeDragRef.current.active) {
              edgeDragRef.current.active = false;
              edgeDragRef.current.eligible = false;
              lastEdgeDragAtRef.current = Date.now();
              if (brightnessHudTimerRef.current) {
                clearTimeout(brightnessHudTimerRef.current);
              }
              brightnessHudTimerRef.current = setTimeout(() => {
                setDragBrightnessHud(null);
              }, 500);
              return;
            }
            edgeDragRef.current.eligible = false;
            const gestureCfg = settingsRef.current.mobileGestures;
            const swipeEnabled = gestureCfg?.swipeTurnPage ?? true;
            if (
              !start ||
              !swipeEnabled ||
              (viewMode !== "single" && pdfPrefsRef.current.reflowMode === "off") ||
              e.touches.length > 0 ||
              e.changedTouches.length !== 1
            ) {
              return;
            }
            const container = scrollContainerRef.current;
            const dx = e.changedTouches[0].clientX - start.x;
            const dy = e.changedTouches[0].clientY - start.y;
            const dt = Date.now() - start.t;
            // Avoid conflicting with horizontal panning when zoomed in
            if (container && container.scrollWidth > container.clientWidth + 4) {
              const atLeftEdge = container.scrollLeft <= 2;
              const atRightEdge =
                container.scrollLeft + container.clientWidth >= container.scrollWidth - 2;
              if ((dx > 0 && !atLeftEdge) || (dx < 0 && !atRightEdge)) {
                return;
              }
            }
            const swipeThreshold = getSwipeThresholdPx(gestureCfg?.swipeSensitivity);
            if (
              dt < 500 &&
              Math.abs(dx) > swipeThreshold &&
              Math.abs(dx) > Math.abs(dy) * 1.4
            ) {
              if (dx < 0) goNextPage();
              else goPrevPage();
            }
          }}
          onClick={(e) => {
            if (Date.now() - lastEdgeDragAtRef.current < 400) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest("button, a, input, textarea")) return;
            const selText = window.getSelection()?.toString().trim() || "";
            if (selText.length > 0) return;
            if (selection) {
              setSelection(null);
              setSelectionNoteOpen(false);
              return;
            }
            if (
              viewMode === "single" &&
              pdfPrefsRef.current.reflowMode === "off" &&
              !target?.closest(".pdf-text-layer span")
            ) {
              const rect = e.currentTarget.getBoundingClientRect();
              const ratio = (e.clientX - rect.left) / Math.max(1, rect.width);
              const action = resolveTapZoneAction(
                ratio,
                settingsRef.current.mobileGestures?.tapZones
              );
              if (action === "prev") {
                goPrevPage();
                return;
              }
              if (action === "next") {
                goNextPage();
                return;
              }
            }
            setBarsVisible((v) => !v);
          }}
        >
          {loading && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 opacity-70">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span className="text-sm">正在打开 PDF 文档…</span>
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

          {/* Rendered PDF Pages (Reflow / Compare / 2-Page Spread / Single / Continuous Scroll) */}
          {!loading && !error && pdfDoc && numPages > 0 && (
            <div
              className="py-1 flex flex-col items-center gap-4 min-h-full"
              style={{
                paddingLeft: `min(${settings.marginHorizontal}px, 38vw)`,
                paddingRight: `min(${settings.marginHorizontal}px, 38vw)`,
              }}
            >
              {pdfPrefs.reflowMode === "reflow" ? (
                <PdfReflowPane
                  mode="reflow"
                  pageNum={currentPage}
                  numPages={numPages}
                  nativeBlocks={reflowBlocksByPage[currentPage] || []}
                  nativeLoading={reflowLoading}
                  ocrText={ocrTextsByPage[currentPage] || ""}
                  hasOcrRecord={ocrPageSet.has(currentPage)}
                  ocrLoading={ocrLoading}
                  fontSize={pdfPrefs.reflowFontSize}
                  onFontSizeChange={(nextSize) =>
                    handleUpdatePdfPrefs({ reflowFontSize: nextSize })
                  }
                  onTextSelected={(p, text) => handleTextSelected(p, text, null)}
                  onSendToAi={(text) => {
                    setPendingAiAction({
                      mode: "explain",
                      selectedText: text,
                      ts: Date.now(),
                    });
                    setAiOpen(true);
                  }}
                  onOpenOcr={() => setOcrPanelOpen(true)}
                  onPrevPage={goPrevPage}
                  onNextPage={goNextPage}
                  onClose={() => handleUpdatePdfPrefs({ reflowMode: "off" })}
                />
              ) : pdfPrefs.reflowMode === "compare" ? (
                <div className="w-full max-w-[1640px] grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
                  <div className="flex justify-center overflow-x-auto">
                    <PdfPageCanvas
                      key={`compare-${currentPage}`}
                      pdfDoc={pdfDoc}
                      pageNum={currentPage}
                      scale={effectiveScale}
                      defaultSize={basePageSize}
                      cropBox={activeCropBox}
                      pageTheme={resolvedPageTheme}
                      highlights={highlights}
                      ttsInfo={ttsActiveInfo}
                      scrollTtsIntoView={false}
                      isVisible={true}
                      onTextSelected={handleTextSelected}
                      onPageTextChars={handlePageTextChars}
                    />
                  </div>
                  <div className="lg:sticky lg:top-2 lg:max-h-[calc(100vh-110px)] flex">
                    <PdfReflowPane
                      mode="compare"
                      pageNum={currentPage}
                      numPages={numPages}
                      nativeBlocks={reflowBlocksByPage[currentPage] || []}
                      nativeLoading={reflowLoading}
                      ocrText={ocrTextsByPage[currentPage] || ""}
                      hasOcrRecord={ocrPageSet.has(currentPage)}
                      ocrLoading={ocrLoading}
                      fontSize={pdfPrefs.reflowFontSize}
                      onFontSizeChange={(nextSize) =>
                        handleUpdatePdfPrefs({ reflowFontSize: nextSize })
                      }
                      onTextSelected={(p, text) => handleTextSelected(p, text, null)}
                      onSendToAi={(text) => {
                        setPendingAiAction({
                          mode: "explain",
                          selectedText: text,
                          ts: Date.now(),
                        });
                        setAiOpen(true);
                      }}
                      onOpenOcr={() => setOcrPanelOpen(true)}
                      onPrevPage={goPrevPage}
                      onNextPage={goNextPage}
                      onClose={() => handleUpdatePdfPrefs({ reflowMode: "off" })}
                    />
                  </div>
                </div>
              ) : viewMode === "single" ? (
                spreadPages.length === 2 ? (
                  <div className="flex items-start justify-center gap-3">
                    {spreadPages.map((sp) => (
                      <PdfPageCanvas
                        key={`spread-${sp}`}
                        pdfDoc={pdfDoc}
                        pageNum={sp}
                        scale={effectiveScale}
                        defaultSize={basePageSize}
                        cropBox={activeCropBox}
                        pageTheme={resolvedPageTheme}
                        highlights={highlights}
                        ttsInfo={sp === currentPage ? ttsActiveInfo : null}
                        scrollTtsIntoView={false}
                        isVisible={true}
                        onTextSelected={handleTextSelected}
                        onPageTextChars={handlePageTextChars}
                      />
                    ))}
                  </div>
                ) : (
                  <PdfPageCanvas
                    key={`single-${currentPage}`}
                    pdfDoc={pdfDoc}
                    pageNum={currentPage}
                    scale={effectiveScale}
                    defaultSize={basePageSize}
                    cropBox={activeCropBox}
                    pageTheme={resolvedPageTheme}
                    highlights={highlights}
                    ttsInfo={ttsActiveInfo}
                    scrollTtsIntoView={false}
                    isVisible={true}
                    onTextSelected={handleTextSelected}
                    onPageTextChars={handlePageTextChars}
                  />
                )
              ) : (
                Array.from({ length: numPages }, (_, i) => i + 1).map((p) => (
                  <div key={`scroll-${p}`} className="flex flex-col items-center gap-1.5">
                    <PdfPageCanvas
                      pdfDoc={pdfDoc}
                      pageNum={p}
                      scale={effectiveScale}
                      defaultSize={basePageSize}
                      cropBox={activeCropBox}
                      pageTheme={resolvedPageTheme}
                      highlights={highlights}
                      ttsInfo={p === currentPage ? ttsActiveInfo : null}
                      scrollTtsIntoView={true}
                      onBeforeTtsScroll={handleBeforeTtsScroll}
                      isVisible={visibleScrollPages.has(p)}
                      onTextSelected={handleTextSelected}
                      onPageTextChars={handlePageTextChars}
                    />
                    <span className="text-[11px] opacity-55 tabular-nums">
                      第 {p} / {numPages} 页
                    </span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Floating Selection Action Popover (Highlight, Note, AI, Copy) */}
        {selection && (
          <div
            className={`absolute left-1/2 -translate-x-1/2 z-40 w-[94vw] max-w-lg rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl p-3 space-y-2.5 ${
              ttsOpen ? "bottom-44" : barsVisible ? "bottom-24" : "bottom-14"
            }`}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                {(["yellow", "green", "blue", "pink"] as HighlightColor[]).map((c) => {
                  const dotClass =
                    c === "yellow"
                      ? "bg-amber-300"
                      : c === "green"
                        ? "bg-emerald-300"
                        : c === "blue"
                          ? "bg-sky-300"
                          : "bg-rose-300";
                  return (
                    <button
                      key={c}
                      onClick={() => handleCreateHighlight(c)}
                      className={`w-6 h-6 rounded-full ${dotClass} border border-black/15 hover:scale-110 transition-transform cursor-pointer`}
                      title="划线高亮"
                    />
                  );
                })}
                <button
                  onClick={() => setSelectionNoteOpen((v) => !v)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" />
                  笔记
                </button>
                <button
                  onClick={() => {
                    setQuoteCardData({
                      text: selection.text,
                      note: selectionNoteText,
                      bookTitle: bookMeta?.title || "",
                      bookAuthor: bookMeta?.author || "",
                      chapterTitle: getSectionTitleForPage(selection.page, numPages),
                      color: selectionNoteColor,
                      createdAt: Date.now(),
                    });
                    setSelection(null);
                    setSelectionNoteOpen(false);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="生成书摘卡片图片"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  书摘卡
                </button>
                <button
                  onClick={() => {
                    const targetPage = selection.page;
                    const text = selection.text;
                    if (targetPage !== currentPage) {
                      goToPage(targetPage);
                    }
                    setTtsStartFromText({ text, ts: Date.now() });
                    setTtsOpen(true);
                    setSelection(null);
                    setSelectionNoteOpen(false);
                    try {
                      window.getSelection()?.removeAllRanges();
                    } catch {
                      // ignore
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="从当前选中句子开始听书"
                >
                  <Headphones className="w-3.5 h-3.5" />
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
                      chapterTitle: currentSectionTitle || `第 ${selection.page} 页`,
                    });
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="查词典、精准翻译与语境百科"
                >
                  <BookA className="w-3.5 h-3.5" />
                  查词
                </button>
              </div>

              <div className="flex items-center gap-1">
                {(
                  [
                    { mode: "explain", label: "解释" },
                    { mode: "translate", label: "翻译" },
                    { mode: "simplify", label: "提炼" },
                  ] as const
                ).map((act) => (
                  <button
                    key={act.mode}
                    onClick={() => {
                      setPendingAiAction({
                        mode: act.mode,
                        selectedText: selection.text,
                        ts: Date.now(),
                      });
                      setAiOpen(true);
                      setSelection(null);
                    }}
                    className="px-2 py-1 rounded-md bg-[var(--accent-soft)] hover:bg-[var(--bg-muted)] text-xs font-medium cursor-pointer"
                  >
                    {act.label}
                  </button>
                ))}
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(selection.text).catch(() => {});
                    setSelection(null);
                  }}
                  className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer"
                  title="复制选中文本"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => {
                    setSelection(null);
                    setSelectionNoteOpen(false);
                  }}
                  className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {selectionNoteOpen && (
              <div className="space-y-2 pt-1 border-t border-[var(--border-subtle)]">
                <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                  <span>颜色：</span>
                  {(["yellow", "green", "blue", "pink"] as HighlightColor[]).map((c) => {
                    const dotClass =
                      c === "yellow"
                        ? "bg-amber-300"
                        : c === "green"
                          ? "bg-emerald-300"
                          : c === "blue"
                            ? "bg-sky-300"
                            : "bg-rose-300";
                    return (
                      <button
                        key={c}
                        onClick={() => setSelectionNoteColor(c)}
                        className={`w-4 h-4 rounded-full ${dotClass} cursor-pointer ${
                          selectionNoteColor === c ? "ring-2 ring-[var(--accent)]" : ""
                        }`}
                      />
                    );
                  })}
                </div>
                <textarea
                  rows={2}
                  value={selectionNoteText}
                  onChange={(e) => setSelectionNoteText(e.target.value)}
                  placeholder="记录阅读想法或批注…"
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
                      handleCreateHighlight(selectionNoteColor, selectionNoteText)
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

        {/* TTS Player Bar (reads current PDF page text & auto-advances pages) */}
        <TtsPlayerBar
          open={ttsOpen}
          onClose={handleCloseTts}
          bookId={bookId}
          bookTitle={bookMeta?.title || ""}
          bookAuthor={bookMeta?.author || ""}
          hasCover={Boolean(bookMeta?.cover_path)}
          spineIndex={Math.max(0, currentPage - 1)}
          settingsVersion={settingsVersion}
          pageSyncVersion={pageSyncVersion}
          startFromText={ttsStartFromText}
          onActiveSentenceChange={handleActiveTtsSentence}
          onAdvanceChapter={handleTtsAdvanceChapter}
          onOpenSettings={() => openSettingsAt("tts")}
        />

        {/* Paper-book Minimalist Running Footer (Scheme 1 — visible during calm reading) */}
        {!barsVisible &&
          !loading &&
          !error &&
          numPages > 0 &&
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
                  {currentSectionTitle || bookMeta?.title || ""}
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
                {currentSectionTitle || bookMeta?.title || "阅读进度"}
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

            <div className="flex items-center gap-2">
              <button
                onClick={goPrevPage}
                disabled={!canGoPrev}
                className="p-1 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
                title="上一页"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <input
                type="range"
                min={1}
                max={Math.max(1, numPages)}
                step={1}
                value={displayedSliderPage}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setScrubPage(v);
                  setPageInput(String(v));
                }}
                onPointerUp={(e) => {
                  const v = Number((e.target as HTMLInputElement).value);
                  goToPage(v);
                }}
                onTouchEnd={(e) => {
                  const v = Number((e.target as HTMLInputElement).value);
                  goToPage(v);
                }}
                onKeyUp={(e) => {
                  const v = Number((e.target as HTMLInputElement).value);
                  goToPage(v);
                }}
                className="flex-1 accent-[var(--accent)] h-1"
                aria-label="阅读页码"
              />

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = Number(pageInput);
                  if (Number.isFinite(parsed) && parsed >= 1) {
                    goToPage(parsed);
                  } else {
                    setPageInput(String(currentPage));
                  }
                }}
                className="flex items-center gap-1 text-[11px] tabular-nums shrink-0"
              >
                <input
                  type="text"
                  inputMode="numeric"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ""))}
                  onBlur={() => {
                    const parsed = Number(pageInput);
                    if (Number.isFinite(parsed) && parsed >= 1 && parsed !== currentPage) {
                      goToPage(parsed);
                    } else {
                      setPageInput(String(currentPage));
                    }
                  }}
                  className="w-10 px-1 py-0.5 text-center rounded border border-[var(--border-subtle)] bg-transparent text-[11px] focus:outline-none focus:border-[var(--border-strong)]"
                  aria-label="页码跳转"
                />
                <span className="opacity-65">/ {numPages || 1}</span>
              </form>

              <button
                onClick={goNextPage}
                disabled={!canGoNext}
                className="p-1 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
                title="下一页"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <AiDrawer
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        bookId={bookId}
        bookTitle={bookMeta?.title || ""}
        chapterTitle={currentSectionTitle || `第 ${currentPage} 页`}
        spineIndex={Math.max(0, currentPage - 1)}
        pendingAction={pendingAiAction}
        onPendingActionConsumed={() => setPendingAiAction(null)}
        onOpenSettings={() => openSettingsAt("ai")}
        settingsVersion={settingsVersion}
        onNavigateToCitation={(citation) => {
          handleNavigate(citation.href, citation.anchor);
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

      {displayPanelOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-start sm:justify-end sm:pt-14 sm:pr-4 bg-black/25 sm:bg-transparent"
          onClick={() => setDisplayPanelOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="PDF 护眼、显示与手势设置"
            className="w-full sm:w-[340px] max-h-[82vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl p-4 space-y-4 safe-bottom"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-sm font-semibold">
                <Sun className="w-4 h-4" />
                <span>护眼与手势</span>
              </div>
              <button
                type="button"
                onClick={() => setDisplayPanelOpen(false)}
                className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
                aria-label="关闭设置面板"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <DisplayComfortControls
              settings={settings}
              onChange={handleUpdateDisplaySettings}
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
              compact
            />

            <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  setDisplayPanelOpen(false);
                  openSettingsAt("reading");
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-ink)] transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                页眉页脚与全局阅读设置
              </button>
              <button
                type="button"
                onClick={() => {
                  setDisplayPanelOpen(false);
                  setShortcutsOpen(true);
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-ink)] transition-colors cursor-pointer"
              >
                <Keyboard className="w-3.5 h-3.5" />
                查看全部键盘快捷键 (?)
              </button>
            </div>
          </div>
        </div>
      )}

      <PdfEnhancePanel
        open={enhancePanelOpen}
        prefs={pdfPrefs}
        autoCropBox={autoCropBox}
        autoCropScanning={autoCropScanning}
        viewMode={viewMode}
        onChange={handleUpdatePdfPrefs}
        onRescanAutoCrop={() => setAutoCropTrigger((v) => v + 1)}
        onClose={() => setEnhancePanelOpen(false)}
      />

      <PdfOcrPanel
        open={ocrPanelOpen}
        bookId={bookId}
        currentPage={currentPage}
        numPages={numPages}
        pageLooksScanned={Boolean(scannedPages[currentPage])}
        capabilities={ocrCapabilities}
        ocrPages={ocrPages}
        currentPageOcrText={ocrTextsByPage[currentPage] || ""}
        onCaptureCurrentPagePng={async () => {
          // Use visible canvas directly only when it holds unmodified original pixels
          if (resolvedPageTheme === "original" || resolvedPageTheme === "dark-invert") {
            const canvas = scrollContainerRef.current?.querySelector(
              `[data-pdf-page="${currentPage}"][data-pdf-rendered="1"] canvas`
            ) as HTMLCanvasElement | null;
            if (canvas && canvas.width > 0 && canvas.height > 0) {
              try {
                return canvas.toDataURL("image/png");
              } catch {
                // fall through to clean offscreen render
              }
            }
          }
          // Render a clean black-on-white offscreen canvas so smart dark/tinted themes or pure reflow mode still OCR accurately
          if (!pdfDoc) return null;
          const offscreen = document.createElement("canvas");
          try {
            const pageProxy = await pdfDoc.getPage(currentPage);
            try {
              const vp1 = pageProxy.getViewport({ scale: 1 });
              const rawScale = 2.0;
              const maxScale = Math.sqrt(
                MAX_CANVAS_PIXELS / Math.max(1, vp1.width * vp1.height)
              );
              const ocrScale = Math.max(1, Math.min(rawScale, maxScale));
              const vp = pageProxy.getViewport({ scale: ocrScale });
              offscreen.width = Math.max(1, Math.floor(vp.width));
              offscreen.height = Math.max(1, Math.floor(vp.height));
              const ctx = offscreen.getContext("2d");
              if (!ctx) return null;
              ctx.fillStyle = "#ffffff";
              ctx.fillRect(0, 0, offscreen.width, offscreen.height);
              await pageProxy.render({ canvasContext: ctx, viewport: vp }).promise;
              return offscreen.toDataURL("image/png");
            } finally {
              pageProxy.cleanup();
            }
          } catch {
            return null;
          } finally {
            offscreen.width = 0;
            offscreen.height = 0;
          }
        }}
        onOcrUpdated={(nextPages, pageTexts) => {
          setOcrPages(nextPages);
          if (nextPages.length === 0) {
            setOcrTextsByPage({});
          } else if (pageTexts && Object.keys(pageTexts).length > 0) {
            setOcrTextsByPage((prev) => ({ ...prev, ...pageTexts }));
          }
        }}
        onRefreshCapabilities={() => fetchOcrStatus(true)}
        onSendToAi={(text) => {
          setPendingAiAction({
            mode: "explain",
            selectedText: text,
            ts: Date.now(),
          });
          setAiOpen(true);
        }}
        onClose={() => setOcrPanelOpen(false)}
      />

      <BilingualDrawer
        open={bilingualOpen}
        onClose={() => setBilingualOpen(false)}
        bookId={bookId}
        spineIndex={Math.max(0, currentPage - 1)}
        onNavigateChapter={(_href, nextIdx) => {
          goToPage(nextIdx + 1);
        }}
        onOpenSettings={() => openSettingsAt("ai")}
      />

      {lookupState && (
        <LookupPopover
          query={lookupState.query}
          context={lookupState.context}
          bookTitle={bookMeta?.title || ""}
          bookId={bookId}
          chapterTitle={lookupState.chapterTitle}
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
        mode="pdf"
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
