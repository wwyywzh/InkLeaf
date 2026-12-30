import { NextRequest, NextResponse } from "next/server";
import { verifyKoreaderRequest } from "@/lib/koreader-auth";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const auth = verifyKoreaderRequest(req);
  if (!auth.ok) return auth.response;
  return NextResponse.json({ authorized: "OK" }, { status: 200 });
}
