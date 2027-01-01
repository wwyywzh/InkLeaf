"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  Languages,
  Loader2,
  RefreshCw,
  Rows2,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import type { BilingualTargetLang } from "@/lib/types";

interface ChapterPayload {
  spineIndex: number;
  totalChapters: number;
  title: string;
  href: string;
  prevHref: string | null;
  prevSpineIndex: number | null;
  nextHref: string | null;
  nextSpineIndex: number | null;
  chunks: string[];
}

interface BilingualDrawerProps {
  open: boolean;
  onClose: () => void;
  bookId: string;
  spineIndex: number;
  onNavigateChapter?: (href: string, nextSpineIndex: number) => void;
  onOpenSettings: () => void;
}

const BATCH_SIZE = 8;

const LANG_OPTIONS: Array<{ id: BilingualTargetLang; label: string }> = [
  { id: "zh-CN", label: "简体中文" },
  { id: "en", label: "English" },
  { id: "ja", label: "日本語" },
];

export function BilingualDrawer({
  open,
  onClose,
  bookId,
  spineIndex,
  onNavigateChapter,
  onOpenSettings,
}: BilingualDrawerProps) {
  const [chapter, setChapter] = useState<ChapterPayload | null>(null);
  const [loadingChapter, setLoadingChapter] = useState(false);
  const [chapterError, setChapterError] = useState("");
  const [translating, setTranslating] = useState(false);
  const [pendingRange, setPendingRange] = useState<[number, number] | null>(null);
  const [translateError, setTranslateError] = useState("");
  const [lastFailedBatch, setLastFailedBatch] = useState<{
    startIdx: number;
    count: number;
    force: boolean;
  } | null>(null);
  const [targetLang, setTargetLang] = useState<BilingualTargetLang>("zh-CN");
  const [layout, setLayout] = useState<"side" | "interleaved">("side");
  const [translations, setTranslations] = useState<Record<number, string>>({});
  const [metaBadge, setMetaBadge] = useState("");
  const requestSeqRef = useRef(0);
  const translateAbortRef = useRef<AbortController | null>(null);

  const translateRange = useCallback(
    async (
      chap: ChapterPayload,
      startIdx: number,
      count: number,
      lang: BilingualTargetLang,
      force = false
    ) => {
      const slice = chap.chunks.slice(startIdx, startIdx + count);
      if (slice.length === 0) return;

      translateAbortRef.current?.abort();
      const controller = new AbortController();
      translateAbortRef.current = controller;

      const seq = ++requestSeqRef.current;
      setTranslating(true);
      setPendingRange([startIdx, startIdx + slice.length - 1]);
      setTranslateError("");
      setLastFailedBatch(null);

      try {
        const res = await fetch("/api/translate/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            bookId,
            spineIndex: chap.spineIndex,
            paragraphs: slice,
            targetLang: lang,
            force,
          }),
          signal: controller.signal,
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          translations?: string[];
          cachedCount?: number;
          translatedCount?: number;
        };
        if (controller.signal.aborted || requestSeqRef.current !== seq) return;
        if (!res.ok) {
          throw new Error(data.error || `双语翻译失败 (HTTP ${res.status})`);
        }
        const items: string[] = Array.isArray(data.translations)
          ? data.translations
          : [];
        setTranslations((prev) => {
          const next = { ...prev };
          items.forEach((tr, i) => {
            const clean = typeof tr === "string" ? tr.trim() : "";
            if (clean) {
              next[startIdx + i] = clean;
            }
          });
          return next;
        });
        const cachedCount = Number(data.cachedCount) || 0;
        const translatedCount = Number(data.translatedCount) || 0;
        setMetaBadge(
          cachedCount > 0 && translatedCount === 0
            ? `已命中本地译文缓存 (${cachedCount} 段)`
            : `已翻译 ${translatedCount} 段${
                cachedCount > 0 ? ` · 缓存 ${cachedCount} 段` : ""
              }`
        );
      } catch (err) {
        if (controller.signal.aborted || requestSeqRef.current !== seq) return;
        setTranslateError(err instanceof Error ? err.message : "双语翻译失败");
        setLastFailedBatch({ startIdx, count, force });
      } finally {
        if (!controller.signal.aborted && requestSeqRef.current === seq) {
          setTranslating(false);
          setPendingRange(null);
        }
      }
    },
    [bookId]
  );

  // Load current chapter/page chunks whenever opened or spineIndex / targetLang changes
  useEffect(() => {
    if (!open) {
      requestSeqRef.current += 1;
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
      setTranslating(false);
      setPendingRange(null);
      return;
    }

    const chapterController = new AbortController();
    requestSeqRef.current += 1;
    translateAbortRef.current?.abort();
    setLoadingChapter(true);
    setChapterError("");
    setTranslateError("");
    setLastFailedBatch(null);
    setTranslations({});
    setMetaBadge("");
    setPendingRange(null);

    fetch(`/api/books/${bookId}/chapter?spineIndex=${spineIndex}`, {
      cache: "no-store",
      signal: chapterController.signal,
    })
      .then(async (r) => {
        const d = (await r.json().catch(() => ({}))) as ChapterPayload & {
          error?: string;
        };
        if (!r.ok) throw new Error(d.error || "加载章节失败");
        return d as ChapterPayload;
      })
      .then((chap) => {
        if (chapterController.signal.aborted) return;
        setChapter(chap);
        setLoadingChapter(false);
        if (chap.chunks.length > 0) {
          void translateRange(chap, 0, BATCH_SIZE, targetLang, false);
        }
      })
      .catch((err) => {
        if (chapterController.signal.aborted) return;
        setChapter(null);
        setChapterError(err instanceof Error ? err.message : "加载章节失败");
        setLoadingChapter(false);
      });

    return () => {
      chapterController.abort();
      translateAbortRef.current?.abort();
    };
  }, [open, bookId, spineIndex, targetLang, translateRange]);

  if (!open) return null;

  const totalParagraphs = chapter?.chunks.length || 0;
  const translatedCount = Object.values(translations).filter(
    (v) => v.trim().length > 0
  ).length;
  const nextUntranslatedIndex = chapter
    ? chapter.chunks.findIndex(
        (chunk, idx) => chunk.trim().length > 0 && !translations[idx]
      )
    : -1;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-full bg-[var(--bg-paper)] text-[var(--text-ink)] border-l border-[var(--border-strong)] shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Bar */}
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-card)] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Languages className="w-4 h-4 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">
                双语对照 · {chapter?.title || "加载中…"}
              </h2>
              <p className="text-[11px] text-[var(--text-muted)] truncate">
                {metaBadge || `共 ${totalParagraphs} 段 · 已译 ${translatedCount} 段`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <select
              value={targetLang}
              onChange={(e) =>
                setTargetLang(e.target.value as BilingualTargetLang)
              }
              className="px-2 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none"
            >
              {LANG_OPTIONS.map((l) => (
                <option key={l.id} value={l.id}>
                  译文：{l.label}
                </option>
              ))}
            </select>

            <div className="hidden sm:inline-flex rounded-lg border border-[var(--border-subtle)] p-0.5 bg-[var(--bg-paper)]">
              <button
                type="button"
                onClick={() => setLayout("side")}
                className={`p-1 rounded-md cursor-pointer ${
                  layout === "side"
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                }`}
                title="左右对照"
              >
                <Columns2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setLayout("interleaved")}
                className={`p-1 rounded-md cursor-pointer ${
                  layout === "interleaved"
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                }`}
                title="逐段上下对照"
              >
                <Rows2 className="w-3.5 h-3.5" />
              </button>
            </div>

            {chapter && chapter.chunks.length > 0 && (
              <button
                type="button"
                disabled={translating}
                onClick={() => {
                  setTranslations({});
                  void translateRange(
                    chapter,
                    0,
                    Math.min(BATCH_SIZE, chapter.chunks.length),
                    targetLang,
                    true
                  );
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs disabled:opacity-40 cursor-pointer"
                title="清空当前译文并重新翻译"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${translating ? "animate-spin" : ""}`}
                />
                重译
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
              title="关闭双语对照"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {loadingChapter ? (
            <div className="py-16 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              正在解析当前章节正文…
            </div>
          ) : chapterError ? (
            <div className="rounded-xl border border-red-300 dark:border-red-900 bg-red-500/5 p-4 text-xs text-red-600 dark:text-red-400 space-y-2">
              <p>{chapterError}</p>
            </div>
          ) : !chapter || chapter.chunks.length === 0 ? (
            <div className="py-16 text-center text-xs text-[var(--text-muted)]">
              当前章节或页面暂无可翻译文本。
            </div>
          ) : (
            <>
              {translateError && (
                <div className="rounded-xl border border-red-300 dark:border-red-900 bg-red-500/5 p-3.5 text-xs text-red-600 dark:text-red-400 flex flex-wrap items-center justify-between gap-2">
                  <span>{translateError}</span>
                  <div className="flex items-center gap-3 shrink-0">
                    {lastFailedBatch && (
                      <button
                        type="button"
                        disabled={translating}
                        onClick={() =>
                          void translateRange(
                            chapter,
                            lastFailedBatch.startIdx,
                            lastFailedBatch.count,
                            targetLang,
                            lastFailedBatch.force
                          )
                        }
                        className="inline-flex items-center gap-1 font-medium underline cursor-pointer disabled:opacity-40"
                      >
                        <RefreshCw className="w-3 h-3" />
                        重试本批
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenSettings();
                      }}
                      className="inline-flex items-center gap-1 underline cursor-pointer"
                    >
                      <Settings className="w-3.5 h-3.5" />
                      配置 AI 模型
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-3">
                {chapter.chunks.map((para, idx) => {
                  const tr = translations[idx];
                  const isPendingCurrentBatch =
                    translating &&
                    !tr &&
                    pendingRange !== null &&
                    idx >= pendingRange[0] &&
                    idx <= pendingRange[1];
                  return (
                    <div
                      key={`${chapter.spineIndex}-${idx}`}
                      className={`rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 sm:p-4 ${
                        layout === "side"
                          ? "grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-5"
                          : "space-y-2.5"
                      }`}
                    >
                      <div className="text-sm leading-7 text-[var(--text-ink)]">
                        <span className="inline-block mr-2 text-[10px] tabular-nums text-[var(--text-muted)]">
                          {idx + 1}
                        </span>
                        {para}
                      </div>

                      <div
                        className={`text-sm leading-7 ${
                          layout === "side"
                            ? "md:border-l md:border-[var(--border-subtle)] md:pl-5 pt-2 md:pt-0 border-t md:border-t-0 border-[var(--border-subtle)]/70"
                            : "pt-2 border-t border-[var(--border-subtle)]/70"
                        }`}
                      >
                        {tr ? (
                          <span className="text-[var(--text-soft)]">{tr}</span>
                        ) : isPendingCurrentBatch ? (
                          <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            正在翻译…
                          </span>
                        ) : !para.trim() ? (
                          <span className="text-xs text-[var(--text-muted)]">—</span>
                        ) : (
                          <button
                            type="button"
                            disabled={translating}
                            onClick={() =>
                              void translateRange(
                                chapter,
                                idx,
                                BATCH_SIZE,
                                targetLang,
                                false
                              )
                            }
                            className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:underline disabled:opacity-40 cursor-pointer"
                          >
                            <Sparkles className="w-3 h-3" />
                            点击翻译此处及后续 {Math.min(BATCH_SIZE, totalParagraphs - idx)} 段
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {nextUntranslatedIndex !== -1 && (
                <div className="pt-2 flex justify-center">
                  <button
                    type="button"
                    disabled={translating}
                    onClick={() =>
                      void translateRange(
                        chapter,
                        nextUntranslatedIndex,
                        BATCH_SIZE,
                        targetLang,
                        false
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-[var(--accent-contrast)] text-xs font-medium cursor-pointer"
                  >
                    {translating ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    继续翻译下一批（第 {nextUntranslatedIndex + 1} –{" "}
                    {Math.min(
                      totalParagraphs,
                      nextUntranslatedIndex + BATCH_SIZE
                    )}{" "}
                    段）
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer Chapter Navigation */}
        {chapter && onNavigateChapter && (
          <div className="px-4 py-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-card)] flex items-center justify-between text-xs">
            <button
              type="button"
              disabled={!chapter.prevHref || chapter.prevSpineIndex === null}
              onClick={() => {
                if (chapter.prevHref && chapter.prevSpineIndex !== null) {
                  onNavigateChapter(chapter.prevHref, chapter.prevSpineIndex);
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              上一章 / 页
            </button>

            <span className="text-[var(--text-muted)] tabular-nums">
              {chapter.spineIndex + 1} / {chapter.totalChapters}
            </span>

            <button
              type="button"
              disabled={!chapter.nextHref || chapter.nextSpineIndex === null}
              onClick={() => {
                if (chapter.nextHref && chapter.nextSpineIndex !== null) {
                  onNavigateChapter(chapter.nextHref, chapter.nextSpineIndex);
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
            >
              下一章 / 页
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
