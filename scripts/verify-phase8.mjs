import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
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

async function buildFourChapterEpub() {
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
      title: "第一章 星海灯塔",
      body: `<p>在雾气弥漫的北境海岸，星海灯塔守望者林默每天清晨都会校准棱镜。他与年轻的制图师苏青是多年的挚友。</p>
<p>林默在灯塔地窖里藏着一本航海日志，里面记录了潮汐共振仪的构造原理与星历纪年的起源。</p>`,
    },
    {
      id: "ch2",
      href: "ch2.xhtml",
      title: "第二章 青铜罗盘",
      body: `<p>苏青带着祖传的青铜罗盘登上灯塔，罗盘指针在接近潮汐共振仪时开始剧烈偏转。</p>
<p>港务长陈砚怀疑林默隐瞒了旧港沉船的真相，两人因此爆发了激烈争执。</p>`,
    },
    {
      id: "ch3",
      href: "ch3.xhtml",
      title: "第三章 雾海远航",
      body: `<p>众人乘风破浪驶向未知群岛，风暴中罗盘指向了一座沉睡的古代观测站。</p>`,
    },
    {
      id: "ch4",
      href: "ch4.xhtml",
      title: "第四章 终局真相",
      body: `<p>终极剧透密匙XYZ999终于揭晓：原来港务长陈砚正是当年沉船的幕后真凶，他在结尾背叛了所有人。</p>`,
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
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>星海灯塔纪事</dc:title>
    <dc:creator>林舟</dc:creator>
    <dc:language>zh</dc:language>
    <dc:identifier id="uid">urn:uuid:phase8-test-book</dc:identifier>
  </metadata>
  <manifest>
    ${chapters
      .map(
        (c) =>
          `<item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml"/>`
      )
      .join("\n    ")}
  </manifest>
  <spine>
    ${chapters.map((c) => `<itemref idref="${c.id}"/>`).join("\n    ")}
  </spine>
</package>`
  );

  return zip.generateAsync({ type: "nodebuffer" });
}

async function consumeSseResponse(res) {
  assert.equal(res.status, 200, `Expected 200 SSE response, got ${res.status}`);
  const text = await res.text();
  let fullDelta = "";
  let meta = null;
  let error = null;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") continue;
    const json = JSON.parse(payload);
    if (json.delta) fullDelta += json.delta;
    if (json.meta) meta = json.meta;
    if (json.error) error = json.error;
  }
  return { fullDelta, meta, error };
}

async function main() {
  const port = await getFreePort();
  const mockAiPort = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-phase8-"));
  const baseUrl = `http://127.0.0.1:${port}`;
  const mockAiUrl = `http://127.0.0.1:${mockAiPort}/v1`;

  // Local mock OpenAI-compatible server that captures prompts & tests both exact usage and fallback estimation
  const capturedCalls = [];
  const mockAiServer = http.createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      capturedCalls.push({
        model: body.model,
        auth: req.headers.authorization || "",
        stream: Boolean(body.stream),
        hasStreamOptions: Boolean(body.stream_options),
        messages: body.messages,
      });

      // Simulate an older proxy rejecting stream_options on model "legacy-no-usage"
      if (body.model === "legacy-no-usage" && body.stream_options) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unknown field: stream_options" }));
        return;
      }

      if (!body.stream) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: `OK:${body.model}` } }],
          })
        );
        return;
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      });

      const replyText =
        body.model === "legacy-no-usage"
          ? "这是估算 Token 模型的回答，引用了青铜罗盘 [S1]。"
          : "根据原文记载，林默是星海灯塔守望者，与苏青是挚友 [S1]，而青铜罗盘在接近潮汐共振仪时发生偏转 [S2]。";

      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: replyText.slice(0, 18) } }],
        })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: replyText.slice(18) } }],
        })}\n\n`
      );

      if (body.model !== "legacy-no-usage") {
        res.write(
          `data: ${JSON.stringify({
            choices: [],
            usage: {
              prompt_tokens: 320,
              completion_tokens: 95,
              total_tokens: 415,
            },
          })}\n\n`
        );
      }

      res.write(`data: [DONE]\n\n`);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockAiServer.listen(mockAiPort, "127.0.0.1", resolve));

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
    console.log("Phase 8 verification server ready on", baseUrl);

    // Upload 4-chapter EPUB
    const epubBuf = await buildFourChapterEpub();
    const fd = new FormData();
    fd.append(
      "file",
      new Blob([epubBuf], { type: "application/epub+zip" }),
      "starlight.epub"
    );
    const upRes = await fetch(`${baseUrl}/api/books`, { method: "POST", body: fd });
    assert.equal(upRes.status, 201);
    const upData = await upRes.json();
    const bookId = upData.book.id;

    // ─── 1. Multi-model AI profiles configuration, masking, switching & testing ───
    const saveAiRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          activeProfileId: "fast-exact",
          systemPrompt: "你是墨笺测试伴读助手。",
          profiles: [
            {
              id: "fast-exact",
              name: "主力模型",
              baseUrl: mockAiUrl,
              apiKey: "sk-fast-1234567890",
              model: "gpt-4o-mini-mock",
            },
            {
              id: "legacy-est",
              name: "兼容模型",
              baseUrl: mockAiUrl,
              apiKey: "sk-legacy-0987654321",
              model: "legacy-no-usage",
            },
          ],
        },
      }),
    });
    assert.equal(saveAiRes.status, 200);
    const savedSettings = await saveAiRes.json();
    assert.equal(savedSettings.ai.profiles.length, 2);
    assert.equal(savedSettings.ai.activeProfileId, "fast-exact");
    assert.equal(savedSettings.ai.model, "gpt-4o-mini-mock");
    assert.equal(savedSettings.ai.profiles[0].hasApiKey, true);
    assert.equal(savedSettings.ai.profiles[0].apiKeyPreview.includes("sk-f"), true);
    assert.equal("apiKey" in savedSettings.ai.profiles[0], false);

    // Test second profile by profileId using its stored key
    const testRes = await fetch(`${baseUrl}/api/ai/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profileId: "legacy-est" }),
    });
    assert.equal(testRes.status, 200);
    const testData = await testRes.json();
    assert.equal(testData.ok, true);
    assert.equal(testData.reply, "OK:legacy-no-usage");
    console.log("  PASS 1/6: Multi-model profiles save, masking, switching & per-profile test verified");

    // ─── 2. Spoiler-free whole-book retrieval + clickable paragraph citations ───
    const spoilerFreeRes = await fetch(`${baseUrl}/api/ai/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId,
        mode: "chat",
        question: "星海灯塔守望者是谁？终极剧透密匙XYZ999是什么？",
        chapterTitle: "第二章 青铜罗盘",
        spineIndex: 1, // Reader has only read Ch 1 (0) and Ch 2 (1)
        scope: "book",
        spoilerFree: true,
      }),
    });
    const sfOut = await consumeSseResponse(spoilerFreeRes);
    assert.equal(sfOut.error, null);
    assert.ok(sfOut.meta, "Expected SSE metadata payload");
    assert.equal(sfOut.meta.model, "gpt-4o-mini-mock");
    assert.equal(sfOut.meta.usage.total_tokens, 415);
    assert.equal(sfOut.meta.usage.estimated, false);
    assert.equal(sfOut.meta.citations.length >= 1, true);
    // Citations must have real ReadingAnchor targeting chapter <= 1
    for (const c of sfOut.meta.citations) {
      assert.equal(c.chapterIndex <= 1, true, "Citation leaked unread chapter!");
      assert.equal(c.anchor.version, 1);
      assert.equal(typeof c.anchor.textQuote?.exact, "string");
      assert.equal(c.anchor.textQuote.exact.length > 5, true);
    }
    const lastChatCall = capturedCalls[capturedCalls.length - 1];
    const promptSent = lastChatCall.messages.map((m) => m.content).join("\n");
    assert.equal(
      promptSent.includes("星海灯塔守望者林默"),
      true,
      "Expected Ch 1 passage to be retrieved"
    );
    assert.equal(
      promptSent.includes("幕后真凶"),
      false,
      "Spoiler-free mode MUST NOT leak Chapter 4 content into LLM prompt!"
    );

    // When spoilerFree is explicitly disabled, Chapter 4 IS retrievable
    const unrestrictedRes = await fetch(`${baseUrl}/api/ai/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId,
        sessionId: sfOut.meta.sessionId,
        mode: "chat",
        question: "终极剧透密匙XYZ999是谁",
        chapterTitle: "第二章 青铜罗盘",
        spineIndex: 1,
        scope: "book",
        spoilerFree: false,
      }),
    });
    await consumeSseResponse(unrestrictedRes);
    const unrestrictedPrompt = capturedCalls[capturedCalls.length - 1].messages
      .map((m) => m.content)
      .join("\n");
    assert.equal(
      unrestrictedPrompt.includes("幕后真凶"),
      true,
      "Unrestricted book search should retrieve Chapter 4"
    );
    console.log("  PASS 2/6: Whole-book semantic retrieval, strict spoiler-free boundary & clickable citations verified");

    // ─── 3. Study modes: characters, quiz, glossary ───
    for (const studyMode of ["characters", "quiz", "glossary"]) {
      const sRes = await fetch(`${baseUrl}/api/ai/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bookId,
          sessionId: sfOut.meta.sessionId,
          mode: studyMode,
          chapterTitle: "第二章 青铜罗盘",
          spineIndex: 1,
          spoilerFree: true,
        }),
      });
      const out = await consumeSseResponse(sRes);
      assert.equal(out.error, null, `Study mode ${studyMode} should succeed`);
      assert.equal(out.meta.citations.length >= 1, true);
      const sent = capturedCalls[capturedCalls.length - 1].messages
        .map((m) => m.content)
        .join("\n");
      assert.equal(
        sent.includes("幕后真凶"),
        false,
        `Study mode ${studyMode} must respect spoiler-free cutoff`
      );
    }
    console.log("  PASS 3/6: Study modes (characters, quiz, glossary) with spoiler-free citations verified");

    // ─── 4. Sessions creation, isolation, rename, archive & stream_options fallback ───
    const session1Id = sfOut.meta.sessionId;
    const newSessRes = await fetch(`${baseUrl}/api/ai/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookId, title: "二刷精读笔记" }),
    });
    assert.equal(newSessRes.status, 201);
    const newSessData = await newSessRes.json();
    const session2Id = newSessData.session.id;

    // Send a message to session 2 using the legacy-est profile (tests stream_options retry + estimated tokens)
    const legacyRes = await fetch(`${baseUrl}/api/ai/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId,
        sessionId: session2Id,
        profileId: "legacy-est",
        mode: "chat",
        question: "青铜罗盘发生了什么？",
        chapterTitle: "第二章 青铜罗盘",
        spineIndex: 1,
        scope: "book",
        spoilerFree: true,
      }),
    });
    const legacyOut = await consumeSseResponse(legacyRes);
    assert.equal(legacyOut.error, null);
    assert.equal(legacyOut.meta.model, "legacy-no-usage");
    assert.equal(legacyOut.meta.usage.estimated, true);
    assert.equal(legacyOut.meta.usage.total_tokens > 0, true);

    // Verify session isolation
    const msgS2Res = await fetch(
      `${baseUrl}/api/ai/messages?bookId=${encodeURIComponent(bookId)}&sessionId=${encodeURIComponent(session2Id)}`
    );
    const msgS2Data = await msgS2Res.json();
    assert.equal(msgS2Data.messages.length, 2, "Session 2 should have exactly 1 user + 1 assistant message");

    // Archive Session 1 & rename Session 2
    const archRes = await fetch(`${baseUrl}/api/ai/sessions`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: session1Id, archived: true }),
    });
    assert.equal(archRes.status, 200);
    const archData = await archRes.json();
    assert.equal(archData.session.archived, true);

    const activeOnlyRes = await fetch(
      `${baseUrl}/api/ai/sessions?bookId=${encodeURIComponent(bookId)}&includeArchived=0`
    );
    const activeOnly = await activeOnlyRes.json();
    assert.equal(
      activeOnly.sessions.some((s) => s.id === session1Id),
      false,
      "Archived session must be excluded when includeArchived=0"
    );
    assert.equal(
      activeOnly.sessions.some((s) => s.id === session2Id),
      true
    );
    console.log("  PASS 4/6: Sessions isolation, archiving & legacy stream_options fallback verified");

    // ─── 5. Token usage aggregation across models ───
    const usageRes = await fetch(
      `${baseUrl}/api/ai/sessions?bookId=${encodeURIComponent(bookId)}`
    );
    const usageData = await usageRes.json();
    assert.equal(usageData.usage.message_count, 6); // 5 calls on fast-exact + 1 on legacy-est
    assert.equal(usageData.usage.total_tokens > 415 * 5, true);
    assert.equal(usageData.usage.by_model.length, 2);
    assert.equal(
      usageData.usage.by_model.some((m) => m.model === "gpt-4o-mini-mock"),
      true
    );
    assert.equal(
      usageData.usage.by_model.some((m) => m.model === "legacy-no-usage"),
      true
    );
    console.log("  PASS 5/6: Exact + estimated Token usage aggregation by book & model verified");

    // ─── 6. Conversation export (Markdown & JSON) ───
    const mdRes = await fetch(
      `${baseUrl}/api/ai/export?bookId=${encodeURIComponent(bookId)}&sessionId=${encodeURIComponent(session1Id)}&format=md`
    );
    assert.equal(mdRes.status, 200);
    assert.equal(
      (mdRes.headers.get("content-disposition") || "").includes("attachment;"),
      true
    );
    const mdText = await mdRes.text();
    assert.equal(mdText.includes("星海灯塔纪事"), true);
    assert.equal(mdText.includes("原文出处"), true);
    assert.equal(mdText.includes("gpt-4o-mini-mock"), true);

    const jsonRes = await fetch(
      `${baseUrl}/api/ai/export?bookId=${encodeURIComponent(bookId)}&sessionId=${encodeURIComponent(session2Id)}&format=json`
    );
    assert.equal(jsonRes.status, 200);
    const jsonExport = await jsonRes.json();
    assert.equal(jsonExport.book.title, "星海灯塔纪事");
    assert.equal(jsonExport.session.id, session2Id);
    assert.equal(jsonExport.messages.length, 2);
    assert.equal(jsonExport.messages[1].citations.length >= 1, true);
    console.log("  PASS 6/6: AI conversation Markdown & JSON export with citations verified");

    console.log("\nAll 6 Phase 8 verification checks passed!");
  } finally {
    mockAiServer.close();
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
  console.error("Phase 8 verification failed:", err);
  process.exit(1);
});
