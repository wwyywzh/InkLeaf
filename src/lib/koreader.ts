import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Book, BookFormat, ReadingAnchor, ReadingProgress } from "./types";

/**
 * Exact 12 byte offsets sampled by KOReader's `util.partialMD5` (frontend/util.lua):
 * `for i = -1, 10 do f:seek("set", bit.lshift(1024, 2 * i)) ... end`
 * In LuaJIT, `bit.lshift(1024, -2)` masks the shift count to low 5 bits (`30`),
 * overflowing 32-bit int to `0`. So the offsets are 0, 1 KiB, 4 KiB, 16 KiB, ..., 1 GiB.
 */
export const KOREADER_PARTIAL_MD5_OFFSETS = [
  0,
  1024,
  4096,
  16384,
  65536,
  262144,
  1048576,
  4194304,
  16777216,
  67108864,
  268435456,
  1073741824,
] as const;

const SAMPLE_SIZE = 1024;

export function md5Hex(input: string | Buffer): string {
  return crypto.createHash("md5").update(input).digest("hex").toLowerCase();
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Computes KOReader's exact `util.partialMD5` digest from a Buffer.
 */
export function computeKoreaderPartialMd5FromBuffer(buffer: Buffer): string {
  const hash = crypto.createHash("md5");
  const len = buffer.length;
  for (const offset of KOREADER_PARTIAL_MD5_OFFSETS) {
    if (offset >= len) break;
    const end = Math.min(len, offset + SAMPLE_SIZE);
    hash.update(buffer.subarray(offset, end));
  }
  return hash.digest("hex").toLowerCase();
}

/**
 * Computes KOReader's exact `util.partialMD5` digest from a file on disk
 * (reads at most 12 KiB regardless of file size).
 */
export function computeKoreaderPartialMd5FromFile(filePath: string): string {
  const hash = crypto.createHash("md5");
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const fd = fs.openSync(filePath, "r");
  try {
    const chunk = Buffer.allocUnsafe(SAMPLE_SIZE);
    for (const offset of KOREADER_PARTIAL_MD5_OFFSETS) {
      if (offset >= fileSize) break;
      const bytesRead = fs.readSync(fd, chunk, 0, SAMPLE_SIZE, offset);
      if (bytesRead <= 0) break;
      hash.update(chunk.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex").toLowerCase();
}

/**
 * Computes KOReader's "Filename" matching mode digest: MD5 of the UTF-8 basename.
 */
export function computeKoreaderFilenameMd5(filename: string): string {
  return md5Hex(path.basename(filename));
}

export function sanitizeBookFilenamePart(value: string): string {
  return value
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Candidate filenames a user might have saved on their Kindle/KOReader device
 * when downloading from InkLeaf Web or OPDS.
 */
export function getBookCandidateFilenameHashes(book: {
  title: string;
  author: string;
  file_path: string;
}): string[] {
  const base = path.basename(book.file_path);
  const ext = path.extname(base).toLowerCase() || ".epub";
  const cleanTitle = sanitizeBookFilenamePart(book.title).slice(0, 80);
  const cleanAuthor =
    book.author && book.author !== "未知作者"
      ? sanitizeBookFilenamePart(book.author).slice(0, 40)
      : "";

  const names = new Set<string>([base]);
  if (cleanTitle) {
    names.add(`${cleanTitle}${ext}`);
    if (cleanAuthor) {
      names.add(`${cleanTitle} - ${cleanAuthor}${ext}`);
      names.add(`${cleanAuthor} - ${cleanTitle}${ext}`);
    }
  }
  return Array.from(names).map((n) => md5Hex(n));
}

export function clampPercentage01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  // Tolerate clients mistakenly sending 0..100? Official KOReader always sends 0..1.
  const normalized = value > 1 && value <= 100 ? value / 100 : value;
  return Math.max(0, Math.min(1, normalized));
}

export function parseKoreaderProgressToWeb(params: {
  progress: string;
  percentage01: number;
  format: BookFormat;
  device?: string;
}): {
  cfi: string;
  percentage100: number;
  chapterTitle: string;
  spineIndex: number;
  anchor: ReadingAnchor;
} {
  const pct01 = clampPercentage01(params.percentage01);
  const percentage100 = Math.round(pct01 * 1000) / 10;
  const rawProgress = (params.progress || "").trim();
  const devicePrefix = params.device?.trim()
    ? `${params.device.trim()}`
    : "KOReader";

  if (params.format === "pdf") {
    // KOReader sends integer page number string for PDF/DjVu (e.g. "42")
    const pageMatch = rawProgress.match(/^(\d+)/);
    const parsedPage = pageMatch ? Math.max(1, Number(pageMatch[1])) : 1;
    const cfi = `pdf:page:${parsedPage}`;
    return {
      cfi,
      percentage100,
      chapterTitle: `${devicePrefix} · 第 ${parsedPage} 页`,
      spineIndex: Math.max(0, parsedPage - 1),
      anchor: {
        version: 1,
        format: "pdf",
        cfi,
        page: parsedPage,
        spineIndex: Math.max(0, parsedPage - 1),
        totalProgression: Math.round(pct01 * 10000) / 10000,
      },
    };
  }

  // EPUB / reflowable: KOReader crengine XPointer looks like:
  // /body/DocFragment[5]/body/div[1]/p[12]/text().0
  let spineIndex = 0;
  let blockIndex: number | undefined;
  const fragMatch = rawProgress.match(/DocFragment\[(\d+)\]/i);
  if (fragMatch?.[1]) {
    const n = Number(fragMatch[1]);
    if (Number.isFinite(n) && n >= 1) {
      spineIndex = n - 1;
    }
  }
  const pMatch = rawProgress.match(/\/p\[(\d+)\]/i);
  if (pMatch?.[1]) {
    const pIdx = Number(pMatch[1]);
    if (Number.isFinite(pIdx) && pIdx >= 1) {
      blockIndex = pIdx - 1;
    }
  }

  const anchor: ReadingAnchor = {
    version: 1,
    format: "epub",
    ...(fragMatch ? { spineIndex } : {}),
    ...(blockIndex !== undefined ? { blockIndex } : {}),
    totalProgression: Math.round(pct01 * 10000) / 10000,
  };

  return {
    // Empty CFI tells EpubReader to restore via redundant anchor (spineIndex/blockIndex/totalProgression)
    cfi: "",
    percentage100,
    chapterTitle: `${devicePrefix} · ${Math.round(percentage100)}%`,
    spineIndex,
    anchor,
  };
}

export function formatWebProgressForKoreader(params: {
  book: Book;
  progress: ReadingProgress;
  lastKoreaderProgress?: string;
  lastKoreaderPct01?: number;
}): {
  progress: string;
  percentage: number;
} {
  const { book, progress, lastKoreaderProgress, lastKoreaderPct01 } = params;
  const pct01 = Math.max(0, Math.min(1, Number(progress.percentage || 0) / 100));
  const isPdf =
    book.format === "pdf" || book.file_path.toLowerCase().endsWith(".pdf");

  if (isPdf) {
    let page = progress.anchor?.page;
    if (!page && progress.cfi) {
      const m = progress.cfi.match(/pdf:page:(\d+)/i);
      if (m?.[1]) page = Number(m[1]);
    }
    if (!page || !Number.isFinite(page) || page < 1) {
      page = Math.max(1, (progress.spine_index || 0) + 1);
    }
    return {
      progress: String(Math.floor(page)),
      percentage: Math.round(pct01 * 1_000_000) / 1_000_000,
    };
  }

  // EPUB: preserve native KOReader XPointer if it matches the same chapter & progression closely
  const docFragIndex = Math.max(
    1,
    (progress.anchor?.spineIndex ?? progress.spine_index ?? 0) + 1
  );
  if (
    lastKoreaderProgress &&
    lastKoreaderProgress.includes(`DocFragment[${docFragIndex}]`) &&
    typeof lastKoreaderPct01 === "number" &&
    Math.abs(lastKoreaderPct01 - pct01) < 0.005
  ) {
    return {
      progress: lastKoreaderProgress,
      percentage: Math.round(pct01 * 1_000_000) / 1_000_000,
    };
  }

  const blockIndex = progress.anchor?.blockIndex;
  const xpointer =
    typeof blockIndex === "number" && Number.isFinite(blockIndex) && blockIndex >= 0
      ? `/body/DocFragment[${docFragIndex}]/body/p[${Math.floor(blockIndex) + 1}]`
      : `/body/DocFragment[${docFragIndex}]/body`;

  return {
    progress: xpointer,
    percentage: Math.round(pct01 * 1_000_000) / 1_000_000,
  };
}
