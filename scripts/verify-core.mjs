import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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

// Valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

// Valid WOFF2 magic header ("wOF2") + minimal bytes
function buildMinimalWoff2() {
  const buf = Buffer.alloc(64, 0);
  buf.write("wOF2", 0, "ascii");
  return buf;
}

async function buildEpubWithCover() {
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
  zip.file("OEBPS/cover.png", TINY_PNG);
  zip.file(
    "OEBPS/ch1.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第一章</title></head>
<body><h1>第一章 核心校验</h1><p>用于测试封面、书签、OPDS 与页面渲染的样本电子书。</p></body>
</html>`
  );
  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>核心回归样本书</dc:title>
    <dc:creator>墨笺测试</dc:creator>
    <dc:language>zh</dc:language>
    <dc:identifier id="uid">urn:uuid:core-verify-book</dc:identifier>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="cover-img" href="cover.png" media-type="image/png" properties="cover-image"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

async function run() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-core-test-"));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const password = "core-verify-password";

  const nextBin = path.join(
    process.cwd(),
    "node_modules",
    "next",
    "dist",
    "bin",
    "next"
  );

  const server = spawn(
    process.execPath,
    [nextBin, "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DATA_DIR: dataDir,
        ACCESS_PASSWORD: password,
        NODE_ENV: "production",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  let serverLogs = "";
  server.stdout.on("data", (d) => (serverLogs += d.toString()));
  server.stderr.on("data", (d) => (serverLogs += d.toString()));

  try {
    await waitForServer(`${baseUrl}/api/auth`);

    // 1. Auth full lifecycle: unauthenticated -> wrong pass 401 -> login 200 -> logout DELETE
    const authStatus0 = await (await fetch(`${baseUrl}/api/auth`)).json();
    assert.equal(authStatus0.authRequired, true);
    assert.equal(authStatus0.authenticated, false);

    const badLogin = await fetch(`${baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "wrong-password" }),
    });
    assert.equal(badLogin.status, 401, "Wrong password should return 401");

    const loginRes = await fetch(`${baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    assert.equal(loginRes.status, 200, "Valid password should return 200");
    const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] || "";
    assert.ok(cookie.includes("="), "Login must set auth cookie");
    const authHeaders = { Cookie: cookie };

    const authStatus1 = await (
      await fetch(`${baseUrl}/api/auth`, { headers: authHeaders })
    ).json();
    assert.equal(authStatus1.authenticated, true);

    const logoutRes = await fetch(`${baseUrl}/api/auth`, {
      method: "DELETE",
      headers: authHeaders,
    });
    assert.equal(logoutRes.status, 200);
    assert.ok(
      (logoutRes.headers.get("set-cookie") || "").includes("Max-Age=0") ||
        (logoutRes.headers.get("set-cookie") || "").includes("Expires="),
      "Logout must clear auth cookie"
    );
    console.log("  PASS 1/6: Auth lifecycle (status, 401 reject, login cookie, logout clear) verified");

    // 2. Upload EPUB with cover & verify /api/books/[id]/cover + /api/books/[id]/bookmarks CRUD
    const epubBuf = await buildEpubWithCover();
    const form = new FormData();
    form.append("file", new Blob([epubBuf], { type: "application/epub+zip" }), "core.epub");
    const upRes = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      headers: authHeaders,
      body: form,
    });
    assert.equal(upRes.status, 201, "EPUB upload failed");
    const book = (await upRes.json()).book;
    assert.ok(book.cover_path, "Embedded PNG cover should be extracted");

    const coverRes = await fetch(`${baseUrl}/api/books/${book.id}/cover`, {
      headers: authHeaders,
    });
    assert.equal(coverRes.status, 200, "Cover route should return 200");
    assert.ok(
      (coverRes.headers.get("content-type") || "").startsWith("image/"),
      "Cover content-type should be image/*"
    );
    const coverBytes = Buffer.from(await coverRes.arrayBuffer());
    assert.ok(coverBytes.length > 0, "Cover body should be non-empty");

    const missingCover = await fetch(`${baseUrl}/api/books/nonexistent-id/cover`, {
      headers: authHeaders,
    });
    assert.equal(missingCover.status, 404);

    // Bookmarks REST CRUD
    const unauthBm = await fetch(`${baseUrl}/api/books/${book.id}/bookmarks`);
    assert.equal(unauthBm.status, 401, "Bookmarks route must enforce auth");

    const badBm = await fetch(`${baseUrl}/api/books/${book.id}/bookmarks`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ label: "无定位书签" }),
    });
    assert.equal(badBm.status, 400, "Bookmark without cfi/anchor must return 400");

    const createBmRes = await fetch(`${baseUrl}/api/books/${book.id}/bookmarks`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi: "epubcfi(/6/2!/4/2/1:0)",
        label: "第一章开头",
        percentage: 12.5,
      }),
    });
    assert.equal(createBmRes.status, 201);
    const createdBm = (await createBmRes.json()).bookmark;
    assert.equal(createdBm.label, "第一章开头");

    const listBm = await (
      await fetch(`${baseUrl}/api/books/${book.id}/bookmarks`, { headers: authHeaders })
    ).json();
    assert.equal(listBm.bookmarks.length, 1);
    assert.equal(listBm.bookmarks[0].id, createdBm.id);

    const delBm = await fetch(
      `${baseUrl}/api/books/${book.id}/bookmarks?bookmarkId=${encodeURIComponent(createdBm.id)}`,
      { method: "DELETE", headers: authHeaders }
    );
    assert.equal(delBm.status, 200);
    const listBmAfter = await (
      await fetch(`${baseUrl}/api/books/${book.id}/bookmarks`, { headers: authHeaders })
    ).json();
    assert.equal(listBmAfter.bookmarks.length, 0);
    console.log("  PASS 2/6: Book cover extraction/serving & Bookmarks REST CRUD verified");

    // 3. Custom fonts upload/list/serve/delete & invalid magic rejection
    const badFontForm = new FormData();
    badFontForm.append(
      "file",
      new Blob([Buffer.from("not a real font")], { type: "font/woff2" }),
      "fake.woff2"
    );
    const badFontRes = await fetch(`${baseUrl}/api/fonts`, {
      method: "POST",
      headers: authHeaders,
      body: badFontForm,
    });
    assert.equal(badFontRes.status, 400, "Invalid font magic bytes must return 400");

    const validFontForm = new FormData();
    validFontForm.append(
      "file",
      new Blob([buildMinimalWoff2()], { type: "font/woff2" }),
      "SampleFont.woff2"
    );
    const upFontRes = await fetch(`${baseUrl}/api/fonts`, {
      method: "POST",
      headers: authHeaders,
      body: validFontForm,
    });
    assert.equal(upFontRes.status, 201, "Valid WOFF2 upload should return 201");
    const upFont = (await upFontRes.json()).font;
    assert.ok(upFont.file.endsWith(".woff2"));

    const getFontFile = await fetch(
      `${baseUrl}/api/fonts/${encodeURIComponent(upFont.file)}`,
      { headers: authHeaders }
    );
    assert.equal(getFontFile.status, 200);
    assert.equal((await getFontFile.arrayBuffer()).byteLength, 64);

    const delFontRes = await fetch(
      `${baseUrl}/api/fonts?file=${encodeURIComponent(upFont.file)}`,
      { method: "DELETE", headers: authHeaders }
    );
    assert.equal(delFontRes.status, 200);
    const afterDelFonts = await (
      await fetch(`${baseUrl}/api/fonts`, { headers: authHeaders })
    ).json();
    assert.equal(afterDelFonts.fonts.length, 0);
    console.log("  PASS 3/6: Custom fonts magic validation, upload, serving & deletion verified");

    // 4. Built-in fonts & PDF.js static asset routes (+ path traversal guard)
    const builtinCss = await fetch(`${baseUrl}/api/builtin-fonts/inter/bundle.css`);
    assert.equal(builtinCss.status, 200, "Builtin Inter CSS should return 200");
    assert.ok((await builtinCss.text()).includes("@font-face"));

    const cjkCss = await fetch(`${baseUrl}/api/builtin-fonts/lxgw-wenkai/bundle.css`);
    assert.equal(cjkCss.status, 200, "Builtin LXGW WenKai CSS should return 200");

    const misansCss = await fetch(`${baseUrl}/api/builtin-fonts/misans/bundle.css`);
    assert.equal(misansCss.status, 200, "Builtin MiSans CSS should return 200");

    const badBuiltin = await fetch(`${baseUrl}/api/builtin-fonts/unknown-font/bundle.css`);
    assert.equal(badBuiltin.status, 404);

    const fontTraversal = await fetch(`${baseUrl}/api/builtin-fonts/inter/..%2Fpackage.json`);
    assert.ok(
      fontTraversal.status === 400 || fontTraversal.status === 404,
      "Path traversal on builtin-fonts must be blocked"
    );

    const pdfWorker = await fetch(`${baseUrl}/api/pdf-assets/pdf.worker.min.mjs`);
    assert.equal(pdfWorker.status, 200, "PDF.js worker should return 200");
    assert.ok(
      (pdfWorker.headers.get("content-type") || "").includes("javascript"),
      "PDF worker must return javascript MIME"
    );

    const pdfTraversal = await fetch(`${baseUrl}/api/pdf-assets/..%2Fpackage.json`);
    assert.ok(
      pdfTraversal.status === 400 || pdfTraversal.status === 404,
      "Path traversal on pdf-assets must be blocked"
    );
    console.log("  PASS 4/6: Built-in fonts & PDF.js static assets serving + traversal guards verified");

    // 5. OPDS sources CRUD, OPDS server Atom Feed (Basic Auth + search) & OpenSearch XML
    const badSrc = await fetch(`${baseUrl}/api/opds/sources`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Bad", url: "file:///etc/passwd" }),
    });
    assert.equal(badSrc.status, 400, "Non-HTTP OPDS URL must be rejected");

    const createSrc = await fetch(`${baseUrl}/api/opds/sources`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "测试书源",
        url: "https://standardebooks.org/feeds/opds",
        username: "reader",
        password: "secret",
      }),
    });
    assert.equal(createSrc.status, 201);
    const srcJson = (await createSrc.json()).source;
    assert.equal(srcJson.hasPassword, true);
    assert.equal(srcJson.password, undefined, "OPDS source password must not be leaked");

    const delSrc = await fetch(
      `${baseUrl}/api/opds/sources?id=${encodeURIComponent(srcJson.id)}`,
      { method: "DELETE", headers: authHeaders }
    );
    assert.equal(delSrc.status, 200);

    // OPDS server feed with Basic Auth
    const opdsUnauth = await fetch(`${baseUrl}/api/opds`);
    assert.equal(opdsUnauth.status, 401, "OPDS server feed must require auth");
    assert.ok(
      (opdsUnauth.headers.get("www-authenticate") || "").includes("Basic"),
      "OPDS 401 should challenge with Basic auth"
    );

    const basicHeader = {
      Authorization: `Basic ${Buffer.from(`inkleaf:${password}`).toString("base64")}`,
    };
    const opdsRoot = await fetch(`${baseUrl}/api/opds`, { headers: basicHeader });
    assert.equal(opdsRoot.status, 200);
    const rootXml = await opdsRoot.text();
    assert.ok(rootXml.includes("<feed") && rootXml.includes("opensearch.xml"));

    const opdsSearch = await fetch(
      `${baseUrl}/api/opds?catalog=search&q=${encodeURIComponent("核心回归")}`,
      { headers: basicHeader }
    );
    assert.equal(opdsSearch.status, 200);
    const searchXml = await opdsSearch.text();
    assert.ok(searchXml.includes("核心回归样本书"));

    const opensearch = await fetch(`${baseUrl}/api/opds/opensearch.xml`, {
      headers: basicHeader,
    });
    assert.equal(opensearch.status, 200);
    const osXml = await opensearch.text();
    assert.ok(osXml.includes("OpenSearchDescription") && osXml.includes("{searchTerms}"));
    console.log("  PASS 5/6: OPDS sources CRUD, OPDS server Atom/Basic Auth & OpenSearch XML verified");

    // 6. All 7 App Router pages SSR smoke check (HTTP 200)
    const pages = [
      "/",
      "/notes",
      "/opds",
      "/settings",
      "/stats",
      "/vocab",
      `/read/${book.id}`,
    ];
    for (const p of pages) {
      const res = await fetch(`${baseUrl}${p}`, { headers: authHeaders });
      assert.equal(res.status, 200, `Page ${p} returned HTTP ${res.status}`);
      const html = await res.text();
      assert.ok(html.includes("<!DOCTYPE html>") || html.includes("<html"), `Page ${p} missing HTML`);
    }
    console.log("  PASS 6/6: All 7 application pages (/, /notes, /opds, /settings, /stats, /vocab, /read/[id]) rendered HTTP 200");

    console.log("\nALL CORE ROUTE & PAGE VERIFICATION CHECKS PASSED (6/6)");
  } catch (err) {
    console.error("❌ Core verification failed:", err);
    console.error("Server logs:\n", serverLogs);
    process.exitCode = 1;
  } finally {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 400));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

run();
