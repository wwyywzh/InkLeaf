import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./db";
import type { SynthesizedAudio } from "./deepgram-tts";
import type { TtsWordBoundary } from "./types";

export const TTS_CACHE_DIR = path.join(DATA_DIR, "tts-cache");
const MAX_MEM_ENTRIES = 80;
const MAX_DISK_FILES = 300;
const MAX_DISK_BYTES = 100 * 1024 * 1024; // 100 MB cap
const PRUNE_EVERY_N_WRITES = 20;
const STALE_TMP_MS = 5 * 60 * 1000;
const MAGIC_V1 = Buffer.from("INKTTS01", "ascii"); // 8 bytes
const MAGIC_V2 = Buffer.from("INKTTS02", "ascii"); // 8 bytes (includes optional WordBoundary JSON)

export interface CachedTtsAudio extends SynthesizedAudio {
  mime: string;
  timings?: TtsWordBoundary[];
}

declare global {
  // eslint-disable-next-line no-var
  var __ttsAudioMemCache: Map<string, CachedTtsAudio> | undefined;
  // eslint-disable-next-line no-var
  var __ttsCacheWriteCount: number | undefined;
}

function getMemCache(): Map<string, CachedTtsAudio> {
  if (!global.__ttsAudioMemCache) {
    global.__ttsAudioMemCache = new Map();
  }
  return global.__ttsAudioMemCache;
}

function ensureCacheDir() {
  fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
}

function safeKeyToPath(cacheKey: string): string | null {
  if (!/^[a-f0-9]{16,64}$/i.test(cacheKey)) return null;
  return path.join(TTS_CACHE_DIR, `${cacheKey.toLowerCase()}.bin`);
}

const MAX_TIMINGS_BYTES = 256 * 1024;

function encodeEnvelope(entry: CachedTtsAudio): Buffer {
  const mimeBuf = Buffer.from((entry.mime || "audio/mpeg").slice(0, 64), "ascii");
  let timingsBuf: Buffer = Buffer.alloc(0);
  if (Array.isArray(entry.timings) && entry.timings.length > 0) {
    const candidate = Buffer.from(
      JSON.stringify(
        entry.timings
          .slice(0, 300)
          .map((t) => [t.offsetMs, t.durationMs, t.text])
      ),
      "utf8"
    );
    if (candidate.length <= MAX_TIMINGS_BYTES) {
      timingsBuf = candidate;
    }
  }

  const header = Buffer.allocUnsafe(
    8 + 8 + 1 + mimeBuf.length + 4 + timingsBuf.length
  );
  MAGIC_V2.copy(header, 0);
  header.writeDoubleBE(entry.appliedRate, 8);
  header.writeUInt8(mimeBuf.length, 16);
  mimeBuf.copy(header, 17);
  const timingsLenOffset = 17 + mimeBuf.length;
  header.writeUInt32BE(timingsBuf.length, timingsLenOffset);
  if (timingsBuf.length > 0) {
    timingsBuf.copy(header, timingsLenOffset + 4);
  }
  return Buffer.concat([header, entry.buffer]);
}

function decodeEnvelope(raw: Buffer): CachedTtsAudio | null {
  if (raw.length < 18) return null;
  const magic = raw.subarray(0, 8);
  const isV1 = magic.equals(MAGIC_V1);
  const isV2 = magic.equals(MAGIC_V2);
  if (!isV1 && !isV2) return null;

  const appliedRate = raw.readDoubleBE(8);
  const mimeLen = raw.readUInt8(16);
  if (mimeLen === 0 || 17 + mimeLen >= raw.length) return null;
  const mime = raw.subarray(17, 17 + mimeLen).toString("ascii");
  if (!Number.isFinite(appliedRate) || appliedRate <= 0) return null;

  if (isV1) {
    const buffer = raw.subarray(17 + mimeLen);
    if (buffer.length === 0) return null;
    return { buffer, appliedRate, mime };
  }

  const timingsLenOffset = 17 + mimeLen;
  if (timingsLenOffset + 4 >= raw.length) return null;
  const timingsLen = raw.readUInt32BE(timingsLenOffset);
  const audioOffset = timingsLenOffset + 4 + timingsLen;
  if (audioOffset >= raw.length || timingsLen > MAX_TIMINGS_BYTES) return null;

  let timings: TtsWordBoundary[] | undefined;
  if (timingsLen > 0) {
    try {
      const parsed = JSON.parse(
        raw.subarray(timingsLenOffset + 4, audioOffset).toString("utf8")
      );
      if (Array.isArray(parsed)) {
        timings = parsed
          .filter(
            (item): item is [number, number, string] =>
              Array.isArray(item) &&
              item.length >= 3 &&
              typeof item[0] === "number" &&
              Number.isFinite(item[0]) &&
              item[0] >= 0 &&
              typeof item[1] === "number" &&
              Number.isFinite(item[1]) &&
              item[1] >= 0 &&
              typeof item[2] === "string" &&
              item[2].length > 0
          )
          .map(([offsetMs, durationMs, text]) => ({
            offsetMs,
            durationMs,
            text,
          }));
      }
    } catch {
      // ignore corrupted timings metadata, audio is still usable
    }
  }

  const buffer = raw.subarray(audioOffset);
  if (buffer.length === 0) return null;
  return { buffer, appliedRate, mime, ...(timings?.length ? { timings } : {}) };
}

function setMemCache(key: string, entry: CachedTtsAudio) {
  const cache = getMemCache();
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_MEM_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, entry);
}

function pruneDiskCacheAsync() {
  void (async () => {
    try {
      const names = await fs.promises.readdir(TTS_CACHE_DIR).catch(() => []);
      if (names.length === 0) return;

      const now = Date.now();
      const entries: Array<{ file: string; size: number; mtimeMs: number }> = [];
      let totalBytes = 0;

      for (const name of names) {
        const full = path.join(TTS_CACHE_DIR, name);
        try {
          const st = await fs.promises.stat(full);
          if (name.endsWith(".tmp")) {
            if (now - st.mtimeMs > STALE_TMP_MS) {
              await fs.promises.unlink(full).catch(() => {});
            }
            continue;
          }
          if (!name.endsWith(".bin")) continue;
          entries.push({ file: full, size: st.size, mtimeMs: st.mtimeMs });
          totalBytes += st.size;
        } catch {
          // ignore concurrent unlink
        }
      }

      if (entries.length <= MAX_DISK_FILES && totalBytes <= MAX_DISK_BYTES) {
        return;
      }

      entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
      let count = entries.length;
      for (const item of entries) {
        if (count <= MAX_DISK_FILES && totalBytes <= MAX_DISK_BYTES) break;
        try {
          await fs.promises.unlink(item.file);
          count--;
          totalBytes -= item.size;
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore pruning errors
    }
  })();
}

export function getTtsCachedAudio(
  cacheKey: string
): { entry: CachedTtsAudio; tier: "HIT-MEM" | "HIT-DISK" } | null {
  const mem = getMemCache();
  const inMem = mem.get(cacheKey);
  if (inMem) {
    mem.delete(cacheKey);
    mem.set(cacheKey, inMem);
    return { entry: inMem, tier: "HIT-MEM" };
  }

  const filePath = safeKeyToPath(cacheKey);
  if (!filePath || !fs.existsSync(filePath)) return null;

  try {
    const raw = fs.readFileSync(filePath);
    const decoded = decodeEnvelope(raw);
    if (!decoded) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // ignore
      }
      return null;
    }
    // Touch mtime for disk LRU tracking (non-fatal if raced with clearTtsCache)
    try {
      const now = new Date();
      fs.utimesSync(filePath, now, now);
    } catch {
      // ignore utimes race
    }
    setMemCache(cacheKey, decoded);
    return { entry: decoded, tier: "HIT-DISK" };
  } catch {
    return null;
  }
}

export function setTtsCachedAudio(cacheKey: string, entry: CachedTtsAudio): void {
  setMemCache(cacheKey, entry);
  const filePath = safeKeyToPath(cacheKey);
  if (!filePath) return;

  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    ensureCacheDir();
    fs.writeFileSync(tmpPath, encodeEnvelope(entry));
    fs.renameSync(tmpPath, filePath);
    global.__ttsCacheWriteCount = (global.__ttsCacheWriteCount ?? 0) + 1;
    if (global.__ttsCacheWriteCount % PRUNE_EVERY_N_WRITES === 0) {
      pruneDiskCacheAsync();
    }
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

export function getTtsCacheStats(): {
  files: number;
  totalBytes: number;
  memoryEntries: number;
} {
  const memoryEntries = getMemCache().size;
  let files = 0;
  let totalBytes = 0;
  try {
    if (fs.existsSync(TTS_CACHE_DIR)) {
      for (const name of fs.readdirSync(TTS_CACHE_DIR)) {
        if (!name.endsWith(".bin")) continue;
        try {
          const st = fs.statSync(path.join(TTS_CACHE_DIR, name));
          files++;
          totalBytes += st.size;
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  return { files, totalBytes, memoryEntries };
}

export function clearTtsCache(): { removedFiles: number; freedBytes: number } {
  getMemCache().clear();
  let removedFiles = 0;
  let freedBytes = 0;
  try {
    if (fs.existsSync(TTS_CACHE_DIR)) {
      for (const name of fs.readdirSync(TTS_CACHE_DIR)) {
        if (!name.endsWith(".bin") && !name.endsWith(".tmp")) continue;
        const full = path.join(TTS_CACHE_DIR, name);
        try {
          const st = fs.statSync(full);
          fs.unlinkSync(full);
          if (name.endsWith(".bin")) {
            removedFiles++;
            freedBytes += st.size;
          }
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  return { removedFiles, freedBytes };
}
