import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { PdfOcrCapabilities } from "./types";

const execFileAsync = promisify(execFile);

const INSTALL_HINT =
  "Ubuntu/Debian: sudo apt-get install -y tesseract-ocr tesseract-ocr-chi-sim poppler-utils · macOS: brew install tesseract tesseract-lang poppler";

const LANG_PATTERN = /^[a-zA-Z0-9_]+(\+[a-zA-Z0-9_]+)*$/;
const MAX_PNG_BYTES = 12 * 1024 * 1024; // 12 MB cap for client-rendered page PNGs

let cachedCaps: { value: PdfOcrCapabilities; checkedAt: number } | null = null;
const CAPS_TTL_MS = 15_000;

export function sanitizeOcrLang(raw: unknown, fallback = "eng"): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 32 || !LANG_PATTERN.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export async function getPdfOcrCapabilities(
  forceRefresh = false
): Promise<PdfOcrCapabilities> {
  if (!forceRefresh && cachedCaps && Date.now() - cachedCaps.checkedAt < CAPS_TTL_MS) {
    return cachedCaps.value;
  }

  let tesseractInstalled = false;
  let pdftoppmInstalled = false;
  let languages: string[] = [];

  try {
    await execFileAsync("tesseract", ["--version"], { timeout: 4000 });
    tesseractInstalled = true;
    try {
      const { stdout } = await execFileAsync("tesseract", ["--list-langs"], {
        timeout: 4000,
      });
      languages = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(
          (line) =>
            line.length > 0 &&
            !line.toLowerCase().startsWith("list of available languages") &&
            line !== "osd"
        );
    } catch {
      languages = ["eng"];
    }
  } catch {
    tesseractInstalled = false;
  }

  try {
    // pdftoppm -v prints version info to stderr and exits 0
    await execFileAsync("pdftoppm", ["-v"], { timeout: 4000 });
    pdftoppmInstalled = true;
  } catch {
    pdftoppmInstalled = false;
  }

  const hasChiSim = languages.includes("chi_sim");
  const hasEng = languages.includes("eng");
  let recommendedLang = "eng";
  if (hasChiSim && hasEng) recommendedLang = "chi_sim+eng";
  else if (hasChiSim) recommendedLang = "chi_sim";
  else if (hasEng) recommendedLang = "eng";
  else if (languages.length > 0) recommendedLang = languages[0];

  const caps: PdfOcrCapabilities = {
    available: tesseractInstalled,
    tesseractInstalled,
    pdftoppmInstalled,
    languages,
    recommendedLang,
    installHint: INSTALL_HINT,
  };

  cachedCaps = { value: caps, checkedAt: Date.now() };
  return caps;
}

function normalizeOcrOutput(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\f/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Runs local Tesseract OCR on an already-rendered PNG buffer (e.g. from PDF.js canvas).
 */
export async function ocrPngBufferWithTesseract(params: {
  pngBuffer: Buffer;
  lang: string;
}): Promise<string> {
  const { pngBuffer, lang } = params;
  if (pngBuffer.length < 16 || pngBuffer.length > MAX_PNG_BYTES) {
    throw new Error("页面图像体积无效或超出限制（最大 12 MB）");
  }
  // Verify PNG magic bytes (\x89PNG\r\n\x1a\n)
  if (
    pngBuffer[0] !== 0x89 ||
    pngBuffer[1] !== 0x50 ||
    pngBuffer[2] !== 0x4e ||
    pngBuffer[3] !== 0x47
  ) {
    throw new Error("仅支持 PNG 格式的页面截图进行 OCR");
  }

  const safeLang = sanitizeOcrLang(lang, "eng");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-ocr-png-"));
  try {
    const imgPath = path.join(tmpDir, "page.png");
    fs.writeFileSync(imgPath, pngBuffer);
    const { stdout } = await execFileAsync(
      "tesseract",
      [imgPath, "stdout", "-l", safeLang, "--psm", "6"],
      {
        timeout: 60_000,
        maxBuffer: 8 * 1024 * 1024,
        // Tesseract's OpenMP worker pool can spin/hang badly on shared or
        // low-core hosts; single-threaded OCR is faster and predictable.
        env: { ...process.env, OMP_THREAD_LIMIT: "1" },
      }
    );
    return normalizeOcrOutput(stdout);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Renders a single 1-based PDF page to PNG via `pdftoppm` and runs local `tesseract`.
 * Supports encrypted PDFs via `-upw`.
 */
export async function ocrPdfPageWithTesseract(params: {
  filePath: string;
  pageNum: number;
  lang: string;
  password?: string;
}): Promise<string> {
  const { filePath, pageNum, lang, password } = params;
  const safePage = Math.max(1, Math.floor(pageNum));
  const safeLang = sanitizeOcrLang(lang, "eng");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-ocr-pdf-"));

  try {
    const outPrefix = path.join(tmpDir, "page");
    const ppmArgs = [
      "-png",
      "-r",
      "200",
      "-f",
      String(safePage),
      "-l",
      String(safePage),
    ];
    if (password && password.length > 0) {
      ppmArgs.push("-upw", password);
    }
    ppmArgs.push(filePath, outPrefix);

    await execFileAsync("pdftoppm", ppmArgs, { timeout: 30_000 });

    const generated = fs
      .readdirSync(tmpDir)
      .filter((f) => f.endsWith(".png"))
      .sort();
    if (generated.length === 0) {
      throw new Error(`未能将第 ${safePage} 页渲染为图像`);
    }

    const imgPath = path.join(tmpDir, generated[0]);
    const { stdout } = await execFileAsync(
      "tesseract",
      [imgPath, "stdout", "-l", safeLang, "--psm", "6"],
      {
        timeout: 60_000,
        maxBuffer: 8 * 1024 * 1024,
        // Tesseract's OpenMP worker pool can spin/hang badly on shared or
        // low-core hosts; single-threaded OCR is faster and predictable.
        env: { ...process.env, OMP_THREAD_LIMIT: "1" },
      }
    );
    return normalizeOcrOutput(stdout);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
