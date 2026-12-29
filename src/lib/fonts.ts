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

export function getFontFormatHint(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case ".woff2":
      return "woff2";
    case ".woff":
      return "woff";
    case ".otf":
      return "opentype";
    case ".ttf":
    default:
      return "truetype";
  }
}

export function sanitizeFontFilename(rawName: string): string {
  const base = path.basename(rawName).trim();
  const ext = path.extname(base).toLowerCase();
  const stem = base
    .slice(0, base.length - ext.length)
    .replace(/[^\w\u4e00-\u9fff.-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
  return `${stem || "custom-font"}${ext}`;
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
    if (!isSupportedFontExt(entry.name)) continue;
    const fullPath = path.join(FONTS_DIR, entry.name);
    let size = 0;
    try {
      size = fs.statSync(fullPath).size;
    } catch {
      continue;
    }
    list.push({
      file: entry.name,
      name: fontDisplayName(entry.name),
      size,
      url: `/api/fonts/${encodeURIComponent(entry.name)}`,
    });
  }

  return list.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}

export function resolveSafeFontPath(rawFile: string): string | null {
  const safe = path.basename(rawFile);
  if (!safe || safe !== rawFile || !isSupportedFontExt(safe)) return null;
  const fullPath = path.join(FONTS_DIR, safe);
  if (!fullPath.startsWith(FONTS_DIR + path.sep)) return null;
  return fullPath;
}
