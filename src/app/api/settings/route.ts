import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  getAiSettings,
  getKoreaderSettings,
  getReaderSettings,
  getTtsSettings,
  saveAiSettings,
  saveKoreaderSettings,
  saveMcpSettings,
  saveReaderSettings,
  saveTtsSettings,
  setSettingRaw,
} from "@/lib/db";
import { toPublicMcpSettings } from "@/lib/mcp-server";
import {
  AUTH_COOKIE_NAME,
  getActivePassword,
  signAuthToken,
} from "@/lib/auth";
import {
  VALID_CJK_FONT_IDS,
  VALID_MONO_FONT_IDS,
  VALID_SANS_FONT_IDS,
  VALID_SERIF_FONT_IDS,
} from "@/lib/reader-fonts";
import { isSafeRegexPattern } from "@/lib/regex-safety";
import { sanitizePronunciationRules } from "@/lib/tts-preprocess";
import {
  AiSettingsPublic,
  KoreaderSettingsPublic,
  TtsProvider,
  TtsSettingsPublic,
} from "@/lib/types";

export const runtime = "nodejs";

function maskApiKey(key: string): string {
  if (!key) return "";
  if (key.length <= 8) return "••••••••";
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

function toPublicAiSettings(): AiSettingsPublic {
  const ai = getAiSettings();
  return {
    baseUrl: ai.baseUrl,
    hasApiKey: ai.apiKey.length > 0,
    apiKeyPreview: maskApiKey(ai.apiKey),
    model: ai.model,
    systemPrompt: ai.systemPrompt,
    spoilerGranularity: ai.spoilerGranularity,
    profiles: ai.profiles.map((p) => ({
      id: p.id,
      name: p.name,
      baseUrl: p.baseUrl,
      hasApiKey: p.apiKey.length > 0,
      apiKeyPreview: maskApiKey(p.apiKey),
      model: p.model,
    })),
    activeProfileId: ai.activeProfileId,
  };
}

function toPublicTtsSettings(): TtsSettingsPublic {
  const tts = getTtsSettings();
  return {
    provider: tts.provider,
    edgeVoice: tts.edgeVoice,
    openaiBaseUrl: tts.openaiBaseUrl,
    hasOpenaiApiKey: tts.openaiApiKey.length > 0,
    openaiApiKeyPreview: maskApiKey(tts.openaiApiKey),
    openaiModel: tts.openaiModel,
    openaiVoice: tts.openaiVoice,
    deepgramBaseUrl: tts.deepgramBaseUrl,
    hasDeepgramApiKey: tts.deepgramApiKey.length > 0,
    deepgramApiKeyPreview: maskApiKey(tts.deepgramApiKey),
    deepgramVoice: tts.deepgramVoice,
    rate: tts.rate,
    pitch: tts.pitch,
    volume: tts.volume,
    sentencePauseMs: tts.sentencePauseMs,
    fallbackToBrowser: tts.fallbackToBrowser,
    cleanTextForSpeech: tts.cleanTextForSpeech,
    codeBlockMode: tts.codeBlockMode,
    resumeBacktrack: tts.resumeBacktrack,
    sleepFadeOutSec: tts.sleepFadeOutSec,
    semanticPauses: tts.semanticPauses,
    autoLanguageVoice: tts.autoLanguageVoice,
    autoEnglishVoice: tts.autoEnglishVoice,
    autoJapaneseVoice: tts.autoJapaneseVoice,
    dialogueVoiceEnabled: tts.dialogueVoiceEnabled,
    dialogueVoice: tts.dialogueVoice,
    pronunciationRules: tts.pronunciationRules,
  };
}

function toPublicKoreaderSettings(): KoreaderSettingsPublic {
  const ko = getKoreaderSettings();
  return {
    enabled: ko.enabled,
    username: ko.username,
    hasPassword: ko.passwordHash.length > 0,
    allowRegistration: ko.allowRegistration,
  };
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
const VALID_TEXT_FILTER_MODES = new Set(["hide-match", "hide-paragraph"]);

function clampNum(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return Math.max(min, Math.min(max, v));
}

function sanitizeTextFilterRules(raw: unknown) {
  if (!Array.isArray(raw)) return undefined;
  const out: Array<{
    id: string;
    name: string;
    pattern: string;
    flags: string;
    mode: "hide-match" | "hide-paragraph";
    enabled: boolean;
  }> = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const pattern =
      typeof obj.pattern === "string" ? obj.pattern.trim().slice(0, 200) : "";
    if (!pattern) continue;
    const rawFlags = typeof obj.flags === "string" ? obj.flags : "g";
    const allowedFlags = Array.from(
      new Set(rawFlags.split("").filter((ch) => "gimsu".includes(ch)))
    ).join("");
    const flags = allowedFlags.includes("g") ? allowedFlags : `${allowedFlags}g`;
    // Reject unsafe ReDoS patterns and invalid regex syntax before persisting
    if (!isSafeRegexPattern(pattern)) {
      continue;
    }
    try {
      new RegExp(pattern, flags);
    } catch {
      continue;
    }
    const mode =
      typeof obj.mode === "string" && VALID_TEXT_FILTER_MODES.has(obj.mode)
        ? (obj.mode as "hide-match" | "hide-paragraph")
        : "hide-match";
    const rawId =
      typeof obj.id === "string" && obj.id.trim()
        ? obj.id.trim().slice(0, 64)
        : `rule-${out.length + 1}`;
    const id = seen.has(rawId) ? `${rawId}-${out.length + 1}` : rawId;
    seen.add(id);
    const name =
      typeof obj.name === "string" && obj.name.trim()
        ? obj.name.trim().slice(0, 60)
        : pattern.slice(0, 24);
    out.push({
      id,
      name,
      pattern,
      flags,
      mode,
      enabled: obj.enabled !== false,
    });
  }
  return out;
}

function sanitizeMobileGesturesPatch(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof obj.tapZones === "string" && VALID_TAP_ZONES.has(obj.tapZones)) {
    out.tapZones = obj.tapZones;
  }
  if (typeof obj.swipeTurnPage === "boolean") {
    out.swipeTurnPage = obj.swipeTurnPage;
  }
  if (
    typeof obj.swipeSensitivity === "string" &&
    VALID_SWIPE_SENSITIVITIES.has(obj.swipeSensitivity)
  ) {
    out.swipeSensitivity = obj.swipeSensitivity;
  }
  if (typeof obj.edgeBrightnessDrag === "boolean") {
    out.edgeBrightnessDrag = obj.edgeBrightnessDrag;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeLayoutPatch(raw: unknown) {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const fontSize = clampNum(obj.fontSize, 14, 28);
  if (fontSize !== undefined) out.fontSize = Math.round(fontSize);
  const lineHeight = clampNum(obj.lineHeight, 1.4, 2.2);
  if (lineHeight !== undefined) out.lineHeight = Math.round(lineHeight * 100) / 100;
  const marginHorizontal = clampNum(obj.marginHorizontal, 0, 400);
  if (marginHorizontal !== undefined)
    out.marginHorizontal = Math.round(marginHorizontal);
  const marginVertical = clampNum(obj.marginVertical, 0, 120);
  if (marginVertical !== undefined)
    out.marginVertical = Math.round(marginVertical);
  if (typeof obj.spread === "string" && VALID_SPREADS.has(obj.spread)) {
    out.spread = obj.spread;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeReaderPatch(raw: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  if (typeof raw.theme === "string" && VALID_THEMES.has(raw.theme)) {
    out.theme = raw.theme;
  }
  if (typeof raw.flow === "string" && VALID_FLOWS.has(raw.flow)) {
    out.flow = raw.flow;
  }
  if (typeof raw.fontFamily === "string" && VALID_FONTS.has(raw.fontFamily)) {
    out.fontFamily = raw.fontFamily;
  }
  if (typeof raw.customFont === "string" && raw.customFont.length <= 160) {
    out.customFont = raw.customFont;
  }
  if (typeof raw.cjkFont === "string" && VALID_CJK_FONT_IDS.has(raw.cjkFont)) {
    out.cjkFont = raw.cjkFont === "MiSans L3" ? "MiSans" : raw.cjkFont;
  }
  if (typeof raw.serifFont === "string" && VALID_SERIF_FONT_IDS.has(raw.serifFont)) {
    out.serifFont = raw.serifFont;
  }
  if (typeof raw.sansFont === "string" && VALID_SANS_FONT_IDS.has(raw.sansFont)) {
    out.sansFont = raw.sansFont;
  }
  if (typeof raw.monoFont === "string" && VALID_MONO_FONT_IDS.has(raw.monoFont)) {
    out.monoFont = raw.monoFont;
  }
  if (typeof raw.fontWeight === "number" && VALID_WEIGHTS.has(raw.fontWeight)) {
    out.fontWeight = raw.fontWeight;
  }
  const paragraphSpacing = clampNum(raw.paragraphSpacing, 0.3, 1.5);
  if (paragraphSpacing !== undefined) {
    out.paragraphSpacing = Math.round(paragraphSpacing * 100) / 100;
  }
  if (raw.textIndent === 0 || raw.textIndent === 2) {
    out.textIndent = raw.textIndent;
  }
  if (typeof raw.textAlign === "string" && VALID_ALIGNS.has(raw.textAlign)) {
    out.textAlign = raw.textAlign;
  }
  if (typeof raw.overrideBookStyles === "boolean") {
    out.overrideBookStyles = raw.overrideBookStyles;
  }
  if (
    typeof raw.footerProgressMode === "string" &&
    VALID_FOOTER_MODES.has(raw.footerProgressMode)
  ) {
    out.footerProgressMode = raw.footerProgressMode;
  }

  const brightness = clampNum(raw.brightness, 40, 100);
  if (brightness !== undefined) out.brightness = Math.round(brightness);
  const warmth = clampNum(raw.warmth, 0, 60);
  if (warmth !== undefined) out.warmth = Math.round(warmth);
  if (typeof raw.keepScreenAwake === "boolean") {
    out.keepScreenAwake = raw.keepScreenAwake;
  }
  const mobileGestures = sanitizeMobileGesturesPatch(raw.mobileGestures);
  if (mobileGestures) out.mobileGestures = mobileGestures;

  if (
    typeof raw.chineseConversion === "string" &&
    VALID_CHINESE_CONVERSIONS.has(raw.chineseConversion)
  ) {
    out.chineseConversion = raw.chineseConversion;
  }
  if (typeof raw.codeHighlight === "boolean") {
    out.codeHighlight = raw.codeHighlight;
  }
  if (typeof raw.customCssEnabled === "boolean") {
    out.customCssEnabled = raw.customCssEnabled;
  }
  if (typeof raw.customCss === "string") {
    out.customCss = raw.customCss.slice(0, 20000);
  }
  const textFilterRules = sanitizeTextFilterRules(raw.textFilterRules);
  if (textFilterRules !== undefined) {
    out.textFilterRules = textFilterRules;
  }

  const topLayout = sanitizeLayoutPatch(raw);
  if (topLayout) Object.assign(out, topLayout);
  const mobileLayout = sanitizeLayoutPatch(raw.mobileLayout);
  if (mobileLayout) out.mobileLayout = mobileLayout;
  const desktopLayout = sanitizeLayoutPatch(raw.desktopLayout);
  if (desktopLayout) out.desktopLayout = desktopLayout;

  return out;
}

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const envPasswordLocked = Boolean(process.env.ACCESS_PASSWORD?.trim());
  const hasPassword = getActivePassword().length > 0;

  return NextResponse.json({
    reader: getReaderSettings(),
    ai: toPublicAiSettings(),
    tts: toPublicTtsSettings(),
    koreader: toPublicKoreaderSettings(),
    mcp: toPublicMcpSettings(),
    hasPassword,
    envPasswordLocked,
  });
}

export async function PUT(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => ({}));

  if (body.reader && typeof body.reader === "object") {
    const cleanPatch = sanitizeReaderPatch(
      body.reader as Record<string, unknown>
    );
    if (Object.keys(cleanPatch).length > 0) {
      saveReaderSettings(cleanPatch);
    }
  }

  if (body.ai && typeof body.ai === "object") {
    const patch: Parameters<typeof saveAiSettings>[0] = {};
    if (typeof body.ai.baseUrl === "string") patch.baseUrl = body.ai.baseUrl;
    if (typeof body.ai.model === "string") patch.model = body.ai.model;
    if (typeof body.ai.systemPrompt === "string")
      patch.systemPrompt = body.ai.systemPrompt;
    if (
      body.ai.spoilerGranularity === "chapter" ||
      body.ai.spoilerGranularity === "sentence"
    ) {
      patch.spoilerGranularity = body.ai.spoilerGranularity;
    }
    if (typeof body.ai.activeProfileId === "string") {
      patch.activeProfileId = body.ai.activeProfileId;
    }
    if (Array.isArray(body.ai.profiles)) {
      patch.profiles = body.ai.profiles
        .filter((p: unknown): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
        .slice(0, 20)
        .map((p: Record<string, unknown>) => ({
          id: typeof p.id === "string" ? p.id : undefined,
          name: typeof p.name === "string" ? p.name : undefined,
          baseUrl: typeof p.baseUrl === "string" ? p.baseUrl : undefined,
          model: typeof p.model === "string" ? p.model : undefined,
          apiKey:
            typeof p.apiKey === "string" && p.apiKey.trim().length > 0
              ? p.apiKey
              : undefined,
          clearApiKey: p.clearApiKey === true,
        }));
    }
    if (typeof body.ai.apiKey === "string" && body.ai.apiKey.trim().length > 0) {
      patch.apiKey = body.ai.apiKey;
    } else if (body.ai.clearApiKey === true) {
      patch.apiKey = "";
    }
    saveAiSettings(patch);
  }

  if (body.tts && typeof body.tts === "object") {
    const patch: Record<string, unknown> = {};
    if (VALID_PROVIDERS.has(body.tts.provider)) {
      patch.provider = body.tts.provider;
    }
    if (typeof body.tts.edgeVoice === "string")
      patch.edgeVoice = body.tts.edgeVoice;
    if (typeof body.tts.openaiBaseUrl === "string")
      patch.openaiBaseUrl = body.tts.openaiBaseUrl;
    if (
      typeof body.tts.openaiApiKey === "string" &&
      body.tts.openaiApiKey.trim().length > 0
    ) {
      patch.openaiApiKey = body.tts.openaiApiKey;
    } else if (body.tts.clearOpenaiApiKey === true) {
      patch.openaiApiKey = "";
    }
    if (typeof body.tts.openaiModel === "string")
      patch.openaiModel = body.tts.openaiModel;
    if (typeof body.tts.openaiVoice === "string")
      patch.openaiVoice = body.tts.openaiVoice;
    if (typeof body.tts.deepgramBaseUrl === "string")
      patch.deepgramBaseUrl = body.tts.deepgramBaseUrl;
    if (
      typeof body.tts.deepgramApiKey === "string" &&
      body.tts.deepgramApiKey.trim().length > 0
    ) {
      patch.deepgramApiKey = body.tts.deepgramApiKey;
    } else if (body.tts.clearDeepgramApiKey === true) {
      patch.deepgramApiKey = "";
    }
    if (typeof body.tts.deepgramVoice === "string")
      patch.deepgramVoice = body.tts.deepgramVoice;
    if (typeof body.tts.rate === "number") patch.rate = body.tts.rate;
    const pitch = clampNum(body.tts.pitch, -20, 20);
    if (pitch !== undefined) patch.pitch = Math.round(pitch);
    const volume = clampNum(body.tts.volume, 0.2, 1);
    if (volume !== undefined) patch.volume = Math.round(volume * 100) / 100;
    const sentencePauseMs = clampNum(body.tts.sentencePauseMs, 0, 1200);
    if (sentencePauseMs !== undefined) {
      patch.sentencePauseMs = Math.round(sentencePauseMs);
    }
    if (typeof body.tts.fallbackToBrowser === "boolean") {
      patch.fallbackToBrowser = body.tts.fallbackToBrowser;
    }
    if (typeof body.tts.cleanTextForSpeech === "boolean") {
      patch.cleanTextForSpeech = body.tts.cleanTextForSpeech;
    }
    if (
      body.tts.codeBlockMode === "skip" ||
      body.tts.codeBlockMode === "announce" ||
      body.tts.codeBlockMode === "read"
    ) {
      patch.codeBlockMode = body.tts.codeBlockMode;
    }
    if (typeof body.tts.resumeBacktrack === "boolean") {
      patch.resumeBacktrack = body.tts.resumeBacktrack;
    }
    const sleepFadeOutSec = clampNum(body.tts.sleepFadeOutSec, 0, 60);
    if (sleepFadeOutSec !== undefined) {
      patch.sleepFadeOutSec = Math.round(sleepFadeOutSec);
    }
    if (typeof body.tts.semanticPauses === "boolean") {
      patch.semanticPauses = body.tts.semanticPauses;
    }
    if (typeof body.tts.autoLanguageVoice === "boolean") {
      patch.autoLanguageVoice = body.tts.autoLanguageVoice;
    }
    if (typeof body.tts.autoEnglishVoice === "string") {
      patch.autoEnglishVoice = body.tts.autoEnglishVoice.trim().slice(0, 120);
    }
    if (typeof body.tts.autoJapaneseVoice === "string") {
      patch.autoJapaneseVoice = body.tts.autoJapaneseVoice.trim().slice(0, 120);
    }
    if (typeof body.tts.dialogueVoiceEnabled === "boolean") {
      patch.dialogueVoiceEnabled = body.tts.dialogueVoiceEnabled;
    }
    if (typeof body.tts.dialogueVoice === "string") {
      patch.dialogueVoice = body.tts.dialogueVoice.trim().slice(0, 120);
    }
    if (Array.isArray(body.tts.pronunciationRules)) {
      patch.pronunciationRules = sanitizePronunciationRules(
        body.tts.pronunciationRules
      );
    }
    saveTtsSettings(patch);
  }

  if (body.koreader && typeof body.koreader === "object") {
    const patch: Parameters<typeof saveKoreaderSettings>[0] = {};
    if (typeof body.koreader.enabled === "boolean") {
      patch.enabled = body.koreader.enabled;
    }
    if (typeof body.koreader.username === "string") {
      patch.username = body.koreader.username;
    }
    if (typeof body.koreader.allowRegistration === "boolean") {
      patch.allowRegistration = body.koreader.allowRegistration;
    }
    if (body.koreader.clearPassword === true) {
      patch.clearPassword = true;
    } else if (
      typeof body.koreader.password === "string" &&
      body.koreader.password.trim().length > 0
    ) {
      patch.rawPassword = body.koreader.password;
    }
    saveKoreaderSettings(patch);
  }

  if (body.mcp && typeof body.mcp === "object") {
    const patch: Parameters<typeof saveMcpSettings>[0] = {};
    if (typeof body.mcp.enabled === "boolean") {
      patch.enabled = body.mcp.enabled;
    }
    if (typeof body.mcp.allowWrites === "boolean") {
      patch.allowWrites = body.mcp.allowWrites;
    }
    if (body.mcp.rotateToken === true) {
      patch.rotateToken = true;
    }
    saveMcpSettings(patch);
  }

  let updatedPassword: string | null = null;
  if (
    typeof body.accessPassword === "string" &&
    !process.env.ACCESS_PASSWORD?.trim()
  ) {
    const trimmed = body.accessPassword.trim();
    updatedPassword = trimmed;
    setSettingRaw("access_password", trimmed);
  }

  const res = NextResponse.json({
    reader: getReaderSettings(),
    ai: toPublicAiSettings(),
    tts: toPublicTtsSettings(),
    koreader: toPublicKoreaderSettings(),
    mcp: toPublicMcpSettings(),
    hasPassword: getActivePassword().length > 0,
    envPasswordLocked: Boolean(process.env.ACCESS_PASSWORD?.trim()),
  });

  if (updatedPassword !== null) {
    if (updatedPassword.length > 0) {
      res.cookies.set(AUTH_COOKIE_NAME, signAuthToken(updatedPassword), {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 60 * 60 * 24 * 30,
      });
    } else {
      res.cookies.delete(AUTH_COOKIE_NAME);
    }
  }

  return res;
}
