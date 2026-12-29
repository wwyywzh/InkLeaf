"use client";

import { useEffect, useRef, useState } from "react";
import {
  Download,
  ImagePlus,
  Loader2,
  Trash2,
  X,
} from "lucide-react";
import { Book } from "@/lib/types";

interface BookEditModalProps {
  book: Book | null;
  onClose: () => void;
  onUpdated: (book: Book) => void;
}

export function BookEditModal({
  book,
  onClose,
  onUpdated,
}: BookEditModalProps) {
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [description, setDescription] = useState("");
  const [coverPath, setCoverPath] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const [error, setError] = useState("");
  const coverInputRef = useRef<HTMLInputElement>(null);

  const bookId = book?.id ?? null;
  const bookCoverPath = book?.cover_path ?? null;

  useEffect(() => {
    if (!book) return;
    setTitle(book.title || "");
    setAuthor(book.author || "");
    setDescription(book.description || "");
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
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [book, onClose]);

  if (!book) return null;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!book) return;
    if (!title.trim()) {
      setError("书名不能为空");
      return;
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
          description: description.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.book) {
        setError(data.error || "保存失败");
        return;
      }
      onUpdated(data.book);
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 w-full max-w-lg rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
          <h2 className="text-sm font-semibold tracking-tight">编辑书籍信息</h2>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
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

            <div>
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
            <div className="flex flex-wrap items-center gap-1.5">
              <a
                href={`/api/books/${book.id}/file?download=1`}
                download
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-soft)] transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                下载电子书
              </a>
              <a
                href={`/api/books/${book.id}/export?format=md`}
                download
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-soft)] transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                导出笔记 (.md)
              </a>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-[var(--accent-contrast)] text-xs font-medium transition-colors cursor-pointer"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                保存
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
