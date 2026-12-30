import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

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

// Pure-JS RC4 (avoids Node 22 OpenSSL 3 legacy-provider restrictions)
function rc4(key, data) {
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + S[i] + key[i % key.length]) & 255;
    const tmp = S[i];
    S[i] = S[j];
    S[j] = tmp;
  }
  const out = Buffer.alloc(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + S[i]) & 255;
    const tmp = S[i];
    S[i] = S[j];
    S[j] = tmp;
    out[k] = data[k] ^ S[(S[i] + S[j]) & 255];
  }
  return out;
}

function md5(buf) {
  return crypto.createHash("md5").update(buf).digest();
}

const PDF_PADDING = Buffer.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41,
  0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80,
  0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

function padPdfPassword(pwd) {
  const raw = Buffer.from(pwd, "latin1").subarray(0, 32);
  return Buffer.concat([raw, PDF_PADDING]).subarray(0, 32);
}

/**
 * Builds a valid multi-page PDF 1.4 buffer.
 * When `password` is provided, encrypts strings & streams with standard PDF V=1 R=2 RC4-40
 * so pdfjs-dist enforces real user password verification.
 */
function buildPdf({ title, pages, password = "" }) {
  const fileId = crypto.createHash("md5").update(`${title}:${pages.join("|")}:${password}`).digest();
  let fileKey = null;
  let oValue = null;
  let uValue = null;
  const P = -4; // all standard permissions allowed

  if (password) {
    // Algorithm 3.3 (R=2): O value
    const ownerPad = padPdfPassword(password);
    const ownerKey = md5(ownerPad).subarray(0, 5);
    const userPad = padPdfPassword(password);
    oValue = rc4(ownerKey, userPad);

    // Algorithm 3.2 (R=2): encryption key (5 bytes)
    const pBuf = Buffer.alloc(4);
    pBuf.writeInt32LE(P, 0);
    const keyInput = Buffer.concat([userPad, oValue, pBuf, fileId]);
    fileKey = md5(keyInput).subarray(0, 5);

    // Algorithm 3.4 (R=2): U value
    uValue = rc4(fileKey, PDF_PADDING);
  }

  function encryptObjBytes(objNum, genNum, dataBuf) {
    if (!fileKey) return dataBuf;
    const suffix = Buffer.from([
      objNum & 0xff,
      (objNum >> 8) & 0xff,
      (objNum >> 16) & 0xff,
      genNum & 0xff,
      (genNum >> 8) & 0xff,
    ]);
    const objKey = md5(Buffer.concat([fileKey, suffix])).subarray(0, 10);
    return rc4(objKey, dataBuf);
  }

  function pdfStr(objNum, text) {
    const raw = Buffer.from(text, "latin1");
    if (!fileKey) {
      const escaped = text.replace(/([\\()])/g, "\\$1");
      return `(${escaped})`;
    }
    const enc = encryptObjBytes(objNum, 0, raw);
    return `<${enc.toString("hex")}>`;
  }

  // Object layout:
  // 1: Catalog
  // 2: Pages
  // 3: Font (Helvetica)
  // 4: Info
  // 5..(5 + 2*N - 1): Page + Content stream pairs
  // Optional last obj: Encrypt dict
  const objects = [];
  const pageObjNums = [];
  const firstPageObj = 5;
  for (let i = 0; i < pages.length; i++) {
    pageObjNums.push(firstPageObj + i * 2);
  }

  objects.push({
    num: 1,
    body: Buffer.from(`<< /Type /Catalog /Pages 2 0 R >>`),
  });
  objects.push({
    num: 2,
    body: Buffer.from(
      `<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pages.length} >>`
    ),
  });
  objects.push({
    num: 3,
    body: Buffer.from(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`),
  });
  objects.push({
    num: 4,
    body: Buffer.from(`<< /Title ${pdfStr(4, title)} /Author ${pdfStr(4, "InkLeaf Tester")} >>`),
  });

  for (let i = 0; i < pages.length; i++) {
    const pageNumObj = firstPageObj + i * 2;
    const contentNumObj = pageNumObj + 1;
    const pageText = pages[i];
    const streamRaw = pageText
      ? Buffer.from(
          `BT /F1 14 Tf 50 720 Td (${pageText.replace(/([\\()])/g, "\\$1")}) Tj ET`,
          "latin1"
        )
      : Buffer.from("q Q", "latin1"); // empty / scanned-like page with no text
    const streamBytes = encryptObjBytes(contentNumObj, 0, streamRaw);

    objects.push({
      num: pageNumObj,
      body: Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentNumObj} 0 R >>`
      ),
    });
    objects.push({
      num: contentNumObj,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${streamBytes.length} >>\nstream\n`),
        streamBytes,
        Buffer.from(`\nendstream`),
      ]),
    });
  }

  let encryptObjNum = null;
  if (fileKey && oValue && uValue) {
    encryptObjNum = firstPageObj + pages.length * 2;
    objects.push({
      num: encryptObjNum,
      body: Buffer.from(
        `<< /Filter /Standard /V 1 /R 2 /O <${oValue.toString("hex")}> /U <${uValue.toString("hex")}> /P ${P} >>`
      ),
    });
  }

  const chunks = [Buffer.from("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n", "latin1")];
  let offset = chunks[0].length;
  const offsets = [0];

  for (const obj of objects) {
    offsets[obj.num] = offset;
    const head = Buffer.from(`${obj.num} 0 obj\n`, "latin1");
    const tail = Buffer.from(`\nendobj\n`, "latin1");
    chunks.push(head, obj.body, tail);
    offset += head.length + obj.body.length + tail.length;
  }

  const xrefOffset = offset;
  const totalObjs = objects.length + 1;
  let xref = `xref\n0 ${totalObjs}\n0000000000 65535 f \n`;
  for (let n = 1; n < totalObjs; n++) {
    xref += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
  }
  const idHex = fileId.toString("hex");
  const trailer = `trailer\n<< /Size ${totalObjs} /Root 1 0 R /Info 4 0 R /ID [<${idHex}> <${idHex}>]${
    encryptObjNum ? ` /Encrypt ${encryptObjNum} 0 R` : ""
  } >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  chunks.push(Buffer.from(xref + trailer, "latin1"));
  return Buffer.concat(chunks);
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-verify-phase7-"));
  const port = await getFreePort();
  const opdsPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const logPath = path.join(tmpDir, "next.log");
  const logStream = fs.openSync(logPath, "w");

  const opdsEncryptedPdf = buildPdf({
    title: "OPDS Encrypted Manual",
    pages: ["Secret OPDS chapter alpha"],
    password: "opds-secret-99",
  });

  const mockOpdsServer = http.createServer((req, res) => {
    if (req.url === "/secret.pdf") {
      res.writeHead(200, {
        "Content-Type": "application/pdf",
        "Content-Length": String(opdsEncryptedPdf.length),
      });
      res.end(opdsEncryptedPdf);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise((resolve) => mockOpdsServer.listen(opdsPort, "127.0.0.1", resolve));

  const nextBin = path.resolve(process.cwd(), "node_modules", ".bin", "next");
  const server = spawn(nextBin, ["start", "-p", String(port), "-H", "127.0.0.1"], {
    env: { ...process.env, DATA_DIR: tmpDir, PORT: String(port), ACCESS_PASSWORD: "" },
    stdio: ["ignore", logStream, logStream],
    detached: true,
  });

  try {
    await waitForServer(`${baseUrl}/api/settings`);

    // ─── 1. Encrypted PDF upload flow (422 REQUIRED -> 422 INCORRECT -> 201 OK + search/chapter) ───
    const encryptedPdf = buildPdf({
      title: "Encrypted Quantum Notes",
      pages: [
        "Quantum entanglement secret phrase delta",
        "Second encrypted page epsilon",
      ],
      password: "inkleaf2026",
    });

    const uploadPdf = async (buf, name, password) => {
      const fd = new FormData();
      fd.append("file", new Blob([buf], { type: "application/pdf" }), name);
      if (password !== undefined) fd.append("password", password);
      const res = await fetch(`${baseUrl}/api/books`, { method: "POST", body: fd });
      const data = await res.json();
      return { status: res.status, data };
    };

    const noPwd = await uploadPdf(encryptedPdf, "encrypted.pdf");
    assert.equal(noPwd.status, 422, "Encrypted PDF without password should return 422");
    assert.equal(noPwd.data.code, "PDF_PASSWORD_REQUIRED");

    const wrongPwd = await uploadPdf(encryptedPdf, "encrypted.pdf", "wrong-pass");
    assert.equal(wrongPwd.status, 422, "Encrypted PDF with wrong password should return 422");
    assert.equal(wrongPwd.data.code, "PDF_PASSWORD_INCORRECT");

    const okPwd = await uploadPdf(encryptedPdf, "encrypted.pdf", "inkleaf2026");
    assert.equal(okPwd.status, 201, "Encrypted PDF with correct password should return 201");
    assert.equal(okPwd.data.book.is_encrypted, true);
    assert.equal("pdf_password" in okPwd.data.book, false, "Raw pdf_password must never leak on Book");
    const encBookId = okPwd.data.book.id;

    // Bookshelf list must not expose raw pdf_password
    const listRes = await fetch(`${baseUrl}/api/books`);
    const listData = await listRes.json();
    const listedEnc = listData.books.find((b) => b.id === encBookId);
    assert.equal(listedEnc.is_encrypted, true);
    assert.equal("pdf_password" in listedEnc, false);

    // Authenticated single-book GET returns pdfPassword for PdfReader auto-unlock
    const singleRes = await fetch(`${baseUrl}/api/books/${encBookId}`);
    const singleData = await singleRes.json();
    assert.equal(singleData.pdfPassword, "inkleaf2026");

    // Search & chapter extraction must succeed on the encrypted PDF using stored password
    const searchEncRes = await fetch(
      `${baseUrl}/api/books/${encBookId}/search?q=entanglement`
    );
    assert.equal(searchEncRes.status, 200);
    const searchEncData = await searchEncRes.json();
    assert.equal(searchEncData.matches.length >= 1, true);
    assert.equal(searchEncData.matches[0].href, "pdf:page:1");

    const chapEncRes = await fetch(
      `${baseUrl}/api/books/${encBookId}/chapter?spineIndex=1`
    );
    assert.equal(chapEncRes.status, 200);
    const chapEncData = await chapEncRes.json();
    assert.equal(chapEncData.chunks.join(" ").includes("epsilon"), true);
    console.log("  PASS 1/5: Encrypted PDF upload (422/201), password isolation, search & TTS verified");

    // ─── 2. HTTP Range (206 Partial Content), HEAD & pdf.js PDFDataRangeTransport streaming ───
    const headRes = await fetch(`${baseUrl}/api/books/${encBookId}/file`, {
      method: "HEAD",
    });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get("accept-ranges"), "bytes");
    assert.equal(Number(headRes.headers.get("x-file-size")), encryptedPdf.length);

    const rangeRes = await fetch(`${baseUrl}/api/books/${encBookId}/file`, {
      headers: { Range: "bytes=0-15" },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(
      rangeRes.headers.get("content-range"),
      `bytes 0-15/${encryptedPdf.length}`
    );
    const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(rangeBuf.length, 16);
    assert.equal(rangeBuf.subarray(0, 5).toString("latin1"), "%PDF-");

    const badRangeRes = await fetch(`${baseUrl}/api/books/${encBookId}/file`, {
      headers: { Range: `bytes=${encryptedPdf.length + 50}-` },
    });
    assert.equal(badRangeRes.status, 416);

    // End-to-end verification that pdf.js PDFDataRangeTransport loads the encrypted PDF
    // strictly via HTTP 206 Range requests (mirroring PdfReader's >25MB streaming path)
    const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
    let rangeRequestCount = 0;
    class TestHttpRangeTransport extends pdfjsLib.PDFDataRangeTransport {
      constructor(length, url) {
        super(length, null, false);
        this.url = url;
      }
      requestDataRange(begin, end) {
        const inclusiveEnd = Math.max(begin, Math.min(this.length - 1, end - 1));
        rangeRequestCount += 1;
        fetch(this.url, {
          headers: { Range: `bytes=${begin}-${inclusiveEnd}` },
        })
          .then(async (res) => {
            assert.equal(res.status, 206);
            const buf = await res.arrayBuffer();
            this.onDataRange(begin, new Uint8Array(buf));
          })
          .catch(() => {});
      }
    }
    const streamedDoc = await pdfjsLib.getDocument({
      range: new TestHttpRangeTransport(
        encryptedPdf.length,
        `${baseUrl}/api/books/${encBookId}/file`
      ),
      length: encryptedPdf.length,
      password: "inkleaf2026",
      rangeChunkSize: 512,
      disableAutoFetch: true,
      disableStream: true,
      verbosity: pdfjsLib.VerbosityLevel.ERRORS,
    }).promise;
    try {
      assert.equal(streamedDoc.numPages, 2);
      assert.equal(rangeRequestCount >= 1, true, "Expected at least one 206 Range request");
      const p1 = await streamedDoc.getPage(1);
      const tc1 = await p1.getTextContent();
      const text1 = tc1.items.map((it) => it.str || "").join(" ");
      assert.equal(text1.includes("entanglement"), true);
      p1.cleanup();
    } finally {
      await streamedDoc.destroy();
    }
    console.log(
      `  PASS 2/5: HTTP HEAD, 206 Range streaming (${rangeRequestCount} chunks via PDFDataRangeTransport), and 416 bounds verified`
    );

    // ─── 3. OCR API status, graceful unavailable guard, and OCR fallback search/TTS integration ───
    const scannedPdf = buildPdf({
      title: "Scanned Archive Book",
      pages: ["", "", ""], // 3 image-only / empty-text pages
    });
    const scannedUpload = await uploadPdf(scannedPdf, "scanned.pdf");
    assert.equal(scannedUpload.status, 201);
    const scannedId = scannedUpload.data.book.id;

    const ocrStatusRes = await fetch(`${baseUrl}/api/books/${scannedId}/ocr`);
    assert.equal(ocrStatusRes.status, 200);
    const ocrStatus = await ocrStatusRes.json();
    assert.equal(typeof ocrStatus.capabilities.tesseractInstalled, "boolean");
    assert.equal(typeof ocrStatus.capabilities.installHint, "string");
    assert.deepEqual(ocrStatus.ocrPages, []);

    if (!ocrStatus.capabilities.tesseractInstalled) {
      const ocrPostRes = await fetch(`${baseUrl}/api/books/${scannedId}/ocr`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageNum: 1 }),
      });
      assert.equal(ocrPostRes.status, 503);
      const ocrPostErr = await ocrPostRes.json();
      assert.equal(ocrPostErr.code, "OCR_UNAVAILABLE");
    }

    // Seed an OCR page record in SQLite to verify search, chapter/TTS, and GET/DELETE OCR endpoints
    const db = new Database(path.join(tmpDir, "reader.db"));
    try {
      db.prepare(
        `INSERT INTO pdf_ocr_pages (book_id, page_num, text, lang, updated_at) VALUES (?, ?, ?, ?, ?)`
      ).run(
        scannedId,
        2,
        "这是第二页通过本机 Tesseract 识别出的扫描版古籍段落内容。",
        "chi_sim+eng",
        Date.now()
      );
    } finally {
      db.close();
    }

    const ocrPageGet = await fetch(`${baseUrl}/api/books/${scannedId}/ocr?page=2`);
    assert.equal(ocrPageGet.status, 200);
    const ocrPageData = await ocrPageGet.json();
    assert.deepEqual(ocrPageData.ocrPages, [2]);
    assert.equal(ocrPageData.pageOcr.text.includes("扫描版古籍"), true);

    const ocrSearchRes = await fetch(
      `${baseUrl}/api/books/${scannedId}/search?q=${encodeURIComponent("扫描版古籍")}`
    );
    assert.equal(ocrSearchRes.status, 200);
    const ocrSearchData = await ocrSearchRes.json();
    assert.equal(ocrSearchData.matches.length, 1);
    assert.equal(ocrSearchData.matches[0].href, "pdf:page:2");

    const ocrChapterRes = await fetch(
      `${baseUrl}/api/books/${scannedId}/chapter?spineIndex=1`
    );
    assert.equal(ocrChapterRes.status, 200);
    const ocrChapterData = await ocrChapterRes.json();
    assert.equal(ocrChapterData.chunks.join(" ").includes("Tesseract"), true);

    const ocrDelRes = await fetch(`${baseUrl}/api/books/${scannedId}/ocr?page=2`, {
      method: "DELETE",
    });
    assert.equal(ocrDelRes.status, 200);
    const ocrDelData = await ocrDelRes.json();
    assert.deepEqual(ocrDelData.ocrPages, []);
    console.log("  PASS 3/5: OCR status/guard & OCR text fallback in search and TTS verified");

    // ─── 4. PDF cross-device progress sync stability (monotonic timestamp guard + anchor accuracy) ───
    const multiPagePdf = buildPdf({
      title: "Multi-Page Sync Verification",
      pages: ["Page 1", "Page 2", "Page 3", "Page 4", "Page 5"],
    });
    const multiUpload = await uploadPdf(multiPagePdf, "sync-test.pdf");
    assert.equal(multiUpload.status, 201);
    const syncBookId = multiUpload.data.book.id;

    const t1 = Date.now();
    // Device A reads to page 3 (50%)
    const syncA = await fetch(`${baseUrl}/api/books/${syncBookId}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi: "pdf:page:3",
        percentage: 50,
        chapter_title: "第 3 / 5 页",
        spine_index: 2,
        updated_at: t1,
        anchor: {
          version: 1,
          format: "pdf",
          cfi: "pdf:page:3",
          page: 3,
          spineIndex: 2,
          totalProgression: 0.5,
        },
      }),
    });
    assert.equal(syncA.status, 200);

    // Stale Device B tries to write an older timestamp (page 2) -> must be skipped
    const staleB = await fetch(`${baseUrl}/api/books/${syncBookId}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi: "pdf:page:2",
        percentage: 25,
        chapter_title: "第 2 / 5 页",
        spine_index: 1,
        updated_at: t1 - 5000,
        anchor: {
          version: 1,
          format: "pdf",
          cfi: "pdf:page:2",
          page: 2,
          spineIndex: 1,
          totalProgression: 0.25,
        },
      }),
    });
    assert.equal(staleB.status, 200);
    const staleData = await staleB.json();
    assert.equal(staleData.skipped, true, "Stale older progress must not overwrite newer page");
    assert.equal(staleData.progress.cfi, "pdf:page:3");
    assert.equal(staleData.progress.anchor.page, 3);

    // Device B advances to final page 5 (100%) with newer timestamp
    const syncB = await fetch(`${baseUrl}/api/books/${syncBookId}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi: "pdf:page:5",
        percentage: 100,
        chapter_title: "第 5 / 5 页",
        spine_index: 4,
        updated_at: t1 + 4000,
        anchor: {
          version: 1,
          format: "pdf",
          cfi: "pdf:page:5",
          page: 5,
          spineIndex: 4,
          totalProgression: 1,
        },
      }),
    });
    assert.equal(syncB.status, 200);

    const checkFinal = await fetch(`${baseUrl}/api/books/${syncBookId}`);
    const finalData = await checkFinal.json();
    assert.equal(finalData.progress.cfi, "pdf:page:5");
    assert.equal(finalData.progress.anchor.page, 5);
    assert.equal(finalData.book.reading_status, "finished");
    console.log("  PASS 4/5: PDF cross-device sync monotonic guard & anchor restoration verified");

    // ─── 5. Encrypted PDF OPDS import flow ───
    const opdsNoPwd = await fetch(`${baseUrl}/api/opds/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: `http://127.0.0.1:${opdsPort}/secret.pdf`,
        title: "OPDS Secret Book",
        type: "application/pdf",
      }),
    });
    assert.equal(opdsNoPwd.status, 422);
    const opdsNoPwdData = await opdsNoPwd.json();
    assert.equal(opdsNoPwdData.code, "PDF_PASSWORD_REQUIRED");

    const opdsOk = await fetch(`${baseUrl}/api/opds/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: `http://127.0.0.1:${opdsPort}/secret.pdf`,
        title: "OPDS Secret Book",
        type: "application/pdf",
        password: "opds-secret-99",
      }),
    });
    assert.equal(opdsOk.status, 201);
    const opdsOkData = await opdsOk.json();
    assert.equal(opdsOkData.book.is_encrypted, true);
    console.log("  PASS 5/5: Encrypted PDF OPDS import (422 -> password -> 201) verified");

    console.log("\nAll 5 Phase 7 verification checks passed!");
  } finally {
    mockOpdsServer.close();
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
  console.error("Phase 7 verification failed:", err);
  process.exit(1);
});
