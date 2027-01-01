"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  FileJson,
  FileSpreadsheet,
  FileText,
  Highlighter,
  Image as ImageIcon,
  Layers,
  Loader2,
  NotebookPen,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  HighlightColor,
  HighlightWithBook,
  NotesExportFormat,
} from "@/lib/types";
import { QuoteCardData } from "@/lib/quote-card";
import { AuthGate } from "./AuthGate";
import { QuoteCardModal } from "./QuoteCardModal";

interface BookNoteSummary {
  id: string;
  title: string;
  author: string;
  cover_path: string | null;
  format: string;
  count: number;
  note_count: number;
  latest_at: number;
}

interface NotesStats {
  totalHighlights: number;
  totalNotes: number;
  totalBooks: number;
  filteredCount: number;
}

const COLOR_OPTIONS: Array<{
  id: HighlightColor;
  label: string;
  dot: string;
  border: string;
}> = [
  { id: "yellow", label: "琥珀", dot: "bg-amber-300", border: "border-l-amber-400" },
  { id: "green", label: "青绿", dot: "bg-emerald-300", border: "border-l-emerald-400" },
  { id: "blue", label: "蔚蓝", dot: "bg-sky-300", border: "border-l-sky-400" },
  { id: "pink", label: "绯红", dot: "bg-rose-300", border: "border-l-rose-400" },
];

const COLOR_LABEL_MAP: Record<HighlightColor, string> = {
  yellow: "琥珀",
  green: "青绿",
  blue: "蔚蓝",
  pink: "绯红",
};

const COLOR_BORDER_MAP: Record<HighlightColor, string> = {
  yellow: "border-l-amber-400",
  green: "border-l-emerald-400",
  blue: "border-l-sky-400",
  pink: "border-l-rose-400",
};

type NotesSortMode = "updated" | "created" | "book";

function formatTimestamp(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function execCopyFallback(text: string): boolean {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "-9999px";
    ta.style.fontSize = "16px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return execCopyFallback(text);
    }
  }
  return execCopyFallback(text);
}

function formatExcerptForCopy(h: HighlightWithBook): string {
  const parts: string[] = [h.text.trim()];
  if (h.note.trim()) {
    parts.push(`批注：${h.note.trim()}`);
  }
  const attribution = [
    `《${h.book_title}》`,
    h.book_author && h.book_author !== "未知作者" ? h.book_author : "",
    h.chapter_title ? h.chapter_title : "",
  ]
    .filter(Boolean)
    .join(" · ");
  parts.push(`—— ${attribution}`);
  return parts.join("\n\n");
}

function buildQuickMarkdownFromHighlights(items: HighlightWithBook[]): string {
  const lines: string[] = ["# 墨笺阅读 · 读书笔记", ""];
  const byBook = new Map<string, HighlightWithBook[]>();
  for (const h of items) {
    const list = byBook.get(h.book_id) || [];
    list.push(h);
    byBook.set(h.book_id, list);
  }
  for (const list of byBook.values()) {
    const first = list[0];
    lines.push(`## 《${first.book_title}》`);
    lines.push("");
    for (const h of list) {
      if (h.chapter_title) {
        lines.push(`### ${h.chapter_title}`);
        lines.push("");
      }
      lines.push(
        h.text
          .trim()
          .split(/\r?\n/)
          .map((l) => `> ${l}`)
          .join("\n")
      );
      lines.push("");
      if (h.note.trim()) {
        lines.push(`**笔记**：${h.note.trim()}`);
        lines.push("");
      }
      lines.push(
        `<sub>标记：${COLOR_LABEL_MAP[h.color] || h.color} · 记录于 ${formatTimestamp(
          h.created_at
        )}</sub>`
      );
      lines.push("");
    }
    lines.push("---");
    lines.push("");
  }
  return lines.join("\n");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderHighlightedSnippet(text: string, query: string) {
  const q = query.trim();
  if (!q) return text;
  const re = new RegExp(`(${escapeRegExp(q)})`, "gi");
  const segments = text.split(re);
  if (segments.length <= 1) return text;
  return (
    <>
      {segments.map((seg, i) =>
        i % 2 === 1 ? (
          <mark
            key={i}
            className="bg-amber-300/60 dark:bg-amber-400/35 text-inherit rounded-xs px-0.5"
          >
            {seg}
          </mark>
        ) : (
          <span key={i}>{seg}</span>
        )
      )}
    </>
  );
}

export function NotesWorkspace() {
  const [highlights, setHighlights] = useState<HighlightWithBook[]>([]);
  const [books, setBooks] = useState<BookNoteSummary[]>([]);
  const [stats, setStats] = useState<NotesStats>({
    totalHighlights: 0,
    totalNotes: 0,
    totalBooks: 0,
    filteredCount: 0,
  });
  const [loading, setLoading] = useState(true);
  const [authLocked, setAuthLocked] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<string | null>(null);

  // Filters & view state
  const [query, setQuery] = useState("");
  const [selectedBookId, setSelectedBookId] = useState<string>("all");
  const [selectedColor, setSelectedColor] = useState<"all" | HighlightColor>("all");
  const [onlyWithNote, setOnlyWithNote] = useState(false);
  const [sortMode, setSortMode] = useState<NotesSortMode>("updated");

  // Inline note editing
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Export menu & copy Markdown state
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [includeAiQa, setIncludeAiQa] = useState(true);
  const [copyingExport, setCopyingExport] = useState(false);
  const [copyExportStatus, setCopyExportStatus] = useState<
    "idle" | "copied" | "failed"
  >("idle");
  const exportMenuRef = useRef<HTMLDivElement>(null);

  // Timers & per-highlight color request versioning
  const copyExportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedIdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const colorReqSeqRef = useRef<Map<string, number>>(new Map());

  // Quote card modal
  const [cardData, setCardData] = useState<QuoteCardData | null>(null);

  const showToast = useCallback((msg: string, ms = 2200) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), ms);
  }, []);

  useEffect(() => {
    return () => {
      if (copyExportTimerRef.current) clearTimeout(copyExportTimerRef.current);
      if (copiedIdTimerRef.current) clearTimeout(copiedIdTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const fetchNotes = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/notes", { cache: "no-store" });
      if (res.status === 401) {
        setAuthLocked(true);
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "加载笔记失败");
      }
      const data = await res.json();
      setHighlights(data.highlights || []);
      setBooks(data.books || []);
      if (data.stats) setStats(data.stats);
      setAuthLocked(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载笔记失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchNotes();
  }, [fetchNotes]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        exportMenuRef.current &&
        !exportMenuRef.current.contains(e.target as Node)
      ) {
        setExportMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExportMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [exportMenuOpen]);

  // Reconcile selectedBookId if its last highlight was deleted
  useEffect(() => {
    if (
      selectedBookId !== "all" &&
      !books.some((b) => b.id === selectedBookId)
    ) {
      setSelectedBookId("all");
    }
  }, [books, selectedBookId]);

  const recomputeSummaries = useCallback((nextHighlights: HighlightWithBook[]) => {
    const map = new Map<string, BookNoteSummary>();
    let totalNotes = 0;
    for (const h of nextHighlights) {
      const hasNote = h.note.trim().length > 0;
      if (hasNote) totalNotes += 1;
      const ts = Math.max(h.updated_at || 0, h.created_at || 0);
      const cur = map.get(h.book_id);
      if (!cur) {
        map.set(h.book_id, {
          id: h.book_id,
          title: h.book_title,
          author: h.book_author,
          cover_path: h.book_cover_path,
          format: h.book_format,
          count: 1,
          note_count: hasNote ? 1 : 0,
          latest_at: ts,
        });
      } else {
        cur.count += 1;
        if (hasNote) cur.note_count += 1;
        if (ts > cur.latest_at) cur.latest_at = ts;
      }
    }
    const nextBooks = Array.from(map.values()).sort(
      (a, b) => b.latest_at - a.latest_at
    );
    setBooks(nextBooks);
    setStats({
      totalHighlights: nextHighlights.length,
      totalNotes,
      totalBooks: nextBooks.length,
      filteredCount: nextHighlights.length,
    });
  }, []);

  const filteredHighlights = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = highlights.filter((h) => {
      if (selectedBookId !== "all" && h.book_id !== selectedBookId) return false;
      if (selectedColor !== "all" && h.color !== selectedColor) return false;
      if (onlyWithNote && !h.note.trim()) return false;
      if (!q) return true;
      return (
        h.text.toLowerCase().includes(q) ||
        h.note.toLowerCase().includes(q) ||
        h.chapter_title.toLowerCase().includes(q) ||
        h.book_title.toLowerCase().includes(q) ||
        h.book_author.toLowerCase().includes(q)
      );
    });

    if (sortMode === "created") {
      return [...list].sort((a, b) => b.created_at - a.created_at);
    }
    return [...list].sort(
      (a, b) =>
        (b.updated_at || b.created_at) - (a.updated_at || a.created_at)
    );
  }, [highlights, query, selectedBookId, selectedColor, onlyWithNote, sortMode]);

  const groupedByBook = useMemo(() => {
    if (sortMode !== "book") return null;
    const map = new Map<
      string,
      {
        bookId: string;
        bookTitle: string;
        bookAuthor: string;
        bookCoverPath: string | null;
        items: HighlightWithBook[];
      }
    >();
    for (const h of filteredHighlights) {
      const cur = map.get(h.book_id);
      if (!cur) {
        map.set(h.book_id, {
          bookId: h.book_id,
          bookTitle: h.book_title,
          bookAuthor: h.book_author,
          bookCoverPath: h.book_cover_path,
          items: [h],
        });
      } else {
        cur.items.push(h);
      }
    }
    return Array.from(map.values());
  }, [filteredHighlights, sortMode]);

  const hasActiveFilter = Boolean(
    query.trim() ||
      selectedBookId !== "all" ||
      selectedColor !== "all" ||
      onlyWithNote
  );

  function buildExportUrl(
    format: NotesExportFormat,
    inline = false,
    overrideBookId?: string
  ): string {
    const targetBookId = overrideBookId ?? selectedBookId;
    const hasExtraFilters = Boolean(
      query.trim() || selectedColor !== "all" || onlyWithNote
    );

    const params = new URLSearchParams();
    params.set("format", format);
    if (inline) params.set("inline", "1");
    if (!includeAiQa) params.set("ai", "0");
    else params.set("ai", "1");

    if (targetBookId !== "all" && !hasExtraFilters) {
      return `/api/books/${targetBookId}/export?${params.toString()}`;
    }

    if (targetBookId !== "all") params.set("bookId", targetBookId);
    if (selectedColor !== "all") params.set("color", selectedColor);
    if (onlyWithNote) params.set("hasNote", "1");
    if (query.trim()) params.set("q", query.trim());
    return `/api/notes/export?${params.toString()}`;
  }

  async function handleCopyMarkdownExport() {
    setCopyingExport(true);
    setCopyExportStatus("idle");

    // On HTTP LAN origins (!isSecureContext), copy synchronously inside the user gesture
    if (!window.isSecureContext) {
      const ok = execCopyFallback(
        buildQuickMarkdownFromHighlights(filteredHighlights)
      );
      setCopyingExport(false);
      setCopyExportStatus(ok ? "copied" : "failed");
      showToast(ok ? "已复制 Markdown 到剪贴板" : "复制失败，请使用导出下载");
      if (copyExportTimerRef.current) clearTimeout(copyExportTimerRef.current);
      copyExportTimerRef.current = setTimeout(
        () => setCopyExportStatus("idle"),
        2200
      );
      return;
    }

    const url = buildExportUrl("md", true);
    let ok = false;
    let httpFailed = false;
    try {
      if (
        typeof ClipboardItem !== "undefined" &&
        navigator.clipboard?.write
      ) {
        try {
          const item = new ClipboardItem({
            "text/plain": fetch(url, { cache: "no-store" }).then(async (res) => {
              if (res.status === 401) {
                setAuthLocked(true);
                httpFailed = true;
                throw new Error("unauthorized");
              }
              if (!res.ok) {
                httpFailed = true;
                throw new Error("export failed");
              }
              return new Blob([await res.text()], { type: "text/plain" });
            }),
          });
          await navigator.clipboard.write([item]);
          ok = true;
        } catch {
          // Only fall through when ClipboardItem itself failed, not when HTTP failed
        }
      }
      if (!ok && !httpFailed) {
        const res = await fetch(url, { cache: "no-store" });
        if (res.status === 401) {
          setAuthLocked(true);
        } else if (res.ok) {
          ok = await copyTextToClipboard(await res.text());
        }
      }
    } catch {
      ok = false;
    } finally {
      setCopyingExport(false);
      setCopyExportStatus(ok ? "copied" : "failed");
      showToast(ok ? "已复制 Markdown 到剪贴板" : "复制失败，请改用导出下载");
      if (copyExportTimerRef.current) clearTimeout(copyExportTimerRef.current);
      copyExportTimerRef.current = setTimeout(
        () => setCopyExportStatus("idle"),
        2200
      );
    }
  }

  async function handleColorChange(hl: HighlightWithBook, nextColor: HighlightColor) {
    if (hl.color === nextColor) return;
    const prevColor = hl.color;
    const seq = (colorReqSeqRef.current.get(hl.id) ?? 0) + 1;
    colorReqSeqRef.current.set(hl.id, seq);

    setError("");
    setHighlights((prev) =>
      prev.map((item) =>
        item.id === hl.id ? { ...item, color: nextColor } : item
      )
    );
    try {
      const res = await fetch(`/api/notes/${hl.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ color: nextColor }),
      });
      if (res.status === 401) {
        setAuthLocked(true);
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.highlight) {
        throw new Error(data.error || "修改高亮颜色失败");
      }
      if (colorReqSeqRef.current.get(hl.id) !== seq) return;
      setHighlights((prev) => {
        const next = prev.map((item) =>
          item.id === hl.id ? data.highlight : item
        );
        recomputeSummaries(next);
        return next;
      });
    } catch (err) {
      if (colorReqSeqRef.current.get(hl.id) !== seq) return;
      setHighlights((prev) =>
        prev.map((item) =>
          item.id === hl.id ? { ...item, color: prevColor } : item
        )
      );
      setError(err instanceof Error ? err.message : "修改高亮颜色失败");
    }
  }

  async function handleSaveNote(hl: HighlightWithBook) {
    if (savingId === hl.id) return;
    setSavingId(hl.id);
    setError("");
    try {
      const res = await fetch(`/api/notes/${hl.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: editingNote }),
      });
      if (res.status === 401) {
        setAuthLocked(true);
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.highlight) {
        throw new Error(data.error || "保存批注失败");
      }
      setHighlights((prev) => {
        const next = prev.map((item) =>
          item.id === hl.id ? data.highlight : item
        );
        recomputeSummaries(next);
        return next;
      });
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存批注失败");
    } finally {
      setSavingId(null);
    }
  }

  async function handleDelete(hl: HighlightWithBook) {
    if (!window.confirm("确定要删除这条划线与批注吗？此操作无法撤销。")) {
      return;
    }
    setDeletingId(hl.id);
    setError("");
    try {
      const res = await fetch(`/api/notes/${hl.id}`, { method: "DELETE" });
      if (res.status === 401) {
        setAuthLocked(true);
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "删除划线失败");
      }
      setHighlights((prev) => {
        const next = prev.filter((item) => item.id !== hl.id);
        recomputeSummaries(next);
        return next;
      });
      if (editingId === hl.id) setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除划线失败");
    } finally {
      setDeletingId(null);
    }
  }

  async function handleCopyExcerpt(hl: HighlightWithBook) {
    const ok = await copyTextToClipboard(formatExcerptForCopy(hl));
    if (ok) {
      setCopiedId(hl.id);
      if (copiedIdTimerRef.current) clearTimeout(copiedIdTimerRef.current);
      copiedIdTimerRef.current = setTimeout(() => {
        setCopiedId((cur) => (cur === hl.id ? null : cur));
      }, 1800);
    } else {
      showToast("复制失败，请手动选中复制");
    }
  }

  if (authLocked) {
    return (
      <AuthGate
        onUnlocked={() => {
          setAuthLocked(false);
          fetchNotes();
        }}
      />
    );
  }

  const exportScopeLabel =
    selectedBookId !== "all"
      ? "导出该书"
      : hasActiveFilter
        ? "导出筛选"
        : "导出全库";

  const renderCard = (hl: HighlightWithBook, hideBookHeader = false) => {
    const isEditing = editingId === hl.id;
    const isSaving = savingId === hl.id;
    const isDeleting = deletingId === hl.id;
    const isCopied = copiedId === hl.id;

    return (
      <article
        key={hl.id}
        className={`rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-hidden border-l-[3px] ${
          COLOR_BORDER_MAP[hl.color] || "border-l-amber-400"
        } transition-colors hover:border-[var(--border-strong)]`}
      >
        <div className="p-4 sm:p-5 space-y-3">
          {/* Card top bar: book attribution + chapter + timestamp */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex items-center gap-2.5">
              {!hideBookHeader && (
                <Link
                  href={`/read/${hl.book_id}?highlight=${encodeURIComponent(hl.id)}`}
                  className="w-7 aspect-[2/3] rounded overflow-hidden shrink-0 border border-[var(--border-subtle)] bg-[var(--bg-muted)] flex items-center justify-center"
                  title={`打开《${hl.book_title}》`}
                >
                  {hl.book_cover_path ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`/api/books/${hl.book_id}/cover?v=${encodeURIComponent(
                        hl.book_cover_path
                      )}`}
                      alt={hl.book_title}
                      className="w-full h-full object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <BookOpen className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  )}
                </Link>
              )}
              <div className="min-w-0">
                {!hideBookHeader && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setSelectedBookId(hl.book_id)}
                      className="text-xs font-semibold hover:underline truncate max-w-[260px] sm:max-w-sm text-left cursor-pointer"
                      title="仅查看此书的笔记"
                    >
                      {renderHighlightedSnippet(hl.book_title, query)}
                    </button>
                    {hl.book_author && hl.book_author !== "未知作者" && (
                      <span className="text-[11px] text-[var(--text-muted)] truncate">
                        · {renderHighlightedSnippet(hl.book_author, query)}
                      </span>
                    )}
                  </div>
                )}
                <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)] mt-0.5 flex-wrap">
                  <span>
                    {hl.chapter_title
                      ? renderHighlightedSnippet(hl.chapter_title, query)
                      : "正文摘录"}
                  </span>
                  <span>·</span>
                  <span className="tabular-nums">
                    {formatTimestamp(hl.updated_at || hl.created_at)}
                  </span>
                </div>
              </div>
            </div>

            {/* Inline color switcher */}
            <div
              className="flex items-center gap-1 shrink-0 pt-0.5"
              aria-label="修改划线颜色"
            >
              {COLOR_OPTIONS.map((c) => {
                const active = hl.color === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => handleColorChange(hl, c.id)}
                    title={`切换为${c.label}`}
                    aria-label={`切换颜色为${c.label}`}
                    aria-pressed={active}
                    className={`w-4 h-4 rounded-full ${c.dot} border border-black/15 transition-transform cursor-pointer ${
                      active
                        ? "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-card)] scale-105"
                        : "opacity-55 hover:opacity-100 hover:scale-110"
                    }`}
                  />
                );
              })}
            </div>
          </div>

          {/* Quote text */}
          <blockquote className="text-[14px] leading-relaxed text-[var(--text-ink)] whitespace-pre-wrap font-serif">
            {renderHighlightedSnippet(hl.text, query)}
          </blockquote>

          {/* Note display or inline editor */}
          {isEditing ? (
            <div className="space-y-2 pt-1">
              <textarea
                autoFocus
                rows={3}
                value={editingNote}
                onChange={(e) => setEditingNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setEditingId(null);
                  } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    handleSaveNote(hl);
                  }
                }}
                placeholder="写下你的批注、思考或关联线索…（Ctrl/Cmd + Enter 保存）"
                className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-transparent text-xs leading-relaxed focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
              />
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setEditingId(null)}
                  className="px-2.5 py-1 rounded-md text-xs text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => handleSaveNote(hl)}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-[var(--accent-contrast)] text-xs font-medium cursor-pointer"
                >
                  {isSaving && <Loader2 className="w-3 h-3 animate-spin" />}
                  保存批注
                </button>
              </div>
            </div>
          ) : (
            hl.note.trim() && (
              <div className="rounded-lg bg-[var(--accent-soft)] px-3 py-2 text-xs leading-relaxed text-[var(--text-soft)] whitespace-pre-wrap">
                <span className="text-[11px] font-medium text-[var(--text-muted)] mr-1.5">
                  批注
                </span>
                {renderHighlightedSnippet(hl.note, query)}
              </div>
            )
          )}

          {/* Action footer */}
          <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]/70 flex-wrap">
            <div className="flex items-center gap-1 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  setEditingId(hl.id);
                  setEditingNote(hl.note || "");
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-[var(--text-soft)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <NotebookPen className="w-3 h-3" />
                {hl.note.trim() ? "编辑批注" : "写批注"}
              </button>

              <button
                type="button"
                onClick={() => handleCopyExcerpt(hl)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-[var(--text-soft)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                {isCopied ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-600" />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    复制摘录
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  setCardData({
                    text: hl.text,
                    note: hl.note,
                    bookTitle: hl.book_title,
                    bookAuthor: hl.book_author,
                    chapterTitle: hl.chapter_title,
                    color: hl.color,
                    createdAt: hl.created_at,
                  })
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-[var(--text-soft)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <ImageIcon className="w-3 h-3" />
                书摘卡
              </button>

              <Link
                href={`/read/${hl.book_id}?highlight=${encodeURIComponent(hl.id)}`}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-[var(--text-soft)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)]"
              >
                <ExternalLink className="w-3 h-3" />
                跳转原文
              </Link>
            </div>

            <button
              type="button"
              disabled={isDeleting}
              onClick={() => handleDelete(hl)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 disabled:opacity-45 cursor-pointer"
              title="删除划线与批注"
            >
              {isDeleting ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Trash2 className="w-3 h-3" />
              )}
              删除
            </button>
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg-paper)] text-[var(--text-ink)] safe-top safe-bottom">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/92 backdrop-blur-md">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Link
              href="/"
              aria-label="返回书架"
              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] transition-colors"
              title="返回书架"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <div className="w-8 h-8 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] flex items-center justify-center shrink-0">
              <Highlighter className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm font-semibold tracking-tight leading-tight truncate">
                笔记与摘录
              </h1>
              <p className="text-[11px] text-[var(--text-muted)] truncate tabular-nums">
                {stats.totalHighlights} 条划线 · {stats.totalNotes} 条批注 ·{" "}
                {stats.totalBooks} 本书
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleCopyMarkdownExport}
              disabled={copyingExport || stats.totalHighlights === 0}
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] disabled:opacity-45 text-xs font-medium cursor-pointer"
              title="复制 Markdown 到剪贴板"
            >
              {copyExportStatus === "copied" ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  已复制 MD
                </>
              ) : copyExportStatus === "failed" ? (
                <span className="text-red-500">复制失败</span>
              ) : copyingExport ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  复制 MD
                </>
              )}
            </button>

            <div className="relative" ref={exportMenuRef}>
              <button
                type="button"
                aria-expanded={exportMenuOpen}
                aria-haspopup="menu"
                disabled={stats.totalHighlights === 0}
                onClick={() => setExportMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-[var(--accent-contrast)] text-xs font-medium transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{exportScopeLabel}</span>
                <ChevronDown className="w-3 h-3 opacity-80" />
              </button>

              {exportMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-1.5 w-48 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-xl py-1.5 z-40"
                >
                  <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                    {selectedBookId !== "all"
                      ? "导出当前选中书籍"
                      : hasActiveFilter
                        ? "导出当前筛选结果"
                        : "导出全库读书笔记"}
                  </div>
                  <label className="flex items-center gap-2 px-3 py-2 text-xs hover:bg-[var(--bg-hover)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeAiQa}
                      onChange={(e) => setIncludeAiQa(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>Markdown 附带 AI 问答</span>
                  </label>
                  <div className="my-1 border-t border-[var(--border-subtle)]" />
                  <a
                    role="menuitem"
                    href={buildExportUrl("md")}
                    download
                    onClick={() => setExportMenuOpen(false)}
                    className="flex items-center gap-2 px-3 py-2 text-xs hover:bg-[var(--bg-hover)]"
                  >
                    <FileText className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                    <span>Markdown (.md)</span>
                  </a>
                  <a
                    role="menuitem"
                    href={buildExportUrl("json")}
                    download
                    onClick={() => setExportMenuOpen(false)}
                    className="flex items-center gap-2 px-3 py-2 text-xs hover:bg-[var(--bg-hover)]"
                  >
                    <FileJson className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                    <span>JSON 结构化 (.json)</span>
                  </a>
                  <a
                    role="menuitem"
                    href={buildExportUrl("csv")}
                    download
                    onClick={() => setExportMenuOpen(false)}
                    className="flex items-center gap-2 px-3 py-2 text-xs hover:bg-[var(--bg-hover)]"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                    <span>CSV 表格 (.csv)</span>
                  </a>
                  <div className="my-1 border-t border-[var(--border-subtle)] sm:hidden" />
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      handleCopyMarkdownExport();
                    }}
                    className="w-full sm:hidden flex items-center gap-2 px-3 py-2 text-xs hover:bg-[var(--bg-hover)] text-left cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                    <span>复制 Markdown</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Mobile & Desktop Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-medium shadow-xl"
        >
          {toast}
        </div>
      )}

      {/* Main content */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-5 space-y-4 pb-16">
        {/* Search & Filter Toolbar */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 space-y-3">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="跨书搜索划线和批注"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="跨书搜索划线原文、个人批注、章节或书名作者…"
                className="w-full pl-9 pr-8 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] text-sm focus:outline-none focus:border-[var(--border-strong)]"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="清除搜索"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <select
                aria-label="按书籍筛选"
                value={selectedBookId}
                onChange={(e) => setSelectedBookId(e.target.value)}
                className="flex-1 sm:w-52 px-2.5 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] text-xs focus:outline-none focus:border-[var(--border-strong)] cursor-pointer"
              >
                <option value="all">全部书籍 ({stats.totalBooks})</option>
                {books.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title} ({b.count})
                  </option>
                ))}
              </select>

              <select
                aria-label="排序与分组"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as NotesSortMode)}
                className="px-2.5 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] text-xs focus:outline-none focus:border-[var(--border-strong)] cursor-pointer"
              >
                <option value="updated">最近更新</option>
                <option value="created">创建时间</option>
                <option value="book">按书分组</option>
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                aria-pressed={selectedColor === "all"}
                onClick={() => setSelectedColor("all")}
                className={`px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                  selectedColor === "all"
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium"
                    : "border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                全部颜色
              </button>
              {COLOR_OPTIONS.map((c) => {
                const active = selectedColor === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedColor(active ? "all" : c.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                      active
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium"
                        : "border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <span
                      className={`w-2.5 h-2.5 rounded-full ${c.dot} border border-black/15`}
                    />
                    {c.label}
                  </button>
                );
              })}

              <button
                type="button"
                aria-pressed={onlyWithNote}
                onClick={() => setOnlyWithNote((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                  onlyWithNote
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium"
                    : "border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <NotebookPen className="w-3 h-3" />
                仅看有批注
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <span className="tabular-nums">
                显示 {filteredHighlights.length} / {stats.totalHighlights} 条
              </span>
              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setSelectedBookId("all");
                    setSelectedColor("all");
                    setOnlyWithNote(false);
                  }}
                  className="underline hover:text-[var(--text-ink)] cursor-pointer"
                >
                  重置
                </button>
              )}
            </div>
          </div>
        </div>

        {error && (
          <div className="px-4 py-3 rounded-lg bg-red-500/10 text-red-600 dark:text-red-400 text-xs flex items-center justify-between">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError("")}
              className="underline cursor-pointer"
            >
              关闭
            </button>
          </div>
        )}

        {/* Highlights list */}
        {loading ? (
          <div className="py-24 flex flex-col items-center justify-center text-[var(--text-muted)]">
            <Loader2 className="w-5 h-5 animate-spin mb-2" />
            <span className="text-sm">正在加载全库笔记…</span>
          </div>
        ) : filteredHighlights.length === 0 ? (
          <div className="py-20 px-6 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-card)]/50 text-center">
            <div className="w-12 h-12 rounded-xl bg-[var(--accent-soft)] text-[var(--text-ink)] flex items-center justify-center mx-auto mb-4">
              <Highlighter className="w-6 h-6" />
            </div>
            <h2 className="text-base font-semibold">
              {stats.totalHighlights === 0
                ? "还没有任何划线与笔记"
                : "没有匹配的划线或批注"}
            </h2>
            <p className="text-sm text-[var(--text-muted)] mt-1 max-w-md mx-auto">
              {stats.totalHighlights === 0
                ? "打开任意一本书，在阅读时选中文字即可添加高亮划线、记录想法批注或生成精美书摘卡片。"
                : "尝试更换搜索词或重置书籍、颜色筛选条件。"}
            </p>
            {stats.totalHighlights === 0 ? (
              <Link
                href="/"
                className="mt-5 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-xs font-medium"
              >
                <BookOpen className="w-3.5 h-3.5" />
                返回书架开始阅读
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setSelectedBookId("all");
                  setSelectedColor("all");
                  setOnlyWithNote(false);
                }}
                className="mt-4 px-3.5 py-1.5 rounded-lg border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-medium cursor-pointer"
              >
                重置全部筛选
              </button>
            )}
          </div>
        ) : groupedByBook ? (
          <div className="space-y-6">
            {groupedByBook.map((group) => (
              <section key={group.bookId} className="space-y-2.5">
                <div className="flex items-center justify-between gap-3 px-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <Layers className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                    <h2 className="text-sm font-semibold truncate">
                      《{group.bookTitle}》
                    </h2>
                    <span className="text-xs text-[var(--text-muted)] truncate">
                      {group.bookAuthor}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
                      ({group.items.length})
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {(["md", "json", "csv"] as const).map((fmt) => (
                      <a
                        key={fmt}
                        href={buildExportUrl(fmt, false, group.bookId)}
                        download
                        className="px-2 py-1 rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] uppercase text-[var(--text-soft)]"
                        title={
                          query.trim() || selectedColor !== "all" || onlyWithNote
                            ? `导出此书当前筛选笔记 (${fmt.toUpperCase()})`
                            : `导出此书全部笔记 (${fmt.toUpperCase()})`
                        }
                      >
                        {fmt}
                      </a>
                    ))}
                  </div>
                </div>
                <div className="space-y-3">
                  {group.items.map((hl) => renderCard(hl, true))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="space-y-3">
            {filteredHighlights.map((hl) => renderCard(hl, false))}
          </div>
        )}
      </main>

      <QuoteCardModal data={cardData} onClose={() => setCardData(null)} />
    </div>
  );
}
