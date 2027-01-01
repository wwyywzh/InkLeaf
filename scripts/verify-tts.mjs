import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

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

function loadTtsPreprocessModule(tmpDir) {
  const outDir = path.join(tmpDir, "compiled-tts");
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
      path.join(process.cwd(), "src/lib/tts-preprocess.ts"),
    ],
    { stdio: "pipe" }
  );
  return import(pathToFileURL(path.join(outDir, "tts-preprocess.js")).href);
}

function buildMinimalPdf(lines) {
  const esc = (s) =>
    s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  let y = 720;
  const ops = ["BT", "/F1 14 Tf"];
  for (const line of lines) {
    ops.push(`1 0 0 1 64 ${y} Tm (${esc(line)}) Tj`);
    y -= 28;
  }
  ops.push("ET");
  const stream = `${ops.join("\n")}\n`;

  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream\nendobj\n`,
    "6 0 obj\n<< /Title (TTS Filter PDF) /Author (InkLeaf) >>\nendobj\n",
  ];

  const chunks = ["%PDF-1.4\n"];
  const offsets = [0];
  let cursor = Buffer.byteLength(chunks[0], "latin1");
  for (const obj of objects) {
    offsets.push(cursor);
    chunks.push(obj);
    cursor += Buffer.byteLength(obj, "latin1");
  }

  const xrefOffset = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(xref, trailer);

  return Buffer.from(chunks.join(""), "latin1");
}

function startMockOpenAiTtsServer() {
  const receivedInputs = [];
  const mp3Payload = Buffer.concat([
    Buffer.from("ID3", "ascii"),
    Buffer.alloc(32, 7),
  ]);

  const server = http.createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/v1/audio/speech") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      receivedInputs.push({
        input: body.input,
        voice: body.voice,
        speed: body.speed,
        model: body.model,
        auth: req.headers.authorization || "",
      });
      res.writeHead(200, {
        "Content-Type": "audio/mpeg",
        "Content-Length": String(mp3Payload.length),
      });
      res.end(mp3Payload);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port, receivedInputs });
    });
  });
}

async function startNextServer(dataDir, port) {
  const child = spawn(
    process.execPath,
    [
      path.join(process.cwd(), "node_modules/next/dist/bin/next"),
      "start",
      "-H",
      "127.0.0.1",
      "-p",
      String(port),
    ],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DATA_DIR: dataDir,
        ACCESS_PASSWORD: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForServer(`${baseUrl}/api/books`);
  return {
    child,
    baseUrl,
    getStderr: () => stderr,
    async stop() {
      child.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 350));
    },
  };
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-verify-tts-"));
  const dataDir = path.join(tmpRoot, "data");
  fs.mkdirSync(dataDir, { recursive: true });

  // ─── Check 1: Unit tests for src/lib/tts-preprocess.ts ───
  const mod = await loadTtsPreprocessModule(tmpRoot);
  const {
    sanitizePronunciationRules,
    formatEdgePitch,
    formatBrowserPitch,
    splitIntoTtsChunks,
    preprocessTextForSpeech,
    estimateChunksDurationSeconds,
  } = mod;

  assert.equal(formatEdgePitch(0), "+0Hz");
  assert.equal(formatEdgePitch(50), "+20Hz");
  assert.equal(formatEdgePitch(-99), "-20Hz");
  assert.equal(formatBrowserPitch(0), 1);
  assert.equal(formatBrowserPitch(20), 1.25);
  assert.equal(formatBrowserPitch(-20), 0.75);

  const sanitized = sanitizePronunciationRules([
    { id: "r1", pattern: "长老", replacement: "掌老", isRegex: false, enabled: true },
    { id: "r2", pattern: "\\bGPU\\b", replacement: "显卡", isRegex: true, enabled: true },
    { id: "r3", pattern: "\\bUSD\\b", replacement: "$& $100", isRegex: true, enabled: true },
    { id: "bad-redos", pattern: "(a+)+$", replacement: "x", isRegex: true, enabled: true },
    { id: "bad-syntax", pattern: "[unclosed", replacement: "x", isRegex: true, enabled: true },
  ]);
  assert.equal(sanitized.length, 3, "ReDoS and invalid regex pronunciation rules should be dropped");

  const filteredChunks = splitIntoTtsChunks(
    "第一段正文内容。\n\n--------\n\n广告：请访问盗版站获取最新章节\n\n第二段带有[广告标签]的正文。",
    170,
    [
      {
        id: "f1",
        name: "去广告段",
        pattern: "盗版站",
        flags: "g",
        mode: "hide-paragraph",
        enabled: true,
      },
      {
        id: "f2",
        name: "去内联标签",
        pattern: "\\[广告标签\\]",
        flags: "g",
        mode: "hide-match",
        enabled: true,
      },
    ]
  );
  assert.deepEqual(filteredChunks, ["第一段正文内容。", "第二段带有的正文。"]);

  const cleanedSpoken = preprocessTextForSpeech(
    "长老检查了 GPU [1] ①，请看https://example.com/a，价格是 USD。",
    { cleanTextForSpeech: true, pronunciationRules: sanitized }
  );
  assert.ok(cleanedSpoken.includes("掌老"), `Expected pronunciation substitution, got ${cleanedSpoken}`);
  assert.ok(cleanedSpoken.includes("显卡"), `Expected regex pronunciation substitution, got ${cleanedSpoken}`);
  assert.ok(cleanedSpoken.includes("$& $100"), `Regex replacement must keep literal $&/$100, got ${cleanedSpoken}`);
  assert.ok(cleanedSpoken.includes("，价格是"), `URL_RE must preserve trailing CJK comma, got ${cleanedSpoken}`);
  assert.ok(!cleanedSpoken.includes("https://"), `Expected URL stripped, got ${cleanedSpoken}`);
  assert.ok(!cleanedSpoken.includes("[1]"), `Expected footnote stripped, got ${cleanedSpoken}`);
  assert.ok(!cleanedSpoken.includes("①"), `Expected circled number stripped, got ${cleanedSpoken}`);

  // Chained amplification DoS guard: 5 rules of "a" -> "a".repeat(120) must cap at <= 3000 chars
  const chainRules = Array.from({ length: 5 }, (_, i) => ({
    id: `amp-${i}`,
    pattern: "a",
    replacement: "a".repeat(120),
    isRegex: false,
    enabled: true,
  }));
  const bounded = preprocessTextForSpeech("a", {
    cleanTextForSpeech: false,
    pronunciationRules: chainRules,
  });
  assert.ok(bounded.length <= 3000 && bounded.length > 0, `Expected bounded <=3000 chars, got ${bounded.length}`);

  assert.equal(
    preprocessTextForSpeech("https://example.com [2] ① --- ***", {
      cleanTextForSpeech: true,
    }),
    "",
    "Symbol/URL-only chunk should collapse to empty string"
  );

  const durSlow = estimateChunksDurationSeconds(["第一段比较长的中文内容测试。"], 0, 1.0, 200);
  const durFast = estimateChunksDurationSeconds(["第一段比较长的中文内容测试。"], 0, 2.0, 0);
  assert.ok(durSlow > durFast && durFast > 0, "Duration estimate should decrease at faster rate");
  console.log("PASS 1/7: tts-preprocess unit checks (filtering, CJK URL boundary, literal $&, OOM expansion cap, ReDoS guard, pitch & duration)");

  const mockTts = await startMockOpenAiTtsServer();
  let srv = null;

  try {
    const port1 = await getFreePort();
    srv = await startNextServer(dataDir, port1);

    // ─── Check 2: Settings API TTS persistence & clamping ───
    const putSettingsRes = await fetch(`${srv.baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tts: {
          provider: "openai",
          openaiBaseUrl: `http://127.0.0.1:${mockTts.port}/v1`,
          openaiApiKey: "mock-tts-key",
          openaiModel: "tts-1",
          openaiVoice: "alloy",
          rate: 1.25,
          pitch: 99,
          volume: 0.05,
          sentencePauseMs: 5000,
          fallbackToBrowser: false,
          cleanTextForSpeech: true,
          pronunciationRules: [
            { id: "p1", pattern: "长老", replacement: "掌老", isRegex: false, enabled: true },
            { id: "p2", pattern: "银行", replacement: "银航", isRegex: false, enabled: true },
            { id: "p3", pattern: "(a+)+$", replacement: "bad", isRegex: true, enabled: true },
          ],
        },
        reader: {
          textFilterRules: [
            {
              id: "tf1",
              name: "去盗版水印",
              pattern: "盗版站|WATERMARK_BANNER",
              flags: "g",
              mode: "hide-paragraph",
              enabled: true,
            },
          ],
        },
      }),
    });
    assert.equal(putSettingsRes.status, 200, "PUT /api/settings should succeed");
    const putJson = await putSettingsRes.json();
    assert.equal(putJson.tts.pitch, 20, "pitch should clamp to +20");
    assert.equal(putJson.tts.volume, 0.2, "volume should clamp to 0.2");
    assert.equal(putJson.tts.sentencePauseMs, 1200, "sentencePauseMs should clamp to 1200");
    assert.equal(putJson.tts.fallbackToBrowser, false);
    assert.equal(putJson.tts.cleanTextForSpeech, true);
    assert.equal(putJson.tts.pronunciationRules.length, 2, "ReDoS rule must be filtered out");

    const getSettingsRes = await fetch(`${srv.baseUrl}/api/settings`);
    assert.equal(getSettingsRes.status, 200);
    const getSettingsJson = await getSettingsRes.json();
    assert.equal(getSettingsJson.tts.pitch, 20);
    assert.equal(getSettingsJson.tts.pronunciationRules[0].replacement, "掌老");
    console.log("PASS 2/7: GET/PUT /api/settings persists, clamps, and sanitizes extended TTS settings");

    // ─── Check 3: Chapter API honors ReaderSettings.textFilterRules for BOTH EPUB/TXT and PDF ───
    const txtContent = [
      "第一章 启程",
      "",
      "清晨的微风拂过书桌。",
      "",
      "===============",
      "",
      "请访问盗版站获取最新章节。",
      "",
      "远处的钟声缓缓响起。",
    ].join("\n");
    const txtForm = new FormData();
    txtForm.append(
      "file",
      new Blob([Buffer.from(txtContent, "utf8")], { type: "text/plain" }),
      "tts-filter-test.txt"
    );
    const txtUploadRes = await fetch(`${srv.baseUrl}/api/books`, {
      method: "POST",
      body: txtForm,
    });
    assert.equal(txtUploadRes.status, 201, `TXT upload failed: ${await txtUploadRes.clone().text()}`);
    const txtUploaded = await txtUploadRes.json();
    const txtBookId = txtUploaded.book?.id || txtUploaded.id;

    const chapRes = await fetch(`${srv.baseUrl}/api/books/${txtBookId}/chapter?spineIndex=0`);
    assert.equal(chapRes.status, 200);
    const chapJson = await chapRes.json();
    const joined = chapJson.chunks.join(" ");
    assert.ok(joined.includes("清晨的微风拂过书桌"));
    assert.ok(joined.includes("远处的钟声缓缓响起"));
    assert.ok(!joined.includes("盗版站"));
    assert.ok(!joined.includes("==="));

    // Also test PDF page chunking with textFilterRules
    const pdfBuf = buildMinimalPdf([
      "Readable PDF sentence one.",
      "WATERMARK_BANNER hidden line",
      "Readable PDF sentence two.",
    ]);
    const pdfForm = new FormData();
    pdfForm.append(
      "file",
      new Blob([pdfBuf], { type: "application/pdf" }),
      "tts-filter-test.pdf"
    );
    const pdfUploadRes = await fetch(`${srv.baseUrl}/api/books`, {
      method: "POST",
      body: pdfForm,
    });
    assert.equal(pdfUploadRes.status, 201, `PDF upload failed: ${await pdfUploadRes.clone().text()}`);
    const pdfUploaded = await pdfUploadRes.json();
    const pdfBookId = pdfUploaded.book?.id || pdfUploaded.id;

    const pdfChapRes = await fetch(`${srv.baseUrl}/api/books/${pdfBookId}/chapter?spineIndex=0`);
    assert.equal(pdfChapRes.status, 200);
    const pdfChapJson = await pdfChapRes.json();
    const pdfJoined = pdfChapJson.chunks.join(" ");
    assert.ok(pdfJoined.includes("Readable PDF sentence one."), `Expected PDF line 1: ${pdfJoined}`);
    assert.ok(pdfJoined.includes("Readable PDF sentence two."), `Expected PDF line 2: ${pdfJoined}`);
    assert.ok(!pdfJoined.includes("WATERMARK_BANNER"), `Expected filtered PDF watermark omitted: ${pdfJoined}`);
    console.log("PASS 3/7: /api/books/[id]/chapter filters watermarks & dividers for both EPUB/TXT and PDF");

    // ─── Check 4: /api/tts/speak 204 skip, preprocessing, & preview bypass ───
    const emptyRes = await fetch(`${srv.baseUrl}/api/tts/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "https://example.com [1] ① ---",
        provider: "openai",
      }),
    });
    assert.equal(emptyRes.status, 204, `Expected 204 for non-speakable text, got ${emptyRes.status}`);
    assert.equal(emptyRes.headers.get("x-tts-empty"), "1");
    assert.equal(mockTts.receivedInputs.length, 0, "Empty chunk should not call upstream TTS");

    const sampleInput = "长老来到了银行 [2] https://example.com/ref";
    const missRes = await fetch(`${srv.baseUrl}/api/tts/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: sampleInput, provider: "openai" }),
    });
    assert.equal(missRes.status, 200);
    assert.equal(missRes.headers.get("x-tts-cache"), "MISS");
    assert.ok((await missRes.arrayBuffer()).byteLength > 0);
    assert.equal(mockTts.receivedInputs.length, 1);
    assert.equal(mockTts.receivedInputs[0].input, "掌老来到了银航");

    // Preview mode with inline unsaved model & pronunciation override bypasses disk cache
    const previewRes = await fetch(`${srv.baseUrl}/api/tts/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "测试AT&T <preview>",
        provider: "openai",
        preview: true,
        openaiModel: "tts-1-hd-preview",
        openaiApiKey: "unsaved-preview-key",
        pronunciationRules: [
          { id: "ov1", pattern: "AT&T", replacement: "美国电信", isRegex: false, enabled: true },
        ],
      }),
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.headers.get("x-tts-cache"), "BYPASS");
    assert.ok((await previewRes.arrayBuffer()).byteLength > 0);
    assert.equal(mockTts.receivedInputs.length, 2);
    assert.equal(mockTts.receivedInputs[1].model, "tts-1-hd-preview");
    assert.equal(mockTts.receivedInputs[1].auth, "Bearer unsaved-preview-key");
    assert.equal(mockTts.receivedInputs[1].input, "测试美国电信 <preview>");
    console.log("PASS 4/7: /api/tts/speak handles 204 skip, lexicon substitution, and uncached preview overrides");

    // ─── Check 5: Persistent memory + disk cache across server restart & corrupted .bin recovery ───
    const memHitRes = await fetch(`${srv.baseUrl}/api/tts/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: sampleInput, provider: "openai" }),
    });
    assert.equal(memHitRes.status, 200);
    assert.equal(memHitRes.headers.get("x-tts-cache"), "HIT");
    assert.equal(memHitRes.headers.get("x-tts-cache-tier"), "memory");
    assert.equal(mockTts.receivedInputs.length, 2, "Memory cache hit should not call upstream");

    const statsRes = await fetch(`${srv.baseUrl}/api/tts/cache`);
    assert.equal(statsRes.status, 200);
    const statsJson = await statsRes.json();
    assert.equal(statsJson.files, 1, `Preview bypass must not pollute disk cache; expected 1 file, got ${JSON.stringify(statsJson)}`);
    assert.ok(statsJson.totalBytes > 0);
    assert.equal(statsJson.memoryEntries, 1);

    // Restart Next.js server with the same DATA_DIR to verify cold-start disk cache HIT
    await srv.stop();
    const port2 = await getFreePort();
    srv = await startNextServer(dataDir, port2);

    const diskHitRes = await fetch(`${srv.baseUrl}/api/tts/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: sampleInput, provider: "openai" }),
    });
    assert.equal(diskHitRes.status, 200);
    assert.equal(diskHitRes.headers.get("x-tts-cache"), "HIT");
    assert.equal(diskHitRes.headers.get("x-tts-cache-tier"), "disk");
    assert.ok((await diskHitRes.arrayBuffer()).byteLength > 0);
    assert.equal(mockTts.receivedInputs.length, 2, "Disk cache hit across restart must not call upstream");

    // Corrupt the cached .bin file on disk and restart to verify graceful self-healing recovery
    const cacheDir = path.join(dataDir, "tts-cache");
    const binFiles = fs.readdirSync(cacheDir).filter((f) => f.endsWith(".bin"));
    assert.equal(binFiles.length, 1);
    fs.writeFileSync(path.join(cacheDir, binFiles[0]), Buffer.from("CORRUPT_HEADER"));

    await srv.stop();
    const port3 = await getFreePort();
    srv = await startNextServer(dataDir, port3);

    const healedRes = await fetch(`${srv.baseUrl}/api/tts/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: sampleInput, provider: "openai" }),
    });
    assert.equal(healedRes.status, 200);
    assert.equal(healedRes.headers.get("x-tts-cache"), "MISS", "Corrupt .bin should auto-heal via MISS");
    assert.ok((await healedRes.arrayBuffer()).byteLength > 0);
    assert.equal(mockTts.receivedInputs.length, 3);
    console.log("PASS 5/7: Persistent TTS cache serves memory HIT, survives restart via disk HIT, and self-heals corrupt .bin files");

    // ─── Check 6: Cache clear via DELETE /api/tts/cache ───
    const delCacheRes = await fetch(`${srv.baseUrl}/api/tts/cache`, {
      method: "DELETE",
    });
    assert.equal(delCacheRes.status, 200);
    const delCacheJson = await delCacheRes.json();
    assert.ok(delCacheJson.removedFiles >= 1);
    assert.equal(delCacheJson.stats.files, 0);
    assert.equal(delCacheJson.stats.memoryEntries, 0);

    const afterClearRes = await fetch(`${srv.baseUrl}/api/tts/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: sampleInput, provider: "openai" }),
    });
    assert.equal(afterClearRes.status, 200);
    assert.equal(afterClearRes.headers.get("x-tts-cache"), "MISS");
    assert.equal(mockTts.receivedInputs.length, 4);
    console.log("PASS 6/7: DELETE /api/tts/cache clears both memory and disk caches cleanly");

    // ─── Check 7: Auth guard on /api/tts/cache and /api/tts/speak ───
    const lockRes = await fetch(`${srv.baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessPassword: "tts-secret-password" }),
    });
    assert.equal(lockRes.status, 200);

    const unauthCacheGet = await fetch(`${srv.baseUrl}/api/tts/cache`);
    assert.equal(unauthCacheGet.status, 401);
    const unauthCacheDel = await fetch(`${srv.baseUrl}/api/tts/cache`, {
      method: "DELETE",
    });
    assert.equal(unauthCacheDel.status, 401);
    const unauthSpeak = await fetch(`${srv.baseUrl}/api/tts/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "需要认证" }),
    });
    assert.equal(unauthSpeak.status, 401);
    console.log("PASS 7/7: Auth guard blocks unauthenticated /api/tts/cache and /api/tts/speak with 401");

    console.log("\nALL TTS VERIFICATION CHECKS PASSED (7/7)");
  } finally {
    if (srv) {
      await srv.stop();
      if (srv.getStderr() && process.env.DEBUG_TEST) {
        console.error(srv.getStderr());
      }
    }
    mockTts.server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
