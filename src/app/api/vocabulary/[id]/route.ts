import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  deleteVocabulary,
  getVocabularyById,
  getVocabularyStats,
  reviewVocabulary,
  updateVocabulary,
} from "@/lib/db";
import { isVocabRating } from "@/lib/srs";

export const runtime = "nodejs";

function truncateStr(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.trim().slice(0, max);
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const { id } = await context.params;
  const item = getVocabularyById(id);
  if (!item) {
    return NextResponse.json({ error: "生词不存在" }, { status: 404 });
  }
  return NextResponse.json({ item, stats: getVocabularyStats() });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const { id } = await context.params;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "请求体格式无效" }, { status: 400 });
  }
  const b = body as Record<string, unknown>;
  const existing = getVocabularyById(id);
  if (!existing) {
    return NextResponse.json({ error: "生词不存在" }, { status: 404 });
  }

  const hasEdits =
    b.term !== undefined ||
    b.phonetic !== undefined ||
    b.meaning !== undefined ||
    b.translation !== undefined ||
    b.context !== undefined;
  const hasRating = b.rating !== undefined;
  if (!hasEdits && !hasRating) {
    return NextResponse.json({ error: "缺少更新字段" }, { status: 400 });
  }
  const rating = hasRating && isVocabRating(b.rating) ? b.rating : null;
  if (hasRating && !rating) {
    return NextResponse.json({ error: "无效的复习评分" }, { status: 400 });
  }
  if (b.term !== undefined && !(typeof b.term === "string" && b.term.trim())) {
    return NextResponse.json({ error: "生词文本不能为空" }, { status: 400 });
  }

  try {
    if (hasEdits) {
      updateVocabulary(id, {
        term: truncateStr(b.term, 160),
        phonetic: truncateStr(b.phonetic, 120),
        meaning: truncateStr(b.meaning, 4000),
        translation: truncateStr(b.translation, 4000),
        context: truncateStr(b.context, 1200),
      });
    }
    const item =
      hasRating && rating
        ? reviewVocabulary(id, rating)
        : getVocabularyById(id);
    return NextResponse.json({ item, stats: getVocabularyStats() });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg === "DUPLICATE_TERM") {
      return NextResponse.json({ error: "本书生词本中已存在相同词条" }, { status: 409 });
    }
    if (msg === "EMPTY_TERM") {
      return NextResponse.json({ error: "生词文本不能为空" }, { status: 400 });
    }
    console.error("Failed to update vocabulary item:", err);
    return NextResponse.json({ error: "更新生词失败" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;
  const { id } = await context.params;
  const removed = deleteVocabulary(id);
  if (!removed) {
    return NextResponse.json({ error: "生词不存在" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, stats: getVocabularyStats() });
}
