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

function loadCompiledLibModules(tmpDir) {
  const outDir = path.join(tmpDir, "compiled-tts");
  fs.mkdirSync(outDir, { recursive: true });
  const nodeModulesLink = path.join(outDir, "node_modules");
  if (!fs.existsSync(nodeModulesLink)) {
    fs.symlinkSync(
      path.join(process.cwd(), "node_modules"),
      nodeModulesLink,
      "dir"
    );
  }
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
      path.join(process.cwd(), "src/lib/tts-cache.ts"),
    ],
    { stdio: "pipe" }
  );
  return Promise.all([
    import(pathToFileURL(path.join(outDir, "tts-preprocess.js")).href),
    import(pathToFileURL(path.join(outDir, "tts-cache.js")).href),
  ]);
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
  process.env.DATA_DIR = path.join(tmpRoot, "unit-cache-data");

  // ─── Check 1: Unit tests for src/lib/tts-preprocess.ts & tts-cache.ts ───
  const [mod, cacheMod] = await loadCompiledLibModules(tmpRoot);
  const {
    sanitizePronunciationRules,
    formatEdgePitch,
    formatBrowserPitch,
    splitIntoSentences,
    splitIntoTtsChunks,
    splitIntoTtsChunkItems,
    detectSentenceLanguage,
    resolveVoiceForChunk,
    computeSemanticPauseMs,
    buildSilentWavBytes,
    preprocessTextForSpeech,
    estimateChunksDurationSeconds,
  } = mod;

  assert.equal(formatEdgePitch(0), "+0Hz");
  assert.equal(formatEdgePitch(50), "+20Hz");
  assert.equal(formatEdgePitch(-99), "-20Hz");
  assert.equal(formatBrowserPitch(0), 1);
  assert.equal(formatBrowserPitch(20), 1.25);
  assert.equal(formatBrowserPitch(-20), 0.75);

  // English sentence splitting, abbreviations, decimals, semver, ellipsis, Node.js, URLs, closing quotes, word-boundary splitting
  const enSentences = splitIntoSentences(
    "Dr. Smith spent $3.14 on coffee (e.g. espresso). Then he smiled! Did J. K. Rowling arrive? She said, \"Yes.\""
  );
  assert.equal(enSentences.length, 4, `Expected 4 English sentences, got ${JSON.stringify(enSentences)}`);
  assert.ok(enSentences[0].includes("Dr. Smith") && enSentences[0].includes("3.14") && enSentences[0].includes("e.g."));
  assert.ok(enSentences[2].includes("J. K. Rowling"));
  assert.equal(enSentences[3], 'She said, "Yes."');

  // Regression: never silently drop text before non-terminating dots (Node.js, ellipsis, semver, J.K., URL, single quotes)
  assert.deepEqual(splitIntoSentences("Node.js is great. Really."), [
    "Node.js is great.",
    "Really.",
  ]);
  assert.deepEqual(splitIntoSentences("Wait... really? Yes!"), [
    "Wait...",
    "really?",
    "Yes!",
  ]);
  assert.deepEqual(splitIntoSentences("Version 1.2.3 is released. Upgrade now."), [
    "Version 1.2.3 is released.",
    "Upgrade now.",
  ]);
  assert.deepEqual(splitIntoSentences("J.K. Rowling wrote books. Great."), [
    "J.K. Rowling wrote books.",
    "Great.",
  ]);
  assert.deepEqual(splitIntoSentences("He said 'Hello.' Then he left."), [
    "He said 'Hello.'",
    "Then he left.",
  ]);
  assert.deepEqual(
    splitIntoSentences("See https://example.com/a.html for details. Thanks."),
    ["See https://example.com/a.html for details.", "Thanks."]
  );

  const cjkQuoteSentences = splitIntoSentences("她说：“你好世界。”他点了点头。");
  assert.deepEqual(cjkQuoteSentences, ["她说：“你好世界。”", "他点了点头。"]);

  const longEn = Array.from({ length: 18 }, (_, i) => `architecture${i}`).join(" ");
  const enWordChunks = splitIntoTtsChunks(longEn, 60);
  assert.ok(enWordChunks.length >= 3);
  for (const ch of enWordChunks) {
    assert.ok(ch.length <= 60, `Expected <=60 chars, got ${ch.length}`);
    assert.ok(!/^ture\d/.test(ch) && !/architec$/.test(ch), `Chunk must not cut mid-word: ${ch}`);
  }

  // Heading / dialogue metadata & semantic pauses
  const chunkItems = splitIntoTtsChunkItems(
    "第一章 夜色\n\n他低声说道：“今晚的月色很美，我们去江边走走吧。”说完转身离去。",
    { splitDialogue: true }
  );
  assert.equal(chunkItems[0].kind, "heading");
  assert.equal(chunkItems[0].isParagraphEnd, true);
  assert.ok(chunkItems.some((c) => c.kind === "dialogue" && c.text.includes("今晚的月色很美")));
  assert.ok(chunkItems.some((c) => c.kind === "narration" && c.text.includes("转身离去")));

  const headingPause = computeSemanticPauseMs(200, { kind: "heading", isParagraphEnd: true }, true);
  const paraPause = computeSemanticPauseMs(200, { kind: "narration", isParagraphEnd: true }, true);
  const normalPause = computeSemanticPauseMs(200, { kind: "narration", isParagraphEnd: false }, true);
  assert.ok(headingPause > paraPause && paraPause > normalPause && normalPause === 200);
  assert.equal(computeSemanticPauseMs(200, { kind: "heading", isParagraphEnd: true }, false), 200);
  assert.equal(computeSemanticPauseMs(0, { kind: "heading", isParagraphEnd: true }, true), 0);

  // Language detection & voice resolution
  assert.equal(detectSentenceLanguage("这是一段纯中文正文。"), "zh");
  assert.equal(detectSentenceLanguage("This is a purely English sentence."), "en");
  assert.equal(detectSentenceLanguage("これは日本語のテスト文章です。"), "ja");

  const resolvedEn = resolveVoiceForChunk({
    text: "This is an English paragraph inside a Chinese book.",
    kind: "narration",
    narratorVoice: "zh-CN-XiaoxiaoNeural",
    autoLanguageVoice: true,
    autoEnglishVoice: "en-US-GuyNeural",
    autoJapaneseVoice: "ja-JP-NanamiNeural",
    dialogueVoiceEnabled: true,
    dialogueVoice: "zh-CN-XiaoyiNeural",
  });
  assert.equal(resolvedEn.voice, "en-US-GuyNeural");
  assert.equal(resolvedEn.badge, "EN");

  const resolvedDlg = resolveVoiceForChunk({
    text: "“我们出发吧。”",
    kind: "dialogue",
    narratorVoice: "zh-CN-XiaoxiaoNeural",
    autoLanguageVoice: true,
    autoEnglishVoice: "en-US-GuyNeural",
    autoJapaneseVoice: "ja-JP-NanamiNeural",
    dialogueVoiceEnabled: true,
    dialogueVoice: "zh-CN-XiaoyiNeural",
  });
  assert.equal(resolvedDlg.voice, "zh-CN-XiaoyiNeural");
  assert.equal(resolvedDlg.badge, "对白");

  // Silent WAV generator (lock-screen keepalive bridge)
  const wavBytes = buildSilentWavBytes(250);
  assert.equal(Buffer.from(wavBytes.slice(0, 4)).toString("ascii"), "RIFF");
  assert.equal(Buffer.from(wavBytes.slice(8, 12)).toString("ascii"), "WAVE");
  assert.equal(wavBytes.length, 44 + 2000);
  assert.equal(wavBytes[44], 0x80);

  // INKTTS02 binary cache format round-trip with WordBoundary timings
  const unitKey = "a".repeat(64);
  const sampleTimings = [
    { offsetMs: 120, durationMs: 240, text: "墨笺" },
    { offsetMs: 360, durationMs: 300, text: "听书" },
  ];
  cacheMod.setTtsCachedAudio(unitKey, {
    buffer: Buffer.from("ID3dummy-audio-bytes"),
    appliedRate: 1.0,
    mime: "audio/mpeg",
    timings: sampleTimings,
  });
  const unitCacheFile = path.join(process.env.DATA_DIR, "tts-cache", `${unitKey}.bin`);
  assert.ok(fs.existsSync(unitCacheFile), "Expected INKTTS02 .bin file written");
  const rawDisk = fs.readFileSync(unitCacheFile);
  assert.equal(rawDisk.subarray(0, 8).toString("ascii"), "INKTTS02");
  const memHitUnit = cacheMod.getTtsCachedAudio(unitKey);
  assert.deepEqual(memHitUnit?.entry.timings, sampleTimings);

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
  console.log("PASS 1/9: tts-preprocess & INKTTS02 unit checks (EN/CJK splitting, dialogue/heading, auto-lang, semantic pauses, silent WAV, timings cache)");

  const mockTts = await startMockOpenAiTtsServer();
  let srv = null;

  try {
    const port1 = await getFreePort();
    srv = await startNextServer(dataDir, port1);

    // ─── Check 2: Settings API TTS persistence & clamping (including Section 1 & 2 fields) ───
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
          codeBlockMode: "announce",
          resumeBacktrack: false,
          sleepFadeOutSec: 999,
          semanticPauses: false,
          autoLanguageVoice: false,
          autoEnglishVoice: "en-US-GuyNeural",
          autoJapaneseVoice: "ja-JP-NanamiNeural",
          dialogueVoiceEnabled: true,
          dialogueVoice: "zh-CN-YunxiNeural",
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
    assert.equal(putJson.tts.codeBlockMode, "announce");
    assert.equal(putJson.tts.resumeBacktrack, false);
    assert.equal(putJson.tts.sleepFadeOutSec, 60, "sleepFadeOutSec should clamp to 60");
    assert.equal(putJson.tts.semanticPauses, false);
    assert.equal(putJson.tts.autoLanguageVoice, false);
    assert.equal(putJson.tts.autoEnglishVoice, "en-US-GuyNeural");
    assert.equal(putJson.tts.dialogueVoiceEnabled, true);
    assert.equal(putJson.tts.dialogueVoice, "zh-CN-YunxiNeural");
    assert.equal(putJson.tts.pronunciationRules.length, 2, "ReDoS rule must be filtered out");

    const getSettingsRes = await fetch(`${srv.baseUrl}/api/settings`);
    assert.equal(getSettingsRes.status, 200);
    const getSettingsJson = await getSettingsRes.json();
    assert.equal(getSettingsJson.tts.pitch, 20);
    assert.equal(getSettingsJson.tts.codeBlockMode, "announce");
    assert.equal(getSettingsJson.tts.sleepFadeOutSec, 60);
    assert.equal(getSettingsJson.tts.dialogueVoice, "zh-CN-YunxiNeural");
    assert.equal(getSettingsJson.tts.pronunciationRules[0].replacement, "掌老");
    console.log("PASS 2/9: GET/PUT /api/settings persists, clamps, and sanitizes all extended TTS settings");

    // ─── Check 3: Chapter API textFilterRules, codeBlockMode (skip/announce/read), & dialogue chunkItems ───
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
    assert.ok(Array.isArray(chapJson.chunkItems) && chapJson.chunkItems.length === chapJson.chunks.length);

    // Upload a Markdown book with fenced code block and dialogue to verify codeBlockMode + chunkItems
    const mdContent = [
      "# 第一章 架构设计",
      "",
      "工程师指着屏幕说：“这段异步缓存逻辑非常清晰，我们直接复用它吧。”说完合上了笔记本。",
      "",
      "```ts",
      "const secretCodeMarker = 42;",
      "console.log(secretCodeMarker);",
      "```",
      "",
      "随后大家继续讨论系统演进方向。",
    ].join("\n");
    const mdForm = new FormData();
    mdForm.append(
      "file",
      new Blob([Buffer.from(mdContent, "utf8")], { type: "text/markdown" }),
      "tts-code-dialogue.md"
    );
    const mdUploadRes = await fetch(`${srv.baseUrl}/api/books`, {
      method: "POST",
      body: mdForm,
    });
    assert.equal(mdUploadRes.status, 201, `MD upload failed: ${await mdUploadRes.clone().text()}`);
    const mdUploaded = await mdUploadRes.json();
    const mdBookId = mdUploaded.book?.id || mdUploaded.id;

    const mdSkipRes = await fetch(
      `${srv.baseUrl}/api/books/${mdBookId}/chapter?spineIndex=0&codeBlockMode=skip&dialogue=1`
    );
    assert.equal(mdSkipRes.status, 200);
    const mdSkipJson = await mdSkipRes.json();
    const mdSkipJoined = mdSkipJson.chunks.join(" ");
    assert.ok(!mdSkipJoined.includes("secretCodeMarker"), `skip mode must omit code block: ${mdSkipJoined}`);
    assert.ok(!mdSkipJoined.includes("此处略过一段代码"), `skip mode must not announce code block`);
    assert.ok(mdSkipJson.chunkItems.some((c) => c.kind === "heading"), "Expected heading chunkItem");
    assert.ok(
      mdSkipJson.chunkItems.some((c) => c.kind === "dialogue" && c.text.includes("这段异步缓存逻辑非常清晰")),
      `Expected dialogue chunkItem, got ${JSON.stringify(mdSkipJson.chunkItems)}`
    );

    const mdAnnounceRes = await fetch(
      `${srv.baseUrl}/api/books/${mdBookId}/chapter?spineIndex=0&codeBlockMode=announce&dialogue=0`
    );
    assert.equal(mdAnnounceRes.status, 200);
    const mdAnnounceJson = await mdAnnounceRes.json();
    const mdAnnounceJoined = mdAnnounceJson.chunks.join(" ");
    assert.ok(mdAnnounceJoined.includes("此处略过一段代码。"), `announce mode should insert notice: ${mdAnnounceJoined}`);
    assert.ok(!mdAnnounceJoined.includes("secretCodeMarker"));
    assert.ok(!mdAnnounceJson.chunkItems.some((c) => c.kind === "dialogue"), "dialogue=0 should not split dialogue");

    const mdReadRes = await fetch(
      `${srv.baseUrl}/api/books/${mdBookId}/chapter?spineIndex=0&codeBlockMode=read`
    );
    assert.equal(mdReadRes.status, 200);
    const mdReadJson = await mdReadRes.json();
    assert.ok(mdReadJson.chunks.join(" ").includes("secretCodeMarker"), "read mode must include code content");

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
    console.log("PASS 3/9: /api/books/[id]/chapter supports textFilterRules, codeBlockMode (skip/announce/read), and dialogue/heading chunkItems");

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
    console.log("PASS 4/9: /api/tts/speak handles 204 skip, lexicon substitution, and uncached preview overrides");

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
    console.log("PASS 5/9: Persistent TTS cache serves memory HIT, survives restart via disk HIT, and self-heals corrupt .bin files");

    // ─── Check 6: clientRateControl canonical 1.0x caching across different playback rates ───
    const rateInput = "无损变速缓存复用测试句子。";
    const rate1Res = await fetch(`${srv.baseUrl}/api/tts/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: rateInput,
        provider: "openai",
        rate: 1.0,
        clientRateControl: true,
      }),
    });
    assert.equal(rate1Res.status, 200);
    assert.equal(rate1Res.headers.get("x-tts-cache"), "MISS");
    assert.equal(rate1Res.headers.get("x-tts-audio-rate"), "1");
    assert.ok((await rate1Res.arrayBuffer()).byteLength > 0);
    assert.equal(mockTts.receivedInputs.length, 4);
    assert.equal(mockTts.receivedInputs[3].speed, 1);

    const rateFastRes = await fetch(`${srv.baseUrl}/api/tts/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: rateInput,
        provider: "openai",
        rate: 1.75,
        clientRateControl: true,
      }),
    });
    assert.equal(rateFastRes.status, 200);
    assert.equal(rateFastRes.headers.get("x-tts-cache"), "HIT", "clientRateControl must hit canonical 1.0x cache across speeds");
    assert.equal(rateFastRes.headers.get("x-tts-audio-rate"), "1");
    assert.ok((await rateFastRes.arrayBuffer()).byteLength > 0);
    assert.equal(mockTts.receivedInputs.length, 4, "Speed change with clientRateControl must not call upstream");
    console.log("PASS 6/9: clientRateControl synthesizes canonical 1.0x audio and hits cache across speed changes");

    // ─── Check 7: Cache clear via DELETE /api/tts/cache ───
    const delCacheRes = await fetch(`${srv.baseUrl}/api/tts/cache`, {
      method: "DELETE",
    });
    assert.equal(delCacheRes.status, 200);
    const delCacheJson = await delCacheRes.json();
    assert.ok(delCacheJson.removedFiles >= 2);
    assert.equal(delCacheJson.stats.files, 0);
    assert.equal(delCacheJson.stats.memoryEntries, 0);

    const afterClearRes = await fetch(`${srv.baseUrl}/api/tts/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: sampleInput, provider: "openai" }),
    });
    assert.equal(afterClearRes.status, 200);
    assert.equal(afterClearRes.headers.get("x-tts-cache"), "MISS");
    assert.equal(mockTts.receivedInputs.length, 5);
    console.log("PASS 7/9: DELETE /api/tts/cache clears both memory and disk caches cleanly");

    // ─── Check 8: Per-book TTS preferences API (/api/books/[id]/tts-prefs) ───
    const defaultPrefsRes = await fetch(`${srv.baseUrl}/api/books/${txtBookId}/tts-prefs`);
    assert.equal(defaultPrefsRes.status, 200);
    const defaultPrefsJson = await defaultPrefsRes.json();
    assert.deepEqual(defaultPrefsJson.prefs, {
      voice: null,
      rate: null,
      pitch: null,
      autoLanguageVoice: null,
      dialogueVoiceEnabled: null,
      dialogueVoice: null,
    });

    const savePrefsRes = await fetch(`${srv.baseUrl}/api/books/${txtBookId}/tts-prefs`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        voice: "zh-CN-YunxiNeural",
        rate: 9.9,
        pitch: -50,
        dialogueVoiceEnabled: true,
        dialogueVoice: "zh-CN-XiaoyiNeural",
      }),
    });
    assert.equal(savePrefsRes.status, 200);
    const savedPrefs = (await savePrefsRes.json()).prefs;
    assert.equal(savedPrefs.voice, "zh-CN-YunxiNeural");
    assert.equal(savedPrefs.rate, 2.5, "per-book rate should clamp to 2.5");
    assert.equal(savedPrefs.pitch, -20, "per-book pitch should clamp to -20");
    assert.equal(savedPrefs.dialogueVoiceEnabled, true);
    assert.equal(savedPrefs.dialogueVoice, "zh-CN-XiaoyiNeural");
    assert.equal(savedPrefs.autoLanguageVoice, null);

    // Partial update preserves existing overrides & null clears a single field
    const patchPrefsRes = await fetch(`${srv.baseUrl}/api/books/${txtBookId}/tts-prefs`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rate: null, autoLanguageVoice: false }),
    });
    assert.equal(patchPrefsRes.status, 200);
    const patchedPrefs = (await patchPrefsRes.json()).prefs;
    assert.equal(patchedPrefs.voice, "zh-CN-YunxiNeural");
    assert.equal(patchedPrefs.rate, null);
    assert.equal(patchedPrefs.autoLanguageVoice, false);

    // 404 on unknown book
    const missingPrefsRes = await fetch(`${srv.baseUrl}/api/books/nonexistent-book/tts-prefs`);
    assert.equal(missingPrefsRes.status, 404);
    console.log("PASS 8/9: GET/PUT /api/books/[id]/tts-prefs persists, clamps, partially merges, and clears per-book TTS overrides");

    // ─── Check 9: Auth guard on /api/tts/cache, /api/tts/speak, and /api/books/[id]/tts-prefs ───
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
    const unauthBookPrefs = await fetch(`${srv.baseUrl}/api/books/${txtBookId}/tts-prefs`);
    assert.equal(unauthBookPrefs.status, 401);
    console.log("PASS 9/9: Auth guard blocks unauthenticated /api/tts/cache, /api/tts/speak, and /api/books/[id]/tts-prefs with 401");

    console.log("\nALL TTS VERIFICATION CHECKS PASSED (9/9)");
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
