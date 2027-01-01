import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";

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

async function waitForServer(url, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

function loadReadingStatsModule(tmpDir) {
  const outDir = path.join(tmpDir, "compiled-stats");
  fs.mkdirSync(outDir, { recursive: true });
  const tscBin = path.join(process.cwd(), "node_modules", ".bin", "tsc");
  execFileSync(
    tscBin,
    [
      "--module",
      "commonjs",
      "--target",
      "ES2022",
      "--esModuleInterop",
      "--skipLibCheck",
      "--outDir",
      outDir,
      path.join(process.cwd(), "src/lib/reading-stats.ts"),
    ],
    { stdio: "pipe" }
  );
  return import(pathToFileURL(path.join(outDir, "reading-stats.js")).href);
}

function startMockOpenAiServer() {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const sys = body.messages?.[0]?.content || "";
      const usr = body.messages?.[1]?.content || "";
      calls.push({ sys, usr, model: body.model });

      let content = "";
      if (sys.includes("literary translator") && usr.trim().startsWith("[")) {
        // Batch translation request: parse JSON array directly
        const arr = JSON.parse(usr);
        const translated = arr.map((item, idx) => `[译${idx + 1}] ${item}`);
        content = JSON.stringify(translated);
      } else if (sys.includes("翻译")) {
        content = "这是一段精准的中文译文。";
      } else if (sys.includes("百科")) {
        content = "这是一个结合书籍语境的百科概念解释。";
      } else {
        content = "/ɪɡˈzæmpəl/ n. 范例；语境释义：用于说明概念的典型例子。";
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: `chatcmpl-${calls.length}`,
          object: "chat.completion",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 25, total_tokens: 45 },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        port: typeof addr === "object" && addr ? addr.port : 0,
        calls,
      });
    });
  });
}

function startNextServer({ port, dataDir, extraEnv = {} }) {
  const nextBin = path.join(process.cwd(), "node_modules", ".bin", "next");
  const child = spawn(nextBin, ["start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      ACCESS_PASSWORD: "",
      OPENAI_BASE_URL: "",
      OPENAI_API_KEY: "",
      OPENAI_MODEL: "",
      DISABLE_EXTERNAL_DICTIONARY: "1",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (d) => (logs += d.toString()));
  child.stderr.on("data", (d) => (logs += d.toString()));
  return { child, getLogs: () => logs };
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((r) => {
    const t = setTimeout(r, 3000);
    child.once("exit", () => {
      clearTimeout(t);
      r();
    });
  });
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-phase12-"));
  const dataDirA = path.join(tmpDir, "data-a");
  const dataDirB = path.join(tmpDir, "data-b");
  const dataDirAuth = path.join(tmpDir, "data-auth");
  fs.mkdirSync(dataDirA, { recursive: true });
  fs.mkdirSync(dataDirB, { recursive: true });
  fs.mkdirSync(dataDirAuth, { recursive: true });

  const mockAi = await startMockOpenAiServer();
  const portA = await getFreePort();
  const portB = await getFreePort();
  const portAuth = await getFreePort();
  const baseA = `http://127.0.0.1:${portA}`;
  const baseB = `http://127.0.0.1:${portB}`;
  const baseAuth = `http://127.0.0.1:${portAuth}`;

  let srvA = null;
  let srvB = null;
  let srvAuth = null;

  try {
    // ── 1. Unit tests for src/lib/reading-stats.ts ──────────────────────
    console.log("1. Unit testing reading-stats helpers...");
    const mod = await loadReadingStatsModule(tmpDir);
    const statsMod = mod.default || mod;
    const fixedNow = new Date(Date.UTC(2026, 4, 16, 12, 0, 0));
    assert.equal(
      statsMod.sanitizeDateKey("2026-05-15", { now: fixedNow }),
      "2026-05-15"
    );
    assert.equal(
      statsMod.sanitizeDateKey("2026-02-30", { now: fixedNow }),
      null
    );
    assert.equal(
      statsMod.sanitizeDateKey("2099-01-01", { now: fixedNow }),
      null
    );
    assert.equal(
      statsMod.sanitizeDateKey("2024-01-10", { allowHistorical: true }),
      "2024-01-10"
    );
    assert.equal(statsMod.shiftDateKey("2026-03-01", -1), "2026-02-28");
    const streaks = statsMod.computeReadingStreaks(
      ["2026-05-10", "2026-05-11", "2026-05-12", "2026-05-15", "2026-05-16"],
      "2026-05-16"
    );
    assert.equal(streaks.currentStreakDays, 2);
    assert.equal(streaks.longestStreakDays, 3);
    const streaksYesterday = statsMod.computeReadingStreaks(
      ["2026-05-14", "2026-05-15"],
      "2026-05-16"
    );
    assert.equal(streaksYesterday.currentStreakDays, 2);
    const series = statsMod.buildContiguousDailySeries(
      [{ date: "2026-05-16", seconds: 600, pages: 5, booksCount: 1 }],
      "2026-05-16",
      7
    );
    assert.equal(series.length, 7);
    assert.equal(series[0].date, "2026-05-10");
    assert.equal(series[6].seconds, 600);
    assert.equal(statsMod.getHeatmapLevel(0), 0);
    assert.equal(statsMod.getHeatmapLevel(3600), 4);
    console.log("   PASS: reading-stats unit tests");

    const todayKey = statsMod.formatLocalDateKey(new Date());
    const yesterdayKey = statsMod.shiftDateKey(todayKey, -1);

    // ── Start Server A ──────────────────────────────────────────────────
    srvA = startNextServer({ port: portA, dataDir: dataDirA });
    await waitForServer(`${baseA}/api/books`);

    // Upload a Markdown book (auto-converted to EPUB) so we have a real book
    const mdText = [
      "# Phase 12 Test Book",
      "",
      "## Chapter One",
      "",
      "Serendipity is the occurrence of finding valuable things not sought for.",
      "",
      "Knowledge grows when readers take thoughtful highlights and notes.",
    ].join("\n");
    const upForm = new FormData();
    upForm.append(
      "file",
      new Blob([mdText], { type: "text/markdown" }),
      "phase12-demo.md"
    );
    const upRes = await fetch(`${baseA}/api/books`, {
      method: "POST",
      body: upForm,
    });
    assert.equal(upRes.status, 201, `Upload failed: ${await upRes.clone().text()}`);
    const uploadedBook = (await upRes.json()).book;
    assert.ok(uploadedBook?.id);
    const origFileRes = await fetch(`${baseA}/api/books/${uploadedBook.id}/file`);
    assert.equal(origFileRes.status, 200);
    const origFileBytes = Buffer.from(await origFileRes.arrayBuffer());
    assert.ok(origFileBytes.length > 200);

    // ── 2. Reading Stats API & /stats page ──────────────────────────────
    console.log("2. Testing reading stats heartbeat, summary, /stats page, and cascade...");
    const badBookHb = await fetch(`${baseA}/api/stats/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookId: "non-existent", durationSec: 30 }),
    });
    assert.equal(badBookHb.status, 404);

    // Send heartbeats across 2 days; test clamping durationSec > 180 -> 180
    const hb1 = await fetch(`${baseA}/api/stats/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId: uploadedBook.id,
        durationSec: 999,
        pagesDelta: 4,
        dateKey: yesterdayKey,
      }),
    });
    assert.equal(hb1.status, 200);
    const hb1Json = await hb1.json();
    assert.equal(hb1Json.totalDurationSec, 180);

    const hb2 = await fetch(`${baseA}/api/stats/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId: uploadedBook.id,
        durationSec: 120,
        pagesDelta: 6,
        dateKey: todayKey,
      }),
    });
    assert.equal(hb2.status, 200);

    const hb3 = await fetch(`${baseA}/api/stats/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId: uploadedBook.id,
        durationSec: 60,
        pagesDelta: 2,
        dateKey: todayKey,
      }),
    });
    assert.equal(hb3.status, 200);
    const hb3Json = await hb3.json();
    assert.equal(hb3Json.totalDurationSec, 180);
    assert.equal(hb3Json.totalPagesDelta, 8);

    const statsRes = await fetch(
      `${baseA}/api/stats?days=30&today=${encodeURIComponent(todayKey)}`
    );
    assert.equal(statsRes.status, 200);
    const statsJson = await statsRes.json();
    assert.equal(statsJson.totalSeconds, 360);
    assert.equal(statsJson.todaySeconds, 180);
    assert.equal(statsJson.activeDays, 2);
    assert.equal(statsJson.currentStreakDays, 2);
    assert.equal(statsJson.longestStreakDays, 2);
    assert.equal(statsJson.topBooks.length, 1);
    assert.equal(statsJson.topBooks[0].bookId, uploadedBook.id);
    assert.equal(statsJson.topBooks[0].totalPages, 12);

    const statsPageRes = await fetch(`${baseA}/stats`);
    assert.equal(statsPageRes.status, 200);
    console.log("   PASS: reading stats API & /stats page");

    // ── 3. Unified Lookup API (fallback + AI + LRU cache) ───────────────
    console.log("3. Testing /api/lookup fallback, AI modes, and LRU cache...");
    const fbRes = await fetch(`${baseA}/api/lookup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "serendipity", mode: "dictionary" }),
    });
    assert.equal(fbRes.status, 200);
    const fbJson = await fbRes.json();
    assert.equal(fbJson.result.source, "fallback");

    // Configure mock OpenAI profile in Server A settings
    const setAiRes = await fetch(`${baseA}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          baseUrl: `http://127.0.0.1:${mockAi.port}/v1`,
          apiKey: "sk-phase12-secret-key",
          model: "mock-gpt",
          profiles: [
            {
              id: "mock-p1",
              name: "MockGPT",
              baseUrl: `http://127.0.0.1:${mockAi.port}/v1`,
              apiKey: "sk-phase12-secret-key",
              model: "mock-gpt",
            },
          ],
          activeProfileId: "mock-p1",
        },
        reader: {
          theme: "sepia",
          fontSize: 20,
          lineHeight: 1.9,
          customCss: "p { letter-spacing: 0.02em; }",
        },
        tts: {
          rate: 1.25,
          pitch: 4,
          pronunciationRules: [
            {
              id: "r1",
              pattern: "InkLeaf",
              replacement: "墨笺",
              isRegex: false,
              enabled: true,
            },
          ],
        },
      }),
    });
    assert.equal(setAiRes.status, 200);

    const callsBefore = mockAi.calls.length;
    const dictRes = await fetch(`${baseA}/api/lookup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "serendipity",
        mode: "dictionary",
        context: "Serendipity is wonderful.",
        bookTitle: "Phase 12 Test Book",
      }),
    });
    assert.equal(dictRes.status, 200);
    const dictJson = await dictRes.json();
    assert.equal(dictJson.result.source, "ai");
    assert.equal(dictJson.cached, false);
    assert.equal(mockAi.calls.length, callsBefore + 1);

    // Repeat same query -> LRU cache hit, zero extra AI calls
    const dictCachedRes = await fetch(`${baseA}/api/lookup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "serendipity",
        mode: "dictionary",
        context: "Serendipity is wonderful.",
        bookTitle: "Phase 12 Test Book",
      }),
    });
    const dictCachedJson = await dictCachedRes.json();
    assert.equal(dictCachedJson.cached, true);
    assert.equal(mockAi.calls.length, callsBefore + 1);

    const trRes = await fetch(`${baseA}/api/lookup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "Knowledge grows when readers take notes.",
        mode: "translate",
        targetLang: "zh-CN",
      }),
    });
    const trJson = await trRes.json();
    assert.equal(trJson.result.mode, "translate");
    assert.ok(trJson.result.summary.includes("译文"));

    const encRes = await fetch(`${baseA}/api/lookup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "Serendipity",
        mode: "encyclopedia",
      }),
    });
    const encJson = await encRes.json();
    assert.equal(encJson.result.mode, "encyclopedia");
    assert.ok(encJson.result.summary.includes("百科"));
    console.log("   PASS: /api/lookup fallback, AI modes & cache");

    // ── 4. Batch Bilingual Translation API & SQLite Cache ───────────────
    console.log("4. Testing /api/translate/batch & SQLite chapter_translations cache...");
    const batchParas = [
      "First paragraph of chapter one.",
      "Second paragraph of chapter one.",
      "Third paragraph of chapter one.",
    ];
    // Test blank paragraph preservation (index alignment must not shift!)
    const sparseRes = await fetch(`${baseA}/api/translate/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId: uploadedBook.id,
        spineIndex: 1,
        targetLang: "zh-CN",
        paragraphs: ["Sparse first.", "   ", "Sparse third."],
      }),
    });
    assert.equal(sparseRes.status, 200);
    const sparseJson = await sparseRes.json();
    assert.equal(sparseJson.translations.length, 3);
    assert.ok(sparseJson.translations[0].includes("Sparse first."));
    assert.equal(sparseJson.translations[1], "");
    assert.ok(sparseJson.translations[2].includes("Sparse third."));

    const aiCallsBeforeBatch = mockAi.calls.length;
    const b1Res = await fetch(`${baseA}/api/translate/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId: uploadedBook.id,
        spineIndex: 0,
        targetLang: "zh-CN",
        paragraphs: batchParas,
      }),
    });
    assert.equal(b1Res.status, 200);
    const b1Json = await b1Res.json();
    assert.equal(b1Json.translations.length, 3);
    assert.equal(b1Json.cachedCount, 0);
    assert.equal(b1Json.translatedCount, 3);
    assert.equal(mockAi.calls.length, aiCallsBeforeBatch + 1);

    // Second request: 100% SQLite cache hit, 0 upstream calls
    const b2Res = await fetch(`${baseA}/api/translate/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId: uploadedBook.id,
        spineIndex: 0,
        targetLang: "zh-CN",
        paragraphs: batchParas,
      }),
    });
    assert.equal(b2Res.status, 200);
    const b2Json = await b2Res.json();
    assert.equal(b2Json.cachedCount, 3);
    assert.equal(b2Json.translatedCount, 0);
    assert.deepEqual(b2Json.translations, b1Json.translations);
    assert.equal(mockAi.calls.length, aiCallsBeforeBatch + 1);

    // Force refresh -> calls upstream again
    const b3Res = await fetch(`${baseA}/api/translate/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId: uploadedBook.id,
        spineIndex: 0,
        targetLang: "zh-CN",
        paragraphs: batchParas,
        force: true,
      }),
    });
    assert.equal(b3Res.status, 200);
    const b3Json = await b3Res.json();
    assert.equal(b3Json.translatedCount, 3);
    assert.equal(mockAi.calls.length, aiCallsBeforeBatch + 2);
    console.log("   PASS: /api/translate/batch + SQLite cache + blank-slot alignment");

    // Seed shelves, tags, progress, green highlight, bookmark, and Chinese custom font on Server A
    const shelfRes = await fetch(`${baseA}/api/shelves`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "经典收藏" }),
    });
    assert.equal(shelfRes.status, 201);
    const shelf = (await shelfRes.json()).shelf;

    const patchBookRes = await fetch(`${baseA}/api/books/${uploadedBook.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shelf_ids: [shelf.id], tags: ["英文精读"] }),
    });
    assert.equal(patchBookRes.status, 200);

    await fetch(`${baseA}/api/books/${uploadedBook.id}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi: "epubcfi(/6/4!/4/2/1:0)",
        percentage: 42,
        chapter_title: "Chapter One",
        spine_index: 0,
        chapter_fraction: 0.42,
      }),
    });

    await fetch(`${baseA}/api/books/${uploadedBook.id}/highlights`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi_range: "epubcfi(/6/4!/4/2,/1:0,/1:11)",
        text: "Serendipity",
        note: "珍贵的意外发现",
        color: "green",
        chapter_title: "Chapter One",
      }),
    });

    await fetch(`${baseA}/api/books/${uploadedBook.id}/bookmarks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi: "epubcfi(/6/4!/4/2/1:0)",
        label: "Chapter One",
        excerpt: "Serendipity is the occurrence",
      }),
    });

    // Upload a Chinese-named custom WOFF2 font (valid wOF2 magic bytes) on Server A
    const validWoff2 = Buffer.concat([Buffer.from("wOF2", "ascii"), Buffer.alloc(64, 1)]);
    const fontForm = new FormData();
    fontForm.append(
      "file",
      new Blob([validWoff2], { type: "font/woff2" }),
      "墨笺测试字体.woff2"
    );
    const fontUpRes = await fetch(`${baseA}/api/fonts`, {
      method: "POST",
      body: fontForm,
    });
    assert.equal(fontUpRes.status, 201, `Font upload failed: ${await fontUpRes.clone().text()}`);

    // ── 5. Settings JSON Backup & Restore ───────────────────────────────
    console.log("5. Testing Settings JSON backup & restore (secret redaction + ReDoS & URL sanitization)...");
    const expNoSecRes = await fetch(`${baseA}/api/backup/settings`);
    assert.equal(expNoSecRes.status, 200);
    const expNoSec = await expNoSecRes.json();
    assert.equal(expNoSec.format, "inkleaf-settings-v1");
    assert.equal(expNoSec.includesSecrets, false);
    assert.equal(expNoSec.ai.apiKey, "");
    assert.equal(expNoSec.reader.theme, "sepia");

    const expWithSecRes = await fetch(
      `${baseA}/api/backup/settings?includeSecrets=1`
    );
    assert.equal(expWithSecRes.status, 200);
    const expWithSec = await expWithSecRes.json();
    assert.equal(expWithSec.ai.apiKey, "sk-phase12-secret-key");

    // Reject invalid JSON settings import with 400
    const badSettingsRes = await fetch(`${baseA}/api/backup/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app: "other-app", type: "unknown" }),
    });
    assert.equal(badSettingsRes.status, 400);

    // ── 6. Full Library ZIP Backup & Cross-Instance Restore ─────────────
    console.log("6. Testing Full Library ZIP export, Zip Bomb defense & clean cross-instance restore...");
    const zipRes = await fetch(`${baseA}/api/backup/library?includeSecrets=1`);
    assert.equal(zipRes.status, 200);
    assert.ok(
      (zipRes.headers.get("content-type") || "").includes("application/zip")
    );
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    const parsedZip = await JSZip.loadAsync(zipBuf);
    assert.ok(parsedZip.file("manifest.json"), "ZIP missing manifest.json");
    assert.ok(parsedZip.file("library-data.json"), "ZIP missing library-data.json");
    assert.ok(
      Object.keys(parsedZip.files).some((n) => n.startsWith("fonts/") && n.includes("墨笺测试字体")),
      "Chinese custom font should be included in library ZIP"
    );

    // Boot a brand-new clean Next.js Server B with empty DATA_DIR and an env OPENAI_API_KEY
    // (verifying env secrets are NEVER exfiltrated by ?includeSecrets=1)
    srvB = startNextServer({
      port: portB,
      dataDir: dataDirB,
      extraEnv: { OPENAI_API_KEY: "sk-env-must-never-leak" },
    });
    await waitForServer(`${baseB}/api/books`);

    const envCheckExp = await (
      await fetch(`${baseB}/api/backup/settings?includeSecrets=1`)
    ).json();
    assert.equal(
      envCheckExp.ai.apiKey,
      "",
      "Server env OPENAI_API_KEY must never leak into backup export"
    );

    // Reject Zip Bomb (oversized manifest.json > 1 MB compressed to tiny ZIP) with 400
    const bombZip = new JSZip();
    bombZip.file("manifest.json", " ".repeat(1_500_000));
    bombZip.file("library-data.json", "{}");
    const bombBuf = await bombZip.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
      compressionOptions: { level: 9 },
    });
    const bombForm = new FormData();
    bombForm.append(
      "file",
      new Blob([bombBuf], { type: "application/zip" }),
      "bomb.zip"
    );
    const bombRes = await fetch(`${baseB}/api/backup/library`, {
      method: "POST",
      body: bombForm,
    });
    assert.equal(bombRes.status, 400, "Oversized manifest zip bomb must return 400");

    // Reject corrupt ZIP with 400
    const badZipForm = new FormData();
    badZipForm.append(
      "file",
      new Blob([Buffer.from("not-a-zip-archive")], { type: "application/zip" }),
      "bad.zip"
    );
    const badZipRes = await fetch(`${baseB}/api/backup/library`, {
      method: "POST",
      body: badZipForm,
    });
    assert.equal(badZipRes.status, 400);

    // Restore valid Library ZIP into clean Server B (BEFORE standalone settings import so shelves/tags counts are verified!)
    const restoreForm = new FormData();
    restoreForm.append(
      "file",
      new Blob([zipBuf], { type: "application/zip" }),
      "inkleaf-backup.zip"
    );
    const restoreRes = await fetch(`${baseB}/api/backup/library`, {
      method: "POST",
      body: restoreForm,
    });
    assert.equal(
      restoreRes.status,
      200,
      `Restore failed: ${await restoreRes.clone().text()}`
    );
    const restoreJson = await restoreRes.json();
    assert.equal(restoreJson.report.restoredBooks, 1);
    assert.equal(restoreJson.report.restoredProgress, 1);
    assert.equal(restoreJson.report.restoredHighlights, 1);
    assert.equal(restoreJson.report.restoredBookmarks, 1);
    assert.equal(restoreJson.report.restoredShelves, 1);
    assert.equal(restoreJson.report.restoredTags, 1);
    assert.equal(restoreJson.report.restoredSessions, 2);
    assert.equal(restoreJson.report.restoredFonts, 1);

    // Verify restored book, binary bytes, progress, green highlight, stats, font & bilingual cache on Server B
    const booksB = (await (await fetch(`${baseB}/api/books`)).json()).books;
    assert.equal(booksB.length, 1);
    const restoredBook = booksB[0];
    assert.equal(restoredBook.title, uploadedBook.title);
    const restoredFileBytes = Buffer.from(
      await (await fetch(`${baseB}/api/books/${restoredBook.id}/file`)).arrayBuffer()
    );
    assert.equal(Buffer.compare(origFileBytes, restoredFileBytes), 0);

    const progB = (
      await (await fetch(`${baseB}/api/books/${restoredBook.id}/progress`)).json()
    ).progress;
    assert.ok(Math.abs(progB.percentage - 42) < 0.001);

    const hlB = (
      await (await fetch(`${baseB}/api/books/${restoredBook.id}/highlights`)).json()
    ).highlights;
    assert.equal(hlB.length, 1);
    assert.equal(hlB[0].note, "珍贵的意外发现");
    assert.equal(hlB[0].color, "green");

    const statsB = await (
      await fetch(`${baseB}/api/stats?days=14&today=${encodeURIComponent(todayKey)}`)
    ).json();
    assert.equal(statsB.totalSeconds, 360);
    assert.equal(statsB.monthSeconds, 360);
    assert.equal(statsB.currentStreakDays, 2);

    const fontsB = (await (await fetch(`${baseB}/api/fonts`)).json()).fonts;
    assert.ok(
      fontsB.some((f) => String(f.file || "").includes("墨笺测试字体")),
      "Chinese custom font should be restored on Server B"
    );

    // Verify chapter_translations cache was restored on Server B (0 upstream calls!)
    const callsBeforeB = mockAi.calls.length;
    const cacheCheckB = await fetch(`${baseB}/api/translate/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId: restoredBook.id,
        spineIndex: 0,
        targetLang: "zh-CN",
        paragraphs: batchParas,
      }),
    });
    assert.equal(cacheCheckB.status, 200);
    const cacheCheckBJson = await cacheCheckB.json();
    assert.equal(cacheCheckBJson.cachedCount, 3);
    assert.equal(cacheCheckBJson.translatedCount, 0);
    assert.equal(mockAi.calls.length, callsBeforeB);

    // Idempotent re-import of the same ZIP -> ALL counters must be 0, skippedBooks === 1
    const restoreForm2 = new FormData();
    restoreForm2.append(
      "file",
      new Blob([zipBuf], { type: "application/zip" }),
      "inkleaf-backup.zip"
    );
    const restoreRes2 = await fetch(`${baseB}/api/backup/library`, {
      method: "POST",
      body: restoreForm2,
    });
    assert.equal(restoreRes2.status, 200);
    const restoreJson2 = await restoreRes2.json();
    assert.equal(restoreJson2.report.restoredBooks, 0);
    assert.equal(restoreJson2.report.skippedBooks, 1);
    assert.equal(restoreJson2.report.restoredProgress, 0);
    assert.equal(restoreJson2.report.restoredSessions, 0);
    assert.equal(restoreJson2.report.restoredShelves, 0);
    assert.equal(restoreJson2.report.restoredTags, 0);
    const booksBAfter = (await (await fetch(`${baseB}/api/books`)).json()).books;
    assert.equal(booksBAfter.length, 1);

    // Test Settings JSON import with both nested-quantifier & alternation ReDoS + javascript: URL
    const tamperedSettings = structuredClone(expWithSec);
    tamperedSettings.ai.baseUrl = "javascript:alert(1)";
    tamperedSettings.tts.pronunciationRules.push(
      {
        id: "evil-redos-nested",
        pattern: "(a+)+$",
        replacement: "boom",
        isRegex: true,
        enabled: true,
      },
      {
        id: "evil-redos-alt",
        pattern: "(a|a)+$",
        replacement: "boom2",
        isRegex: true,
        enabled: true,
      }
    );
    const impSetRes = await fetch(`${baseB}/api/backup/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(tamperedSettings),
    });
    assert.equal(impSetRes.status, 200);
    const settingsB = await (await fetch(`${baseB}/api/settings`)).json();
    assert.equal(settingsB.reader.theme, "sepia");
    assert.equal(settingsB.tts.rate, 1.25);
    assert.ok(
      !String(settingsB.ai.baseUrl || "").startsWith("javascript:"),
      "Non-HTTP AI baseUrl must be rejected"
    );
    assert.equal(
      settingsB.tts.pronunciationRules.some((r) => r.id === "evil-redos-nested"),
      false,
      "Nested quantifier ReDoS rule should have been stripped"
    );
    assert.equal(
      settingsB.tts.pronunciationRules.some((r) => r.id === "evil-redos-alt"),
      false,
      "Alternation ReDoS rule should have been stripped"
    );
    assert.equal(
      settingsB.tts.pronunciationRules.some((r) => r.pattern === "InkLeaf"),
      true
    );

    // Verify ON DELETE CASCADE removes reading_sessions when book is deleted
    const delRes = await fetch(`${baseB}/api/books/${restoredBook.id}`, {
      method: "DELETE",
    });
    assert.equal(delRes.status, 200);
    const statsBAfterDel = await (
      await fetch(`${baseB}/api/stats?days=30&today=${encodeURIComponent(todayKey)}`)
    ).json();
    assert.equal(statsBAfterDel.totalSeconds, 0);
    console.log("   PASS: Library ZIP backup, Zip Bomb guard, Chinese font, translation cache, idempotency & cascade");

    // ── 7. Auth 401 Guard on all new Phase 12 endpoints ─────────────────
    console.log("7. Testing 401 auth guard on all Phase 12 endpoints...");
    srvAuth = startNextServer({
      port: portAuth,
      dataDir: dataDirAuth,
      extraEnv: { ACCESS_PASSWORD: "phase12-secret-pass" },
    });
    await waitForServer(`${baseAuth}/api/auth`);

    const guardedRequests = [
      ["GET", "/api/stats"],
      ["POST", "/api/stats/heartbeat"],
      ["POST", "/api/lookup"],
      ["POST", "/api/translate/batch"],
      ["GET", "/api/backup/settings"],
      ["POST", "/api/backup/settings"],
      ["GET", "/api/backup/library"],
      ["POST", "/api/backup/library"],
    ];
    for (const [method, endpoint] of guardedRequests) {
      const r = await fetch(`${baseAuth}${endpoint}`, {
        method,
        headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
        body: method === "POST" ? "{}" : undefined,
      });
      assert.equal(
        r.status,
        401,
        `Expected 401 for ${method} ${endpoint}, got ${r.status}`
      );
    }
    console.log("   PASS: All Phase 12 endpoints protected by 401 auth guard");

    console.log("\nALL PHASE 12 CHECKS PASSED!");
  } catch (err) {
    if (srvA) console.error("\n[Server A Logs]\n", srvA.getLogs().slice(-1200));
    if (srvB) console.error("\n[Server B Logs]\n", srvB.getLogs().slice(-1200));
    if (srvAuth) console.error("\n[Server Auth Logs]\n", srvAuth.getLogs().slice(-1200));
    throw err;
  } finally {
    await Promise.all([
      stopChild(srvA?.child),
      stopChild(srvB?.child),
      stopChild(srvAuth?.child),
    ]);
    await new Promise((r) => mockAi.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
