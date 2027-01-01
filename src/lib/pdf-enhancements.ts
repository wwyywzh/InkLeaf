import {
  DEFAULT_PDF_BOOK_PREFERENCES,
  DEFAULT_PDF_CROP_BOX,
  PdfBookPreferences,
  PdfCropBox,
  PdfCropMode,
  PdfPageTheme,
  PdfReflowMode,
  PdfSpreadMode,
  ReaderTheme,
} from "./types";

const VALID_CROP_MODES = new Set<PdfCropMode>(["off", "auto", "manual"]);
const VALID_PAGE_THEMES = new Set<PdfPageTheme>([
  "follow",
  "original",
  "sepia",
  "green",
  "dark-smart",
  "dark-invert",
]);
const VALID_SPREAD_MODES = new Set<PdfSpreadMode>(["single", "auto", "double"]);
const VALID_REFLOW_MODES = new Set<PdfReflowMode>(["off", "compare", "reflow"]);

export const MAX_CROP_EDGE = 0.35;
export const MAX_CROP_AXIS_SUM = 0.65;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

export function sanitizePdfCropBox(
  raw: unknown,
  fallback: PdfCropBox = DEFAULT_PDF_CROP_BOX
): PdfCropBox {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...fallback };
  }
  const obj = raw as Record<string, unknown>;
  const readEdge = (val: unknown, fb: number) =>
    typeof val === "number" && Number.isFinite(val)
      ? clamp(val, 0, MAX_CROP_EDGE)
      : clamp(fb, 0, MAX_CROP_EDGE);

  let top = readEdge(obj.top, fallback.top);
  let bottom = readEdge(obj.bottom, fallback.bottom);
  let left = readEdge(obj.left, fallback.left);
  let right = readEdge(obj.right, fallback.right);

  if (top + bottom > MAX_CROP_AXIS_SUM) {
    const scale = MAX_CROP_AXIS_SUM / (top + bottom);
    top *= scale;
    bottom *= scale;
  }
  if (left + right > MAX_CROP_AXIS_SUM) {
    const scale = MAX_CROP_AXIS_SUM / (left + right);
    left *= scale;
    right *= scale;
  }

  return {
    top: round4(top),
    right: round4(right),
    bottom: round4(bottom),
    left: round4(left),
  };
}

export function sanitizePdfBookPreferences(
  raw: unknown,
  base: PdfBookPreferences = DEFAULT_PDF_BOOK_PREFERENCES
): PdfBookPreferences {
  const safeBase: PdfBookPreferences = {
    ...DEFAULT_PDF_BOOK_PREFERENCES,
    ...base,
    manualCrop: sanitizePdfCropBox(base.manualCrop, DEFAULT_PDF_CROP_BOX),
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return safeBase;
  }
  const obj = raw as Record<string, unknown>;

  const cropMode =
    typeof obj.cropMode === "string" &&
    VALID_CROP_MODES.has(obj.cropMode as PdfCropMode)
      ? (obj.cropMode as PdfCropMode)
      : safeBase.cropMode;

  const manualCrop =
    obj.manualCrop !== undefined
      ? sanitizePdfCropBox(obj.manualCrop, safeBase.manualCrop)
      : safeBase.manualCrop;

  const autoCropPadding =
    typeof obj.autoCropPadding === "number" && Number.isFinite(obj.autoCropPadding)
      ? round4(clamp(obj.autoCropPadding, 0.005, 0.08))
      : safeBase.autoCropPadding;

  const pageTheme =
    typeof obj.pageTheme === "string" &&
    VALID_PAGE_THEMES.has(obj.pageTheme as PdfPageTheme)
      ? (obj.pageTheme as PdfPageTheme)
      : safeBase.pageTheme;

  const spreadMode =
    typeof obj.spreadMode === "string" &&
    VALID_SPREAD_MODES.has(obj.spreadMode as PdfSpreadMode)
      ? (obj.spreadMode as PdfSpreadMode)
      : safeBase.spreadMode;

  const coverStandalone =
    typeof obj.coverStandalone === "boolean"
      ? obj.coverStandalone
      : safeBase.coverStandalone;

  const reflowMode =
    typeof obj.reflowMode === "string" &&
    VALID_REFLOW_MODES.has(obj.reflowMode as PdfReflowMode)
      ? (obj.reflowMode as PdfReflowMode)
      : safeBase.reflowMode;

  const reflowFontSize =
    typeof obj.reflowFontSize === "number" && Number.isFinite(obj.reflowFontSize)
      ? Math.round(clamp(obj.reflowFontSize, 14, 26))
      : safeBase.reflowFontSize;

  return {
    cropMode,
    manualCrop,
    autoCropPadding,
    pageTheme,
    spreadMode,
    coverStandalone,
    reflowMode,
    reflowFontSize,
  };
}

export type ResolvedPdfPageTheme =
  | "original"
  | "sepia"
  | "green"
  | "dark-smart"
  | "dark-invert";

export function resolvePdfPageTheme(
  pageTheme: PdfPageTheme,
  readerTheme: ReaderTheme
): ResolvedPdfPageTheme {
  if (pageTheme !== "follow") return pageTheme;
  if (readerTheme === "dark") return "dark-smart";
  if (readerTheme === "sepia") return "sepia";
  return "original";
}

// ─── 1. Auto White-Margin Detection ──────────────────────────────────

/**
 * Estimates page background color from the four corners (using the 2nd-brightest corner
 * patch so a single dark logo or spine binding shadow cannot skew the estimate), then
 * scans rows/columns to locate the tightest content bounding box with safe padding.
 */
export function detectContentBoundsFromRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  padding = 0.02
): PdfCropBox {
  if (width < 16 || height < 16 || data.length < width * height * 4) {
    return { ...DEFAULT_PDF_CROP_BOX };
  }

  // Estimate paper color via per-channel median over a narrow border ring inset 3%
  // inside the page. Real scans have outer cut-line shadows and corner shading that
  // distort a tiny 3x3 corner sample; an inner border ring lands on clean paper.
  const ringInset = Math.max(2, Math.floor(Math.min(width, height) * 0.03));
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const pushSample = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    rs.push(data[idx]);
    gs.push(data[idx + 1]);
    bs.push(data[idx + 2]);
  };
  const stepY = Math.max(1, Math.floor(height / 60));
  const stepX = Math.max(1, Math.floor(width / 60));
  for (let y = ringInset; y < height - ringInset; y += stepY) {
    for (let k = 0; k < 3; k++) {
      pushSample(Math.min(width - 1, ringInset + k), y);
      pushSample(Math.max(0, width - ringInset - 1 - k), y);
    }
  }
  for (let x = ringInset; x < width - ringInset; x += stepX) {
    for (let k = 0; k < 3; k++) {
      pushSample(x, Math.min(height - 1, ringInset + k));
      pushSample(x, Math.max(0, height - ringInset - 1 - k));
    }
  }
  const median = (values: number[]): number => {
    if (!values.length) return 255;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const bgLum =
    0.299 * median(rs) + 0.587 * median(gs) + 0.114 * median(bs);

  // Reject dark full-bleed covers (lum ~20-100), while still accepting aged tan/beige
  // antique paper whose paper luminance is typically ~135-175.
  if (bgLum < 115) {
    return { ...DEFAULT_PDF_CROP_BOX };
  }

  // Ink detection via luminance drop from paper, not per-channel color distance:
  // yellowed paper drifts in its blue channel by 30+ RGB units between page edges and
  // the center, which otherwise misclassifies clean paper margins as ink.
  const isInk = (x: number, y: number): boolean => {
    const idx = (y * width + x) * 4;
    if (data[idx + 3] < 20) return false;
    const lum =
      0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
    return bgLum - lum > 38;
  };

  // Skip outer 3px (scanner cut-line shadow) and require a meaningful ink run per
  // row/column so isolated dust specks or foxing spots don't stretch the bounds.
  const edgeSkip = Math.min(3, Math.floor(Math.min(width, height) / 8));
  const xStart = edgeSkip;
  const xEnd = width - 1 - edgeSkip;
  const yStart = edgeSkip;
  const yEnd = height - 1 - edgeSkip;
  const minRowInk = Math.max(4, Math.ceil((xEnd - xStart) * 0.04));
  const minColInk = Math.max(4, Math.ceil((yEnd - yStart) * 0.02));

  let minY = -1;
  for (let y = yStart; y <= yEnd; y++) {
    let count = 0;
    for (let x = xStart; x <= xEnd; x++) {
      if (isInk(x, y) && ++count >= minRowInk) {
        minY = y;
        break;
      }
    }
    if (minY !== -1) break;
  }
  if (minY === -1) {
    return { ...DEFAULT_PDF_CROP_BOX };
  }

  let maxY = yEnd;
  for (let y = yEnd; y >= minY; y--) {
    let count = 0;
    for (let x = xStart; x <= xEnd; x++) {
      if (isInk(x, y) && ++count >= minRowInk) {
        maxY = y;
        break;
      }
    }
    if (count >= minRowInk) break;
  }

  let minX = -1;
  for (let x = xStart; x <= xEnd; x++) {
    let count = 0;
    for (let y = minY; y <= maxY; y++) {
      if (isInk(x, y) && ++count >= minColInk) {
        minX = x;
        break;
      }
    }
    if (minX !== -1) break;
  }
  if (minX === -1) {
    return { ...DEFAULT_PDF_CROP_BOX };
  }

  let maxX = xEnd;
  for (let x = xEnd; x >= minX; x--) {
    let count = 0;
    for (let y = minY; y <= maxY; y++) {
      if (isInk(x, y) && ++count >= minColInk) {
        maxX = x;
        break;
      }
    }
    if (count >= minColInk) break;
  }

  const contentW = maxX - minX + 1;
  const contentH = maxY - minY + 1;
  // Guard against tiny dust/page-number-only pages collapsing the viewport
  if (contentW < width * 0.25 || contentH < height * 0.15) {
    return { ...DEFAULT_PDF_CROP_BOX };
  }

  const pad = clamp(padding, 0.005, 0.08);
  const rawBox: PdfCropBox = {
    top: Math.max(0, minY / height - pad),
    bottom: Math.max(0, (height - 1 - maxY) / height - pad),
    left: Math.max(0, minX / width - pad),
    right: Math.max(0, (width - 1 - maxX) / width - pad),
  };

  return sanitizePdfCropBox(rawBox);
}

/**
 * Combines multiple sampled page crop boxes using the safest (minimum) inset on each edge
 * so odd/even gutters or pages with wider diagrams never get clipped.
 */
export function unionCropBoxes(boxes: PdfCropBox[]): PdfCropBox {
  const valid = boxes.filter(
    (b) => b.top > 0 || b.right > 0 || b.bottom > 0 || b.left > 0
  );
  if (valid.length === 0) return { ...DEFAULT_PDF_CROP_BOX };
  return sanitizePdfCropBox({
    top: Math.min(...valid.map((b) => b.top)),
    right: Math.min(...valid.map((b) => b.right)),
    bottom: Math.min(...valid.map((b) => b.bottom)),
    left: Math.min(...valid.map((b) => b.left)),
  });
}

// ─── 2. Color-Illustration-Preserving PDF Canvas Theme Processor ─────

/**
 * Transforms a rendered PDF canvas RGBA buffer in-place for per-book themes
 * while locating contiguous color photo/diagram blocks (minimum 4 connected tiles
 * with real fill density) so color illustrations keep authentic hues, colored
 * text/hyperlinks invert cleanly without boxy white patches, and adjacent captions
 * never suffer gray-on-gray contrast collapse.
 */
export function applySmartPdfCanvasTheme(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  theme: "sepia" | "green" | "dark-smart"
): void {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return;

  const tileSize = 16;
  const cols = Math.ceil(width / tileSize);
  const rows = Math.ceil(height / tileSize);
  const tileCount = cols * rows;
  const tileSatCount = new Uint16Array(tileCount);
  const tileNonWhiteCount = new Uint16Array(tileCount);
  const tileMidCount = new Uint16Array(tileCount);
  const tilePixelCount = new Uint16Array(tileCount);

  // Pass 1: classify 16x16 tiles by color saturation and fill density
  for (let y = 0; y < height; y++) {
    const ty = (y / tileSize) | 0;
    const rowOff = ty * cols;
    const yBase = y * width;
    for (let x = 0; x < width; x++) {
      const idx = (yBase + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const tIdx = rowOff + ((x / tileSize) | 0);
      tilePixelCount[tIdx]++;

      const max = r > g ? (r > b ? r : b) : g > b ? g : b;
      const min = r < g ? (r < b ? r : b) : g < b ? g : b;
      const sat = max - min;
      const lum = (r * 77 + g * 150 + b * 29) >> 8;

      if (lum < 238) {
        tileNonWhiteCount[tIdx]++;
      }
      if (sat > 32 && lum < 244 && lum > 14) {
        tileSatCount[tIdx]++;
      }
      if (lum >= 48 && lum <= 212) {
        tileMidCount[tIdx]++;
      }
    }
  }

  // Require real filled illustration density so sparse colored text/links on white paper
  // stay on the crisp hue-preserving dark-ink path instead of creating bright patches.
  const candidateMask = new Uint8Array(tileCount);
  for (let i = 0; i < tileCount; i++) {
    const total = tilePixelCount[i] || 1;
    const satRatio = tileSatCount[i] / total;
    const nonWhiteRatio = tileNonWhiteCount[i] / total;
    const midRatio = tileMidCount[i] / total;
    if (
      (satRatio >= 0.14 && nonWhiteRatio >= 0.25) ||
      (midRatio >= 0.48 && satRatio >= 0.04)
    ) {
      candidateMask[i] = 1;
    }
  }

  // Connected-component filter (4-connected): keep only genuine multi-tile figure regions (>= 4 tiles)
  const photoMask = new Uint8Array(tileCount);
  const visited = new Uint8Array(tileCount);
  const queue = new Int32Array(tileCount);
  const component = new Int32Array(tileCount);

  for (let i = 0; i < tileCount; i++) {
    if (!candidateMask[i] || visited[i]) continue;
    let qHead = 0;
    let qTail = 0;
    let compLen = 0;
    visited[i] = 1;
    queue[qTail++] = i;
    while (qHead < qTail) {
      const cur = queue[qHead++];
      component[compLen++] = cur;
      const cy = (cur / cols) | 0;
      const cx = cur - cy * cols;
      if (cx > 0) {
        const n = cur - 1;
        if (candidateMask[n] && !visited[n]) {
          visited[n] = 1;
          queue[qTail++] = n;
        }
      }
      if (cx + 1 < cols) {
        const n = cur + 1;
        if (candidateMask[n] && !visited[n]) {
          visited[n] = 1;
          queue[qTail++] = n;
        }
      }
      if (cy > 0) {
        const n = cur - cols;
        if (candidateMask[n] && !visited[n]) {
          visited[n] = 1;
          queue[qTail++] = n;
        }
      }
      if (cy + 1 < rows) {
        const n = cur + cols;
        if (candidateMask[n] && !visited[n]) {
          visited[n] = 1;
          queue[qTail++] = n;
        }
      }
    }
    if (compLen >= 4) {
      for (let k = 0; k < compLen; k++) {
        photoMask[component[k]] = 1;
      }
    }
  }

  // Paper tint multipliers for light-mode themes
  const tintR = theme === "sepia" ? 244 / 255 : 227 / 255;
  const tintG = theme === "sepia" ? 234 / 255 : 238 / 255;
  const tintB = theme === "sepia" ? 210 / 255 : 220 / 255;

  // Pass 2: binary polarity separation avoids any 50/50 gray-on-gray border contrast collapse
  for (let y = 0; y < height; y++) {
    const ty = (y / tileSize) | 0;
    const rowOff = ty * cols;
    const yBase = y * width;
    for (let x = 0; x < width; x++) {
      const idx = (yBase + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const isPhoto = photoMask[rowOff + ((x / tileSize) | 0)] === 1;

      if (theme === "dark-smart") {
        if (isPhoto) {
          // Inside a contiguous color photo/diagram block: keep authentic natural colors gently dimmed
          data[idx] = Math.round(r * 0.88);
          data[idx + 1] = Math.round(g * 0.88);
          data[idx + 2] = Math.round(b * 0.88);
        } else {
          // Outside photo blocks: map white paper -> #18181b (24) & black ink -> #dedee2 (222)
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const targetLum = 24 + ((255 - lum) / 255) * 198;
          const max = r > g ? (r > b ? r : b) : g > b ? g : b;
          const min = r < g ? (r < b ? r : b) : g < b ? g : b;
          const sat = max - min;

          if (sat <= 18) {
            data[idx] = Math.round(targetLum);
            data[idx + 1] = Math.round(targetLum);
            data[idx + 2] = Math.round(Math.min(255, targetLum + 3));
          } else {
            // Preserve hue of colored text, hyperlinks, and white-background line charts on dark slate
            const chromaScale = 0.85;
            data[idx] = Math.round(clamp(targetLum + (r - lum) * chromaScale, 18, 245));
            data[idx + 1] = Math.round(clamp(targetLum + (g - lum) * chromaScale, 18, 245));
            data[idx + 2] = Math.round(clamp(targetLum + (b - lum) * chromaScale, 18, 245));
          }
        }
      } else {
        // Sepia / Eye-care green: multiply-tint paper & text while keeping photo blocks vibrant
        const tr = r * tintR;
        const tg = g * tintG;
        const tb = b * tintB;
        if (isPhoto) {
          data[idx] = Math.round(tr * 0.15 + r * 0.85);
          data[idx + 1] = Math.round(tg * 0.15 + g * 0.85);
          data[idx + 2] = Math.round(tb * 0.15 + b * 0.85);
        } else {
          data[idx] = Math.round(tr);
          data[idx + 1] = Math.round(tg);
          data[idx + 2] = Math.round(tb);
        }
      }
    }
  }
}

// ─── 3. Wide-Screen 2-Page Spread Math ───────────────────────────────

export function getSpreadPages(
  page: number,
  numPages: number,
  isDouble: boolean,
  coverStandalone: boolean
): number[] {
  if (numPages <= 0) return [];
  const p = Math.min(numPages, Math.max(1, Math.floor(page)));
  if (!isDouble || numPages === 1) return [p];

  if (coverStandalone) {
    if (p === 1) return [1];
    const left = p % 2 === 0 ? p : p - 1;
    const right = left + 1;
    return right <= numPages ? [left, right] : [left];
  }

  const left = p % 2 === 1 ? p : p - 1;
  const right = left + 1;
  return right <= numPages ? [left, right] : [left];
}

export function getNextSpreadPage(
  page: number,
  numPages: number,
  isDouble: boolean,
  coverStandalone: boolean
): number {
  if (numPages <= 0) return 1;
  const p = Math.min(numPages, Math.max(1, Math.floor(page)));
  const spread = getSpreadPages(p, numPages, isDouble, coverStandalone);
  const last = spread[spread.length - 1] ?? p;
  // Already displaying the final page of the document -> no-op
  if (last >= numPages) return p;
  return Math.min(numPages, last + 1);
}

export function getPrevSpreadPage(
  page: number,
  numPages: number,
  isDouble: boolean,
  coverStandalone: boolean
): number {
  if (numPages <= 0) return 1;
  const p = Math.min(numPages, Math.max(1, Math.floor(page)));
  const spread = getSpreadPages(p, numPages, isDouble, coverStandalone);
  const first = spread[0] ?? p;
  // Already displaying page 1 of the document -> no-op
  if (first <= 1) return p;
  const prevSpread = getSpreadPages(first - 1, numPages, isDouble, coverStandalone);
  return prevSpread[0] ?? 1;
}

// ─── 4. Single-Page Text / OCR Reflow Paragraph Reconstruction ───────

export interface PdfRawTextItem {
  str?: string;
  transform?: number[];
  height?: number;
  width?: number;
  hasEOL?: boolean;
}

export interface ReflowBlock {
  kind: "heading" | "paragraph";
  text: string;
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;

function joinTextSmart(prev: string, next: string): string {
  if (!prev) return next;
  if (!next) return prev;
  // Strip trailing soft hyphenation on wrapped Latin words ("algo-\nrithm" -> "algorithm")
  if (/[A-Za-z]-$/.test(prev) && /^[a-z]/.test(next)) {
    return `${prev.slice(0, -1)}${next}`;
  }
  const lastChar = prev[prev.length - 1];
  const firstChar = next[0];
  if (/\s/.test(lastChar) || /\s/.test(firstChar)) {
    return `${prev}${next}`;
  }
  if (CJK_RE.test(lastChar) || CJK_RE.test(firstChar)) {
    return `${prev}${next}`;
  }
  return `${prev} ${next}`;
}

interface PositionedSpan {
  str: string;
  vx: number;
  vy: number;
  h: number;
  w: number;
}

function buildBlocksForColumn(spans: PositionedSpan[]): ReflowBlock[] {
  if (spans.length === 0) return [];

  // Strict transitive sort top-to-bottom (ascending vy), then left-to-right (ascending vx)
  const sorted = [...spans].sort((a, b) => a.vy - b.vy || a.vx - b.vx);

  interface VisualLine {
    vy: number;
    minX: number;
    avgH: number;
    text: string;
  }

  const lines: VisualLine[] = [];
  let curLineSpans: PositionedSpan[] = [];
  let curLineY = sorted[0].vy;
  let curLineH = sorted[0].h;

  const flushLine = () => {
    if (curLineSpans.length === 0) return;
    curLineSpans.sort((a, b) => a.vx - b.vx);
    let text = "";
    let prevEndX: number | null = null;
    for (const sp of curLineSpans) {
      const part = sp.str.trim();
      if (!part) continue;
      if (!text) {
        text = part;
      } else {
        const gap = prevEndX !== null ? sp.vx - prevEndX : 0;
        if (
          gap > sp.h * 0.35 &&
          !CJK_RE.test(text[text.length - 1]) &&
          !CJK_RE.test(part[0])
        ) {
          text = `${text} ${part}`;
        } else {
          text = joinTextSmart(text, part);
        }
      }
      prevEndX = sp.vx + Math.max(sp.w, part.length * sp.h * 0.45);
    }
    const avgH =
      curLineSpans.reduce((s, p) => s + p.h, 0) / curLineSpans.length;
    if (text.trim()) {
      lines.push({
        vy: curLineY,
        minX: curLineSpans[0].vx,
        avgH,
        text: text.trim(),
      });
    }
    curLineSpans = [];
  };

  for (const sp of sorted) {
    const tol = Math.max(2, Math.min(curLineH, sp.h) * 0.45);
    if (curLineSpans.length > 0 && Math.abs(sp.vy - curLineY) > tol) {
      flushLine();
      curLineY = sp.vy;
      curLineH = sp.h;
    }
    curLineSpans.push(sp);
  }
  flushLine();

  if (lines.length === 0) return [];

  const sortedH = lines.map((l) => l.avgH).sort((a, b) => a - b);
  const medianH = sortedH[Math.floor(sortedH.length / 2)] || 12;

  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i - 1].avgH >= medianH * 1.25 || lines[i].avgH >= medianH * 1.25) {
      continue;
    }
    const g = lines[i].vy - lines[i - 1].vy;
    if (g > 0 && g < medianH * 4) gaps.push(g);
  }
  gaps.sort((a, b) => a - b);
  const baseLineGap =
    gaps.length > 0 ? gaps[Math.floor(gaps.length * 0.35)] : medianH * 1.35;

  const sortedX = lines.map((l) => l.minX).sort((a, b) => a - b);
  const baseLeftX = sortedX[Math.floor(sortedX.length * 0.2)] ?? 0;

  const blocks: ReflowBlock[] = [];
  let curPara = "";
  let prevLine: VisualLine | null = null;

  const flushPara = () => {
    const cleaned = curPara.trim();
    if (cleaned) {
      blocks.push({ kind: "paragraph", text: cleaned });
    }
    curPara = "";
  };

  for (const line of lines) {
    const isHeading =
      line.avgH >= medianH * 1.28 &&
      line.text.length <= 80 &&
      !/[。！？.!?]$/.test(line.text);

    if (isHeading) {
      flushPara();
      blocks.push({ kind: "heading", text: line.text });
      prevLine = line;
      continue;
    }

    if (prevLine) {
      const gap = line.vy - prevLine.vy;
      const largeGap = gap > Math.max(baseLineGap * 1.4, medianH * 1.75);
      const indented = line.minX - baseLeftX > medianH * 1.2;
      const prevEndedSentence = /[。！？.!?…」”"：:]$/.test(prevLine.text);
      const bulletStart = /^(?:[•●▪▸\-*]|\d+[.)、]|\(\d+\)|[一二三四五六七八九十]+[、.])\s*/.test(
        line.text
      );

      if (largeGap || bulletStart || (indented && prevEndedSentence)) {
        flushPara();
      }
    }

    curPara = joinTextSmart(curPara, line.text);
    prevLine = line;
  }
  flushPara();

  return blocks;
}

/**
 * Reconstructs readable reflowed paragraphs & headings from raw PDF.js getTextContent() items.
 * Accepts an optional `viewportTransform` (from `pageProxy.getViewport({ scale: 1 }).transform`)
 * to normalize rotated pages (/Rotate 90/180/270) into upright top-down coordinates, and
 * detects gutter-separated 2-column academic layouts before merging lines.
 */
export function buildReflowParagraphsFromPdfItems(
  items: PdfRawTextItem[],
  viewportTransform?: number[]
): ReflowBlock[] {
  const hasVp = Array.isArray(viewportTransform) && viewportTransform.length >= 6;
  const va = hasVp ? viewportTransform[0] : 1;
  const vb = hasVp ? viewportTransform[1] : 0;
  const vc = hasVp ? viewportTransform[2] : 0;
  const vd = hasVp ? viewportTransform[3] : -1;
  const ve = hasVp ? viewportTransform[4] : 0;
  const vf = hasVp ? viewportTransform[5] : 0;

  const spans: PositionedSpan[] = [];
  for (const item of items) {
    if (typeof item.str !== "string") continue;
    const cleaned = item.str.replace(/\u0000/g, "");
    if (!cleaned.trim()) continue;
    const tr = Array.isArray(item.transform) ? item.transform : [12, 0, 0, 12, 0, 0];
    const tx = Number.isFinite(tr[4]) ? tr[4] : 0;
    const ty = Number.isFinite(tr[5]) ? tr[5] : 0;
    const vx = va * tx + vc * ty + ve;
    const vy = vb * tx + vd * ty + vf;

    const rawFontSize =
      Math.abs(item.height || 0) ||
      Math.hypot(tr[2] || 0, tr[3] || 0) ||
      Math.hypot(tr[0] || 0, tr[1] || 0) ||
      12;
    const vpScale = Math.hypot(va, vb) || 1;
    const fontSize = Math.max(6, rawFontSize * vpScale);
    const rawW =
      typeof item.width === "number" && Number.isFinite(item.width)
        ? Math.abs(item.width) * vpScale
        : 0;

    spans.push({
      str: cleaned,
      vx,
      vy,
      h: fontSize,
      w: rawW,
    });
  }

  if (spans.length === 0) return [];

  // Detect gutter-separated two-column layout (common in academic PDFs)
  if (spans.length >= 12) {
    let minX = Infinity;
    let maxX = -Infinity;
    for (const sp of spans) {
      if (sp.vx < minX) minX = sp.vx;
      const endX = sp.vx + Math.max(sp.w, sp.str.trim().length * sp.h * 0.45);
      if (endX > maxX) maxX = endX;
    }
    const pageW = maxX - minX;
    if (pageW > 180) {
      const gutterW = Math.max(10, pageW * 0.025);
      let bestGutterX: number | null = null;
      let bestScore = -1;

      for (let step = 0; step <= 16; step++) {
        const gx = minX + pageW * (0.4 + (step / 16) * 0.2);
        let leftCnt = 0;
        let rightCnt = 0;
        let crossCnt = 0;
        let leftMinY = Infinity;
        let leftMaxY = -Infinity;
        let rightMinY = Infinity;
        let rightMaxY = -Infinity;

        for (const sp of spans) {
          const endX = sp.vx + Math.max(sp.w, sp.str.trim().length * sp.h * 0.45);
          if (endX <= gx) {
            leftCnt++;
            if (sp.vy < leftMinY) leftMinY = sp.vy;
            if (sp.vy > leftMaxY) leftMaxY = sp.vy;
          } else if (sp.vx >= gx + gutterW) {
            rightCnt++;
            if (sp.vy < rightMinY) rightMinY = sp.vy;
            if (sp.vy > rightMaxY) rightMaxY = sp.vy;
          } else {
            crossCnt++;
          }
        }

        if (leftCnt >= 5 && rightCnt >= 5 && crossCnt <= Math.max(2, spans.length * 0.08)) {
          const overlapStart = Math.max(leftMinY, rightMinY);
          const overlapEnd = Math.min(leftMaxY, rightMaxY);
          const unionSpan = Math.max(1, Math.max(leftMaxY, rightMaxY) - Math.min(leftMinY, rightMinY));
          const overlapRatio = Math.max(0, overlapEnd - overlapStart) / unionSpan;
          if (overlapRatio >= 0.45) {
            const score = Math.min(leftCnt, rightCnt) - crossCnt * 3;
            if (score > bestScore) {
              bestScore = score;
              bestGutterX = gx;
            }
          }
        }
      }

      if (bestGutterX !== null) {
        const gx = bestGutterX;
        const leftCol: PositionedSpan[] = [];
        const rightCol: PositionedSpan[] = [];
        const crossing: PositionedSpan[] = [];
        for (const sp of spans) {
          const endX = sp.vx + Math.max(sp.w, sp.str.trim().length * sp.h * 0.45);
          if (endX <= gx) leftCol.push(sp);
          else if (sp.vx >= gx + gutterW) rightCol.push(sp);
          else crossing.push(sp);
        }
        const colTopY = Math.min(
          ...leftCol.map((s) => s.vy),
          ...rightCol.map((s) => s.vy)
        );
        const colBottomY = Math.max(
          ...leftCol.map((s) => s.vy),
          ...rightCol.map((s) => s.vy)
        );
        const headerSpans = crossing.filter((s) => s.vy <= colTopY + s.h * 1.5);
        const footerSpans = crossing.filter((s) => s.vy >= colBottomY - s.h * 1.5);
        const midCrossing = crossing.filter(
          (s) => !headerSpans.includes(s) && !footerSpans.includes(s)
        );
        for (const s of midCrossing) {
          if (s.vx < gx) leftCol.push(s);
          else rightCol.push(s);
        }

        return [
          ...buildBlocksForColumn(headerSpans),
          ...buildBlocksForColumn(leftCol),
          ...buildBlocksForColumn(rightCol),
          ...buildBlocksForColumn(footerSpans),
        ];
      }
    }
  }

  return buildBlocksForColumn(spans);
}

/**
 * Reconstructs clean paragraphs from plain OCR text (e.g. Tesseract output).
 */
export function buildReflowParagraphsFromPlainText(text: string): ReflowBlock[] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return [];

  const rawChunks = normalized.split(/\n{2,}/);
  const blocks: ReflowBlock[] = [];
  for (const chunk of rawChunks) {
    const subLines = chunk
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (subLines.length === 0) continue;

    let acc = "";
    for (const line of subLines) {
      if (
        acc &&
        (/^[第][\d零〇一二三四五六七八九十百千]+[章节回卷]/.test(line) ||
          /^(?:[•●▪\-*]|\d+[.)、])\s+/.test(line))
      ) {
        blocks.push({ kind: "paragraph", text: acc });
        acc = line;
      } else {
        acc = joinTextSmart(acc, line);
      }
    }
    if (acc) {
      const isShortTitle =
        subLines.length === 1 &&
        acc.length <= 40 &&
        /^(?:第[\d零〇一二三四五六七八九十百千]+[章节回卷]|Chapter\s+\d+|Part\s+\d+)/i.test(
          acc
        );
      blocks.push({ kind: isShortTitle ? "heading" : "paragraph", text: acc });
    }
  }
  return blocks;
}
