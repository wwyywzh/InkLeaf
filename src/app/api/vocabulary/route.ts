import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  getBookById,
  getVocabularyStats,
  listVocabulary,
  upsertVocabulary,
} from "@/lib/db";
import { ReadingAnchor } from "@/lib/types";

export const runtime = "nodejs";

const VALID_LOOKUP_MODES = new Set(["dictionary", "translate", "encyclopedia"]);
const VALID_FILTERS = new Set(["all", "due", "mastered"]);

function truncateStr(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.trim().slice(0, max);
}

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  try {
    const sp = req.nextUrl.searchParams;
    const q = (sp.get("q") || "").trim().slice(0, 120) || undefined;
    const bookId = (sp.get("bookId") || "").trim() || undefined;
    const rawFilter = sp.get("filter") || "all";
    const filter = VALID_FILTERS.has(rawFilter)
      ? (rawFilter as "all" | "due" | "mastered")
      : "all";
    const items = listVocabulary({ q, bookId, filter });
    const stats = getVocabularyStats();
    return NextResponse.json({ items, stats });
  } catch (err) {
    console.error("Failed to list vocabulary:", err);
    return NextResponse.json({ error: "加载生词本失败" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "请求体格式无效" }, { status: 400 });
  }
  const b = body as Record<string, unknown>;
  const term = truncateStr(b.term, 160);
  if (!term) {
    return NextResponse.json({ error: "缺少生词文本" }, { status: 400 });
  }

  let bookId: string | null = null;
  let bookTitle = truncateStr(b.bookTitle, 200) || "";
  const rawBookId = typeof b.bookId === "string" ? b.bookId.trim() : "";
  if (rawBookId) {
    const book = getBookById(rawBookId);
    if (!book) {
      return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
    }
    bookId = book.id;
    if (!bookTitle) bookTitle = book.title;
  }

  const meaning = truncateStr(b.meaning, 4000) || "";
  const translation = truncateStr(b.translation, 4000) || "";
  if (!meaning && !translation) {
    return NextResponse.json(
      { error: "缺少释义或翻译内容，请等待查询完成后再加入生词本" },
      { status: 400 }
    );
  }

  const rawMode = typeof b.lookupMode === "string" ? b.lookupMode.trim() : "";
  const lookupMode = VALID_LOOKUP_MODES.has(rawMode) ? rawMode : "dictionary";
  const anchor =
    b.anchor && typeof b.anchor === "object" && !Array.isArray(b.anchor)
      ? (b.anchor as ReadingAnchor)
      : null;

  try {
    const { item, created } = upsertVocabulary({
      term,
      phonetic: truncateStr(b.phonetic, 120),
      meaning,
      translation,
      context: truncateStr(b.context, 1200),
      bookId,
      bookTitle,
      chapterTitle: truncateStr(b.chapterTitle, 200),
      cfiRange: truncateStr(b.cfiRange, 500),
      anchor,
      lookupMode,
    });
    return NextResponse.json(
      { item, created, stats: getVocabularyStats() },
      { status: created ? 201 : 200 }
    );
  } catch (err) {
    console.error("Failed to save vocabulary item:", err);
    return NextResponse.json({ error: "保存生词失败" }, { status: 500 });
  }
}
