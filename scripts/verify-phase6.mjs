import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-verify-phase6-"));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const logPath = path.join(tmpDir, "next.log");
  const logStream = fs.openSync(logPath, "w");

  const nextBin = path.resolve(process.cwd(), "node_modules", ".bin", "next");
  const server = spawn(nextBin, ["start", "-p", String(port), "-H", "127.0.0.1"], {
    env: { ...process.env, DATA_DIR: tmpDir, PORT: String(port), ACCESS_PASSWORD: "" },
    stdio: ["ignore", logStream, logStream],
    detached: true,
  });

  try {
    await waitForServer(`${baseUrl}/api/settings`);

    // 1. Default Phase 6 reader settings
    const initialRes = await fetch(`${baseUrl}/api/settings`);
    assert.equal(initialRes.status, 200);
    const initial = await initialRes.json();
    assert.equal(initial.reader.brightness, 100, "default brightness should be 100");
    assert.equal(initial.reader.warmth, 0, "default warmth should be 0");
    assert.equal(initial.reader.keepScreenAwake, false, "default keepScreenAwake should be false");
    assert.deepEqual(initial.reader.mobileGestures, {
      tapZones: "standard",
      swipeTurnPage: true,
      swipeSensitivity: "normal",
      edgeBrightnessDrag: false,
    });
    console.log("  PASS 1/5: Default Phase 6 display & gesture settings present");

    // 2. Save valid brightness, warmth, keepScreenAwake, and mobileGestures
    const saveRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reader: {
          brightness: 68,
          warmth: 32,
          keepScreenAwake: true,
          mobileGestures: {
            tapZones: "both-next",
            swipeTurnPage: false,
            swipeSensitivity: "sensitive",
            edgeBrightnessDrag: true,
          },
        },
      }),
    });
    assert.equal(saveRes.status, 200);
    const saved = await saveRes.json();
    assert.equal(saved.reader.brightness, 68);
    assert.equal(saved.reader.warmth, 32);
    assert.equal(saved.reader.keepScreenAwake, true);
    assert.deepEqual(saved.reader.mobileGestures, {
      tapZones: "both-next",
      swipeTurnPage: false,
      swipeSensitivity: "sensitive",
      edgeBrightnessDrag: true,
    });
    console.log("  PASS 2/5: Valid display comfort & gesture settings persist cleanly");

    // 3. Clamp out-of-range brightness & warmth values
    const lowClampRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reader: { brightness: 5, warmth: -20 },
      }),
    });
    assert.equal(lowClampRes.status, 200);
    const lowClamped = await lowClampRes.json();
    assert.equal(lowClamped.reader.brightness, 40, "brightness should clamp to min 40");
    assert.equal(lowClamped.reader.warmth, 0, "warmth should clamp to min 0");

    const highClampRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reader: { brightness: 240, warmth: 95 },
      }),
    });
    assert.equal(highClampRes.status, 200);
    const highClamped = await highClampRes.json();
    assert.equal(highClamped.reader.brightness, 100, "brightness should clamp to max 100");
    assert.equal(highClamped.reader.warmth, 60, "warmth should clamp to max 60");
    console.log("  PASS 3/5: Brightness (40..100) and warmth (0..60) clamp safely");

    // 4. Partial mobileGestures deep-merge + invalid enum rejection
    const partialRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reader: {
          mobileGestures: {
            tapZones: "inverted",
            swipeSensitivity: "invalid-enum-value",
          },
        },
      }),
    });
    assert.equal(partialRes.status, 200);
    const partialData = await partialRes.json();
    assert.equal(partialData.reader.mobileGestures.tapZones, "inverted");
    assert.equal(
      partialData.reader.mobileGestures.swipeSensitivity,
      "sensitive",
      "invalid swipeSensitivity should be ignored and previous value preserved"
    );
    assert.equal(
      partialData.reader.mobileGestures.swipeTurnPage,
      false,
      "omitted swipeTurnPage should be preserved by deep merge"
    );
    assert.equal(
      partialData.reader.mobileGestures.edgeBrightnessDrag,
      true,
      "omitted edgeBrightnessDrag should be preserved by deep merge"
    );

    // Reload from fresh GET to ensure SQLite persistence matches
    const reloadRes = await fetch(`${baseUrl}/api/settings`);
    const reloaded = await reloadRes.json();
    assert.deepEqual(reloaded.reader.mobileGestures, partialData.reader.mobileGestures);
    console.log("  PASS 4/5: Partial mobileGestures deep-merge & invalid enum guard verified");

    // 5. Pages render HTTP 200 cleanly
    for (const route of [
      "/",
      "/settings",
      "/settings?tab=fonts",
      "/settings?tab=interaction",
      "/settings?tab=sync",
      "/settings?tab=security",
      "/notes",
    ]) {
      const pageRes = await fetch(`${baseUrl}${route}`);
      assert.equal(pageRes.status, 200, `${route} should render HTTP 200`);
    }
    console.log("  PASS 5/5: Core pages and settings tabs render HTTP 200");

    console.log("\nAll 5 Phase 6 verification checks passed!");
  } finally {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      try {
        server.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    try {
      fs.closeSync(logStream);
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Phase 6 verification failed:", err);
  process.exit(1);
});
