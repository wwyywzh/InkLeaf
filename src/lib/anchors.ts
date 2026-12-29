import { BookFormat, ReadingAnchor, ReadingAnchorTextQuote } from "./types";

const VALID_FORMATS = new Set<BookFormat>(["epub", "pdf", "mobi"]);

function clamp01(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.min(1, Math.round(value * 100000) / 100000));
}

function cleanString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function sanitizeTextQuote(raw: unknown): ReadingAnchorTextQuote | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const exact = cleanString(obj.exact, 400);
  if (!exact) return undefined;
  const prefix = cleanString(obj.prefix, 120);
  const suffix = cleanString(obj.suffix, 120);
  return {
    exact,
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
  };
}

/**
 * Validates and normalizes an untrusted ReadingAnchor object from clients or DB.
 * Returns null if the input carries no usable locator fields.
 */
export function sanitizeAnchor(raw: unknown): ReadingAnchor | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;

  const anchor: ReadingAnchor = { version: 1 };

  if (typeof obj.format === "string" && VALID_FORMATS.has(obj.format as BookFormat)) {
    anchor.format = obj.format as BookFormat;
  }

  const cfi = cleanString(obj.cfi, 512);
  if (cfi) anchor.cfi = cfi;

  if (typeof obj.spineIndex === "number" && Number.isFinite(obj.spineIndex) && obj.spineIndex >= 0) {
    anchor.spineIndex = Math.floor(obj.spineIndex);
  }

  const href = cleanString(obj.href, 512);
  if (href) anchor.href = href;

  const progression = clamp01(obj.progression);
  if (progression !== undefined) anchor.progression = progression;

  const totalProgression = clamp01(obj.totalProgression);
  if (totalProgression !== undefined) anchor.totalProgression = totalProgression;

  if (typeof obj.blockIndex === "number" && Number.isFinite(obj.blockIndex) && obj.blockIndex >= 0) {
    anchor.blockIndex = Math.floor(obj.blockIndex);
  }

  const textQuote = sanitizeTextQuote(obj.textQuote);
  if (textQuote) anchor.textQuote = textQuote;

  if (typeof obj.page === "number" && Number.isFinite(obj.page) && obj.page >= 1) {
    anchor.page = Math.floor(obj.page);
  }

  const hasLocator =
    Boolean(anchor.cfi) ||
    anchor.spineIndex !== undefined ||
    Boolean(anchor.href) ||
    anchor.progression !== undefined ||
    anchor.totalProgression !== undefined ||
    anchor.blockIndex !== undefined ||
    Boolean(anchor.textQuote) ||
    anchor.page !== undefined;

  return hasLocator ? anchor : null;
}

export function parseAnchorJson(raw: string | null | undefined): ReadingAnchor | null {
  if (!raw) return null;
  try {
    return sanitizeAnchor(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function serializeAnchor(raw: unknown): string | null {
  const clean = sanitizeAnchor(raw);
  return clean ? JSON.stringify(clean) : null;
}
