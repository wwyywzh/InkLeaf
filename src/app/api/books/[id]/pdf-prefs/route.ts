import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  getBookById,
  getBookPdfPreferences,
  saveBookPdfPreferences,
} from "@/lib/db";

export const runtime = "nodejs";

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
    return NextResponse.json({ error: "仅 PDF 文档支持该设置" }, { status: 400 });
  }

  const prefs = getBookPdfPreferences(id);
  return NextResponse.json({ prefs });
}

export async function PUT(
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
    return NextResponse.json({ error: "仅 PDF 文档支持该设置" }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "请求参数无效" }, { status: 400 });
  }

  let patch: unknown = body;
  if ("prefs" in body) {
    if (!body.prefs || typeof body.prefs !== "object" || Array.isArray(body.prefs)) {
      return NextResponse.json({ error: "请求参数无效" }, { status: 400 });
    }
    patch = body.prefs;
  }

  const prefs = saveBookPdfPreferences(id, patch);
  return NextResponse.json({ prefs });
}
