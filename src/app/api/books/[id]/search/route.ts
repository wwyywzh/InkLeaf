import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { requireAuth } from "@/lib/api-guard";
import {
  BOOKS_DIR,
  getBookById,
  getBookPdfPassword,
  getPdfOcrPagesMap,
} from "@/lib/db";
import { searchEpubText } from "@/lib/epub-parser";
import { searchPdfText } from "@/lib/pdf-parser";

export const runtime = "nodejs";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const query = req.nextUrl.searchParams.get("q") || "";
  if (!query.trim()) {
    return NextResponse.json({ matches: [] });
  }

  const book = getBookById(id);
  if (!book) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  const filePath = path.join(BOOKS_DIR, path.basename(book.file_path));
  if (!fs.existsSync(filePath)) {
    return NextResponse.json({ error: "电子书文件丢失" }, { status: 404 });
  }

  const isPdf =
    book.format === "pdf" || book.file_path.toLowerCase().endsWith(".pdf");
  try {
    const matches = isPdf
      ? await searchPdfText(filePath, query, 60, {
          password: getBookPdfPassword(id),
          ocrPages: getPdfOcrPagesMap(id),
        })
      : await searchEpubText(filePath, query);
    return NextResponse.json({ matches });
  } catch (err) {
    const message = err instanceof Error ? err.message : "全文搜索失败";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
