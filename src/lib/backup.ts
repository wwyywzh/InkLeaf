import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import {
  BOOKS_DIR,
  COVERS_DIR,
  FONTS_DIR,
  getAiSettings,
  getDb,
  getKoreaderSettings,
  getMcpSettings,
  getReaderSettings,
  getTtsSettings,
  listOpdsSources,
  saveAiSettings,
  saveKoreaderSettings,
  saveMcpSettings,
  saveReaderSettings,
  saveTtsSettings,
  sanitizeBookTtsPreferences,
} from "./db";
import { hasValidFontMagic } from "./fonts";
import { isSafeRegexPattern } from "./regex-safety";
import { sanitizePdfBookPreferences } from "./pdf-enhancements";
import { sanitizeDateKey } from "./reading-stats";
import { sanitizePronunciationRules } from "./tts-preprocess";
import {
  VALID_CJK_FONT_IDS,
  VALID_MONO_FONT_IDS,
  VALID_SANS_FONT_IDS,
  VALID_SERIF_FONT_IDS,
} from "./reader-fonts";
import type { BackupRestoreReport, TtsProvider } from "./types";

export class BackupValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupValidationError";
  }
}

const VALID_PROVIDERS = new Set<TtsProvider>([
  "edge",
  "openai",
  "deepgram",
  "browser",
]);
const VALID_THEMES = new Set(["light", "sepia", "dark"]);
const VALID_FLOWS = new Set(["paginated", "scrolled"]);
const VALID_FONTS = new Set(["system", "serif", "sans", "custom"]);
const VALID_ALIGNS = new Set(["left", "justify"]);
const VALID_SPREADS = new Set(["auto", "none"]);
const VALID_WEIGHTS = new Set([300, 400, 500, 600]);
const VALID_FOOTER_MODES = new Set([
  "chapter",
  "percentage",
  "pages",
  "time",
  "hidden",
]);
const VALID_TAP_ZONES = new Set([
  "standard",
  "both-next",
  "inverted",
  "menu-only",
]);
const VALID_SWIPE_SENSITIVITIES = new Set(["sensitive", "normal", "firm"]);
const VALID_CHINESE_CONVERSIONS = new Set(["none", "t2s", "s2t"]);
const VALID_BOOK_EXTS = new Set([".epub", ".pdf"]);
const VALID_COVER_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);
const VALID_FONT_EXTS = new Set([".woff2", ".woff", ".ttf", ".otf"]);
const MAX_SINGLE_BOOK_BYTES = 250 * 1024 * 1024;
const MAX_SINGLE_ASSET_BYTES = 30 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1 * 1024 * 1024;
const MAX_METADATA_JSON_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 10_000;
export const MAX_TOTAL_RESTORE_BYTES = 600 * 1024 * 1024;

function clampNum(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return Math.max(min, Math.min(max, v));
}

function sanitizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.length > 500) return undefined;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

function sanitizeSafeFileName(
  raw: unknown,
  allowedExts: Set<string>,
  allowUnicode = false
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("\0")) {
    return null;
  }
  const base = path.basename(trimmed);
  if (!base || base === "." || base === ".." || base.includes("..")) return null;
  if (base.length > 180) return null;
  const ext = path.extname(base).toLowerCase();
  if (!allowedExts.has(ext)) return null;
  const pattern = allowUnicode ? /^[\p{L}\p{N}._-]+$/u : /^[a-zA-Z0-9._-]+$/;
  if (!pattern.test(base)) return null;
  return base;
}

function resolveInsideDir(rootDir: string, fileName: string): string | null {
  const root = path.resolve(rootDir);
  const resolved = path.resolve(root, fileName);
  if (!resolved.startsWith(`${root}${path.sep}`)) return null;
  return resolved;
}

function getRawDbSettingJson(key: string): Record<string, unknown> | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT value FROM settings WHERE key = ?`)
    .get(key) as { value: string } | undefined;
  if (!row?.value) return null;
  try {
    const parsed = JSON.parse(row.value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed json
  }
  return null;
}

/**
 * Decompresses a ZIP entry via streaming while strictly enforcing both
 * per-entry and cumulative restore byte budgets to prevent Zip Bomb OOM.
 */
async function readZipEntryBounded(
  entry: JSZip.JSZipObject,
  maxEntryBytes: number,
  budget: { remaining: number }
): Promise<Buffer> {
  const metaSize = (entry as unknown as { _data?: { uncompressedSize?: number } })
    ._data?.uncompressedSize;
  if (
    typeof metaSize === "number" &&
    Number.isFinite(metaSize) &&
    metaSize > 0
  ) {
    if (metaSize > maxEntryBytes) {
      throw new BackupValidationError("备份包内单个文件体积超出安全上限");
    }
    if (metaSize > budget.remaining) {
      throw new BackupValidationError("备份包解压总体积超出安全上限");
    }
  }

  return new Promise<Buffer>((resolve, reject) => {
    const stream = entry.nodeStream("nodebuffer");
    const chunks: Buffer[] = [];
    let entryBytes = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      try {
        (stream as unknown as { destroy?: () => void }).destroy?.();
      } catch {
        // ignore
      }
      reject(err);
    };

    stream.on("data", (chunk: Buffer | Uint8Array) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      entryBytes += buf.length;
      budget.remaining -= buf.length;
      if (entryBytes > maxEntryBytes) {
        fail(new BackupValidationError("备份包内单个文件解压体积超出安全上限"));
        return;
      }
      if (budget.remaining < 0) {
        fail(new BackupValidationError("备份包解压总体积超出安全上限"));
        return;
      }
      chunks.push(buf);
    });

    stream.on("error", () => {
      fail(new BackupValidationError("备份包内文件解压失败或已损坏"));
    });

    stream.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, entryBytes));
    });
  });
}

function sanitizeReaderForImport(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  if (typeof obj.theme === "string" && VALID_THEMES.has(obj.theme)) {
    out.theme = obj.theme;
  }
  if (typeof obj.flow === "string" && VALID_FLOWS.has(obj.flow)) {
    out.flow = obj.flow;
  }
  if (typeof obj.fontFamily === "string" && VALID_FONTS.has(obj.fontFamily)) {
    out.fontFamily = obj.fontFamily;
  }
  if (typeof obj.customFont === "string" && obj.customFont.length <= 160) {
    out.customFont = obj.customFont;
  }
  if (typeof obj.cjkFont === "string" && VALID_CJK_FONT_IDS.has(obj.cjkFont)) {
    out.cjkFont = obj.cjkFont;
  }
  if (typeof obj.serifFont === "string" && VALID_SERIF_FONT_IDS.has(obj.serifFont)) {
    out.serifFont = obj.serifFont;
  }
  if (typeof obj.sansFont === "string" && VALID_SANS_FONT_IDS.has(obj.sansFont)) {
    out.sansFont = obj.sansFont;
  }
  if (typeof obj.monoFont === "string" && VALID_MONO_FONT_IDS.has(obj.monoFont)) {
    out.monoFont = obj.monoFont;
  }
  if (typeof obj.fontWeight === "number" && VALID_WEIGHTS.has(obj.fontWeight)) {
    out.fontWeight = obj.fontWeight;
  }
  const pSpacing = clampNum(obj.paragraphSpacing, 0.3, 1.5);
  if (pSpacing !== undefined) out.paragraphSpacing = Math.round(pSpacing * 100) / 100;
  if (obj.textIndent === 0 || obj.textIndent === 2) out.textIndent = obj.textIndent;
  if (typeof obj.textAlign === "string" && VALID_ALIGNS.has(obj.textAlign)) {
    out.textAlign = obj.textAlign;
  }
  if (typeof obj.overrideBookStyles === "boolean") {
    out.overrideBookStyles = obj.overrideBookStyles;
  }
  if (
    typeof obj.footerProgressMode === "string" &&
    VALID_FOOTER_MODES.has(obj.footerProgressMode)
  ) {
    out.footerProgressMode = obj.footerProgressMode;
  }
  const brightness = clampNum(obj.brightness, 40, 100);
  if (brightness !== undefined) out.brightness = Math.round(brightness);
  const warmth = clampNum(obj.warmth, 0, 60);
  if (warmth !== undefined) out.warmth = Math.round(warmth);
  if (typeof obj.keepScreenAwake === "boolean") {
    out.keepScreenAwake = obj.keepScreenAwake;
  }
  if (
    typeof obj.chineseConversion === "string" &&
    VALID_CHINESE_CONVERSIONS.has(obj.chineseConversion)
  ) {
    out.chineseConversion = obj.chineseConversion;
  }
  if (typeof obj.codeHighlight === "boolean") out.codeHighlight = obj.codeHighlight;
  if (typeof obj.customCssEnabled === "boolean") {
    out.customCssEnabled = obj.customCssEnabled;
  }
  if (typeof obj.customCss === "string") {
    out.customCss = obj.customCss.slice(0, 20000);
  }
  if (Array.isArray(obj.textFilterRules)) {
    const cleanRules: Array<{
      id: string;
      name: string;
      pattern: string;
      flags: string;
      mode: "hide-match" | "hide-paragraph";
      enabled: boolean;
    }> = [];
    for (const item of obj.textFilterRules.slice(0, 30)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const r = item as Record<string, unknown>;
      const pattern =
        typeof r.pattern === "string" ? r.pattern.trim().slice(0, 200) : "";
      if (!pattern || !isSafeRegexPattern(pattern)) continue;
      const rawFlags = typeof r.flags === "string" ? r.flags : "g";
      const safeFlags = Array.from(
        new Set(rawFlags.split("").filter((ch) => "gimsu".includes(ch)))
      ).join("");
      const flags = safeFlags.includes("g") ? safeFlags : `${safeFlags}g`;
      try {
        new RegExp(pattern, flags);
      } catch {
        continue;
      }
      cleanRules.push({
        id:
          typeof r.id === "string" && r.id.trim()
            ? r.id.trim().slice(0, 64)
            : `rule-${cleanRules.length + 1}`,
        name:
          typeof r.name === "string" && r.name.trim()
            ? r.name.trim().slice(0, 60)
            : pattern.slice(0, 24),
        pattern,
        flags,
        mode: r.mode === "hide-paragraph" ? "hide-paragraph" : "hide-match",
        enabled: r.enabled !== false,
      });
    }
    out.textFilterRules = cleanRules;
  }
  if (
    obj.mobileGestures &&
    typeof obj.mobileGestures === "object" &&
    !Array.isArray(obj.mobileGestures)
  ) {
    const mg = obj.mobileGestures as Record<string, unknown>;
    const cleanMg: Record<string, unknown> = {};
    if (typeof mg.tapZones === "string" && VALID_TAP_ZONES.has(mg.tapZones)) {
      cleanMg.tapZones = mg.tapZones;
    }
    if (typeof mg.swipeTurnPage === "boolean") {
      cleanMg.swipeTurnPage = mg.swipeTurnPage;
    }
    if (
      typeof mg.swipeSensitivity === "string" &&
      VALID_SWIPE_SENSITIVITIES.has(mg.swipeSensitivity)
    ) {
      cleanMg.swipeSensitivity = mg.swipeSensitivity;
    }
    if (typeof mg.edgeBrightnessDrag === "boolean") {
      cleanMg.edgeBrightnessDrag = mg.edgeBrightnessDrag;
    }
    if (Object.keys(cleanMg).length > 0) out.mobileGestures = cleanMg;
  }

  const sanitizeLayout = (src: unknown) => {
    if (!src || typeof src !== "object" || Array.isArray(src)) return undefined;
    const l = src as Record<string, unknown>;
    const res: Record<string, unknown> = {};
    const fsVal = clampNum(l.fontSize, 14, 28);
    if (fsVal !== undefined) res.fontSize = Math.round(fsVal);
    const lhVal = clampNum(l.lineHeight, 1.4, 2.2);
    if (lhVal !== undefined) res.lineHeight = Math.round(lhVal * 100) / 100;
    const mhVal = clampNum(l.marginHorizontal, 0, 400);
    if (mhVal !== undefined) res.marginHorizontal = Math.round(mhVal);
    const mvVal = clampNum(l.marginVertical, 0, 120);
    if (mvVal !== undefined) res.marginVertical = Math.round(mvVal);
    if (typeof l.spread === "string" && VALID_SPREADS.has(l.spread)) {
      res.spread = l.spread;
    }
    return Object.keys(res).length > 0 ? res : undefined;
  };

  const topLayout = sanitizeLayout(obj);
  if (topLayout) Object.assign(out, topLayout);
  const mobileLayout = sanitizeLayout(obj.mobileLayout);
  if (mobileLayout) out.mobileLayout = mobileLayout;
  const desktopLayout = sanitizeLayout(obj.desktopLayout);
  if (desktopLayout) out.desktopLayout = desktopLayout;

  return out;
}

export function exportSettingsBackup(opts: { includeSecrets?: boolean } = {}) {
  const includeSecrets = Boolean(opts.includeSecrets);
  const db = getDb();
  const reader = getReaderSettings();
  const ai = getAiSettings();
  const tts = getTtsSettings();
  const koreader = getKoreaderSettings();
  const mcp = getMcpSettings();
  const opdsSources = listOpdsSources();
  const shelves = db
    .prepare(`SELECT id, name, description, sort_order FROM shelves ORDER BY sort_order ASC, name ASC`)
    .all();
  const tags = db.prepare(`SELECT id, name FROM tags ORDER BY name ASC`).all();

  // Only export secrets that were explicitly saved in SQLite settings,
  // never exfiltrate server deployment environment variables (OPENAI_API_KEY / DEEPGRAM_API_KEY).
  const rawAiDb = includeSecrets ? getRawDbSettingJson("ai_settings") : null;
  const rawTtsDb = includeSecrets ? getRawDbSettingJson("tts_settings") : null;
  const rawMcpDb = includeSecrets ? getRawDbSettingJson("mcp_settings") : null;
  const dbAiTopKey =
    typeof rawAiDb?.apiKey === "string" ? rawAiDb.apiKey : "";
  const dbProfileKeys = new Map<string, string>();
  if (Array.isArray(rawAiDb?.profiles)) {
    for (const p of rawAiDb.profiles) {
      if (
        p &&
        typeof p === "object" &&
        typeof (p as Record<string, unknown>).id === "string" &&
        typeof (p as Record<string, unknown>).apiKey === "string"
      ) {
        dbProfileKeys.set(
          String((p as Record<string, unknown>).id),
          String((p as Record<string, unknown>).apiKey)
        );
      }
    }
  }
  const dbTtsOpenAiKey =
    typeof rawTtsDb?.openaiApiKey === "string" ? rawTtsDb.openaiApiKey : "";
  const dbTtsDeepgramKey =
    typeof rawTtsDb?.deepgramApiKey === "string" ? rawTtsDb.deepgramApiKey : "";
  const dbMcpToken =
    typeof rawMcpDb?.token === "string" ? rawMcpDb.token : "";

  return {
    format: "inkleaf-settings-v1",
    exportedAt: new Date().toISOString(),
    includesSecrets: includeSecrets,
    reader,
    ai: {
      baseUrl: ai.baseUrl,
      apiKey: includeSecrets ? dbAiTopKey : "",
      model: ai.model,
      systemPrompt: ai.systemPrompt,
      spoilerGranularity: ai.spoilerGranularity,
      activeProfileId: ai.activeProfileId,
      profiles: ai.profiles.map((p) => ({
        id: p.id,
        name: p.name,
        baseUrl: p.baseUrl,
        model: p.model,
        apiKey: includeSecrets ? dbProfileKeys.get(p.id) || "" : "",
      })),
    },
    tts: {
      ...tts,
      openaiApiKey: includeSecrets ? dbTtsOpenAiKey : "",
      deepgramApiKey: includeSecrets ? dbTtsDeepgramKey : "",
    },
    koreader: {
      enabled: koreader.enabled,
      username: koreader.username,
      allowRegistration: koreader.allowRegistration,
    },
    mcp: {
      enabled: mcp.enabled,
      allowWrites: mcp.allowWrites,
      token: includeSecrets ? dbMcpToken : "",
    },
    opdsSources: opdsSources.map((s) => ({
      id: s.id,
      name: s.name,
      url: s.url,
      username: s.username,
      password: includeSecrets ? s.password : "",
    })),
    shelves,
    tags,
  };
}

export function importSettingsBackup(
  raw: unknown,
  opts: { skipShelvesAndTags?: boolean } = {}
): {
  restoredReader: boolean;
  restoredTts: boolean;
  restoredAi: boolean;
  restoredKoreader: boolean;
  restoredMcp: boolean;
  mergedShelves: number;
  mergedTags: number;
  mergedOpdsSources: number;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BackupValidationError("无效的设置备份 JSON 格式");
  }
  const obj = raw as Record<string, unknown>;
  if (
    obj.format !== undefined &&
    obj.format !== "inkleaf-settings-v1"
  ) {
    throw new BackupValidationError(`不支持的设置备份格式：${String(obj.format)}`);
  }

  let restoredReader = false;
  let restoredTts = false;
  let restoredAi = false;
  let restoredKoreader = false;
  let restoredMcp = false;

  if (obj.reader && typeof obj.reader === "object" && !Array.isArray(obj.reader)) {
    const clean = sanitizeReaderForImport(obj.reader);
    if (Object.keys(clean).length > 0) {
      saveReaderSettings(clean);
      restoredReader = true;
    }
  }

  if (obj.tts && typeof obj.tts === "object" && !Array.isArray(obj.tts)) {
    const t = obj.tts as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (typeof t.provider === "string" && VALID_PROVIDERS.has(t.provider as TtsProvider)) {
      patch.provider = t.provider;
    }
    if (typeof t.edgeVoice === "string") patch.edgeVoice = t.edgeVoice.slice(0, 120);
    const ttsOpenAiUrl = sanitizeHttpUrl(t.openaiBaseUrl);
    if (ttsOpenAiUrl !== undefined) patch.openaiBaseUrl = ttsOpenAiUrl;
    if (typeof t.openaiApiKey === "string" && t.openaiApiKey.trim()) {
      patch.openaiApiKey = t.openaiApiKey.trim();
    }
    if (typeof t.openaiModel === "string") patch.openaiModel = t.openaiModel.slice(0, 120);
    if (typeof t.openaiVoice === "string") patch.openaiVoice = t.openaiVoice.slice(0, 120);
    const ttsDeepgramUrl = sanitizeHttpUrl(t.deepgramBaseUrl);
    if (ttsDeepgramUrl !== undefined) patch.deepgramBaseUrl = ttsDeepgramUrl;
    if (typeof t.deepgramApiKey === "string" && t.deepgramApiKey.trim()) {
      patch.deepgramApiKey = t.deepgramApiKey.trim();
    }
    if (typeof t.deepgramVoice === "string") patch.deepgramVoice = t.deepgramVoice.slice(0, 120);
    const rate = clampNum(t.rate, 0.5, 2.5);
    if (rate !== undefined) patch.rate = rate;
    const pitch = clampNum(t.pitch, -20, 20);
    if (pitch !== undefined) patch.pitch = Math.round(pitch);
    const volume = clampNum(t.volume, 0.2, 1);
    if (volume !== undefined) patch.volume = Math.round(volume * 100) / 100;
    const pauseMs = clampNum(t.sentencePauseMs, 0, 1200);
    if (pauseMs !== undefined) patch.sentencePauseMs = Math.round(pauseMs);
    if (typeof t.fallbackToBrowser === "boolean") {
      patch.fallbackToBrowser = t.fallbackToBrowser;
    }
    if (typeof t.cleanTextForSpeech === "boolean") {
      patch.cleanTextForSpeech = t.cleanTextForSpeech;
    }
    if (
      t.codeBlockMode === "skip" ||
      t.codeBlockMode === "announce" ||
      t.codeBlockMode === "read"
    ) {
      patch.codeBlockMode = t.codeBlockMode;
    }
    if (typeof t.resumeBacktrack === "boolean") {
      patch.resumeBacktrack = t.resumeBacktrack;
    }
    const fadeSec = clampNum(t.sleepFadeOutSec, 0, 60);
    if (fadeSec !== undefined) patch.sleepFadeOutSec = Math.round(fadeSec);
    if (typeof t.semanticPauses === "boolean") {
      patch.semanticPauses = t.semanticPauses;
    }
    if (typeof t.autoLanguageVoice === "boolean") {
      patch.autoLanguageVoice = t.autoLanguageVoice;
    }
    if (typeof t.autoEnglishVoice === "string" && t.autoEnglishVoice.trim()) {
      patch.autoEnglishVoice = t.autoEnglishVoice.trim().slice(0, 120);
    }
    if (typeof t.autoJapaneseVoice === "string" && t.autoJapaneseVoice.trim()) {
      patch.autoJapaneseVoice = t.autoJapaneseVoice.trim().slice(0, 120);
    }
    if (typeof t.dialogueVoiceEnabled === "boolean") {
      patch.dialogueVoiceEnabled = t.dialogueVoiceEnabled;
    }
    if (typeof t.dialogueVoice === "string" && t.dialogueVoice.trim()) {
      patch.dialogueVoice = t.dialogueVoice.trim().slice(0, 120);
    }
    if (Array.isArray(t.pronunciationRules)) {
      patch.pronunciationRules = sanitizePronunciationRules(t.pronunciationRules);
    }
    if (Object.keys(patch).length > 0) {
      saveTtsSettings(patch);
      restoredTts = true;
    }
  }

  if (obj.ai && typeof obj.ai === "object" && !Array.isArray(obj.ai)) {
    const a = obj.ai as Record<string, unknown>;
    const patch: Parameters<typeof saveAiSettings>[0] = {};
    const aiBaseUrl = sanitizeHttpUrl(a.baseUrl);
    if (aiBaseUrl !== undefined) patch.baseUrl = aiBaseUrl;
    if (typeof a.model === "string") patch.model = a.model.slice(0, 120);
    if (typeof a.systemPrompt === "string") patch.systemPrompt = a.systemPrompt.slice(0, 4000);
    if (a.spoilerGranularity === "chapter" || a.spoilerGranularity === "sentence") {
      patch.spoilerGranularity = a.spoilerGranularity;
    }
    if (typeof a.apiKey === "string" && a.apiKey.trim()) {
      patch.apiKey = a.apiKey.trim();
    }
    if (typeof a.activeProfileId === "string") {
      patch.activeProfileId = a.activeProfileId.slice(0, 80);
    }
    if (Array.isArray(a.profiles)) {
      patch.profiles = a.profiles
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
        .slice(0, 20)
        .map((p, idx) => ({
          id:
            typeof p.id === "string" && p.id.trim()
              ? p.id.trim().slice(0, 80)
              : `imported-${idx + 1}`,
          name:
            typeof p.name === "string" && p.name.trim()
              ? p.name.trim().slice(0, 60)
              : `模型配置 ${idx + 1}`,
          baseUrl: sanitizeHttpUrl(p.baseUrl) ?? "",
          model: typeof p.model === "string" ? p.model.trim().slice(0, 120) : "",
          apiKey:
            typeof p.apiKey === "string" && p.apiKey.trim()
              ? p.apiKey.trim()
              : "",
        }));
    }
    if (Object.keys(patch).length > 0) {
      saveAiSettings(patch);
      restoredAi = true;
    }
  }

  if (
    obj.koreader &&
    typeof obj.koreader === "object" &&
    !Array.isArray(obj.koreader)
  ) {
    const k = obj.koreader as Record<string, unknown>;
    const patch: Parameters<typeof saveKoreaderSettings>[0] = {};
    if (typeof k.enabled === "boolean") patch.enabled = k.enabled;
    if (typeof k.username === "string") patch.username = k.username.slice(0, 80);
    if (typeof k.allowRegistration === "boolean") {
      patch.allowRegistration = k.allowRegistration;
    }
    if (Object.keys(patch).length > 0) {
      saveKoreaderSettings(patch);
      restoredKoreader = true;
    }
  }

  if (obj.mcp && typeof obj.mcp === "object" && !Array.isArray(obj.mcp)) {
    const m = obj.mcp as Record<string, unknown>;
    const patch: Parameters<typeof saveMcpSettings>[0] = {};
    if (typeof m.enabled === "boolean") patch.enabled = m.enabled;
    if (typeof m.allowWrites === "boolean") patch.allowWrites = m.allowWrites;
    if (typeof m.token === "string") {
      const trimmedToken = m.token.trim();
      if (/^[\x21-\x7e]{16,200}$/.test(trimmedToken)) {
        patch.token = trimmedToken;
      }
    }
    if (Object.keys(patch).length > 0) {
      saveMcpSettings(patch);
      restoredMcp = true;
    }
  }

  const db = getDb();
  const now = Date.now();
  let mergedShelves = 0;
  let mergedTags = 0;
  let mergedOpdsSources = 0;

  if (!opts.skipShelvesAndTags && Array.isArray(obj.shelves)) {
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO shelves (id, name, description, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const s of obj.shelves.slice(0, 100)) {
      if (!s || typeof s !== "object" || Array.isArray(s)) continue;
      const item = s as Record<string, unknown>;
      const name = typeof item.name === "string" ? item.name.trim().slice(0, 60) : "";
      if (!name) continue;
      const id =
        typeof item.id === "string" && item.id.trim()
          ? item.id.trim().slice(0, 64)
          : crypto.randomUUID();
      const desc =
        typeof item.description === "string" ? item.description.slice(0, 200) : "";
      const sortOrder =
        typeof item.sort_order === "number" && Number.isFinite(item.sort_order)
          ? Math.round(item.sort_order)
          : 0;
      const info = stmt.run(id, name, desc, sortOrder, now, now);
      if (info.changes > 0) mergedShelves++;
    }
  }

  if (!opts.skipShelvesAndTags && Array.isArray(obj.tags)) {
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?, ?, ?)`
    );
    for (const t of obj.tags.slice(0, 200)) {
      if (!t || typeof t !== "object" || Array.isArray(t)) continue;
      const item = t as Record<string, unknown>;
      const name = typeof item.name === "string" ? item.name.trim().slice(0, 40) : "";
      if (!name) continue;
      const id =
        typeof item.id === "string" && item.id.trim()
          ? item.id.trim().slice(0, 64)
          : crypto.randomUUID();
      const info = stmt.run(id, name, now);
      if (info.changes > 0) mergedTags++;
    }
  }

  if (Array.isArray(obj.opdsSources)) {
    const existingUrls = new Set(
      listOpdsSources().map((s) => s.url.trim().toLowerCase())
    );
    const stmt = db.prepare(
      `INSERT INTO opds_sources (id, name, url, username, password, created_at) VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const src of obj.opdsSources.slice(0, 50)) {
      if (!src || typeof src !== "object" || Array.isArray(src)) continue;
      const item = src as Record<string, unknown>;
      const url = sanitizeHttpUrl(item.url);
      if (!url) continue;
      if (existingUrls.has(url.toLowerCase())) continue;
      const name =
        typeof item.name === "string" && item.name.trim()
          ? item.name.trim().slice(0, 80)
          : url;
      const username =
        typeof item.username === "string" ? item.username.slice(0, 120) : "";
      const password =
        typeof item.password === "string" ? item.password.slice(0, 240) : "";
      stmt.run(crypto.randomUUID(), name, url, username, password, now);
      existingUrls.add(url.toLowerCase());
      mergedOpdsSources++;
    }
  }

  if (
    !restoredReader &&
    !restoredTts &&
    !restoredAi &&
    !restoredKoreader &&
    !restoredMcp &&
    mergedShelves === 0 &&
    mergedTags === 0 &&
    mergedOpdsSources === 0
  ) {
    throw new BackupValidationError("未在 JSON 中找到可导入的设置字段");
  }

  return {
    restoredReader,
    restoredTts,
    restoredAi,
    restoredKoreader,
    restoredMcp,
    mergedShelves,
    mergedTags,
    mergedOpdsSources,
  };
}

export async function exportLibraryZip(opts: {
  includeSecrets?: boolean;
} = {}): Promise<Buffer> {
  const includeSecrets = Boolean(opts.includeSecrets);
  const db = getDb();
  const zip = new JSZip();

  const books = db.prepare(`SELECT * FROM books ORDER BY created_at ASC`).all() as Array<
    Record<string, unknown>
  >;
  const safeBooks: Array<Record<string, unknown>> = books.map((b) => ({
    ...b,
    pdf_password: includeSecrets ? b.pdf_password || "" : "",
  }));

  const readingProgress = db.prepare(`SELECT * FROM reading_progress`).all();
  const bookmarks = db.prepare(`SELECT * FROM bookmarks`).all();
  const highlights = db.prepare(`SELECT * FROM highlights`).all();
  const shelves = db.prepare(`SELECT * FROM shelves`).all();
  const tags = db.prepare(`SELECT * FROM tags`).all();
  const bookShelves = db.prepare(`SELECT * FROM book_shelves`).all();
  const bookTags = db.prepare(`SELECT * FROM book_tags`).all();
  const pdfPrefs = db.prepare(`SELECT * FROM book_pdf_preferences`).all();
  const ttsPrefs = db.prepare(`SELECT * FROM book_tts_preferences`).all();
  const ocrPages = db.prepare(`SELECT * FROM pdf_ocr_pages`).all();
  const readingSessions = db.prepare(`SELECT * FROM reading_sessions`).all();
  const aiSessions = db.prepare(`SELECT * FROM ai_sessions`).all();
  const aiMessages = db.prepare(`SELECT * FROM ai_messages`).all();
  const aiSummaries = db.prepare(`SELECT * FROM ai_summaries`).all();
  const chapterTranslations = db.prepare(`SELECT * FROM chapter_translations`).all();
  const vocabulary = db.prepare(`SELECT * FROM vocabulary`).all();
  const settingsBundle = exportSettingsBackup({ includeSecrets });

  const includedBookFiles: string[] = [];
  const includedCoverFiles: string[] = [];
  const includedFontFiles: string[] = [];

  for (const b of safeBooks) {
    if (typeof b.file_path === "string" && b.file_path) {
      const base = path.basename(b.file_path);
      const full = resolveInsideDir(BOOKS_DIR, base);
      if (full && fs.existsSync(full)) {
        zip.file(`books/${base}`, fs.readFileSync(full), {
          compression: "STORE", // EPUB & PDF are already compressed
        });
        includedBookFiles.push(base);
      }
    }
    if (typeof b.cover_path === "string" && b.cover_path) {
      const base = path.basename(b.cover_path);
      const full = resolveInsideDir(COVERS_DIR, base);
      if (full && fs.existsSync(full)) {
        zip.file(`covers/${base}`, fs.readFileSync(full), {
          compression: "STORE",
        });
        includedCoverFiles.push(base);
      }
    }
  }

  if (fs.existsSync(FONTS_DIR)) {
    for (const name of fs.readdirSync(FONTS_DIR)) {
      const safe = sanitizeSafeFileName(name, VALID_FONT_EXTS, true);
      if (!safe) continue;
      const full = resolveInsideDir(FONTS_DIR, safe);
      if (full && fs.existsSync(full) && fs.statSync(full).isFile()) {
        zip.file(`fonts/${safe}`, fs.readFileSync(full), {
          compression: "STORE",
        });
        includedFontFiles.push(safe);
      }
    }
  }

  const libraryData = {
    version: 1,
    exportedAt: new Date().toISOString(),
    books: safeBooks,
    reading_progress: readingProgress,
    bookmarks,
    highlights,
    shelves,
    tags,
    book_shelves: bookShelves,
    book_tags: bookTags,
    book_pdf_preferences: pdfPrefs,
    book_tts_preferences: ttsPrefs,
    pdf_ocr_pages: ocrPages,
    reading_sessions: readingSessions,
    ai_sessions: aiSessions,
    ai_messages: aiMessages,
    ai_summaries: aiSummaries,
    chapter_translations: chapterTranslations,
    vocabulary,
    settings: settingsBundle,
  };

  const manifest = {
    format: "inkleaf-library-backup-v1",
    version: 1,
    exportedAt: libraryData.exportedAt,
    counts: {
      books: safeBooks.length,
      bookmarks: bookmarks.length,
      highlights: highlights.length,
      shelves: shelves.length,
      tags: tags.length,
      readingSessions: readingSessions.length,
      aiSessions: aiSessions.length,
      aiMessages: aiMessages.length,
      chapterTranslations: chapterTranslations.length,
      vocabulary: (vocabulary as unknown[]).length,
      fonts: includedFontFiles.length,
    },
    files: {
      books: includedBookFiles,
      covers: includedCoverFiles,
      fonts: includedFontFiles,
    },
  };

  zip.file("manifest.json", JSON.stringify(manifest, null, 2));
  zip.file("library-data.json", JSON.stringify(libraryData));

  return zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 5 },
  });
}

export async function importLibraryZip(
  zipBuffer: Buffer
): Promise<BackupRestoreReport> {
  if (zipBuffer.length === 0 || zipBuffer.length > MAX_TOTAL_RESTORE_BYTES) {
    throw new BackupValidationError("备份文件体积无效或超出安全上限");
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(zipBuffer);
  } catch {
    throw new BackupValidationError("无效或损坏的 ZIP 备份文件");
  }

  const allEntries = Object.entries(zip.files);
  if (allEntries.length > MAX_ZIP_ENTRIES) {
    throw new BackupValidationError("备份包内文件数量超出安全上限");
  }

  const manifestFile = zip.file("manifest.json");
  const dataFile = zip.file("library-data.json");
  if (!manifestFile || !dataFile) {
    throw new BackupValidationError(
      "这不是有效的 InkLeaf 全库备份包（缺少 manifest.json 或 library-data.json）"
    );
  }

  const budget = { remaining: MAX_TOTAL_RESTORE_BYTES };
  let manifest: Record<string, unknown>;
  let data: Record<string, unknown>;
  try {
    const manifestBuf = await readZipEntryBounded(
      manifestFile,
      MAX_MANIFEST_BYTES,
      budget
    );
    const dataBuf = await readZipEntryBounded(
      dataFile,
      MAX_METADATA_JSON_BYTES,
      budget
    );
    manifest = JSON.parse(manifestBuf.toString("utf8"));
    data = JSON.parse(dataBuf.toString("utf8"));
  } catch (err) {
    if (err instanceof BackupValidationError) throw err;
    throw new BackupValidationError("备份包内的元数据 JSON 已损坏");
  }

  if (manifest.format !== "inkleaf-library-backup-v1") {
    throw new BackupValidationError(
      `不支持的备份包格式：${String(manifest.format || "unknown")}`
    );
  }

  fs.mkdirSync(BOOKS_DIR, { recursive: true });
  fs.mkdirSync(COVERS_DIR, { recursive: true });
  fs.mkdirSync(FONTS_DIR, { recursive: true });

  const db = getDb();
  const writtenFiles: string[] = [];

  try {
    // 1. Restore custom font files safely (supports Unicode filenames + magic byte validation)
    let restoredFonts = 0;
    for (const [entryName, entry] of allEntries) {
      if (entry.dir || !entryName.startsWith("fonts/")) continue;
      const rel = entryName.slice("fonts/".length);
      if (rel.includes("/") || rel.includes("\\")) continue;
      const safeName = sanitizeSafeFileName(rel, VALID_FONT_EXTS, true);
      if (!safeName) continue;
      const dest = resolveInsideDir(FONTS_DIR, safeName);
      if (!dest || fs.existsSync(dest)) continue;
      const buf = await readZipEntryBounded(entry, MAX_SINGLE_ASSET_BYTES, budget);
      if (buf.length === 0 || !hasValidFontMagic(buf)) continue;
      fs.writeFileSync(dest, buf);
      writtenFiles.push(dest);
      restoredFonts++;
    }

    // 2. Extract referenced book & cover binary files before DB transaction
    const rawBooks = Array.isArray(data.books)
      ? (data.books as Array<Record<string, unknown>>)
      : [];

    const existingById = new Map<string, string>();
    const existingByHash = new Map<string, string>();
    for (const row of db
      .prepare(`SELECT id, content_hash FROM books`)
      .all() as Array<{ id: string; content_hash: string | null }>) {
      existingById.set(row.id, row.id);
      if (row.content_hash) existingByHash.set(row.content_hash, row.id);
    }

    const bookIdMap = new Map<string, string>();
    const booksToInsert: Array<Record<string, unknown>> = [];
    let skippedBooks = 0;

    for (const b of rawBooks) {
      const oldId = typeof b.id === "string" ? b.id.trim() : "";
      if (!oldId) continue;
      const contentHash =
        typeof b.content_hash === "string" && b.content_hash.trim()
          ? b.content_hash.trim()
          : null;

      const existingId =
        existingById.get(oldId) ||
        (contentHash ? existingByHash.get(contentHash) : undefined);

      if (existingId) {
        bookIdMap.set(oldId, existingId);
        skippedBooks++;
        continue;
      }

      const safeFile = sanitizeSafeFileName(b.file_path, VALID_BOOK_EXTS);
      if (!safeFile) continue;
      const zipBookEntry = zip.file(`books/${safeFile}`);
      if (!zipBookEntry) continue;

      const bookBuf = await readZipEntryBounded(
        zipBookEntry,
        MAX_SINGLE_BOOK_BYTES,
        budget
      );
      if (bookBuf.length === 0) continue;

      let finalBookName = safeFile;
      let bookDest = resolveInsideDir(BOOKS_DIR, finalBookName);
      if (!bookDest) continue;
      if (fs.existsSync(bookDest)) {
        finalBookName = `${crypto.randomUUID()}${path.extname(safeFile).toLowerCase()}`;
        bookDest = resolveInsideDir(BOOKS_DIR, finalBookName);
        if (!bookDest) continue;
      }
      fs.writeFileSync(bookDest, bookBuf);
      writtenFiles.push(bookDest);

      let finalCoverName: string | null = null;
      const safeCover = sanitizeSafeFileName(b.cover_path, VALID_COVER_EXTS);
      if (safeCover) {
        const zipCoverEntry = zip.file(`covers/${safeCover}`);
        if (zipCoverEntry) {
          const coverBuf = await readZipEntryBounded(
            zipCoverEntry,
            MAX_SINGLE_ASSET_BYTES,
            budget
          );
          if (coverBuf.length > 0) {
            let targetCover = safeCover;
            let coverDest = resolveInsideDir(COVERS_DIR, targetCover);
            if (coverDest && fs.existsSync(coverDest)) {
              targetCover = `${crypto.randomUUID()}${path.extname(safeCover).toLowerCase()}`;
              coverDest = resolveInsideDir(COVERS_DIR, targetCover);
            }
            if (coverDest) {
              fs.writeFileSync(coverDest, coverBuf);
              writtenFiles.push(coverDest);
              finalCoverName = targetCover;
            }
          }
        }
      }

      // Deduplicate against subsequent entries within the same backup archive
      existingById.set(oldId, oldId);
      if (contentHash) existingByHash.set(contentHash, oldId);
      bookIdMap.set(oldId, oldId);
      booksToInsert.push({
        ...b,
        id: oldId,
        file_path: finalBookName,
        cover_path: finalCoverName,
        file_size: bookBuf.length,
      });
    }

    // 3. Merge settings + all relational records atomically inside one SQLite transaction
    const report: BackupRestoreReport = {
      restoredBooks: 0,
      skippedBooks,
      restoredProgress: 0,
      restoredBookmarks: 0,
      restoredHighlights: 0,
      restoredShelves: 0,
      restoredTags: 0,
      restoredSessions: 0,
      restoredVocab: 0,
      restoredFonts,
      restoredSettings: false,
    };

    const now = Date.now();

    const tx = db.transaction(() => {
      // Settings (skip shelves/tags here so Step 3's authoritative merger tracks counts & IDs cleanly)
      if (data.settings && typeof data.settings === "object") {
        try {
          importSettingsBackup(data.settings, { skipShelvesAndTags: true });
          report.restoredSettings = true;
        } catch {
          // ignore partial settings errors inside full backup
        }
      }

      const insertBookStmt = db.prepare(`
        INSERT OR IGNORE INTO books (
          id, title, author, description, language,
          cover_path, file_path, file_size, format, content_hash, koreader_hash,
          series, series_index, reading_status, pdf_password, created_at, last_opened_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const b of booksToInsert) {
        const format = b.format === "pdf" ? "pdf" : "epub";
        const info = insertBookStmt.run(
          String(b.id),
          String(b.title || "未命名书籍").slice(0, 300),
          String(b.author || "未知作者").slice(0, 200),
          String(b.description || "").slice(0, 5000),
          String(b.language || "zh").slice(0, 32),
          b.cover_path ? String(b.cover_path) : null,
          String(b.file_path),
          Number(b.file_size) || 0,
          format,
          typeof b.content_hash === "string" ? b.content_hash : null,
          typeof b.koreader_hash === "string" ? b.koreader_hash : null,
          String(b.series || "").slice(0, 120),
          typeof b.series_index === "number" && Number.isFinite(b.series_index)
            ? b.series_index
            : null,
          b.reading_status === "unread" ||
            b.reading_status === "reading" ||
            b.reading_status === "finished"
            ? b.reading_status
            : null,
          typeof b.pdf_password === "string" ? b.pdf_password : "",
          Number(b.created_at) || now,
          typeof b.last_opened_at === "number" && Number.isFinite(b.last_opened_at)
            ? b.last_opened_at
            : null
        );
        if (info.changes > 0) report.restoredBooks++;
      }

      // Shelves (map old shelf ID -> actual shelf ID by case-insensitive name, handling ID collisions)
      const shelfIdMap = new Map<string, string>();
      const existingShelves = db
        .prepare(`SELECT id, LOWER(name) AS lname FROM shelves`)
        .all() as Array<{ id: string; lname: string }>;
      const shelfByLowerName = new Map(existingShelves.map((s) => [s.lname, s.id]));
      const existingShelfIds = new Set(existingShelves.map((s) => s.id));
      const insertShelfStmt = db.prepare(`
        INSERT OR IGNORE INTO shelves (id, name, description, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const s of Array.isArray(data.shelves)
        ? (data.shelves as Array<Record<string, unknown>>)
        : []) {
        const oldId = typeof s.id === "string" ? s.id.trim() : "";
        const name = typeof s.name === "string" ? s.name.trim().slice(0, 60) : "";
        if (!oldId || !name) continue;
        const existing = shelfByLowerName.get(name.toLowerCase());
        if (existing) {
          shelfIdMap.set(oldId, existing);
          continue;
        }
        const targetId = existingShelfIds.has(oldId) ? crypto.randomUUID() : oldId;
        const info = insertShelfStmt.run(
          targetId,
          name,
          String(s.description || "").slice(0, 200),
          Number(s.sort_order) || 0,
          Number(s.created_at) || now,
          Number(s.updated_at) || now
        );
        if (info.changes > 0) {
          report.restoredShelves++;
          shelfByLowerName.set(name.toLowerCase(), targetId);
          existingShelfIds.add(targetId);
          shelfIdMap.set(oldId, targetId);
        }
      }

      // Tags (collision-safe ID mapping)
      const tagIdMap = new Map<string, string>();
      const existingTags = db
        .prepare(`SELECT id, LOWER(name) AS lname FROM tags`)
        .all() as Array<{ id: string; lname: string }>;
      const tagByLowerName = new Map(existingTags.map((t) => [t.lname, t.id]));
      const existingTagIds = new Set(existingTags.map((t) => t.id));
      const insertTagStmt = db.prepare(`
        INSERT OR IGNORE INTO tags (id, name, created_at) VALUES (?, ?, ?)
      `);
      for (const t of Array.isArray(data.tags)
        ? (data.tags as Array<Record<string, unknown>>)
        : []) {
        const oldId = typeof t.id === "string" ? t.id.trim() : "";
        const name = typeof t.name === "string" ? t.name.trim().slice(0, 40) : "";
        if (!oldId || !name) continue;
        const existing = tagByLowerName.get(name.toLowerCase());
        if (existing) {
          tagIdMap.set(oldId, existing);
          continue;
        }
        const targetId = existingTagIds.has(oldId) ? crypto.randomUUID() : oldId;
        const info = insertTagStmt.run(targetId, name, Number(t.created_at) || now);
        if (info.changes > 0) {
          report.restoredTags++;
          tagByLowerName.set(name.toLowerCase(), targetId);
          existingTagIds.add(targetId);
          tagIdMap.set(oldId, targetId);
        }
      }

      // Book-Shelf & Book-Tag links
      const linkShelfStmt = db.prepare(
        `INSERT OR IGNORE INTO book_shelves (book_id, shelf_id, added_at) VALUES (?, ?, ?)`
      );
      for (const bs of Array.isArray(data.book_shelves)
        ? (data.book_shelves as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(bs.book_id || ""));
        const mappedShelf = shelfIdMap.get(String(bs.shelf_id || ""));
        if (mappedBook && mappedShelf) {
          linkShelfStmt.run(mappedBook, mappedShelf, Number(bs.added_at) || now);
        }
      }

      const linkTagStmt = db.prepare(
        `INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?, ?)`
      );
      for (const bt of Array.isArray(data.book_tags)
        ? (data.book_tags as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(bt.book_id || ""));
        const mappedTag = tagIdMap.get(String(bt.tag_id || ""));
        if (mappedBook && mappedTag) {
          linkTagStmt.run(mappedBook, mappedTag);
        }
      }

      // Reading progress (only update if incoming updated_at is strictly newer)
      const upsertProgStmt = db.prepare(`
        INSERT INTO reading_progress (book_id, cfi, percentage, chapter_title, spine_index, updated_at, anchor_json)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(book_id) DO UPDATE SET
          cfi = excluded.cfi,
          percentage = excluded.percentage,
          chapter_title = excluded.chapter_title,
          spine_index = excluded.spine_index,
          anchor_json = excluded.anchor_json,
          updated_at = excluded.updated_at
        WHERE excluded.updated_at > reading_progress.updated_at
      `);
      for (const p of Array.isArray(data.reading_progress)
        ? (data.reading_progress as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(p.book_id || ""));
        if (!mappedBook || typeof p.cfi !== "string") continue;
        const info = upsertProgStmt.run(
          mappedBook,
          p.cfi,
          Math.max(0, Math.min(100, Number(p.percentage) || 0)),
          String(p.chapter_title || ""),
          Math.max(0, Math.floor(Number(p.spine_index) || 0)),
          Number(p.updated_at) || now,
          typeof p.anchor_json === "string" ? p.anchor_json : null
        );
        if (info.changes > 0) report.restoredProgress++;
      }

      // Bookmarks
      const insertBmStmt = db.prepare(`
        INSERT OR IGNORE INTO bookmarks (id, book_id, cfi, label, percentage, created_at, anchor_json)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const bm of Array.isArray(data.bookmarks)
        ? (data.bookmarks as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(bm.book_id || ""));
        const id = typeof bm.id === "string" ? bm.id : "";
        if (!mappedBook || !id || typeof bm.cfi !== "string") continue;
        const info = insertBmStmt.run(
          id,
          mappedBook,
          bm.cfi,
          String(bm.label || ""),
          Math.max(0, Math.min(100, Number(bm.percentage) || 0)),
          Number(bm.created_at) || now,
          typeof bm.anchor_json === "string" ? bm.anchor_json : null
        );
        if (info.changes > 0) report.restoredBookmarks++;
      }

      // Highlights
      const insertHlStmt = db.prepare(`
        INSERT OR IGNORE INTO highlights (id, book_id, cfi_range, text, note, color, chapter_title, created_at, updated_at, anchor_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const hl of Array.isArray(data.highlights)
        ? (data.highlights as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(hl.book_id || ""));
        const id = typeof hl.id === "string" ? hl.id : "";
        if (!mappedBook || !id || typeof hl.cfi_range !== "string") continue;
        const color =
          hl.color === "green" || hl.color === "blue" || hl.color === "pink"
            ? hl.color
            : "yellow";
        const createdAt = Number(hl.created_at) || now;
        const updatedAt = Number(hl.updated_at) || createdAt;
        const info = insertHlStmt.run(
          id,
          mappedBook,
          hl.cfi_range,
          String(hl.text || ""),
          String(hl.note || ""),
          color,
          String(hl.chapter_title || ""),
          createdAt,
          updatedAt,
          typeof hl.anchor_json === "string" ? hl.anchor_json : null
        );
        if (info.changes > 0) report.restoredHighlights++;
      }

      // Per-book PDF preferences
      const upsertPdfPrefStmt = db.prepare(`
        INSERT OR IGNORE INTO book_pdf_preferences (book_id, prefs_json, updated_at)
        VALUES (?, ?, ?)
      `);
      for (const pp of Array.isArray(data.book_pdf_preferences)
        ? (data.book_pdf_preferences as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(pp.book_id || ""));
        if (!mappedBook || typeof pp.prefs_json !== "string") continue;
        try {
          const cleanPrefs = sanitizePdfBookPreferences(JSON.parse(pp.prefs_json));
          upsertPdfPrefStmt.run(
            mappedBook,
            JSON.stringify(cleanPrefs),
            Number(pp.updated_at) || now
          );
        } catch {
          // ignore invalid prefs json
        }
      }

      // Per-book TTS preferences
      const upsertTtsPrefStmt = db.prepare(`
        INSERT OR IGNORE INTO book_tts_preferences (book_id, prefs_json, updated_at)
        VALUES (?, ?, ?)
      `);
      for (const tp of Array.isArray(data.book_tts_preferences)
        ? (data.book_tts_preferences as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(tp.book_id || ""));
        if (!mappedBook || typeof tp.prefs_json !== "string") continue;
        try {
          const cleanPrefs = sanitizeBookTtsPreferences(JSON.parse(tp.prefs_json));
          upsertTtsPrefStmt.run(
            mappedBook,
            JSON.stringify(cleanPrefs),
            Number(tp.updated_at) || now
          );
        } catch {
          // ignore invalid prefs json
        }
      }

      // PDF OCR pages
      const insertOcrStmt = db.prepare(`
        INSERT OR IGNORE INTO pdf_ocr_pages (book_id, page_num, text, lang, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const ocr of Array.isArray(data.pdf_ocr_pages)
        ? (data.pdf_ocr_pages as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(ocr.book_id || ""));
        const pageNum = Math.floor(Number(ocr.page_num) || 0);
        if (!mappedBook || pageNum < 1 || typeof ocr.text !== "string") continue;
        insertOcrStmt.run(
          mappedBook,
          pageNum,
          ocr.text,
          String(ocr.lang || "chi_sim+eng").slice(0, 40),
          Number(ocr.updated_at) || now
        );
      }

      // Reading sessions (only update when strictly larger metrics arrive so re-import reports 0)
      const upsertSessionStmt = db.prepare(`
        INSERT INTO reading_sessions (
          id, book_id, date_key, duration_sec, pages_delta, chars_delta, started_at, ended_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(book_id, date_key) DO UPDATE SET
          duration_sec = MAX(reading_sessions.duration_sec, excluded.duration_sec),
          pages_delta = MAX(reading_sessions.pages_delta, excluded.pages_delta),
          chars_delta = MAX(reading_sessions.chars_delta, excluded.chars_delta),
          ended_at = MAX(reading_sessions.ended_at, excluded.ended_at),
          updated_at = MAX(reading_sessions.updated_at, excluded.updated_at)
        WHERE excluded.duration_sec > reading_sessions.duration_sec
           OR excluded.pages_delta > reading_sessions.pages_delta
           OR excluded.chars_delta > reading_sessions.chars_delta
      `);
      for (const rs of Array.isArray(data.reading_sessions)
        ? (data.reading_sessions as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(rs.book_id || ""));
        const dateKey = sanitizeDateKey(rs.date_key, { allowHistorical: true });
        const durationSec = Math.max(0, Math.floor(Number(rs.duration_sec) || 0));
        if (!mappedBook || !dateKey || durationSec <= 0) continue;
        const info = upsertSessionStmt.run(
          typeof rs.id === "string" && rs.id ? rs.id : crypto.randomUUID(),
          mappedBook,
          dateKey,
          durationSec,
          Math.max(0, Math.floor(Number(rs.pages_delta) || 0)),
          Math.max(0, Math.floor(Number(rs.chars_delta) || 0)),
          Number(rs.started_at) || now,
          Number(rs.ended_at) || now,
          Number(rs.updated_at) || now
        );
        if (info.changes > 0) report.restoredSessions++;
      }

      // AI sessions, messages & summaries
      const insertAiSessionStmt = db.prepare(`
        INSERT OR IGNORE INTO ai_sessions (id, book_id, title, archived, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const s of Array.isArray(data.ai_sessions)
        ? (data.ai_sessions as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(s.book_id || ""));
        const id = typeof s.id === "string" ? s.id.trim() : "";
        if (!mappedBook || !id) continue;
        insertAiSessionStmt.run(
          id,
          mappedBook,
          String(s.title || "新对话").slice(0, 120),
          s.archived ? 1 : 0,
          Number(s.created_at) || now,
          Number(s.updated_at) || now
        );
      }

      const insertAiMsgStmt = db.prepare(`
        INSERT OR IGNORE INTO ai_messages (
          id, book_id, role, content, context_text, chapter_title, created_at,
          session_id, model, mode, citations_json, prompt_tokens, completion_tokens, total_tokens, estimated_tokens,
          retrieval_coverage_json
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const m of Array.isArray(data.ai_messages)
        ? (data.ai_messages as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(m.book_id || ""));
        const id = typeof m.id === "string" ? m.id.trim() : "";
        const role = m.role === "assistant" || m.role === "system" ? m.role : "user";
        if (!mappedBook || !id || typeof m.content !== "string") continue;
        insertAiMsgStmt.run(
          id,
          mappedBook,
          role,
          m.content,
          typeof m.context_text === "string" ? m.context_text : null,
          typeof m.chapter_title === "string" ? m.chapter_title : null,
          Number(m.created_at) || now,
          typeof m.session_id === "string" ? m.session_id : "",
          typeof m.model === "string" ? m.model.slice(0, 120) : "",
          typeof m.mode === "string" ? m.mode.slice(0, 32) : "chat",
          typeof m.citations_json === "string" ? m.citations_json : "",
          Math.max(0, Math.floor(Number(m.prompt_tokens) || 0)),
          Math.max(0, Math.floor(Number(m.completion_tokens) || 0)),
          Math.max(0, Math.floor(Number(m.total_tokens) || 0)),
          m.estimated_tokens ? 1 : 0,
          typeof m.retrieval_coverage_json === "string" ? m.retrieval_coverage_json : ""
        );
      }

      const insertAiSummaryStmt = db.prepare(`
        INSERT OR IGNORE INTO ai_summaries (cache_key, book_id, content, updated_at)
        VALUES (?, ?, ?, ?)
      `);
      for (const sm of Array.isArray(data.ai_summaries)
        ? (data.ai_summaries as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(sm.book_id || ""));
        const cacheKey = typeof sm.cache_key === "string" ? sm.cache_key.trim() : "";
        if (!mappedBook || !cacheKey || typeof sm.content !== "string") continue;
        insertAiSummaryStmt.run(
          cacheKey,
          mappedBook,
          sm.content,
          Number(sm.updated_at) || now
        );
      }

      // Bilingual chapter translations cache
      const insertTransStmt = db.prepare(`
        INSERT OR IGNORE INTO chapter_translations (book_id, spine_index, target_lang, para_hash, translated_text, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const tr of Array.isArray(data.chapter_translations)
        ? (data.chapter_translations as Array<Record<string, unknown>>)
        : []) {
        const mappedBook = bookIdMap.get(String(tr.book_id || ""));
        const spineIndex = Math.max(0, Math.floor(Number(tr.spine_index) || 0));
        const targetLang =
          tr.target_lang === "en" || tr.target_lang === "ja"
            ? tr.target_lang
            : "zh-CN";
        const paraHash = typeof tr.para_hash === "string" ? tr.para_hash.trim() : "";
        if (!mappedBook || !paraHash || typeof tr.translated_text !== "string") {
          continue;
        }
        insertTransStmt.run(
          mappedBook,
          spineIndex,
          targetLang,
          paraHash,
          tr.translated_text,
          Number(tr.updated_at) || now
        );
      }

      // Vocabulary notebook + spaced-repetition schedule
      const insertVocabStmt = db.prepare(`
        INSERT OR IGNORE INTO vocabulary (
          id, term, normalized_term, book_key, book_id, book_title, chapter_title,
          phonetic, meaning, translation, context, cfi_range, anchor_json, lookup_mode,
          ease, interval_days, repetitions, lapses, due_at, last_reviewed_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const v of Array.isArray(data.vocabulary)
        ? (data.vocabulary as Array<Record<string, unknown>>)
        : []) {
        const id = typeof v.id === "string" ? v.id.trim() : "";
        const term = typeof v.term === "string" ? v.term.trim() : "";
        if (!id || !term) continue;
        const mappedBook = bookIdMap.get(String(v.book_id || "")) || null;
        const normalized =
          typeof v.normalized_term === "string" && v.normalized_term.trim()
            ? v.normalized_term.trim()
            : term.toLowerCase();
        const bookKey =
          typeof v.book_key === "string"
            ? v.book_key
            : mappedBook || "";
        const createdAt = Number(v.created_at) || now;
        const info = insertVocabStmt.run(
          id,
          term,
          normalized,
          mappedBook ? mappedBook : bookKey,
          mappedBook,
          String(v.book_title || "").slice(0, 200),
          String(v.chapter_title || "").slice(0, 200),
          String(v.phonetic || "").slice(0, 120),
          String(v.meaning || "").slice(0, 4000),
          String(v.translation || "").slice(0, 4000),
          String(v.context || "").slice(0, 1200),
          String(v.cfi_range || "").slice(0, 500),
          typeof v.anchor_json === "string" ? v.anchor_json : null,
          String(v.lookup_mode || "dictionary").slice(0, 32),
          Math.max(1.3, Number(v.ease) || 2.5),
          Math.max(0, Math.floor(Number(v.interval_days) || 0)),
          Math.max(0, Math.floor(Number(v.repetitions) || 0)),
          Math.max(0, Math.floor(Number(v.lapses) || 0)),
          Number(v.due_at) || createdAt,
          v.last_reviewed_at != null ? Number(v.last_reviewed_at) : null,
          createdAt,
          Number(v.updated_at) || createdAt
        );
        if (info.changes > 0) report.restoredVocab++;
      }
    });

    tx();
    return report;
  } catch (err) {
    // Clean up any files written before the failure so restore remains atomic
    for (const filePath of writtenFiles) {
      try {
        fs.rmSync(filePath, { force: true });
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  }
}
