import { NextRequest, NextResponse } from "next/server";
import { getKoreaderSettings } from "./db";
import { timingSafeEqualStr } from "./koreader";

export function verifyKoreaderRequest(req: NextRequest):
  | { ok: true; username: string }
  | { ok: false; response: NextResponse } {
  const settings = getKoreaderSettings();
  if (!settings.enabled) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 1000, message: "KOReader sync is disabled" },
        { status: 403 }
      ),
    };
  }

  const user = (req.headers.get("x-auth-user") || "").trim();
  const key = (req.headers.get("x-auth-key") || "").trim().toLowerCase();

  if (!settings.passwordHash || !user || !key) {
    return {
      ok: false,
      response: NextResponse.json({ message: "Unauthorized" }, { status: 401 }),
    };
  }

  const userOk = timingSafeEqualStr(user, settings.username);
  const keyOk = timingSafeEqualStr(key, settings.passwordHash.toLowerCase());
  if (!userOk || !keyOk) {
    return {
      ok: false,
      response: NextResponse.json({ message: "Unauthorized" }, { status: 401 }),
    };
  }

  return { ok: true, username: settings.username };
}
