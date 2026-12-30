import { NextRequest, NextResponse } from "next/server";
import { saveKoreaderSettings } from "@/lib/db";
import { md5Hex } from "@/lib/koreader";
import { verifyKoreaderRequest } from "@/lib/koreader-auth";

export const runtime = "nodejs";

const MD5_HEX_RE = /^[a-f0-9]{32}$/i;

export async function PUT(req: NextRequest) {
  const auth = verifyKoreaderRequest(req);
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const password =
    typeof body?.password === "string" ? body.password.trim() : "";
  if (!password) {
    return NextResponse.json({ message: "Invalid password." }, { status: 400 });
  }

  const passwordHash = MD5_HEX_RE.test(password)
    ? password.toLowerCase()
    : md5Hex(password);

  saveKoreaderSettings({ passwordHash });
  return NextResponse.json({ updated: true }, { status: 200 });
}
