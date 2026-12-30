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

async function buildSampleEpub({
  title,
  author = "测试作者",
  language = "zh-CN",
  series = "",
  seriesIndex = "",
  subjects = [],
  bodyText = "正文内容",
}) {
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

  const subjectXml = subjects
    .map((s) => `    <dc:subject>${s}</dc:subject>`)
    .join("\n");
  const seriesXml = series
    ? `    <meta name="calibre:series" content="${series}"/>\n${
        seriesIndex !== ""
          ? `    <meta name="calibre:series_index" content="${seriesIndex}"/>`
          : ""
      }`
    : "";

  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${title}</dc:title>
    <dc:creator>${author}</dc:creator>
    <dc:language>${language}</dc:language>
    <dc:identifier id="uid">urn:uuid:${title}</dc:identifier>
${subjectXml}
${seriesXml}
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-verify-phase4-"));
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

    // 1. Create custom shelves, verify duplicate rejection (409), rename
    const s1Res = await fetch(`${baseUrl}/api/shelves`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "科幻精选", description: "硬科幻与太空歌剧" }),
    });
    assert.equal(s1Res.status, 201);
    const s1 = (await s1Res.json()).shelf;

    const dupRes = await fetch(`${baseUrl}/api/shelves`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "科幻精选" }),
    });
    assert.equal(dupRes.status, 409);

    const s2Res = await fetch(`${baseUrl}/api/shelves`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "待读清单" }),
    });
    assert.equal(s2Res.status, 201);
    const s2 = (await s2Res.json()).shelf;

    const renameRes = await fetch(`${baseUrl}/api/shelves/${s2.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "年度书单" }),
    });
    assert.equal(renameRes.status, 200);
    assert.equal((await renameRes.json()).shelf.name, "年度书单");
    console.log("PASS [1/6]: Custom shelves create, duplicate guard (409), rename");

    // 2. Upload EPUBs with Calibre series & dc:subject tags + target shelfId
    const epub1 = await buildSampleEpub({
      title: "三体 I",
      author: "刘慈欣",
      language: "zh-CN",
      series: "地球往事",
      seriesIndex: "1",
      subjects: ["科幻, 硬科幻", "雨果奖"],
      bodyText: "第一部正文",
    });
    const epub2 = await buildSampleEpub({
      title: "三体 II：黑暗森林",
      author: "刘慈欣",
      language: "zh-CN",
      series: "地球往事",
      seriesIndex: "2",
      subjects: ["科幻"],
      bodyText: "第二部正文",
    });
    const epub3 = await buildSampleEpub({
      title: "Dune",
      author: "Frank Herbert",
      language: "en",
      bodyText: "Arrakis",
    });

    const uploadEpub = async (buf, name, shelfId) => {
      const fd = new FormData();
      fd.append("file", new Blob([buf], { type: "application/epub+zip" }), name);
      if (shelfId) fd.append("shelfId", shelfId);
      const res = await fetch(`${baseUrl}/api/books`, { method: "POST", body: fd });
      const data = await res.json();
      assert.equal(res.status, 201, `Upload ${name} failed: ${JSON.stringify(data)}`);
      return data.book;
    };

    const b1 = await uploadEpub(epub1, "santi1.epub", s1.id);
    const b2 = await uploadEpub(epub2, "santi2.epub");
    const b3 = await uploadEpub(epub3, "dune.epub");

    assert.equal(b1.series, "地球往事");
    assert.equal(b1.series_index, 1);
    assert.deepEqual(b1.shelf_ids, [s1.id]);
    assert.equal(b1.reading_status, "unread");
    assert.ok(b1.tags.includes("科幻") && b1.tags.includes("硬科幻") && b1.tags.includes("雨果奖"));

    // Re-uploading a duplicate EPUB with a new shelfId should attach it to that shelf
    {
      const fd = new FormData();
      fd.append("file", new Blob([epub1], { type: "application/epub+zip" }), "santi1-dup.epub");
      fd.append("shelfId", s2.id);
      const dupUploadRes = await fetch(`${baseUrl}/api/books`, { method: "POST", body: fd });
      assert.equal(dupUploadRes.status, 200);
      const dupUploadData = await dupUploadRes.json();
      assert.equal(dupUploadData.duplicate, true);
      assert.equal(dupUploadData.book.id, b1.id);
      assert.ok(
        dupUploadData.book.shelf_ids.includes(s1.id) &&
          dupUploadData.book.shelf_ids.includes(s2.id),
        `Expected duplicate upload to attach shelfId ${s2.id}, got ${JSON.stringify(dupUploadData.book.shelf_ids)}`
      );
    }
    console.log("PASS [2/6]: EPUB auto-extracted series/tags, assigned shelfId, and attached shelf on duplicate upload");

    // 3. Reading status auto-transitions via progress + manual override + validation
    const prog1 = await fetch(`${baseUrl}/api/books/${b1.id}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cfi: "epubcfi(/6/2!/4/2)", percentage: 42, chapter_title: "第1章", spine_index: 0 }),
    });
    assert.equal(prog1.status, 200);
    let lib = await (await fetch(`${baseUrl}/api/books`)).json();
    assert.equal(lib.books.find((b) => b.id === b1.id).reading_status, "reading");

    const prog2 = await fetch(`${baseUrl}/api/books/${b1.id}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cfi: "epubcfi(/6/2!/4/99)", percentage: 99, chapter_title: "尾声", spine_index: 0 }),
    });
    assert.equal(prog2.status, 200);
    lib = await (await fetch(`${baseUrl}/api/books`)).json();
    assert.equal(lib.books.find((b) => b.id === b1.id).reading_status, "finished");

    // Invalid negative series_index must return 400
    const badSeriesIdxRes = await fetch(`${baseUrl}/api/books/${b2.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ series_index: -3 }),
    });
    assert.equal(badSeriesIdxRes.status, 400);

    // Manual override to unread, then verify active reading > 1% restores auto reading
    const patchUnread = await fetch(`${baseUrl}/api/books/${b2.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reading_status: "unread", language: "zh-Hans", series_index: 2.5 }),
    });
    assert.equal(patchUnread.status, 200);
    const unreadB2 = (await patchUnread.json()).book;
    assert.equal(unreadB2.reading_status, "unread");
    assert.equal(unreadB2.reading_status_manual, true);
    assert.equal(unreadB2.series_index, 2.5);

    const progResume = await fetch(`${baseUrl}/api/books/${b2.id}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cfi: "epubcfi(/6/2!/4/10)", percentage: 15, chapter_title: "第2章", spine_index: 0 }),
    });
    assert.equal(progResume.status, 200);
    lib = await (await fetch(`${baseUrl}/api/books`)).json();
    const resumedB2 = lib.books.find((b) => b.id === b2.id);
    assert.equal(resumedB2.reading_status, "reading");
    assert.equal(resumedB2.reading_status_manual, false);

    // Manual override to reading, then >= 98% should auto-finish
    const patchReading = await fetch(`${baseUrl}/api/books/${b2.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reading_status: "reading" }),
    });
    assert.equal(patchReading.status, 200);
    assert.equal((await patchReading.json()).book.reading_status_manual, true);

    const progFinish = await fetch(`${baseUrl}/api/books/${b2.id}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cfi: "epubcfi(/6/2!/4/98)", percentage: 99, chapter_title: "终章", spine_index: 0 }),
    });
    assert.equal(progFinish.status, 200);
    lib = await (await fetch(`${baseUrl}/api/books`)).json();
    const finishedB2 = lib.books.find((b) => b.id === b2.id);
    assert.equal(finishedB2.reading_status, "finished");
    assert.equal(finishedB2.reading_status_manual, false);
    console.log("PASS [3/6]: Reading status auto transitions, manual recovery, and negative series_index guard verified");

    // 4. Batch update: addTags, addShelfIds, language, reading_status + invalid empty-after-normalize tags check
    const badBatchTags = await fetch(`${baseUrl}/api/books/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "update",
        bookIds: [b2.id],
        patch: { addTags: ["   ", "###"] },
      }),
    });
    assert.equal(badBatchTags.status, 400);

    const batchUpd = await fetch(`${baseUrl}/api/books/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "update",
        bookIds: [b2.id, b3.id],
        patch: {
          addTags: ["必读", "太空"],
          addShelfIds: [s1.id, s2.id],
          reading_status: "reading",
        },
      }),
    });
    assert.equal(batchUpd.status, 200);
    const batchData = await batchUpd.json();
    assert.equal(batchData.affectedCount, 2);
    const updatedB3 = batchData.books.find((b) => b.id === b3.id);
    assert.equal(updatedB3.reading_status, "reading");
    assert.ok(updatedB3.tags.includes("必读") && updatedB3.tags.includes("太空"));
    assert.ok(updatedB3.shelf_ids.includes(s1.id) && updatedB3.shelf_ids.includes(s2.id));

    // Verify shelf deletion preserves books
    const delShelfRes = await fetch(`${baseUrl}/api/shelves/${s2.id}`, { method: "DELETE" });
    assert.equal(delShelfRes.status, 200);
    const afterDelShelf = await delShelfRes.json();
    assert.equal(afterDelShelf.books.length, 3);
    assert.ok(!afterDelShelf.books.find((b) => b.id === b3.id).shelf_ids.includes(s2.id));
    console.log("PASS [4/6]: Batch metadata/tag/shelf update & non-destructive shelf deletion");

    // 5. Global tag delete
    const targetTag = batchData.tags.find((t) => t.name === "太空");
    assert.ok(targetTag, "Expected tag 太空 to exist");
    const delTagRes = await fetch(`${baseUrl}/api/tags/${targetTag.id}`, { method: "DELETE" });
    assert.equal(delTagRes.status, 200);
    const afterDelTag = await delTagRes.json();
    assert.ok(!afterDelTag.tags.some((t) => t.name === "太空"));
    assert.ok(!afterDelTag.books.find((b) => b.id === b3.id).tags.includes("太空"));
    console.log("PASS [5/6]: Global tag deletion cleaned all book references");

    // 6. Batch delete books + verify disk cleanup & orphan tag pruning
    const b1DiskPath = path.join(tmpDir, "books", path.basename(b1.file_path));
    assert.ok(fs.existsSync(b1DiskPath), "Expected book file on disk before batch delete");

    const batchDel = await fetch(`${baseUrl}/api/books/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete", bookIds: [b1.id, b3.id] }),
    });
    assert.equal(batchDel.status, 200);
    const afterBatchDel = await batchDel.json();
    assert.equal(afterBatchDel.affectedCount, 2);
    assert.equal(afterBatchDel.books.length, 1);
    assert.equal(afterBatchDel.books[0].id, b2.id);
    assert.ok(!fs.existsSync(b1DiskPath), "Expected deleted book file removed from disk");
    assert.ok(!afterBatchDel.tags.some((t) => t.name === "雨果奖"), "Expected orphan tag pruned");
    console.log("PASS [6/6]: Batch delete removed DB rows, disk files, and orphan tags");

    console.log("\nALL PHASE 4 REGRESSION TESTS PASSED");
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
  console.error("PHASE 4 TEST FAILED:", err);
  process.exit(1);
});
