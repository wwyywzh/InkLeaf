import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import {
  getAiSessionById,
  getAiUsageStats,
  getBookById,
  listAiMessages,
  listAiSessions,
} from "@/lib/db";
import { AiMessage } from "@/lib/types";

export const runtime = "nodejs";

function sanitizeFilenamePart(value: string): string {
  return value
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
}

function encodeRfc5987Value(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function formatTimestamp(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function renderSessionMarkdown(
  bookTitle: string,
  bookAuthor: string,
  sessionTitle: string,
  messages: AiMessage[]
): string {
  const lines: string[] = [];
  lines.push(`# 《${bookTitle}》AI 伴读对话记录`);
  lines.push("");
  lines.push(`- **作者**：${bookAuthor || "未知作者"}`);
  lines.push(`- **会话**：${sessionTitle}`);
  lines.push(`- **导出时间**：${formatTimestamp(Date.now())}`);
  const totalTokens = messages.reduce((sum, m) => sum + (m.total_tokens || 0), 0);
  if (totalTokens > 0) {
    lines.push(`- **累计 Token**：${totalTokens.toLocaleString()}`);
  }
  lines.push("");
  lines.push("---");
  lines.push("");

  for (const msg of messages) {
    const roleLabel = msg.role === "user" ? "读者" : `AI 伴读${msg.model ? ` (${msg.model})` : ""}`;
    const metaParts = [formatTimestamp(msg.created_at)];
    if (msg.chapter_title) metaParts.push(msg.chapter_title);
    if (msg.role === "assistant" && msg.total_tokens && msg.total_tokens > 0) {
      metaParts.push(
        `${msg.estimated_tokens ? "约 " : ""}${msg.total_tokens} tokens`
      );
    }
    lines.push(`### ${roleLabel} · ${metaParts.join(" · ")}`);
    lines.push("");
    if (msg.context_text && msg.role === "user") {
      const quoted = msg.context_text
        .split(/\r?\n/)
        .map((l) => `> ${l}`)
        .join("\n");
      lines.push(quoted);
      lines.push("");
    }
    lines.push(msg.content);
    if (msg.role === "assistant" && msg.citations && msg.citations.length > 0) {
      lines.push("");
      lines.push("**原文出处：**");
      for (const c of msg.citations) {
        lines.push(
          `- **[${c.ref}] ${c.chapterTitle}${c.page ? `（第 ${c.page} 页）` : ""}**：${c.excerpt}`
        );
      }
    }
    lines.push("");
    lines.push("---");
    lines.push("");
  }

  return lines.join("\n");
}

export async function GET(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const bookId = req.nextUrl.searchParams.get("bookId")?.trim() || "";
  if (!bookId) {
    return NextResponse.json({ error: "缺少 bookId" }, { status: 400 });
  }
  const book = getBookById(bookId);
  if (!book) {
    return NextResponse.json({ error: "书籍不存在" }, { status: 404 });
  }

  const sessionId = req.nextUrl.searchParams.get("sessionId")?.trim() || "";
  const format =
    req.nextUrl.searchParams.get("format")?.toLowerCase() === "json"
      ? "json"
      : "md";
  const inline = req.nextUrl.searchParams.get("inline") === "1";

  const session = sessionId ? getAiSessionById(sessionId) : null;
  if (sessionId && (!session || session.book_id !== bookId)) {
    return NextResponse.json({ error: "会话不存在" }, { status: 404 });
  }

  const messages = listAiMessages(bookId, 500, session?.id);
  const sessions = session ? [session] : listAiSessions(bookId, true);
  const usage = getAiUsageStats(bookId);

  const cleanBook = sanitizeFilenamePart(book.title).slice(0, 60) || "book";
  const cleanSession = session
    ? `-${sanitizeFilenamePart(session.title).slice(0, 30)}`
    : "";
  const ext = format === "json" ? "json" : "md";
  const filename = `${cleanBook}${cleanSession}-ai-chat.${ext}`;

  const body =
    format === "json"
      ? JSON.stringify(
          {
            exported_at: new Date().toISOString(),
            book: {
              id: book.id,
              title: book.title,
              author: book.author,
              format: book.format || "epub",
            },
            session: session || null,
            sessions,
            usage,
            messages,
          },
          null,
          2
        )
      : renderSessionMarkdown(
          book.title,
          book.author,
          session?.title || "全部会话",
          messages
        );

  const headers: Record<string, string> = {
    "Content-Type":
      format === "json"
        ? "application/json; charset=utf-8"
        : "text/markdown; charset=utf-8",
    "Cache-Control": "no-store",
  };

  if (!inline) {
    headers["Content-Disposition"] = `attachment; filename="ai-chat.${ext}"; filename*=UTF-8''${encodeRfc5987Value(
      filename
    )}`;
  }

  return new NextResponse(body, { status: 200, headers });
}
