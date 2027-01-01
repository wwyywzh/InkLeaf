import { isSafeRegexPattern } from "./regex-safety";
import type { TextFilterRule, TtsPronunciationRule } from "./types";

const MAX_PRONUNCIATION_RULES = 50;

export function sanitizePronunciationRules(raw: unknown): TtsPronunciationRule[] {
  if (!Array.isArray(raw)) return [];
  const out: TtsPronunciationRule[] = [];
  const seen = new Set<string>();

  for (const item of raw.slice(0, MAX_PRONUNCIATION_RULES)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const pattern =
      typeof obj.pattern === "string" ? obj.pattern.trim().slice(0, 120) : "";
    if (!pattern) continue;
    const replacement =
      typeof obj.replacement === "string" ? obj.replacement.slice(0, 120) : "";
    const isRegex = Boolean(obj.isRegex);

    if (isRegex) {
      if (!isSafeRegexPattern(pattern)) continue;
      try {
        new RegExp(pattern, "g");
      } catch {
        continue;
      }
    }

    const rawId =
      typeof obj.id === "string" && obj.id.trim()
        ? obj.id.trim().slice(0, 64)
        : `pron-${out.length + 1}`;
    const id = seen.has(rawId) ? `${rawId}-${out.length + 1}` : rawId;
    seen.add(id);

    out.push({
      id,
      pattern,
      replacement,
      isRegex,
      enabled: obj.enabled !== false,
    });
  }
  return out;
}

export function formatEdgePitch(pitchHz: number): string {
  const clamped = Math.round(Math.max(-20, Math.min(20, Number.isFinite(pitchHz) ? pitchHz : 0)));
  return clamped >= 0 ? `+${clamped}Hz` : `${clamped}Hz`;
}

export function formatBrowserPitch(pitchHz: number): number {
  const clamped = Math.max(-20, Math.min(20, Number.isFinite(pitchHz) ? pitchHz : 0));
  // Map -20..+20 Hz -> 0.75..1.25 browser Web Speech pitch
  return Math.round((1 + (clamped / 20) * 0.25) * 100) / 100;
}

const DECORATIVE_DIVIDER_RE =
  /^[\s\-_=*~·•—―─━═☆★◆◇■□●○※#]{3,}$/;

function compileSafeFilterRegexes(rules?: TextFilterRule[]): Array<{
  re: RegExp;
  mode: "hide-match" | "hide-paragraph";
}> {
  if (!Array.isArray(rules) || rules.length === 0) return [];
  const compiled: Array<{ re: RegExp; mode: "hide-match" | "hide-paragraph" }> = [];
  for (const r of rules) {
    if (!r || !r.enabled || !r.pattern) continue;
    if (!isSafeRegexPattern(r.pattern)) continue;
    const rawFlags = typeof r.flags === "string" ? r.flags : "g";
    const safeFlags = Array.from(
      new Set(rawFlags.split("").filter((ch) => "gimsu".includes(ch)))
    ).join("");
    const flags = safeFlags.includes("g") ? safeFlags : `${safeFlags}g`;
    try {
      compiled.push({
        re: new RegExp(r.pattern, flags),
        mode: r.mode === "hide-paragraph" ? "hide-paragraph" : "hide-match",
      });
    } catch {
      // ignore invalid regex
    }
  }
  return compiled;
}

/**
 * Filters decorative dividers and user's enabled Phase 10 textFilterRules out of
 * raw paragraphs before chunking so watermark/ad lines are skipped during TTS.
 */
export function filterParagraphsForTts(
  paragraphs: string[],
  textFilterRules?: TextFilterRule[]
): string[] {
  const compiled = compileSafeFilterRegexes(textFilterRules);
  const out: string[] = [];

  for (const raw of paragraphs) {
    let para = raw.trim();
    if (!para) continue;
    if (DECORATIVE_DIVIDER_RE.test(para)) continue;

    let dropPara = false;
    for (const rule of compiled) {
      rule.re.lastIndex = 0;
      if (rule.mode === "hide-paragraph") {
        if (rule.re.test(para)) {
          dropPara = true;
          break;
        }
      } else {
        para = para.replace(rule.re, "").trim();
      }
    }
    if (dropPara || !para || DECORATIVE_DIVIDER_RE.test(para)) continue;
    out.push(para);
  }
  return out;
}

/**
 * Splits chapter text into natural, speakable chunks (~60-170 chars)
 * aligned to paragraph and sentence boundaries, respecting optional filter rules.
 */
export function splitIntoTtsChunks(
  rawText: string,
  maxLen = 170,
  textFilterRules?: TextFilterRule[]
): string[] {
  const rawParagraphs = rawText
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const paragraphs = filterParagraphsForTts(rawParagraphs, textFilterRules);
  const chunks: string[] = [];

  for (const para of paragraphs) {
    if (para.length <= maxLen) {
      chunks.push(para);
      continue;
    }

    const sentences = para
      .split(/(?<=[。！？；…!?;])\s*/)
      .map((s) => s.trim())
      .filter(Boolean);

    let buf = "";
    for (const sentence of sentences) {
      if (sentence.length > maxLen) {
        if (buf) {
          chunks.push(buf);
          buf = "";
        }
        const subParts = sentence.split(/(?<=[，,、：:])\s*/).filter(Boolean);
        let subBuf = "";
        for (const part of subParts) {
          if ((subBuf + part).length <= maxLen) {
            subBuf += part;
          } else {
            if (subBuf) chunks.push(subBuf);
            if (part.length > maxLen) {
              for (let i = 0; i < part.length; i += maxLen) {
                chunks.push(part.slice(i, i + maxLen));
              }
              subBuf = "";
            } else {
              subBuf = part;
            }
          }
        }
        if (subBuf) chunks.push(subBuf);
        continue;
      }

      if ((buf ? buf.length + 1 : 0) + sentence.length <= maxLen) {
        buf = buf ? `${buf} ${sentence}` : sentence;
      } else {
        if (buf) chunks.push(buf);
        buf = sentence;
      }
    }
    if (buf) chunks.push(buf);
  }

  return chunks;
}

const URL_RE = /https?:\/\/[^\s\u4e00-\u9fff\u3000-\u303f\uff00-\uffef)\]}>"'`]+/gi;
const BRACKET_FOOTNOTE_RE = /\[\s*(?:\d{1,3}|注\s*\d{1,3}|[a-zA-Z])\s*\]/g;
const CIRCLED_NUM_RE = /[\u2460-\u2473\u2776-\u277f]/g;
const REPEATED_DECOR_RE = /([\-_=*~·•—―─━═☆★◆◇])\1{2,}/g;
const MAX_SPOKEN_LEN = 3000;

/**
 * Prepares a chunk of text specifically for speech synthesis without modifying
 * the displayed book text or teleprompter captions.
 */
export function preprocessTextForSpeech(
  text: string,
  opts: {
    cleanTextForSpeech?: boolean;
    pronunciationRules?: TtsPronunciationRule[];
  } = {}
): string {
  let spoken = text.trim();
  if (!spoken) return "";

  if (opts.cleanTextForSpeech !== false) {
    spoken = spoken
      .replace(URL_RE, "")
      .replace(BRACKET_FOOTNOTE_RE, "")
      .replace(CIRCLED_NUM_RE, "")
      .replace(REPEATED_DECOR_RE, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  if (Array.isArray(opts.pronunciationRules) && opts.pronunciationRules.length > 0) {
    for (const rule of opts.pronunciationRules) {
      if (!rule || !rule.enabled || !rule.pattern) continue;
      if (rule.isRegex) {
        if (!isSafeRegexPattern(rule.pattern)) continue;
        try {
          const re = new RegExp(rule.pattern, "g");
          // Use replacer function so literal "$" / "$&" in replacement cannot expand or corrupt
          spoken = spoken.replace(re, () => rule.replacement);
        } catch {
          // ignore invalid regex
        }
      } else {
        // Bound plain-text replacement growth before joining to prevent OOM chains
        const parts = spoken.split(rule.pattern);
        if (parts.length > 1) {
          const projected =
            spoken.length +
            (parts.length - 1) * (rule.replacement.length - rule.pattern.length);
          if (projected > MAX_SPOKEN_LEN) {
            let built = parts[0];
            for (let i = 1; i < parts.length; i++) {
              built += rule.replacement + parts[i];
              if (built.length >= MAX_SPOKEN_LEN) {
                built = built.slice(0, MAX_SPOKEN_LEN);
                break;
              }
            }
            spoken = built;
          } else {
            spoken = parts.join(rule.replacement);
          }
        }
      }
      if (spoken.length > MAX_SPOKEN_LEN) {
        spoken = spoken.slice(0, MAX_SPOKEN_LEN);
        break;
      }
    }
  }

  spoken = spoken.replace(/\s{2,}/g, " ").trim();
  if (spoken.length > MAX_SPOKEN_LEN) {
    spoken = spoken.slice(0, MAX_SPOKEN_LEN).trim();
  }
  // If nothing speakable remains (only punctuation/symbols), return empty so caller skips
  if (!/[\p{L}\p{N}]/u.test(spoken)) {
    return "";
  }
  return spoken;
}

/**
 * Estimates remaining listening time in seconds from `fromIndex` to end of `chunks`.
 */
export function estimateChunksDurationSeconds(
  chunks: string[],
  fromIndex: number,
  rate: number,
  pauseMs = 200
): number {
  if (!chunks.length || fromIndex >= chunks.length) return 0;
  const safeRate = Math.max(0.5, Math.min(2.5, Number.isFinite(rate) ? rate : 1));
  const safePauseSec = Math.max(0, Math.min(1.5, pauseMs / 1000));
  let totalSec = 0;
  const start = Math.max(0, fromIndex);

  for (let i = start; i < chunks.length; i++) {
    const c = chunks[i] || "";
    const cjkChars = (c.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
    const otherChars = Math.max(0, c.replace(/\s+/g, "").length - cjkChars);
    // ~4.2 CJK chars/sec, ~13.5 Latin chars/sec at 1.0x
    const baseSec = cjkChars / 4.2 + otherChars / 13.5;
    totalSec += baseSec / safeRate;
    if (i < chunks.length - 1) {
      totalSec += safePauseSec;
    }
  }
  return Math.max(0, Math.round(totalSec));
}
