"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  BookOpen,
  Download,
  LayoutGrid,
  List,
  Loader2,
  Pencil,
  Plus,
  Rss,
  Search,
  Settings,
  Trash2,
  Upload,
  WifiOff,
  Clock,
} from "lucide-react";
import { Book } from "@/lib/types";
import { flushPendingProgress, removeCachedEpub } from "@/lib/offline-db";
import { AuthGate } from "./AuthGate";
import { BookEditModal } from "./BookEditModal";

const COVER_PALETTES = [
  "from-zinc-800 to-zinc-950",
  "from-neutral-700 to-neutral-900",
  "from-stone-700 to-stone-900",
  "from-slate-800 to-zinc-950",
  "from-zinc-700 to-neutral-900",
  "from-neutral-800 to-zinc-950",
];

function getPaletteForId(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return COVER_PALETTES[Math.abs(hash) % COVER_PALETTES.length];
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRelativeTime(ts?: number | null): string {
  if (!ts) return "尚未阅读";
  const diff = Date.now() - ts;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 86_400_000 * 30) return `${Math.floor(diff / 86_400_000)} 天前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

function coverUrl(book: Book): string {
  const v = book.cover_path ? `?v=${encodeURIComponent(book.cover_path)}` : "";
  return `/api/books/${book.id}/cover${v}`;
}

const ACCEPTED_EXTENSIONS = [".epub", ".pdf", ".mobi", ".azw3", ".azw", ".prc"];

function getBookFormatLabel(book: Book): "PDF" | "EPUB" {
  return book.format === "pdf" || book.file_path?.toLowerCase().endsWith(".pdf")
    ? "PDF"
    : "EPUB";
}

export function Bookshelf() {
  const [books, setBooks] = useState<Book[]>([]);
  const [loading, setLoading] = useState(true);
  const [authLocked, setAuthLocked] = useState(false);
  const [offline, setOffline] = useState(false);

  const [query, setQuery] = useState("");
  const [formatFilter, setFormatFilter] = useState<"all" | "epub" | "pdf">("all");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [editingBook, setEditingBook] = useState<Book | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [uploadNotice, setUploadNotice] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const fetchBooks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/books", { cache: "no-store" });
      if (res.status === 401) {
        setAuthLocked(true);
        return;
      }
      if (!res.ok) throw new Error("加载书架失败");
      const data = await res.json();
      setBooks(data.books || []);
      setAuthLocked(false);
      setOffline(false);
    } catch {
      if (!navigator.onLine) setOffline(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchBooks();
    flushPendingProgress();
    const onOnline = () => {
      setOffline(false);
      flushPendingProgress().then(() => fetchBooks());
    };
    const onOffline = () => setOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [fetchBooks]);

  async function handleUploadFiles(files: FileList | File[]) {
    const supported = Array.from(files).filter((f) => {
      const lower = f.name.toLowerCase();
      return ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
    });
    if (supported.length === 0) {
      setUploadError("请选择 .epub、.pdf、.mobi 或 .azw3 格式的电子书文件");
      return;
    }

    setUploading(true);
    setUploadError("");
    setUploadNotice("");
    const duplicateTitles: string[] = [];
    const convertedTitles: string[] = [];
    let uploadedAny = false;
    try {
      for (const file of supported) {
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch("/api/books", { method: "POST", body: fd });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(payload.error || `上传 ${file.name} 失败`);
        }
        uploadedAny = true;
        if (payload.duplicate && payload.book?.title) {
          duplicateTitles.push(payload.book.title);
        } else if (payload.convertedFrom && payload.book?.title) {
          convertedTitles.push(`《${payload.book.title}》（${payload.convertedFrom} → EPUB）`);
        }
      }
      const notices: string[] = [];
      if (convertedTitles.length > 0) {
        notices.push(`已自动转换并导入：${convertedTitles.join("、")}`);
      }
      if (duplicateTitles.length > 0) {
        notices.push(
          duplicateTitles.length === 1
            ? `《${duplicateTitles[0]}》已在书架中，已自动去重并保留原有阅读进度。`
            : `${duplicateTitles.length} 本书已在书架中，已自动去重并保留原有阅读进度。`
        );
      }
      if (notices.length > 0) {
        setUploadNotice(notices.join(" "));
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "上传失败");
    } finally {
      if (uploadedAny) {
        await fetchBooks();
      }
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function handleOpenEdit(e: React.MouseEvent, book: Book) {
    e.preventDefault();
    e.stopPropagation();
    setEditingBook(book);
  }

  function handleBookUpdated(updated: Book) {
    setBooks((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    setEditingBook((cur) => (cur?.id === updated.id ? updated : cur));
  }

  async function handleDelete(e: React.MouseEvent, book: Book) {
    e.preventDefault();
    e.stopPropagation();
    if (!window.confirm(`确定要删除《${book.title}》吗？阅读进度与笔记也将一并清除。`)) {
      return;
    }
    setDeletingId(book.id);
    try {
      const res = await fetch(`/api/books/${book.id}`, { method: "DELETE" });
      if (res.ok) {
        await removeCachedEpub(book.id);
        setBooks((prev) => prev.filter((b) => b.id !== book.id));
      }
    } finally {
      setDeletingId(null);
    }
  }

  const formatCounts = useMemo(() => {
    let epub = 0;
    let pdf = 0;
    for (const b of books) {
      if (getBookFormatLabel(b) === "PDF") pdf += 1;
      else epub += 1;
    }
    return { epub, pdf };
  }, [books]);

  const activeFormatFilter =
    formatCounts.epub > 0 && formatCounts.pdf > 0 ? formatFilter : "all";

  const filteredBooks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return books.filter((b) => {
      if (activeFormatFilter === "pdf" && getBookFormatLabel(b) !== "PDF") return false;
      if (activeFormatFilter === "epub" && getBookFormatLabel(b) !== "EPUB") return false;
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q)
      );
    });
  }, [books, query, activeFormatFilter]);

  const recentBook = useMemo(() => {
    if (query.trim() || activeFormatFilter !== "all") return null;
    return (
      books.find((b) => (b.progress_updated_at || b.last_opened_at) != null) ??
      null
    );
  }, [books, query, activeFormatFilter]);

  if (authLocked) {
    return (
      <AuthGate
        onUnlocked={() => {
          setAuthLocked(false);
          fetchBooks();
        }}
      />
    );
  }

  return (
    <div
      className="min-h-screen flex flex-col bg-[var(--bg-paper)] safe-top safe-bottom"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        if (!uploading && e.dataTransfer.files?.length) {
          handleUploadFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Drag overlay */}
      {dragActive && (
        <div className="fixed inset-0 z-50 bg-black/20 backdrop-blur-xs border-2 border-dashed border-[var(--accent)] flex items-center justify-center pointer-events-none">
          <div className="bg-[var(--bg-card)] px-8 py-6 rounded-xl border border-[var(--border-strong)] shadow-xl text-center">
            <Upload className="w-7 h-7 text-[var(--text-ink)] mx-auto mb-2" />
            <p className="text-sm font-medium">
              松开鼠标导入 EPUB / PDF / MOBI / AZW3 电子书
            </p>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/92 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] flex items-center justify-center shrink-0">
              <BookOpen className="w-4 h-4" />
            </div>
            <div className="truncate">
              <h1 className="text-sm font-semibold tracking-tight leading-tight">
                墨笺阅读
              </h1>
              <p className="text-[11px] text-[var(--text-muted)]">
                本地书库 · {books.length} 本书
              </p>
            </div>
          </div>

          {/* Search desktop */}
          <div className="hidden md:flex items-center flex-1 max-w-sm relative">
            <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索书名或作者…"
              className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-sm focus:outline-none focus:border-[var(--border-strong)]"
            />
          </div>

          <div className="flex items-center gap-1.5">
            {offline && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--bg-muted)] text-[var(--text-soft)] text-xs">
                <WifiOff className="w-3.5 h-3.5" />
                离线
              </span>
            )}

            <div className="hidden sm:flex items-center rounded-lg border border-[var(--border-subtle)] p-0.5 bg-[var(--bg-card)]">
              <button
                onClick={() => setViewMode("grid")}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  viewMode === "grid"
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                }`}
                title="网格视图"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setViewMode("list")}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  viewMode === "list"
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                }`}
                title="列表视图"
              >
                <List className="w-3.5 h-3.5" />
              </button>
            </div>

            <Link
              href="/opds"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-medium transition-colors"
              title="OPDS 书库集成"
            >
              <Rss className="w-3.5 h-3.5 text-[var(--text-soft)]" />
              <span className="hidden sm:inline">OPDS</span>
            </Link>

            <Link
              href="/settings"
              className="p-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] transition-colors"
              title="系统与字体设置"
            >
              <Settings className="w-4 h-4" />
            </Link>

            <input
              ref={fileInputRef}
              type="file"
              accept=".epub,.pdf,.mobi,.azw3,.azw,.prc"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) handleUploadFiles(e.target.files);
              }}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-[var(--accent-contrast)] text-xs sm:text-sm font-medium transition-colors cursor-pointer"
            >
              {uploading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span className="hidden sm:inline">导入电子书</span>
              <span className="sm:hidden">导入</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Mobile search */}
        <div className="md:hidden relative">
          <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索书名或作者…"
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-sm focus:outline-none focus:border-[var(--border-strong)]"
          />
        </div>

        {uploadError && (
          <div className="px-4 py-3 rounded-lg bg-red-500/10 text-red-600 dark:text-red-400 text-sm flex items-center justify-between">
            <span>{uploadError}</span>
            <button
              onClick={() => setUploadError("")}
              className="text-xs underline cursor-pointer"
            >
              关闭
            </button>
          </div>
        )}

        {uploadNotice && (
          <div className="px-4 py-3 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-soft)] text-sm flex items-center justify-between gap-3">
            <span>{uploadNotice}</span>
            <button
              onClick={() => setUploadNotice("")}
              className="text-xs text-[var(--text-muted)] hover:text-[var(--text-ink)] underline shrink-0 cursor-pointer"
            >
              知道了
            </button>
          </div>
        )}

        {/* Continue Reading Hero */}
        {recentBook && (
          <section>
            <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)] mb-2.5 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              继续阅读
            </div>
            <Link
              href={`/read/${recentBook.id}`}
              className="group flex items-center gap-4 sm:gap-6 p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)] transition-all"
            >
              <div className="w-16 sm:w-20 aspect-[2/3] rounded-md overflow-hidden shrink-0 border border-[var(--border-subtle)] bg-[var(--bg-muted)] relative">
                {recentBook.cover_path ? (
                  <img
                    src={coverUrl(recentBook)}
                    alt={recentBook.title}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div
                    className={`w-full h-full bg-gradient-to-br ${getPaletteForId(
                      recentBook.id
                    )} p-2 flex flex-col justify-end text-white`}
                  >
                    <span className="text-[10px] font-serif leading-tight line-clamp-3">
                      {recentBook.title}
                    </span>
                  </div>
                )}
                {getBookFormatLabel(recentBook) === "PDF" && (
                  <span className="absolute top-1 left-1 px-1 py-0.5 rounded bg-black/75 text-white text-[9px] font-semibold tracking-wider leading-none">
                    PDF
                  </span>
                )}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-base sm:text-lg font-semibold truncate group-hover:underline underline-offset-4 transition-colors">
                    {recentBook.title}
                  </h2>
                  <span className="shrink-0 px-1.5 py-0.5 rounded border border-[var(--border-subtle)] text-[10px] font-medium text-[var(--text-muted)]">
                    {getBookFormatLabel(recentBook)}
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-[var(--text-muted)] truncate mt-0.5">
                  {recentBook.author}
                  {recentBook.chapter_title ? ` · ${recentBook.chapter_title}` : ""}
                </p>

                <div className="mt-3 flex items-center gap-3">
                  <div className="flex-1 h-1 rounded-full bg-[var(--bg-muted)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--accent)] rounded-full transition-all"
                      style={{
                        width: `${Math.min(100, Math.round(recentBook.percentage || 0))}%`,
                      }}
                    />
                  </div>
                  <span className="text-xs font-medium text-[var(--text-muted)] tabular-nums">
                    {Math.round(recentBook.percentage || 0)}%
                  </span>
                </div>
                <p className="text-[11px] text-[var(--text-muted)] mt-1.5">
                  上次同步：{formatRelativeTime(recentBook.progress_updated_at || recentBook.last_opened_at)}
                </p>
              </div>
            </Link>
          </section>
        )}

        {/* Format filter pills when library has both EPUB and PDF */}
        {formatCounts.epub > 0 && formatCounts.pdf > 0 && (
          <div className="flex items-center gap-1.5">
            {(
              [
                { id: "all", label: `全部 (${books.length})` },
                { id: "epub", label: `EPUB (${formatCounts.epub})` },
                { id: "pdf", label: `PDF (${formatCounts.pdf})` },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFormatFilter(item.id)}
                className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  formatFilter === item.id
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                    : "border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-soft)] hover:border-[var(--border-strong)] hover:text-[var(--text-ink)]"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}

        {/* Library Grid / List */}
        {loading ? (
          <div className="py-24 flex flex-col items-center justify-center text-[var(--text-muted)]">
            <Loader2 className="w-5 h-5 animate-spin mb-2" />
            <span className="text-sm">正在加载书架…</span>
          </div>
        ) : filteredBooks.length === 0 ? (
          <div className="py-20 px-6 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-card)]/50 text-center">
            <div className="w-12 h-12 rounded-xl bg-[var(--accent-soft)] text-[var(--text-ink)] flex items-center justify-center mx-auto mb-4">
              <Upload className="w-6 h-6" />
            </div>
            <h2 className="text-base font-semibold">
              {books.length === 0 ? "书架还是空的" : "没有找到匹配的书籍"}
            </h2>
            <p className="text-sm text-[var(--text-muted)] mt-1 max-w-md mx-auto">
              {books.length === 0
                ? "点击右上角「导入电子书」或直接拖拽 .epub / .pdf / .mobi / .azw3 文件到此页面（MOBI / AZW3 将自动转为 EPUB），即可在手机和电脑同步阅读。"
                : "尝试更换搜索关键词或切换格式筛选。"}
            </p>
            {books.length === 0 && (
              <button
                onClick={() => fileInputRef.current?.click()}
                className="mt-5 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-sm font-medium transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                导入第一本电子书
              </button>
            )}
          </div>
        ) : viewMode === "grid" ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4 sm:gap-6">
            {filteredBooks.map((book) => {
              const pct = Math.min(100, Math.round(book.percentage || 0));
              const fmtLabel = getBookFormatLabel(book);
              return (
                <div key={book.id} className="group relative flex flex-col">
                  <Link href={`/read/${book.id}`} className="flex flex-col">
                    <div className="relative aspect-[2/3] w-full rounded-lg overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-xs group-hover:shadow-md group-hover:-translate-y-0.5 transition-all">
                      {book.cover_path ? (
                        <img
                          src={coverUrl(book)}
                          alt={book.title}
                          className="w-full h-full object-cover"
                          loading="lazy"
                        />
                      ) : (
                        <div
                          className={`w-full h-full bg-gradient-to-br ${getPaletteForId(
                            book.id
                          )} p-4 flex flex-col justify-between text-white`}
                        >
                          <div className="w-6 h-0.5 bg-white/35 rounded-full" />
                          <div>
                            <h3 className="font-serif text-sm sm:text-base font-semibold leading-snug line-clamp-4">
                              {book.title}
                            </h3>
                            <p className="text-[11px] text-white/70 mt-2 truncate">
                              {book.author}
                            </p>
                          </div>
                        </div>
                      )}

                      {fmtLabel === "PDF" && (
                        <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-semibold tracking-wider leading-none">
                          PDF
                        </span>
                      )}

                      {/* Progress bar at bottom of cover */}
                      {pct > 0 && (
                        <div className="absolute bottom-0 inset-x-0 h-1 bg-black/25">
                          <div
                            className="h-full bg-white"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      )}
                    </div>

                    <div className="mt-2.5 px-0.5">
                      <h3 className="text-[13px] font-medium leading-snug line-clamp-2 group-hover:underline underline-offset-4 transition-colors">
                        {book.title}
                      </h3>
                      <div className="flex items-center justify-between gap-2 mt-1 text-[11px] text-[var(--text-muted)]">
                        <span className="truncate">{book.author}</span>
                        <span className="shrink-0 tabular-nums">
                          {pct > 0 ? `${pct}%` : formatFileSize(book.file_size)}
                        </span>
                      </div>
                    </div>
                  </Link>

                  {/* Quick actions: Download, Edit & Delete (visible on touchscreens, hover-revealed on desktop) */}
                  <div className="absolute top-2 right-2 z-10 flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 sm:transition-opacity">
                    <a
                      href={`/api/books/${book.id}/file?download=1`}
                      download
                      className="p-1.5 rounded-md bg-black/60 text-white hover:bg-black/85 cursor-pointer"
                      title="下载电子书"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={(e) => handleOpenEdit(e, book)}
                      className="p-1.5 rounded-md bg-black/60 text-white hover:bg-black/85 cursor-pointer"
                      title="编辑书籍信息"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => handleDelete(e, book)}
                      disabled={deletingId === book.id}
                      className="p-1.5 rounded-md bg-black/60 text-white hover:bg-red-600 cursor-pointer"
                      title="删除书籍"
                    >
                      {deletingId === book.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-hidden">
            {filteredBooks.map((book) => {
              const pct = Math.min(100, Math.round(book.percentage || 0));
              const fmtLabel = getBookFormatLabel(book);
              return (
                <div
                  key={book.id}
                  className="flex items-center gap-3 pr-3 hover:bg-[var(--bg-hover)] transition-colors"
                >
                  <Link
                    href={`/read/${book.id}`}
                    className="flex-1 min-w-0 flex items-center gap-4 p-3.5"
                  >
                    <div className="w-11 aspect-[2/3] rounded-md overflow-hidden shrink-0 border border-[var(--border-subtle)]">
                      {book.cover_path ? (
                        <img
                          src={coverUrl(book)}
                          alt={book.title}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div
                          className={`w-full h-full bg-gradient-to-br ${getPaletteForId(
                            book.id
                          )}`}
                        />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h3 className="text-sm font-medium truncate">{book.title}</h3>
                        <span className="shrink-0 px-1.5 py-0.5 rounded border border-[var(--border-subtle)] text-[10px] font-medium text-[var(--text-muted)]">
                          {fmtLabel}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--text-muted)] truncate mt-0.5">
                        {book.author} · {formatFileSize(book.file_size)}
                      </p>
                    </div>
                    <div className="text-right shrink-0 hidden sm:block">
                      <div className="text-xs font-medium tabular-nums">{pct}%</div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {formatRelativeTime(book.progress_updated_at || book.last_opened_at)}
                      </div>
                    </div>
                  </Link>
                  <div className="flex items-center gap-1 shrink-0">
                    <a
                      href={`/api/books/${book.id}/file?download=1`}
                      download
                      className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      title="下载电子书"
                    >
                      <Download className="w-4 h-4" />
                    </a>
                    <button
                      type="button"
                      onClick={(e) => handleOpenEdit(e, book)}
                      className="p-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      title="编辑书籍信息"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => handleDelete(e, book)}
                      className="p-2 rounded-lg text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
                      title="删除书籍"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      <BookEditModal
        book={editingBook}
        onClose={() => setEditingBook(null)}
        onUpdated={handleBookUpdated}
      />
    </div>
  );
}
