import { isSafeRegexPattern } from "./regex-safety";
import type {
  TextFilterRule,
  TtsChunkKind,
  TtsChunkMeta,
  TtsPronunciationRule,
} from "./types";

const MAX_PRONUNCIATION_RULES = 50;
const HEADING_MARKER = "\uE000H\uE001";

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
  const clamped = Math.round(
    Math.max(-20, Math.min(20, Number.isFinite(pitchHz) ? pitchHz : 0))
  );
  return clamped >= 0 ? `+${clamped}Hz` : `${clamped}Hz`;
}

export function formatBrowserPitch(pitchHz: number): number {
  const clamped = Math.max(
    -20,
    Math.min(20, Number.isFinite(pitchHz) ? pitchHz : 0)
  );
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
    const hasHeading = raw.includes(HEADING_MARKER);
    let para = raw.replaceAll(HEADING_MARKER, "").trim();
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
    out.push(hasHeading ? `${HEADING_MARKER}${para}` : para);
  }
  return out;
}

const ABBREV_DOT_PLACEHOLDER = "\uE002";
const KNOWN_ABBREV_RE =
  /\b(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|Ph\.D|U\.S|U\.K|No|Vol|Fig|Ch|p|pp)\./gi;
const DECIMAL_DOT_RE = /(?<=\d)\.(?=\d)/g;
const INITIAL_DOT_RE = /\b([A-Z])\.(?=\s*[A-Z]\.?)/g;
const SENTENCE_END_RE =
  /(?:[。！？；…]+|[!?;]+|\.{3,}|\.(?=\s|$|["'”’」』》）\)\]]))[”’」』》）\)\]"']*/g;

/**
 * Splits a paragraph into natural sentences across both CJK and English in strict O(N) time:
 * - Splits on CJK `。！？；…` AND English `.!?;` / `...` (excluding abbreviations, decimals,
 *   URLs/domains/extensions like `Node.js`, and initials like `J.K.` / `J. K.`)
 * - Keeps trailing closing quotes/brackets (`”’」』》）)]"'`) attached to the preceding sentence
 * - Slices strictly between matches so no characters can ever be silently dropped
 */
export function splitIntoSentences(para: string): string[] {
  if (!para.trim()) return [];

  // Protect periods in decimals (including semver 1.2.3), abbreviations, and initials
  const masked = para
    .replace(DECIMAL_DOT_RE, ABBREV_DOT_PLACEHOLDER)
    .replace(KNOWN_ABBREV_RE, (m) =>
      m.replace(/\./g, ABBREV_DOT_PLACEHOLDER)
    )
    .replace(INITIAL_DOT_RE, `$1${ABBREV_DOT_PLACEHOLDER}`);

  const sentences: string[] = [];
  SENTENCE_END_RE.lastIndex = 0;

  let m: RegExpExecArray | null;
  let lastEnd = 0;
  while ((m = SENTENCE_END_RE.exec(masked)) !== null) {
    const end = SENTENCE_END_RE.lastIndex;
    const piece = masked
      .slice(lastEnd, end)
      .replaceAll(ABBREV_DOT_PLACEHOLDER, ".")
      .trim();
    lastEnd = end;
    if (!piece) continue;
    // If piece is only stray closing punctuation, merge onto previous sentence
    if (
      sentences.length > 0 &&
      /^[”’」』》）\)\]"'.,;:!?。！？；…]+$/.test(piece)
    ) {
      sentences[sentences.length - 1] += piece;
    } else {
      sentences.push(piece);
    }
  }

  if (lastEnd < masked.length) {
    const rest = masked
      .slice(lastEnd)
      .replaceAll(ABBREV_DOT_PLACEHOLDER, ".")
      .trim();
    if (rest) {
      if (
        sentences.length > 0 &&
        /^[”’」』》）\)\]"'.,;:!?。！？；…]+$/.test(rest)
      ) {
        sentences[sentences.length - 1] += rest;
      } else {
        sentences.push(rest);
      }
    }
  }

  if (sentences.length === 0) {
    return [para.trim()];
  }
  return sentences;
}

/**
 * Splits an over-long piece into <= maxLen chunks without slicing inside ASCII words.
 */
function splitLongPieceAtWordBoundary(piece: string, maxLen: number): string[] {
  const out: string[] = [];
  let cursor = piece.trim();
  while (cursor.length > maxLen) {
    let cut = maxLen;
    // If cutting inside an ASCII word/number, walk back to nearest space
    if (
      /[a-zA-Z0-9]/.test(cursor[cut - 1] || "") &&
      /[a-zA-Z0-9]/.test(cursor[cut] || "")
    ) {
      const lastSpace = cursor.lastIndexOf(" ", cut);
      if (lastSpace > Math.floor(maxLen * 0.45)) {
        cut = lastSpace;
      }
    }
    const head = cursor.slice(0, cut).trim();
    if (head) out.push(head);
    cursor = cursor.slice(cut).trim();
  }
  if (cursor) out.push(cursor);
  return out;
}

/**
 * Splits a single paragraph text into <= maxLen natural chunks.
 */
function chunkSingleParagraph(para: string, maxLen: number): string[] {
  const trimmed = para.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxLen) return [trimmed];

  const sentences = splitIntoSentences(trimmed);
  const chunks: string[] = [];
  let buf = "";

  for (const sentence of sentences) {
    if (sentence.length > maxLen) {
      if (buf) {
        chunks.push(buf);
        buf = "";
      }
      const subParts = sentence
        .split(/(?<=[，,、：:][”’」』》）\)\]]*)\s*/)
        .filter(Boolean);
      let subBuf = "";
      for (const part of subParts) {
        const joiner =
          subBuf &&
          /[a-zA-Z0-9.,;:!?]$/.test(subBuf) &&
          /^[a-zA-Z0-9]/.test(part)
            ? " "
            : "";
        if ((subBuf + joiner + part).length <= maxLen) {
          subBuf += joiner + part;
        } else {
          if (subBuf) chunks.push(subBuf);
          if (part.length > maxLen) {
            chunks.push(...splitLongPieceAtWordBoundary(part, maxLen));
            subBuf = "";
          } else {
            subBuf = part;
          }
        }
      }
      if (subBuf) chunks.push(subBuf);
      continue;
    }

    const sep =
      buf && /[a-zA-Z0-9.!?;:"')]$/.test(buf) && /^[a-zA-Z0-9"'(]/.test(sentence)
        ? " "
        : "";
    if ((buf ? buf.length + sep.length : 0) + sentence.length <= maxLen) {
      buf = buf ? `${buf}${sep}${sentence}` : sentence;
    } else {
      if (buf) chunks.push(buf);
      buf = sentence;
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

const STANDALONE_HEADING_RE =
  /^(?:第[零一二三四五六七八九十百千万0-9]+[章节回卷部节篇讲集]|Chapter\s+\d+|Part\s+\d+|Prologue|Epilogue|序言?|引言|前言|楔子|尾声|后记|番外)(?:[\s：:·\-—].{0,48})?$/i;

const DIALOGUE_SEGMENT_RE =
  /(“[^”]{4,600}”|「[^」]{4,600}」|『[^』]{4,600}』|"[^"\n]{8,600}")/g;

function splitParagraphDialogueSegments(
  para: string
): Array<{ text: string; kind: "narration" | "dialogue" }> {
  const segments: Array<{ text: string; kind: "narration" | "dialogue" }> = [];
  let lastIndex = 0;
  DIALOGUE_SEGMENT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = DIALOGUE_SEGMENT_RE.exec(para)) !== null) {
    const before = para.slice(lastIndex, match.index).trim();
    if (before) {
      segments.push({ text: before, kind: "narration" });
    }
    const quoted = match[0].trim();
    if (quoted) {
      segments.push({ text: quoted, kind: "dialogue" });
    }
    lastIndex = match.index + match[0].length;
  }

  const tail = para.slice(lastIndex).trim();
  if (tail) {
    segments.push({ text: tail, kind: "narration" });
  }

  if (segments.length === 0) {
    return [{ text: para.trim(), kind: "narration" }];
  }
  return segments;
}

/**
 * Splits chapter text into natural, speakable chunk items carrying semantic kind
 * (`heading` | `narration` | `dialogue`) and `isParagraphEnd` metadata.
 */
export function splitIntoTtsChunkItems(
  rawText: string,
  opts: {
    maxLen?: number;
    textFilterRules?: TextFilterRule[];
    splitDialogue?: boolean;
  } = {}
): TtsChunkMeta[] {
  const maxLen = opts.maxLen ?? 170;
  const splitDialogue = Boolean(opts.splitDialogue);
  const rawParagraphs = rawText
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const paragraphs = filterParagraphsForTts(rawParagraphs, opts.textFilterRules);
  const out: TtsChunkMeta[] = [];

  for (const rawPara of paragraphs) {
    const explicitHeading = rawPara.includes(HEADING_MARKER);
    const para = rawPara.replaceAll(HEADING_MARKER, "").trim();
    if (!para) continue;

    const isHeading =
      explicitHeading ||
      (para.length <= 60 && STANDALONE_HEADING_RE.test(para));

    if (isHeading) {
      const pieces = chunkSingleParagraph(para, maxLen);
      pieces.forEach((text, i) => {
        out.push({
          text,
          kind: "heading",
          isParagraphEnd: i === pieces.length - 1,
        });
      });
      continue;
    }

    if (splitDialogue) {
      const segs = splitParagraphDialogueSegments(para);
      const expanded: Array<{ text: string; kind: TtsChunkKind }> = [];
      for (const seg of segs) {
        const pieces = chunkSingleParagraph(seg.text, maxLen);
        for (const text of pieces) {
          expanded.push({ text, kind: seg.kind });
        }
      }
      expanded.forEach((item, i) => {
        out.push({
          text: item.text,
          kind: item.kind,
          isParagraphEnd: i === expanded.length - 1,
        });
      });
    } else {
      const pieces = chunkSingleParagraph(para, maxLen);
      pieces.forEach((text, i) => {
        out.push({
          text,
          kind: "narration",
          isParagraphEnd: i === pieces.length - 1,
        });
      });
    }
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
  return splitIntoTtsChunkItems(rawText, {
    maxLen,
    textFilterRules,
    splitDialogue: false,
  }).map((item) => item.text);
}

/**
 * Detects the dominant spoken script of a sentence for automatic multi-language voice switching.
 */
export function detectSentenceLanguage(text: string): "zh" | "en" | "ja" {
  const kanaCount = (text.match(/[\u3040-\u30ff\u31f0-\u31ff]/g) || []).length;
  const hanCount = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  const latinCount = (text.match(/[a-zA-Z]/g) || []).length;
  const total = kanaCount + hanCount + latinCount;
  if (total === 0) return "zh";
  if (kanaCount >= 2 && kanaCount / total >= 0.15) return "ja";
  if (latinCount >= 6 && latinCount / total >= 0.72) return "en";
  return "zh";
}

/**
 * Picks the optimal Edge voice for a given chunk considering narrator voice,
 * dialogue voice mode, and automatic language matching.
 */
export function resolveVoiceForChunk(params: {
  text: string;
  kind?: TtsChunkKind;
  narratorVoice: string;
  autoLanguageVoice: boolean;
  autoEnglishVoice: string;
  autoJapaneseVoice: string;
  dialogueVoiceEnabled: boolean;
  dialogueVoice: string;
}): { voice: string; badge: string } {
  const lang = detectSentenceLanguage(params.text);

  if (params.autoLanguageVoice) {
    if (lang === "en" && !params.narratorVoice.startsWith("en-")) {
      return {
        voice: params.autoEnglishVoice || "en-US-AriaNeural",
        badge: "EN",
      };
    }
    if (lang === "ja" && !params.narratorVoice.startsWith("ja-")) {
      return {
        voice: params.autoJapaneseVoice || "ja-JP-NanamiNeural",
        badge: "JA",
      };
    }
    if (
      lang === "zh" &&
      !params.narratorVoice.startsWith("zh-") &&
      /[\u3400-\u9fff]/.test(params.text)
    ) {
      return {
        voice: "zh-CN-XiaoxiaoNeural",
        badge: "ZH",
      };
    }
  }

  if (
    params.dialogueVoiceEnabled &&
    params.kind === "dialogue" &&
    params.dialogueVoice &&
    params.dialogueVoice !== params.narratorVoice
  ) {
    return {
      voice: params.dialogueVoice,
      badge: "对白",
    };
  }

  return {
    voice: params.narratorVoice,
    badge: params.kind === "heading" ? "标题" : "",
  };
}

/**
 * Computes natural inter-chunk pause duration in ms:
 * Headings > Paragraph endings > regular sentences.
 */
export function computeSemanticPauseMs(
  basePauseMs: number,
  meta?: Pick<TtsChunkMeta, "kind" | "isParagraphEnd"> | null,
  semanticPauses = true
): number {
  const base = Math.max(0, Math.min(1200, Math.round(basePauseMs || 0)));
  if (base === 0 || !semanticPauses || !meta) return base;
  if (meta.kind === "heading") {
    return Math.min(1200, Math.max(600, Math.round(base * 2.5)));
  }
  if (meta.isParagraphEnd) {
    return Math.min(1000, Math.max(350, Math.round(base * 1.6)));
  }
  return base;
}

/**
 * Builds a minimal valid 8kHz 8-bit unsigned mono PCM silent WAV buffer of exact duration.
 * Used as an audio-session keepalive pause between sentences so iOS/mobile lock-screen
 * playback never drops the audio session or suffers setTimeout throttling.
 */
export function buildSilentWavBytes(durationMs: number): Uint8Array {
  const safeMs = Math.max(40, Math.min(3000, Math.round(durationMs)));
  const sampleRate = 8000;
  const numSamples = Math.max(1, Math.round((sampleRate * safeMs) / 1000));
  const buf = new Uint8Array(44 + numSamples);
  const view = new DataView(buf.buffer);

  // RIFF header
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  view.setUint32(4, 36 + numSamples, true);
  buf.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"
  // fmt chunk
  buf.set([0x66, 0x6d, 0x74, 0x20], 12); // "fmt "
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // 1 channel (mono)
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true); // byteRate = sampleRate * 1 * 1
  view.setUint16(32, 1, true); // blockAlign
  view.setUint16(34, 8, true); // 8 bits per sample
  // data chunk
  buf.set([0x64, 0x61, 0x74, 0x61], 36); // "data"
  view.setUint32(40, numSamples, true);
  // 8-bit unsigned PCM silence is 0x80 (128)
  buf.fill(0x80, 44);

  return buf;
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
  let spoken = text.replaceAll(HEADING_MARKER, "").trim();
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
