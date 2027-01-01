import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { requireAuth } from "@/lib/api-guard";
import {
  BOOKS_DIR,
  getBookById,
  getBookPdfPassword,
  getBookTtsPreferences,
  getPdfOcrPagesMap,
  getReaderSettings,
  getTtsSettings,
} from "@/lib/db";
import { extractEpubChapters } from "@/lib/epub-parser";
import { extractPdfPageRange } from "@/lib/pdf-parser";
import { splitIntoTtsChunkItems } from "@/lib/tts-preprocess";
import type { TtsCodeBlockMode } from "@/lib/types";

export const runtime = "nodejs";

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

  const filePath = path.join(BOOKS_DIR, path.basename(book.file_path));
  if (!fs.existsSync(filePath)) {
    return NextResponse.json({ error: "电子书文件丢失" }, { status: 404 });
  }

  const spineParam = Number(req.nextUrl.searchParams.get("spineIndex") ?? "0");
  const spineIndex = Number.isFinite(spineParam)
    ? Math.max(0, Math.floor(spineParam))
    : 0;

  const isPdf =
    book.format === "pdf" || book.file_path.toLowerCase().endsWith(".pdf");
  const textFilterRules = getReaderSettings().textFilterRules;
  const ttsSettings = getTtsSettings();
  const bookTtsPrefs = getBookTtsPreferences(id);

  const rawCodeMode = req.nextUrl.searchParams.get("codeBlockMode");
  const codeBlockMode: TtsCodeBlockMode =
    rawCodeMode === "skip" || rawCodeMode === "announce" || rawCodeMode === "read"
      ? rawCodeMode
      : ttsSettings.codeBlockMode;

  const dialogueParam = req.nextUrl.searchParams.get("dialogue");
  const splitDialogue =
    dialogueParam === "1"
      ? true
      : dialogueParam === "0"
      ? false
      : bookTtsPrefs.dialogueVoiceEnabled ?? ttsSettings.dialogueVoiceEnabled;

  try {
    if (isPdf) {
      const { totalPages, pages } = await extractPdfPageRange(
        filePath,
        spineIndex,
        spineIndex,
        {
          password: getBookPdfPassword(id),
          ocrPages: getPdfOcrPagesMap(id),
        }
      );
      if (totalPages === 0 || pages.length === 0) {
        return NextResponse.json(
          { error: "未能提取 PDF 页面内容" },
          { status: 404 }
        );
      }
      const current = pages[0];
      const chunkItems = splitIntoTtsChunkItems(current.text, {
        maxLen: 170,
        textFilterRules,
        splitDialogue,
      });
      const chunks = chunkItems.map((c) => c.text);
      const prevIdx = current.index > 0 ? current.index - 1 : null;
      const nextIdx = current.index < totalPages - 1 ? current.index + 1 : null;
      return NextResponse.json({
        spineIndex: current.index,
        totalChapters: totalPages,
        title: current.title,
        href: current.href,
        prevHref: prevIdx !== null ? `pdf:page:${prevIdx + 1}` : null,
        prevSpineIndex: prevIdx,
        nextHref: nextIdx !== null ? `pdf:page:${nextIdx + 1}` : null,
        nextSpineIndex: nextIdx,
        chunks,
        chunkItems,
      });
    }

    const chapters = await extractEpubChapters(filePath, {
      codeBlockMode,
      preserveHeadingMarkers: true,
    });
    if (chapters.length === 0) {
      return NextResponse.json({ error: "未能提取书籍章节内容" }, { status: 404 });
    }

    let pos = chapters.findIndex((c) => c.index === spineIndex);
    if (pos === -1) pos = chapters.findIndex((c) => c.index > spineIndex);
    if (pos === -1) pos = chapters.length - 1;
    const current = chapters[pos];
    const chunkItems = splitIntoTtsChunkItems(current.text, {
      maxLen: 170,
      textFilterRules,
      splitDialogue,
    });
    const chunks = chunkItems.map((c) => c.text);

    return NextResponse.json({
      spineIndex: current.index,
      totalChapters: chapters.length,
      title: current.title,
      href: current.href,
      prevHref: pos > 0 ? chapters[pos - 1].href : null,
      prevSpineIndex: pos > 0 ? chapters[pos - 1].index : null,
      nextHref: pos < chapters.length - 1 ? chapters[pos + 1].href : null,
      nextSpineIndex:
        pos < chapters.length - 1 ? chapters[pos + 1].index : null,
      chunks,
      chunkItems,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "提取书籍内容失败";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
