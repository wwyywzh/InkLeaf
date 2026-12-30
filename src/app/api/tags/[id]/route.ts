import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { deleteTag, listBooks, listTags } from "@/lib/db";

export const runtime = "nodejs";

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const { id } = await context.params;
  const ok = deleteTag(id);
  if (!ok) {
    return NextResponse.json({ error: "标签不存在" }, { status: 404 });
  }
  return NextResponse.json({
    ok: true,
    tags: listTags(),
    books: listBooks(),
  });
}
