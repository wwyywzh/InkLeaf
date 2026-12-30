import { HighlightColor } from "./types";

export type QuoteCardThemeId = "paper" | "ink" | "sepia" | "minimal";
export type QuoteCardLayout = "auto" | "portrait" | "square";

export interface QuoteCardData {
  text: string;
  note?: string;
  bookTitle: string;
  bookAuthor?: string;
  chapterTitle?: string;
  color?: HighlightColor;
  createdAt?: number;
}

export interface QuoteCardOptions {
  theme: QuoteCardThemeId;
  layout: QuoteCardLayout;
  showNote: boolean;
  showMeta: boolean;
  showColorAccent: boolean;
  showWatermark: boolean;
}

interface CardThemePalette {
  id: QuoteCardThemeId;
  label: string;
  outerBg: string;
  cardBg: string;
  cardBorder: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  noteBg: string;
  noteBorder: string;
  quoteMark: string;
  divider: string;
  accentDefault: string;
  swatchBg: string;
  swatchFg: string;
}

export const QUOTE_CARD_THEMES: CardThemePalette[] = [
  {
    id: "paper",
    label: "宣纸白",
    outerBg: "#EFECE6",
    cardBg: "#FAF8F4",
    cardBorder: "#E5E0D8",
    textPrimary: "#1A1918",
    textSecondary: "#4B4843",
    textMuted: "#87827A",
    noteBg: "#F3EFE8",
    noteBorder: "#DDD6CB",
    quoteMark: "rgba(26, 25, 24, 0.11)",
    divider: "#E4DFD6",
    accentDefault: "#1A1918",
    swatchBg: "#FAF8F4",
    swatchFg: "#1A1918",
  },
  {
    id: "ink",
    label: "极简墨黑",
    outerBg: "#0B0B0A",
    cardBg: "#151514",
    cardBorder: "#292826",
    textPrimary: "#F4F2ED",
    textSecondary: "#C5C1B8",
    textMuted: "#85817A",
    noteBg: "#1F1E1C",
    noteBorder: "#32302D",
    quoteMark: "rgba(244, 242, 237, 0.10)",
    divider: "#2A2926",
    accentDefault: "#E6E2D8",
    swatchBg: "#151514",
    swatchFg: "#F4F2ED",
  },
  {
    id: "sepia",
    label: "旧书米黄",
    outerBg: "#E6DBC7",
    cardBg: "#F4ECDC",
    cardBorder: "#DDD0B8",
    textPrimary: "#2D2418",
    textSecondary: "#5A4B37",
    textMuted: "#8B7961",
    noteBg: "#ECE1CD",
    noteBorder: "#D6C5A7",
    quoteMark: "rgba(45, 36, 24, 0.11)",
    divider: "#DBCBB0",
    accentDefault: "#6B4F30",
    swatchBg: "#F4ECDC",
    swatchFg: "#2D2418",
  },
  {
    id: "minimal",
    label: "纯白刊物",
    outerBg: "#F4F4F5",
    cardBg: "#FFFFFF",
    cardBorder: "#E4E4E7",
    textPrimary: "#111111",
    textSecondary: "#3F3F46",
    textMuted: "#71717A",
    noteBg: "#F8F8FA",
    noteBorder: "#E4E4E7",
    quoteMark: "rgba(17, 17, 17, 0.08)",
    divider: "#E4E4E7",
    accentDefault: "#111111",
    swatchBg: "#FFFFFF",
    swatchFg: "#111111",
  },
];

const HIGHLIGHT_ACCENT_HEX: Record<HighlightColor, string> = {
  yellow: "#D99B26",
  green: "#2E9E6E",
  blue: "#3482C7",
  pink: "#D25573",
};

const SERIF_FONT_STACK =
  '"Noto Serif SC", "Source Han Serif SC", "LXGW WenKai GB Screen", "Songti SC", "STSong", Georgia, serif';
const SANS_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';

const OPENING_PUNCT = new Set(["（", "《", "「", "『", "【", "“", "‘", "(", "["]);
const CLOSING_PUNCT = new Set([
  "，",
  "。",
  "、",
  "；",
  "：",
  "？",
  "！",
  "）",
  "》",
  "」",
  "』",
  "】",
  "”",
  "’",
  "…",
  "—",
  ",",
  ".",
  ";",
  ":",
  "?",
  "!",
  ")",
  "]",
]);

const MAX_AUTO_HEIGHT = 6000;

function isAsciiWordChar(ch: string): boolean {
  return /[A-Za-z0-9'\-]/.test(ch);
}

function appendEllipsisByCodePoints(
  ctx: CanvasRenderingContext2D,
  line: string,
  maxWidth: number
): string {
  const chars = Array.from(line.trimEnd());
  if (chars.length === 0) return "…";
  while (chars.length > 1 && ctx.measureText(`${chars.join("")}…`).width > maxWidth) {
    chars.pop();
  }
  return `${chars.join("")}…`;
}

function truncateSingleLine(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  return appendEllipsisByCodePoints(ctx, text, maxWidth);
}

function splitLongToken(
  ctx: CanvasRenderingContext2D,
  prefix: string,
  token: string,
  maxWidth: number,
  lines: string[]
): string {
  let chunk = prefix;
  for (const cp of Array.from(token)) {
    if (chunk && ctx.measureText(chunk + cp).width > maxWidth) {
      lines.push(chunk);
      chunk = cp;
    } else {
      chunk += cp;
    }
  }
  return chunk;
}

/**
 * Wraps mixed CJK + Latin text accurately for Canvas rendering using Unicode
 * code points so emojis and CJK Extension B characters are never split.
 */
function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  overhangTolerance = 18
): string[] {
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trimEnd();
    if (!trimmed) {
      lines.push("");
      continue;
    }

    const cps = Array.from(trimmed);
    const tokens: string[] = [];
    let i = 0;
    while (i < cps.length) {
      const ch = cps[i];
      if (isAsciiWordChar(ch)) {
        let j = i + 1;
        while (j < cps.length && isAsciiWordChar(cps[j])) j++;
        tokens.push(cps.slice(i, j).join(""));
        i = j;
      } else {
        tokens.push(ch);
        i++;
      }
    }

    let current = "";
    for (const token of tokens) {
      if (!current && token === " ") continue;
      const candidate = current + token;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
        continue;
      }

      // Keep closing punctuation on current line if overhang fits inside padding
      if (current && token.length === 1 && CLOSING_PUNCT.has(token)) {
        if (ctx.measureText(candidate).width <= maxWidth + overhangTolerance) {
          lines.push(candidate);
          current = "";
          continue;
        }
      }

      if (current) {
        const curChars = Array.from(current);
        const lastChar = curChars[curChars.length - 1];
        if (curChars.length > 1 && OPENING_PUNCT.has(lastChar)) {
          lines.push(curChars.slice(0, -1).join("").trimEnd());
          const nextToken = token === " " ? "" : token;
          if (ctx.measureText(lastChar + nextToken).width <= maxWidth) {
            current = lastChar + nextToken;
          } else {
            current = splitLongToken(ctx, lastChar, nextToken, maxWidth, lines);
          }
          continue;
        }
        lines.push(current.trimEnd());
        const nextToken = token === " " ? "" : token;
        if (ctx.measureText(nextToken).width <= maxWidth) {
          current = nextToken;
        } else {
          current = splitLongToken(ctx, "", nextToken, maxWidth, lines);
        }
      } else {
        current = splitLongToken(ctx, "", token, maxWidth, lines);
      }
    }

    if (current) {
      lines.push(current.trimEnd());
    }
  }

  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function formatCardDate(ts?: number): string {
  const d = new Date(ts || Date.now());
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
}

export function renderQuoteCardToCanvas(
  canvas: HTMLCanvasElement,
  data: QuoteCardData,
  options: QuoteCardOptions
): void {
  const palette =
    QUOTE_CARD_THEMES.find((t) => t.id === options.theme) ||
    QUOTE_CARD_THEMES[0];
  const accentColor =
    options.showColorAccent && data.color
      ? HIGHLIGHT_ACCENT_HEX[data.color]
      : palette.accentDefault;

  const width = 1080;
  const outerPad = 56;
  const cardX = outerPad;
  const cardW = width - outerPad * 2;
  const innerPadX = 76;
  const innerPadTop = 84;
  const innerPadBottom = 68;
  const textMaxW = cardW - innerPadX * 2;

  // Shared note-box geometry constants (identical for measurement & drawing)
  const noteGapTop = 36;
  const noteBoxPadY = 24;
  const noteBoxPadX = 24;
  const noteLabelH = 28;

  const quoteText = (data.text || "").trim() || "（暂无摘录正文）";
  const noteText = options.showNote ? (data.note || "").trim() : "";

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  // Measure watermark width dynamically so footer never collides with it
  const watermarkText = "墨笺 · InkLeaf";
  ctx.font = `500 21px ${SERIF_FONT_STACK}`;
  const watermarkReserveW = options.showWatermark
    ? Math.ceil(ctx.measureText(watermarkText).width) + 28
    : 0;
  const footerLineMaxW = Math.max(240, textMaxW - watermarkReserveW);

  // Measure footer lines first (fixed independent of quote wrapping)
  const bookTitleLine = `《${(data.bookTitle || "未命名书籍").trim()}》`;
  const authorClean = (data.bookAuthor || "").trim();
  const chapterClean = options.showMeta ? (data.chapterTitle || "").trim() : "";
  const dateStr = options.showMeta ? formatCardDate(data.createdAt) : "";

  ctx.font = `600 28px ${SERIF_FONT_STACK}`;
  let titleLines = wrapTextLines(ctx, bookTitleLine, footerLineMaxW, 12);
  if (titleLines.length > 2) {
    titleLines = [
      titleLines[0],
      appendEllipsisByCodePoints(ctx, titleLines[1], footerLineMaxW),
    ];
  }

  const topHeaderH = 62;
  const footerDividerGap = 56;
  const footerContentH =
    titleLines.length * 40 +
    (authorClean ? 34 : 0) +
    (chapterClean || dateStr ? 34 : 0);

  // Adaptive quote & note sizing
  const quoteLen = Array.from(quoteText).length;
  let quoteFontSize = 40;
  if (quoteLen > 360) quoteFontSize = 30;
  else if (quoteLen > 220) quoteFontSize = 33;
  else if (quoteLen > 110) quoteFontSize = 36;
  else if (quoteLen < 40) quoteFontSize = 44;

  if (options.layout === "square" && quoteLen > 180) {
    quoteFontSize = Math.min(quoteFontSize, 31);
  }

  const noteFontSize = 27;
  const noteLineHeight = Math.round(noteFontSize * 1.6);
  const noteTextMaxW = textMaxW - noteBoxPadX * 2;

  ctx.font = `400 ${noteFontSize}px ${SANS_FONT_STACK}`;
  let noteLines = noteText
    ? wrapTextLines(ctx, noteText, noteTextMaxW, 10)
    : [];

  const computeNoteBlockH = (linesCount: number) =>
    linesCount > 0
      ? noteGapTop + noteBoxPadY * 2 + noteLabelH + linesCount * noteLineHeight
      : 0;

  ctx.font = `400 ${quoteFontSize}px ${SERIF_FONT_STACK}`;
  let quoteLines = wrapTextLines(ctx, quoteText, textMaxW, 18);

  const fixedHeight =
    options.layout === "portrait"
      ? 1440
      : options.layout === "square"
        ? 1080
        : null;

  const overheadH =
    outerPad * 2 +
    innerPadTop +
    topHeaderH +
    footerDividerGap +
    footerContentH +
    innerPadBottom;

  if (fixedHeight !== null) {
    // Strictly enforce 1:1 (1080x1080) or 3:4 (1080x1440) aspect ratio
    const maxBodyH = Math.max(180, fixedHeight - overheadH);

    // Clamp note lines first if note is disproportionately long
    const maxNoteLines = options.layout === "square" ? 3 : 5;
    if (noteLines.length > maxNoteLines) {
      ctx.font = `400 ${noteFontSize}px ${SANS_FONT_STACK}`;
      noteLines = noteLines.slice(0, maxNoteLines);
      noteLines[noteLines.length - 1] = appendEllipsisByCodePoints(
        ctx,
        noteLines[noteLines.length - 1],
        noteTextMaxW
      );
    }

    const noteH = computeNoteBlockH(noteLines.length);
    const quoteBudgetH = Math.max(120, maxBodyH - noteH);

    while (
      quoteLines.length * Math.round(quoteFontSize * 1.65) > quoteBudgetH &&
      quoteFontSize > 22
    ) {
      quoteFontSize -= 2;
      ctx.font = `400 ${quoteFontSize}px ${SERIF_FONT_STACK}`;
      quoteLines = wrapTextLines(ctx, quoteText, textMaxW, 18);
    }

    const lineH = Math.round(quoteFontSize * 1.65);
    const maxFitLines = Math.max(2, Math.floor(quoteBudgetH / lineH));
    if (quoteLines.length > maxFitLines) {
      ctx.font = `400 ${quoteFontSize}px ${SERIF_FONT_STACK}`;
      quoteLines = quoteLines.slice(0, maxFitLines);
      quoteLines[quoteLines.length - 1] = appendEllipsisByCodePoints(
        ctx,
        quoteLines[quoteLines.length - 1],
        textMaxW
      );
    }
  } else {
    // Auto mode: cap total canvas height to stay well within Safari/mobile GPU limits
    const maxAutoBodyH = MAX_AUTO_HEIGHT - overheadH;
    const noteH = computeNoteBlockH(noteLines.length);
    const maxQuoteLinesAuto = Math.max(
      10,
      Math.floor((maxAutoBodyH - Math.min(noteH, 1200)) / Math.round(quoteFontSize * 1.65))
    );
    if (quoteLines.length > maxQuoteLinesAuto) {
      ctx.font = `400 ${quoteFontSize}px ${SERIF_FONT_STACK}`;
      quoteLines = quoteLines.slice(0, maxQuoteLinesAuto);
      quoteLines[quoteLines.length - 1] = appendEllipsisByCodePoints(
        ctx,
        quoteLines[quoteLines.length - 1],
        textMaxW
      );
    }
    const remainingForNote = Math.max(
      0,
      maxAutoBodyH - quoteLines.length * Math.round(quoteFontSize * 1.65)
    );
    const maxAutoNoteLines = Math.max(
      2,
      Math.floor((remainingForNote - noteGapTop - noteBoxPadY * 2 - noteLabelH) / noteLineHeight)
    );
    if (noteLines.length > maxAutoNoteLines) {
      ctx.font = `400 ${noteFontSize}px ${SANS_FONT_STACK}`;
      noteLines = noteLines.slice(0, maxAutoNoteLines);
      noteLines[noteLines.length - 1] = appendEllipsisByCodePoints(
        ctx,
        noteLines[noteLines.length - 1],
        noteTextMaxW
      );
    }
  }

  const finalQuoteLineH = Math.round(quoteFontSize * 1.65);
  const quoteBlockH = quoteLines.length * finalQuoteLineH;
  const noteBlockH = computeNoteBlockH(noteLines.length);

  const naturalCardH =
    innerPadTop +
    topHeaderH +
    quoteBlockH +
    noteBlockH +
    footerDividerGap +
    footerContentH +
    innerPadBottom;

  const totalHeight =
    fixedHeight !== null
      ? fixedHeight
      : Math.min(MAX_AUTO_HEIGHT, naturalCardH + outerPad * 2);
  const cardH = totalHeight - outerPad * 2;
  const cardY = outerPad;

  canvas.width = width;
  canvas.height = totalHeight;

  // 1. Outer background
  ctx.fillStyle = palette.outerBg;
  ctx.fillRect(0, 0, width, totalHeight);

  // 2. Card surface with subtle shadow
  ctx.save();
  ctx.shadowColor =
    options.theme === "ink" ? "rgba(0, 0, 0, 0.45)" : "rgba(0, 0, 0, 0.08)";
  ctx.shadowBlur = 36;
  ctx.shadowOffsetY = 14;
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 28);
  ctx.fillStyle = palette.cardBg;
  ctx.fill();
  ctx.restore();

  // Card hairline border
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 28);
  ctx.strokeStyle = palette.cardBorder;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Top subtle accent bar clipped inside card top
  ctx.save();
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 28);
  ctx.clip();
  ctx.fillStyle = accentColor;
  ctx.fillRect(cardX, cardY, cardW, 8);
  ctx.restore();

  // Vertical centering offset when fixed aspect ratio has extra breathing room
  const extraSpace = Math.max(0, cardH - naturalCardH);
  const contentStartY = cardY + innerPadTop + Math.round(extraSpace * 0.36);
  const leftX = cardX + innerPadX;

  // 3. Decorative accent bar + opening quotation mark
  ctx.fillStyle = accentColor;
  drawRoundedRect(ctx, leftX, contentStartY, 44, 6, 3);
  ctx.fill();

  ctx.font = `700 112px Georgia, serif`;
  ctx.fillStyle = palette.quoteMark;
  ctx.textBaseline = "top";
  ctx.fillText("“", cardX + cardW - innerPadX - 64, contentStartY - 34);

  // 4. Quote body
  let cursorY = contentStartY + topHeaderH;
  ctx.font = `400 ${quoteFontSize}px ${SERIF_FONT_STACK}`;
  ctx.fillStyle = palette.textPrimary;
  ctx.textBaseline = "top";

  for (const line of quoteLines) {
    if (line) {
      ctx.fillText(line, leftX, cursorY);
    }
    cursorY += finalQuoteLineH;
  }

  // 5. Optional personal note box (using identical geometry constants as measurement)
  if (noteLines.length > 0) {
    cursorY += noteGapTop;
    const boxH = noteBoxPadY * 2 + noteLabelH + noteLines.length * noteLineHeight;

    drawRoundedRect(ctx, leftX, cursorY, textMaxW, boxH, 14);
    ctx.fillStyle = palette.noteBg;
    ctx.fill();
    ctx.strokeStyle = palette.noteBorder;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Left accent stripe on note box
    ctx.fillStyle = accentColor;
    drawRoundedRect(ctx, leftX, cursorY + 14, 5, boxH - 28, 3);
    ctx.fill();

    ctx.font = `600 20px ${SANS_FONT_STACK}`;
    ctx.fillStyle = palette.textMuted;
    ctx.fillText("批注", leftX + noteBoxPadX, cursorY + noteBoxPadY - 2);

    ctx.font = `400 ${noteFontSize}px ${SANS_FONT_STACK}`;
    ctx.fillStyle = palette.textSecondary;
    let ny = cursorY + noteBoxPadY + noteLabelH;
    for (const nLine of noteLines) {
      if (nLine) {
        ctx.fillText(nLine, leftX + noteBoxPadX, ny);
      }
      ny += noteLineHeight;
    }

    cursorY += boxH;
  }

  // 6. Footer pinned near bottom of card
  const footerBottomY = cardY + cardH - innerPadBottom;
  const footerTopY = footerBottomY - footerContentH;

  // Divider line
  ctx.beginPath();
  ctx.moveTo(leftX, footerTopY - 26);
  ctx.lineTo(cardX + cardW - innerPadX, footerTopY - 26);
  ctx.strokeStyle = palette.divider;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  let fy = footerTopY;
  ctx.font = `600 28px ${SERIF_FONT_STACK}`;
  ctx.fillStyle = palette.textPrimary;
  for (const tLine of titleLines) {
    ctx.fillText(tLine, leftX, fy);
    fy += 40;
  }

  if (authorClean) {
    ctx.font = `400 23px ${SANS_FONT_STACK}`;
    ctx.fillStyle = palette.textSecondary;
    ctx.fillText(truncateSingleLine(ctx, authorClean, footerLineMaxW), leftX, fy + 2);
    fy += 34;
  }

  if (chapterClean || dateStr) {
    const metaStr = [chapterClean, dateStr].filter(Boolean).join(" · ");
    ctx.font = `400 21px ${SANS_FONT_STACK}`;
    ctx.fillStyle = palette.textMuted;
    ctx.fillText(truncateSingleLine(ctx, metaStr, footerLineMaxW), leftX, fy + 4);
  }

  // Discreet InkLeaf colophon mark
  if (options.showWatermark) {
    ctx.save();
    ctx.font = `500 21px ${SERIF_FONT_STACK}`;
    ctx.fillStyle = palette.textMuted;
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillText(
      watermarkText,
      cardX + cardW - innerPadX,
      cardY + cardH - innerPadBottom + 4
    );
    ctx.restore();
  }
}
