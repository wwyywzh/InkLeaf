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

async function buildSampleEpub() {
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

  const chapters = [
    {
      id: "ch1",
      href: "ch1.xhtml",
      title: "第一章 雾港来信",
      body: "<p>林晚在雾港码头收到一封神秘来信，信中提到了失踪的松涛七号列车与铜质星图邮戳。</p><p>老站长说，三年前的午夜钟声曾让整座港口的时间暂停。</p>",
    },
    {
      id: "ch2",
      href: "ch2.xhtml",
      title: "第二章 北站档案",
      body: "<p>档案馆的守门人取出旧磁带，播放了一段遥远的摇篮曲。</p>",
    },
    {
      id: "ch3",
      href: "ch3.xhtml",
      title: "第三章 终极剧透",
      body: "<p>终极秘密揭晓：北辰钥匙一直藏在废弃隧道的钟楼底座中。</p>",
    },
  ];

  for (const ch of chapters) {
    zip.file(
      `OEBPS/${ch.href}`,
      `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>${ch.title}</title></head>
<body><h1>${ch.title}</h1>${ch.body}</body>
</html>`
    );
  }

  zip.file(
    "OEBPS/toc.ncx",
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    ${chapters
      .map(
        (c, idx) =>
          `<navPoint id="nav-${idx + 1}" playOrder="${idx + 1}"><navLabel><text>${c.title}</text></navLabel><content src="${c.href}"/></navPoint>`
      )
      .join("\n    ")}
  </navMap>
</ncx>`
  );

  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>墨笺测试小说</dc:title>
    <dc:creator>沈舟</dc:creator>
    <dc:language>zh</dc:language>
    <dc:description>一部用于验证 MCP 协议检索与防剧透回溯的测试小说。</dc:description>
    <dc:identifier id="uid">urn:uuid:mcp-test-epub</dc:identifier>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    ${chapters
      .map(
        (c) =>
          `<item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml"/>`
      )
      .join("\n    ")}
  </manifest>
  <spine toc="ncx">
    ${chapters.map((c) => `<itemref idref="${c.id}"/>`).join("\n    ")}
  </spine>
</package>`
  );

  return zip.generateAsync({ type: "nodebuffer" });
}

function buildMinimalPdf(text = "Hello MCP PDF Reader World") {
  const safeText = text.replace(/[()\\]/g, "");
  const stream = `BT /F1 18 Tf 72 720 Td (${safeText}) Tj ET`;
  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${Buffer.byteLength(stream, "utf8")} >> stream\n${stream}\nendstream endobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

function parseToolJson(rpcRes) {
  assert.equal(rpcRes.error, undefined, `Unexpected RPC error: ${JSON.stringify(rpcRes.error)}`);
  assert.ok(rpcRes.result, "Missing RPC result");
  const content = rpcRes.result.content;
  assert.ok(Array.isArray(content) && content.length > 0, "Missing tool content");
  const parsed = JSON.parse(content[0].text);
  return {
    isError: Boolean(rpcRes.result.isError),
    data: parsed,
  };
}

async function run() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-mcp-test-"));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const webPassword = "mcp-web-secret-pass";

  const nextBin = path.join(
    process.cwd(),
    "node_modules",
    "next",
    "dist",
    "bin",
    "next"
  );

  const server = spawn(process.execPath, [nextBin, "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      ACCESS_PASSWORD: webPassword,
      NODE_ENV: "production",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let serverLogs = "";
  server.stdout.on("data", (d) => (serverLogs += d.toString()));
  server.stderr.on("data", (d) => (serverLogs += d.toString()));

  let rpcId = 1;
  async function mcpRaw(token, body, extraHeaders = {}) {
    const res = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...extraHeaders,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, headers: res.headers, json };
  }

  async function mcpCall(token, method, params = {}, extraHeaders = {}) {
    const id = rpcId++;
    return mcpRaw(token, { jsonrpc: "2.0", id, method, params }, extraHeaders);
  }

  async function callTool(token, name, args = {}) {
    const { status, json } = await mcpCall(token, "tools/call", {
      name,
      arguments: args,
    });
    assert.equal(status, 200, `tools/call ${name} HTTP ${status}: ${JSON.stringify(json)}`);
    return parseToolJson(json);
  }

  async function planConfirmApply(token, toolName, args) {
    const planned = await callTool(token, toolName, args);
    assert.equal(planned.isError, false, `${toolName} plan failed: ${JSON.stringify(planned.data)}`);
    assert.equal(planned.data.requires_confirmation, true);
    assert.ok(planned.data.plan_id, "plan_id should be returned");

    const confirmed = await callTool(token, "confirm_write", {
      plan_id: planned.data.plan_id,
    });
    assert.equal(confirmed.isError, false, `confirm_write failed: ${JSON.stringify(confirmed.data)}`);
    assert.equal(confirmed.data.status, "confirmed");

    const applied = await callTool(token, "apply_write", {
      plan_id: planned.data.plan_id,
    });
    assert.equal(applied.isError, false, `apply_write failed: ${JSON.stringify(applied.data)}`);
    assert.equal(applied.data.applied, true);
    return { planId: planned.data.plan_id, applied: applied.data };
  }

  try {
    await waitForServer(`${baseUrl}/api/auth`);

    // 1. Unauthenticated Web call to /api/mcp/status must be blocked (401)
    const unauthStatus = await fetch(`${baseUrl}/api/mcp/status`);
    assert.equal(unauthStatus.status, 401, "/api/mcp/status must require Web auth");

    // 2. Disabled MCP must reject /api/mcp with 403
    const disabledRes = await mcpCall("anything", "ping");
    assert.equal(disabledRes.status, 403, "Disabled MCP should return 403");

    // 3. Log in to Web UI
    const loginRes = await fetch(`${baseUrl}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: webPassword }),
    });
    assert.equal(loginRes.status, 200, "Web login failed");
    const cookieHeader = loginRes.headers.get("set-cookie")?.split(";")[0] || "";
    assert.ok(cookieHeader.includes("="), "Missing auth cookie");
    const webHeaders = { Cookie: cookieHeader };

    // POST /api/mcp/status with JSON null must return 400 (not 500)
    const nullStatusPost = await fetch(`${baseUrl}/api/mcp/status`, {
      method: "POST",
      headers: { ...webHeaders, "Content-Type": "application/json" },
      body: "null",
    });
    assert.equal(nullStatusPost.status, 400, "JSON null to /api/mcp/status must return 400");

    // 4. Enable MCP via PUT /api/settings (auto-generates strong Bearer token)
    const enableRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { ...webHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: { apiKey: "sk-super-secret-ai-key-9999" },
        mcp: { enabled: true, allowWrites: true },
      }),
    });
    assert.equal(enableRes.status, 200);
    const enableData = await enableRes.json();
    assert.equal(enableData.mcp.enabled, true);
    assert.equal(enableData.mcp.hasToken, true);
    assert.equal(enableData.mcp.allowWrites, true);
    assert.ok(
      enableData.mcp.tokenPreview.includes("••••"),
      "Settings API must only expose masked token preview"
    );

    // Reveal token via authenticated /api/mcp/status?reveal=1
    const statusRes = await fetch(`${baseUrl}/api/mcp/status?reveal=1`, {
      headers: webHeaders,
    });
    assert.equal(statusRes.status, 200);
    const statusData = await statusRes.json();
    const mcpToken = statusData.token;
    assert.ok(
      typeof mcpToken === "string" && mcpToken.startsWith("inkleaf_mcp_") && mcpToken.length >= 40,
      "Generated MCP token should have strong format"
    );

    // 5. Auth, Origin, Protocol Header & DoS security checks on /api/mcp
    const cookieOnlyAuth = await mcpCall(null, "ping", {}, webHeaders);
    assert.equal(cookieOnlyAuth.status, 401, "Web cookie alone must NOT authenticate /api/mcp");
    assert.ok(
      cookieOnlyAuth.headers.get("www-authenticate")?.includes("Bearer"),
      "401 should include WWW-Authenticate: Bearer"
    );

    const wrongAuth = await mcpCall("inkleaf_mcp_wrong_token_00000000", "ping");
    assert.equal(wrongAuth.status, 401, "Invalid Bearer token must return 401");

    const evilOrigin = await mcpCall(mcpToken, "ping", {}, { Origin: "https://evil.example" });
    assert.equal(evilOrigin.status, 403, "Cross-origin browser request must be rejected with 403");

    const spoofedXfh = await mcpCall(
      mcpToken,
      "ping",
      {},
      { Origin: "https://evil.example", "X-Forwarded-Host": "evil.example" }
    );
    assert.equal(spoofedXfh.status, 403, "Spoofed X-Forwarded-Host must NOT bypass Origin check");

    const nullOrigin = await mcpCall(mcpToken, "ping", {}, { Origin: "null" });
    assert.equal(nullOrigin.status, 403, "Origin: null must be rejected with 403");

    const badProtoHeader = await mcpCall(
      mcpToken,
      "ping",
      {},
      { "MCP-Protocol-Version": "1999-01-01" }
    );
    assert.equal(badProtoHeader.status, 400, "Unsupported MCP-Protocol-Version header must return 400");

    const oversizedBody = await mcpRaw(mcpToken, JSON.stringify({ pad: "x".repeat(600 * 1024) }));
    assert.equal(oversizedBody.status, 413, "Payload > 512KB must return 413");

    const invalidJson = await mcpRaw(mcpToken, "{not valid json");
    assert.equal(invalidJson.status, 400);
    assert.equal(invalidJson.json.error.code, -32700);

    const getRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "GET",
      headers: { Authorization: `Bearer ${mcpToken}` },
    });
    assert.equal(getRes.status, 405, "GET /api/mcp should return 405");

    const delRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${mcpToken}` },
    });
    assert.equal(delRes.status, 204, "DELETE /api/mcp should return 204");

    // 6. Protocol compliance: version negotiation, id validation, params validation, batch & client responses
    const init2024 = await mcpCall(mcpToken, "initialize", {
      protocolVersion: "2024-11-05",
      clientInfo: { name: "verify-mcp", version: "1.0.0" },
      capabilities: {},
    });
    assert.equal(init2024.status, 200);
    assert.equal(init2024.json.result.protocolVersion, "2024-11-05");
    assert.equal(init2024.headers.get("mcp-protocol-version"), "2024-11-05");

    const init2025 = await mcpCall(mcpToken, "initialize", {
      protocolVersion: "2025-03-26",
      clientInfo: { name: "verify-mcp", version: "1.0.0" },
      capabilities: {},
    });
    assert.equal(init2025.status, 200);
    assert.equal(init2025.json.result.protocolVersion, "2025-03-26");
    assert.equal(init2025.headers.get("mcp-protocol-version"), "2025-03-26");

    const nullIdReq = await mcpRaw(mcpToken, { jsonrpc: "2.0", id: null, method: "ping" });
    assert.equal(nullIdReq.status, 400, "Request with id: null must return 400 (-32600)");
    assert.equal(nullIdReq.json.error.code, -32600);

    const boolIdReq = await mcpRaw(mcpToken, { jsonrpc: "2.0", id: true, method: "ping" });
    assert.equal(boolIdReq.status, 400);
    assert.equal(boolIdReq.json.error.code, -32600);

    const badParamsReq = await mcpRaw(mcpToken, {
      jsonrpc: "2.0",
      id: "bad-p",
      method: "ping",
      params: "not-an-object",
    });
    assert.equal(badParamsReq.json.error.code, -32602);

    const badArgsReq = await mcpCall(tokenOr(mcpToken), "tools/call", {
      name: "health",
      arguments: ["not", "an", "object"],
    });
    assert.equal(badArgsReq.json.error.code, -32602);

    const unknownMethod = await mcpCall(mcpToken, "unknown/method");
    assert.equal(unknownMethod.json.error.code, -32601);

    const unknownRes = await mcpCall(mcpToken, "resources/read", {
      uri: "inkleaf://does-not-exist",
    });
    assert.equal(unknownRes.json.error.code, -32002);

    const notifRes = await mcpRaw(mcpToken, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    assert.equal(notifRes.status, 202, "JSON-RPC notification should return 202");

    const clientResp = await mcpRaw(mcpToken, {
      jsonrpc: "2.0",
      id: "client-1",
      result: {},
    });
    assert.equal(clientResp.status, 202, "Client JSON-RPC response should return 202");

    const emptyBatch = await mcpRaw(mcpToken, []);
    assert.equal(emptyBatch.status, 400);

    const tooLargeBatch = await mcpRaw(
      mcpToken,
      Array.from({ length: 21 }, (_, i) => ({
        jsonrpc: "2.0",
        id: i + 1,
        method: "ping",
      }))
    );
    assert.equal(tooLargeBatch.status, 400, "Batch > 20 must return 400");

    const tooHeavyBatch = await mcpRaw(
      mcpToken,
      Array.from({ length: 3 }, (_, i) => ({
        jsonrpc: "2.0",
        id: `h-${i}`,
        method: "tools/call",
        params: { name: "search_book_content", arguments: { query: "test" } },
      }))
    );
    assert.equal(tooHeavyBatch.status, 400, "Batch with >2 heavy content searches must return 400");

    const notifOnlyBatch = await mcpRaw(mcpToken, [
      { jsonrpc: "2.0", method: "notifications/initialized" },
    ]);
    assert.equal(notifOnlyBatch.status, 202, "Notification-only batch should return 202");

    const batchRes = await mcpRaw(mcpToken, [
      { jsonrpc: "2.0", id: "b1", method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: "b2", method: "resources/list" },
    ]);
    assert.equal(batchRes.status, 200);
    assert.equal(batchRes.json.length, 2, "Batch response should omit notification");
    assert.equal(batchRes.json[0].id, "b1");
    assert.equal(batchRes.json[1].id, "b2");
    assert.ok(batchRes.json[1].result.resources.length >= 6);

    const toolsListRes = await mcpCall(mcpToken, "tools/list");
    assert.equal(toolsListRes.status, 200);
    const toolNames = new Set(toolsListRes.json.result.tools.map((t) => t.name));
    for (const required of [
      "health",
      "library_stats",
      "list_books",
      "get_book",
      "get_book_toc",
      "get_book_content",
      "search_book_content",
      "get_reading_recap",
      "update_book_metadata",
      "confirm_write",
      "apply_write",
      "cancel_write",
      "list_audit_logs",
    ]) {
      assert.ok(toolNames.has(required), `Missing tool ${required}`);
    }

    const tmplRes = await mcpCall(mcpToken, "resources/templates/list");
    assert.equal(tmplRes.status, 200);
    assert.ok(tmplRes.json.result.resourceTemplates.length >= 4);

    // 7. Upload real EPUB and PDF books via Web API
    const epubBuf = await buildSampleEpub();
    const epubForm = new FormData();
    epubForm.append("file", new Blob([epubBuf], { type: "application/epub+zip" }), "sample.epub");
    const epubUpload = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      headers: webHeaders,
      body: epubForm,
    });
    assert.equal(epubUpload.status, 201, "EPUB upload failed");
    const epubBook = (await epubUpload.json()).book;

    const pdfBuf = buildMinimalPdf("Hello MCP PDF Reader World");
    const pdfForm = new FormData();
    pdfForm.append("file", new Blob([pdfBuf], { type: "application/pdf" }), "sample.pdf");
    const pdfUpload = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      headers: webHeaders,
      body: pdfForm,
    });
    assert.equal(pdfUpload.status, 201, "PDF upload failed");
    const pdfBook = (await pdfUpload.json()).book;

    // 8. Test read tools, bounds checks & secret non-leakage
    const health = await callTool(mcpToken, "health");
    assert.equal(health.isError, false);
    assert.equal(health.data.books_count, 2);

    const stats = await callTool(mcpToken, "library_stats");
    assert.equal(stats.isError, false);
    assert.equal(stats.data.total_books, 2);
    assert.equal(stats.data.by_format.epub, 1);
    assert.equal(stats.data.by_format.pdf, 1);

    const listed = await callTool(mcpToken, "list_books", { query: "墨笺测试" });
    assert.equal(listed.data.total, 1);
    assert.equal(listed.data.books[0].id, epubBook.id);
    assert.equal(listed.data.books[0].reader_url, `/read/${epubBook.id}`);
    assert.equal(listed.data.books[0].file_path, undefined, "file_path must never be exposed via MCP");

    const epubToc = await callTool(mcpToken, "get_book_toc", { book_id: epubBook.id });
    assert.equal(epubToc.data.total_chapters, 3);
    assert.equal(epubToc.data.chapters[0].title, "第一章 雾港来信");

    const epubContent = await callTool(mcpToken, "get_book_content", {
      book_id: epubBook.id,
      start_chapter: 0,
      end_chapter: 0,
    });
    assert.ok(epubContent.data.chapters[0].text.includes("松涛七号"));

    const pdfToc = await callTool(mcpToken, "get_book_toc", { book_id: pdfBook.id });
    assert.equal(pdfToc.data.format, "pdf");
    assert.equal(pdfToc.data.total_pages, 1);

    const pdfContent = await callTool(mcpToken, "get_book_content", {
      book_id: pdfBook.id,
      start_page: 1,
      end_page: 1,
    });
    assert.ok(pdfContent.data.pages[0].text.includes("Hello MCP PDF"));

    const pdfOob = await callTool(mcpToken, "get_book_content", {
      book_id: pdfBook.id,
      start_page: 99,
      end_page: 100,
    });
    assert.equal(pdfOob.isError, true, "Out-of-range PDF start_page must return tool error");

    const crossSearch = await callTool(mcpToken, "search_book_content", {
      query: "松涛七号",
    });
    assert.ok(crossSearch.data.total_matches >= 1);
    assert.equal(crossSearch.data.matches[0].book_id, epubBook.id);

    // 9. Test spoiler-free get_reading_recap (progress at chapter 0 must NOT leak chapter 3 secret)
    const recap = await callTool(mcpToken, "get_reading_recap", {
      book_id: epubBook.id,
      query: "北辰钥匙 松涛七号",
    });
    assert.equal(recap.isError, false);
    assert.equal(recap.data.spoiler_free, true);
    const recapText = JSON.stringify(recap.data);
    assert.ok(recapText.includes("松涛七号"), "Recap should include read chapter content");
    assert.ok(
      !recapText.includes("北辰钥匙"),
      "Spoiler-free recap must NOT leak unread Chapter 3 content!"
    );

    // 10. Test inkleaf:// resources & URI templates
    const resStats = await mcpCall(mcpToken, "resources/read", {
      uri: "inkleaf://library/stats",
    });
    assert.equal(resStats.status, 200);
    const resStatsPayload = JSON.parse(resStats.json.result.contents[0].text);
    assert.equal(resStatsPayload.total_books, 2);

    const resBook = await mcpCall(mcpToken, "resources/read", {
      uri: `inkleaf://books/${epubBook.id}`,
    });
    assert.equal(resBook.status, 200);
    const resBookPayload = JSON.parse(resBook.json.result.contents[0].text);
    assert.equal(resBookPayload.book.title, "墨笺测试小说");
    const serializedBookRes = JSON.stringify(resBookPayload);
    assert.ok(!serializedBookRes.includes("sk-super-secret"), "Must never leak AI key");
    assert.ok(!serializedBookRes.includes(webPassword), "Must never leak Web password");
    assert.ok(!serializedBookRes.includes(mcpToken), "Must never leak MCP token");

    const resToc = await mcpCall(mcpToken, "resources/read", {
      uri: `inkleaf://books/${epubBook.id}/toc`,
    });
    assert.equal(resToc.status, 200);
    assert.equal(JSON.parse(resToc.json.result.contents[0].text).total_chapters, 3);

    // 11. Strict validation guards on write planners (no silent shelf wipes / silent coercions)
    const badShelfMeta = await callTool(mcpToken, "update_book_metadata", {
      book_id: epubBook.id,
      shelf_ids: ["nonexistent-shelf-id"],
    });
    assert.equal(badShelfMeta.isError, true, "Invalid shelf_ids must be rejected at plan time");

    const emptyTitleMeta = await callTool(mcpToken, "update_book_metadata", {
      book_id: epubBook.id,
      title: "   ",
      author: "Valid",
    });
    assert.equal(emptyTitleMeta.isError, true, "Empty title must be rejected even with other valid fields");

    const badStatusMeta = await callTool(mcpToken, "update_book_metadata", {
      book_id: epubBook.id,
      reading_status: "invalid_status",
    });
    assert.equal(badStatusMeta.isError, true, "Invalid reading_status must be rejected");

    const badMoveBook = await callTool(mcpToken, "move_books_to_shelf", {
      book_ids: ["missing-book-id"],
      set_shelf_ids: [],
    });
    assert.equal(badMoveBook.isError, true, "Invalid book_ids must be rejected");

    const badColorHl = await callTool(mcpToken, "create_highlight", {
      book_id: epubBook.id,
      text: "测试摘录",
      color: "purple",
    });
    assert.equal(badColorHl.isError, true, "Invalid highlight color must be rejected");

    const badPct = await callTool(mcpToken, "update_reading_progress", {
      book_id: epubBook.id,
      percentage: 150,
    });
    assert.equal(badPct.isError, true, "Out-of-range percentage must be rejected");

    // 12. Two-phase write enforcement: apply_write BEFORE confirm_write must fail!
    const metaPlan = await callTool(mcpToken, "update_book_metadata", {
      book_id: epubBook.id,
      series: "雾港三部曲",
      series_index: 1,
      tags: ["悬疑", "MCP测试"],
    });
    assert.equal(metaPlan.isError, false);
    const metaPlanId = metaPlan.data.plan_id;

    const prematureApply = await callTool(mcpToken, "apply_write", {
      plan_id: metaPlanId,
    });
    assert.equal(
      prematureApply.isError,
      true,
      "apply_write before confirm_write must be rejected"
    );

    // Confirm -> Apply -> Replay protection
    const confirmedMeta = await callTool(mcpToken, "confirm_write", {
      plan_id: metaPlanId,
    });
    assert.equal(confirmedMeta.isError, false);
    assert.equal(confirmedMeta.data.status, "confirmed");

    const appliedMeta = await callTool(mcpToken, "apply_write", {
      plan_id: metaPlanId,
    });
    assert.equal(appliedMeta.isError, false);
    assert.equal(appliedMeta.data.result.book.series, "雾港三部曲");
    assert.deepEqual(appliedMeta.data.result.book.tags.sort(), ["MCP测试", "悬疑"].sort());

    const replayApply = await callTool(mcpToken, "apply_write", {
      plan_id: metaPlanId,
    });
    assert.equal(replayApply.isError, true, "Replaying an applied write plan must fail");

    // 13. Shelf, duplicate shelf guard, highlight, bookmark, progress, vocabulary & cancel_write
    const shelfRes = await planConfirmApply(mcpToken, "create_shelf", {
      name: "AI 精选书架",
      description: "由 MCP 创建",
    });
    const shelfId = shelfRes.applied.result.shelf.id;

    const dupShelf = await callTool(mcpToken, "create_shelf", {
      name: "ai 精选书架",
    });
    assert.equal(dupShelf.isError, true, "Duplicate shelf name (case-insensitive) must be rejected at plan time");

    const conflictingMove = await callTool(mcpToken, "move_books_to_shelf", {
      book_ids: [epubBook.id],
      set_shelf_ids: [shelfId],
      add_shelf_ids: [shelfId],
    });
    assert.equal(conflictingMove.isError, true, "Conflicting set_shelf_ids + add_shelf_ids must fail");

    await planConfirmApply(mcpToken, "move_books_to_shelf", {
      book_ids: [epubBook.id],
      add_shelf_ids: [shelfId],
    });

    const hlRes = await planConfirmApply(mcpToken, "create_highlight", {
      book_id: epubBook.id,
      text: "三年前的午夜钟声曾让整座港口的时间暂停",
      note: "重要伏笔",
      color: "blue",
      chapter_title: "第一章 雾港来信",
    });
    const hlId = hlRes.applied.result.highlight.id;

    await planConfirmApply(mcpToken, "update_highlight", {
      highlight_id: hlId,
      note: "已确认的核心伏笔",
      color: "green",
    });

    const bmRes = await planConfirmApply(mcpToken, "create_bookmark", {
      book_id: epubBook.id,
      label: "雾港码头初遇",
      percentage: 15,
    });
    assert.ok(bmRes.applied.result.bookmark.id);

    await planConfirmApply(mcpToken, "update_reading_progress", {
      book_id: epubBook.id,
      percentage: 42.5,
      chapter_title: "第二章 北站档案",
      spine_index: 1,
    });

    await planConfirmApply(mcpToken, "save_vocabulary", {
      term: "ephemeral",
      book_id: epubBook.id,
      meaning: "短暂的，转瞬即逝的",
      context: "An ephemeral bell rang over the misty harbor.",
    });

    // Verify reads reflect applied writes
    const hlList = await callTool(mcpToken, "list_highlights", {
      book_id: epubBook.id,
      query: "核心伏笔",
    });
    assert.equal(hlList.data.total, 1);
    assert.equal(hlList.data.highlights[0].color, "green");

    const vocabList = await callTool(mcpToken, "list_vocabulary", {
      query: "ephemeral",
    });
    assert.equal(vocabList.data.total, 1);

    const prog = await callTool(mcpToken, "get_reading_progress", {
      book_id: epubBook.id,
    });
    assert.equal(prog.data.progress.percentage, 42.5);

    // Test cancel_write via MCP tool AND via Web /api/mcp/status cancel_plan
    const cancelPlan1 = await callTool(mcpToken, "delete_book", {
      book_id: epubBook.id,
    });
    assert.equal(cancelPlan1.isError, false);
    const cancelled1 = await callTool(mcpToken, "cancel_write", {
      plan_id: cancelPlan1.data.plan_id,
    });
    assert.equal(cancelled1.isError, false);
    assert.equal(cancelled1.data.status, "cancelled");

    const cancelPlan2 = await callTool(mcpToken, "delete_book", {
      book_id: epubBook.id,
    });
    const webCancelRes = await fetch(`${baseUrl}/api/mcp/status`, {
      method: "POST",
      headers: { ...webHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "cancel_plan", planId: cancelPlan2.data.plan_id }),
    });
    assert.equal(webCancelRes.status, 200, "Web UI cancel_plan must succeed");

    // Test real delete_book on pdfBook (including disk file removal)
    const pdfDiskPath = path.join(dataDir, "books", path.basename(pdfBook.file_path));
    assert.ok(fs.existsSync(pdfDiskPath), "PDF file should exist before delete_book");
    await planConfirmApply(mcpToken, "delete_book", { book_id: pdfBook.id });
    assert.ok(!fs.existsSync(pdfDiskPath), "PDF disk file must be cleaned up after delete_book");

    // Verify audit logs contain our operations
    const audits = await callTool(mcpToken, "list_audit_logs", { limit: 30 });
    assert.equal(audits.isError, false);
    const auditActions = audits.data.logs.map((l) => `${l.action}:${l.status}`);
    assert.ok(auditActions.includes("update_book_metadata:applied"));
    assert.ok(auditActions.includes("delete_book:cancelled"));
    assert.ok(auditActions.includes("delete_book:applied"));

    // 14. Test read-only mode blocks planners AND confirm/apply/cancel on already-planned writes
    const pendingBeforeRo = await callTool(mcpToken, "create_shelf", {
      name: "只读前计划",
    });
    assert.equal(pendingBeforeRo.isError, false);

    const roRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { ...webHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ mcp: { allowWrites: false } }),
    });
    assert.equal(roRes.status, 200);

    const roWrite = await callTool(mcpToken, "create_shelf", { name: "不应创建" });
    assert.equal(roWrite.isError, true, "Write tool must fail when allowWrites=false");
    const roConfirm = await callTool(mcpToken, "confirm_write", {
      plan_id: pendingBeforeRo.data.plan_id,
    });
    assert.equal(roConfirm.isError, true, "confirm_write must fail when allowWrites=false");
    const roCancel = await callTool(mcpToken, "cancel_write", {
      plan_id: pendingBeforeRo.data.plan_id,
    });
    assert.equal(roCancel.isError, true, "cancel_write must fail when allowWrites=false");

    // 15. Test Settings JSON & Full-Library ZIP backup redaction of MCP token
    const backupRedactedRes = await fetch(`${baseUrl}/api/backup/settings`, {
      headers: webHeaders,
    });
    assert.equal(backupRedactedRes.status, 200);
    const backupRedacted = await backupRedactedRes.json();
    assert.equal(backupRedacted.mcp.enabled, true);
    assert.equal(backupRedacted.mcp.allowWrites, false);
    assert.equal(backupRedacted.mcp.token, "", "Backup without includeSecrets must redact MCP token");

    const backupWithSecretsRes = await fetch(
      `${baseUrl}/api/backup/settings?includeSecrets=1`,
      { headers: webHeaders }
    );
    assert.equal(backupWithSecretsRes.status, 200);
    const backupWithSecrets = await backupWithSecretsRes.json();
    assert.equal(
      backupWithSecrets.mcp.token,
      mcpToken,
      "Backup with includeSecrets=1 should preserve MCP token"
    );

    const zipRes = await fetch(`${baseUrl}/api/backup/library`, {
      headers: webHeaders,
    });
    assert.equal(zipRes.status, 200);
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    const parsedZip = await JSZip.loadAsync(zipBuf);
    const libJson = JSON.parse(await parsedZip.file("library-data.json").async("string"));
    assert.equal(libJson.settings.mcp.enabled, true);
    assert.equal(libJson.settings.mcp.token, "", "Library ZIP without includeSecrets must redact MCP token");

    // Cross-instance ZIP export (with secrets) + restore into fresh DATA_DIR
    const zipSecretsRes = await fetch(`${baseUrl}/api/backup/library?includeSecrets=1`, {
      headers: webHeaders,
    });
    assert.equal(zipSecretsRes.status, 200);
    const zipSecretsBuf = Buffer.from(await zipSecretsRes.arrayBuffer());

    const restoreDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-mcp-restore-"));
    const restorePort = await getFreePort();
    const restoreBaseUrl = `http://127.0.0.1:${restorePort}`;
    const restoreServer = spawn(
      process.execPath,
      [nextBin, "start", "-H", "127.0.0.1", "-p", String(restorePort)],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          DATA_DIR: restoreDir,
          NODE_ENV: "production",
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    try {
      await waitForServer(`${restoreBaseUrl}/api/auth`);
      const restoreForm = new FormData();
      restoreForm.append(
        "file",
        new Blob([zipSecretsBuf], { type: "application/zip" }),
        "inkleaf-backup.zip"
      );
      const restorePost = await fetch(`${restoreBaseUrl}/api/backup/library`, {
        method: "POST",
        body: restoreForm,
      });
      assert.equal(restorePost.status, 200, "Library ZIP restore into fresh instance failed");

      // Restored instance must immediately accept the restored MCP Bearer token!
      const restoredPing = await fetch(`${restoreBaseUrl}/api/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mcpToken}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "ping" }),
      });
      assert.equal(
        restoredPing.status,
        200,
        "Restored instance should immediately authenticate restored MCP Bearer token"
      );
      const restoredSettings = await (
        await fetch(`${restoreBaseUrl}/api/settings`)
      ).json();
      assert.equal(restoredSettings.mcp.enabled, true);
      assert.equal(restoredSettings.mcp.allowWrites, false);
    } finally {
      restoreServer.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 300));
      fs.rmSync(restoreDir, { recursive: true, force: true });
    }

    // 16. Test Bearer token rotation
    const rotateRes = await fetch(`${baseUrl}/api/mcp/status`, {
      method: "POST",
      headers: { ...webHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "rotate_token" }),
    });
    assert.equal(rotateRes.status, 200);
    const rotatedToken = (await rotateRes.json()).token;
    assert.ok(rotatedToken && rotatedToken !== mcpToken, "Rotated token must differ");

    const oldTokenCall = await mcpCall(mcpToken, "ping");
    assert.equal(oldTokenCall.status, 401, "Old token must immediately return 401 after rotation");

    const newTokenCall = await mcpCall(rotatedToken, "ping");
    assert.equal(newTokenCall.status, 200, "New token must succeed immediately");

    console.log("✅ MCP E2E verification passed (auth/cookie/Origin/XFH/413/batch guards, 2024+2025 protocol compliance, strict write validation, atomic two-phase writes/audit, read-only mode, JSON+ZIP backup redaction & cross-instance restore, token rotation).");
  } catch (err) {
    console.error("❌ MCP verification failed:", err);
    console.error("Server logs:\n", serverLogs);
    process.exitCode = 1;
  } finally {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 400));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

function tokenOr(t) {
  return t;
}

run();
