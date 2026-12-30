import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { deleteHighlightById, updateHighlightById } from "@/lib/db";
import { HighlightColor } from "@/lib/types";

export const runtime = "nodejs";

const VALID_COLORS = new Set<HighlightColor>(["yellow", "green", "blue", "pink"]);
const MAX_NOTE_LENGTH = 20000;

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "请求参数无效" }, { status: 400 });
  }

  const patch: { note?: string; color?: HighlightColor } = {};
  if (body.note !== undefined) {
    if (typeof body.note !== "string") {
      return NextResponse.json({ error: "批注内容必须是字符串" }, { status: 400 });
    }
    if (body.note.length > MAX_NOTE_LENGTH) {
      return NextResponse.json(
        { error: `批注长度不能超过 ${MAX_NOTE_LENGTH} 字` },
        { status: 400 }
      );
    }
    patch.note = body.note.trim() ? body.note : "";
  }
  if (body.color !== undefined) {
    if (
      typeof body.color !== "string" ||
      !VALID_COLORS.has(body.color as HighlightColor)
    ) {
      return NextResponse.json({ error: "无效的高亮颜色" }, { status: 400 });
    }
    patch.color = body.color as HighlightColor;
  }

  if (patch.note === undefined && patch.color === undefined) {
    return NextResponse.json({ error: "没有需要更新的字段" }, { status: 400 });
  }

  try {
    const highlight = updateHighlightById(id, patch);
    if (!highlight) {
      return NextResponse.json({ error: "划线不存在" }, { status: 404 });
    }
    return NextResponse.json({ highlight });
  } catch (err) {
    console.error("Failed to update highlight:", err);
    return NextResponse.json({ error: "更新笔记失败" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  try {
    const ok = deleteHighlightById(id);
    if (!ok) {
      return NextResponse.json({ error: "划线不存在" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Failed to delete highlight:", err);
    return NextResponse.json({ error: "删除笔记失败" }, { status: 500 });
  }
}
