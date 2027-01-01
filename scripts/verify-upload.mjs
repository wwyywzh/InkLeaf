import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { gunzipSync } from "node:zlib";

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

/**
 * Build a minimal, spec-valid single-page PDF with real text and Info Title.
 */
function buildMinimalPdf({ title, text }) {
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = `BT\n/F1 18 Tf\n72 720 Td\n(${esc(text)}) Tj\nET\n`;

  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream\nendobj\n`,
    `6 0 obj\n<< /Title (${esc(title)}) /Author (InkLeaf Test) >>\nendobj\n`,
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-verify-upload-"));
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

  // Local mock OPDS file server for PDF import verification
  const opdsPdfBytes = buildMinimalPdf({
    title: "OPDS PDF Integrity Check",
    text: "Hello OPDS InkLeaf PDF",
  });
  const mockOpds = http.createServer((req, res) => {
    if (req.url === "/sample.pdf") {
      res.writeHead(200, {
        "Content-Type": "application/pdf",
        "Content-Length": String(opdsPdfBytes.length),
      });
      res.end(opdsPdfBytes);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  try {
    await new Promise((resolve) => mockOpds.listen(0, "127.0.0.1", resolve));
    const opdsPort = mockOpds.address().port;

    await waitForServer(`${baseUrl}/api/settings`);

    // 1. Web upload valid PDF -> verify non-zero file_size, exact downloaded bytes, and pdf.js readability
    const pdfBytes = buildMinimalPdf({
      title: "InkLeaf PDF Regression",
      text: "Hello InkLeaf PDF Upload Verification",
    });
    const form = new FormData();
    form.append(
      "file",
      new Blob([pdfBytes], { type: "application/pdf" }),
      "regression-test.pdf"
    );

    const uploadRes = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      body: form,
    });
    const uploadJson = await uploadRes.json();
    assert.equal(uploadRes.status, 201, `Expected 201 for valid PDF, got ${uploadRes.status}: ${JSON.stringify(uploadJson)}`);
    assert.equal(uploadJson.book.format, "pdf");
    assert.equal(
      uploadJson.book.file_size,
      pdfBytes.length,
      `PDF file_size mismatch: expected ${pdfBytes.length}, got ${uploadJson.book.file_size}`
    );

    const fileRes = await fetch(`${baseUrl}/api/books/${uploadJson.book.id}/file`);
    assert.equal(fileRes.status, 200);
    const downloadedBuf = Buffer.from(await fileRes.arrayBuffer());
    assert.equal(downloadedBuf.length, pdfBytes.length, "Downloaded PDF byte length mismatch");
    assert.equal(Buffer.compare(downloadedBuf, pdfBytes), 0, "Downloaded PDF bytes differ from uploaded bytes");

    const chapterRes = await fetch(`${baseUrl}/api/books/${uploadJson.book.id}/chapter?index=0`);
    assert.equal(chapterRes.status, 200);
    const chapterJson = await chapterRes.json();
    const chapterText = Array.isArray(chapterJson.chunks)
      ? chapterJson.chunks.join("\n")
      : chapterJson.chapter?.text || "";
    assert.match(
      chapterText,
      /Hello InkLeaf PDF Upload Verification/,
      `Stored PDF page text unreadable: ${JSON.stringify(chapterJson)}`
    );

    const searchRes = await fetch(
      `${baseUrl}/api/books/${uploadJson.book.id}/search?q=Verification`
    );
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.ok(searchJson.matches?.length >= 1, "PDF search should find uploaded text");
    console.log("PASS [1/6]: Web PDF upload preserved full bytes & readability:", pdfBytes.length, "bytes");

    // 2. OPDS PDF import -> verify non-zero file_size and exact downloaded bytes
    const opdsRes = await fetch(`${baseUrl}/api/opds/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: `http://127.0.0.1:${opdsPort}/sample.pdf`,
        title: "OPDS Sample",
        type: "application/pdf",
      }),
    });
    const opdsJson = await opdsRes.json();
    assert.equal(opdsRes.status, 201, `Expected 201 for OPDS PDF, got ${opdsRes.status}: ${JSON.stringify(opdsJson)}`);
    assert.equal(opdsJson.book.file_size, opdsPdfBytes.length);
    const opdsFileRes = await fetch(`${baseUrl}/api/books/${opdsJson.book.id}/file`);
    const opdsDownloaded = Buffer.from(await opdsFileRes.arrayBuffer());
    assert.equal(Buffer.compare(opdsDownloaded, opdsPdfBytes), 0, "OPDS PDF bytes corrupted");
    console.log("PASS [2/6]: OPDS PDF import preserved full bytes:", opdsPdfBytes.length, "bytes");

    // 3. Corrupted / fake EPUB -> must return 400 with clean Chinese error, never 500 or raw JSZip error
    const fakeEpubForm = new FormData();
    fakeEpubForm.append(
      "file",
      new Blob([Buffer.from("this is definitely not a zip archive")], {
        type: "application/epub+zip",
      }),
      "broken.epub"
    );
    const fakeEpubRes = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      body: fakeEpubForm,
    });
    const fakeEpubJson = await fakeEpubRes.json();
    assert.equal(fakeEpubRes.status, 400, `Expected 400 for fake EPUB, got ${fakeEpubRes.status}: ${JSON.stringify(fakeEpubJson)}`);
    assert.ok(
      typeof fakeEpubJson.error === "string" &&
        fakeEpubJson.error.includes("EPUB") &&
        !fakeEpubJson.error.includes("central directory"),
      `Unexpected fake EPUB error message: ${JSON.stringify(fakeEpubJson)}`
    );

    // Also test valid ZIP missing container.xml
    const emptyZip = await new JSZip().file("readme.txt", "hi").generateAsync({ type: "nodebuffer" });
    const badZipForm = new FormData();
    badZipForm.append(
      "file",
      new Blob([emptyZip], { type: "application/epub+zip" }),
      "missing-container.epub"
    );
    const badZipRes = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      body: badZipForm,
    });
    const badZipJson = await badZipRes.json();
    assert.equal(badZipRes.status, 400, `Expected 400 for EPUB without container.xml, got ${badZipRes.status}`);
    assert.match(badZipJson.error || "", /无效或损坏的 EPUB/);
    console.log("PASS [3/6]: Corrupted EPUB files cleanly returned 400:", fakeEpubJson.error);

    // 4. Corrupted PDF (has %PDF- header but broken body) -> must return 400 with clean Chinese error
    const brokenPdfForm = new FormData();
    brokenPdfForm.append(
      "file",
      new Blob([Buffer.from("%PDF-1.4\nthis is completely broken pdf garbage\n")], {
        type: "application/pdf",
      }),
      "broken.pdf"
    );
    const brokenPdfRes = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      body: brokenPdfForm,
    });
    const brokenPdfJson = await brokenPdfRes.json();
    assert.equal(brokenPdfRes.status, 400, `Expected 400 for broken PDF, got ${brokenPdfRes.status}: ${JSON.stringify(brokenPdfJson)}`);
    assert.match(brokenPdfJson.error || "", /无效或损坏的 PDF/);
    console.log("PASS [4/6]: Corrupted PDF cleanly returned 400:", brokenPdfJson.error);

    // 5. MOBI / AZW3 Kindle conversion (formatting, images, links, tags, DRM & corruption guards)
    const kf8Buf = gunzipSync(
      fs.readFileSync(path.resolve(process.cwd(), "scripts", "fixtures", "test-kf8.azw3.gz"))
    );
    const mobi6Buf = gunzipSync(
      fs.readFileSync(path.resolve(process.cwd(), "scripts", "fixtures", "test-mobi6.mobi.gz"))
    );
    const uploadKindle = async (buf, filename) => {
      const fd = new FormData();
      fd.append("file", new Blob([buf], { type: "application/octet-stream" }), filename);
      const res = await fetch(`${baseUrl}/api/books`, { method: "POST", body: fd });
      return { status: res.status, data: await res.json() };
    };
    const inspectKindleEpubZip = async (bookId) => {
      const fileRes = await fetch(`${baseUrl}/api/books/${bookId}/file`);
      assert.equal(fileRes.status, 200);
      const zip = await JSZip.loadAsync(Buffer.from(await fileRes.arrayBuffer()));
      const ch1 = await zip.file("OEBPS/text/ch_0001.xhtml").async("string");
      const chFiles = Object.keys(zip.files).filter((n) => /^OEBPS\/text\/ch_.*\.xhtml$/.test(n));
      const idSet = new Set();
      for (const t of chFiles) {
        const h = await zip.file(t).async("string");
        for (const m of h.matchAll(/\bid="([^"]+)"/g)) idSet.add(`${path.basename(t)}|${m[1]}`);
      }
      const imgs = [...ch1.matchAll(/<img[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
      const imgMissing = imgs.filter(
        (src) => !zip.file(path.posix.normalize(path.posix.join("OEBPS/text", src)))
      );
      const hrefs = [...ch1.matchAll(/<a[^>]*\bhref="([^"]+)"/g)].map((m) => m[1]);
      const badLinks = hrefs.filter((href) => {
        if (href.includes("kindle:") || href.includes("filepos:")) return true;
        const [p, frag] = href.split("#");
        const targetFile = path.basename(p);
        if (!zip.file(`OEBPS/text/${targetFile}`)) return true;
        if (frag && !idSet.has(`${targetFile}|${frag}`)) return true;
        return false;
      });
      return { ch1, imgs, imgMissing, badLinks };
    };

    const kf8Up = await uploadKindle(kf8Buf, "kindle-test-kf8.azw3");
    assert.equal(kf8Up.status, 201, `KF8 upload failed: ${JSON.stringify(kf8Up.data)}`);
    assert.equal(kf8Up.data.convertedFrom, "AZW3/KF8");
    assert.equal(kf8Up.data.book.format, "epub");
    assert.ok(kf8Up.data.book.tags.includes("Kindle转换"), "EXTH subject tags preserved");
    const kf8Zip = await inspectKindleEpubZip(kf8Up.data.book.id);
    assert.ok(kf8Zip.ch1.includes("<h1"), "KF8 h1 preserved (img self-close did not trigger fallback)");
    assert.ok(kf8Zip.ch1.includes("<strong") && kf8Zip.ch1.includes("<b"), "KF8 bold preserved");
    assert.ok(kf8Zip.ch1.includes("<em"), "KF8 italic preserved");
    assert.ok(kf8Zip.imgs.length > 0 && kf8Zip.imgMissing.length === 0, "KF8 embedded image preserved in EPUB");
    assert.equal(kf8Zip.badLinks.length, 0, "KF8 internal kindle: links rewritten to valid chapter/anchor");
    const kf8Cover = await fetch(`${baseUrl}/api/books/${kf8Up.data.book.id}/cover`);
    assert.equal(kf8Cover.status, 200, "KF8 cover served");

    const mobi6Up = await uploadKindle(mobi6Buf, "kindle-test-mobi6.mobi");
    assert.equal(mobi6Up.status, 201, `MOBI6 upload failed: ${JSON.stringify(mobi6Up.data)}`);
    assert.equal(mobi6Up.data.convertedFrom, "MOBI");
    const mobi6Zip = await inspectKindleEpubZip(mobi6Up.data.book.id);
    assert.ok(mobi6Zip.ch1.includes("<b>") || mobi6Zip.ch1.includes("<b "), "MOBI6 <b> bold preserved");
    assert.ok(mobi6Zip.ch1.includes("<img"), "MOBI6 <img> tag preserved");

    // DRM-encrypted flag -> 400 with DRM message
    const drmBuf = Buffer.from(mobi6Buf);
    const rec0Offset = drmBuf.readUInt32BE(78);
    drmBuf.writeUInt16BE(1, rec0Offset + 12);
    const drmUp = await uploadKindle(drmBuf, "kindle-drm.mobi");
    assert.equal(drmUp.status, 400, `DRM MOBI expected 400, got ${drmUp.status}`);
    assert.match(drmUp.data.error || "", /DRM/);

    // Truncated MOBI header -> 400 (not 500)
    const truncUp = await uploadKindle(mobi6Buf.subarray(0, 600), "kindle-trunc.mobi");
    assert.equal(truncUp.status, 400, `Truncated MOBI expected 400, got ${truncUp.status}: ${JSON.stringify(truncUp.data)}`);
    assert.match(truncUp.data.error || "", /损坏/);

    // Fake tiny garbage .mobi -> 400
    const fakeMobiUp = await uploadKindle(Buffer.from("not a mobi file at all"), "fake.mobi");
    assert.equal(fakeMobiUp.status, 400);
    console.log("PASS [5/6]: MOBI6 & KF8/AZW3 conversion (bold/heading/img/links/tags/cover preserved, no kindle: leftovers) & DRM/truncated/fake guards verified");

    // 6. /favicon.ico returns 200 valid ICO & root HTML declares icon links
    const favRes = await fetch(`${baseUrl}/favicon.ico`);
    assert.equal(favRes.status, 200, `Expected 200 for /favicon.ico, got ${favRes.status}`);
    const favBuf = Buffer.from(await favRes.arrayBuffer());
    assert.ok(favBuf.length > 22, "favicon.ico unexpectedly small");
    assert.equal(favBuf.readUInt16LE(0), 0, "Invalid ICO reserved header");
    assert.equal(favBuf.readUInt16LE(2), 1, "Invalid ICO type header");

    const homeHtml = await (await fetch(`${baseUrl}/`)).text();
    assert.ok(homeHtml.includes("/favicon.ico"), "Home HTML missing /favicon.ico link");
    assert.ok(homeHtml.includes("/icon.svg"), "Home HTML missing /icon.svg link");
    console.log("PASS [6/6]: /favicon.ico returned 200 valid ICO (", favBuf.length, "bytes) & HTML icon links present");

    console.log("\nALL UPLOAD & FAVICON REGRESSION TESTS PASSED");
  } finally {
    mockOpds.close();
    if (server.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        server.kill("SIGTERM");
      }
    }
    await new Promise((r) => setTimeout(r, 400));
    fs.closeSync(logStream);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("REGRESSION TEST FAILED:", err);
  process.exit(1);
});
