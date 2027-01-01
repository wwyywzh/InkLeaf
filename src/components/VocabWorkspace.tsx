"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  BookMarked,
  BookOpen,
  CheckCircle2,
  Eye,
  Flame,
  Layers,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { AuthGate } from "./AuthGate";
import { formatVocabDueLabel, isVocabDue, isVocabMastered } from "@/lib/srs";
import type {
  VocabReviewRating,
  VocabularyItem,
  VocabularyStats,
} from "@/lib/types";

type VocabFilter = "all" | "due" | "mastered";

const RATING_BUTTONS: Array<{
  id: VocabReviewRating;
  label: string;
  hint: string;
  className: string;
}> = [
  {
    id: "again",
    label: "重来",
    hint: "10 分钟后再看",
    className:
      "border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-500/10",
  },
  {
    id: "hard",
    label: "困难",
    hint: "更短间隔",
    className:
      "border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10",
  },
  {
    id: "good",
    label: "一般",
    hint: "正常推进",
    className:
      "border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10",
  },
  {
    id: "easy",
    label: "简单",
    hint: "更长间隔",
    className:
      "border-sky-300 dark:border-sky-800 text-sky-700 dark:text-sky-400 hover:bg-sky-500/10",
  },
];

export function VocabWorkspace() {
  const [authLocked, setAuthLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [items, setItems] = useState<VocabularyItem[]>([]);
  const [stats, setStats] = useState<VocabularyStats>({
    total: 0,
    due: 0,
    mastered: 0,
    reviewedToday: 0,
  });

  const [tab, setTab] = useState<"review" | "list">("review");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<VocabFilter>("all");

  // Review card state
  const [deck, setDeck] = useState<VocabularyItem[]>([]);
  const [deckInitialized, setDeckInitialized] = useState(false);
  const [cardIndex, setCardIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [ratingBusy, setRatingBusy] = useState(false);
  const [sessionReviewed, setSessionReviewed] = useState(0);

  // List edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTerm, setEditTerm] = useState("");
  const [editMeaning, setEditMeaning] = useState("");
  const [editTranslation, setEditTranslation] = useState("");
  const [editContext, setEditContext] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/vocabulary", { cache: "no-store" });
      if (res.status === 401) {
        setAuthLocked(true);
        return;
      }
      if (!res.ok) throw new Error("加载生词本失败");
      const data = (await res.json()) as {
        items: VocabularyItem[];
        stats: VocabularyStats;
      };
      setItems(Array.isArray(data.items) ? data.items : []);
      if (data.stats) setStats(data.stats);
      setLoading(false);
      return data.items;
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载生词本失败");
      setLoading(false);
      return null;
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Build the review deck from due cards after initial load (or when user clicks restart)
  useEffect(() => {
    if (deckInitialized || loading) return;
    const now = Date.now();
    const due = items
      .filter((it) => isVocabDue(it, now))
      .sort((a, b) => a.due_at - b.due_at || a.created_at - b.created_at);
    setDeck(due);
    setCardIndex(0);
    setRevealed(false);
    setDeckInitialized(true);
  }, [items, loading, deckInitialized]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const now = Date.now();
    return items.filter((it) => {
      if (filter === "due" && it.due_at > now) return false;
      if (filter === "mastered" && !isVocabMastered(it)) return false;
      if (!q) return true;
      return (
        it.term.toLowerCase().includes(q) ||
        it.meaning.toLowerCase().includes(q) ||
        it.translation.toLowerCase().includes(q) ||
        it.context.toLowerCase().includes(q) ||
        it.book_title.toLowerCase().includes(q) ||
        it.chapter_title.toLowerCase().includes(q)
      );
    });
  }, [items, query, filter]);

  const currentCard = deck[cardIndex] || null;

  // Keyboard: space/enter flips, 1-4 rate
  useEffect(() => {
    if (tab !== "review" || !currentCard) return;
    function onKeyDown(e: KeyboardEvent) {
      if (
        e.target instanceof HTMLElement &&
        /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)
      ) {
        return;
      }
      if (!revealed && (e.key === " " || e.key === "Enter")) {
        e.preventDefault();
        setRevealed(true);
        return;
      }
      if (revealed && ["1", "2", "3", "4"].includes(e.key)) {
        e.preventDefault();
        const rating = RATING_BUTTONS[Number(e.key) - 1]?.id;
        if (rating) void handleRate(rating);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, currentCard, revealed]);

  async function handleRate(rating: VocabReviewRating) {
    if (!currentCard || ratingBusy) return;
    setRatingBusy(true);
    try {
      const res = await fetch(`/api/vocabulary/${currentCard.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rating }),
      });
      if (res.status === 401) {
        setAuthLocked(true);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        item?: VocabularyItem;
        stats?: VocabularyStats;
        error?: string;
      };
      if (!res.ok || !data.item) {
        throw new Error(data.error || "提交复习评分失败");
      }
      const updated = data.item;
      setItems((prev) =>
        prev.map((it) => (it.id === updated.id ? updated : it))
      );
      if (data.stats) setStats(data.stats);
      setSessionReviewed((n) => n + 1);
      setRevealed(false);
      setCardIndex((i) => i + 1);
      showToast(
        `${updated.term} · 下次复习：${formatVocabDueLabel(updated.due_at)}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "提交复习评分失败");
    } finally {
      setRatingBusy(false);
    }
  }

  function handleRestartDeck() {
    const now = Date.now();
    const due = items
      .filter((it) => isVocabDue(it, now))
      .sort((a, b) => a.due_at - b.due_at || a.created_at - b.created_at);
    setDeck(due);
    setCardIndex(0);
    setRevealed(false);
    setSessionReviewed(0);
  }

  function beginEdit(item: VocabularyItem) {
    setEditingId(item.id);
    setEditTerm(item.term);
    setEditMeaning(item.meaning);
    setEditTranslation(item.translation);
    setEditContext(item.context);
  }

  async function handleSaveEdit(id: string) {
    if (savingId) return;
    if (!editTerm.trim()) {
      setError("生词文本不能为空");
      return;
    }
    setSavingId(id);
    setError("");
    try {
      const res = await fetch(`/api/vocabulary/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          term: editTerm.trim(),
          meaning: editMeaning.trim(),
          translation: editTranslation.trim(),
          context: editContext.trim(),
        }),
      });
      if (res.status === 401) {
        setAuthLocked(true);
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        item?: VocabularyItem;
        stats?: VocabularyStats;
        error?: string;
      };
      if (!res.ok || !data.item) {
        throw new Error(data.error || "保存修改失败");
      }
      const updated = data.item;
      setItems((prev) =>
        prev.map((it) => (it.id === updated.id ? updated : it))
      );
      if (data.stats) setStats(data.stats);
      setEditingId(null);
      showToast("生词已更新");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存修改失败");
    } finally {
      setSavingId(null);
    }
  }

  async function handleDelete(id: string) {
    if (deletingId) return;
    if (!window.confirm("确认从生词本删除这条记录？")) return;
    setDeletingId(id);
    setError("");
    try {
      const res = await fetch(`/api/vocabulary/${id}`, { method: "DELETE" });
      if (res.status === 401) {
        setAuthLocked(true);
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "删除失败");
      }
      setItems((prev) => prev.filter((it) => it.id !== id));
      setDeck((prev) => prev.filter((it) => it.id !== id));
      await refresh();
      showToast("已删除");
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setDeletingId(null);
    }
  }

  if (authLocked) {
    return <AuthGate onUnlocked={() => setAuthLocked(false)} />;
  }

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg-paper)] text-[var(--text-ink)] safe-top safe-bottom">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/92 backdrop-blur-md">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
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
              <BookMarked className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm font-semibold tracking-tight leading-tight truncate">
                生词本
              </h1>
              <p className="text-[11px] text-[var(--text-muted)] truncate tabular-nums">
                共 {stats.total} 词 · 待复习 {stats.due} · 已掌握 {stats.mastered}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-medium cursor-pointer"
            title="刷新生词本"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[var(--text-soft)]" />
            <span className="hidden sm:inline">刷新</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-5 space-y-4 pb-16">
        {/* Stats & Tabs */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {[
            { label: "总词条", value: stats.total, icon: BookMarked },
            { label: "待复习", value: stats.due, icon: Flame },
            { label: "已掌握", value: stats.mastered, icon: CheckCircle2 },
            { label: "今日已复习", value: stats.reviewedToday, icon: Layers },
          ].map((s) => {
            const Icon = s.icon;
            return (
              <div
                key={s.label}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2.5 flex items-center gap-2.5"
              >
                <Icon className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] text-[var(--text-muted)] truncate">
                    {s.label}
                  </div>
                  <div className="text-base font-semibold tabular-nums leading-tight">
                    {s.value}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="inline-flex rounded-lg border border-[var(--border-subtle)] p-0.5 bg-[var(--bg-card)]">
          <button
            type="button"
            onClick={() => setTab("review")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              tab === "review"
                ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                : "text-[var(--text-soft)] hover:text-[var(--text-ink)]"
            }`}
          >
            复习卡片
          </button>
          <button
            type="button"
            onClick={() => setTab("list")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              tab === "list"
                ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                : "text-[var(--text-soft)] hover:text-[var(--text-ink)]"
            }`}
          >
            全部词条 ({stats.total})
          </button>
        </div>

        {error && (
          <div className="rounded-lg border border-red-300 dark:border-red-900 bg-red-500/5 p-3 text-xs text-red-600 dark:text-red-400 flex items-center justify-between gap-2">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError("")}
              className="p-0.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {loading ? (
          <div className="py-16 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
            <Loader2 className="w-4 h-4 animate-spin" />
            加载生词本…
          </div>
        ) : tab === "review" ? (
          <section className="space-y-4">
            {deck.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-card)] p-10 text-center space-y-3">
                <BookOpen className="w-8 h-8 text-[var(--text-muted)] mx-auto" />
                <p className="text-sm font-medium">
                  {items.length === 0 ? "生词本还是空的" : "当前没有待复习的词条"}
                </p>
                <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto leading-relaxed">
                  {items.length === 0
                    ? "在阅读器里划选单词或短语 → 点击「查词」→ 在弹窗底部点击「加入生词本」，即可在这里按间隔复习。"
                    : "可以点下方重新检查待复习队列，或切换到「全部词条」浏览与编辑。"}
                </p>
                {items.length > 0 && (
                  <button
                    type="button"
                    onClick={handleRestartDeck}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-medium cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    重新检查待复习
                  </button>
                )}
              </div>
            ) : currentCard ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between text-xs text-[var(--text-muted)] tabular-nums">
                  <span>
                    第 {cardIndex + 1} / {deck.length} 张 · 本次已复习{" "}
                    {sessionReviewed} 张
                  </span>
                  <span>
                    下次复习：{formatVocabDueLabel(currentCard.due_at)}
                  </span>
                </div>

                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setRevealed((v) => !v)}
                  onKeyDown={(e) => {
                    if (e.key === " " || e.key === "Enter") {
                      e.preventDefault();
                      setRevealed((v) => !v);
                    }
                  }}
                  className="rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-sm p-6 sm:p-10 min-h-[240px] flex flex-col items-center justify-center text-center gap-3 cursor-pointer select-none transition-colors hover:bg-[var(--bg-hover)]/20"
                >
                  <div className="text-2xl sm:text-3xl font-semibold tracking-tight break-words">
                    {currentCard.term}
                  </div>
                  {currentCard.phonetic && (
                    <div className="text-sm font-mono text-[var(--text-muted)]">
                      {currentCard.phonetic}
                    </div>
                  )}
                  {(currentCard.book_title || currentCard.chapter_title) && (
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {currentCard.book_title
                        ? `《${currentCard.book_title}》`
                        : ""}
                      {currentCard.chapter_title
                        ? ` · ${currentCard.chapter_title}`
                        : ""}
                    </div>
                  )}

                  {!revealed ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setRevealed(true);
                      }}
                      className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-xs font-medium cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      显示释义（空格）
                    </button>
                  ) : (
                    <div className="mt-4 w-full max-w-xl space-y-3 text-left">
                      {currentCard.translation &&
                        currentCard.translation !== currentCard.meaning && (
                          <div className="rounded-lg bg-[var(--accent-soft)] px-3 py-2 text-sm">
                            {currentCard.translation}
                          </div>
                        )}
                      <div className="whitespace-pre-wrap text-sm leading-relaxed">
                        {currentCard.meaning}
                      </div>
                      {currentCard.context && (
                        <div className="text-xs text-[var(--text-muted)] border-l-2 border-[var(--border-strong)] pl-2.5 whitespace-pre-wrap">
                          {currentCard.context}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {revealed && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {RATING_BUTTONS.map((btn, idx) => (
                      <button
                        key={btn.id}
                        type="button"
                        disabled={ratingBusy}
                        onClick={() => void handleRate(btn.id)}
                        className={`rounded-xl border bg-[var(--bg-card)] px-3 py-2.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${btn.className}`}
                        title={`${btn.label}（快捷键 ${idx + 1}）`}
                      >
                        <div className="font-semibold">
                          {idx + 1}. {btn.label}
                        </div>
                        <div className="text-[10px] opacity-75 mt-0.5 font-normal">
                          {btn.hint}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-10 text-center space-y-3">
                <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                <p className="text-sm font-medium">本轮复习完成！</p>
                <p className="text-xs text-[var(--text-muted)]">
                  本次共复习 {sessionReviewed} 张卡片，当前待复习{" "}
                  {stats.due} 张。
                </p>
                <button
                  type="button"
                  onClick={handleRestartDeck}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-medium cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  重新检查待复习
                </button>
              </div>
            )}
          </section>
        ) : (
          <section className="space-y-3">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索生词、释义、例句或书名…"
                  className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                />
              </div>
              <div className="inline-flex rounded-lg border border-[var(--border-subtle)] p-0.5 self-start">
                {(
                  [
                    { id: "all", label: "全部" },
                    { id: "due", label: "待复习" },
                    { id: "mastered", label: "已掌握" },
                  ] as Array<{ id: VocabFilter; label: string }>
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFilter(f.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] transition-colors cursor-pointer ${
                      filter === f.id
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                        : "text-[var(--text-soft)] hover:text-[var(--text-ink)]"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-10 text-center text-xs text-[var(--text-muted)]">
                {items.length === 0
                  ? "暂无生词，阅读时查词后点击「加入生词本」即可开始积累。"
                  : "没有符合筛选条件的生词。"}
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredItems.map((item) => {
                  const isEditing = editingId === item.id;
                  const mastered = isVocabMastered(item);
                  const due = isVocabDue(item);
                  return (
                    <article
                      key={item.id}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 space-y-2"
                    >
                      {isEditing ? (
                        <div className="space-y-2">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              value={editTerm}
                              onChange={(e) => setEditTerm(e.target.value)}
                              placeholder="生词"
                              className="px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            />
                            <input
                              value={editTranslation}
                              onChange={(e) => setEditTranslation(e.target.value)}
                              placeholder="简短翻译（可选）"
                              className="px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            />
                          </div>
                          <textarea
                            rows={3}
                            value={editMeaning}
                            onChange={(e) => setEditMeaning(e.target.value)}
                            placeholder="释义"
                            className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)] resize-y"
                          />
                          <textarea
                            rows={2}
                            value={editContext}
                            onChange={(e) => setEditContext(e.target.value)}
                            placeholder="原文例句"
                            className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)] resize-y"
                          />
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] text-xs cursor-pointer"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={savingId === item.id}
                              onClick={() => void handleSaveEdit(item.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-medium cursor-pointer disabled:opacity-50"
                            >
                              {savingId === item.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Save className="w-3 h-3" />
                              )}
                              保存
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-baseline gap-2">
                                <h3 className="text-sm font-semibold break-words">
                                  {item.term}
                                </h3>
                                {item.phonetic && (
                                  <span className="text-[11px] font-mono text-[var(--text-muted)]">
                                    {item.phonetic}
                                  </span>
                                )}
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                    mastered
                                      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                                      : due
                                      ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                                      : "bg-[var(--bg-muted)] text-[var(--text-soft)]"
                                  }`}
                                >
                                  {mastered
                                    ? "已掌握"
                                    : due
                                    ? "待复习"
                                    : "已排期"}
                                </span>
                              </div>
                              {item.translation &&
                                item.translation !== item.meaning && (
                                  <div className="text-xs text-[var(--text-soft)] mt-1 whitespace-pre-wrap">
                                    {item.translation}
                                  </div>
                                )}
                              <div className="text-xs text-[var(--text-soft)] mt-1 whitespace-pre-wrap line-clamp-3">
                                {item.meaning}
                              </div>
                              {item.context && (
                                <div className="mt-1.5 text-[11px] text-[var(--text-muted)] border-l-2 border-[var(--border-subtle)] pl-2 line-clamp-2">
                                  {item.context}
                                </div>
                              )}
                              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[var(--text-muted)] tabular-nums">
                                {item.book_title && (
                                  <span>《{item.book_title}》</span>
                                )}
                                {item.chapter_title && (
                                  <span>{item.chapter_title}</span>
                                )}
                                <span>
                                  已复习 {item.repetitions} 次 · 间隔{" "}
                                  {item.interval_days} 天 · 下次{" "}
                                  {formatVocabDueLabel(item.due_at)}
                                </span>
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => beginEdit(item)}
                                className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                title="编辑词条"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={deletingId === item.id}
                                onClick={() => void handleDelete(item.id)}
                                className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 disabled:opacity-45 cursor-pointer"
                                title="删除词条"
                              >
                                {deletingId === item.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          </div>
                        </>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </main>

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-medium shadow-xl"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
