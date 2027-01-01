"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  BarChart3,
  BookCheck,
  BookMarked,
  BookOpen,
  Check,
  CheckSquare,
  Clock,
  Download,
  Filter,
  Folder,
  FolderInput,
  FolderPlus,
  Highlighter,
  Layers,
  LayoutGrid,
  List,
  Loader2,
  Pencil,
  Plus,
  Rss,
  Search,
  Settings,
  SlidersHorizontal,
  Tag as TagIcon,
  Trash2,
  Upload,
  WifiOff,
  X,
} from "lucide-react";
import {
  Book,
  BookSortBy,
  ReadingStatus,
  Shelf,
  SortOrder,
  Tag,
} from "@/lib/types";
import { flushPendingProgress, removeCachedEpub } from "@/lib/offline-db";
import { AuthGate } from "./AuthGate";
import { BatchEditModal } from "./BatchEditModal";
import { BookEditModal } from "./BookEditModal";
import { PdfPasswordModal } from "./PdfPasswordModal";

const COVER_PALETTES = [
  "from-zinc-800 to-zinc-950",
  "from-neutral-700 to-neutral-900",
  "from-stone-700 to-stone-900",
  "from-slate-800 to-zinc-950",
  "from-zinc-700 to-neutral-900",
  "from-neutral-800 to-zinc-950",
];

const SORT_STORAGE_KEY = "inkleaf_bookshelf_sort_v1";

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

const ACCEPTED_EXTENSIONS = [
  ".epub",
  ".pdf",
  ".mobi",
  ".azw3",
  ".azw",
  ".prc",
  ".txt",
  ".md",
  ".markdown",
];

function getBookFormatLabel(book: Book): "PDF" | "EPUB" {
  return book.format === "pdf" || book.file_path?.toLowerCase().endsWith(".pdf")
    ? "PDF"
    : "EPUB";
}

function getEffectiveStatus(book: Book): ReadingStatus {
  if (book.reading_status) return book.reading_status;
  const pct = book.percentage ?? 0;
  if (pct >= 98) return "finished";
  if (pct > 0 || book.last_opened_at != null || book.progress_updated_at != null) {
    return "reading";
  }
  return "unread";
}

const SORT_OPTIONS: Array<{
  id: BookSortBy;
  label: string;
  defaultOrder: SortOrder;
}> = [
  { id: "recent", label: "最近阅读", defaultOrder: "desc" },
  { id: "created", label: "导入时间", defaultOrder: "desc" },
  { id: "progress", label: "阅读进度", defaultOrder: "desc" },
  { id: "author", label: "作者", defaultOrder: "asc" },
  { id: "language", label: "语言", defaultOrder: "asc" },
  { id: "title", label: "书名", defaultOrder: "asc" },
  { id: "series", label: "系列顺序", defaultOrder: "asc" },
];

const STATUS_LABELS: Record<"all" | ReadingStatus, string> = {
  all: "全部书籍",
  reading: "在读",
  unread: "未读",
  finished: "已读完",
};

const zhCollator = new Intl.Collator("zh-Hans-CN", {
  numeric: true,
  sensitivity: "base",
});

export function Bookshelf() {
  const [books, setBooks] = useState<Book[]>([]);
  const [shelves, setShelves] = useState<Shelf[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [authLocked, setAuthLocked] = useState(false);
  const [offline, setOffline] = useState(false);

  // Filters & sorting
  const [query, setQuery] = useState("");
  const [formatFilter, setFormatFilter] = useState<"all" | "epub" | "pdf">("all");
  const [statusFilter, setStatusFilter] = useState<"all" | ReadingStatus>("all");
  const [activeShelfId, setActiveShelfId] = useState<string | null>(null);
  const [activeSeries, setActiveSeries] = useState<string | null>(null);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<BookSortBy>("recent");
  const [sortOrder, setSortOrder] = useState<SortOrder>("desc");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Shelf inline create / rename
  const [addingShelf, setAddingShelf] = useState(false);
  const [newShelfName, setNewShelfName] = useState("");
  const [shelfSaving, setShelfSaving] = useState(false);
  const [renamingShelfId, setRenamingShelfId] = useState<string | null>(null);
  const [renameShelfText, setRenameShelfText] = useState("");

  // Batch management
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const lastSelectedIdRef = useRef<string | null>(null);
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchModalTab, setBatchModalTab] = useState<"metadata" | "shelves">(
    "metadata"
  );
  const [batchDeleting, setBatchDeleting] = useState(false);

  // Single book edit & upload
  const [editingBook, setEditingBook] = useState<Book | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [uploadNotice, setUploadNotice] = useState("");
  const [pendingEncryptedUpload, setPendingEncryptedUpload] = useState<{
    file: File;
    remainingFiles: File[];
    shelfId: string | null;
    error: string;
    submitting: boolean;
  } | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Restore saved sort preference
  useEffect(() => {
    try {
      const saved = localStorage.getItem(SORT_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as {
          sortBy?: BookSortBy;
          sortOrder?: SortOrder;
        };
        if (
          parsed.sortBy &&
          SORT_OPTIONS.some((o) => o.id === parsed.sortBy)
        ) {
          setSortBy(parsed.sortBy);
        }
        if (parsed.sortOrder === "asc" || parsed.sortOrder === "desc") {
          setSortOrder(parsed.sortOrder);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const persistSort = useCallback((nextBy: BookSortBy, nextOrder: SortOrder) => {
    try {
      localStorage.setItem(
        SORT_STORAGE_KEY,
        JSON.stringify({ sortBy: nextBy, sortOrder: nextOrder })
      );
    } catch {
      // ignore
    }
  }, []);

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
      setShelves(data.shelves || []);
      setTags(data.tags || []);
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

  // Escape closes mobile filter drawer
  useEffect(() => {
    if (!mobileFiltersOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileFiltersOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileFiltersOpen]);

  // Escape exits selection mode when no modal/drawer/rename input is open
  useEffect(() => {
    if (
      !selectionMode ||
      batchModalOpen ||
      editingBook ||
      mobileFiltersOpen ||
      renamingShelfId
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectionMode(false);
        setSelectedIds(new Set());
        lastSelectedIdRef.current = null;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectionMode, batchModalOpen, editingBook, mobileFiltersOpen, renamingShelfId]);

  async function handleUploadFiles(files: FileList | File[]) {
    const supported = Array.from(files).filter((f) => {
      const lower = f.name.toLowerCase();
      return ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
    });
    if (supported.length === 0) {
      setUploadError("请选择 .epub、.pdf、.mobi、.azw3、.txt 或 .md 格式的电子书文件");
      return;
    }

    setUploading(true);
    setUploadError("");
    setUploadNotice("");
    const duplicateTitles: string[] = [];
    const convertedTitles: string[] = [];
    let uploadedAny = false;
    try {
      for (let i = 0; i < supported.length; i++) {
        const file = supported[i];
        const fd = new FormData();
        fd.append("file", file);
        if (activeShelfId) {
          fd.append("shelfId", activeShelfId);
        }
        const res = await fetch("/api/books", { method: "POST", body: fd });
        const payload = await res.json().catch(() => ({}));
        if (
          res.status === 422 &&
          (payload.code === "PDF_PASSWORD_REQUIRED" ||
            payload.code === "PDF_PASSWORD_INCORRECT")
        ) {
          setPendingEncryptedUpload({
            file,
            remainingFiles: supported.slice(i + 1),
            shelfId: activeShelfId,
            error:
              payload.code === "PDF_PASSWORD_INCORRECT"
                ? payload.error || "PDF 密码不正确"
                : "",
            submitting: false,
          });
          return;
        }
        if (!res.ok) {
          throw new Error(payload.error || `上传 ${file.name} 失败`);
        }
        uploadedAny = true;
        if (payload.duplicate && payload.book?.title) {
          duplicateTitles.push(payload.book.title);
        } else if (payload.convertedFrom && payload.book?.title) {
          convertedTitles.push(
            `《${payload.book.title}》（${payload.convertedFrom} → EPUB）`
          );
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

  async function handleSubmitPdfPassword(password: string) {
    const pending = pendingEncryptedUpload;
    if (!pending) return;
    setPendingEncryptedUpload({ ...pending, submitting: true, error: "" });
    try {
      const fd = new FormData();
      fd.append("file", pending.file);
      if (pending.shelfId) {
        fd.append("shelfId", pending.shelfId);
      }
      fd.append("password", password);
      const res = await fetch("/api/books", { method: "POST", body: fd });
      const payload = await res.json().catch(() => ({}));
      if (
        res.status === 422 &&
        (payload.code === "PDF_PASSWORD_REQUIRED" ||
          payload.code === "PDF_PASSWORD_INCORRECT")
      ) {
        setPendingEncryptedUpload({
          ...pending,
          submitting: false,
          error: payload.error || "PDF 打开密码不正确，请重试",
        });
        return;
      }
      if (!res.ok) {
        setPendingEncryptedUpload(null);
        setUploadError(payload.error || `上传 ${pending.file.name} 失败`);
        return;
      }
      const nextQueue = pending.remainingFiles;
      setPendingEncryptedUpload(null);
      await fetchBooks();
      if (payload.book?.title) {
        setUploadNotice(
          payload.duplicate
            ? `《${payload.book.title}》已在书架中。`
            : `已解锁并导入加密 PDF：《${payload.book.title}》`
        );
      }
      if (nextQueue.length > 0) {
        void handleUploadFiles(nextQueue);
      }
    } catch (err) {
      setPendingEncryptedUpload({
        ...pending,
        submitting: false,
        error: err instanceof Error ? err.message : "网络异常，请重试",
      });
    }
  }

  function handleOpenEdit(e: React.MouseEvent, book: Book) {
    e.preventDefault();
    e.stopPropagation();
    setEditingBook(book);
  }

  function handleBookUpdated(
    updated: Book,
    nextShelves?: Shelf[],
    nextTags?: Tag[]
  ) {
    setBooks((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    setEditingBook((cur) => (cur?.id === updated.id ? updated : cur));
    if (nextShelves) setShelves(nextShelves);
    if (nextTags) setTags(nextTags);
  }

  async function handleDelete(e: React.MouseEvent, book: Book) {
    e.preventDefault();
    e.stopPropagation();
    if (
      !window.confirm(
        `确定要删除《${book.title}》吗？阅读进度与笔记也将一并清除。`
      )
    ) {
      return;
    }
    setDeletingId(book.id);
    setUploadError("");
    try {
      const res = await fetch(`/api/books/${book.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUploadError(data.error || "删除书籍失败");
        return;
      }
      await removeCachedEpub(book.id);
      setBooks((prev) => prev.filter((b) => b.id !== book.id));
      if (Array.isArray(data.shelves)) setShelves(data.shelves);
      if (Array.isArray(data.tags)) setTags(data.tags);
    } catch {
      setUploadError("网络异常，删除书籍失败");
    } finally {
      setDeletingId(null);
    }
  }

  async function handleCreateShelf(e: React.FormEvent) {
    e.preventDefault();
    if (shelfSaving) return;
    const name = newShelfName.trim();
    if (!name) return;
    setShelfSaving(true);
    setUploadError("");
    try {
      const res = await fetch("/api/shelves", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUploadError(data.error || "新建书架失败");
        return;
      }
      if (Array.isArray(data.shelves)) setShelves(data.shelves);
      setNewShelfName("");
      setAddingShelf(false);
    } catch {
      setUploadError("网络异常，新建书架失败");
    } finally {
      setShelfSaving(false);
    }
  }

  async function handleRenameShelf(id: string) {
    if (shelfSaving) return;
    const name = renameShelfText.trim();
    const existing = shelves.find((s) => s.id === id);
    if (!name || (existing && name === existing.name)) {
      setRenamingShelfId(null);
      return;
    }
    setShelfSaving(true);
    setUploadError("");
    try {
      const res = await fetch(`/api/shelves/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUploadError(data.error || "重命名书架失败");
        return;
      }
      if (Array.isArray(data.shelves)) setShelves(data.shelves);
      setRenamingShelfId(null);
    } catch {
      setUploadError("网络异常，重命名失败");
    } finally {
      setShelfSaving(false);
    }
  }

  async function handleDeleteShelf(shelf: Shelf) {
    if (
      !window.confirm(
        `确定删除书架「${shelf.name}」吗？仅移除该合集，其中的书籍仍保留在书库中。`
      )
    ) {
      return;
    }
    setUploadError("");
    try {
      const res = await fetch(`/api/shelves/${shelf.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUploadError(data.error || "删除书架失败");
        return;
      }
      if (Array.isArray(data.shelves)) setShelves(data.shelves);
      if (Array.isArray(data.books)) setBooks(data.books);
      if (activeShelfId === shelf.id) setActiveShelfId(null);
    } catch {
      setUploadError("网络异常，删除书架失败");
    }
  }

  async function handleDeleteTagGlobal(tag: Tag) {
    if (
      !window.confirm(`确定移除标签「${tag.name}」吗？将从所有关联书籍中移除该标签。`)
    ) {
      return;
    }
    setUploadError("");
    try {
      const res = await fetch(`/api/tags/${tag.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUploadError(data.error || "删除标签失败");
        return;
      }
      if (Array.isArray(data.tags)) setTags(data.tags);
      if (Array.isArray(data.books)) setBooks(data.books);
      if (activeTag?.toLowerCase() === tag.name.toLowerCase()) {
        setActiveTag(null);
      }
    } catch {
      setUploadError("网络异常，删除标签失败");
    }
  }

  async function handleBatchDelete() {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (
      !window.confirm(
        `确定要永久删除选中的 ${ids.length} 本书籍吗？它们的阅读进度与笔记也将一并清除。`
      )
    ) {
      return;
    }
    setBatchDeleting(true);
    setUploadError("");
    try {
      const res = await fetch("/api/books/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", bookIds: ids }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUploadError(data.error || "批量删除失败");
        return;
      }
      await Promise.all(
        (data.affectedIds || ids).map((id: string) =>
          removeCachedEpub(id).catch(() => {})
        )
      );
      if (Array.isArray(data.books)) setBooks(data.books);
      if (Array.isArray(data.shelves)) setShelves(data.shelves);
      if (Array.isArray(data.tags)) setTags(data.tags);
      setSelectedIds(new Set());
      setSelectionMode(false);
      setUploadNotice(`已删除 ${data.affectedCount ?? ids.length} 本书籍。`);
    } catch {
      setUploadError("网络异常，批量删除失败");
    } finally {
      setBatchDeleting(false);
    }
  }

  // Counts & derived lists
  const statusCounts = useMemo(() => {
    let unread = 0;
    let reading = 0;
    let finished = 0;
    for (const b of books) {
      const st = getEffectiveStatus(b);
      if (st === "finished") finished += 1;
      else if (st === "reading") reading += 1;
      else unread += 1;
    }
    return { all: books.length, unread, reading, finished };
  }, [books]);

  const seriesList = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of books) {
      const s = (b.series || "").trim();
      if (!s) continue;
      map.set(s, (map.get(s) ?? 0) + 1);
    }
    return Array.from(map.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => zhCollator.compare(a.name, b.name));
  }, [books]);

  const allSeriesNames = useMemo(
    () => seriesList.map((s) => s.name),
    [seriesList]
  );

  // Reconcile stale active filters when shelves/series/tags change
  useEffect(() => {
    if (activeShelfId && !shelves.some((s) => s.id === activeShelfId)) {
      setActiveShelfId(null);
    }
  }, [shelves, activeShelfId]);

  useEffect(() => {
    if (activeSeries && !allSeriesNames.includes(activeSeries)) {
      setActiveSeries(null);
    }
  }, [allSeriesNames, activeSeries]);

  useEffect(() => {
    if (
      activeTag &&
      !tags.some((t) => t.name.toLowerCase() === activeTag.toLowerCase())
    ) {
      setActiveTag(null);
    }
  }, [tags, activeTag]);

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

  const hasActiveFilters = Boolean(
    query.trim() ||
      statusFilter !== "all" ||
      activeShelfId !== null ||
      activeSeries !== null ||
      activeTag !== null ||
      activeFormatFilter !== "all"
  );

  const filteredBooks = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = books.filter((b) => {
      if (activeFormatFilter === "pdf" && getBookFormatLabel(b) !== "PDF") {
        return false;
      }
      if (activeFormatFilter === "epub" && getBookFormatLabel(b) !== "EPUB") {
        return false;
      }
      if (statusFilter !== "all" && getEffectiveStatus(b) !== statusFilter) {
        return false;
      }
      if (activeShelfId && !(b.shelf_ids || []).includes(activeShelfId)) {
        return false;
      }
      if (activeSeries && (b.series || "").trim() !== activeSeries) {
        return false;
      }
      if (
        activeTag &&
        !(b.tags || []).some((t) => t.toLowerCase() === activeTag.toLowerCase())
      ) {
        return false;
      }
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        (b.series || "").toLowerCase().includes(q) ||
        (b.language || "").toLowerCase().includes(q) ||
        (b.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });

    const dir = sortOrder === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      let cmp = 0;
      if (sortBy === "recent") {
        const ta = a.progress_updated_at || a.last_opened_at || a.created_at || 0;
        const tb = b.progress_updated_at || b.last_opened_at || b.created_at || 0;
        cmp = ta - tb;
      } else if (sortBy === "created") {
        cmp = (a.created_at || 0) - (b.created_at || 0);
      } else if (sortBy === "progress") {
        cmp = (a.percentage || 0) - (b.percentage || 0);
      } else if (sortBy === "author") {
        cmp = zhCollator.compare(a.author || "", b.author || "");
      } else if (sortBy === "language") {
        const la = (a.language || "").trim();
        const lb = (b.language || "").trim();
        if (!la && lb) return 1;
        if (la && !lb) return -1;
        cmp = zhCollator.compare(la, lb);
      } else if (sortBy === "title") {
        cmp = zhCollator.compare(a.title || "", b.title || "");
      } else if (sortBy === "series") {
        const sa = (a.series || "").trim();
        const sb = (b.series || "").trim();
        if (!sa && sb) return 1;
        if (sa && !sb) return -1;
        cmp = zhCollator.compare(sa, sb);
        if (cmp === 0) {
          const hasA = a.series_index != null;
          const hasB = b.series_index != null;
          if (!hasA && hasB) return 1;
          if (hasA && !hasB) return -1;
          if (hasA && hasB) {
            cmp = (a.series_index as number) - (b.series_index as number);
          }
        }
      }
      if (cmp !== 0) return cmp * dir;
      return zhCollator.compare(a.title || "", b.title || "");
    });
  }, [
    books,
    query,
    activeFormatFilter,
    statusFilter,
    activeShelfId,
    activeSeries,
    activeTag,
    sortBy,
    sortOrder,
  ]);

  // Prune hidden/deleted books from selection whenever filteredBooks changes
  useEffect(() => {
    const visibleIds = new Set(filteredBooks.map((b) => b.id));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (visibleIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    if (
      lastSelectedIdRef.current &&
      !visibleIds.has(lastSelectedIdRef.current)
    ) {
      lastSelectedIdRef.current = null;
    }
  }, [filteredBooks]);

  const recentBook = useMemo(() => {
    if (hasActiveFilters || selectionMode) return null;
    return (
      books.find((b) => (b.progress_updated_at || b.last_opened_at) != null) ??
      null
    );
  }, [books, hasActiveFilters, selectionMode]);

  function toggleBookSelected(bookId: string, shiftKey = false) {
    const anchorId = lastSelectedIdRef.current;
    lastSelectedIdRef.current = bookId;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && anchorId) {
        const ids = filteredBooks.map((b) => b.id);
        const start = ids.indexOf(anchorId);
        const end = ids.indexOf(bookId);
        if (start !== -1 && end !== -1) {
          const [from, to] = start < end ? [start, end] : [end, start];
          for (let i = from; i <= to; i++) next.add(ids[i]);
          return next;
        }
      }
      if (next.has(bookId)) next.delete(bookId);
      else next.add(bookId);
      return next;
    });
  }

  function handleSelectAllFiltered() {
    const allSelected =
      filteredBooks.length > 0 &&
      filteredBooks.every((b) => selectedIds.has(b.id));
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredBooks.map((b) => b.id)));
    }
  }

  function resetAllFilters() {
    setQuery("");
    setStatusFilter("all");
    setActiveShelfId(null);
    setActiveSeries(null);
    setActiveTag(null);
    setFormatFilter("all");
  }

  const activeShelfObj = useMemo(
    () => shelves.find((s) => s.id === activeShelfId) ?? null,
    [shelves, activeShelfId]
  );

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

  const renderOrganizationSidebar = (closeMobile?: () => void) => (
    <div className="space-y-5">
      {/* Reading Status */}
      <div className="space-y-1">
        <div className="px-2 text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
          阅读状态
        </div>
        {(
          [
            { id: "all", label: "全部书籍", count: statusCounts.all, icon: BookOpen },
            { id: "reading", label: "在读", count: statusCounts.reading, icon: BookMarked },
            { id: "unread", label: "未读", count: statusCounts.unread, icon: Clock },
            { id: "finished", label: "已读完", count: statusCounts.finished, icon: BookCheck },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active =
            statusFilter === item.id &&
            activeShelfId === null &&
            activeSeries === null &&
            activeTag === null;
          const isStatusSelected = statusFilter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setStatusFilter(item.id);
                if (item.id === "all") {
                  setActiveShelfId(null);
                  setActiveSeries(null);
                  setActiveTag(null);
                }
                closeMobile?.();
              }}
              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                active || (item.id !== "all" && isStatusSelected)
                  ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                  : "text-[var(--text-soft)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-ink)]"
              }`}
            >
              <span className="inline-flex items-center gap-2 truncate">
                <Icon className="w-3.5 h-3.5 shrink-0" />
                {item.label}
              </span>
              <span className="tabular-nums text-[11px] opacity-75">
                {item.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Custom Shelves */}
      <div className="space-y-1.5">
        <div className="px-2 flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            自定义书架
          </span>
          <button
            type="button"
            onClick={() => setAddingShelf((v) => !v)}
            className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="新建书架"
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
        </div>

        {addingShelf && (
          <form onSubmit={handleCreateShelf} className="px-1 flex items-center gap-1">
            <input
              type="text"
              autoFocus
              value={newShelfName}
              onChange={(e) => setNewShelfName(e.target.value)}
              placeholder="输入书架名…"
              className="flex-1 min-w-0 px-2 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={shelfSaving || !newShelfName.trim()}
              className="px-2 py-1 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] text-[11px] disabled:opacity-50 cursor-pointer"
            >
              添加
            </button>
          </form>
        )}

        {shelves.length === 0 && !addingShelf ? (
          <button
            type="button"
            onClick={() => setAddingShelf(true)}
            className="w-full px-2.5 py-2 rounded-lg border border-dashed border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-ink)] text-left cursor-pointer"
          >
            + 创建第一个书架合集
          </button>
        ) : (
          <div className="space-y-0.5">
            {shelves.map((shelf) => {
              const active = activeShelfId === shelf.id;
              const isRenaming = renamingShelfId === shelf.id;
              if (isRenaming) {
                return (
                  <form
                    key={shelf.id}
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleRenameShelf(shelf.id);
                    }}
                    className="px-1 flex items-center gap-1"
                  >
                    <input
                      type="text"
                      autoFocus
                      value={renameShelfText}
                      onChange={(e) => setRenameShelfText(e.target.value)}
                      onBlur={() => handleRenameShelf(shelf.id)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          setRenamingShelfId(null);
                        }
                      }}
                      className="flex-1 min-w-0 px-2 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none"
                    />
                  </form>
                );
              }
              return (
                <div
                  key={shelf.id}
                  className={`group flex items-center gap-1 rounded-lg transition-colors ${
                    active
                      ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                      : "text-[var(--text-soft)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-ink)]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveShelfId(active ? null : shelf.id);
                      closeMobile?.();
                    }}
                    className="flex-1 min-w-0 flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs text-left cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 truncate">
                      <Folder className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{shelf.name}</span>
                    </span>
                    <span className="tabular-nums text-[11px] opacity-75">
                      {shelf.book_count}
                    </span>
                  </button>
                  <div className="flex items-center pr-1 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setRenamingShelfId(shelf.id);
                        setRenameShelfText(shelf.name);
                      }}
                      className={`p-1 rounded cursor-pointer ${
                        active ? "hover:bg-white/15" : "hover:bg-[var(--bg-muted)]"
                      }`}
                      title="重命名书架"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteShelf(shelf);
                      }}
                      className={`p-1 rounded cursor-pointer ${
                        active
                          ? "hover:bg-white/15"
                          : "hover:text-red-500 hover:bg-red-500/10"
                      }`}
                      title="删除书架"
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

      {/* Series */}
      {seriesList.length > 0 && (
        <div className="space-y-1">
          <div className="px-2 text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            系列
          </div>
          <div className="space-y-0.5 max-h-48 overflow-y-auto">
            {seriesList.map((s) => {
              const active = activeSeries === s.name;
              return (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => {
                    if (active) {
                      setActiveSeries(null);
                    } else {
                      setActiveSeries(s.name);
                      setSortBy("series");
                      setSortOrder("asc");
                      persistSort("series", "asc");
                    }
                    closeMobile?.();
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                      : "text-[var(--text-soft)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-ink)]"
                  }`}
                >
                  <span className="inline-flex items-center gap-2 truncate">
                    <Layers className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{s.name}</span>
                  </span>
                  <span className="tabular-nums text-[11px] opacity-75">
                    {s.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Tags */}
      {tags.length > 0 && (
        <div className="space-y-1.5">
          <div className="px-2 text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
            标签
          </div>
          <div className="flex flex-wrap gap-1.5 px-1">
            {tags.map((t) => {
              const active =
                activeTag?.toLowerCase() === t.name.toLowerCase();
              return (
                <span
                  key={t.id}
                  className={`group inline-flex items-center gap-1 rounded-md border text-[11px] transition-colors ${
                    active
                      ? "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium"
                      : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-soft)] hover:border-[var(--border-strong)] hover:text-[var(--text-ink)]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTag(active ? null : t.name);
                      closeMobile?.();
                    }}
                    className="inline-flex items-center gap-1 pl-2 pr-1.5 py-0.5 cursor-pointer"
                  >
                    <TagIcon className="w-2.5 h-2.5 opacity-65" />
                    <span>{t.name}</span>
                    <span className="tabular-nums opacity-65">{t.book_count}</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteTagGlobal(t);
                    }}
                    className={`pr-1.5 py-0.5 opacity-60 hover:opacity-100 cursor-pointer ${
                      active ? "" : "hover:text-red-500"
                    }`}
                    title={`删除标签「${t.name}」`}
                    aria-label={`删除标签 ${t.name}`}
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </span>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );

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
              {activeShelfObj ? `至「${activeShelfObj.name}」` : ""}
            </p>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/92 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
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
          <div className="hidden md:flex items-center flex-1 max-w-md relative">
            <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索书名、作者、系列、标签或语言…"
              className="w-full pl-9 pr-8 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-sm focus:outline-none focus:border-[var(--border-strong)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute right-2.5 p-0.5 text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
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
              href="/stats"
              aria-label="阅读统计与热力图"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-medium transition-colors"
              title="阅读统计与热力图"
            >
              <BarChart3 className="w-3.5 h-3.5 text-[var(--text-soft)]" />
              <span className="hidden sm:inline">统计</span>
            </Link>

            <Link
              href="/notes"
              aria-label="全部笔记与书摘"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-medium transition-colors"
              title="全部笔记与书摘"
            >
              <Highlighter className="w-3.5 h-3.5 text-[var(--text-soft)]" />
              <span className="hidden sm:inline">笔记</span>
            </Link>

            <Link
              href="/vocab"
              aria-label="生词本与复习卡片"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-medium transition-colors"
              title="生词本与复习卡片"
            >
              <BookMarked className="w-3.5 h-3.5 text-[var(--text-soft)]" />
              <span className="hidden sm:inline">生词</span>
            </Link>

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
              accept=".epub,.pdf,.mobi,.azw3,.azw,.prc,.txt,.md,.markdown"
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

      {/* Main Layout: Left Sidebar (Desktop) + Library Pane */}
      <div className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 flex gap-6">
        {/* Desktop Organization Sidebar */}
        <aside className="hidden lg:block w-56 shrink-0">
          <div className="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto pr-1">
            {renderOrganizationSidebar()}
          </div>
        </aside>

        {/* Main Content Column */}
        <main className="flex-1 min-w-0 space-y-5 pb-20">
          {/* Mobile search + filter button */}
          <div className="flex items-center gap-2 lg:hidden">
            <div className="relative flex-1 md:hidden">
              <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索书名、作者、系列或标签…"
                className="w-full pl-9 pr-8 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-sm focus:outline-none focus:border-[var(--border-strong)]"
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
            <button
              type="button"
              onClick={() => setMobileFiltersOpen(true)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium shrink-0 cursor-pointer ${
                activeShelfId || activeSeries || activeTag || statusFilter !== "all"
                  ? "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-soft)]"
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              <span>书架与筛选</span>
            </button>
          </div>

          {/* Mobile quick status & shelf horizontal pills */}
          <div className="flex lg:hidden items-center gap-1.5 overflow-x-auto pb-1">
            {(["all", "reading", "unread", "finished"] as const).map((st) => {
              const active =
                st === "all"
                  ? statusFilter === "all" &&
                    activeShelfId === null &&
                    activeSeries === null &&
                    activeTag === null
                  : statusFilter === st;
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    setStatusFilter(st);
                    if (st === "all") {
                      setActiveShelfId(null);
                      setActiveSeries(null);
                      setActiveTag(null);
                    }
                  }}
                  className={`shrink-0 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium"
                      : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-soft)]"
                  }`}
                >
                  {STATUS_LABELS[st]} ({statusCounts[st]})
                </button>
              );
            })}
            {shelves.map((shelf) => (
              <button
                key={shelf.id}
                type="button"
                onClick={() =>
                  setActiveShelfId(activeShelfId === shelf.id ? null : shelf.id)
                }
                className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                  activeShelfId === shelf.id
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium"
                    : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-soft)]"
                }`}
              >
                <Folder className="w-3 h-3" />
                {shelf.name} ({shelf.book_count})
              </button>
            ))}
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
                    // eslint-disable-next-line @next/next/no-img-element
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
                    {recentBook.chapter_title
                      ? ` · ${recentBook.chapter_title}`
                      : ""}
                  </p>

                  <div className="mt-3 flex items-center gap-3">
                    <div className="flex-1 h-1 rounded-full bg-[var(--bg-muted)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--accent)] rounded-full transition-all"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.round(recentBook.percentage || 0)
                          )}%`,
                        }}
                      />
                    </div>
                    <span className="text-xs font-medium text-[var(--text-muted)] tabular-nums">
                      {Math.round(recentBook.percentage || 0)}%
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)] mt-1.5">
                    {recentBook.progress_updated_at ? "上次同步：" : "上次打开："}
                    {formatRelativeTime(
                      recentBook.progress_updated_at || recentBook.last_opened_at
                    )}
                  </p>
                </div>
              </Link>
            </section>
          )}

          {/* Toolbar: Active filters + Format pills + Sort + Batch toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="text-xs font-medium text-[var(--text-soft)] mr-1">
                {activeShelfObj
                  ? activeShelfObj.name
                  : activeSeries
                    ? `系列 · ${activeSeries}`
                    : activeTag
                      ? `#${activeTag}`
                      : STATUS_LABELS[statusFilter]}
                <span className="text-[var(--text-muted)] font-normal ml-1 tabular-nums">
                  ({filteredBooks.length})
                </span>
              </span>

              {/* Format filter pills when library has both EPUB and PDF */}
              {formatCounts.epub > 0 && formatCounts.pdf > 0 && (
                <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-0.5 text-[11px]">
                  {(
                    [
                      { id: "all", label: "全部" },
                      { id: "epub", label: "EPUB" },
                      { id: "pdf", label: "PDF" },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setFormatFilter(item.id)}
                      className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                        formatFilter === item.id
                          ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                          : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}

              {/* Active filter removable pills */}
              {activeShelfObj && (
                <button
                  type="button"
                  onClick={() => setActiveShelfId(null)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[11px] cursor-pointer"
                >
                  书架：{activeShelfObj.name}
                  <X className="w-3 h-3" />
                </button>
              )}
              {activeSeries && (
                <button
                  type="button"
                  onClick={() => setActiveSeries(null)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[11px] cursor-pointer"
                >
                  系列：{activeSeries}
                  <X className="w-3 h-3" />
                </button>
              )}
              {activeTag && (
                <button
                  type="button"
                  onClick={() => setActiveTag(null)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[11px] cursor-pointer"
                >
                  标签：{activeTag}
                  <X className="w-3 h-3" />
                </button>
              )}
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] underline ml-0.5 cursor-pointer"
                >
                  重置
                </button>
              )}
            </div>

            {/* Sort controls + Batch select toggle */}
            <div className="flex items-center gap-1.5 ml-auto">
              <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-hidden">
                <select
                  aria-label="排序方式"
                  value={sortBy}
                  onChange={(e) => {
                    const nextBy = e.target.value as BookSortBy;
                    const opt = SORT_OPTIONS.find((o) => o.id === nextBy);
                    const nextOrder = opt?.defaultOrder ?? "desc";
                    setSortBy(nextBy);
                    setSortOrder(nextOrder);
                    persistSort(nextBy, nextOrder);
                  }}
                  className="bg-transparent pl-2.5 pr-1.5 py-1.5 text-xs text-[var(--text-ink)] focus:outline-none cursor-pointer"
                >
                  {SORT_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    const nextOrder = sortOrder === "asc" ? "desc" : "asc";
                    setSortOrder(nextOrder);
                    persistSort(sortBy, nextOrder);
                  }}
                  className="px-2 py-1.5 border-l border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  title={sortOrder === "asc" ? "当前升序（点击切降序）" : "当前降序（点击切升序）"}
                >
                  {sortOrder === "asc" ? (
                    <ArrowUpNarrowWide className="w-3.5 h-3.5" />
                  ) : (
                    <ArrowDownWideNarrow className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              {books.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectionMode((prev) => {
                      const next = !prev;
                      if (!next) {
                        setSelectedIds(new Set());
                        lastSelectedIdRef.current = null;
                      }
                      return next;
                    });
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                    selectionMode
                      ? "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-ink)]"
                  }`}
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>{selectionMode ? "退出批量" : "批量管理"}</span>
                </button>
              )}
            </div>
          </div>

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
                  ? "点击右上角「导入电子书」或直接拖拽 .epub / .pdf / .mobi / .azw3 / .txt / .md 文件到此页面（MOBI / TXT / MD 将自动转为 EPUB），即可在手机和电脑同步阅读。"
                  : "尝试更换搜索关键词或重置书架/标签/阅读状态筛选。"}
              </p>
              {books.length === 0 ? (
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-5 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-sm font-medium transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  导入第一本电子书
                </button>
              ) : (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="mt-4 px-3.5 py-1.5 rounded-lg border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-medium cursor-pointer"
                >
                  重置全部筛选
                </button>
              )}
            </div>
          ) : viewMode === "grid" ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4 sm:gap-5">
              {filteredBooks.map((book) => {
                const pct = Math.min(100, Math.round(book.percentage || 0));
                const fmtLabel = getBookFormatLabel(book);
                const status = getEffectiveStatus(book);
                const selected = selectedIds.has(book.id);

                const cardInner = (
                  <>
                    <div
                      className={`relative aspect-[2/3] w-full rounded-lg overflow-hidden border bg-[var(--bg-card)] shadow-xs transition-all ${
                        selectionMode && selected
                          ? "border-[var(--accent)] ring-2 ring-[var(--accent)]"
                          : "border-[var(--border-subtle)] group-hover:shadow-md group-hover:-translate-y-0.5"
                      }`}
                    >
                      {book.cover_path ? (
                        // eslint-disable-next-line @next/next/no-img-element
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

                      {/* Top-left badge: Selection checkbox OR Format/Finished badge */}
                      {selectionMode ? (
                        <span
                          className={`absolute top-2 left-2 z-20 w-5 h-5 rounded-md border flex items-center justify-center transition-colors ${
                            selected
                              ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-contrast)]"
                              : "bg-black/55 border-white/70 text-transparent"
                          }`}
                        >
                          <Check className="w-3.5 h-3.5" />
                        </span>
                      ) : (
                        <div className="absolute top-2 left-2 flex flex-col items-start gap-1">
                          {fmtLabel === "PDF" && (
                            <span className="px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-semibold tracking-wider leading-none">
                              PDF
                            </span>
                          )}
                          {status === "finished" && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-700/90 text-white text-[10px] font-medium leading-none">
                              <Check className="w-2.5 h-2.5" />
                              已读完
                            </span>
                          )}
                        </div>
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
                      {book.series && (
                        <p className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                          {book.series}
                          {book.series_index != null
                            ? ` #${book.series_index}`
                            : ""}
                        </p>
                      )}
                      <div className="flex items-center justify-between gap-2 mt-1 text-[11px] text-[var(--text-muted)]">
                        <span className="truncate">{book.author}</span>
                        <span className="shrink-0 tabular-nums">
                          {status === "finished"
                            ? "已读完"
                            : pct > 0
                              ? `${pct}%`
                              : formatFileSize(book.file_size)}
                        </span>
                      </div>
                    </div>
                  </>
                );

                return (
                  <div key={book.id} className="group relative flex flex-col">
                    {selectionMode ? (
                      <div
                        role="checkbox"
                        aria-checked={selected}
                        tabIndex={0}
                        onClick={(e) => toggleBookSelected(book.id, e.shiftKey)}
                        onKeyDown={(e) => {
                          if (e.key === " " || e.key === "Enter") {
                            e.preventDefault();
                            toggleBookSelected(book.id, e.shiftKey);
                          }
                        }}
                        className="flex flex-col text-left cursor-pointer select-none"
                      >
                        {cardInner}
                      </div>
                    ) : (
                      <Link href={`/read/${book.id}`} className="flex flex-col">
                        {cardInner}
                      </Link>
                    )}

                    {/* Quick actions (hidden during selection mode to prevent accidental delete) */}
                    {!selectionMode && (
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
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-hidden">
              {filteredBooks.map((book) => {
                const pct = Math.min(100, Math.round(book.percentage || 0));
                const fmtLabel = getBookFormatLabel(book);
                const status = getEffectiveStatus(book);
                const selected = selectedIds.has(book.id);

                const rowContent = (
                  <>
                    <div className="w-11 aspect-[2/3] rounded-md overflow-hidden shrink-0 border border-[var(--border-subtle)]">
                      {book.cover_path ? (
                        // eslint-disable-next-line @next/next/no-img-element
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
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h3 className="text-sm font-medium truncate">
                          {book.title}
                        </h3>
                        <span className="shrink-0 px-1.5 py-0.5 rounded border border-[var(--border-subtle)] text-[10px] font-medium text-[var(--text-muted)]">
                          {fmtLabel}
                        </span>
                        {status === "finished" && (
                          <span className="shrink-0 px-1.5 py-0.5 rounded bg-emerald-600/15 text-emerald-700 dark:text-emerald-400 text-[10px] font-medium">
                            已读完
                          </span>
                        )}
                        {book.series && (
                          <span className="shrink-0 px-1.5 py-0.5 rounded bg-[var(--bg-muted)] text-[10px] text-[var(--text-soft)]">
                            {book.series}
                            {book.series_index != null
                              ? ` #${book.series_index}`
                              : ""}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[var(--text-muted)] truncate mt-0.5">
                        {book.author}
                        {book.language ? ` · ${book.language}` : ""} ·{" "}
                        {formatFileSize(book.file_size)}
                      </p>
                      {(book.tags || []).length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 mt-1">
                          {(book.tags || []).slice(0, 4).map((t) => (
                            <span
                              key={t}
                              className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[10px] text-[var(--text-soft)]"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="text-right shrink-0 hidden sm:block">
                      <div className="text-xs font-medium tabular-nums">
                        {status === "finished" ? "已读完" : `${pct}%`}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {formatRelativeTime(
                          book.progress_updated_at || book.last_opened_at
                        )}
                      </div>
                    </div>
                  </>
                );

                return (
                  <div
                    key={book.id}
                    className={`flex items-center gap-3 pr-3 transition-colors ${
                      selectionMode && selected
                        ? "bg-[var(--accent-soft)]/70"
                        : "hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {selectionMode ? (
                      <div
                        role="checkbox"
                        aria-checked={selected}
                        tabIndex={0}
                        onClick={(e) => toggleBookSelected(book.id, e.shiftKey)}
                        onKeyDown={(e) => {
                          if (e.key === " " || e.key === "Enter") {
                            e.preventDefault();
                            toggleBookSelected(book.id, e.shiftKey);
                          }
                        }}
                        className="flex-1 min-w-0 flex items-center gap-3.5 p-3.5 cursor-pointer select-none"
                      >
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                            selected
                              ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-contrast)]"
                              : "border-[var(--border-strong)]"
                          }`}
                        >
                          {selected && <Check className="w-3 h-3" />}
                        </span>
                        {rowContent}
                      </div>
                    ) : (
                      <>
                        <Link
                          href={`/read/${book.id}`}
                          className="flex-1 min-w-0 flex items-center gap-4 p-3.5"
                        >
                          {rowContent}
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
                            disabled={deletingId === book.id}
                            onClick={(e) => handleDelete(e, book)}
                            className="p-2 rounded-lg text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 disabled:opacity-45 transition-colors cursor-pointer"
                            title="删除书籍"
                          >
                            {deletingId === book.id ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Trash2 className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </main>
      </div>

      {/* Mobile Organization Drawer */}
      {mobileFiltersOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/45 backdrop-blur-xs"
            onClick={() => setMobileFiltersOpen(false)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="书架与筛选"
            className="relative z-10 w-72 max-w-[84vw] h-full bg-[var(--bg-paper)] border-r border-[var(--border-subtle)] p-4 overflow-y-auto safe-top safe-bottom"
          >
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-[var(--border-subtle)]">
              <span className="text-sm font-semibold">书架与筛选</span>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setMobileFiltersOpen(false)}
                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {renderOrganizationSidebar(() => setMobileFiltersOpen(false))}
          </div>
        </div>
      )}

      {/* Sticky Bottom Batch Action Bar */}
      {selectionMode && (
        <div className="fixed bottom-4 inset-x-0 z-40 px-4 flex justify-center pointer-events-none safe-bottom">
          <div className="pointer-events-auto max-w-2xl w-full rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-card)]/96 backdrop-blur-md shadow-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 text-xs">
              <span className="font-semibold tabular-nums">
                已选 {selectedIds.size} 本
              </span>
              <button
                type="button"
                onClick={handleSelectAllFiltered}
                className="text-[var(--text-muted)] hover:text-[var(--text-ink)] underline cursor-pointer"
              >
                {filteredBooks.length > 0 &&
                filteredBooks.every((b) => selectedIds.has(b.id))
                  ? "取消全选"
                  : `全选当前 (${filteredBooks.length})`}
              </button>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => {
                  setBatchModalTab("shelves");
                  setBatchModalOpen(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-45 text-xs font-medium cursor-pointer"
              >
                <FolderInput className="w-3.5 h-3.5" />
                移入书架
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => {
                  setBatchModalTab("metadata");
                  setBatchModalOpen(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-45 text-xs font-medium cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                批量编辑
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0 || batchDeleting}
                onClick={handleBatchDelete}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-45 text-white text-xs font-medium cursor-pointer"
              >
                {batchDeleting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                删除
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectionMode(false);
                  setSelectedIds(new Set());
                  lastSelectedIdRef.current = null;
                }}
                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                title="退出批量模式 (Esc)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      <BookEditModal
        book={editingBook}
        shelves={shelves}
        allTags={tags}
        allSeries={allSeriesNames}
        onClose={() => setEditingBook(null)}
        onUpdated={handleBookUpdated}
        onShelvesChanged={setShelves}
      />

      <BatchEditModal
        open={batchModalOpen}
        selectedIds={Array.from(selectedIds)}
        initialTab={batchModalTab}
        shelves={shelves}
        allTags={tags}
        allSeries={allSeriesNames}
        onClose={() => setBatchModalOpen(false)}
        onShelvesChanged={setShelves}
        onApplied={({ books: nextBooks, shelves: nextShelves, tags: nextTags, affectedCount }) => {
          setBooks(nextBooks);
          setShelves(nextShelves);
          setTags(nextTags);
          setSelectedIds(new Set());
          setSelectionMode(false);
          setUploadNotice(`已批量更新 ${affectedCount} 本书籍。`);
        }}
      />

      <PdfPasswordModal
        open={Boolean(pendingEncryptedUpload)}
        filename={pendingEncryptedUpload?.file.name || ""}
        errorMessage={pendingEncryptedUpload?.error}
        submitting={pendingEncryptedUpload?.submitting}
        onSubmit={handleSubmitPdfPassword}
        onCancel={() => {
          const nextQueue = pendingEncryptedUpload?.remainingFiles || [];
          setPendingEncryptedUpload(null);
          if (nextQueue.length > 0) {
            void handleUploadFiles(nextQueue);
          }
        }}
      />
    </div>
  );
}
