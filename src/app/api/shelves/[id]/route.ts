import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  deleteShelf,
  listBooks,
  listShelves,
  ShelfError,
  updateShelf,
} from "@/lib/db";

export const runtime = "nodejs";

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

  try {
    const updated = updateShelf(id, {
      name: typeof body.name === "string" ? body.name : undefined,
      description:
        typeof body.description === "string" ? body.description : undefined,
      sort_order:
        typeof body.sort_order === "number" ? body.sort_order : undefined,
    });
    if (!updated) {
      return NextResponse.json({ error: "书架不存在" }, { status: 404 });
    }
    return NextResponse.json({ shelf: updated, shelves: listShelves() });
  } catch (err) {
    if (err instanceof ShelfError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("Failed to update shelf:", err);
    return NextResponse.json({ error: "更新书架失败" }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const ok = deleteShelf(id);
  if (!ok) {
    return NextResponse.json({ error: "书架不存在" }, { status: 404 });
  }
  return NextResponse.json({
    ok: true,
    shelves: listShelves(),
    books: listBooks(),
  });
}
