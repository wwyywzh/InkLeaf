import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { getAiSettings, getBookById } from "@/lib/db";
import {
  getCachedChapterTranslations,
  hashParagraphForTranslation,
  saveChapterTranslations,
} from "@/lib/phase12-db";
import type { BilingualTargetLang } from "@/lib/types";

export const runtime = "nodejs";

const VALID_LANGS = new Set<BilingualTargetLang>(["zh-CN", "en", "ja"]);
const MAX_PARAGRAPHS_PER_BATCH = 12;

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

function targetLangName(lang: BilingualTargetLang): string {
  if (lang === "en") return "English";
  if (lang === "ja") return "日本語 (Japanese)";
  return "简体中文 (Simplified Chinese)";
}

/**
 * Parses model output as either a JSON array of strings or numbered `[1] ...` lines.
 */
function parseBatchTranslationOutput(
  raw: string,
  expectedCount: number
): string[] | null {
  const trimmed = raw.trim();
  // Strip optional markdown code fences
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  // Attempt 1: JSON array or { translations: [...] }
  try {
    const parsed = JSON.parse(unfenced);
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.translations)
      ? parsed.translations
      : null;
    if (arr && arr.length === expectedCount) {
      return arr.map((item: unknown) => String(item ?? "").trim());
    }
  } catch {
    // fall through
  }

  // Attempt 2: extract JSON array substring if prose wrapped it
  const firstBracket = unfenced.indexOf("[");
  const lastBracket = unfenced.lastIndexOf("]");
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    try {
      const parsed = JSON.parse(unfenced.slice(firstBracket, lastBracket + 1));
      if (Array.isArray(parsed) && parsed.length === expectedCount) {
        return parsed.map((item: unknown) => String(item ?? "").trim());
      }
    } catch {
      // fall through
    }
  }

  // Attempt 3: numbered `[1] ...` or `1. ...` blocks
  const numbered = new Array<string>(expectedCount).fill("");
  const lines = unfenced.split(/\r?\n/);
  let currentIdx = -1;
  for (const line of lines) {
    const m = line.match(/^\s*(?:\[(\d+)\]|(\d+)[\.\)）、])\s*(.*)$/);
    if (m) {
      const idx = Number(m[1] || m[2]) - 1;
      if (idx >= 0 && idx < expectedCount) {
        currentIdx = idx;
        numbered[idx] = m[3].trim();
        continue;
      }
    }
    if (currentIdx !== -1 && line.trim()) {
      numbered[currentIdx] = numbered[currentIdx]
        ? `${numbered[currentIdx]}\n${line.trim()}`
        : line.trim();
    }
  }
  if (numbered.every((s) => s.length > 0)) {
    return numbered;
  }

  // Fallback for single paragraph
  if (expectedCount === 1 && unfenced.length > 0) {
    return [unfenced];
  }

  return null;
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const bookId = typeof body?.bookId === "string" ? body.bookId.trim() : "";
  if (!bookId || !getBookById(bookId)) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  const spineIndex =
    typeof body?.spineIndex === "number" && Number.isFinite(body.spineIndex)
      ? Math.max(0, Math.floor(body.spineIndex))
      : 0;
  const targetLang: BilingualTargetLang = VALID_LANGS.has(body?.targetLang)
    ? body.targetLang
    : "zh-CN";
  const force = body?.force === true;
  const profileId =
    typeof body?.profileId === "string" ? body.profileId.trim() : "";

  if (!Array.isArray(body?.paragraphs) || body.paragraphs.length === 0) {
    return NextResponse.json({ error: "缺少待翻译段落" }, { status: 400 });
  }

  const rawParagraphs: string[] = body.paragraphs
    .slice(0, MAX_PARAGRAPHS_PER_BATCH)
    .map((p: unknown) => (typeof p === "string" ? p.trim().slice(0, 1500) : ""));

  const nonEmptyIndices: number[] = [];
  for (let i = 0; i < rawParagraphs.length; i++) {
    if (rawParagraphs[i].length > 0) nonEmptyIndices.push(i);
  }

  if (nonEmptyIndices.length === 0) {
    return NextResponse.json({ error: "待翻译段落为空" }, { status: 400 });
  }

  const hashes: string[] = rawParagraphs.map((p) =>
    p ? hashParagraphForTranslation(p) : ""
  );
  const nonEmptyHashes = nonEmptyIndices.map((idx) => hashes[idx]);
  const cachedMap = force
    ? new Map<string, string>()
    : getCachedChapterTranslations(bookId, spineIndex, targetLang, nonEmptyHashes);

  const translations: string[] = new Array(rawParagraphs.length).fill("");
  const missingIndices: number[] = [];
  let cachedCount = 0;

  for (const idx of nonEmptyIndices) {
    const hit = cachedMap.get(hashes[idx]);
    if (hit) {
      translations[idx] = hit;
      cachedCount++;
    } else {
      missingIndices.push(idx);
    }
  }

  if (missingIndices.length === 0) {
    return NextResponse.json({
      translations,
      cachedCount,
      translatedCount: 0,
      model: "cache",
    });
  }

  const paragraphs = rawParagraphs;

  const aiSettings = getAiSettings();
  const activeProfile =
    (profileId
      ? aiSettings.profiles.find((p) => p.id === profileId)
      : aiSettings.profiles.find((p) => p.id === aiSettings.activeProfileId)) ||
    aiSettings.profiles[0];

  const baseUrl = (activeProfile?.baseUrl || aiSettings.baseUrl || "").trim();
  const apiKey = (activeProfile?.apiKey || aiSettings.apiKey || "").trim();
  const model = (activeProfile?.model || aiSettings.model || "").trim();

  if (!baseUrl || !model || (!apiKey && !isLocalAiUrl(baseUrl))) {
    return NextResponse.json(
      {
        error: "请先在「设置 → AI 伴读」配置可用的 OpenAI 兼容接口或本地模型",
      },
      { status: 400 }
    );
  }

  const missingTexts = missingIndices.map((idx) => paragraphs[idx]);
  const promptInput = JSON.stringify(missingTexts, null, 2);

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
        max_tokens: 3000,
        stream: false,
        messages: [
          {
            role: "system",
            content: `You are an expert literary translator. Translate each paragraph in the input JSON array into natural, fluent ${targetLangName(
              targetLang
            )}. Return ONLY a valid JSON array of strings with the exact same length (${missingTexts.length}) and order as the input array. Do not add commentary or markdown.`,
          },
          {
            role: "user",
            content: promptInput,
          },
        ],
      }),
      signal: AbortSignal.timeout(45_000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return NextResponse.json(
        { error: `批量翻译接口返回 ${res.status}: ${errText.slice(0, 180)}` },
        { status: 502 }
      );
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = (data.choices?.[0]?.message?.content || "").trim();
    const parsed = parseBatchTranslationOutput(rawContent, missingTexts.length);
    if (!parsed) {
      return NextResponse.json(
        { error: "模型返回的翻译格式无法解析，请重试" },
        { status: 502 }
      );
    }

    const toSave: Array<{ hash: string; translatedText: string }> = [];
    for (let i = 0; i < missingIndices.length; i++) {
      const targetIdx = missingIndices[i];
      const translated = parsed[i] || "";
      translations[targetIdx] = translated;
      if (translated) {
        toSave.push({ hash: hashes[targetIdx], translatedText: translated });
      }
    }
    saveChapterTranslations(bookId, spineIndex, targetLang, toSave);

    return NextResponse.json({
      translations,
      cachedCount: paragraphs.length - missingIndices.length,
      translatedCount: missingIndices.length,
      model,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "双语翻译请求失败";
    return NextResponse.json({ error: msg }, { status: 502 });
  }
}
