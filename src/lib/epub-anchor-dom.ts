"use client";

import type { ReadingAnchor, ReadingAnchorTextQuote } from "./types";

const BLOCK_SELECTOR =
  "p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, dd, dt, tr";

function normalizeWs(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function extractBlockIndex(
  doc: Document | null | undefined,
  node: Node | null | undefined
): number | undefined {
  if (!doc?.body || !node) return undefined;
  const el =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node.parentElement;
  if (!el) return undefined;
  const block = el.closest(BLOCK_SELECTOR);
  if (!block) return undefined;
  const blocks = doc.body.querySelectorAll(BLOCK_SELECTOR);
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i] === block) return i;
  }
  return undefined;
}

/**
 * Extracts a W3C TextQuoteSelector-like snippet ({ exact, prefix, suffix })
 * around a DOM Range inside an EPUB chapter document.
 */
export function extractTextQuoteFromRange(
  doc: Document | null | undefined,
  range: Range | null | undefined,
  fallbackExact?: string
): ReadingAnchorTextQuote | undefined {
  if (!doc?.body || !range) {
    const clean = fallbackExact ? normalizeWs(fallbackExact).slice(0, 300) : "";
    return clean ? { exact: clean } : undefined;
  }

  const rawExact = normalizeWs(range.toString() || fallbackExact || "");
  if (!rawExact) return undefined;
  const exact = rawExact.slice(0, 300);

  let prefix = "";
  let suffix = "";

  try {
    const preRange = doc.createRange();
    preRange.selectNodeContents(doc.body);
    preRange.setEnd(range.startContainer, range.startOffset);
    const preText = normalizeWs(preRange.toString());
    if (preText.length > 0) {
      prefix = preText.slice(-60);
    }
  } catch {
    // ignore range boundary errors
  }

  try {
    const postRange = doc.createRange();
    postRange.selectNodeContents(doc.body);
    postRange.setStart(range.endContainer, range.endOffset);
    const postText = normalizeWs(postRange.toString());
    if (postText.length > 0) {
      suffix = postText.slice(0, 60);
    }
  } catch {
    // ignore range boundary errors
  }

  return {
    exact,
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
  };
}

/**
 * Builds a redundant ReadingAnchor from an epub.js relocated event and live DOM.
 */
export function buildEpubPositionAnchor(input: {
  cfi?: string;
  href?: string;
  spineIndex?: number;
  displayedPage?: number;
  displayedTotal?: number;
  totalPercentage?: number;
  startRange?: Range | null;
}): ReadingAnchor {
  const progression =
    input.displayedTotal && input.displayedTotal > 1 && input.displayedPage
      ? Math.max(
          0,
          Math.min(1, (input.displayedPage - 1) / (input.displayedTotal - 1))
        )
      : input.displayedTotal === 1
      ? 0
      : undefined;

  const totalProgression =
    typeof input.totalPercentage === "number" &&
    Number.isFinite(input.totalPercentage)
      ? Math.max(0, Math.min(1, input.totalPercentage / 100))
      : undefined;

  let blockIndex: number | undefined;
  let textQuote: ReadingAnchorTextQuote | undefined;

  if (input.startRange) {
    const doc = input.startRange.startContainer.ownerDocument;
    blockIndex = extractBlockIndex(doc, input.startRange.startContainer);

    // Grab ~80 chars starting at the top of the visible screen as fuzzy text anchor
    // (handles both Text and Element startContainer boundaries)
    try {
      if (doc?.body) {
        const boundary = doc.createRange();
        boundary.setStart(
          input.startRange.startContainer,
          input.startRange.startOffset
        );
        boundary.collapse(true);

        const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
        let collected = "";
        let node: Node | null;
        while ((node = walker.nextNode()) && collected.length < 140) {
          const textNode = node as Text;
          const val = textNode.nodeValue || "";
          if (!val) continue;
          if (textNode === input.startRange.startContainer) {
            collected += val.slice(input.startRange.startOffset);
          } else {
            const cmp = boundary.comparePoint(textNode, val.length);
            if (cmp <= 0) continue; // entirely before or at boundary
            const startCmp = boundary.comparePoint(textNode, 0);
            if (startCmp > 0) {
              collected += val;
            }
          }
        }
        const snippet = normalizeWs(collected).slice(0, 80);
        if (snippet.length >= 6) {
          textQuote = { exact: snippet };
        }
      }
    } catch {
      // ignore text snippet extraction failures
    }
  }

  return {
    version: 1,
    format: "epub",
    ...(input.cfi ? { cfi: input.cfi } : {}),
    ...(typeof input.spineIndex === "number"
      ? { spineIndex: Math.max(0, Math.floor(input.spineIndex)) }
      : {}),
    ...(input.href ? { href: input.href } : {}),
    ...(progression !== undefined
      ? { progression: Math.round(progression * 10000) / 10000 }
      : {}),
    ...(totalProgression !== undefined
      ? { totalProgression: Math.round(totalProgression * 10000) / 10000 }
      : {}),
    ...(blockIndex !== undefined ? { blockIndex } : {}),
    ...(textQuote ? { textQuote } : {}),
  };
}

/**
 * Multi-tier DOM lookup inside a rendered chapter document when CFI fails:
 * 1. Exact/fuzzy textQuote match (scoring prefix/suffix when multiple matches exist)
 * 2. Block index match (p/h1..h6/li/blockquote/...)
 */
export function locateAnchorInDocument(
  doc: Document | null | undefined,
  anchor: ReadingAnchor | null | undefined
): { range?: Range; element?: Element } | null {
  if (!doc?.body || !anchor) return null;

  // Tier A: TextQuote search across text nodes
  if (anchor.textQuote?.exact) {
    const targetNorm = normalizeWs(anchor.textQuote.exact);
    if (targetNorm.length >= 3) {
      const nodes: Array<{ node: Text; start: number; end: number }> = [];
      const pieces: string[] = [];
      let cursor = 0;

      const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
      let cur: Node | null;
      while ((cur = walker.nextNode())) {
        const textNode = cur as Text;
        const val = textNode.nodeValue || "";
        if (!val) continue;
        nodes.push({ node: textNode, start: cursor, end: cursor + val.length });
        pieces.push(val);
        cursor += val.length;
      }

      const fullRaw = pieces.join("");
      // Build index map from whitespace-collapsed string back to raw string indices
      const normChars: string[] = [];
      const normToRaw: number[] = [];
      let inSpace = true;
      for (let i = 0; i < fullRaw.length; i++) {
        const ch = fullRaw[i];
        if (/\s/.test(ch)) {
          if (!inSpace) {
            normChars.push(" ");
            normToRaw.push(i);
            inSpace = true;
          }
        } else {
          normChars.push(ch);
          normToRaw.push(i);
          inSpace = false;
        }
      }
      if (normChars.length > 0 && normChars[normChars.length - 1] === " ") {
        normChars.pop();
        normToRaw.pop();
      }
      const fullNorm = normChars.join("");

      const exactFound = fullNorm.indexOf(targetNorm) >= 0;
      const needle = exactFound
        ? targetNorm
        : targetNorm.slice(0, Math.min(40, targetNorm.length));

      let bestIdx = -1;
      let bestScore = -1;
      const prefixTail = anchor.textQuote.prefix
        ? normalizeWs(anchor.textQuote.prefix).slice(-24)
        : "";
      const suffixHead = anchor.textQuote.suffix
        ? normalizeWs(anchor.textQuote.suffix).slice(0, 24)
        : "";

      let from = 0;
      while (needle.length >= 3) {
        const idx = fullNorm.indexOf(needle, from);
        if (idx < 0) break;
        let score = 1;
        if (prefixTail) {
          const before = fullNorm.slice(Math.max(0, idx - prefixTail.length - 4), idx);
          if (before.includes(prefixTail)) score += 4;
        }
        if (suffixHead) {
          const afterPos = exactFound
            ? idx + needle.length
            : idx + targetNorm.length;
          const after = fullNorm.slice(
            Math.max(idx + needle.length, afterPos - 8),
            afterPos + suffixHead.length + 12
          );
          if (after.includes(suffixHead)) score += 4;
        }
        if (score > bestScore) {
          bestScore = score;
          bestIdx = idx;
        }
        from = idx + 1;
      }

      if (bestIdx >= 0 && bestIdx < normToRaw.length && nodes.length > 0) {
        const rawStart = normToRaw[bestIdx];
        const normEndIdx = Math.min(
          normToRaw.length - 1,
          bestIdx + needle.length - 1
        );
        const rawEnd = normToRaw[normEndIdx] + 1;

        // Half-open [start, end) for range start so boundaries land on next node offset 0
        const findStartNodePos = (rawOffset: number) => {
          for (const entry of nodes) {
            if (rawOffset >= entry.start && rawOffset < entry.end) {
              return { node: entry.node, offset: rawOffset - entry.start };
            }
          }
          return null;
        };

        // Half-open (start, end] for range end so boundaries land at prev node end
        const findEndNodePos = (rawOffset: number) => {
          if (rawOffset === 0) {
            return { node: nodes[0].node, offset: 0 };
          }
          for (const entry of nodes) {
            if (rawOffset > entry.start && rawOffset <= entry.end) {
              return { node: entry.node, offset: rawOffset - entry.start };
            }
          }
          return null;
        };

        const startPos = findStartNodePos(rawStart);
        const endPos = findEndNodePos(rawEnd);
        if (startPos && endPos) {
          try {
            const range = doc.createRange();
            range.setStart(startPos.node, startPos.offset);
            range.setEnd(endPos.node, endPos.offset);
            return { range };
          } catch {
            // fall through to blockIndex
          }
        }
      }
    }
  }

  // Tier B: Block index fallback
  if (typeof anchor.blockIndex === "number" && anchor.blockIndex >= 0) {
    const blocks = doc.body.querySelectorAll(BLOCK_SELECTOR);
    if (blocks.length > 0 && anchor.blockIndex < blocks.length) {
      return { element: blocks[anchor.blockIndex] };
    }
    // Out-of-range blockIndex is stale/mismatched: let caller fall back to totalProgression.
    return null;
  }

  return null;
}
