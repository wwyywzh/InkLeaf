"use client";

import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  BarChart3,
  BookMarked,
  BookOpenText,
  Check,
  Copy,
  Download,
  HelpCircle,
  History,
  ListTree,
  Loader2,
  MapPin,
  MessageSquarePlus,
  MessagesSquare,
  Pencil,
  Send,
  Settings,
  Shield,
  ShieldOff,
  Sparkles,
  Square,
  Trash2,
  Users,
  X,
} from "lucide-react";
import {
  AiCitation,
  AiMessage,
  AiMode,
  AiModelProfilePublic,
  AiSession,
  AiUsageStats,
} from "@/lib/types";

export interface PendingAiAction {
  mode: "explain" | "translate" | "simplify" | "chat";
  selectedText: string;
  ts: number;
}

interface AiDrawerProps {
  open: boolean;
  onClose: () => void;
  bookId: string;
  bookTitle: string;
  chapterTitle: string;
  spineIndex: number;
  pendingAction: PendingAiAction | null;
  onPendingActionConsumed: () => void;
  onOpenSettings: () => void;
  onNavigateToCitation?: (citation: AiCitation) => void;
  settingsVersion?: number;
  getVisibleText?: () => string;
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString();
}

function renderMessageWithCitations(
  content: string,
  citations: AiCitation[] | undefined,
  onJump: (citation: AiCitation) => void
): ReactNode {
  if (!citations || citations.length === 0) {
    return content;
  }
  const byRef = new Map<string, AiCitation>();
  for (const c of citations) {
    byRef.set(c.ref.toUpperCase(), c);
  }

  const tokenRe = /([\[【][^\]】]{1,36}[\]】])/g;
  const parts = content.split(tokenRe);
  return parts.map((part, idx) => {
    const match = part.match(/^[\[【]([^\]】]+)[\]】]$/);
    if (!match) return <span key={idx}>{part}</span>;
    const refs = match[1].match(/S\d+/gi);
    if (!refs || refs.length === 0) return <span key={idx}>{part}</span>;

    const validCitations = refs
      .map((r) => byRef.get(r.toUpperCase()))
      .filter((c): c is AiCitation => Boolean(c));
    if (validCitations.length === 0) return <span key={idx}>{part}</span>;

    return (
      <span key={idx} className="inline-flex items-center gap-0.5 mx-0.5 align-baseline">
        {validCitations.map((citation, cIdx) => (
          <button
            key={`${citation.ref}-${cIdx}`}
            type="button"
            onClick={() => onJump(citation)}
            title={`跳转至原文：${citation.chapterTitle}${
              citation.page ? `（第 ${citation.page} 页）` : ""
            } — ${citation.excerpt}`}
            className="inline-flex items-center px-1.5 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-strong)] hover:bg-[var(--accent)] hover:text-[var(--accent-contrast)] hover:border-[var(--accent)] text-[10px] font-mono font-semibold leading-none transition-colors cursor-pointer"
          >
            {citation.ref}
          </button>
        ))}
      </span>
    );
  });
}

export function AiDrawer({
  open,
  onClose,
  bookId,
  bookTitle,
  chapterTitle,
  spineIndex,
  pendingAction,
  onPendingActionConsumed,
  onOpenSettings,
  onNavigateToCitation,
  settingsVersion = 0,
  getVisibleText,
}: AiDrawerProps) {
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [sessions, setSessions] = useState<AiSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [usage, setUsage] = useState<AiUsageStats | null>(null);
  const [profiles, setProfiles] = useState<AiModelProfilePublic[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");

  const [loadingHistory, setLoadingHistory] = useState(false);
  const [input, setInput] = useState("");
  const [quoteText, setQuoteText] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState("");

  // Phase 8 controls
  const [retrievalScope, setRetrievalScope] = useState<"book" | "chapter">("book");
  const [spoilerFree, setSpoilerFree] = useState(true);
  const [spoilerGranularity, setSpoilerGranularity] = useState<
    "sentence" | "chapter"
  >("sentence");
  const [subPanel, setSubPanel] = useState<"none" | "sessions" | "usage" | "export">(
    "none"
  );
  const [showArchived, setShowArchived] = useState(false);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [copiedExport, setCopiedExport] = useState(false);
  const [expandedCitations, setExpandedCitations] = useState<Record<string, boolean>>(
    {}
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const loadProfiles = useCallback(async () => {
    try {
      const res = await fetch("/api/settings", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.ai) {
        const list: AiModelProfilePublic[] = Array.isArray(data.ai.profiles)
          ? data.ai.profiles
          : [];
        setProfiles(list);
        setSelectedProfileId((prev) =>
          prev && list.some((p) => p.id === prev)
            ? prev
            : data.ai.activeProfileId || list[0]?.id || ""
        );
        if (
          data.ai.spoilerGranularity === "chapter" ||
          data.ai.spoilerGranularity === "sentence"
        ) {
          setSpoilerGranularity(data.ai.spoilerGranularity);
        }
      }
    } catch {
      // ignore offline
    }
  }, []);

  const loadSessionMessages = useCallback(
    async (targetSessionId?: string) => {
      setLoadingHistory(true);
      try {
        const qs = new URLSearchParams({ bookId });
        if (targetSessionId) qs.set("sessionId", targetSessionId);
        const res = await fetch(`/api/ai/messages?${qs.toString()}`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const data = await res.json();
        if (typeof data.sessionId === "string") {
          setActiveSessionId(data.sessionId);
        }
        if (Array.isArray(data.messages)) setMessages(data.messages);
        if (Array.isArray(data.sessions)) setSessions(data.sessions);
        if (data.usage) setUsage(data.usage);
      } catch {
        // ignore
      } finally {
        setLoadingHistory(false);
      }
    },
    [bookId]
  );

  useEffect(() => {
    if (!open) return;
    void loadProfiles();
  }, [open, settingsVersion, loadProfiles]);

  useEffect(() => {
    if (!open) return;
    void loadSessionMessages(activeSessionId || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, bookId]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, streaming]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || null,
    [sessions, activeSessionId]
  );

  const visibleSessions = useMemo(
    () =>
      showArchived ? sessions : sessions.filter((s) => !s.archived || s.id === activeSessionId),
    [sessions, showArchived, activeSessionId]
  );

  const archivedCount = useMemo(
    () => sessions.filter((s) => s.archived).length,
    [sessions]
  );

  function handleStopStream() {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  }

  async function handleSwitchModel(nextProfileId: string) {
    setSelectedProfileId(nextProfileId);
    try {
      await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ai: { activeProfileId: nextProfileId } }),
      });
    } catch {
      // keep local override even if save fails transiently
    }
  }

  async function handleCreateSession() {
    if (streaming) return;
    try {
      const res = await fetch("/api/ai/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookId, title: "新对话" }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.sessions)) setSessions(data.sessions);
      if (data.session?.id) {
        setActiveSessionId(data.session.id);
        setMessages([]);
        setSubPanel("none");
      }
    } catch {
      // ignore
    }
  }

  async function handleSelectSession(sessionId: string) {
    if (streaming) return;
    setActiveSessionId(sessionId);
    setSubPanel("none");
    await loadSessionMessages(sessionId);
  }

  async function handleToggleArchiveSession(session: AiSession) {
    try {
      const res = await fetch("/api/ai/sessions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: session.id,
          archived: !session.archived,
        }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.sessions)) {
        const nextSessions: AiSession[] = data.sessions;
        setSessions(nextSessions);
        // If archiving the active session, switch to another active session if available
        if (!session.archived && session.id === activeSessionId) {
          const fallback = nextSessions.find((s) => !s.archived);
          if (fallback) {
            setActiveSessionId(fallback.id);
            await loadSessionMessages(fallback.id);
          }
        }
      }
    } catch {
      // ignore
    }
  }

  async function handleRenameSession(sessionId: string) {
    const clean = renameDraft.trim();
    setRenamingSessionId(null);
    if (!clean) return;
    try {
      const res = await fetch("/api/ai/sessions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, title: clean }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.sessions)) setSessions(data.sessions);
    } catch {
      // ignore
    }
  }

  async function handleDeleteSession(sessionId: string) {
    if (!window.confirm("删除该对话会话及其中所有消息？")) return;
    try {
      const res = await fetch(
        `/api/ai/sessions?sessionId=${encodeURIComponent(sessionId)}`,
        { method: "DELETE" }
      );
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.sessions)) setSessions(data.sessions);
      if (data.usage) setUsage(data.usage);
      if (sessionId === activeSessionId) {
        const next = (data.sessions || []).find((s: AiSession) => !s.archived);
        if (next) {
          setActiveSessionId(next.id);
          await loadSessionMessages(next.id);
        } else {
          setActiveSessionId("");
          await loadSessionMessages();
        }
      }
    } catch {
      // ignore
    }
  }

  async function handleCopyExportMarkdown() {
    try {
      const qs = new URLSearchParams({ bookId, format: "md", inline: "1" });
      if (activeSessionId) qs.set("sessionId", activeSessionId);
      const res = await fetch(`/api/ai/export?${qs.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const text = await res.text();
      let copied = false;
      if (navigator.clipboard?.writeText && window.isSecureContext) {
        try {
          await navigator.clipboard.writeText(text);
          copied = true;
        } catch {
          // fall back to execCommand
        }
      }
      if (!copied) {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand("copy");
        document.body.removeChild(ta);
      }
      if (copied) {
        setCopiedExport(true);
        setTimeout(() => setCopiedExport(false), 1800);
      }
    } catch {
      // ignore
    }
  }

  function handleJumpCitation(citation: AiCitation) {
    onNavigateToCitation?.(citation);
  }

  async function runAiRequest(params: {
    mode: AiMode;
    question?: string;
    selectedText?: string;
    displayLabel?: string;
  }) {
    if (streaming) return;
    setError("");
    setSubPanel("none");
    setStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    const defaultLabels: Partial<Record<AiMode, string>> = {
      chapter_summary: `总结本章${chapterTitle ? `：${chapterTitle}` : ""}`,
      recap: `前情提要${spoilerFree ? "（防剧透）" : ""}`,
      characters: `角色关系梳理${spoilerFree ? "（防剧透）" : ""}`,
      quiz: `章节测验${chapterTitle ? `：${chapterTitle}` : ""}`,
      glossary: `核心术语表${spoilerFree ? "（防剧透）" : ""}`,
    };

    const userBubbleText =
      params.displayLabel ||
      params.question ||
      defaultLabels[params.mode] ||
      params.selectedText ||
      "";

    const tempUserId = `u-${Date.now()}`;
    const tempBotId = `a-${Date.now() + 1}`;
    let receivedAnyDelta = false;

    setMessages((prev) => [
      ...prev,
      {
        id: tempUserId,
        book_id: bookId,
        session_id: activeSessionId || undefined,
        role: "user",
        content: userBubbleText,
        context_text: params.selectedText || null,
        chapter_title: chapterTitle,
        mode: params.mode,
        created_at: Date.now(),
      },
      {
        id: tempBotId,
        book_id: bookId,
        session_id: activeSessionId || undefined,
        role: "assistant",
        content: "",
        chapter_title: chapterTitle,
        mode: params.mode,
        created_at: Date.now(),
      },
    ]);

    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          bookId,
          sessionId: activeSessionId || undefined,
          profileId: selectedProfileId || undefined,
          mode: params.mode,
          question: params.question || "",
          selectedText: params.selectedText || "",
          chapterTitle,
          spineIndex,
          scope: retrievalScope,
          spoilerFree,
          spoilerGranularity,
          visibleText:
            typeof getVisibleText === "function" ? getVisibleText() || "" : "",
        }),
      });

      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `请求失败 (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === "[DONE]") continue;
          try {
            const parsed = JSON.parse(payload);
            if (parsed.error) {
              setError(parsed.error);
            } else if (typeof parsed.delta === "string") {
              if (parsed.delta.length > 0) receivedAnyDelta = true;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === tempBotId
                    ? { ...m, content: m.content + parsed.delta }
                    : m
                )
              );
            } else if (parsed.sessionId && !parsed.meta) {
              setActiveSessionId(parsed.sessionId);
            } else if (parsed.meta) {
              const meta = parsed.meta;
              if (typeof meta.sessionId === "string") {
                setActiveSessionId(meta.sessionId);
              }
              if (meta.bookUsage) {
                setUsage(meta.bookUsage);
              }
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === tempBotId
                    ? {
                        ...m,
                        id: meta.messageId || m.id,
                        session_id: meta.sessionId || m.session_id,
                        model: meta.model || m.model,
                        citations: Array.isArray(meta.citations)
                          ? meta.citations
                          : m.citations,
                        prompt_tokens: meta.usage?.prompt_tokens ?? 0,
                        completion_tokens: meta.usage?.completion_tokens ?? 0,
                        total_tokens: meta.usage?.total_tokens ?? 0,
                        estimated_tokens: Boolean(meta.usage?.estimated),
                        retrieval_coverage:
                          meta.coverage !== undefined
                            ? meta.coverage
                            : m.retrieval_coverage ?? null,
                      }
                    : m
                )
              );
            }
          } catch {
            // ignore keepalive
          }
        }
      }

      // Refresh session list quietly so titles & token counts stay up-to-date
      fetch(`/api/ai/sessions?bookId=${encodeURIComponent(bookId)}`, {
        cache: "no-store",
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (Array.isArray(d?.sessions)) setSessions(d.sessions);
          if (d?.usage) setUsage(d.usage);
        })
        .catch(() => {});
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        if (!receivedAnyDelta) {
          setMessages((prev) =>
            prev.filter((m) => m.id !== tempBotId && m.id !== tempUserId)
          );
        }
        return;
      }
      const msg = err instanceof Error ? err.message : "AI 请求失败";
      setError(msg);
      if (!receivedAnyDelta) {
        setMessages((prev) =>
          prev.filter((m) => m.id !== tempBotId && m.id !== tempUserId)
        );
        if (params.mode === "chat") {
          setInput(params.question || "");
          if (params.selectedText) setQuoteText(params.selectedText);
        }
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setStreaming(false);
    }
  }

  // Triggered when user clicks Explain / Translate / Simplify / Ask AI from text selection
  useEffect(() => {
    if (!open || !pendingAction) return;
    const action = pendingAction;
    onPendingActionConsumed();

    if (action.mode === "chat") {
      setQuoteText(action.selectedText);
    } else {
      const labelMap = {
        explain: `解释：「${action.selectedText.slice(0, 60)}${
          action.selectedText.length > 60 ? "…" : ""
        }」`,
        translate: `翻译：「${action.selectedText.slice(0, 60)}${
          action.selectedText.length > 60 ? "…" : ""
        }」`,
        simplify: `提炼：「${action.selectedText.slice(0, 60)}${
          action.selectedText.length > 60 ? "…" : ""
        }」`,
      };
      void runAiRequest({
        mode: action.mode,
        selectedText: action.selectedText,
        displayLabel: labelMap[action.mode],
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pendingAction]);

  async function handleClearCurrentSession() {
    if (!window.confirm("清空当前会话中的 AI 对话记录？")) return;
    const qs = new URLSearchParams({ bookId });
    if (activeSessionId) qs.set("sessionId", activeSessionId);
    const res = await fetch(`/api/ai/messages?${qs.toString()}`, {
      method: "DELETE",
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      setMessages([]);
      if (Array.isArray(data.sessions)) setSessions(data.sessions);
      if (data.usage) setUsage(data.usage);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const q = input.trim();
    if (!q || streaming) return;
    const quote = quoteText;
    setInput("");
    setQuoteText("");
    void runAiRequest({
      mode: "chat",
      question: q,
      selectedText: quote,
      displayLabel: q,
    });
  }

  if (!open) return null;

  const exportQuery = new URLSearchParams({ bookId });
  if (activeSessionId) exportQuery.set("sessionId", activeSessionId);

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div
        className="fixed inset-0 bg-black/35 backdrop-blur-[1px]"
        onClick={onClose}
      />

      <aside className="relative z-10 w-[94vw] max-w-[440px] h-full bg-[var(--bg-card)] text-[var(--text-ink)] border-l border-[var(--border-subtle)] shadow-2xl flex flex-col safe-top safe-bottom">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-4 h-4 text-[var(--text-ink)] shrink-0" />
              <div className="min-w-0">
                <h3 className="text-sm font-semibold leading-tight truncate">
                  {activeSession && activeSession.title !== "新对话"
                    ? activeSession.title
                    : "AI 伴读助手"}
                </h3>
                <p className="text-[11px] text-[var(--text-muted)] truncate">
                  {chapterTitle || bookTitle}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  setSubPanel((p) => (p === "sessions" ? "none" : "sessions"))
                }
                className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                  subPanel === "sessions"
                    ? "bg-[var(--accent-soft)] text-[var(--text-ink)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)]"
                }`}
                title="会话列表与归档"
              >
                <MessagesSquare className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={handleCreateSession}
                disabled={streaming}
                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                title="新建对话"
              >
                <MessageSquarePlus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() =>
                  setSubPanel((p) => (p === "usage" ? "none" : "usage"))
                }
                className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                  subPanel === "usage"
                    ? "bg-[var(--accent-soft)] text-[var(--text-ink)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)]"
                }`}
                title="Token 用量统计"
              >
                <BarChart3 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() =>
                  setSubPanel((p) => (p === "export" ? "none" : "export"))
                }
                className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                  subPanel === "export"
                    ? "bg-[var(--accent-soft)] text-[var(--text-ink)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)]"
                }`}
                title="导出对话"
              >
                <Download className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                title="配置多模型"
              >
                <Settings className="w-4 h-4" />
              </button>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearCurrentSession}
                  className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                  title="清空当前会话"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                aria-label="关闭 AI 伴读"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Model Quick Switcher + Token Badge */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <select
                value={selectedProfileId}
                disabled={streaming || profiles.length === 0}
                onChange={(e) => void handleSwitchModel(e.target.value)}
                aria-label="快速切换 AI 模型"
                className="max-w-full truncate px-2 py-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-paper)] text-[11px] font-medium text-[var(--text-ink)] focus:outline-none focus:border-[var(--border-strong)] cursor-pointer"
              >
                {profiles.length === 0 ? (
                  <option value="">未配置模型</option>
                ) : (
                  profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.model || "未填模型"})
                    </option>
                  ))
                )}
              </select>
            </div>
            {usage && usage.total_tokens > 0 && (
              <button
                type="button"
                onClick={() =>
                  setSubPanel((p) => (p === "usage" ? "none" : "usage"))
                }
                className="shrink-0 text-[10px] tabular-nums px-2 py-0.5 rounded-full border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:border-[var(--border-strong)] cursor-pointer"
                title="查看本书 Token 用量详情"
              >
                {formatCompactTokens(usage.total_tokens)} tok
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Sub-panels: Sessions / Usage / Export */}
        {subPanel === "sessions" && (
          <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/80 px-4 py-3 space-y-2.5 max-h-64 overflow-y-auto">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold">本书对话会话</span>
              <div className="flex items-center gap-2">
                {archivedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowArchived((v) => !v)}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] underline cursor-pointer"
                  >
                    {showArchived ? "隐藏归档" : `查看归档 (${archivedCount})`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCreateSession}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] text-[11px] font-medium cursor-pointer"
                >
                  <MessageSquarePlus className="w-3 h-3" />
                  新对话
                </button>
              </div>
            </div>

            {visibleSessions.length === 0 ? (
              <p className="text-[11px] text-[var(--text-muted)] py-2">
                暂无会话，点击「新对话」开始。
              </p>
            ) : (
              <div className="space-y-1">
                {visibleSessions.map((s) => {
                  const isActive = s.id === activeSessionId;
                  const isRenaming = renamingSessionId === s.id;
                  return (
                    <div
                      key={s.id}
                      className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-xs transition-colors ${
                        isActive
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {isRenaming ? (
                        <form
                          className="flex-1 flex items-center gap-1"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleRenameSession(s.id);
                          }}
                        >
                          <input
                            type="text"
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onBlur={() => void handleRenameSession(s.id)}
                            className="flex-1 px-1.5 py-0.5 rounded border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none"
                          />
                        </form>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleSelectSession(s.id)}
                          className="flex-1 min-w-0 text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium truncate">{s.title}</span>
                            {s.archived && (
                              <span className="px-1 py-0.5 rounded bg-[var(--bg-muted)] text-[9px] text-[var(--text-muted)] shrink-0">
                                已归档
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-[var(--text-muted)] tabular-nums mt-0.5">
                            {s.message_count} 条消息
                            {s.total_tokens > 0
                              ? ` · ${formatCompactTokens(s.total_tokens)} tok`
                              : ""}
                          </div>
                        </button>
                      )}
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingSessionId(s.id);
                            setRenameDraft(s.title);
                          }}
                          className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
                          title="重命名"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleArchiveSession(s)}
                          className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
                          title={s.archived ? "取消归档" : "归档会话"}
                        >
                          {s.archived ? (
                            <ArchiveRestore className="w-3 h-3" />
                          ) : (
                            <Archive className="w-3 h-3" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteSession(s.id)}
                          className="p-1 rounded hover:bg-red-500/10 text-[var(--text-muted)] hover:text-red-500 cursor-pointer"
                          title="删除会话"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {subPanel === "usage" && (
          <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/80 px-4 py-3 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold">本书 Token 用量统计</span>
              <button
                type="button"
                onClick={() => setSubPanel("none")}
                className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
              >
                收起
              </button>
            </div>
            {usage && usage.message_count > 0 ? (
              <>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2">
                    <div className="text-[10px] text-[var(--text-muted)]">总计</div>
                    <div className="text-xs font-semibold tabular-nums mt-0.5">
                      {usage.total_tokens.toLocaleString()}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2">
                    <div className="text-[10px] text-[var(--text-muted)]">输入</div>
                    <div className="text-xs font-medium tabular-nums mt-0.5">
                      {usage.prompt_tokens.toLocaleString()}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2">
                    <div className="text-[10px] text-[var(--text-muted)]">输出</div>
                    <div className="text-xs font-medium tabular-nums mt-0.5">
                      {usage.completion_tokens.toLocaleString()}
                    </div>
                  </div>
                </div>
                {usage.by_model.length > 0 && (
                  <div className="space-y-1">
                    {usage.by_model.map((row) => (
                      <div
                        key={row.model}
                        className="flex items-center justify-between text-[11px] text-[var(--text-soft)]"
                      >
                        <span className="font-mono truncate max-w-[58%]">
                          {row.model}
                        </span>
                        <span className="tabular-nums text-[var(--text-muted)]">
                          {row.total_tokens.toLocaleString()} tok · {row.messages} 次
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <p className="text-[11px] text-[var(--text-muted)]">
                本书暂无 AI 调用记录。
              </p>
            )}
          </div>
        )}

        {subPanel === "export" && (
          <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/80 px-4 py-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold">导出当前对话</span>
              <button
                type="button"
                onClick={() => setSubPanel("none")}
                className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
              >
                收起
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              <a
                href={`/api/ai/export?${exportQuery.toString()}&format=md`}
                download
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[11px] font-medium"
              >
                <Download className="w-3.5 h-3.5" />
                下载 Markdown
              </a>
              <a
                href={`/api/ai/export?${exportQuery.toString()}&format=json`}
                download
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[11px] font-medium"
              >
                <Download className="w-3.5 h-3.5" />
                下载 JSON
              </a>
              <button
                type="button"
                onClick={() => void handleCopyExportMarkdown()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[11px] cursor-pointer"
              >
                {copiedExport ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedExport ? "已复制" : "复制 MD"}
              </button>
            </div>
          </div>
        )}

        {/* Quick Action Study Chips */}
        <div className="flex items-center gap-1.5 px-4 py-2 border-b border-[var(--border-subtle)]/70 overflow-x-auto">
          <button
            type="button"
            disabled={streaming}
            onClick={() => void runAiRequest({ mode: "chapter_summary" })}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border border-[var(--border-subtle)] text-[var(--text-soft)] hover:border-[var(--border-strong)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] shrink-0 transition-colors cursor-pointer disabled:opacity-50"
          >
            <BookMarked className="w-3 h-3" />
            总结本章
          </button>
          <button
            type="button"
            disabled={streaming}
            onClick={() => void runAiRequest({ mode: "recap" })}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border border-[var(--border-subtle)] text-[var(--text-soft)] hover:border-[var(--border-strong)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] shrink-0 transition-colors cursor-pointer disabled:opacity-50"
          >
            <History className="w-3 h-3" />
            前情提要
          </button>
          <button
            type="button"
            disabled={streaming}
            onClick={() => void runAiRequest({ mode: "characters" })}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border border-[var(--border-subtle)] text-[var(--text-soft)] hover:border-[var(--border-strong)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] shrink-0 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Users className="w-3 h-3" />
            角色关系
          </button>
          <button
            type="button"
            disabled={streaming}
            onClick={() => void runAiRequest({ mode: "quiz" })}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border border-[var(--border-subtle)] text-[var(--text-soft)] hover:border-[var(--border-strong)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] shrink-0 transition-colors cursor-pointer disabled:opacity-50"
          >
            <HelpCircle className="w-3 h-3" />
            章节测验
          </button>
          <button
            type="button"
            disabled={streaming}
            onClick={() => void runAiRequest({ mode: "glossary" })}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border border-[var(--border-subtle)] text-[var(--text-soft)] hover:border-[var(--border-strong)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] shrink-0 transition-colors cursor-pointer disabled:opacity-50"
          >
            <ListTree className="w-3 h-3" />
            术语表
          </button>
        </div>

        {/* Messages */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
          {loadingHistory ? (
            <div className="py-12 flex items-center justify-center text-xs text-[var(--text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin mr-1.5" />
              加载对话记录…
            </div>
          ) : messages.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <Sparkles className="w-6 h-6 text-[var(--text-muted)] mx-auto" />
              <p className="text-sm font-medium">随时向 AI 伴读提问</p>
              <p className="text-xs text-[var(--text-muted)] leading-relaxed max-w-xs mx-auto">
                默认开启全书已读范围检索与严防剧透；回答将附带可点击的原文出处，一键跳回对应段落。
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const hasCitations =
                msg.role === "assistant" &&
                Array.isArray(msg.citations) &&
                msg.citations.length > 0;
              const isExpanded = Boolean(expandedCitations[msg.id]);
              const displayedCitations = hasCitations
                ? isExpanded
                  ? msg.citations!
                  : msg.citations!.slice(0, 3)
                : [];

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.role === "user" ? "items-end" : "items-start"
                  }`}
                >
                  <div
                    className={`max-w-[92%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                      msg.role === "user"
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] rounded-br-sm"
                        : "bg-[var(--accent-soft)] rounded-bl-sm"
                    }`}
                  >
                    {msg.context_text && msg.role === "user" && (
                      <div className="text-[11px] opacity-80 border-l-2 border-current/40 pl-2 mb-1.5 line-clamp-2">
                        {msg.context_text}
                      </div>
                    )}
                    {msg.content ? (
                      msg.role === "assistant" ? (
                        renderMessageWithCitations(
                          msg.content,
                          msg.citations,
                          handleJumpCitation
                        )
                      ) : (
                        msg.content
                      )
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs opacity-70">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        思考中…
                      </span>
                    )}

                    {/* Clickable Source Citations Strip */}
                    {hasCitations && (
                      <div className="mt-2.5 pt-2 border-t border-[var(--border-subtle)]/80 space-y-1.5">
                        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                          <span className="inline-flex items-center gap-1 font-medium">
                            <MapPin className="w-3 h-3" />
                            原文出处（点击跳转）
                          </span>
                          {msg.citations!.length > 3 && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedCitations((prev) => ({
                                  ...prev,
                                  [msg.id]: !prev[msg.id],
                                }))
                              }
                              className="underline hover:text-[var(--text-ink)] cursor-pointer"
                            >
                              {isExpanded
                                ? "收起"
                                : `展开全部 (${msg.citations!.length})`}
                            </button>
                          )}
                        </div>
                        <div className="space-y-1">
                          {displayedCitations.map((c) => (
                            <button
                              key={c.ref}
                              type="button"
                              onClick={() => handleJumpCitation(c)}
                              className="w-full text-left px-2 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)]/90 hover:border-[var(--border-strong)] hover:bg-[var(--bg-card)] transition-colors cursor-pointer"
                            >
                              <div className="flex items-center gap-1.5 text-[11px]">
                                <span className="px-1 py-0.5 rounded bg-[var(--accent-soft)] font-mono text-[10px] font-semibold shrink-0">
                                  {c.ref}
                                </span>
                                <span className="font-medium truncate text-[var(--text-ink)]">
                                  {c.chapterTitle}
                                  {c.page ? ` · 第 ${c.page} 页` : ""}
                                </span>
                              </div>
                              <p className="text-[11px] text-[var(--text-muted)] line-clamp-2 mt-0.5 leading-snug">
                                {c.excerpt}
                              </p>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Subtle model & token metadata below assistant bubble */}
                  {msg.role === "assistant" &&
                    msg.content &&
                    (msg.model || (msg.total_tokens && msg.total_tokens > 0)) && (
                      <div className="mt-1 px-1 flex items-center gap-2 text-[10px] text-[var(--text-muted)] tabular-nums">
                        {msg.model && <span className="font-mono">{msg.model}</span>}
                        {msg.total_tokens && msg.total_tokens > 0 ? (
                          <span>
                            {msg.estimated_tokens ? "约 " : ""}
                            {msg.total_tokens.toLocaleString()} tok
                          </span>
                        ) : null}
                      </div>
                    )}
                  {msg.role === "assistant" && msg.retrieval_coverage && (
                    <div
                      className="mt-0.5 px-1 text-[10px] text-[var(--text-muted)] truncate max-w-[92%]"
                      title={msg.retrieval_coverage.summary}
                    >
                      {msg.retrieval_coverage.summary}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {error && (
            <div className="p-3 rounded-lg bg-red-500/10 text-red-600 dark:text-red-400 text-xs space-y-1.5">
              <p>{error}</p>
              <button
                type="button"
                onClick={onOpenSettings}
                className="underline font-medium cursor-pointer"
              >
                前往配置 AI 接口
              </button>
            </div>
          )}
        </div>

        {/* Input Area + Scope & Anti-Spoiler Bar */}
        <form
          onSubmit={handleSubmit}
          className="p-3 border-t border-[var(--border-subtle)] space-y-2"
        >
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] p-0.5 bg-[var(--bg-paper)]">
              <button
                type="button"
                onClick={() => setRetrievalScope("book")}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                  retrievalScope === "book"
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                    : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                }`}
                title="跨已读章节语义检索相关段落"
              >
                <BookOpenText className="w-3 h-3" />
                全书检索
              </button>
              <button
                type="button"
                onClick={() => setRetrievalScope("chapter")}
                className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                  retrievalScope === "chapter"
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                    : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                }`}
                title="仅基于当前章节/当前页"
              >
                当前章节
              </button>
            </div>

            <div className="flex items-center gap-1">
              {spoilerFree && (
                <button
                  type="button"
                  onClick={() => {
                    const next =
                      spoilerGranularity === "sentence" ? "chapter" : "sentence";
                    setSpoilerGranularity(next);
                    fetch("/api/settings", {
                      method: "PUT",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        ai: { spoilerGranularity: next },
                      }),
                    }).catch(() => {});
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  title={
                    spoilerGranularity === "sentence"
                      ? "防剧透边界：精确到当前页最后一句（点击切换为整章）"
                      : "防剧透边界：当前章整章可读（点击切换为当前页末句）"
                  }
                >
                  {spoilerGranularity === "sentence" ? "按句" : "按章"}
                </button>
              )}
              <button
                type="button"
                onClick={() => setSpoilerFree((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border transition-colors cursor-pointer ${
                  spoilerFree
                    ? "border-[var(--border-strong)] bg-[var(--accent-soft)] text-[var(--text-ink)] font-medium"
                    : "border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                }`}
                title={
                  spoilerFree
                    ? "已开启严防剧透：仅检索当前阅读进度之前的内容"
                    : "防剧透已关闭：允许检索全书所有章节"
                }
              >
                {spoilerFree ? (
                  <Shield className="w-3 h-3" />
                ) : (
                  <ShieldOff className="w-3 h-3" />
                )}
                {spoilerFree ? "严防剧透" : "全书无限制"}
              </button>
            </div>
          </div>

          {quoteText && (
            <div className="flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--accent-soft)] text-xs">
              <span className="line-clamp-2 text-[var(--text-muted)]">
                引用：「{quoteText}」
              </span>
              <button
                type="button"
                onClick={() => setQuoteText("")}
                className="p-0.5 hover:text-red-500 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="flex items-end gap-2">
            <textarea
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit(e);
                }
              }}
              placeholder={
                retrievalScope === "book"
                  ? spoilerFree
                    ? "针对已读内容提问（自动检索原文并防剧透）…"
                    : "针对全书提问（自动检索原文出处）…"
                  : "针对当前章节提问…"
              }
              className="flex-1 px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-transparent text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)] resize-none max-h-28"
            />
            {streaming ? (
              <button
                type="button"
                onClick={handleStopStream}
                className="p-2.5 rounded-lg bg-zinc-700 hover:bg-zinc-800 text-white transition-colors cursor-pointer shrink-0"
                aria-label="停止生成"
                title="停止生成"
              >
                <Square className="w-4 h-4 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="p-2.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-[var(--accent-contrast)] transition-colors cursor-pointer shrink-0"
                aria-label="发送"
              >
                <Send className="w-4 h-4" />
              </button>
            )}
          </div>
        </form>
      </aside>
    </div>
  );
}
