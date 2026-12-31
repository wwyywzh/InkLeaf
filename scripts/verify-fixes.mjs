import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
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

/**
 * Builds a minimal valid 1-page PDF 1.4 document.
 */
function buildMinimalPdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    (() => {
      const stream = "BT /F1 12 Tf 36 350 Td (Regression Test Page 1) Tj ET";
      return `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
    })(),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];

  const chunks = ["%PDF-1.4\n"];
  const offsets = [0];
  let byteOffset = Buffer.byteLength(chunks[0]);

  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteOffset);
    const entry = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    chunks.push(entry);
    byteOffset += Buffer.byteLength(entry);
  }

  const xrefOffset = byteOffset;
  chunks.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= objects.length; i++) {
    chunks.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  chunks.push(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );
  return Buffer.from(chunks.join(""), "latin1");
}

// Valid 1x1 transparent PNG (67 bytes)
const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

function createMockOcrBinaries(binDir, logFile) {
  const tesseractPath = path.join(binDir, "tesseract");
  const tesseractScript = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("tesseract 5.3.0-mock");
  process.exit(0);
}
if (args.includes("--list-langs")) {
  console.log("List of available languages in \\"/mock/tessdata/\\" (1):\\neng");
  process.exit(0);
}
const omp = process.env.OMP_THREAD_LIMIT || "";
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args, omp }) + "\\n");
console.log("MOCK_OCR_TEXT omp=" + omp);
`;
  fs.writeFileSync(tesseractPath, tesseractScript, { mode: 0o755 });

  const pdftoppmPath = path.join(binDir, "pdftoppm");
  const pdftoppmScript = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("-v")) {
  console.error("pdftoppm version 24.02.0-mock");
  process.exit(0);
}
const outPrefix = args[args.length - 1];
const png = Buffer.from(${JSON.stringify(MINIMAL_PNG.toString("base64"))}, "base64");
fs.writeFileSync(outPrefix + "-1.png", png);
`;
  fs.writeFileSync(pdftoppmPath, pdftoppmScript, { mode: 0o755 });
}

function startMockTtsServer() {
  const payloads = {
    wav: Buffer.concat([
      Buffer.from("RIFF", "ascii"),
      Buffer.from([0x24, 0x00, 0x00, 0x00]),
      Buffer.from("WAVEfmt ", "ascii"),
      Buffer.alloc(16, 0),
    ]),
    ogg: Buffer.concat([Buffer.from("OggS", "ascii"), Buffer.alloc(24, 1)]),
    flac: Buffer.concat([Buffer.from("fLaC", "ascii"), Buffer.alloc(24, 2)]),
    mp3: Buffer.concat([Buffer.from("ID3", "ascii"), Buffer.alloc(24, 3)]),
  };

  const server = http.createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/v1/audio/speech") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const text = String(body.input || "").toLowerCase();

      let out = payloads.mp3;
      if (text.includes("format-wav")) out = payloads.wav;
      else if (text.includes("format-ogg")) out = payloads.ogg;
      else if (text.includes("format-flac")) out = payloads.flac;

      // Intentionally send generic octet-stream to verify byte-level MIME detection
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(out.length),
      });
      res.end(out);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function startMockOpdsServer() {
  const receivedQueries = [];

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");

    if (reqUrl.pathname === "/feed") {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Mock OPDS Catalog</title>
  <link rel="search" type="application/atom+xml" href="/search?q=%7BsearchTerms%3F%7D"/>
  <entry>
    <id>urn:book:1</id>
    <title>Catalog Root Book</title>
    <author><name>Tester</name></author>
    <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="/books/root.epub"/>
  </entry>
</feed>`;
      res.writeHead(200, { "Content-Type": "application/atom+xml; charset=utf-8" });
      res.end(xml);
      return;
    }

    if (reqUrl.pathname === "/search") {
      const q = reqUrl.searchParams.get("q") || "";
      receivedQueries.push(q);

      if (q === "nonexistent-book-xyz") {
        // Simulate Calibre-Web returning 404 for empty search results
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("No books found");
        return;
      }

      const safeQ = q.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Search: ${safeQ}</title>
  <entry>
    <id>urn:search:${safeQ}</id>
    <title>Matched ${safeQ}</title>
    <author><name>Author</name></author>
    <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="/books/matched.epub"/>
  </entry>
</feed>`;
      res.writeHead(200, { "Content-Type": "application/atom+xml; charset=utf-8" });
      res.end(xml);
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port, receivedQueries });
    });
  });
}

async function run() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-verify-fixes-"));
  const dataDir = path.join(tmpRoot, "data");
  const mockBinDir = path.join(tmpRoot, "bin");
  const ocrLogFile = path.join(tmpRoot, "tesseract-calls.jsonl");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(mockBinDir, { recursive: true });
  createMockOcrBinaries(mockBinDir, ocrLogFile);

  const mockTts = await startMockTtsServer();
  const mockOpds = await startMockOpdsServer();
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const server = spawn(
    process.execPath,
    [path.join(process.cwd(), "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DATA_DIR: dataDir,
        ACCESS_PASSWORD: "",
        // Intentionally set non-1 value in parent env to verify pdf-ocr.ts overrides it to "1"
        OMP_THREAD_LIMIT: "8",
        PATH: `${mockBinDir}${path.delimiter}${process.env.PATH || ""}`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  let serverStderr = "";
  server.stderr.on("data", (chunk) => {
    serverStderr += chunk.toString();
  });

  try {
    await waitForServer(`${baseUrl}/api/books`);
    console.log(`[setup] Next server ready on ${baseUrl}`);

    // ─── Test 1 (7e03880): Tesseract runs single-threaded (OMP_THREAD_LIMIT=1) ───
    const form = new FormData();
    form.append(
      "file",
      new Blob([buildMinimalPdf()], { type: "application/pdf" }),
      "ocr-omp-test.pdf"
    );
    const uploadRes = await fetch(`${baseUrl}/api/books`, { method: "POST", body: form });
    assert.equal(uploadRes.status, 201, `PDF upload failed: ${await uploadRes.clone().text()}`);
    const uploaded = await uploadRes.json();
    const bookId = uploaded.book?.id || uploaded.id;
    assert.ok(bookId, "Uploaded PDF should return a book id");

    // Mode A: client-rendered PNG buffer -> ocrPngBufferWithTesseract
    const ocrPngRes = await fetch(`${baseUrl}/api/books/${bookId}/ocr`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pageNum: 1,
        lang: "eng",
        imageDataUrl: `data:image/png;base64,${MINIMAL_PNG.toString("base64")}`,
      }),
    });
    assert.equal(ocrPngRes.status, 200, `PNG OCR failed: ${await ocrPngRes.clone().text()}`);
    const ocrPngData = await ocrPngRes.json();
    assert.equal(ocrPngData.processed.length, 1);
    assert.equal(ocrPngData.processed[0].text, "MOCK_OCR_TEXT omp=1");

    // Mode B: server-side pdftoppm + tesseract -> ocrPdfPageWithTesseract
    const ocrPdfRes = await fetch(`${baseUrl}/api/books/${bookId}/ocr`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pageNum: 1, lang: "eng", force: true }),
    });
    assert.equal(ocrPdfRes.status, 200, `PDF OCR failed: ${await ocrPdfRes.clone().text()}`);
    const ocrPdfData = await ocrPdfRes.json();
    assert.equal(ocrPdfData.processed.length, 1);
    assert.equal(ocrPdfData.processed[0].text, "MOCK_OCR_TEXT omp=1");

    const loggedCalls = fs
      .readFileSync(ocrLogFile, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(loggedCalls.length, 2, "Expected 2 tesseract OCR invocations");
    for (const call of loggedCalls) {
      assert.equal(
        call.omp,
        "1",
        `Expected OMP_THREAD_LIMIT=1, got ${JSON.stringify(call)}`
      );
    }
    console.log("PASS 1/5: Tesseract OCR enforces OMP_THREAD_LIMIT=1 for both PNG and PDF paths");

    // ─── Test 2 (2535138): TTS detects actual audio MIME from response bytes ───
    const saveTtsRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tts: {
          provider: "openai",
          openaiBaseUrl: `http://127.0.0.1:${mockTts.port}/v1`,
          openaiApiKey: "test-key",
          openaiModel: "tts-1",
          openaiVoice: "alloy",
          rate: 1.0,
        },
      }),
    });
    assert.equal(saveTtsRes.status, 200, "Failed to save mock OpenAI TTS settings");

    const cases = [
      { text: "Hello format-wav sample", expectedMime: "audio/wav" },
      { text: "Hello format-ogg sample", expectedMime: "audio/ogg" },
      { text: "Hello format-flac sample", expectedMime: "audio/flac" },
      { text: "Hello format-mp3 sample", expectedMime: "audio/mpeg" },
    ];
    for (const tc of cases) {
      // First request: cache MISS
      const missRes = await fetch(`${baseUrl}/api/tts/speak`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: tc.text, provider: "openai" }),
      });
      assert.equal(missRes.status, 200, `TTS MISS failed for ${tc.expectedMime}`);
      assert.equal(missRes.headers.get("x-tts-cache"), "MISS");
      assert.equal(
        missRes.headers.get("content-type"),
        tc.expectedMime,
        `Unexpected MISS MIME for ${tc.text}`
      );
      assert.ok((await missRes.arrayBuffer()).byteLength > 0);

      // Second request: cache HIT should preserve detected MIME
      const hitRes = await fetch(`${baseUrl}/api/tts/speak`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: tc.text, provider: "openai" }),
      });
      assert.equal(hitRes.status, 200, `TTS HIT failed for ${tc.expectedMime}`);
      assert.equal(hitRes.headers.get("x-tts-cache"), "HIT");
      assert.equal(
        hitRes.headers.get("content-type"),
        tc.expectedMime,
        `Unexpected HIT MIME for ${tc.text}`
      );
    }
    console.log("PASS 2/5: TTS speak detects WAV/OGG/FLAC/MP3 MIME types on both cache MISS and HIT");

    // ─── Test 3 (63f1626): OPDS supports URL-encoded searchTerms placeholders ───
    const browseRootRes = await fetch(`${baseUrl}/api/opds/browse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: `http://127.0.0.1:${mockOpds.port}/feed` }),
    });
    assert.equal(browseRootRes.status, 200, "Failed to browse mock OPDS root feed");
    const rootJson = await browseRootRes.json();
    assert.ok(
      rootJson.feed?.searchUrl?.includes("%7BsearchTerms%3F%7D"),
      `Expected encoded searchUrl, got ${rootJson.feed?.searchUrl}`
    );

    const searchEncodedOptRes = await fetch(`${baseUrl}/api/opds/browse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        searchUrl: rootJson.feed.searchUrl,
        query: "三体",
      }),
    });
    assert.equal(
      searchEncodedOptRes.status,
      200,
      `OPDS encoded {searchTerms?} search failed: ${await searchEncodedOptRes.clone().text()}`
    );
    const searchOptJson = await searchEncodedOptRes.json();
    assert.equal(searchOptJson.feed.entries.length, 1);
    assert.equal(searchOptJson.feed.entries[0].title, "Matched 三体");

    const searchEncodedPlainRes = await fetch(`${baseUrl}/api/opds/browse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        searchUrl: `http://127.0.0.1:${mockOpds.port}/search?q=%7BsearchTerms%7D`,
        query: "dune",
      }),
    });
    assert.equal(searchEncodedPlainRes.status, 200);
    const searchPlainJson = await searchEncodedPlainRes.json();
    assert.equal(searchPlainJson.feed.entries[0].title, "Matched dune");
    assert.deepEqual(mockOpds.receivedQueries, ["三体", "dune"]);
    console.log("PASS 3/5: OPDS search substitutes URL-encoded %7BsearchTerms%7D and %7BsearchTerms%3F%7D");

    // ─── Test 4 (81dae3d): OPDS empty search 404 returns empty 200 feed ───
    const emptySearchRes = await fetch(`${baseUrl}/api/opds/browse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        searchUrl: rootJson.feed.searchUrl,
        query: "nonexistent-book-xyz",
      }),
    });
    assert.equal(
      emptySearchRes.status,
      200,
      `Expected 200 empty feed for OPDS 404 search, got ${emptySearchRes.status}`
    );
    const emptySearchJson = await emptySearchRes.json();
    assert.equal(emptySearchJson.feed.title, "搜索无结果");
    assert.deepEqual(emptySearchJson.feed.entries, []);
    assert.equal(emptySearchJson.feed.searchUrl, rootJson.feed.searchUrl);

    // Non-search 404 should still surface as 502 error
    const nonSearch404Res = await fetch(`${baseUrl}/api/opds/browse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: `http://127.0.0.1:${mockOpds.port}/missing-catalog`,
      }),
    });
    assert.equal(
      nonSearch404Res.status,
      502,
      "Non-search OPDS 404 should still return 502"
    );
    console.log("PASS 4/5: OPDS empty search 404 converts to empty 200 feed while non-search 404 returns 502");

    // ─── Test 5: OPDS acquisition links request download filename ───
    const opdsFeedRes = await fetch(`${baseUrl}/api/opds?catalog=all`);
    assert.equal(opdsFeedRes.status, 200);
    const opdsFeedXml = await opdsFeedRes.text();
    const acquisitionHrefMatch = opdsFeedXml.match(
      /rel="http:\/\/opds-spec\.org\/acquisition" href="([^"]+)"/
    );
    assert.ok(acquisitionHrefMatch, "OPDS acquisition link should exist");
    const acquisitionHref = acquisitionHrefMatch[1].replace(/&amp;/g, "&");
    assert.ok(
      acquisitionHref.includes("/file?download=1"),
      `OPDS acquisition link must include ?download=1, got ${acquisitionHref}`
    );
    const acquisitionRes = await fetch(acquisitionHref);
    assert.equal(acquisitionRes.status, 200);
    const disposition = acquisitionRes.headers.get("content-disposition") || "";
    assert.ok(
      disposition.includes("attachment") && disposition.includes("filename*=UTF-8''"),
      `OPDS download must return Content-Disposition filename, got ${disposition}`
    );
    await acquisitionRes.arrayBuffer();
    console.log("PASS 5/5: OPDS acquisition link returns attachment filename via ?download=1");

    console.log("\nALL FIX REGRESSION VERIFICATION CHECKS PASSED (5/5)");
  } finally {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    mockTts.server.close();
    mockOpds.server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    if (serverStderr && process.env.DEBUG_TEST) {
      console.error(serverStderr);
    }
  }
}

run().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
