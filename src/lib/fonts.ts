import fs from "node:fs";
import path from "node:path";
import { FONTS_DIR } from "./db";
import { CustomFontInfo } from "./types";

const ALLOWED_FONT_EXTS = new Set([".woff2", ".woff", ".ttf", ".otf"]);
export const MAX_FONT_FILE_SIZE = 30 * 1024 * 1024; // 30MB

export function isSupportedFontExt(filename: string): boolean {
  const ext = path.extname(filename).toLowerCase();
  return ALLOWED_FONT_EXTS.has(ext);
}

/**
 * Verifies the uploaded binary starts with valid WOFF2, WOFF, OpenType, TrueType, or TTC magic bytes.
 */
export function hasValidFontMagic(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  const b0 = buf[0];
  const b1 = buf[1];
  const b2 = buf[2];
  const b3 = buf[3];
  // wOF2
  if (b0 === 0x77 && b1 === 0x4f && b2 === 0x46 && b3 === 0x32) return true;
  // wOFF
  if (b0 === 0x77 && b1 === 0x4f && b2 === 0x46 && b3 === 0x46) return true;
  // OTTO (OpenType CFF)
  if (b0 === 0x4f && b1 === 0x54 && b2 === 0x54 && b3 === 0x4f) return true;
  // TrueType: 00 01 00 00
  if (b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) return true;
  // Apple TrueType: "true"
  if (b0 === 0x74 && b1 === 0x72 && b2 === 0x75 && b3 === 0x65) return true;
  // TrueType Collection: "ttcf"
  if (b0 === 0x74 && b1 === 0x74 && b2 === 0x63 && b3 === 0x66) return true;
  return false;
}

export function getFontMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case ".woff2":
      return "font/woff2";
    case ".woff":
      return "font/woff";
    case ".otf":
      return "font/otf";
    case ".ttf":
    default:
      return "font/ttf";
  }
}

export function sanitizeFontFilename(rawName: string): string {
  const base = path.basename(rawName).trim();
  const ext = path.extname(base).toLowerCase();
  const stem = base
    .slice(0, base.length - ext.length)
    .replace(/[^\p{L}\p{N}_.-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 80);
  return `${stem || "custom-font"}${ext}`;
}

export function allocateUniqueFontFilename(rawName: string): string {
  fs.mkdirSync(FONTS_DIR, { recursive: true });
  const baseName = sanitizeFontFilename(rawName);
  const ext = path.extname(baseName);
  const stem = baseName.slice(0, baseName.length - ext.length);
  let candidate = baseName;
  let counter = 2;
  while (fs.existsSync(path.join(FONTS_DIR, candidate))) {
    candidate = `${stem}-${counter}${ext}`;
    counter += 1;
  }
  return candidate;
}

export function fontDisplayName(filename: string): string {
  const ext = path.extname(filename);
  return filename
    .slice(0, filename.length - ext.length)
    .replace(/[-_]+/g, " ")
    .trim();
}

export function listCustomFonts(): CustomFontInfo[] {
  fs.mkdirSync(FONTS_DIR, { recursive: true });
  const entries = fs.readdirSync(FONTS_DIR, { withFileTypes: true });
  const list: CustomFontInfo[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name.startsWith(".")) continue;
    if (!isSupportedFontExt(entry.name)) continue;
    const fullPath = path.join(FONTS_DIR, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
    } catch {
      continue;
    }
    list.push({
      file: entry.name,
      name: fontDisplayName(entry.name),
      size: stat.size,
      url: `/api/fonts/${encodeURIComponent(entry.name)}?v=${Math.floor(stat.mtimeMs)}`,
    });
  }

  return list.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}

export function resolveSafeFontPath(rawFile: string): string | null {
  if (!rawFile || /[\0\r\n/\\]/.test(rawFile)) return null;
  const safe = path.basename(rawFile);
  if (!safe || safe !== rawFile || safe.startsWith(".") || !isSupportedFontExt(safe)) {
    return null;
  }
  const fullPath = path.join(FONTS_DIR, safe);
  if (!fullPath.startsWith(FONTS_DIR + path.sep)) return null;
  return fullPath;
}
