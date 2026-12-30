"use client";

import { useEffect, useRef, useState } from "react";
import {
  Check,
  Download,
  FolderPlus,
  ImagePlus,
  Loader2,
  Tag as TagIcon,
  Trash2,
  X,
} from "lucide-react";
import { Book, ReadingStatus, Shelf, Tag } from "@/lib/types";

interface BookEditModalProps {
  book: Book | null;
  shelves: Shelf[];
  allTags: Tag[];
  allSeries: string[];
  onClose: () => void;
  onUpdated: (book: Book, nextShelves?: Shelf[], nextTags?: Tag[]) => void;
  onShelvesChanged?: (shelves: Shelf[]) => void;
}

type StatusChoice = "auto" | ReadingStatus;

const STATUS_OPTIONS: Array<{ id: StatusChoice; label: string }> = [
  { id: "auto", label: "自动" },
  { id: "unread", label: "未读" },
  { id: "reading", label: "在读" },
  { id: "finished", label: "已读完" },
];

export function BookEditModal({
  book,
  shelves,
  allTags,
  allSeries,
  onClose,
  onUpdated,
  onShelvesChanged,
}: BookEditModalProps) {
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [language, setLanguage] = useState("");
  const [description, setDescription] = useState("");
  const [series, setSeries] = useState("");
  const [seriesIndex, setSeriesIndex] = useState("");
  const [statusChoice, setStatusChoice] = useState<StatusChoice>("auto");
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [shelfIds, setShelfIds] = useState<string[]>([]);
  const [newShelfName, setNewShelfName] = useState("");
  const [creatingShelf, setCreatingShelf] = useState(false);

  const [coverPath, setCoverPath] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [error, setError] = useState("");
  const coverInputRef = useRef<HTMLInputElement>(null);

  const bookId = book?.id ?? null;
  const bookCoverPath = book?.cover_path ?? null;
  const isBusy = saving || uploadingCover || creatingShelf;

  useEffect(() => {
    if (!book) return;
    setTitle(book.title || "");
    setAuthor(book.author || "");
    setLanguage(book.language || "");
    setDescription(book.description || "");
    setSeries(book.series || "");
    setSeriesIndex(
      typeof book.series_index === "number" ? String(book.series_index) : ""
    );
    setStatusChoice(
      book.reading_status_manual && book.reading_status
        ? book.reading_status
        : "auto"
    );
    setTags(book.tags ? [...book.tags] : []);
    setTagInput("");
    setShelfIds(book.shelf_ids ? [...book.shelf_ids] : []);
    setNewShelfName("");
    setError("");
    // Reset form text fields only when opening a different book so cover updates keep unsaved edits
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId]);

  useEffect(() => {
    setCoverPath(bookCoverPath);
  }, [bookId, bookCoverPath]);

  useEffect(() => {
    if (!book) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isBusy) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [book, isBusy, onClose]);

  if (!book) return null;

  function addTagTokens(raw: string) {
    const parts = raw
      .split(/[,，;；\n]/)
      .map((s) => s.replace(/^#+/, "").replace(/\s+/g, " ").trim().slice(0, 40))
      .filter(Boolean);
    if (parts.length === 0) return;
    setTags((prev) => {
      const seen = new Set(prev.map((t) => t.toLowerCase()));
      const next = [...prev];
      for (const p of parts) {
        const k = p.toLowerCase();
        if (!seen.has(k) && next.length < 30) {
          seen.add(k);
          next.push(p);
        }
      }
      return next;
    });
  }

  function toggleShelf(id: string) {
    setShelfIds((prev) =>
      prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id]
    );
  }

  async function handleQuickCreateShelf() {
    const name = newShelfName.trim();
    if (!name) return;
    setCreatingShelf(true);
    setError("");
    try {
      const res = await fetch("/api/shelves", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.shelf) {
        setError(data.error || "新建书架失败");
        return;
      }
      if (Array.isArray(data.shelves)) {
        onShelvesChanged?.(data.shelves);
      }
      setShelfIds((prev) =>
        prev.includes(data.shelf.id) ? prev : [...prev, data.shelf.id]
      );
      setNewShelfName("");
    } catch {
      setError("网络异常，新建书架失败");
    } finally {
      setCreatingShelf(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!book) return;
    if (!title.trim()) {
      setError("书名不能为空");
      return;
    }

    // Flush pending tag input before saving
    const mergedTags = [...tags];
    if (tagInput.trim()) {
      const seen = new Set(mergedTags.map((t) => t.toLowerCase()));
      for (const part of tagInput.split(/[,，;；\n]/)) {
        const cleaned = part.replace(/^#+/, "").replace(/\s+/g, " ").trim().slice(0, 40);
        if (cleaned && !seen.has(cleaned.toLowerCase()) && mergedTags.length < 30) {
          seen.add(cleaned.toLowerCase());
          mergedTags.push(cleaned);
        }
      }
    }

    let parsedSeriesIndex: number | null = null;
    if (series.trim() && seriesIndex.trim()) {
      const num = Number(seriesIndex.trim());
      if (!Number.isFinite(num) || num < 0) {
        setError("系列序号必须为非负数字（如 1、2、2.5）");
        return;
      }
      parsedSeriesIndex = num;
    }

    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/books/${book.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          author: author.trim(),
          language: language.trim(),
          description: description.trim(),
          series: series.trim(),
          series_index: parsedSeriesIndex,
          reading_status: statusChoice,
          tags: mergedTags,
          shelf_ids: shelfIds,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.book) {
        setError(data.error || "保存失败");
        return;
      }
      onUpdated(data.book, data.shelves, data.tags);
      onClose();
    } catch {
      setError("网络异常，保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function handleUploadCover(file: File) {
    if (!book) return;
    setUploadingCover(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/api/books/${book.id}/cover`, {
        method: "POST",
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.book) {
        setError(data.error || "更换封面失败");
        return;
      }
      setCoverPath(data.book.cover_path ?? null);
      onUpdated(data.book);
    } catch {
      setError("网络异常，封面上传失败");
    } finally {
      setUploadingCover(false);
      if (coverInputRef.current) coverInputRef.current.value = "";
    }
  }

  async function handleRemoveCover() {
    if (!book) return;
    setUploadingCover(true);
    setError("");
    try {
      const res = await fetch(`/api/books/${book.id}/cover`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.book) {
        setError(data.error || "移除封面失败");
        return;
      }
      setCoverPath(null);
      onUpdated(data.book);
    } catch {
      setError("网络异常，移除封面失败");
    } finally {
      setUploadingCover(false);
    }
  }

  const tagSuggestions = allTags.filter(
    (t) => !tags.some((cur) => cur.toLowerCase() === t.name.toLowerCase())
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
      <div
        className="fixed inset-0"
        onClick={() => {
          if (!isBusy) onClose();
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="编辑书籍信息"
        className="relative z-10 w-full max-w-xl rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
          <h2 className="text-sm font-semibold tracking-tight">编辑书籍信息</h2>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="关闭"
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
          {/* Cover section */}
          <div className="flex items-start gap-4">
            <div className="w-20 aspect-[2/3] rounded-md overflow-hidden shrink-0 border border-[var(--border-subtle)] bg-[var(--bg-muted)] flex items-center justify-center text-[11px] text-[var(--text-muted)]">
              {coverPath ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/books/${book.id}/cover?v=${encodeURIComponent(coverPath)}`}
                  alt={title || book.title}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span>无封面</span>
              )}
            </div>

            <div className="flex-1 space-y-2 pt-0.5">
              <div className="text-xs font-medium">书籍封面</div>
              <p className="text-[11px] text-[var(--text-muted)]">
                支持 JPG、PNG、WebP 或 GIF（最大 5 MB）。
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleUploadCover(f);
                  }}
                />
                <button
                  type="button"
                  disabled={uploadingCover}
                  onClick={() => coverInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                >
                  {uploadingCover ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ImagePlus className="w-3.5 h-3.5" />
                  )}
                  更换封面
                </button>
                {coverPath && (
                  <button
                    type="button"
                    disabled={uploadingCover}
                    onClick={handleRemoveCover}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    移除
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs text-[var(--text-muted)] mb-1">
                书名
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-transparent text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs text-[var(--text-muted)] mb-1">
                  作者
                </label>
                <input
                  type="text"
                  value={author}
                  onChange={(e) => setAuthor(e.target.value)}
                  placeholder="未知作者"
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-transparent text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-xs text-[var(--text-muted)] mb-1">
                  语言
                </label>
                <input
                  type="text"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  placeholder="zh / en / ja"
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-transparent text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                />
              </div>
            </div>

            {/* Series & Index */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs text-[var(--text-muted)] mb-1">
                  系列（可选）
                </label>
                <input
                  type="text"
                  list="inkleaf-series-datalist"
                  value={series}
                  onChange={(e) => setSeries(e.target.value)}
                  placeholder="例如：三体、银河帝国"
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-transparent text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                />
                {allSeries.length > 0 && (
                  <datalist id="inkleaf-series-datalist">
                    {allSeries.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>
                )}
              </div>
              <div>
                <label className="block text-xs text-[var(--text-muted)] mb-1">
                  系列序号
                </label>
                <input
                  type="number"
                  step="any"
                  min={0}
                  value={seriesIndex}
                  onChange={(e) => setSeriesIndex(e.target.value)}
                  disabled={!series.trim()}
                  placeholder="1"
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-transparent text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)] disabled:opacity-45"
                />
              </div>
            </div>

            {/* Reading Status */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs text-[var(--text-muted)]">阅读状态</label>
                <span className="text-[11px] text-[var(--text-muted)]">
                  自动模式按进度判定（≥98% 为已读完）
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {STATUS_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setStatusChoice(opt.id)}
                    className={`py-1.5 rounded-lg text-xs border transition-colors cursor-pointer ${
                      statusChoice === opt.id
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium"
                        : "border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Tags */}
            <div className="space-y-1.5">
              <label className="block text-xs text-[var(--text-muted)]">
                标签（回车或逗号添加）
              </label>
              <div className="flex flex-wrap items-center gap-1.5 p-2 rounded-lg border border-[var(--border-strong)] bg-transparent min-h-[40px]">
                {tags.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[var(--text-ink)] text-xs"
                  >
                    <TagIcon className="w-3 h-3 opacity-60" />
                    {t}
                    <button
                      type="button"
                      onClick={() => setTags((prev) => prev.filter((x) => x !== t))}
                      className="text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
                      aria-label={`移除标签 ${t}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
                <input
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter" || e.key === "," || e.key === "，") {
                      e.preventDefault();
                      addTagTokens(tagInput);
                      setTagInput("");
                    } else if (e.key === "Backspace" && !tagInput && tags.length > 0) {
                      setTags((prev) => prev.slice(0, -1));
                    }
                  }}
                  onBlur={() => {
                    if (tagInput.trim()) {
                      addTagTokens(tagInput);
                      setTagInput("");
                    }
                  }}
                  placeholder={tags.length === 0 ? "如：科幻, 历史, 精读" : "添加标签…"}
                  className="flex-1 min-w-[100px] bg-transparent text-xs focus:outline-none py-0.5"
                />
              </div>
              {tagSuggestions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  <span className="text-[11px] text-[var(--text-muted)] mr-0.5">
                    已有标签：
                  </span>
                  {tagSuggestions.slice(0, 10).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => addTagTokens(t.name)}
                      className="px-2 py-0.5 rounded-md border border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-soft)] cursor-pointer"
                    >
                      + {t.name}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Shelves */}
            <div className="space-y-1.5">
              <label className="block text-xs text-[var(--text-muted)]">
                所属书架 / 合集
              </label>
              {shelves.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {shelves.map((s) => {
                    const active = shelfIds.includes(s.id);
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => toggleShelf(s.id)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                          active
                            ? "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium"
                            : "border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {active && <Check className="w-3 h-3" />}
                        {s.name}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-[11px] text-[var(--text-muted)]">
                  还没有自定义书架，可在下方快速新建。
                </p>
              )}
              <div className="flex items-center gap-1.5 pt-1">
                <input
                  type="text"
                  value={newShelfName}
                  onChange={(e) => setNewShelfName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleQuickCreateShelf();
                    }
                  }}
                  placeholder="新建书架名称…"
                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-transparent text-xs focus:outline-none focus:border-[var(--border-strong)]"
                />
                <button
                  type="button"
                  disabled={creatingShelf || !newShelfName.trim()}
                  onClick={handleQuickCreateShelf}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-45 text-xs cursor-pointer"
                >
                  {creatingShelf ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FolderPlus className="w-3.5 h-3.5" />
                  )}
                  新建
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs text-[var(--text-muted)] mb-1">
                简介
              </label>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="可选：补充书籍简介或备注…"
                className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-transparent text-xs leading-relaxed focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
              />
            </div>
          </div>

          {error && <p className="text-xs text-red-500">{error}</p>}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <a
              href={`/api/books/${book.id}/file?download=1`}
              download
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-medium transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              下载原文件
            </a>

            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                disabled={isBusy}
                onClick={onClose}
                className="px-3.5 py-1.5 rounded-lg text-xs text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-60 text-[var(--accent-contrast)] text-xs font-medium transition-colors cursor-pointer"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                保存修改
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
