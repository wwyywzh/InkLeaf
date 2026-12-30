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
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function buildSampleEpub({ title, author, bodyText }) {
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
  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${title}</dc:title>
    <dc:creator>${author}</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:identifier id="uid">urn:uuid:${title}</dc:identifier>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`
  );
  zip.file(
    "OEBPS/ch1.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1><p>${bodyText}</p></body></html>`
  );
  return zip.generateAsync({ type: "nodebuffer" });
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-verify-phase5-"));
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

    // Upload 2 sample EPUBs
    const uploadEpub = async (buf, name) => {
      const fd = new FormData();
      fd.append("file", new Blob([buf], { type: "application/epub+zip" }), name);
      const res = await fetch(`${baseUrl}/api/books`, { method: "POST", body: fd });
      assert.equal(res.status, 201);
      return (await res.json()).book;
    };

    const b1 = await uploadEpub(
      await buildSampleEpub({
        title: "人类简史",
        author: "尤瓦尔·赫拉利",
        bodyText: "认知革命改变了智人的协作方式。",
      }),
      "sapiens.epub"
    );
    const b2 = await uploadEpub(
      await buildSampleEpub({
        title: "沉思录",
        author: "马可·奥勒留",
        bodyText: "宇宙即变化，生命即信念。",
      }),
      "meditations.epub"
    );

    // Create highlights & bookmarks across both books
    const createHl = async (bookId, payload) => {
      const res = await fetch(`${baseUrl}/api/books/${bookId}/highlights`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 201);
      return (await res.json()).highlight;
    };

    const h1 = await createHl(b1.id, {
      cfi_range: "epubcfi(/6/2!/4/2,/1:0,/1:12)",
      text: "认知革命改变了智人的协作方式。",
      note: "虚构故事让大规模协作成为可能",
      color: "yellow",
      chapter_title: "第一章 人类：一种也没什么特别的动物",
    });
    const h2 = await createHl(b1.id, {
      cfi_range: "epubcfi(/6/2!/4/4,/1:0,/1:10)",
      text: "=SUM(A1:A2) 公式注入测试,含逗号",
      note: "",
      color: "green",
      chapter_title: "第二章 知善恶树",
    });
    const h3 = await createHl(b2.id, {
      cfi_range: "epubcfi(/6/2!/4/2,/1:0,/1:12)",
      text: "宇宙即变化，生命即信念。",
      note: "斯多葛哲学核心观",
      color: "blue",
      chapter_title: "卷四",
    });

    const bmRes = await fetch(`${baseUrl}/api/books/${b1.id}/bookmarks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cfi: "epubcfi(/6/2!/4/2)",
        label: "认知革命书签",
        percentage: 12,
      }),
    });
    assert.equal(bmRes.status, 201);

    // 1. Global notes list & cross-book search/filters
    const allRes = await fetch(`${baseUrl}/api/notes`);
    assert.equal(allRes.status, 200);
    const allData = await allRes.json();
    assert.equal(allData.highlights.length, 3);
    assert.equal(allData.stats.totalHighlights, 3);
    assert.equal(allData.stats.totalNotes, 2);
    assert.equal(allData.stats.totalBooks, 2);

    const searchRes = await fetch(
      `${baseUrl}/api/notes?q=${encodeURIComponent("斯多葛")}`
    );
    const searchData = await searchRes.json();
    assert.equal(searchData.highlights.length, 1);
    assert.equal(searchData.highlights[0].id, h3.id);

    const hasNoteRes = await fetch(`${baseUrl}/api/notes?hasNote=1`);
    assert.equal((await hasNoteRes.json()).highlights.length, 2);

    const badColorRes = await fetch(`${baseUrl}/api/notes?color=purple`);
    assert.equal(badColorRes.status, 400);
    console.log("PASS [1/6]: Global notes cross-book listing, search, hasNote, and color validation");

    // 2. Direct PATCH note & color via /api/notes/[id]
    const patchRes = await fetch(`${baseUrl}/api/notes/${h2.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: "补充批注", color: "pink" }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()).highlight;
    assert.equal(patched.note, "补充批注");
    assert.equal(patched.color, "pink");
    assert.equal(patched.book_title, "人类简史");

    const badPatchRes = await fetch(`${baseUrl}/api/notes/${h2.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ color: "invalid" }),
    });
    assert.equal(badPatchRes.status, 400);
    console.log("PASS [2/6]: Direct note edit & color switch via /api/notes/[id]");

    // 3. Single-book multi-format export (MD, JSON, CSV + formula safety)
    const bookMdRes = await fetch(`${baseUrl}/api/books/${b1.id}/export?format=md`);
    assert.equal(bookMdRes.status, 200);
    const mdDisp = bookMdRes.headers.get("content-disposition") || "";
    assert.ok(
      mdDisp.includes("attachment;") && mdDisp.includes("filename*=UTF-8''"),
      `Expected RFC 5987 Content-Disposition header, got: ${mdDisp}`
    );
    const bookMd = await bookMdRes.text();
    assert.ok(bookMd.includes("# 人类简史") && bookMd.includes("认知革命书签"));

    const inlineMdRes = await fetch(
      `${baseUrl}/api/books/${b1.id}/export?format=md&inline=1`
    );
    assert.equal(inlineMdRes.status, 200);
    assert.equal(inlineMdRes.headers.get("content-disposition"), null);

    // Surrogate-pair emoji straddling index 80 in title must NOT throw URIError (500)
    const longEmojiTitle = `${"书".repeat(79)}📚长标题测试`;
    const renameEmojiRes = await fetch(`${baseUrl}/api/books/${b1.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: longEmojiTitle }),
    });
    assert.equal(renameEmojiRes.status, 200);
    const emojiExportRes = await fetch(`${baseUrl}/api/books/${b1.id}/export?format=md`);
    assert.equal(emojiExportRes.status, 200, "Surrogate pair at index 80 must not cause 500");
    // Restore original title
    await fetch(`${baseUrl}/api/books/${b1.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "人类简史" }),
    });

    const bookJsonRes = await fetch(`${baseUrl}/api/books/${b1.id}/export?format=json`);
    assert.equal(bookJsonRes.status, 200);
    const bookJson = await bookJsonRes.json();
    assert.equal(bookJson.scope, "book");
    assert.equal(bookJson.book.title, "人类简史");
    assert.equal(bookJson.highlights.length, 2);
    assert.equal(bookJson.bookmarks.length, 1);

    const bookCsvRes = await fetch(`${baseUrl}/api/books/${b1.id}/export?format=csv`);
    assert.equal(bookCsvRes.status, 200);
    const bookCsvBytes = new Uint8Array(await bookCsvRes.arrayBuffer());
    assert.ok(
      bookCsvBytes.length >= 3 &&
        bookCsvBytes[0] === 0xef &&
        bookCsvBytes[1] === 0xbb &&
        bookCsvBytes[2] === 0xbf,
      "Expected UTF-8 BOM bytes (EF BB BF) in CSV export"
    );
    const bookCsv = new TextDecoder("utf-8").decode(bookCsvBytes);
    assert.ok(
      bookCsv.includes(`"'=SUM(A1:A2) 公式注入测试,含逗号"`),
      `Expected formula-safe quoted CSV cell, got:\n${bookCsv}`
    );

    const badFmtRes = await fetch(`${baseUrl}/api/books/${b1.id}/export?format=xml`);
    assert.equal(badFmtRes.status, 400);
    console.log("PASS [3/6]: Single-book MD/JSON/CSV, RFC 5987, inline=1, and surrogate-pair safety");

    // 4. Full-library & filtered exports via /api/notes/export + 404 on unknown bookId
    const missingBookExport = await fetch(
      `${baseUrl}/api/notes/export?format=json&bookId=nonexistent-book-id`
    );
    assert.equal(missingBookExport.status, 404);

    const libJsonRes = await fetch(`${baseUrl}/api/notes/export?format=json`);
    assert.equal(libJsonRes.status, 200);
    const libJson = await libJsonRes.json();
    assert.equal(libJson.scope, "library");
    assert.equal(libJson.stats.books, 2);
    assert.equal(libJson.stats.highlights, 3);
    assert.equal(libJson.stats.bookmarks, 1);

    const libMdRes = await fetch(`${baseUrl}/api/notes/export?format=md`);
    assert.equal(libMdRes.status, 200);
    const libMd = await libMdRes.text();
    assert.ok(libMd.includes("《人类简史》") && libMd.includes("《沉思录》"));

    const filteredCsvRes = await fetch(
      `${baseUrl}/api/notes/export?format=csv&color=pink`
    );
    assert.equal(filteredCsvRes.status, 200);
    const filteredCsv = await filteredCsvRes.text();
    assert.ok(filteredCsv.includes("补充批注"));
    assert.ok(!filteredCsv.includes("沉思录"));
    assert.ok(!filteredCsv.includes("认知革命书签"));
    console.log("PASS [4/6]: Full-library, filtered exports, and 404 on invalid bookId");

    // 5. Delete highlight via /api/notes/[id]
    const delRes = await fetch(`${baseUrl}/api/notes/${h1.id}`, {
      method: "DELETE",
    });
    assert.equal(delRes.status, 200);
    const delAgainRes = await fetch(`${baseUrl}/api/notes/${h1.id}`, {
      method: "DELETE",
    });
    assert.equal(delAgainRes.status, 404);
    const afterDel = await (await fetch(`${baseUrl}/api/notes`)).json();
    assert.equal(afterDel.highlights.length, 2);
    console.log("PASS [5/6]: Direct note deletion & 404 guard");

    // 6. /notes page renders HTTP 200
    const notesPageRes = await fetch(`${baseUrl}/notes`);
    assert.equal(notesPageRes.status, 200);
    const notesHtml = await notesPageRes.text();
    assert.ok(notesHtml.includes("笔记与摘录"));
    console.log("PASS [6/6]: /notes page rendered HTTP 200");

    console.log("\nALL PHASE 5 REGRESSION TESTS PASSED");
  } finally {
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
  console.error("PHASE 5 TEST FAILED:", err);
  process.exit(1);
});
