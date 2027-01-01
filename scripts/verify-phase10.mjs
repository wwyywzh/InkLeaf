import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { XMLValidator } from "fast-xml-parser";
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

async function startMockOpdsServer() {
  const sampleMd = "# OPDS Markdown\n\n从 OPDS 目录导入的 Markdown 文档。\n";
  const sampleTxt = "第一章 远行\n从 OPDS 目录导入的纯文本小说。\n";
  const server = http.createServer((req, res) => {
    const url = req.url || "/";
    const host = req.headers.host;
    if (url === "/feed.xml") {
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Mock TXT/MD OPDS</title>
  <entry>
    <title>Mock MD Book</title>
    <author><name>OPDS Author</name></author>
    <id>urn:mock:md:1</id>
    <link rel="http://opds-spec.org/acquisition" type="text/markdown" href="http://${host}/books/sample.md"/>
  </entry>
  <entry>
    <title>Mock TXT Book</title>
    <author><name>OPDS Author</name></author>
    <id>urn:mock:txt:1</id>
    <link rel="http://opds-spec.org/acquisition" type="text/plain; charset=utf-8" href="http://${host}/books/sample.txt"/>
  </entry>
</feed>`;
      res.writeHead(200, { "Content-Type": "application/atom+xml; charset=utf-8" });
      res.end(xml);
      return;
    }
    if (url === "/books/sample.md") {
      res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" });
      res.end(sampleMd);
      return;
    }
    if (url === "/books/sample.txt") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(sampleTxt);
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
  };
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-verify-phase10-"));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const mockOpds = await startMockOpdsServer();

  const server = spawn(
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
        DATA_DIR: tmpDir,
        ACCESS_PASSWORD: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  try {
    await waitForServer(`${baseUrl}/api/books`);

    // ─── Check 1: UTF-8 TXT upload -> EPUB with regex chapter split, metadata, search & duplicate dedupe ───
    const txtContent = [
      "书名：山海奇谭",
      "作者：林墨",
      "",
      "第一章 初入云谷",
      "清晨薄雾笼罩山谷，石阶上还留着露水。",
      "少年背起行囊，向东方走去。",
      "",
      "第二章 古卷重逢",
      "藏书阁深处静悄悄的，案几上放着一册泛黄的古籍。",
    ].join("\n");

    const txtForm = new FormData();
    txtForm.append(
      "file",
      new Blob([Buffer.from(txtContent, "utf8")], { type: "text/plain" }),
      "shanhai.txt"
    );
    const txtRes = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      body: txtForm,
    });
    assert.equal(txtRes.status, 201, `TXT upload failed: ${await txtRes.clone().text()}`);
    const txtJson = await txtRes.json();
    assert.equal(txtJson.convertedFrom, "TXT");
    assert.equal(txtJson.book.format, "epub");
    assert.equal(txtJson.book.title, "山海奇谭");
    assert.equal(txtJson.book.author, "林墨");
    assert.ok(txtJson.book.file_size > 200);

    // Re-uploading the identical TXT should be deduplicated
    const dupForm = new FormData();
    dupForm.append(
      "file",
      new Blob([Buffer.from(txtContent, "utf8")], { type: "text/plain" }),
      "shanhai.txt"
    );
    const dupRes = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      body: dupForm,
    });
    assert.equal(dupRes.status, 200, "Duplicate TXT upload should return HTTP 200");
    const dupJson = await dupRes.json();
    assert.equal(dupJson.duplicate, true);
    assert.equal(dupJson.book.id, txtJson.book.id);

    // Search inside converted TXT->EPUB book
    const searchRes = await fetch(
      `${baseUrl}/api/books/${txtJson.book.id}/search?q=${encodeURIComponent("藏书阁")}`
    );
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.ok(searchJson.matches.length >= 1, "Converted TXT book should be searchable");
    console.log("  PASS 1/6: UTF-8 TXT converted to EPUB with chapter split, metadata, search & dedupe");

    // ─── Check 2: GB18030 & UTF-16LE BOM Chinese TXT auto-decoding ───
    const gbkBytes = Buffer.from([
      0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2, 0x20, 0xb2, 0xe2, 0xca, 0xd4, 0x0a,
      0xd5, 0xe2, 0xca, 0xc7, 0xd2, 0xbb, 0xb6, 0xce, 0xbc, 0xf2, 0xcc, 0xe5,
      0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4, 0xc4, 0xda, 0xc8, 0xdd,
      0xa1, 0xa3,
    ]);
    const gbkForm = new FormData();
    gbkForm.append("file", new Blob([gbkBytes], { type: "text/plain" }), "gbk-novel.txt");
    const gbkRes = await fetch(`${baseUrl}/api/books`, { method: "POST", body: gbkForm });
    assert.equal(gbkRes.status, 201, `GBK TXT upload failed: ${await gbkRes.clone().text()}`);
    const gbkJson = await gbkRes.json();
    const gbkSearch = await fetch(
      `${baseUrl}/api/books/${gbkJson.book.id}/search?q=${encodeURIComponent("简体中文")}`
    );
    const gbkSearchJson = await gbkSearch.json();
    assert.ok(gbkSearchJson.matches.length >= 1, "GB18030 TXT should decode Chinese cleanly");

    const utf16Text = "第一章 编码测试\n这是一段 UTF-16LE 带 BOM 的中文文本。\n";
    const utf16Buf = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(utf16Text, "utf16le"),
    ]);
    const utf16Form = new FormData();
    utf16Form.append("file", new Blob([utf16Buf], { type: "text/plain" }), "utf16.txt");
    const utf16Res = await fetch(`${baseUrl}/api/books`, { method: "POST", body: utf16Form });
    assert.equal(utf16Res.status, 201, `UTF-16LE TXT upload failed: ${await utf16Res.clone().text()}`);
    const utf16Json = await utf16Res.json();
    const utf16Search = await fetch(
      `${baseUrl}/api/books/${utf16Json.book.id}/search?q=${encodeURIComponent("UTF-16LE")}`
    );
    const utf16SearchJson = await utf16Search.json();
    assert.ok(utf16SearchJson.matches.length >= 1, "UTF-16LE BOM TXT should decode cleanly");
    // Big5 Traditional Chinese TXT (no BOM): must decode via Big5 heuristic, not GB18030 mojibake
    const big5Bytes = Buffer.from([
      0xb2, 0xc4, 0xa4, 0x40, 0xb3, 0xb9, 0x20, 0xa9, 0x5d, 0xaf, 0xe8, 0xb2, 0xee, 0x0a, 0xb3, 0x6f, 0xac, 0x4f, 0xa4, 0x40, 0xac, 0x71, 0xc1, 0x63, 0xc5, 0xe9, 0xa4, 0xa4, 0xa4, 0xe5, 0x20, 0x42, 0x69, 0x67, 0x35, 0x20, 0xbd, 0x73, 0xbd, 0x58, 0xb4, 0xfa, 0xb8, 0xd5, 0xa4, 0xe5, 0xa6, 0x72, 0xa1, 0x41, 0xa5, 0xce, 0xa9, 0xf3, 0xc5, 0xe7, 0xc3, 0xd2, 0xa4, 0x6a, 0xa4, 0xad, 0xbd, 0x58, 0xb8, 0xd1, 0xbd, 0x58, 0xac, 0x4f, 0xa7, 0x5f, 0xa5, 0xbf, 0xbd, 0x54, 0xa1, 0x43, 0x0a, 0xb2, 0xc4, 0xa4, 0x47, 0xb3, 0xb9, 0x20, 0xb5, 0xb2, 0xa7, 0xc0, 0x0a, 0xa4, 0x6a, 0xa4, 0xad, 0xbd, 0x58, 0xb4, 0xfa, 0xb8, 0xd5, 0xa7, 0xb9, 0xb2, 0xa6, 0xa1, 0x43, 0x0a,
    ]);
    const big5Form = new FormData();
    big5Form.append("file", new Blob([big5Bytes], { type: "text/plain" }), "big5-novel.txt");
    const big5Res = await fetch(`${baseUrl}/api/books`, { method: "POST", body: big5Form });
    assert.equal(big5Res.status, 201, `Big5 TXT upload failed: ${await big5Res.clone().text()}`);
    const big5Json = await big5Res.json();
    const big5Search = await fetch(
      `${baseUrl}/api/books/${big5Json.book.id}/search?q=${encodeURIComponent("繁體中文")}`
    );
    const big5SearchJson = await big5Search.json();
    assert.ok(big5SearchJson.matches.length >= 1, "Big5 TXT should decode Traditional Chinese cleanly");
    const big5EpubBuf = Buffer.from(await (await fetch(`${baseUrl}/api/books/${big5Json.book.id}/file`)).arrayBuffer());
    const big5Zip = await JSZip.loadAsync(big5EpubBuf);
    const big5Ch1 = await big5Zip.file("OEBPS/ch0001.xhtml")?.async("string");
    assert.ok(big5Ch1 && big5Ch1.includes("第一章 夜航船"), "Big5 TXT chapter heading must be preserved");
    console.log("  PASS 2/6: GB18030, Big5 Traditional and UTF-16LE BOM Chinese TXT auto-decoded cleanly");

    // ─── Check 3: Markdown -> EPUB 3 review regressions & XML well-formedness ───
    const mdContent = [
      "---",
      "title: TypeScript 实战笔记",
      "author: 墨笺测试",
      "tags: [技术, TypeScript]",
      "---",
      "",
      "# 第一节 类型系统",
      "",
      "使用 `const x = 1` 定义常量，详见 [文档](https://example.com/a__b__c) 以及 [嵌套脚注[^1]](https://example.com/ref)。",
      "",
      "再次引用同一脚注[^1]，确保 id 不重复。",
      "",
      "> 引用内的脚注[^2] 应在章节末尾只输出一次。",
      "",
      "![evil](data:image/svg+xml;base64,PHN2Zy8+)",
      "",
      "~~~~markdown",
      "```ts title=\"demo.ts\"",
      "# not a heading",
      "[^9]: fake footnote inside fence",
      "```",
      "~~~~",
      "",
      "```ts title=\"greet.ts\"",
      "const greet = (name: string): string => `Hello, ${name}`;",
      "```",
      "",
      "| 特性 | 说明 |",
      "| --- | --- |",
      "| 竖线转义 | a \\| b 泛型复用 |",
      "",
      "## C#",
      "",
      "> 保持代码简洁与可维护。",
      "",
      "[^1]: 静态类型检查可在编译阶段捕获大部分常见错误。",
      "[^2]: 引用块内脚注内容。",
    ].join("\n");

    const mdForm = new FormData();
    mdForm.append(
      "file",
      new Blob([Buffer.from(mdContent, "utf8")], { type: "text/markdown" }),
      "ts-notes.md"
    );
    const mdRes = await fetch(`${baseUrl}/api/books`, { method: "POST", body: mdForm });
    assert.equal(mdRes.status, 201, `Markdown upload failed: ${await mdRes.clone().text()}`);
    const mdJson = await mdRes.json();
    assert.equal(mdJson.convertedFrom, "Markdown");
    assert.equal(mdJson.book.title, "TypeScript 实战笔记");
    assert.equal(mdJson.book.author, "墨笺测试");
    assert.ok(mdJson.book.tags.includes("TypeScript"));

    const fileRes = await fetch(`${baseUrl}/api/books/${mdJson.book.id}/file`);
    assert.equal(fileRes.status, 200);
    const epubBuf = Buffer.from(await fileRes.arrayBuffer());
    const zip = await JSZip.loadAsync(epubBuf);

    // Validate XML well-formedness across all OPF/NCX/XHTML files
    const xmlFiles = Object.keys(zip.files).filter((f) =>
      /\.(xhtml|opf|ncx|xml)$/i.test(f)
    );
    assert.ok(xmlFiles.length >= 4, "Expected at least 4 XML/XHTML entries in EPUB");
    for (const f of xmlFiles) {
      const content = await zip.file(f).async("string");
      const valid = XMLValidator.validate(content);
      assert.equal(valid, true, `XML validation failed for ${f}: ${JSON.stringify(valid)}`);
    }

    const ch1 = await zip.file("OEBPS/ch0001.xhtml")?.async("string");
    assert.ok(ch1, "ch0001.xhtml should exist");
    // Inline code must NOT turn into CODE0 placeholder
    assert.ok(
      ch1.includes("<code>const x = 1</code>") && !ch1.includes("CODE0"),
      "Inline code should render verbatim without placeholder stripping"
    );
    // URL with __ must not break into <strong>
    assert.ok(
      ch1.includes('href="https://example.com/a__b__c"'),
      "Markdown link URL underscores must not be formatted as emphasis"
    );
    // Link with inline footnote must not nest <a> inside <a>
    assert.ok(
      !/<a\b[^>]*>[^<]*<a\b/i.test(ch1),
      "Nested anchor tags must not be emitted"
    );
    // Duplicate footnote ref must produce unique IDs
    assert.ok(
      ch1.includes('id="fnref-1"') && ch1.includes('id="fnref-1-2"'),
      "Repeated footnote references must generate unique fnref IDs"
    );
    // Blockquote footnote emitted once at root section, not duplicated inside blockquote
    const footnoteSections = ch1.match(/<section class="footnotes"/g) || [];
    assert.equal(footnoteSections.length, 1, "Footnotes section must be emitted exactly once at root");
    const bqMatch = ch1.match(/<blockquote>[\s\S]*?<\/blockquote>/);
    assert.ok(bqMatch && !bqMatch[0].includes("footnotes"), "Blockquote must not contain footnotes section");
    assert.ok(ch1.includes('id="fn-2"'), "Blockquote footnote [^2] must be included at chapter root");
    // SVG data URI stripped
    assert.ok(!ch1.includes("svg+xml"), "data:image/svg+xml must be stripped");
    // Nested fence with fake heading and fake footnote kept inside <pre><code>
    assert.ok(
      ch1.includes("# not a heading") && ch1.includes("[^9]: fake footnote inside fence"),
      "Nested fence content must stay literal inside code block"
    );
    assert.ok(
      !ch1.includes('id="fn-9"'),
      "Footnote syntax inside fenced code block must not be extracted"
    );
    // Info string fence language preserved
    assert.ok(
      ch1.includes('class="language-ts"'),
      "Fenced code block language class should be preserved with info string attrs"
    );
    // Table with escaped pipe
    assert.ok(
      ch1.includes("<table>") && ch1.includes("<th>特性</th>") && ch1.includes("a | b"),
      "Markdown table with escaped pipe should render cleanly"
    );
    // Heading `# C#` preserves trailing `#`
    const ch2 = await zip.file("OEBPS/ch0002.xhtml")?.async("string");
    assert.ok(ch2 && ch2.includes("C#") && ch2.includes("<blockquote>"), "Heading C# must keep trailing #");
    const navXhtml = await zip.file("OEBPS/nav.xhtml")?.async("string");
    assert.ok(navXhtml && navXhtml.includes(">C#<"), "nav.xhtml TOC title must preserve C#");
    console.log("  PASS 3/6: Markdown->EPUB 3 regression suite & XML well-formedness passed");

    // ─── Check 4: Binary disguised as .txt rejected (at offset 0 AND after >8 KB of text) ───
    const binBuf = Buffer.alloc(1024, 0);
    binBuf.write("fake", 0);
    const badForm = new FormData();
    badForm.append("file", new Blob([binBuf], { type: "text/plain" }), "binary.txt");
    const badRes = await fetch(`${baseUrl}/api/books`, { method: "POST", body: badForm });
    assert.equal(badRes.status, 400, "Binary disguised as .txt should return 400");

    const lateNulBuf = Buffer.concat([
      Buffer.from("A".repeat(10 * 1024), "utf8"),
      Buffer.from([0x00, 0x00, 0x00, 0x00, 0x01, 0x02]),
    ]);
    const lateBadForm = new FormData();
    lateBadForm.append("file", new Blob([lateNulBuf], { type: "text/plain" }), "late-binary.txt");
    const lateBadRes = await fetch(`${baseUrl}/api/books`, { method: "POST", body: lateBadForm });
    assert.equal(lateBadRes.status, 400, "Text file with binary NUL bytes after 8 KB should return 400");
    console.log("  PASS 4/6: Binary disguised as .txt (offset 0 and >8 KB) rejected with HTTP 400");

    // ─── Check 5: Settings sanitization (ReDoS guard, caps) & length-preserving OpenCC subpath ───
    const manyRules = Array.from({ length: 35 }, (_, i) => ({
      id: `bulk-${i}`,
      name: `规则${i}`,
      pattern: `词条${i}`,
      flags: "g",
      mode: "hide-match",
      enabled: true,
    }));
    const putRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reader: {
          chineseConversion: "s2t",
          codeHighlight: false,
          customCssEnabled: true,
          customCss: "p { letter-spacing: 0.02em; }" + " ".repeat(25000),
          textFilterRules: [
            {
              id: "r1",
              name: "广告行",
              pattern: "求月票|本章完",
              flags: "gi",
              mode: "hide-paragraph",
              enabled: true,
            },
            {
              id: "bad-regex",
              name: "无效正则应被过滤",
              pattern: "[unclosed(",
              flags: "g",
              mode: "hide-match",
              enabled: true,
            },
            {
              id: "redos-regex",
              name: "ReDoS 风险正则应被过滤",
              pattern: "(a+)+$",
              flags: "g",
              mode: "hide-match",
              enabled: true,
            },
          ],
        },
      }),
    });
    assert.equal(putRes.status, 200);
    const putJson = await putRes.json();
    assert.equal(putJson.reader.chineseConversion, "s2t");
    assert.equal(putJson.reader.codeHighlight, false);
    assert.equal(putJson.reader.customCssEnabled, true);
    assert.equal(putJson.reader.customCss.length, 20000, "customCss must be capped at 20000 chars");
    assert.equal(putJson.reader.textFilterRules.length, 1, "Invalid & ReDoS regex rules must be stripped");
    assert.equal(putJson.reader.textFilterRules[0].pattern, "求月票|本章完");

    const capRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reader: { textFilterRules: manyRules } }),
    });
    assert.equal(capRes.status, 200);
    const capJson = await capRes.json();
    assert.equal(capJson.reader.textFilterRules.length, 30, "textFilterRules must be capped at 30");

    // Verify OpenCC cn2t/t2cn subpath exports preserve exact 1:1 length
    const cn2tMod = await import("opencc-js/cn2t");
    const t2cnMod = await import("opencc-js/t2cn");
    const s2t = cn2tMod.Converter({ from: "cn", to: "t" });
    const t2s = t2cnMod.Converter({ from: "t", to: "cn" });
    const srcText = "软件开发与内存管理";
    const tradText = s2t(srcText);
    assert.equal(tradText, "軟件開發與內存管理");
    assert.equal(tradText.length, srcText.length, "cn->t conversion must preserve exact character length");
    assert.equal(t2s(tradText), srcText);
    console.log("  PASS 5/6: Settings ReDoS guard, caps (30 rules / 20k CSS) & length-preserving OpenCC verified");

    // ─── Check 6: OPDS browse & import for .md / .txt acquisition links ───
    const browseRes = await fetch(`${baseUrl}/api/opds/browse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: `${mockOpds.baseUrl}/feed.xml` }),
    });
    assert.equal(browseRes.status, 200, `OPDS browse failed: ${await browseRes.clone().text()}`);
    const browseJson = await browseRes.json();
    const mdEntry = browseJson.feed.entries.find((e) => e.title === "Mock MD Book");
    const txtEntry = browseJson.feed.entries.find((e) => e.title === "Mock TXT Book");
    assert.ok(mdEntry && mdEntry.epubLinks.some((l) => l.format === "md"), "OPDS should detect md format");
    assert.ok(txtEntry && txtEntry.epubLinks.some((l) => l.format === "txt"), "OPDS should detect txt format");

    const mdImportRes = await fetch(`${baseUrl}/api/opds/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: `${mockOpds.baseUrl}/books/sample.md`,
        title: "Mock MD Book",
        author: "OPDS Author",
      }),
    });
    assert.equal(mdImportRes.status, 201, `OPDS MD import failed: ${await mdImportRes.clone().text()}`);
    const mdImportJson = await mdImportRes.json();
    assert.equal(mdImportJson.convertedFrom, "Markdown");
    assert.equal(mdImportJson.book.format, "epub");

    const txtImportRes = await fetch(`${baseUrl}/api/opds/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: `${mockOpds.baseUrl}/books/sample.txt`,
        title: "Mock TXT Book",
        author: "OPDS Author",
      }),
    });
    assert.equal(txtImportRes.status, 201, `OPDS TXT import failed: ${await txtImportRes.clone().text()}`);
    const txtImportJson = await txtImportRes.json();
    assert.equal(txtImportJson.convertedFrom, "TXT");
    assert.equal(txtImportJson.book.format, "epub");
    console.log("  PASS 6/6: OPDS browse & import for Markdown and TXT verified");

    console.log("\nAll 6 Phase 10 verification checks passed!");
  } finally {
    server.kill("SIGTERM");
    mockOpds.server.close();
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("Phase 10 verification failed:", err);
  process.exit(1);
});
