import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { createShelf, listShelves, ShelfError } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  return NextResponse.json({ shelves: listShelves() });
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "请求参数无效" }, { status: 400 });
  }
  const name = typeof body.name === "string" ? body.name : "";
  const description = typeof body.description === "string" ? body.description : "";

  try {
    const shelf = createShelf({ name, description });
    return NextResponse.json(
      { shelf, shelves: listShelves() },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof ShelfError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("Failed to create shelf:", err);
    return NextResponse.json({ error: "创建书架失败" }, { status: 500 });
  }
}
