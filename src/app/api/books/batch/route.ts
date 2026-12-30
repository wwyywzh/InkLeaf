import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  batchDeleteBooks,
  batchUpdateBooks,
  BatchUpdateBooksPatch,
  listBooks,
  listShelves,
  listTags,
  normalizeTagNames,
} from "@/lib/db";
import { ReadingStatus } from "@/lib/types";

export const runtime = "nodejs";

const MAX_BATCH_SIZE = 500;
const MAX_TAGS_PER_REQUEST = 50;
const MAX_SHELVES_PER_REQUEST = 200;
const VALID_STATUS_PATCH = new Set(["unread", "reading", "finished", "auto"]);

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((v): v is string => typeof v === "string");
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "请求参数无效" }, { status: 400 });
  }

  const action = body.action;
  const rawIds = asStringArray(body.bookIds);
  if (!rawIds || rawIds.length === 0) {
    return NextResponse.json({ error: "请先选择至少一本书籍" }, { status: 400 });
  }
  if (rawIds.length > MAX_BATCH_SIZE) {
    return NextResponse.json(
      { error: `单次批量操作最多支持 ${MAX_BATCH_SIZE} 本书籍` },
      { status: 400 }
    );
  }

  if (action === "delete") {
    try {
      const deletedIds = batchDeleteBooks(rawIds);
      return NextResponse.json({
        action: "delete",
        affectedIds: deletedIds,
        affectedCount: deletedIds.length,
        books: listBooks(),
        shelves: listShelves(),
        tags: listTags(),
      });
    } catch (err) {
      console.error("Failed to batch delete books:", err);
      return NextResponse.json({ error: "批量删除失败" }, { status: 500 });
    }
  }

  if (action === "update") {
    const rawPatch =
      body.patch && typeof body.patch === "object" && !Array.isArray(body.patch)
        ? (body.patch as Record<string, unknown>)
        : null;
    if (!rawPatch) {
      return NextResponse.json({ error: "缺少批量修改内容" }, { status: 400 });
    }

    const patch: BatchUpdateBooksPatch = {};
    if (typeof rawPatch.author === "string") patch.author = rawPatch.author;
    if (typeof rawPatch.language === "string") patch.language = rawPatch.language;
    if (typeof rawPatch.series === "string") patch.series = rawPatch.series;

    if (rawPatch.reading_status !== undefined) {
      if (rawPatch.reading_status === null) {
        patch.reading_status = null;
      } else if (
        typeof rawPatch.reading_status === "string" &&
        VALID_STATUS_PATCH.has(rawPatch.reading_status)
      ) {
        patch.reading_status = rawPatch.reading_status as ReadingStatus | "auto";
      } else {
        return NextResponse.json({ error: "无效的阅读状态" }, { status: 400 });
      }
    }

    const addTags = asStringArray(rawPatch.addTags);
    const removeTags = asStringArray(rawPatch.removeTags);
    const setTags = asStringArray(rawPatch.setTags);
    if (
      (setTags && setTags.length > MAX_TAGS_PER_REQUEST) ||
      (addTags && addTags.length > MAX_TAGS_PER_REQUEST) ||
      (removeTags && removeTags.length > MAX_TAGS_PER_REQUEST)
    ) {
      return NextResponse.json(
        { error: `单次最多操作 ${MAX_TAGS_PER_REQUEST} 个标签` },
        { status: 400 }
      );
    }

    if (setTags !== undefined) {
      patch.setTags = normalizeTagNames(setTags);
    } else {
      if (addTags !== undefined) {
        const normalizedAdd = normalizeTagNames(addTags);
        if (addTags.length > 0 && normalizedAdd.length === 0) {
          return NextResponse.json({ error: "请输入有效的标签名称" }, { status: 400 });
        }
        if (normalizedAdd.length > 0) patch.addTags = normalizedAdd;
      }
      if (removeTags !== undefined) {
        const normalizedRemove = normalizeTagNames(removeTags);
        if (removeTags.length > 0 && normalizedRemove.length === 0) {
          return NextResponse.json({ error: "请输入有效的标签名称" }, { status: 400 });
        }
        if (normalizedRemove.length > 0) patch.removeTags = normalizedRemove;
      }
    }

    const addShelfIds = asStringArray(rawPatch.addShelfIds);
    const removeShelfIds = asStringArray(rawPatch.removeShelfIds);
    const setShelfIds = asStringArray(rawPatch.setShelfIds);
    if (
      (setShelfIds && setShelfIds.length > MAX_SHELVES_PER_REQUEST) ||
      (addShelfIds && addShelfIds.length > MAX_SHELVES_PER_REQUEST) ||
      (removeShelfIds && removeShelfIds.length > MAX_SHELVES_PER_REQUEST)
    ) {
      return NextResponse.json(
        { error: `单次最多操作 ${MAX_SHELVES_PER_REQUEST} 个书架` },
        { status: 400 }
      );
    }

    if (setShelfIds !== undefined) {
      patch.setShelfIds = setShelfIds;
    } else {
      if (addShelfIds && addShelfIds.length > 0) patch.addShelfIds = addShelfIds;
      if (removeShelfIds && removeShelfIds.length > 0) {
        patch.removeShelfIds = removeShelfIds;
      }
    }

    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: "没有需要更新的字段" }, { status: 400 });
    }

    try {
      const updatedIds = batchUpdateBooks(rawIds, patch);
      return NextResponse.json({
        action: "update",
        affectedIds: updatedIds,
        affectedCount: updatedIds.length,
        books: listBooks(),
        shelves: listShelves(),
        tags: listTags(),
      });
    } catch (err) {
      console.error("Failed to batch update books:", err);
      return NextResponse.json({ error: "批量更新失败" }, { status: 500 });
    }
  }

  return NextResponse.json({ error: "不支持的批量操作类型" }, { status: 400 });
}
