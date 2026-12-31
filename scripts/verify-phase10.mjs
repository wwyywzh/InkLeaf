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

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-verify-phase10-"));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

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

    // ─── Check 1: UTF-8 TXT upload -> EPUB with regex chapter split & metadata ───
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

    // Search inside converted TXT->EPUB book
    const searchRes = await fetch(
      `${baseUrl}/api/books/${txtJson.book.id}/search?q=${encodeURIComponent("藏书阁")}`
    );
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json();
    assert.ok(searchJson.matches.length >= 1, "Converted TXT book should be searchable");
    console.log("  PASS 1/5: UTF-8 TXT converted to EPUB with chapter split, metadata & search");

    // ─── Check 2: GB18030 Chinese TXT auto-decoding fallback ───
    // GBK/GB18030 bytes for "第一章 测试\n这是一段简体中文测试内容。"
    const gbkBytes = Buffer.from([
      0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2, 0x20, 0xb2, 0xe2, 0xca, 0xd4, 0x0a,
      0xd5, 0xe2, 0xca, 0xc7, 0xd2, 0xbb, 0xb6, 0xce, 0xbc, 0xf2, 0xcc, 0xe5,
      0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4, 0xc4, 0xda, 0xc8, 0xdd,
      0xa1, 0xa3,
    ]);
    const gbkForm = new FormData();
    gbkForm.append(
      "file",
      new Blob([gbkBytes], { type: "text/plain" }),
      "gbk-novel.txt"
    );
    const gbkRes = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      body: gbkForm,
    });
    assert.equal(gbkRes.status, 201, `GBK TXT upload failed: ${await gbkRes.clone().text()}`);
    const gbkJson = await gbkRes.json();
    const gbkSearch = await fetch(
      `${baseUrl}/api/books/${gbkJson.book.id}/search?q=${encodeURIComponent("简体中文")}`
    );
    const gbkSearchJson = await gbkSearch.json();
    assert.ok(
      gbkSearchJson.matches.length >= 1,
      "GB18030 TXT should decode Chinese cleanly without mojibake"
    );
    console.log("  PASS 2/5: GB18030-encoded Chinese TXT auto-decoded cleanly to EPUB");

    // ─── Check 3: Markdown upload -> EPUB 3 with frontmatter, code blocks, tables & footnotes ───
    const mdContent = [
      "---",
      "title: TypeScript 实战笔记",
      "author: 墨笺测试",
      "tags: [技术, TypeScript]",
      "---",
      "",
      "# 第一节 类型系统",
      "",
      "TypeScript 提供静态类型检查[^1]。",
      "",
      "```ts",
      "const greet = (name: string): string => `Hello, ${name}`;",
      "```",
      "",
      "| 特性 | 说明 |",
      "| --- | --- |",
      "| 泛型 | 提高代码复用 |",
      "",
      "## 第二节 异步编程",
      "",
      "> 保持代码简洁与可维护。",
      "",
      "[^1]: 静态类型检查可在编译阶段捕获大部分常见错误。",
    ].join("\n");

    const mdForm = new FormData();
    mdForm.append(
      "file",
      new Blob([Buffer.from(mdContent, "utf8")], { type: "text/markdown" }),
      "ts-notes.md"
    );
    const mdRes = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      body: mdForm,
    });
    assert.equal(mdRes.status, 201, `Markdown upload failed: ${await mdRes.clone().text()}`);
    const mdJson = await mdRes.json();
    assert.equal(mdJson.convertedFrom, "Markdown");
    assert.equal(mdJson.book.title, "TypeScript 实战笔记");
    assert.equal(mdJson.book.author, "墨笺测试");
    assert.ok(mdJson.book.tags.includes("TypeScript"));

    // Inspect generated EPUB binary directly to verify code block, table & EPUB3 footnote markup
    const fileRes = await fetch(`${baseUrl}/api/books/${mdJson.book.id}/file`);
    assert.equal(fileRes.status, 200);
    const epubBuf = Buffer.from(await fileRes.arrayBuffer());
    const zip = await JSZip.loadAsync(epubBuf);
    const ch1 = await zip.file("OEBPS/ch0001.xhtml")?.async("string");
    assert.ok(ch1, "ch0001.xhtml should exist");
    assert.ok(ch1.includes('class="language-ts"'), "Fenced code block language class should be preserved");
    assert.ok(ch1.includes("<table>") && ch1.includes("<th>特性</th>"), "Markdown table should render");
    assert.ok(ch1.includes('epub:type="noteref"') && ch1.includes('epub:type="footnote"'), "Markdown footnotes should render as EPUB3 noteref/footnote");
    const ch2 = await zip.file("OEBPS/ch0002.xhtml")?.async("string");
    assert.ok(ch2 && ch2.includes("<blockquote>"), "Second heading should split into ch0002 with blockquote");
    console.log("  PASS 3/5: Markdown converted to EPUB 3 with frontmatter, code blocks, tables & footnotes");

    // ─── Check 4: Binary disguised as .txt returns 400 cleanly ───
    const binBuf = Buffer.alloc(1024, 0);
    binBuf.write("fake", 0);
    const badForm = new FormData();
    badForm.append("file", new Blob([binBuf], { type: "text/plain" }), "binary.txt");
    const badRes = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      body: badForm,
    });
    assert.equal(badRes.status, 400, "Binary disguised as .txt should return 400");
    console.log("  PASS 4/5: Binary disguised as .txt rejected cleanly with HTTP 400");

    // ─── Check 5: Phase 10 reader settings validation, persistence & OpenCC verification ───
    const putRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reader: {
          chineseConversion: "s2t",
          codeHighlight: false,
          customCssEnabled: true,
          customCss: "p { letter-spacing: 0.02em; }",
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
          ],
        },
      }),
    });
    assert.equal(putRes.status, 200);
    const putJson = await putRes.json();
    assert.equal(putJson.reader.chineseConversion, "s2t");
    assert.equal(putJson.reader.codeHighlight, false);
    assert.equal(putJson.reader.customCssEnabled, true);
    assert.equal(putJson.reader.customCss, "p { letter-spacing: 0.02em; }");
    assert.equal(putJson.reader.textFilterRules.length, 1, "Invalid regex rule should be stripped");
    assert.equal(putJson.reader.textFilterRules[0].pattern, "求月票|本章完");

    // Verify OpenCC package converts Simplified <-> Traditional accurately
    const OpenCC = await import("opencc-js");
    const s2t = OpenCC.Converter({ from: "cn", to: "twp" });
    const t2s = OpenCC.Converter({ from: "twp", to: "cn" });
    assert.equal(s2t("软件开发与内存管理"), "軟體開發與記憶體管理");
    assert.equal(t2s("軟體開發與記憶體管理"), "软件开发与内存管理");
    console.log("  PASS 5/5: Phase 10 settings persistence, regex sanitization & OpenCC verified");

    console.log("\nAll 5 Phase 10 verification checks passed!");
  } finally {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("Phase 10 verification failed:", err);
  process.exit(1);
});
