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

async function buildPhase13Epub() {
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
      p1: "雾港清晨的钟声响起，林晚在旧码头收到了一封没有署名的信。信纸上只有一行褪色的墨迹，写着潮汐表与月相之间的秘密约定，信封背面还粘着一小片干枯的松针，显得格外神秘。他把信封凑近窗边观察，才发现纸角压着一枚极小的铜质邮戳，图案像是某种古老的星图，指引着港口外无人知晓的航道。",
      p2: "信封里夹着一张蓝色车票，背面写着暗号「松涛七号」。林晚反复确认车票上的日期和座位号，发现正是三年前那班失踪的夜行列车，他顿时感到一阵寒意从指尖蔓延到胸口，决定先去找老站长问个明白。老站长的旧办公室里挂满停摆的挂钟，每一只的指针都停在同一个时刻，仿佛整座港口的时间都被人悄悄凝固了。",
      p3: "林晚把车票藏进外套内袋，决定当晚前往北站。出门前他给远方的妹妹留了一封短信，叮嘱她无论听见什么消息都不要独自回到雾港，也不要打开阁楼里那只上了锁的樟木箱子。海风卷着咸湿的水汽穿过石板街道，远处灯塔的光柱一圈圈扫过云层，像在默默倒数着什么。",
    },
    {
      id: "ch2",
      href: "ch2.xhtml",
      title: "第二章 北站列车",
      p1: "列车上坐着一位戴银边眼镜的老人，他自称是档案馆的守门人。老人从怀里取出一台老式录音机，播放了一段沙沙作响的磁带，里面传来一个年轻女人轻轻哼唱的摇篮曲。林晚注意到老人手腕上有一道陈旧的烫伤疤痕，形状竟与信封上的铜质邮戳一模一样，他不禁屏住了呼吸。",
    },
    {
      id: "ch3",
      href: "ch3.xhtml",
      title: "第三章 最终秘密",
      p1: "终极真相是：守门人其实就是林晚失踪多年的哥哥，而档案馆地下藏着秘密「北辰钥匙」。当年那班夜行列车并没有坠海，而是驶入了一条隐藏在城市地下的废弃隧道。所有关于那场事故的报纸都被档案馆悄悄收回，只留下停摆的挂钟和无尽的雾气，等着有人重新揭开尘封的往事。",
    },
  ];

  for (const ch of chapters) {
    const body = [ch.p1, ch.p2, ch.p3]
      .filter(Boolean)
      .map((p) => `<p>${p}</p>`)
      .join("\n");
    zip.file(
      `OEBPS/${ch.href}`,
      `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>${ch.title}</title></head>
<body><h1>${ch.title}</h1>${body}</body>
</html>`
    );
  }

  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>回声档案馆</dc:title>
    <dc:creator>沈舟</dc:creator>
    <dc:language>zh</dc:language>
    <dc:identifier id="uid">urn:uuid:phase13-test-book</dc:identifier>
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

  return {
    buffer: await zip.generateAsync({ type: "nodebuffer" }),
    texts: {
      p1: chapters[0].p1,
      p2: chapters[0].p2,
      p3: chapters[0].p3,
    },
  };
}

async function consumeSse(res) {
  assert.equal(res.status, 200, `Expected 200 SSE response, got ${res.status}`);
  const raw = await res.text();
  let text = "";
  let meta = null;
  let error = null;
  let sessionId = null;
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (payload === "[DONE]") continue;
    const json = JSON.parse(payload);
    if (typeof json.delta === "string") text += json.delta;
    if (json.meta) meta = json.meta;
    if (json.error) error = json.error;
    if (json.sessionId && !meta) sessionId = json.sessionId;
  }
  return { text, meta, error, sessionId: meta?.sessionId || sessionId };
}

async function main() {
  const port = await getFreePort();
  const mockAiPort = await getFreePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-phase13-"));
  const baseUrl = `http://127.0.0.1:${port}`;
  const mockAiUrl = `http://127.0.0.1:${mockAiPort}/v1`;

  const capturedCalls = [];
  const mockAiServer = http.createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      capturedCalls.push({
        model: body.model,
        max_tokens: body.max_tokens,
        messages: body.messages,
      });

      if (!body.stream) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
        return;
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      });

      const lastUserContent =
        body.messages?.[body.messages.length - 1]?.content || "";
      const replyText = lastUserContent.includes("请将《")
        ? "翻译结果：黄铜怀表在下雨的黎明走得更响。"
        : "这是模拟回答。\n\n## 分析小节\n\n引用说明 [^1]。\n\n```md\n## 代码块内标题\n[^keep] 不变\n```\n\n[^1]: 脚注内容";

      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: replyText.slice(0, 16) } }],
        })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: replyText.slice(16) } }],
        })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({
          choices: [],
          usage: { prompt_tokens: 123, completion_tokens: 45, total_tokens: 168 },
        })}\n\n`
      );
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) =>
    mockAiServer.listen(mockAiPort, "127.0.0.1", resolve)
  );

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
    console.log("Phase 13 verification server ready on", baseUrl);

    const { buffer: epubBuf, texts } = await buildPhase13Epub();
    const fd = new FormData();
    fd.append(
      "file",
      new Blob([epubBuf], { type: "application/epub+zip" }),
      "echo-archive.epub"
    );
    const upRes = await fetch(`${baseUrl}/api/books`, {
      method: "POST",
      body: fd,
    });
    assert.equal(upRes.status, 201);
    const upData = await upRes.json();
    const bookId = upData.book.id;

    // Configure mock AI profile + sentence granularity default
    const saveAiRes = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ai: {
          activeProfileId: "mock",
          systemPrompt: "你是墨笺测试伴读助手。",
          spoilerGranularity: "sentence",
          profiles: [
            {
              id: "mock",
              name: "Mock 模型",
              baseUrl: mockAiUrl,
              apiKey: "sk-phase13-mock",
              model: "phase13-mock",
            },
          ],
        },
      }),
    });
    assert.equal(saveAiRes.status, 200);
    const settingsAfter = await (await fetch(`${baseUrl}/api/settings`)).json();
    assert.equal(settingsAfter.ai.spoilerGranularity, "sentence");

    // ─── 1. Local selection actions stay lean (no book RAG, no session history, capped max_tokens) ───
    for (const [mode, selectedText] of [
      ["translate", "The brass pocket watch ticks louder whenever it rains at dawn."],
      ["explain", "守门人手腕上的烫伤疤痕与铜质邮戳一模一样。"],
      ["simplify", "所有关于那场事故的报纸都被档案馆悄悄收回。"],
    ]) {
      capturedCalls.length = 0;
      const res = await fetch(`${baseUrl}/api/ai/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bookId,
          mode,
          selectedText,
          chapterTitle: "第一章 雾港来信",
          spineIndex: 0,
          scope: "book",
          spoilerFree: true,
          spoilerGranularity: "sentence",
          visibleText: texts.p1,
        }),
      });
      const out = await consumeSse(res);
      assert.equal(out.error, null);
      assert.equal(out.meta.localAction, true, `${mode} flagged as local action`);
      assert.equal(out.meta.coverage, null, `${mode} has no RAG coverage`);
      assert.equal((out.meta.citations || []).length, 0);
      const call = capturedCalls[capturedCalls.length - 1];
      assert.equal(call.messages.length, 2, `${mode} only sends system+user (no history)`);
      assert.equal(call.max_tokens, 1500, `${mode} max_tokens capped`);
      const sent = call.messages.map((m) => m.content).join("\n");
      assert.ok(sent.includes(selectedText), `${mode} prompt contains selection`);
      for (const marker of ["松涛七号", "银边眼镜", "北辰钥匙", "相关原文片段", "[S1]", "检索覆盖说明", "防剧透铁律"]) {
        assert.equal(
          sent.includes(marker),
          false,
          `${mode} prompt must not include RAG marker: ${marker}`
        );
      }
      if (mode === "translate") {
        assert.ok(out.text.includes("翻译结果"), "translate response streamed");
      }
    }
    console.log("  PASS 1/7: Local actions (translate/explain/simplify) are lean without全书 RAG or history");

    // ─── 2. Sentence-level spoiler boundary vs chapter-level vs fallback vs disabled ───
    async function runSummary(extra) {
      capturedCalls.length = 0;
      const res = await fetch(`${baseUrl}/api/ai/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bookId,
          mode: "chapter_summary",
          chapterTitle: "第一章 雾港来信",
          spineIndex: 0,
          scope: "chapter",
          spoilerFree: true,
          ...extra,
        }),
      });
      const out = await consumeSse(res);
      const call = capturedCalls[capturedCalls.length - 1];
      const prompt = call
        ? call.messages.map((m) => m.content).join("\n")
        : "";
      return { out, prompt, call };
    }

    const sentence = await runSummary({
      spoilerGranularity: "sentence",
      visibleText: texts.p1,
    });
    assert.equal(sentence.out.error, null);
    assert.ok(sentence.prompt.includes("旧码头"), "sentence mode includes visible page text");
    assert.ok(sentence.prompt.includes("铜质邮戳"), "sentence mode includes visible page text (2)");
    for (const leaked of ["松涛七号", "樟木箱子", "银边眼镜", "北辰钥匙"]) {
      assert.equal(
        sentence.prompt.includes(leaked),
        false,
        `sentence boundary leaked later text: ${leaked}`
      );
    }
    assert.equal(sentence.out.meta.coverage.boundaryApplied, "sentence");
    assert.ok(sentence.out.meta.readScopeLabel.includes("当前页末句"));
    assert.equal(sentence.out.meta.cached, undefined);

    // Cached identical sentence-level summary keeps coverage in meta
    const sentenceCached = await runSummary({
      spoilerGranularity: "sentence",
      visibleText: texts.p1,
    });
    assert.equal(sentenceCached.out.meta.cached, true, "same boundary hits summary cache");
    assert.equal(
      sentenceCached.out.meta.coverage.boundaryApplied,
      "sentence",
      "cached summary preserves coverage"
    );
    assert.equal(capturedCalls.length, 0, "cache hit did not call upstream");

    // Chapter-level boundary should NOT hit sentence cache and includes the rest of current chapter
    const chapter = await runSummary({
      spoilerGranularity: "chapter",
      visibleText: texts.p1,
    });
    assert.ok(chapter.prompt.includes("松涛七号"), "chapter mode includes P2");
    assert.ok(chapter.prompt.includes("樟木箱子"), "chapter mode includes P3");
    for (const leaked of ["银边眼镜", "北辰钥匙"]) {
      assert.equal(
        chapter.prompt.includes(leaked),
        false,
        `chapter boundary leaked unread chapter: ${leaked}`
      );
    }
    assert.equal(chapter.out.meta.coverage.boundaryApplied, "chapter");

    // Sentence mode without matching visibleText safely falls back to chapter boundary
    const fallback = await runSummary({
      spoilerGranularity: "sentence",
      visibleText: "一段完全不匹配当前章节正文的可见文本XYZ",
    });
    assert.equal(fallback.out.meta.coverage.boundaryApplied, "chapter");
    assert.ok(fallback.prompt.includes("松涛七号"));

    // Disabled spoiler-free allows future chapter content
    capturedCalls.length = 0;
    const unrestrictedRes = await fetch(`${baseUrl}/api/ai/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId,
        mode: "chat",
        question: "北辰钥匙藏在哪里？",
        chapterTitle: "第一章 雾港来信",
        spineIndex: 0,
        scope: "book",
        spoilerFree: false,
      }),
    });
    const unrestricted = await consumeSse(unrestrictedRes);
    const unrestrictedPrompt = capturedCalls[capturedCalls.length - 1]
      .messages.map((m) => m.content)
      .join("\n");
    assert.ok(unrestrictedPrompt.includes("北辰钥匙"), "spoilerFree=false retrieves later chapters");
    assert.equal(unrestricted.meta.coverage.boundaryApplied, "none");
    console.log("  PASS 2/7: Sentence-level boundary, chapter mode, fallback, cache scoping & unrestricted mode");

    // ─── 3. Refusal withholding rule + retrieval coverage in prompt/meta/DB ───
    const sentencePrompt = sentence.prompt;
    assert.ok(
      sentencePrompt.includes("拒答不得否定式泄密") &&
        sentencePrompt.includes("以否定形式") &&
        sentencePrompt.includes("隐藏的后续事实"),
      "prompt contains no-negation-spoiler rule"
    );
    assert.ok(
      sentencePrompt.includes("检索覆盖说明") &&
        sentencePrompt.includes("未被选取的原文片段没有提供给你") &&
        sentencePrompt.includes("不要直接断言全书或已读范围完全没有提及"),
      "prompt contains coverage honesty instruction"
    );
    assert.ok(sentence.out.meta.coverage.summary.includes("检索覆盖："));
    assert.ok(sentence.out.meta.coverage.summary.includes("扫描 "));
    assert.ok(typeof sentence.out.meta.coverage.totalChunks === "number");
    assert.ok(sentence.out.meta.coverage.selectedChunks >= 1);

    // Coverage persisted on assistant message
    const msgRes = await fetch(
      `${baseUrl}/api/ai/messages?bookId=${encodeURIComponent(bookId)}&sessionId=${encodeURIComponent(sentence.out.meta.sessionId)}`
    );
    assert.equal(msgRes.status, 200);
    const msgData = await msgRes.json();
    const savedAssistant = (msgData.messages || []).find(
      (m) => m.id === sentence.out.meta.messageId
    );
    assert.ok(savedAssistant, "assistant message persisted");
    assert.equal(savedAssistant.retrieval_coverage.boundaryApplied, "sentence");
    assert.equal(savedAssistant.retrieval_coverage.summary, sentence.out.meta.coverage.summary);
    console.log("  PASS 3/7: Withholding anti-spoiler rule and RAG coverage prompt/meta/DB persistence");

    // ─── 4. Vocabulary notebook CRUD + spaced repetition ───
    // unknown bookId must 404; missing term must 400
    const badBook = await fetch(`${baseUrl}/api/vocabulary`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ term: "ephemeral", meaning: "短暂的", bookId: "no-such-book" }),
    });
    assert.equal(badBook.status, 404);
    const emptyTerm = await fetch(`${baseUrl}/api/vocabulary`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ term: "  ", meaning: "x" }),
    });
    assert.equal(emptyTerm.status, 400);
    const emptyMeaning = await fetch(`${baseUrl}/api/vocabulary`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ term: "ephemeral", bookId }),
    });
    assert.equal(emptyMeaning.status, 400);

    const anchor = {
      version: 1,
      format: "epub",
      href: "ch1.xhtml",
      spineIndex: 0,
      blockIndex: 0,
      textQuote: { exact: "ephemeral" },
    };
    const add1 = await fetch(`${baseUrl}/api/vocabulary`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        term: "ephemeral",
        phonetic: "/ɪˈfem.ər.əl/",
        meaning: "短暂的；转瞬即逝的",
        translation: "短暂的",
        context: "The ephemeral beauty of morning mist faded quickly.",
        bookId,
        bookTitle: "回声档案馆",
        chapterTitle: "第一章 雾港来信",
        cfiRange: "epubcfi(/6/2!/4/2,/1:0,/1:9)",
        anchor,
        lookupMode: "dictionary",
      }),
    });
    assert.equal(add1.status, 201);
    const add1Data = await add1.json();
    assert.equal(add1Data.created, true);
    assert.equal(add1Data.item.term, "ephemeral");
    assert.equal(add1Data.item.ease, 2.5);
    assert.equal(add1Data.item.repetitions, 0);
    assert.equal(add1Data.item.anchor.spineIndex, 0);
    assert.ok(add1Data.item.due_at <= Date.now() + 1000);
    const vocab1Id = add1Data.item.id;

    // Upsert same term same book (different case/spacing) updates meaning, no duplicate
    const add1Again = await fetch(`${baseUrl}/api/vocabulary`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        term: "  EPHEMERAL ",
        meaning: "短暂的；瞬息的（更新）",
        bookId,
      }),
    });
    assert.equal(add1Again.status, 200);
    const add1AgainData = await add1Again.json();
    assert.equal(add1AgainData.created, false);
    assert.equal(add1AgainData.item.id, vocab1Id);
    assert.equal(add1AgainData.item.meaning, "短暂的；瞬息的（更新）");
    assert.equal(add1AgainData.stats.total, 1);

    // Add second item
    const add2 = await fetch(`${baseUrl}/api/vocabulary`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        term: "resilient",
        meaning: "有韧性的；能迅速恢复的",
        context: "She remained resilient after the setback.",
        bookId,
        chapterTitle: "第二章 北站列车",
      }),
    });
    assert.equal(add2.status, 201);
    const add2Data = await add2.json();
    const vocab2Id = add2Data.item.id;

    // List, search, filters
    const allList = await (await fetch(`${baseUrl}/api/vocabulary`)).json();
    assert.equal(allList.items.length, 2);
    assert.equal(allList.stats.total, 2);
    assert.equal(allList.stats.due, 2);
    const qList = await (
      await fetch(`${baseUrl}/api/vocabulary?q=resil`)
    ).json();
    assert.equal(qList.items.length, 1);
    assert.equal(qList.items[0].term, "resilient");
    const masteredList = await (
      await fetch(`${baseUrl}/api/vocabulary?filter=mastered`)
    ).json();
    assert.equal(masteredList.items.length, 0);

    // SRS schedule transitions on ephemeral
    const rate = async (id, rating) => {
      const r = await fetch(`${baseUrl}/api/vocabulary/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rating }),
      });
      const data = await r.json();
      assert.equal(r.status, 200, JSON.stringify(data));
      return data;
    };
    const rGood1 = await rate(vocab1Id, "good");
    assert.equal(rGood1.item.repetitions, 1);
    assert.equal(rGood1.item.interval_days, 1);
    assert.equal(rGood1.item.lapses, 0);
    assert.ok(rGood1.item.due_at > Date.now() + 20 * 3600 * 1000);
    assert.equal(rGood1.stats.due, 1, "only resilient remains due");
    assert.ok(rGood1.stats.reviewedToday >= 1);

    const rGood2 = await rate(vocab1Id, "good");
    assert.equal(rGood2.item.repetitions, 2);
    assert.equal(rGood2.item.interval_days, 3);

    const rGood3 = await rate(vocab1Id, "good");
    assert.equal(rGood3.item.repetitions, 3);
    assert.equal(rGood3.item.interval_days, 6);

    const rHard = await rate(vocab1Id, "hard");
    assert.equal(rHard.item.repetitions, 4);
    assert.equal(rHard.item.ease, 2.35);
    assert.equal(rHard.item.interval_days, 7); // round(6 * 1.2)

    const rEasy = await rate(vocab1Id, "easy");
    assert.equal(rEasy.item.repetitions, 5);
    assert.equal(rEasy.item.ease, 2.5);
    assert.equal(rEasy.item.interval_days, 21); // round(7 * 2.35 * 1.3) = 21
    const rAgain = await rate(vocab1Id, "again");
    assert.equal(rAgain.item.repetitions, 0);
    assert.equal(rAgain.item.lapses, 1);
    assert.equal(rAgain.item.interval_days, 0);
    assert.equal(rAgain.item.ease, 2.3);
    assert.ok(rAgain.item.due_at > Date.now() + 5 * 60 * 1000);
    assert.ok(rAgain.item.due_at < Date.now() + 15 * 60 * 1000);

    // Mastery progression on a third term
    const add3 = await fetch(`${baseUrl}/api/vocabulary`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ term: "ubiquitous", meaning: "无处不在的", bookId }),
    });
    const add3Data = await add3.json();
    const vocab3Id = add3Data.item.id;
    await rate(vocab3Id, "good"); // rep1 1d
    await rate(vocab3Id, "good"); // rep2 3d
    await rate(vocab3Id, "good"); // rep3 6d
    await rate(vocab3Id, "easy"); // rep4 20d
    const mastered = await rate(vocab3Id, "good"); // rep5 53d >=21 -> mastered
    assert.equal(mastered.item.interval_days >= 21, true);
    assert.equal(mastered.item.repetitions >= 5, true);
    assert.equal(mastered.stats.mastered >= 1, true);
    const masteredList2 = await (
      await fetch(`${baseUrl}/api/vocabulary?filter=mastered`)
    ).json();
    assert.ok(masteredList2.items.some((i) => i.id === vocab3Id));

    // Edit validation & conflicts
    const editRes = await fetch(`${baseUrl}/api/vocabulary/${vocab1Id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        meaning: "编辑后的释义",
        context: "Edited context sentence.",
      }),
    });
    assert.equal(editRes.status, 200);
    const edited = await editRes.json();
    assert.equal(edited.item.meaning, "编辑后的释义");
    const dupEdit = await fetch(`${baseUrl}/api/vocabulary/${vocab1Id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ term: "resilient" }),
    });
    assert.equal(dupEdit.status, 409, "duplicate term edit conflicts");
    const badRating = await fetch(`${baseUrl}/api/vocabulary/${vocab1Id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating: "impossible" }),
    });
    assert.equal(badRating.status, 400);
    const emptyPatch = await fetch(`${baseUrl}/api/vocabulary/${vocab1Id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(emptyPatch.status, 400);
    const missingPatch = await fetch(`${baseUrl}/api/vocabulary/missing-id`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating: "good" }),
    });
    assert.equal(missingPatch.status, 404);

    // Delete
    const del2 = await fetch(`${baseUrl}/api/vocabulary/${vocab2Id}`, {
      method: "DELETE",
    });
    assert.equal(del2.status, 200);
    const del2Again = await fetch(`${baseUrl}/api/vocabulary/${vocab2Id}`, {
      method: "DELETE",
    });
    assert.equal(del2Again.status, 404);
    console.log("  PASS 4/7: Vocabulary CRUD, upsert dedupe, SM-2 transitions & mastery verified");

    // ─── 5. Notes Markdown export: chapter grouping, quote merging, escaped quotes, AI Q&A ───
    const createHighlight = async (payload) => {
      const r = await fetch(`${baseUrl}/api/books/${bookId}/highlights`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const raw = await r.text();
      assert.equal(r.status, 201, raw);
      return JSON.parse(raw).highlight;
    };
    const h1 = await createHighlight({
      cfi_range: "epubcfi(/6/2!/4/2,/1:0,/1:30)",
      text: texts.p1,
      note: "第一段批注",
      color: "yellow",
      chapter_title: "第一章 雾港来信",
      anchor: { version: 1, format: "epub", href: "ch1.xhtml", spineIndex: 0, blockIndex: 0, textQuote: { exact: texts.p1.slice(0, 30) } },
    });
    const h2 = await createHighlight({
      cfi_range: "epubcfi(/6/2!/4/2,/1:0,/1:31)",
      text: texts.p1,
      note: "## 我的批注标题\n正文 *保留*",
      color: "green",
      chapter_title: "第一章 雾港来信",
      anchor: { version: 1, format: "epub", href: "ch1.xhtml", spineIndex: 0, blockIndex: 0, textQuote: { exact: texts.p1.slice(0, 31) } },
    });
    const h3 = await createHighlight({
      cfi_range: "epubcfi(/6/2!/4/4,/1:0,/1:30)",
      text: "# 假标题 *斜体* [链接](https://example.com)",
      note: "",
      color: "blue",
      chapter_title: "第二章 北站列车",
      anchor: { version: 1, format: "epub", href: "ch2.xhtml", spineIndex: 1, blockIndex: 0 },
    });
    const h4 = await createHighlight({
      cfi_range: "epubcfi(/6/2!/4/6,/1:0,/1:12)",
      text: "无章节摘录",
      note: "",
      color: "pink",
      chapter_title: "",
    });
    assert.ok(h1.id && h2.id && h3.id && h4.id);

    // Create two AI Q&A on the same quoted passage + one AI-only quoted passage
    const askAi = async (question, selectedText, chapterTitle, spineIndex) => {
      const r = await fetch(`${baseUrl}/api/ai/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bookId,
          mode: "chat",
          question,
          selectedText,
          chapterTitle,
          spineIndex,
          scope: "chapter",
          spoilerFree: true,
          spoilerGranularity: "chapter",
        }),
      });
      const out = await consumeSse(r);
      assert.equal(out.error, null);
      return out;
    };
    await askAi("这句话是什么意思？", texts.p1, "第一章 雾港来信", 0);
    await askAi("还能从这句看出什么？", texts.p1, "第一章 雾港来信", 0);
    const aiOnlyQuote = "未被划线的引用句";
    await askAi("这句有什么隐喻？", aiOnlyQuote, "第二章 北站列车", 1);

    const bookMdRes = await fetch(`${baseUrl}/api/books/${bookId}/export?format=md`);
    assert.equal(bookMdRes.status, 200);
    const bookMd = await bookMdRes.text();
    assert.ok(bookMd.includes("# 回声档案馆"));
    assert.ok(bookMd.includes("## 划线与笔记"));

    // Chapter grouping order
    const idxCh1 = bookMd.indexOf("### 第一章 雾港来信");
    const idxCh2 = bookMd.indexOf("### 第二章 北站列车");
    const idxNoCh = bookMd.indexOf("### 未分章节");
    assert.ok(idxCh1 > 0 && idxCh2 > idxCh1 && idxNoCh > idxCh2, "chapters ordered with 未分章节 last");

    // Merged identical quote appears once; both notes rendered
    const quoteOccurrences = bookMd
      .split("\n")
      .filter((l) => l.startsWith("> 雾港清晨的钟声响起")).length;
    assert.equal(quoteOccurrences, 1, "same quote block emitted once");
    assert.ok(bookMd.includes("第一段批注"));
    assert.ok(bookMd.includes("#### 我的批注标题"), "note heading demoted to level 4");
    assert.ok(bookMd.includes("正文 *保留*"));
    assert.ok(!bookMd.includes("\n## 我的批注标题"));
    assert.ok(bookMd.includes("合并 2 条同名摘录"));

    // Escaped markdown inside blockquote
    const escapedLine = bookMd
      .split("\n")
      .find((l) => l.startsWith("> ") && l.includes("假标题"));
    assert.ok(escapedLine, "escaped quote line exists");
    assert.ok(!escapedLine.startsWith("> # "), "markdown heading escaped in quote");
    assert.ok(escapedLine.includes("\\# 假标题"), `expected escaped #: ${escapedLine}`);
    assert.ok(escapedLine.includes("\\*斜体\\*"));
    assert.ok(escapedLine.includes("\\[链接\\]"));

    // AI Q&A attached under quote group, headings demoted & footnotes namespaced
    assert.ok(bookMd.includes("**AI 问答**"));
    assert.ok(bookMd.includes("**问**：这句话是什么意思？"));
    assert.ok(bookMd.includes("**问**：还能从这句看出什么？"));
    assert.ok(bookMd.includes("以下回答由 AI 生成"));
    assert.ok(bookMd.includes("#### 分析小节"));
    assert.ok(!bookMd.includes("\n## 分析小节"), "AI heading demoted");
    assert.ok(bookMd.includes("[^ai"), "footnotes namespaced");
    // Code fence untouched
    assert.ok(bookMd.includes("## 代码块内标题"), "fenced code heading unchanged");
    assert.ok(bookMd.includes("[^keep] 不变"), "fenced code footnote unchanged");
    // Footnote definitions got unique prefixes (2 answers on same quote so at least two distinct prefixed labels)
    const footnoteDefs = bookMd.match(/\[\^(ai\d+-\d+-1)\]: 脚注内容/g) || [];
    assert.ok(footnoteDefs.length >= 2, `expected prefixed footnotes, got ${footnoteDefs.length}`);
    assert.ok(new Set(footnoteDefs).size === footnoteDefs.length, "footnote prefixes unique");

    // AI-only quote appears in chapter 2
    const idxAiOnly = bookMd.indexOf(`> ${aiOnlyQuote}`);
    assert.ok(idxAiOnly > idxCh2 && idxAiOnly < idxNoCh, "AI-only quote grouped into chapter 2");
    assert.ok(bookMd.includes("**问**：这句有什么隐喻？"));

    // ai=0 disables AI Q&A in both export endpoints
    const bookMdNoAi = await (
      await fetch(`${baseUrl}/api/books/${bookId}/export?format=md&ai=0`)
    ).text();
    assert.ok(!bookMdNoAi.includes("AI 问答"));
    assert.ok(!bookMdNoAi.includes("这句话是什么意思"));
    assert.ok(bookMdNoAi.includes("第一段批注"));

    const libMdRes = await fetch(`${baseUrl}/api/notes/export?format=md`);
    assert.equal(libMdRes.status, 200);
    const libMd = await libMdRes.text();
    assert.ok(libMd.includes("## 《回声档案馆》"));
    assert.ok(libMd.includes("### 第一章 雾港来信"));
    assert.equal(
      libMd.split("\n").filter((l) => l.startsWith("> 雾港清晨的钟声响起")).length,
      1,
      "library export merges identical quote too"
    );
    assert.ok(libMd.includes("AI 问答") && libMd.includes("**问**：这句话是什么意思？"));
    const libMdNoAi = await (
      await fetch(`${baseUrl}/api/notes/export?format=md&ai=0`)
    ).text();
    assert.ok(!libMdNoAi.includes("AI 问答"));
    assert.ok(!libMdNoAi.includes("这句话是什么意思"));

    // Filtered export does not attach unrelated AI groups
    const filteredMd = await (
      await fetch(`${baseUrl}/api/notes/export?format=md&color=yellow`)
    ).text();
    assert.ok(filteredMd.includes("第一段批注"));
    assert.ok(!filteredMd.includes("绿色") && !filteredMd.includes("我的批注标题"));
    assert.ok(!filteredMd.includes("AI 问答"));

    // JSON/CSV remain stable
    const bookJson = await (
      await fetch(`${baseUrl}/api/books/${bookId}/export?format=json`)
    ).json();
    assert.equal(bookJson.highlights.length, 4);
    const bookCsv = await (
      await fetch(`${baseUrl}/api/books/${bookId}/export?format=csv`)
    ).text();
    assert.ok(bookCsv.includes("第一段批注"));
    console.log("  PASS 5/7: Notes Markdown export grouping, merge, escaping, AI Q&A & opt-out verified");

    // ─── 6. Backup contains vocabulary & AI coverage; restore imports vocabulary ───
    const bkRes = await fetch(`${baseUrl}/api/backup/library`);
    assert.equal(bkRes.status, 200);
    const bkBuf = Buffer.from(await bkRes.arrayBuffer());
    const bkZip = await JSZip.loadAsync(bkBuf);
    const manifest = JSON.parse(await bkZip.file("manifest.json").async("string"));
    assert.ok(manifest.counts.vocabulary >= 2, `manifest vocabulary count: ${manifest.counts.vocabulary}`);
    const libData = JSON.parse(await bkZip.file("library-data.json").async("string"));
    assert.ok(Array.isArray(libData.vocabulary) && libData.vocabulary.length >= 2);
    assert.ok(libData.vocabulary.some((v) => v.term === "ephemeral"));
    const aiRowWithCoverage = (libData.ai_messages || []).find(
      (m) => typeof m.retrieval_coverage_json === "string" && m.retrieval_coverage_json.includes("boundaryApplied")
    );
    assert.ok(aiRowWithCoverage, "backup includes retrieval coverage metadata");

    // Re-import a modified copy to verify vocabulary restore path (new id/term)
    const modZip = await JSZip.loadAsync(bkBuf);
    libData.vocabulary.push({
      ...libData.vocabulary[0],
      id: "restored-vocab-phase13",
      term: "restored-gloss",
      normalized_term: "restored-gloss",
      book_key: "restored-book-key",
      book_id: null,
    });
    modZip.file("library-data.json", JSON.stringify(libData));
    const modBuf = await modZip.generateAsync({ type: "nodebuffer" });
    const fdRestore = new FormData();
    fdRestore.append(
      "file",
      new Blob([modBuf], { type: "application/zip" }),
      "backup.zip"
    );
    const restoreRes = await fetch(`${baseUrl}/api/backup/library`, {
      method: "POST",
      body: fdRestore,
    });
    const restoreRaw = await restoreRes.text();
    assert.equal(restoreRes.status, 200, restoreRaw);
    const restoreData = JSON.parse(restoreRaw);
    assert.ok(restoreData.report.restoredVocab >= 1, "restoredVocab reported");
    const vocabAfterRestore = await (
      await fetch(`${baseUrl}/api/vocabulary?q=restored-gloss`)
    ).json();
    assert.equal(vocabAfterRestore.items.length, 1);
    assert.equal(vocabAfterRestore.items[0].id, "restored-vocab-phase13");
    console.log("  PASS 6/7: Full backup exports & restores vocabulary and AI coverage metadata");

    // ─── 7. Settings spoilerGranularity toggle persistence + invalid input handling ───
    const putChapter = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ai: { spoilerGranularity: "chapter" } }),
    });
    assert.equal(putChapter.status, 200);
    const afterChapter = await (await fetch(`${baseUrl}/api/settings`)).json();
    assert.equal(afterChapter.ai.spoilerGranularity, "chapter");
    await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ai: { spoilerGranularity: "bogus" } }),
    });
    const afterBogus = await (await fetch(`${baseUrl}/api/settings`)).json();
    assert.equal(afterBogus.ai.spoilerGranularity, "chapter", "invalid granularity ignored");
    await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ai: { spoilerGranularity: "sentence" } }),
    });
    // When request omits spoilerGranularity, server should use saved setting
    capturedCalls.length = 0;
    const defaulted = await fetch(`${baseUrl}/api/ai/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bookId,
        mode: "chapter_summary",
        chapterTitle: "第一章 雾港来信",
        spineIndex: 0,
        scope: "chapter",
        spoilerFree: true,
        visibleText: texts.p1,
        forceRefresh: true,
      }),
    });
    const defaultedOut = await consumeSse(defaulted);
    assert.equal(defaultedOut.meta.coverage.boundaryApplied, "sentence");
    console.log("  PASS 7/7: spoilerGranularity setting validation, fallback to saved setting & forceRefresh");

    console.log("\nAll 7 Phase 13 verification checks passed!");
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
  console.error("Phase 13 verification failed:", err);
  process.exit(1);
});
