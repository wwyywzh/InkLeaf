import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { requireAuth } from "@/lib/api-guard";
import {
  BOOKS_DIR,
  deletePdfOcrPages,
  getBookById,
  getBookPdfPassword,
  getPdfOcrPage,
  getPdfOcrPagesMap,
  listPdfOcrPageNums,
  upsertPdfOcrPage,
} from "@/lib/db";
import {
  getPdfOcrCapabilities,
  ocrPdfPageWithTesseract,
  ocrPngBufferWithTesseract,
  sanitizeOcrLang,
} from "@/lib/pdf-ocr";
import { getPdfPageCount } from "@/lib/pdf-parser";

export const runtime = "nodejs";

const MAX_BATCH_PAGES = 20;

function isPdfBook(book: { format?: string; file_path: string }): boolean {
  return (
    book.format === "pdf" || book.file_path.toLowerCase().endsWith(".pdf")
  );
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const book = getBookById(id);
  if (!book) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }
  if (!isPdfBook(book)) {
    return NextResponse.json({ error: "仅 PDF 文档支持 OCR 识别" }, { status: 400 });
  }

  const forceRefresh = req.nextUrl.searchParams.get("refresh") === "1";
  const capabilities = await getPdfOcrCapabilities(forceRefresh);
  const ocrPages = listPdfOcrPageNums(id);

  const pageParam = req.nextUrl.searchParams.get("page");
  if (pageParam !== null) {
    const pageNum = Number(pageParam);
    if (!Number.isInteger(pageNum) || pageNum < 1) {
      return NextResponse.json({ error: "无效的页码参数" }, { status: 400 });
    }
    const pageOcr = getPdfOcrPage(id, pageNum);
    return NextResponse.json({ capabilities, ocrPages, pageOcr });
  }

  if (req.nextUrl.searchParams.get("all") === "1") {
    const pagesMap = getPdfOcrPagesMap(id);
    const texts: Record<string, string> = {};
    for (const [k, v] of pagesMap.entries()) {
      texts[String(k)] = v;
    }
    return NextResponse.json({ capabilities, ocrPages, texts });
  }

  return NextResponse.json({ capabilities, ocrPages });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const book = getBookById(id);
  if (!book) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }
  if (!isPdfBook(book)) {
    return NextResponse.json({ error: "仅 PDF 文档支持 OCR 识别" }, { status: 400 });
  }

  const filePath = path.join(BOOKS_DIR, path.basename(book.file_path));
  if (!fs.existsSync(filePath)) {
    return NextResponse.json({ error: "PDF 文件丢失" }, { status: 404 });
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "请求参数无效" }, { status: 400 });
  }

  const capabilities = await getPdfOcrCapabilities();
  if (!capabilities.tesseractInstalled) {
    return NextResponse.json(
      {
        error: "服务器未安装本机 Tesseract OCR 引擎，请安装后重试",
        code: "OCR_UNAVAILABLE",
        capabilities,
      },
      { status: 503 }
    );
  }

  const lang = sanitizeOcrLang(body.lang, capabilities.recommendedLang);
  const force = body.force === true;

  // Validate requested language parts against installed language packs when known
  if (capabilities.languages.length > 0) {
    const langSet = new Set(capabilities.languages);
    const missing = lang.split("+").filter((part) => !langSet.has(part));
    if (missing.length > 0) {
      return NextResponse.json(
        {
          error: `本机 Tesseract 缺少语言包：${missing.join(", ")}`,
          capabilities,
        },
        { status: 400 }
      );
    }
  }

  // Mode A: Single-page client-rendered PNG fallback (works even without pdftoppm)
  if (typeof body.imageDataUrl === "string" && body.imageDataUrl.trim()) {
    const pageNum = Number(body.pageNum ?? body.page);
    if (!Number.isInteger(pageNum) || pageNum < 1) {
      return NextResponse.json({ error: "缺少有效页码" }, { status: 400 });
    }
    const prefix = "data:image/png;base64,";
    const rawUrl = body.imageDataUrl.trim();
    if (!rawUrl.startsWith(prefix)) {
      return NextResponse.json(
        { error: "页面图像必须是 PNG Data URL" },
        { status: 400 }
      );
    }
    try {
      const pngBuffer = Buffer.from(rawUrl.slice(prefix.length), "base64");
      const text = await ocrPngBufferWithTesseract({ pngBuffer, lang });
      const saved = upsertPdfOcrPage(id, pageNum, text, lang);
      return NextResponse.json({
        processed: [
          {
            pageNum,
            chars: saved.text.length,
            text: saved.text,
            lang: saved.lang,
          },
        ],
        skipped: [],
        ocrPages: listPdfOcrPageNums(id),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "OCR 识别失败";
      return NextResponse.json({ error: msg }, { status: 500 });
    }
  }

  // Mode B: Server-side pdftoppm + tesseract single or batch page OCR
  if (!capabilities.pdftoppmInstalled) {
    return NextResponse.json(
      {
        error: "服务器缺少 pdftoppm（poppler-utils），无法服务端批量渲染 PDF 页面",
        code: "PDFTOPPM_UNAVAILABLE",
        capabilities,
      },
      { status: 503 }
    );
  }

  const password = getBookPdfPassword(id);
  let totalPages = 0;
  try {
    totalPages = await getPdfPageCount(filePath, password);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "无法读取 PDF 页数";
    return NextResponse.json({ error: msg }, { status: 400 });
  }

  const targetPagesSet = new Set<number>();
  if (Array.isArray(body.pages)) {
    for (const rawP of body.pages) {
      const p = Number(rawP);
      if (Number.isInteger(p) && p >= 1 && p <= totalPages) {
        targetPagesSet.add(p);
      }
    }
  } else if (
    typeof body.startPage === "number" ||
    typeof body.endPage === "number"
  ) {
    const start = Math.max(
      1,
      Math.min(totalPages, Math.floor(Number(body.startPage ?? 1)))
    );
    const end = Math.max(
      start,
      Math.min(totalPages, Math.floor(Number(body.endPage ?? start)))
    );
    for (let p = start; p <= end && targetPagesSet.size < MAX_BATCH_PAGES; p++) {
      targetPagesSet.add(p);
    }
  } else if (typeof body.pageNum === "number" || typeof body.page === "number") {
    const p = Math.floor(Number(body.pageNum ?? body.page));
    if (p >= 1 && p <= totalPages) targetPagesSet.add(p);
  }

  const targetPages = Array.from(targetPagesSet)
    .sort((a, b) => a - b)
    .slice(0, MAX_BATCH_PAGES);

  if (targetPages.length === 0) {
    return NextResponse.json({ error: "请指定要识别的有效页码范围" }, { status: 400 });
  }

  const existingSet = new Set(listPdfOcrPageNums(id));
  const processed: Array<{
    pageNum: number;
    chars: number;
    text: string;
    lang: string;
  }> = [];
  const skipped: number[] = [];

  try {
    for (const pageNum of targetPages) {
      if (!force && existingSet.has(pageNum)) {
        skipped.push(pageNum);
        continue;
      }
      const text = await ocrPdfPageWithTesseract({
        filePath,
        pageNum,
        lang,
        password,
      });
      const saved = upsertPdfOcrPage(id, pageNum, text, lang);
      processed.push({
        pageNum,
        chars: saved.text.length,
        text: saved.text,
        lang: saved.lang,
      });
    }

    return NextResponse.json({
      processed,
      skipped,
      ocrPages: listPdfOcrPageNums(id),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "OCR 识别失败";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const book = getBookById(id);
  if (!book) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  const pageParam = req.nextUrl.searchParams.get("page");
  let removed = 0;
  if (pageParam !== null) {
    const pageNum = Number(pageParam);
    if (!Number.isInteger(pageNum) || pageNum < 1) {
      return NextResponse.json({ error: "无效的页码参数" }, { status: 400 });
    }
    removed = deletePdfOcrPages(id, pageNum);
  } else {
    removed = deletePdfOcrPages(id);
  }

  return NextResponse.json({ removed, ocrPages: listPdfOcrPageNums(id) });
}
