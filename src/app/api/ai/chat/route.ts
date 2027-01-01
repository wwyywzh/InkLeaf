import { NextRequest, NextResponse } from "next/server";
import path from "node:path";
import crypto from "node:crypto";
import { requireAuth } from "@/lib/api-guard";
import {
  BOOKS_DIR,
  ensureActiveAiSession,
  getAiSettings,
  getAiUsageStats,
  getBookById,
  getCachedAiSummary,
  insertAiMessage,
  listAiMessages,
  resolveAiProfile,
  saveCachedAiSummary,
} from "@/lib/db";
import {
  estimateTokens,
  extractCitedRefs,
  retrieveBookPassages,
} from "@/lib/book-rag";
import { AiCitation, AiMode, AiRetrievalCoverage, SpoilerGranularity } from "@/lib/types";

export const runtime = "nodejs";

const VALID_MODES = new Set<AiMode>([
  "chat",
  "explain",
  "translate",
  "simplify",
  "chapter_summary",
  "recap",
  "characters",
  "quiz",
  "glossary",
]);

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n...(已截断)`;
}

function buildCitationInstruction(
  hasPassages: boolean,
  spoilerFree: boolean,
  coverage?: AiRetrievalCoverage | null
): string {
  const rules: string[] = [];
  if (hasPassages) {
    rules.push(
      "当你引用或依据下方提供的原文片段回答时，请在对应句末使用方括号标注出处编号，例如 `[S1]`、`[S2]`（仅使用下方真实存在的编号，不要编造编号）。"
    );
  }
  if (spoilerFree) {
    rules.push(
      "【防剧透铁律】严禁透露、暗示或推断超出当前已读范围的任何后续情节、反转或人物结局。如果问题涉及尚未读到的内容，只可简洁回答“在当前已读范围内尚未提及/无法确认”。【拒答不得否定式泄密】在拒答、提醒、猜测或补充中，严禁说出、引用、列举、暗示或以否定形式提及任何被隐藏的后续事实（例如不得出现“其实…”“并非…”“后面会出现…”这类表述）。"
    );
  }
  if (coverage) {
    rules.push(
      `【检索覆盖说明】${coverage.summary}。未被选取的原文片段没有提供给你：若所提供片段不足以回答，请明确说明“在本次检索到的原文片段中未找到相关依据（可能未被检索命中）”，不要直接断言全书或已读范围完全没有提及；${
        spoilerFree
          ? "只有当问题询问超出当前阅读进度的后文时，才回答“在当前已读范围内尚未提及”。"
          : "仅在确实检索到明确依据时才作肯定回答。"
      }`
    );
  }
  return rules.join("\n");
}

function selectMessageCitations(
  reply: string,
  allCitations: AiCitation[],
  mode: AiMode
): AiCitation[] {
  if (allCitations.length === 0) return [];
  const citedRefs = extractCitedRefs(reply);
  if (citedRefs.length > 0) {
    const byRef = new Map(allCitations.map((c) => [c.ref.toUpperCase(), c]));
    const matched: AiCitation[] = [];
    for (const ref of citedRefs) {
      const found = byRef.get(ref);
      if (found) matched.push(found);
    }
    if (matched.length > 0) return matched;
  }
  // If a smaller model omitted [Sn] tags in a retrieval/study mode, keep top 4 retrieved sources for verification
  if (
    mode === "chat" ||
    mode === "recap" ||
    mode === "chapter_summary" ||
    mode === "characters" ||
    mode === "quiz" ||
    mode === "glossary"
  ) {
    return allCitations.slice(0, 4);
  }
  return [];
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  if (!body || typeof body.bookId !== "string") {
    return NextResponse.json({ error: "缺少 bookId" }, { status: 400 });
  }

  const book = getBookById(body.bookId);
  if (!book) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  const aiSettings = getAiSettings();
  const requestedProfileId =
    typeof body.profileId === "string" && body.profileId.trim()
      ? body.profileId.trim()
      : undefined;
  const activeProfile = resolveAiProfile(requestedProfileId);
  const baseUrl = (activeProfile.baseUrl || "").replace(/\/+$/, "");
  const apiKey = activeProfile.apiKey || "";
  const model = activeProfile.model || "";

  if (!baseUrl || !model) {
    return NextResponse.json(
      { error: "请先在「设置」中配置 AI 接口地址与模型名称" },
      { status: 400 }
    );
  }

  const rawMode = typeof body.mode === "string" ? body.mode : "chat";
  const mode: AiMode = VALID_MODES.has(rawMode as AiMode)
    ? (rawMode as AiMode)
    : "chat";
  const selectedText: string =
    typeof body.selectedText === "string" ? body.selectedText.trim() : "";
  const userQuestion: string =
    typeof body.question === "string" ? body.question.trim() : "";
  const chapterTitle: string =
    typeof body.chapterTitle === "string" ? body.chapterTitle.trim() : "";
  const spineIndex: number =
    typeof body.spineIndex === "number" && Number.isFinite(body.spineIndex)
      ? Math.max(0, Math.floor(body.spineIndex))
      : 0;
  const forceRefresh = Boolean(body.forceRefresh);
  const spoilerFree = body.spoilerFree !== false; // Strict spoiler-free ON by default
  const requestedScope: "book" | "chapter" =
    body.scope === "chapter" ? "chapter" : "book";
  const spoilerGranularity: SpoilerGranularity =
    body.spoilerGranularity === "chapter" || body.spoilerGranularity === "sentence"
      ? body.spoilerGranularity
      : aiSettings.spoilerGranularity;
  const visibleText: string =
    typeof body.visibleText === "string" ? body.visibleText.trim().slice(0, 6000) : "";
  const requestedSessionId =
    typeof body.sessionId === "string" && body.sessionId.trim()
      ? body.sessionId.trim()
      : undefined;

  if (
    (mode === "explain" || mode === "translate" || mode === "simplify") &&
    !selectedText
  ) {
    return NextResponse.json({ error: "请先选中需要处理的文本" }, { status: 400 });
  }
  if (mode === "chat" && !userQuestion) {
    return NextResponse.json({ error: "请输入问题" }, { status: 400 });
  }

  const activeSession = ensureActiveAiSession(book.id, requestedSessionId);

  // Check summary cache for chapter_summary (scoped by model + chapter + spoiler boundary)
  const boundaryFingerprint =
    spoilerFree && spoilerGranularity === "sentence"
      ? crypto
          .createHash("sha256")
          .update(visibleText.replace(/\s+/g, " "))
          .digest("hex")
          .slice(0, 16)
      : "full";
  const summaryCacheKey =
    mode === "chapter_summary"
      ? `${book.id}:ch:${spineIndex}:${model}:${
          spoilerFree ? `sf:${spoilerGranularity}:${boundaryFingerprint}` : "all"
        }`
      : null;
  if (summaryCacheKey && !forceRefresh) {
    const cachedRaw = getCachedAiSummary(summaryCacheKey);
    if (cachedRaw) {
      let cachedText = cachedRaw;
      let cachedCitations: AiCitation[] = [];
      let cachedCoverage: AiRetrievalCoverage | null = null;
      try {
        const parsed = JSON.parse(cachedRaw);
        if (parsed && typeof parsed.content === "string") {
          cachedText = parsed.content;
          if (Array.isArray(parsed.citations)) cachedCitations = parsed.citations;
          if (parsed.coverage && typeof parsed.coverage === "object") {
            cachedCoverage = parsed.coverage as AiRetrievalCoverage;
          }
        }
      } catch {
        // Legacy plain-text cache entry
      }

      const displayLabel = `总结本章${chapterTitle ? `：${chapterTitle}` : ""}`;
      insertAiMessage({
        book_id: book.id,
        session_id: activeSession.id,
        role: "user",
        content: displayLabel,
        chapter_title: chapterTitle || null,
        model,
        mode,
      });
      const savedBot = insertAiMessage({
        book_id: book.id,
        session_id: activeSession.id,
        role: "assistant",
        content: cachedText,
        chapter_title: chapterTitle || null,
        model,
        mode,
        citations: cachedCitations,
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
        estimated_tokens: false,
        retrieval_coverage: cachedCoverage,
      });
      const bookUsage = getAiUsageStats(book.id);

      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ delta: cachedText, cached: true })}\n\n`
            )
          );
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                meta: {
                  sessionId: activeSession.id,
                  messageId: savedBot.id,
                  model,
                  citations: cachedCitations,
                  usage: {
                    prompt_tokens: 0,
                    completion_tokens: 0,
                    total_tokens: 0,
                    estimated: false,
                  },
                  coverage: cachedCoverage,
                  bookUsage,
                  cached: true,
                },
              })}\n\n`
            )
          );
          controller.enqueue(encoder.encode(`data: [DONE]\n\n`));
          controller.close();
        },
      });
      return new NextResponse(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    }
  }

  // Retrieve relevant passages with strict spoiler-free boundary & citation anchors
  const bookFilePath = path.join(BOOKS_DIR, path.basename(book.file_path));
  const isPdf =
    book.format === "pdf" || book.file_path.toLowerCase().endsWith(".pdf");

  const isLocalAction =
    mode === "explain" || mode === "translate" || mode === "simplify";

  const needsRetrieval =
    !isLocalAction &&
    (mode === "chat" ||
      mode === "chapter_summary" ||
      mode === "recap" ||
      mode === "characters" ||
      mode === "quiz" ||
      mode === "glossary");

  let formattedContext = "";
  let retrievedCitations: AiCitation[] = [];
  let readScopeLabel = "";
  let coverage: AiRetrievalCoverage | null = null;

  if (needsRetrieval) {
    try {
      const effectiveScope: "book" | "chapter" =
        mode === "chapter_summary" || mode === "quiz"
          ? "chapter"
          : mode === "recap" || mode === "characters" || mode === "glossary"
          ? "book"
          : requestedScope;

      const biasMode =
        mode === "chat"
          ? "qa"
          : mode === "chapter_summary"
          ? "summary"
          : mode === "quiz"
          ? "quiz"
          : mode === "characters"
          ? "characters"
          : mode === "glossary"
          ? "glossary"
          : "recap";

      const retrieval = await retrieveBookPassages({
        book,
        filePath: bookFilePath,
        query: mode === "chat" ? `${userQuestion} ${selectedText}`.trim() : "",
        currentSpineIndex: spineIndex,
        spoilerFree,
        scope: effectiveScope,
        maxPassages:
          mode === "recap" || mode === "characters" || mode === "glossary"
            ? 10
            : mode === "chapter_summary" || mode === "quiz"
            ? 8
            : 6,
        maxChars:
          mode === "recap" || mode === "characters" || mode === "glossary"
            ? 11500
            : 9000,
        biasMode,
        visibleText,
        spoilerGranularity,
      });

      formattedContext = retrieval.formattedContext;
      retrievedCitations = retrieval.citations;
      readScopeLabel = retrieval.readScopeLabel;
      coverage = retrieval.coverage;
    } catch (err) {
      console.warn("Could not retrieve book passages for AI:", err);
    }
  }

  if (
    (mode === "chapter_summary" || mode === "quiz") &&
    isPdf &&
    !formattedContext.trim()
  ) {
    return NextResponse.json(
      {
        error:
          "当前 PDF 页面附近未能提取到正文文本（可能为纯图片或扫描版页面），请先尝试 OCR 识别后再生成。",
      },
      { status: 400 }
    );
  }

  // Build prompt based on mode
  let userDisplayPrompt = userQuestion;
  let promptForModel = userQuestion;
  const citeRules = isLocalAction
    ? ""
    : buildCitationInstruction(
        retrievedCitations.length > 0,
        spoilerFree,
        coverage
      );
  const localSpoilerRule = spoilerFree
    ? "请勿剧透后续未读内容；回答中也不要提及、引用、暗示或以否定形式带出任何后文事实。"
    : "";

  if (mode === "explain") {
    userDisplayPrompt = `解释选段：「${truncateText(selectedText, 80)}」`;
    promptForModel = `我正在阅读《${book.title}》（作者：${book.author}）${
      chapterTitle ? `的「${chapterTitle}」` : ""
    }。请直接、清晰地解释下面这段文字中的概念、背景、隐喻或人物关系，不要复述任务：\n\n「${selectedText}」${
      localSpoilerRule ? `\n\n${localSpoilerRule}` : ""
    }`;
  } else if (mode === "translate") {
    userDisplayPrompt = `翻译选段：「${truncateText(selectedText, 80)}」`;
    promptForModel = `请将《${book.title}》中的下面这段文字准确、自然地翻译为中文（如果原文已是中文，则翻译为地道英文），保留原作语气，直接输出译文，不要解释或复述原文：\n\n「${selectedText}」`;
  } else if (mode === "simplify") {
    userDisplayPrompt = `提炼选段：「${truncateText(selectedText, 80)}」`;
    promptForModel = `请用通俗易懂的要点提炼下面这段话的核心意思，直接给出要点，不要复述原文：\n\n「${selectedText}」${
      localSpoilerRule ? `\n\n${localSpoilerRule}` : ""
    }`;
  } else if (mode === "chapter_summary") {
    userDisplayPrompt = `总结本章${chapterTitle ? `：${chapterTitle}` : ""}`;
    promptForModel = `请总结《${book.title}》（作者：${book.author}）当前章节「${
      chapterTitle || `第 ${spineIndex + 1} 节`
    }」的内容，输出：\n1. 核心梗概/主旨（2-3 句话）\n2. 关键要点或事件（3-5 条）\n3. 重要人物/概念（如有）\n\n${citeRules}\n\n带编号原文片段如下：\n${
      formattedContext || "（未能提取到正文，请根据章节标题作简要提示）"
    }`;
  } else if (mode === "recap") {
    userDisplayPrompt = `前情提要（截至「${
      chapterTitle || `第 ${spineIndex + 1} 节`
    }」${spoilerFree ? " · 防剧透" : ""}）`;
    promptForModel = `我正在重拾阅读《${book.title}》（作者：${
      book.author
    }），当前检索范围：${
      readScopeLabel || chapterTitle || `第 ${spineIndex + 1} 节`
    }。请严格基于以下已读原文片段生成一份“前情提要”，帮我快速回忆起主线脉络、关键人物与未解悬念。\n\n${citeRules}\n\n带编号原文片段如下：\n${
      formattedContext || "（当前在书籍开头，暂无足够前文内容）"
    }`;
  } else if (mode === "characters") {
    userDisplayPrompt = `角色关系梳理（${
      readScopeLabel || chapterTitle || `截至第 ${spineIndex + 1} 节`
    }）`;
    promptForModel = `请基于以下《${book.title}》（作者：${
      book.author
    }）的原文片段，梳理目前出场的核心角色与人物关系：\n1. **主要人物档案**：姓名、身份/背景、性格或关键动机\n2. **人物关系脉络**：用清晰条目列出人物之间的亲属、合作、对立、情感或师徒等关系（如 A → B：关系说明）\n3. **当前核心冲突/阵营**\n\n${citeRules}\n\n带编号原文片段如下：\n${
      formattedContext || "（当前已读范围暂无足够人物文本）"
    }`;
  } else if (mode === "quiz") {
    userDisplayPrompt = `章节测验${chapterTitle ? `：${chapterTitle}` : ""}`;
    promptForModel = `请基于《${book.title}》当前章节「${
      chapterTitle || `第 ${spineIndex + 1} 节`
    }」的以下原文片段，设计一份简短高效的阅读理解自测：\n1. **选择题（3 题）**：每题给出 A/B/C/D 四个选项，考查关键细节或逻辑\n2. **深度思考题（2 题）**：引导联系主旨或作者意图\n3. **参考答案与解析**：放在最后，用 \`---\` 分隔，并在解析中用 \`[Sn]\` 标出原文依据。\n\n${citeRules}\n\n带编号原文片段如下：\n${
      formattedContext || "（未能提取到正文）"
    }`;
  } else if (mode === "glossary") {
    userDisplayPrompt = `核心术语表（${
      readScopeLabel || chapterTitle || `截至第 ${spineIndex + 1} 节`
    }）`;
    promptForModel = `请从以下《${book.title}》（作者：${
      book.author
    }）的原文片段中，提取 6–12 个重要术语、专有名词、概念、地名或核心意象，整理为结构化术语表（格式：**术语名称**：简明释义 + 在本书语境下的作用 + 原文出处 \`[Sn]\`）。\n\n${citeRules}\n\n带编号原文片段如下：\n${
      formattedContext || "（当前已读范围暂无足够文本）"
    }`;
  } else {
    // chat mode (whole-book spoiler-free semantic retrieval or current chapter)
    const parts: string[] = [
      `书籍：《${book.title}》（作者：${book.author}）`,
    ];
    if (chapterTitle) parts.push(`当前阅读位置：${chapterTitle}`);
    if (readScopeLabel) parts.push(`检索范围：${readScopeLabel}`);
    if (selectedText) parts.push(`读者引用选段：\n「${selectedText}」`);
    if (citeRules) parts.push(citeRules);
    if (formattedContext) {
      parts.push(`相关原文片段（带出处编号）：\n${formattedContext}`);
    }
    parts.push(`读者提问：${userQuestion}`);
    promptForModel = parts.join("\n\n");
  }

  // Read prior chat history scoped to the current session BEFORE inserting user message
  const prior =
    mode === "chat" ? listAiMessages(book.id, 8, activeSession.id) : [];

  const messages: Array<{
    role: "system" | "user" | "assistant";
    content: string;
  }> = [
    {
      role: "system",
      content: aiSettings.systemPrompt,
    },
  ];
  for (const msg of prior) {
    messages.push({ role: msg.role, content: msg.content });
  }
  messages.push({ role: "user", content: promptForModel });

  const estimatedPromptTokens = messages.reduce(
    (sum, m) => sum + estimateTokens(m.content) + 4,
    0
  );

  // Call OpenAI-compatible API with streaming (+ stream_options.include_usage fallback)
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const doFetchUpstream = async (includeUsage: boolean) => {
    const payload: Record<string, unknown> = {
      model,
      messages,
      stream: true,
      temperature: mode === "quiz" ? 0.5 : isLocalAction ? 0.4 : 0.7,
    };
    // Keep local selection actions (translate/explain/simplify) intentionally lean
    if (isLocalAction) {
      payload.max_tokens = 1500;
    }
    if (includeUsage) {
      payload.stream_options = { include_usage: true };
    }
    return fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
  };

  let upstream: Response;
  try {
    upstream = await doFetchUpstream(true);
    // Gracefully retry once without stream_options for older OpenAI-compatible proxies/Ollama
    if ((upstream.status === 400 || upstream.status === 422) && !upstream.ok) {
      const probeErr = await upstream.text().catch(() => "");
      if (
        probeErr.toLowerCase().includes("stream_options") ||
        probeErr.toLowerCase().includes("include_usage") ||
        probeErr.toLowerCase().includes("unknown field") ||
        probeErr.toLowerCase().includes("extra_forbidden")
      ) {
        upstream = await doFetchUpstream(false);
      } else {
        return NextResponse.json(
          {
            error: `AI 接口错误 (${upstream.status}): ${probeErr.slice(0, 300)}`,
          },
          { status: 502 }
        );
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "无法连接到 AI 服务";
    return NextResponse.json(
      { error: `连接 AI 接口失败: ${message}` },
      { status: 502 }
    );
  }

  if (!upstream.ok || !upstream.body) {
    const errText = await upstream.text().catch(() => "");
    return NextResponse.json(
      {
        error: `AI 接口错误 (${upstream.status}): ${errText.slice(0, 300)}`,
      },
      { status: 502 }
    );
  }

  // Persist user message only after upstream stream is established
  insertAiMessage({
    book_id: book.id,
    session_id: activeSession.id,
    role: "user",
    content: userDisplayPrompt,
    context_text: selectedText || null,
    chapter_title: chapterTitle || null,
    model,
    mode,
  });

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const upstreamReader = upstream.body.getReader();

  const stream = new ReadableStream({
    async start(controller) {
      let fullReply = "";
      let buffer = "";
      let reportedPromptTokens = 0;
      let reportedCompletionTokens = 0;
      let reportedTotalTokens = 0;

      // Immediately announce session & retrieved scope so client stays in sync
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            sessionId: activeSession.id,
            model,
            readScopeLabel,
          })}\n\n`
        )
      );

      try {
        while (true) {
          const { done, value } = await upstreamReader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || !trimmed.startsWith("data:")) continue;
            const payload = trimmed.slice(5).trim();
            if (payload === "[DONE]") continue;

            try {
              const json = JSON.parse(payload);
              const delta = json?.choices?.[0]?.delta?.content;
              if (typeof delta === "string" && delta.length > 0) {
                fullReply += delta;
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify({ delta })}\n\n`)
                );
              }
              if (json?.usage && typeof json.usage === "object") {
                const pt = Number(json.usage.prompt_tokens || 0);
                const ct = Number(json.usage.completion_tokens || 0);
                const tt = Number(json.usage.total_tokens || pt + ct);
                if (pt > 0) reportedPromptTokens = pt;
                if (ct > 0) reportedCompletionTokens = ct;
                if (tt > 0) reportedTotalTokens = tt;
              }
            } catch {
              // ignore non-JSON keepalive lines
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "流式读取中断";
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ error: msg })}\n\n`)
        );
      } finally {
        if (fullReply.trim()) {
          const finalCitations = selectMessageCitations(
            fullReply,
            retrievedCitations,
            mode
          );
          const hasExactUsage =
            reportedTotalTokens > 0 ||
            reportedPromptTokens > 0 ||
            reportedCompletionTokens > 0;
          const promptTokens = hasExactUsage
            ? reportedPromptTokens
            : estimatedPromptTokens;
          const completionTokens = hasExactUsage
            ? reportedCompletionTokens
            : estimateTokens(fullReply);
          const totalTokens = hasExactUsage
            ? Math.max(reportedTotalTokens, promptTokens + completionTokens)
            : promptTokens + completionTokens;

          const savedBot = insertAiMessage({
            book_id: book.id,
            session_id: activeSession.id,
            role: "assistant",
            content: fullReply,
            chapter_title: chapterTitle || null,
            model,
            mode,
            citations: finalCitations,
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            total_tokens: totalTokens,
            estimated_tokens: !hasExactUsage,
            retrieval_coverage: coverage,
          });

          if (summaryCacheKey && formattedContext.trim().length > 0) {
            saveCachedAiSummary(
              summaryCacheKey,
              book.id,
              JSON.stringify({
                content: fullReply,
                citations: finalCitations,
                coverage,
              })
            );
          }

          const bookUsage = getAiUsageStats(book.id);
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                meta: {
                  sessionId: activeSession.id,
                  messageId: savedBot.id,
                  model,
                  citations: finalCitations,
                  usage: {
                    prompt_tokens: promptTokens,
                    completion_tokens: completionTokens,
                    total_tokens: totalTokens,
                    estimated: !hasExactUsage,
                  },
                  bookUsage,
                  readScopeLabel,
                  coverage,
                  localAction: isLocalAction,
                },
              })}\n\n`
            )
          );
        }
        controller.enqueue(encoder.encode(`data: [DONE]\n\n`));
        controller.close();
      }
    },
  });

  return new NextResponse(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
