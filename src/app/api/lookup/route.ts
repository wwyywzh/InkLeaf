import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { getAiSettings } from "@/lib/db";
import type {
  BilingualTargetLang,
  LookupDefinitionGroup,
  LookupMode,
  LookupResult,
} from "@/lib/types";

export const runtime = "nodejs";

const VALID_MODES = new Set<LookupMode>([
  "dictionary",
  "translate",
  "encyclopedia",
]);
const VALID_LANGS = new Set<BilingualTargetLang>(["zh-CN", "en", "ja"]);
const SINGLE_EN_WORD_RE = /^[a-zA-Z][a-zA-Z'-]{0,40}$/;

const MAX_CACHE = 200;
declare global {
  // eslint-disable-next-line no-var
  var __inkleafLookupCache: Map<string, LookupResult> | undefined;
}

function getLookupCache(): Map<string, LookupResult> {
  if (!global.__inkleafLookupCache) {
    global.__inkleafLookupCache = new Map();
  }
  return global.__inkleafLookupCache;
}

function cacheGet(key: string): LookupResult | undefined {
  const c = getLookupCache();
  const hit = c.get(key);
  if (!hit) return undefined;
  c.delete(key);
  c.set(key, hit);
  return hit;
}

function cacheSet(key: string, val: LookupResult) {
  const c = getLookupCache();
  if (c.has(key)) c.delete(key);
  else if (c.size >= MAX_CACHE) {
    const oldest = c.keys().next().value;
    if (oldest) c.delete(oldest);
  }
  c.set(key, val);
}

function isLocalAiUrl(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    return (
      u.hostname === "127.0.0.1" ||
      u.hostname === "localhost" ||
      u.hostname === "::1" ||
      u.hostname.startsWith("192.168.") ||
      u.hostname.startsWith("10.")
    );
  } catch {
    return false;
  }
}

async function queryFreeEnglishDictionary(
  word: string
): Promise<LookupResult | null> {
  if (process.env.DISABLE_EXTERNAL_DICTIONARY === "1") return null;
  try {
    const res = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(
        word.toLowerCase()
      )}`,
      {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(4500),
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (!Array.isArray(data) || data.length === 0) return null;
    const entry = data[0] as {
      word?: string;
      phonetic?: string;
      phonetics?: Array<{ text?: string; audio?: string }>;
      meanings?: Array<{
        partOfSpeech?: string;
        definitions?: Array<{ definition?: string; example?: string }>;
      }>;
    };

    const phonetic =
      entry.phonetic ||
      entry.phonetics?.find((p) => p.text)?.text ||
      undefined;
    const rawAudio = entry.phonetics?.find((p) => typeof p.audio === "string" && p.audio.trim())?.audio;
    let audioUrl: string | undefined;
    if (rawAudio) {
      try {
        const parsedAudio = new URL(rawAudio.trim());
        if (parsedAudio.protocol === "https:") {
          audioUrl = parsedAudio.toString();
        }
      } catch {
        // ignore invalid audio url
      }
    }

    const groups: LookupDefinitionGroup[] = (entry.meanings || [])
      .slice(0, 4)
      .map((m) => ({
        partOfSpeech: m.partOfSpeech || "",
        definitions: (m.definitions || [])
          .filter((d) => typeof d.definition === "string" && d.definition.trim())
          .slice(0, 3)
          .map((d) => ({
            definition: d.definition!.trim(),
            example: d.example?.trim() || undefined,
          })),
      }))
      .filter((g) => g.definitions.length > 0);

    if (groups.length === 0) return null;
    const firstDef = groups[0].definitions[0]?.definition || "";
    return {
      mode: "dictionary",
      query: word,
      source: "dictionary-api",
      phonetic,
      audioUrl,
      summary: firstDef,
      groups,
    };
  } catch {
    return null;
  }
}

function targetLangLabel(lang: BilingualTargetLang): string {
  if (lang === "en") return "自然地道的英文 (English)";
  if (lang === "ja") return "自然流畅的日语 (日本語)";
  return "自然流畅的简体中文";
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) {
    return NextResponse.json({ error: "缺少查询文本" }, { status: 400 });
  }
  if (text.length > 1200) {
    return NextResponse.json({ error: "单次查词或翻译文本不能超过 1200 字" }, { status: 400 });
  }

  const mode: LookupMode = VALID_MODES.has(body?.mode)
    ? body.mode
    : "dictionary";
  const targetLang: BilingualTargetLang = VALID_LANGS.has(body?.targetLang)
    ? body.targetLang
    : "zh-CN";
  const context =
    typeof body?.context === "string" ? body.context.trim().slice(0, 500) : "";
  const bookTitle =
    typeof body?.bookTitle === "string" ? body.bookTitle.trim().slice(0, 120) : "";
  const profileId =
    typeof body?.profileId === "string" ? body.profileId.trim() : "";

  const aiSettings = getAiSettings();
  const activeProfile =
    (profileId
      ? aiSettings.profiles.find((p) => p.id === profileId)
      : aiSettings.profiles.find((p) => p.id === aiSettings.activeProfileId)) ||
    aiSettings.profiles[0];

  const baseUrl = (activeProfile?.baseUrl || aiSettings.baseUrl || "").trim();
  const apiKey = (activeProfile?.apiKey || aiSettings.apiKey || "").trim();
  const model = (activeProfile?.model || aiSettings.model || "").trim();

  const cacheKey = `${mode}|${targetLang}|${baseUrl}|${model}|${text}|${context.slice(0, 120)}`;
  const cached = cacheGet(cacheKey);
  if (cached) {
    return NextResponse.json({ result: cached, cached: true });
  }

  // 1. Free English dictionary lookup for single English words in dictionary mode
  if (mode === "dictionary" && SINGLE_EN_WORD_RE.test(text)) {
    const dictResult = await queryFreeEnglishDictionary(text);
    if (dictResult) {
      cacheSet(cacheKey, dictResult);
      return NextResponse.json({ result: dictResult, cached: false });
    }
  }

  // 2. AI-powered dictionary / translation / encyclopedia lookup
  const hasAi = Boolean(baseUrl && model && (apiKey || isLocalAiUrl(baseUrl)));
  if (!hasAi) {
    const fallback: LookupResult = {
      mode,
      query: text,
      source: "fallback",
      summary:
        mode === "dictionary"
          ? "未查到离线词典释义，且尚未配置 AI 模型。前往「设置 → AI 伴读」配置接口后即可启用全语种词典、精准翻译与语境百科。"
          : "尚未配置 AI 模型。请前往「设置 → AI 伴读」填写 OpenAI 兼容接口（或本地 Ollama）即可开启即时翻译与百科释义。",
    };
    return NextResponse.json({ result: fallback, cached: false });
  }

  const systemPrompt =
    mode === "translate"
      ? `你是专业文学与学术翻译助手。请将用户输入精准、自然地翻译为${targetLangLabel(targetLang)}。直接输出译文，不要附加多余开场白。`
      : mode === "encyclopedia"
      ? `你是精炼的阅读百科助手。请结合书籍上下文，用 2~4 句简洁清晰的简体中文解释该术语、人物、典故或概念的含义与背景。`
      : `你是精准的电子书词典助手。请给出所查词语或短语的读音/音标（如适用）、简明词性与核心释义，并结合上下文给出 1 句贴合语境的解释，控制在 160 字以内，格式清晰。`;

  const userParts: string[] = [];
  if (bookTitle) userParts.push(`书籍：《${bookTitle}》`);
  if (context && context !== text) userParts.push(`上下文：「${context}」`);
  userParts.push(
    mode === "translate"
      ? `待翻译文本：\n${text}`
      : mode === "encyclopedia"
      ? `待解释概念：\n${text}`
      : `待查词条：\n${text}`
  );

  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 600,
        stream: false,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userParts.join("\n\n") },
        ],
      }),
      signal: AbortSignal.timeout(25_000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return NextResponse.json(
        { error: `AI 查询接口返回 ${res.status}: ${errText.slice(0, 180)}` },
        { status: 502 }
      );
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = (data.choices?.[0]?.message?.content || "").trim();
    if (!content) {
      return NextResponse.json({ error: "AI 未返回有效内容" }, { status: 502 });
    }

    const result: LookupResult = {
      mode,
      query: text,
      source: "ai",
      translation: mode === "translate" ? content : undefined,
      summary: content,
      model,
    };
    cacheSet(cacheKey, result);
    return NextResponse.json({ result, cached: false });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "查词翻译请求失败";
    return NextResponse.json({ error: msg }, { status: 502 });
  }
}
