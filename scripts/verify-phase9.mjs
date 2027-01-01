import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server did not become ready within ${timeoutMs}ms`);
}

function md5Hex(data) {
  return crypto.createHash("md5").update(data).digest("hex").toLowerCase();
}

/**
 * Independent reference implementation of KOReader's util.partialMD5
 * (offsets: 0, 1024, 4096, 16384, ..., 1 GiB; 1024 bytes each, truncated at EOF).
 */
function referencePartialMd5(buffer) {
  const hash = crypto.createHash("md5");
  const offsets = [
    0, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864,
    268435456, 1073741824,
  ];
  for (const off of offsets) {
    if (off >= buffer.length) break;
    hash.update(buffer.subarray(off, Math.min(buffer.length, off + 1024)));
  }
  return hash.digest("hex").toLowerCase();
}

async function buildSampleEpub(title, author, seedText) {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );

  // Pad chapters so the EPUB exceeds 8 KiB and exercises multiple partialMD5 offsets (0, 1024, 4096)
  const filler = `${seedText} `.repeat(350);
  for (let i = 1; i <= 4; i++) {
    zip.file(
      `OEBPS/ch${i}.xhtml`,
      `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第 ${i} 章</title></head>
<body><div><h1>第 ${i} 章</h1><p>${filler}</p><p>Chapter ${i} paragraph 2.</p></div></body></html>`
    );
  }

  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${title}</dc:title>
    <dc:creator>${author}</dc:creator>
    <dc:language>zh</dc:language>
    <dc:identifier id="uid">urn:uuid:${md5Hex(title + seedText)}</dc:identifier>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="ch3.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch4" href="ch4.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/><itemref idref="ch2"/><itemref idref="ch3"/><itemref idref="ch4"/>
  </spine>
</package>`
  );

  return zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
}

function buildMinimalFivePagePdf() {
  const objects = [];
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push("<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R 7 0 R] /Count 5 >>");
  for (let i = 0; i < 5; i++) {
    const contentId = 8 + i;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 13 0 R >> >> /Contents ${contentId} 0 R >>`
    );
  }
  for (let i = 1; i <= 5; i++) {
    const stream = `BT /F1 14 Tf 72 720 Td (KOReader PDF Sync Page ${i}) Tj ET`;
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

async function main() {
  const port = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-phase9-"));
  const baseUrl = `http://127.0.0.1:${port}`;
  const koBase = `${baseUrl}/api/koreader`;

  const logFile = path.join(tmpDir, "server.log");
  const logStream = fs.openSync(logFile, "w");
  const server = spawn("npm", ["run", "start", "--", "-p", String(port)], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATA_DIR: tmpDir,
      ACCESS_PASSWORD: "",
      NODE_ENV: "production",
    },
    stdio: ["ignore", logStream, logStream],
    detached: true,
  });

  try {
    await waitForServer(`${baseUrl}/api/books`);
    console.log("Phase 9 verification server ready on", baseUrl);

    // ─── 1. Healthcheck, Registration, Auth & Password Change ───
    const hcRes = await fetch(`${koBase}/healthcheck`);
    assert.equal(hcRes.status, 200);
    assert.deepEqual(await hcRes.json(), { state: "OK" });

    const user = "kindle_reader";
    const key1 = md5Hex("my-kindle-pass");
    const regRes = await fetch(`${koBase}/users/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/vnd.koreader.v1+json",
      },
      body: JSON.stringify({ username: user, password: key1 }),
    });
    assert.equal(regRes.status, 201);
    assert.deepEqual(await regRes.json(), { username: user });

    // Second registration must be rejected with 402 (single-user lock)
    const dupRegRes = await fetch(`${koBase}/users/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "attacker", password: md5Hex("abc") }),
    });
    assert.equal(dupRegRes.status, 402);

    // Wrong key -> 401
    const badAuth = await fetch(`${koBase}/users/auth`, {
      headers: {
        "x-auth-user": user,
        "x-auth-key": md5Hex("wrong"),
        Accept: "application/vnd.koreader.v1+json",
      },
    });
    assert.equal(badAuth.status, 401);

    // Right key -> 200 { authorized: "OK" }
    const goodAuth = await fetch(`${koBase}/users/auth`, {
      headers: {
        "x-auth-user": user,
        "x-auth-key": key1,
        Accept: "application/vnd.koreader.v1+json",
      },
    });
    assert.equal(goodAuth.status, 200);
    assert.deepEqual(await goodAuth.json(), { authorized: "OK" });

    // Password change via PUT /users/password
    const key2 = md5Hex("rotated-pass-2026");
    const chPwd = await fetch(`${koBase}/users/password`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "x-auth-user": user,
        "x-auth-key": key1,
      },
      body: JSON.stringify({ password: key2 }),
    });
    assert.equal(chPwd.status, 200);

    const oldKeyAuth = await fetch(`${koBase}/users/auth`, {
      headers: { "x-auth-user": user, "x-auth-key": key1 },
    });
    assert.equal(oldKeyAuth.status, 401);

    const authHeaders = {
      "Content-Type": "application/json",
      Accept: "application/vnd.koreader.v1+json",
      "x-auth-user": user,
      "x-auth-key": key2,
    };
    const newKeyAuth = await fetch(`${koBase}/users/auth`, { headers: authHeaders });
    assert.equal(newKeyAuth.status, 200);
    console.log("  PASS 1/6: KOReader healthcheck, register/402-lock, x-auth, and password rotation verified");

    // ─── 2. Upload EPUB & PDF and verify exact util.partialMD5 hash ───
    const epubBuf = await buildSampleEpub("沙丘行纪", "弗兰克", "DuneArrakisSpice");
    assert.equal(epubBuf.length > 5000, true, "EPUB should span multiple partialMD5 offsets");
    const epubPartialMd5 = referencePartialMd5(epubBuf);

    const epubFd = new FormData();
    epubFd.append(
      "file",
      new Blob([epubBuf], { type: "application/epub+zip" }),
      "dune.epub"
    );
    const epubUp = await fetch(`${baseUrl}/api/books`, { method: "POST", body: epubFd });
    assert.equal(epubUp.status, 201);
    const epubBook = (await epubUp.json()).book;
    assert.equal(epubBook.koreader_hash, epubPartialMd5);

    const pdfBuf = buildMinimalFivePagePdf();
    const pdfPartialMd5 = referencePartialMd5(pdfBuf);
    const pdfFd = new FormData();
    pdfFd.append("file", new Blob([pdfBuf], { type: "application/pdf" }), "manual.pdf");
    const pdfUp = await fetch(`${baseUrl}/api/books`, { method: "POST", body: pdfFd });
    assert.equal(pdfUp.status, 201);
    const pdfBook = (await pdfUp.json()).book;
    assert.equal(pdfBook.koreader_hash, pdfPartialMd5);
    console.log("  PASS 2/6: Exact KOReader util.partialMD5 document fingerprints verified for EPUB & PDF");

    // ─── 3. KOReader -> InkLeaf Web bidirectional sync (EPUB & PDF) ───
    const emptyPull = await fetch(`${koBase}/syncs/progress/${epubPartialMd5}`, {
      headers: authHeaders,
    });
    assert.equal(emptyPull.status, 200);
    assert.deepEqual(await emptyPull.json(), {});

    const koPushEpub = await fetch(`${koBase}/syncs/progress`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        document: epubPartialMd5,
        progress: "/body/DocFragment[3]/body/p[7]/text().0",
        percentage: 0.425,
        device: "Kindle Paperwhite 4",
        device_id: "KPW4-001",
        position: { ignored_extension: true }, // verify extra keys from CrossPoint/etc. are tolerated
      }),
    });
    assert.equal(koPushEpub.status, 200);
    const koPushEpubData = await koPushEpub.json();
    assert.equal(koPushEpubData.document, epubPartialMd5);
    assert.equal(typeof koPushEpubData.timestamp, "number");

    const webEpubMeta = await (await fetch(`${baseUrl}/api/books/${epubBook.id}`)).json();
    assert.equal(webEpubMeta.progress.percentage, 42.5);
    assert.equal(webEpubMeta.progress.spine_index, 2);
    assert.equal(webEpubMeta.progress.anchor.spineIndex, 2);
    assert.equal(webEpubMeta.progress.anchor.blockIndex, 6);
    assert.equal(webEpubMeta.progress.anchor.totalProgression, 0.425);
    assert.equal(webEpubMeta.book.reading_status, "reading");

    const koPushPdf = await fetch(`${koBase}/syncs/progress`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        document: pdfPartialMd5,
        progress: "4",
        percentage: 0.75,
        device: "Kindle Oasis",
        device_id: "KO-002",
      }),
    });
    assert.equal(koPushPdf.status, 200);

    const webPdfMeta = await (await fetch(`${baseUrl}/api/books/${pdfBook.id}`)).json();
    assert.equal(webPdfMeta.progress.cfi, "pdf:page:4");
    assert.equal(webPdfMeta.progress.anchor.page, 4);
    assert.equal(webPdfMeta.progress.spine_index, 3);
    console.log("  PASS 3/6: KOReader -> Web sync bridged EPUB XPointer & PDF page into reading_progress");

    // ─── 4. InkLeaf Web -> KOReader bidirectional sync (EPUB & PDF) ───
    const newerTs = Date.now() + 5000;
    const webUpdateEpub = await fetch(`${baseUrl}/api/books/${epubBook.id}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi: "epubcfi(/6/8!/2/6/1:0)",
        percentage: 82.0,
        chapter_title: "第 4 章",
        spine_index: 3,
        updated_at: newerTs,
        anchor: {
          version: 1,
          format: "epub",
          spineIndex: 3,
          blockIndex: 2,
          totalProgression: 0.82,
        },
      }),
    });
    assert.equal(webUpdateEpub.status, 200);

    const koPullEpub = await fetch(`${koBase}/syncs/progress/${epubPartialMd5}`, {
      headers: authHeaders,
    });
    assert.equal(koPullEpub.status, 200);
    const koPulledEpub = await koPullEpub.json();
    assert.equal(koPulledEpub.device, "InkLeaf Web");
    assert.equal(koPulledEpub.percentage, 0.82);
    // Real XPath into nested <div><p> markup (not fabricated body/p[5]) so crengine resolves it
    assert.equal(koPulledEpub.progress, "/body/DocFragment[4]/body/div[1]/p[2]");
    assert.equal(koPulledEpub.timestamp, Math.floor(newerTs / 1000));

    // blockIndex-only (no CFI) maps to actual block tag (h1[1]) rather than fake p index
    const webUpdateBlockOnly = await fetch(`${baseUrl}/api/books/${epubBook.id}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi: "",
        percentage: 82.0,
        chapter_title: "第 4 章",
        spine_index: 3,
        updated_at: newerTs + 2000,
        anchor: {
          version: 1,
          format: "epub",
          spineIndex: 3,
          blockIndex: 0,
          totalProgression: 0.82,
        },
      }),
    });
    assert.equal(webUpdateBlockOnly.status, 200);
    const koPullBlockOnly = await (
      await fetch(`${koBase}/syncs/progress/${epubPartialMd5}`, { headers: authHeaders })
    ).json();
    assert.equal(koPullBlockOnly.progress, "/body/DocFragment[4]/body/div[1]/h1[1]");

    const webUpdatePdf = await fetch(`${baseUrl}/api/books/${pdfBook.id}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi: "pdf:page:5",
        percentage: 100,
        chapter_title: "第 5 / 5 页",
        spine_index: 4,
        updated_at: newerTs + 1000,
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
    assert.equal(webUpdatePdf.status, 200);

    const koPullPdf = await fetch(`${koBase}/syncs/progress/${pdfPartialMd5}`, {
      headers: authHeaders,
    });
    const koPulledPdf = await koPullPdf.json();
    assert.equal(koPulledPdf.device, "InkLeaf Web");
    assert.equal(koPulledPdf.progress, "5");
    assert.equal(koPulledPdf.percentage, 1);
    console.log("  PASS 4/6: Web -> KOReader sync converted EPUB anchor & PDF page cleanly");

    // ─── 5. Pre-upload standalone sync -> auto-link on upload + Filename-mode matching ───
    const laterEpubBuf = await buildSampleEpub("银河帝国", "阿西莫夫", "FoundationTrantor");
    const laterHash = referencePartialMd5(laterEpubBuf);

    // Kindle syncs BEFORE book is uploaded to InkLeaf Web
    const prePush = await fetch(`${koBase}/syncs/progress`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        document: laterHash,
        progress: "/body/DocFragment[2]/body/p[3]/text().0",
        percentage: 0.31,
        device: "Kobo Libra 2",
        device_id: "KOBO-9",
      }),
    });
    assert.equal(prePush.status, 200);

    // Now upload the book to InkLeaf Web -> should auto-inherit Kobo progress
    const laterFd = new FormData();
    laterFd.append(
      "file",
      new Blob([laterEpubBuf], { type: "application/epub+zip" }),
      "foundation.epub"
    );
    const laterUp = await fetch(`${baseUrl}/api/books`, { method: "POST", body: laterFd });
    assert.equal(laterUp.status, 201);
    const laterBook = (await laterUp.json()).book;
    const laterMeta = await (await fetch(`${baseUrl}/api/books/${laterBook.id}`)).json();
    assert.equal(laterMeta.progress.percentage, 31);
    assert.equal(laterMeta.progress.spine_index, 1);

    // Filename matching mode fallback (MD5 of "沙丘行纪 - 弗兰克.epub")
    const filenameHash = md5Hex("沙丘行纪 - 弗兰克.epub");
    const fnPull = await fetch(`${koBase}/syncs/progress/${filenameHash}`, {
      headers: authHeaders,
    });
    assert.equal(fnPull.status, 200);
    const fnData = await fnPull.json();
    assert.equal(fnData.percentage, 0.82);
    console.log("  PASS 5/6: Pre-upload auto-linking & KOReader Filename-mode fallback verified");

    // ─── 6. Web status endpoint, settings redaction & disable guard ───
    const statusRes = await fetch(`${baseUrl}/api/koreader/status`);
    assert.equal(statusRes.status, 200);
    const statusData = await statusRes.json();
    assert.equal(statusData.records.length >= 3, true);
    assert.equal(
      statusData.records.some((r) => r.book_title === "银河帝国"),
      true
    );

    // Settings GET must never expose passwordHash
    const settingsGet = await (await fetch(`${baseUrl}/api/settings`)).json();
    assert.equal(settingsGet.koreader.hasPassword, true);
    assert.equal("passwordHash" in settingsGet.koreader, false);

    // Disable KOReader sync -> 403 error: 1000
    const disableRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ koreader: { enabled: false } }),
    });
    assert.equal(disableRes.status, 200);
    const disabledAuth = await fetch(`${koBase}/users/auth`, { headers: authHeaders });
    assert.equal(disabledAuth.status, 403);
    const disabledErr = await disabledAuth.json();
    assert.equal(disabledErr.error, 1000);
    console.log("  PASS 6/6: Web status UI API, secret redaction & disable guard verified");

    console.log("\nAll 6 Phase 9 verification checks passed!");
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
  console.error("Phase 9 verification failed:", err);
  process.exit(1);
});
