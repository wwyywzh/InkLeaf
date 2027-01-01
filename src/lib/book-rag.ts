import fs from "node:fs";
import { getBookPdfPassword, getPdfOcrPagesMap } from "./db";
import { extractEpubChapters } from "./epub-parser";
import { extractPdfPageRange, extractPdfPages } from "./pdf-parser";
import { AiCitation, AiRetrievalCoverage, Book, EpubChapter, ReadingAnchor, SpoilerGranularity } from "./types";

const CJK_CHAR_RE =
  /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const CJK_RUN_RE =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+/g;
const LATIN_WORD_RE = /[a-z0-9]+(?:['’-][a-z0-9]+)*/g;

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "that",
  "with",
  "this",
  "from",
  "have",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "how",
  "why",
  "are",
  "was",
  "is",
  "in",
  "of",
  "to",
  "a",
  "an",
  "的",
  "了",
  "在",
  "是",
  "我",
  "有",
  "和",
  "就",
  "不",
  "人",
  "都",
  "一",
  "一个",
  "上",
  "也",
  "很",
  "到",
  "说",
  "要",
  "去",
  "你",
  "会",
  "着",
  "没有",
  "看",
  "好",
  "自己",
  "这",
  "那",
  "什么",
  "怎么",
  "为什么",
  "请问",
  "一下",
  "关于",
]);

/**
 * CJK-aware token estimation fallback when an OpenAI-compatible provider
 * omits `usage` from streaming chunks.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    if (CJK_CHAR_RE.test(text[i])) cjk += 1;
    else other += 1;
  }
  return Math.max(1, Math.ceil(cjk * 1.45 + other / 3.8));
}

export interface BookPassage {
  ref: string;
  chapterIndex: number;
  chapterTitle: string;
  href: string;
  page?: number;
  blockIndex: number;
  text: string;
  citation: AiCitation;
}

interface RawChunk {
  chapterIndex: number;
  chapterTitle: string;
  href: string;
  page?: number;
  blockIndex: number;
  text: string;
  quoteExact: string;
  tokens: string[];
}

function tokenizeForRetrieval(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];

  // Latin / numeric words
  const latinMatches = lower.match(LATIN_WORD_RE);
  if (latinMatches) {
    for (const word of latinMatches) {
      if (word.length <= 1 || STOP_WORDS.has(word)) continue;
      tokens.push(word);
      // Lightweight English suffix normalization for better semantic recall
      if (word.length > 5 && word.endsWith("ing")) tokens.push(word.slice(0, -3));
      else if (word.length > 4 && word.endsWith("ed")) tokens.push(word.slice(0, -2));
      else if (word.length > 4 && word.endsWith("es")) tokens.push(word.slice(0, -2));
      else if (word.length > 3 && word.endsWith("s")) tokens.push(word.slice(0, -1));
    }
  }

  // CJK character unigrams + bigrams + trigrams
  const cjkRuns = lower.match(CJK_RUN_RE);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      for (let i = 0; i < run.length; i++) {
        const ch = run[i];
        if (!STOP_WORDS.has(ch)) tokens.push(ch);
        if (i + 1 < run.length) {
          const bi = run.slice(i, i + 2);
          if (!STOP_WORDS.has(bi)) tokens.push(bi);
        }
        if (i + 2 < run.length) {
          tokens.push(run.slice(i, i + 3));
        }
      }
    }
  }

  return tokens;
}

function extractCleanQuote(paragraph: string): string {
  const compact = paragraph.replace(/\s+/g, " ").trim();
  if (compact.length <= 96) return compact;
  // Prefer ending at a natural sentence punctuation within 40..110 chars
  const slice = compact.slice(0, 110);
  const punctIdx = Math.max(
    slice.lastIndexOf("。"),
    slice.lastIndexOf("！"),
    slice.lastIndexOf("？"),
    slice.lastIndexOf(". "),
    slice.lastIndexOf("; "),
    slice.lastIndexOf("；")
  );
  if (punctIdx >= 32) {
    return slice.slice(0, punctIdx + 1).trim();
  }
  return slice.slice(0, 88).trim();
}

function chunkChapterText(
  chapter: EpubChapter,
  isPdf: boolean
): RawChunk[] {
  const rawText = (chapter.text || "").trim();
  if (!rawText) return [];

  let paragraphs = rawText
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 0);

  if (paragraphs.length <= 1 && rawText.includes("\n")) {
    paragraphs = rawText
      .split(/\n+/)
      .map((p) => p.replace(/\s+/g, " ").trim())
      .filter((p) => p.length > 0);
  }

  const out: RawChunk[] = [];
  let buffer = "";
  let bufferBlockIdx = 0;

  const flushBuffer = () => {
    const clean = buffer.trim();
    if (!clean) return;
    // Split overly long blocks (> 620 chars) cleanly into sub-passages
    if (clean.length <= 620) {
      out.push({
        chapterIndex: chapter.index,
        chapterTitle: chapter.title || (isPdf ? `第 ${chapter.index + 1} 页` : `第 ${chapter.index + 1} 节`),
        href: chapter.href,
        page: isPdf ? chapter.index + 1 : undefined,
        blockIndex: bufferBlockIdx,
        text: clean,
        quoteExact: extractCleanQuote(clean),
        tokens: tokenizeForRetrieval(clean),
      });
    } else {
      let pos = 0;
      let part = 0;
      while (pos < clean.length) {
        let end = Math.min(clean.length, pos + 540);
        if (end < clean.length) {
          const windowStr = clean.slice(pos, end);
          const breakIdx = Math.max(
            windowStr.lastIndexOf("。"),
            windowStr.lastIndexOf("！"),
            windowStr.lastIndexOf("？"),
            windowStr.lastIndexOf(". "),
            windowStr.lastIndexOf("\n")
          );
          if (breakIdx > 180) {
            end = pos + breakIdx + 1;
          }
        }
        const segment = clean.slice(pos, end).trim();
        if (segment.length >= 16) {
          out.push({
            chapterIndex: chapter.index,
            chapterTitle: chapter.title || (isPdf ? `第 ${chapter.index + 1} 页` : `第 ${chapter.index + 1} 节`),
            href: chapter.href,
            page: isPdf ? chapter.index + 1 : undefined,
            blockIndex: bufferBlockIdx + part,
            text: segment,
            quoteExact: extractCleanQuote(segment),
            tokens: tokenizeForRetrieval(segment),
          });
        }
        pos = end;
        part += 1;
      }
    }
    buffer = "";
  };

  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    if (!buffer) {
      buffer = p;
      bufferBlockIdx = i;
    } else if (buffer.length < 110 && buffer.length + p.length + 2 <= 460) {
      buffer = `${buffer}\n${p}`;
    } else {
      flushBuffer();
      buffer = p;
      bufferBlockIdx = i;
    }
  }
  flushBuffer();

  return out;
}

function buildCitationFromChunk(
  ref: string,
  chunk: RawChunk,
  isPdf: boolean,
  totalChapters: number
): AiCitation {
  const totalProgression =
    totalChapters > 1
      ? Math.round((chunk.chapterIndex / (totalChapters - 1)) * 10000) / 10000
      : 0;
  const anchor: ReadingAnchor = isPdf
    ? {
        version: 1,
        format: "pdf",
        cfi: `pdf:page:${chunk.page ?? chunk.chapterIndex + 1}`,
        page: chunk.page ?? chunk.chapterIndex + 1,
        spineIndex: chunk.chapterIndex,
        totalProgression,
        textQuote: { exact: chunk.quoteExact },
      }
    : {
        version: 1,
        format: "epub",
        href: chunk.href,
        spineIndex: chunk.chapterIndex,
        blockIndex: chunk.blockIndex,
        totalProgression,
        textQuote: { exact: chunk.quoteExact },
      };

  const excerpt =
    chunk.text.length > 130
      ? `${chunk.text.slice(0, 130).trim()}…`
      : chunk.text;

  return {
    ref,
    chapterIndex: chunk.chapterIndex,
    chapterTitle: chunk.chapterTitle,
    href: chunk.href,
    ...(isPdf ? { page: chunk.page ?? chunk.chapterIndex + 1 } : {}),
    blockIndex: chunk.blockIndex,
    excerpt,
    anchor,
  };
}

export interface RetrieveBookPassagesResult {
  passages: BookPassage[];
  citations: AiCitation[];
  formattedContext: string;
  readScopeLabel: string;
  totalChapters: number;
  searchedChapterCount: number;
  coverage: AiRetrievalCoverage;
}

function collapseNonWhitespace(text: string): string {
  return text.replace(/\s+/g, "");
}

function sliceByNonWhitespaceCount(text: string, maxNonWs: number): string {
  if (maxNonWs <= 0) return "";
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (!/\s/.test(text[i])) count += 1;
    if (count > maxNonWs) return text.slice(0, i);
  }
  return text;
}

/**
 * Locate where the reader's currently visible page ends inside the chapter's
 * normalized (whitespace-free) text. Returns the non-whitespace offset of the
 * end of the visible text, or null when it cannot be matched reliably.
 */
function locateVisibleBoundaryEnd(
  chapterText: string,
  visibleText: string
): number | null {
  const normChapter = collapseNonWhitespace(chapterText);
  const normVisible = collapseNonWhitespace(visibleText);
  if (!normVisible || normVisible.length < 4) return null;
  const probes: string[] = [normVisible];
  for (const len of [240, 160, 100, 60, 32, 16]) {
    if (normVisible.length > len) probes.push(normVisible.slice(-len));
  }
  for (const probe of probes) {
    if (probe.length < 4) continue;
    const idx = normChapter.lastIndexOf(probe);
    if (idx >= 0) return idx + probe.length;
  }
  return null;
}

function trimChunkToNonWsLimit(raw: string, maxNonWs: number): string {
  const sliced = sliceByNonWhitespaceCount(raw, maxNonWs).trim();
  if (!sliced) return "";
  // Prefer ending at the last complete sentence/clause near the page boundary
  let lastEnd = -1;
  const candidates = ["。", "！", "？", "；", "…", ". ", "! ", "? ", "; "];
  for (const term of candidates) {
    const idx = sliced.lastIndexOf(term);
    if (idx >= 0) {
      const end = term.endsWith(" ") ? idx + term.length - 1 : idx + 1;
      if (end > lastEnd) lastEnd = end;
    }
  }
  if (lastEnd >= Math.max(8, Math.floor(sliced.length * 0.45))) {
    return sliced.slice(0, lastEnd).trim();
  }
  return sliced;
}

function trimChunksToVisibleBoundary(
  chapter: EpubChapter,
  chunks: RawChunk[],
  visibleText: string
): RawChunk[] | null {
  const boundaryEnd = locateVisibleBoundaryEnd(chapter.text || "", visibleText);
  if (boundaryEnd == null) return null;
  const out: RawChunk[] = [];
  let cursor = 0;
  for (const chunk of chunks) {
    const normLen = collapseNonWhitespace(chunk.text).length;
    const start = cursor;
    const end = cursor + normLen;
    cursor = end;
    if (end <= boundaryEnd) {
      out.push(chunk);
      continue;
    }
    if (start >= boundaryEnd) break;
    const allowed = boundaryEnd - start;
    const clipped = trimChunkToNonWsLimit(chunk.text, allowed);
    if (clipped.length >= 8 && collapseNonWhitespace(clipped).length >= 6) {
      out.push({
        ...chunk,
        text: clipped,
        quoteExact: extractCleanQuote(clipped),
        tokens: tokenizeForRetrieval(clipped),
      });
    }
    break;
  }
  return out;
}

function buildCoverageSummary(params: {
  readScopeLabel: string;
  unitLabel: string;
  searchedChapters: number;
  totalChapters: number;
  totalChunks: number;
  selectedChunks: number;
  selectedChars: number;
  maxPassages: number;
  maxChars: number;
  boundaryApplied: "chapter" | "sentence" | "none";
}): string {
  const parts: string[] = [];
  parts.push(`检索覆盖：${params.readScopeLabel}`);
  parts.push(
    `扫描 ${params.searchedChapters}/${Math.max(params.totalChapters, params.searchedChapters)} ${params.unitLabel}（候选片段 ${params.totalChunks} 个）`
  );
  parts.push(
    `选取 ${params.selectedChunks} 段 / ${params.selectedChars} 字（上限 ${params.maxPassages} 段 / ${params.maxChars} 字）`
  );
  if (params.totalChunks > params.selectedChunks) {
    parts.push("其余候选片段未提供");
  }
  if (params.boundaryApplied === "sentence") {
    parts.push("当前章仅开放至当前页末句");
  }
  return parts.join("；");
}

export async function retrieveBookPassages(params: {
  book: Book;
  filePath: string;
  query?: string;
  currentSpineIndex: number;
  spoilerFree: boolean;
  scope: "book" | "chapter";
  maxPassages?: number;
  maxChars?: number;
  biasMode?: "qa" | "summary" | "recap" | "characters" | "glossary" | "quiz";
  /** Visible text of the reader's current page (used for sentence-level spoiler boundary) */
  visibleText?: string;
  spoilerGranularity?: SpoilerGranularity;
}): Promise<RetrieveBookPassagesResult> {
  const {
    book,
    filePath,
    query = "",
    currentSpineIndex,
    spoilerFree,
    scope,
    maxPassages = 8,
    maxChars = 9500,
    biasMode = "qa",
    visibleText = "",
    spoilerGranularity = "sentence",
  } = params;

  const isPdf =
    book.format === "pdf" || book.file_path.toLowerCase().endsWith(".pdf");

  if (!fs.existsSync(filePath)) {
    return {
      passages: [],
      citations: [],
      formattedContext: "",
      readScopeLabel: "",
      totalChapters: 0,
      searchedChapterCount: 0,
      coverage: {
        scope,
        spoilerFree,
        granularity: spoilerGranularity,
        boundaryApplied: spoilerFree ? "chapter" : "none",
        totalChapters: 0,
        searchedChapters: 0,
        totalChunks: 0,
        selectedChunks: 0,
        maxPassages,
        maxChars,
        selectedChars: 0,
        truncated: false,
        summary: "未能读取书籍文件，未执行检索",
      },
    };
  }

  const safeSpine = Math.max(0, Math.floor(currentSpineIndex));
  let allChapters: EpubChapter[] = [];
  let totalChapters = 0;

  if (isPdf) {
    const pdfOpts = {
      password: getBookPdfPassword(book.id),
      ocrPages: getPdfOcrPagesMap(book.id),
    };
    if (scope === "chapter") {
      // Strictly never cross beyond safeSpine when spoilerFree is active
      const fromIdx = Math.max(0, safeSpine - 1);
      const toIdx = spoilerFree ? safeSpine : safeSpine + 1;
      const res = await extractPdfPageRange(filePath, fromIdx, toIdx, pdfOpts);
      allChapters = res.pages;
      totalChapters = res.totalPages;
    } else if (spoilerFree) {
      // Only parse up to current page (fast AND strictly spoiler-free)
      const res = await extractPdfPageRange(filePath, 0, safeSpine, pdfOpts);
      allChapters = res.pages;
      totalChapters = res.totalPages;
    } else {
      allChapters = await extractPdfPages(filePath, pdfOpts);
      totalChapters = allChapters.length;
    }
  } else {
    const chapters = await extractEpubChapters(filePath);
    totalChapters = chapters.length;
    allChapters = chapters;
  }

  // Hard spoiler-free filter BEFORE chunking & indexing
  let eligibleChapters = allChapters.filter((ch) => {
    if (!ch.text || ch.text.trim().length < 8) return false;
    if (scope === "chapter") {
      if (isPdf) {
        const minIdx = Math.max(0, safeSpine - 1);
        const maxIdx = spoilerFree ? safeSpine : safeSpine + 1;
        return ch.index >= minIdx && ch.index <= maxIdx;
      }
      return ch.index === safeSpine;
    }
    if (spoilerFree) {
      return ch.index <= safeSpine;
    }
    return true;
  });

  // Fallback: if the exact spine index is a cover/empty page in chapter mode, pick nearest read chapter <= safeSpine
  if (eligibleChapters.length === 0 && scope === "chapter") {
    const fallback = allChapters
      .filter((ch) => ch.index <= safeSpine && ch.text && ch.text.trim().length >= 8)
      .slice(-1);
    eligibleChapters = fallback;
  }

  const unitLabel = isPdf ? "页" : "章";
  const clampedBound = Math.min(Math.max(1, totalChapters), safeSpine + 1);

  let boundaryApplied: "chapter" | "sentence" | "none" = spoilerFree
    ? "chapter"
    : "none";
  const chunks: RawChunk[] = [];
  for (const ch of eligibleChapters) {
    let chChunks = chunkChapterText(ch, isPdf);
    if (
      spoilerFree &&
      !isPdf &&
      spoilerGranularity === "sentence" &&
      ch.index === safeSpine &&
      visibleText.trim().length >= 4
    ) {
      const clipped = trimChunksToVisibleBoundary(ch, chChunks, visibleText);
      if (clipped !== null) {
        chChunks = clipped;
        boundaryApplied = "sentence";
      }
    }
    chunks.push(...chChunks);
  }

  const sentenceBoundaryNote =
    boundaryApplied === "sentence" ? "（当前章仅至当前页末句）" : "";
  const readScopeLabel =
    scope === "chapter"
      ? `当前第 ${clampedBound} ${unitLabel}${sentenceBoundaryNote}`
      : spoilerFree
      ? `已读范围（第 1 – ${clampedBound} ${unitLabel}，严防剧透${sentenceBoundaryNote}）`
      : `全书范围（共 ${totalChapters} ${unitLabel}）`;

  if (chunks.length === 0) {
    const emptySummary = buildCoverageSummary({
      readScopeLabel,
      unitLabel,
      searchedChapters: eligibleChapters.length,
      totalChapters,
      totalChunks: 0,
      selectedChunks: 0,
      selectedChars: 0,
      maxPassages,
      maxChars,
      boundaryApplied,
    });
    return {
      passages: [],
      citations: [],
      formattedContext: "",
      readScopeLabel,
      totalChapters,
      searchedChapterCount: eligibleChapters.length,
      coverage: {
        scope,
        spoilerFree,
        granularity: spoilerGranularity,
        boundaryApplied,
        totalChapters,
        searchedChapters: eligibleChapters.length,
        totalChunks: 0,
        selectedChunks: 0,
        maxPassages,
        maxChars,
        selectedChars: 0,
        truncated: false,
        summary: emptySummary,
      },
    };
  }

  let selectedChunks: RawChunk[] = [];
  const trimmedQuery = query.trim();

  if (trimmedQuery && biasMode === "qa") {
    const queryTokens = tokenizeForRetrieval(trimmedQuery);
    const uniqueQueryTokens = Array.from(new Set(queryTokens));
    const lowerQuery = trimmedQuery.toLowerCase();

    // Document frequency across eligible chunks
    const df = new Map<string, number>();
    let totalLen = 0;
    for (const chunk of chunks) {
      totalLen += chunk.tokens.length;
      const seen = new Set(chunk.tokens);
      for (const t of seen) {
        df.set(t, (df.get(t) || 0) + 1);
      }
    }
    const avgDl = Math.max(1, totalLen / chunks.length);
    const N = chunks.length;
    const k1 = 1.5;
    const b = 0.75;

    const scored = chunks.map((chunk, idx) => {
      const tf = new Map<string, number>();
      for (const t of chunk.tokens) {
        tf.set(t, (tf.get(t) || 0) + 1);
      }
      const dl = Math.max(1, chunk.tokens.length);
      let score = 0;

      for (const qt of uniqueQueryTokens) {
        const freq = tf.get(qt) || 0;
        if (freq === 0) continue;
        const docFreq = df.get(qt) || 1;
        const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
        // Weight multi-char CJK bigrams/trigrams & words higher than single CJK chars
        const tokenWeight = qt.length >= 3 ? 1.8 : qt.length === 2 ? 1.45 : 0.7;
        score +=
          tokenWeight *
          idf *
          ((freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * dl) / avgDl)));
      }

      // Direct substring boost for exact names/terms/quotes
      const lowerChunk = chunk.text.toLowerCase();
      if (lowerQuery.length >= 2 && lowerChunk.includes(lowerQuery)) {
        score += 8.0;
      }

      // Gentle recency tie-breaker toward current reading position
      if (chunk.chapterIndex === safeSpine) {
        score += 0.35;
      } else if (Math.abs(chunk.chapterIndex - safeSpine) <= 2) {
        score += 0.12;
      }

      return { chunk, score, idx };
    });

    scored.sort((a, bItem) => bItem.score - a.score || a.idx - bItem.idx);

    const picked: RawChunk[] = [];
    const perChapterCap = scope === "chapter" ? maxPassages : 3;
    const chapterCounts = new Map<number, number>();
    let usedChars = 0;

    for (const item of scored) {
      if (picked.length >= maxPassages) break;
      if (item.score <= 0.15 && picked.length >= 3) break;
      const count = chapterCounts.get(item.chunk.chapterIndex) || 0;
      if (count >= perChapterCap) continue;
      if (usedChars + item.chunk.text.length > maxChars && picked.length > 0) {
        continue;
      }
      picked.push(item.chunk);
      chapterCounts.set(item.chunk.chapterIndex, count + 1);
      usedChars += item.chunk.text.length;
    }

    // Always ensure at least a couple of chunks from current chapter if scores were sparse
    if (picked.length === 0) {
      selectedChunks = chunks.slice(0, Math.min(maxPassages, chunks.length));
    } else {
      // Order selected passages chronologically so the LLM sees narrative order cleanly
      selectedChunks = picked.sort(
        (a, bItem) =>
          a.chapterIndex - bItem.chapterIndex || a.blockIndex - bItem.blockIndex
      );
    }
  } else {
    // Evenly sample representative passages across eligible chunks within char budget
    // (for chapter_summary, quiz, recap, characters, glossary)
    const targetCount = Math.min(maxPassages, chunks.length);
    const chosenIndices = new Set<number>();

    if (chunks.length <= targetCount) {
      for (let i = 0; i < chunks.length; i++) chosenIndices.add(i);
    } else if (biasMode === "characters" || biasMode === "glossary") {
      // Prioritize longer, content-dense chunks evenly spread across read chapters
      const step = chunks.length / targetCount;
      for (let slot = 0; slot < targetCount; slot++) {
        const start = Math.floor(slot * step);
        const end = Math.min(chunks.length, Math.max(start + 1, Math.floor((slot + 1) * step)));
        let bestIdx = start;
        let bestLen = -1;
        for (let i = start; i < end; i++) {
          const score =
            chunks[i].text.length +
            (/[「“"《]/.test(chunks[i].text) ? 120 : 0);
          if (score > bestLen) {
            bestLen = score;
            bestIdx = i;
          }
        }
        chosenIndices.add(bestIdx);
      }
    } else {
      // Uniform sampling keeping start and end anchors
      for (let slot = 0; slot < targetCount; slot++) {
        const idx =
          targetCount === 1
            ? 0
            : Math.round((slot / (targetCount - 1)) * (chunks.length - 1));
        chosenIndices.add(idx);
      }
    }

    let usedChars = 0;
    for (const idx of Array.from(chosenIndices).sort((a, b) => a - b)) {
      const ch = chunks[idx];
      if (usedChars + ch.text.length > maxChars && selectedChunks.length > 0) {
        break;
      }
      selectedChunks.push(ch);
      usedChars += ch.text.length;
    }
  }

  const passages: BookPassage[] = selectedChunks.map((chunk, i) => {
    const ref = `S${i + 1}`;
    const citation = buildCitationFromChunk(ref, chunk, isPdf, totalChapters);
    return {
      ref,
      chapterIndex: chunk.chapterIndex,
      chapterTitle: chunk.chapterTitle,
      href: chunk.href,
      page: chunk.page,
      blockIndex: chunk.blockIndex,
      text: chunk.text,
      citation,
    };
  });

  const formattedContext = passages
    .map(
      (p) =>
        `[${p.ref}] 出处：${p.chapterTitle}${
          p.page ? `（第 ${p.page} 页）` : ""
        }\n${p.text}`
    )
    .join("\n\n");

  const selectedChars = selectedChunks.reduce((sum, c) => sum + c.text.length, 0);
  const coverage: AiRetrievalCoverage = {
    scope,
    spoilerFree,
    granularity: spoilerGranularity,
    boundaryApplied,
    totalChapters,
    searchedChapters: eligibleChapters.length,
    totalChunks: chunks.length,
    selectedChunks: selectedChunks.length,
    maxPassages,
    maxChars,
    selectedChars,
    truncated: chunks.length > selectedChunks.length,
    summary: buildCoverageSummary({
      readScopeLabel,
      unitLabel,
      searchedChapters: eligibleChapters.length,
      totalChapters,
      totalChunks: chunks.length,
      selectedChunks: selectedChunks.length,
      selectedChars,
      maxPassages,
      maxChars,
      boundaryApplied,
    }),
  };

  return {
    passages,
    citations: passages.map((p) => p.citation),
    formattedContext,
    readScopeLabel,
    totalChapters,
    searchedChapterCount: eligibleChapters.length,
    coverage,
  };
}

/**
 * Extracts cited passage references like `[S1]`, `[S2]`, `[S1, S3]`, `【S2】`
 * from an assistant response in order of first appearance.
 */
export function extractCitedRefs(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const bracketRe = /[\[【]([^\]】]{1,40})[\]】]/g;
  let match: RegExpExecArray | null;
  while ((match = bracketRe.exec(text)) !== null) {
    const inner = match[1];
    const refMatches = inner.match(/S\d+/gi);
    if (!refMatches) continue;
    for (const rawRef of refMatches) {
      const norm = rawRef.toUpperCase();
      if (!seen.has(norm)) {
        seen.add(norm);
        found.push(norm);
      }
    }
  }
  return found;
}
