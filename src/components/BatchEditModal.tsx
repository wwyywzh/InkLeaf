"use client";

import { useEffect, useState } from "react";
import { Check, FolderPlus, Loader2, Tag as TagIcon, X } from "lucide-react";
import { Book, ReadingStatus, Shelf, Tag } from "@/lib/types";

interface BatchEditModalProps {
  open: boolean;
  selectedIds: string[];
  initialTab?: "metadata" | "shelves";
  shelves: Shelf[];
  allTags: Tag[];
  allSeries: string[];
  onClose: () => void;
  onApplied: (payload: {
    books: Book[];
    shelves: Shelf[];
    tags: Tag[];
    affectedCount: number;
  }) => void;
  onShelvesChanged?: (shelves: Shelf[]) => void;
}

type StatusChoice = "unchanged" | "auto" | ReadingStatus;
type TagOp = "unchanged" | "add" | "replace" | "remove";
type ShelfOp = "unchanged" | "add" | "replace" | "remove";

export function BatchEditModal({
  open,
  selectedIds,
  initialTab = "metadata",
  shelves,
  allTags,
  allSeries,
  onClose,
  onApplied,
  onShelvesChanged,
}: BatchEditModalProps) {
  const [applyAuthor, setApplyAuthor] = useState(false);
  const [author, setAuthor] = useState("");
  const [applyLanguage, setApplyLanguage] = useState(false);
  const [language, setLanguage] = useState("");
  const [applySeries, setApplySeries] = useState(false);
  const [series, setSeries] = useState("");
  const [statusChoice, setStatusChoice] = useState<StatusChoice>("unchanged");

  const [tagOp, setTagOp] = useState<TagOp>("unchanged");
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");

  const [shelfOp, setShelfOp] = useState<ShelfOp>("unchanged");
  const [shelfIds, setShelfIds] = useState<string[]>([]);
  const [newShelfName, setNewShelfName] = useState("");
  const [creatingShelf, setCreatingShelf] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const isBusy = saving || creatingShelf;

  useEffect(() => {
    if (!open) return;
    setApplyAuthor(false);
    setAuthor("");
    setApplyLanguage(false);
    setLanguage("");
    setApplySeries(false);
    setSeries("");
    setStatusChoice("unchanged");
    setTagOp("unchanged");
    setTags([]);
    setTagInput("");
    setShelfOp(initialTab === "shelves" ? "add" : "unchanged");
    setShelfIds([]);
    setNewShelfName("");
    setError("");
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isBusy) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isBusy, onClose]);

  if (!open) return null;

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
        if (!seen.has(p.toLowerCase()) && next.length < 30) {
          seen.add(p.toLowerCase());
          next.push(p);
        }
      }
      return next;
    });
  }

  function toggleShelf(id: string) {
    setShelfIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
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
      if (shelfOp === "unchanged") setShelfOp("add");
      setNewShelfName("");
    } catch {
      setError("网络异常，新建书架失败");
    } finally {
      setCreatingShelf(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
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

    const patch: Record<string, unknown> = {};
    if (applyAuthor) patch.author = author.trim();
    if (applyLanguage) patch.language = language.trim();
    if (applySeries) patch.series = series.trim();
    if (statusChoice !== "unchanged") patch.reading_status = statusChoice;

    if (tagOp === "replace") {
      patch.setTags = mergedTags;
    } else if (tagOp === "add") {
      if (mergedTags.length === 0) {
        setError("请输入要追加的标签");
        return;
      }
      patch.addTags = mergedTags;
    } else if (tagOp === "remove") {
      if (mergedTags.length === 0) {
        setError("请选择或输入要移除的标签");
        return;
      }
      patch.removeTags = mergedTags;
    }

    if (shelfOp === "replace") {
      patch.setShelfIds = shelfIds;
    } else if (shelfOp === "add") {
      if (shelfIds.length === 0) {
        setError("请选择要加入的目标书架");
        return;
      }
      patch.addShelfIds = shelfIds;
    } else if (shelfOp === "remove") {
      if (shelfIds.length === 0) {
        setError("请选择要移出的书架");
        return;
      }
      patch.removeShelfIds = shelfIds;
    }

    if (Object.keys(patch).length === 0) {
      setError("请至少勾选或设置一项要批量修改的内容");
      return;
    }

    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/books/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update",
          bookIds: selectedIds,
          patch,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "批量更新失败");
        return;
      }
      onApplied({
        books: data.books || [],
        shelves: data.shelves || [],
        tags: data.tags || [],
        affectedCount: data.affectedCount ?? selectedIds.length,
      });
      onClose();
    } catch {
      setError("网络异常，批量更新失败");
    } finally {
      setSaving(false);
    }
  }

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
        aria-label={initialTab === "shelves" ? "批量移动至书架" : "批量修改书籍信息"}
        className="relative z-10 w-full max-w-xl rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
          <div>
            <h2 className="text-sm font-semibold tracking-tight">
              {initialTab === "shelves" ? "批量移动至书架" : "批量修改书籍信息"}
            </h2>
            <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
              已选择 {selectedIds.length} 本书，仅应用已启用或已修改的项目
            </p>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="关闭"
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          {/* Shelves Section */}
          <div className="rounded-lg border border-[var(--border-subtle)] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-medium">自定义书架 / 合集</span>
              <div className="inline-flex rounded-md border border-[var(--border-subtle)] p-0.5 text-[11px]">
                {(
                  [
                    { id: "unchanged", label: "不改" },
                    { id: "add", label: "加入" },
                    { id: "replace", label: "移动到" },
                    { id: "remove", label: "移出" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setShelfOp(opt.id)}
                    className={`px-2 py-0.5 rounded cursor-pointer transition-colors ${
                      shelfOp === opt.id
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                        : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {shelfOp !== "unchanged" && (
              <div className="space-y-2 pt-1">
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
                    暂无书架，请在下方新建。
                  </p>
                )}

                <div className="flex items-center gap-1.5">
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
                    placeholder="快速新建书架…"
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
                {shelfOp === "replace" && (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    「移动到」会替换所选书籍原有的书架归属（不选任何书架则清空书架归属）。
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Tags Section */}
          <div className="rounded-lg border border-[var(--border-subtle)] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-medium">标签</span>
              <div className="inline-flex rounded-md border border-[var(--border-subtle)] p-0.5 text-[11px]">
                {(
                  [
                    { id: "unchanged", label: "不改" },
                    { id: "add", label: "追加" },
                    { id: "replace", label: "覆盖" },
                    { id: "remove", label: "移除" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setTagOp(opt.id)}
                    className={`px-2 py-0.5 rounded cursor-pointer transition-colors ${
                      tagOp === opt.id
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                        : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {tagOp !== "unchanged" && (
              <div className="space-y-1.5 pt-1">
                <div className="flex flex-wrap items-center gap-1.5 p-2 rounded-lg border border-[var(--border-strong)] bg-transparent min-h-[38px]">
                  {tags.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-xs"
                    >
                      <TagIcon className="w-3 h-3 opacity-60" />
                      {t}
                      <button
                        type="button"
                        onClick={() => setTags((prev) => prev.filter((x) => x !== t))}
                        aria-label={`移除标签 ${t}`}
                        className="text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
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
                    placeholder="输入标签后回车…"
                    className="flex-1 min-w-[100px] bg-transparent text-xs focus:outline-none"
                  />
                </div>
                {allTags.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {allTags
                      .filter((t) => !tags.some((x) => x.toLowerCase() === t.name.toLowerCase()))
                      .slice(0, 12)
                      .map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => addTagTokens(t.name)}
                          className="px-2 py-0.5 rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-soft)] cursor-pointer"
                        >
                          + {t.name}
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Reading Status */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium">阅读状态</label>
            <div className="grid grid-cols-5 gap-1.5">
              {(
                [
                  { id: "unchanged", label: "不改" },
                  { id: "auto", label: "自动" },
                  { id: "unread", label: "未读" },
                  { id: "reading", label: "在读" },
                  { id: "finished", label: "已读完" },
                ] as const
              ).map((opt) => (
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

          {/* Metadata overrides */}
          <div className="space-y-3 pt-1">
            <div className="space-y-1.5">
              <label className="inline-flex items-center gap-2 text-xs cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={applyAuthor}
                  onChange={(e) => setApplyAuthor(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>统一修改作者</span>
              </label>
              {applyAuthor && (
                <input
                  type="text"
                  value={author}
                  onChange={(e) => setAuthor(e.target.value)}
                  placeholder="输入新的作者名称"
                  className="w-full px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-transparent text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                />
              )}
            </div>

            <div className="space-y-1.5">
              <label className="inline-flex items-center gap-2 text-xs cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={applySeries}
                  onChange={(e) => setApplySeries(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>统一修改系列（留空将清除系列）</span>
              </label>
              {applySeries && (
                <>
                  <input
                    type="text"
                    list="inkleaf-batch-series-datalist"
                    value={series}
                    onChange={(e) => setSeries(e.target.value)}
                    placeholder="例如：三体（留空则清空）"
                    className="w-full px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-transparent text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                  />
                  {allSeries.length > 0 && (
                    <datalist id="inkleaf-batch-series-datalist">
                      {allSeries.map((s) => (
                        <option key={s} value={s} />
                      ))}
                    </datalist>
                  )}
                </>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="inline-flex items-center gap-2 text-xs cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={applyLanguage}
                  onChange={(e) => setApplyLanguage(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>统一修改语言</span>
              </label>
              {applyLanguage && (
                <input
                  type="text"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  placeholder="例如：zh-CN / en / ja"
                  className="w-full px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-transparent text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                />
              )}
            </div>
          </div>

          {error && <p className="text-xs text-red-500">{error}</p>}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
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
              应用到 {selectedIds.length} 本书
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
