import { NextRequest, NextResponse } from "next/server";
import { getKoreaderSettings, saveKoreaderSettings } from "@/lib/db";
import { md5Hex } from "@/lib/koreader";

export const runtime = "nodejs";

const MD5_HEX_RE = /^[a-f0-9]{32}$/i;

export async function POST(req: NextRequest) {
  const settings = getKoreaderSettings();
  if (!settings.enabled) {
    return NextResponse.json(
      { error: 1000, message: "KOReader sync is disabled" },
      { status: 403 }
    );
  }

  const body = await req.json().catch(() => null);
  const username =
    typeof body?.username === "string" ? body.username.trim().slice(0, 64) : "";
  const password =
    typeof body?.password === "string" ? body.password.trim() : "";

  if (!username || !password) {
    return NextResponse.json(
      { message: "Invalid username or password." },
      { status: 400 }
    );
  }

  // Single-user protection: once a credential is registered, reject further registrations
  // unless allowRegistration is explicitly re-enabled in InkLeaf Settings.
  if (settings.passwordHash && !settings.allowRegistration) {
    return NextResponse.json(
      { message: "Username is already registered." },
      { status: 402 }
    );
  }
  if (settings.passwordHash && settings.username === username) {
    return NextResponse.json(
      { message: "Username is already registered." },
      { status: 402 }
    );
  }

  const passwordHash = MD5_HEX_RE.test(password)
    ? password.toLowerCase()
    : md5Hex(password);

  saveKoreaderSettings({
    username,
    passwordHash,
    allowRegistration: false,
  });

  return NextResponse.json({ username }, { status: 201 });
}
