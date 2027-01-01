"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookA,
  Check,
  Copy,
  Globe,
  Languages,
  Loader2,
  NotebookPen,
  Settings,
  Volume2,
  X,
} from "lucide-react";
import type {
  BilingualTargetLang,
  LookupMode,
  LookupResult,
} from "@/lib/types";

interface LookupPopoverProps {
  query: string;
  context?: string;
  bookTitle?: string;
  initialMode?: LookupMode;
  onClose: () => void;
  onSaveAsNote?: (noteText: string) => void;
  onOpenSettings?: () => void;
}

const MODE_TABS: Array<{
  id: LookupMode;
  label: string;
  icon: typeof BookA;
}> = [
  { id: "dictionary", label: "词典释义", icon: BookA },
  { id: "translate", label: "精准翻译", icon: Languages },
  { id: "encyclopedia", label: "语境百科", icon: Globe },
];

const LANG_OPTIONS: Array<{ id: BilingualTargetLang; label: string }> = [
  { id: "zh-CN", label: "简体中文" },
  { id: "en", label: "English" },
  { id: "ja", label: "日本語" },
];

export function LookupPopover({
  query,
  context = "",
  bookTitle = "",
  initialMode = "dictionary",
  onClose,
  onSaveAsNote,
  onOpenSettings,
}: LookupPopoverProps) {
  const [mode, setMode] = useState<LookupMode>(initialMode);
  const [targetLang, setTargetLang] = useState<BilingualTargetLang>("zh-CN");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<LookupResult | null>(null);
  const [copied, setCopied] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const reqSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode, query]);

  const runLookup = useCallback(
    async (
      nextMode: LookupMode,
      nextLang: BilingualTargetLang,
      signal: AbortSignal
    ) => {
      const seq = ++reqSeqRef.current;
      setLoading(true);
      setError("");
      try {
        const res = await fetch("/api/lookup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: query,
            mode: nextMode,
            targetLang: nextLang,
            context,
            bookTitle,
          }),
          signal,
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          result?: LookupResult;
        };
        if (signal.aborted || reqSeqRef.current !== seq) return;
        if (!res.ok || !data.result) {
          throw new Error(data.error || `查询失败 (HTTP ${res.status})`);
        }
        setResult(data.result);
      } catch (err) {
        if (signal.aborted || reqSeqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : "查询失败");
        setResult(null);
      } finally {
        if (!signal.aborted && reqSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [query, context, bookTitle]
  );

  useEffect(() => {
    const controller = new AbortController();
    void runLookup(mode, targetLang, controller.signal);
    return () => {
      controller.abort();
    };
  }, [mode, targetLang, runLookup]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  function speakViaSpeechSynthesis() {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(query);
      u.lang = /[\u4e00-\u9fa5]/.test(query) ? "zh-CN" : "en-US";
      window.speechSynthesis.speak(u);
    }
  }

  function handleSpeakPronunciation() {
    if (result?.audioUrl) {
      if (!audioRef.current) audioRef.current = new Audio();
      audioRef.current.src = result.audioUrl;
      audioRef.current.play().catch(() => {
        speakViaSpeechSynthesis();
      });
      return;
    }
    speakViaSpeechSynthesis();
  }

  function buildFormattedResultText(): string {
    if (!result) return "";
    if (result.groups && result.groups.length > 0) {
      const lines: string[] = [];
      if (result.phonetic) lines.push(`${result.query} ${result.phonetic}`);
      for (const g of result.groups) {
        const defs = g.definitions.map((d) => d.definition).join("；");
        lines.push(`${g.partOfSpeech ? `[${g.partOfSpeech}] ` : ""}${defs}`);
      }
      return lines.join("\n");
    }
    return result.translation || result.summary || "";
  }

  function handleCopy() {
    const text = buildFormattedResultText();
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopied(false), 1600);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-3 sm:p-4 bg-black/35 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold truncate" title={query}>
                {query}
              </h3>
              {result?.phonetic && (
                <span className="text-xs font-mono text-[var(--text-muted)] shrink-0">
                  {result.phonetic}
                </span>
              )}
              <button
                type="button"
                onClick={handleSpeakPronunciation}
                className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer shrink-0"
                title="朗读发音"
              >
                <Volume2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer shrink-0"
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs & Target Language */}
        <div className="px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/60 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1">
            {MODE_TABS.map((t) => {
              const Icon = t.icon;
              const active = mode === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setMode(t.id)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                      : "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  {t.label}
                </button>
              );
            })}
          </div>

          {mode === "translate" && (
            <select
              value={targetLang}
              onChange={(e) =>
                setTargetLang(e.target.value as BilingualTargetLang)
              }
              className="px-2 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none"
            >
              {LANG_OPTIONS.map((l) => (
                <option key={l.id} value={l.id}>
                  译至 {l.label}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Body */}
        <div className="p-4 overflow-y-auto flex-1 space-y-3 text-sm leading-relaxed">
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              正在查询…
            </div>
          ) : error ? (
            <div className="rounded-lg border border-red-300 dark:border-red-900 bg-red-500/5 p-3 text-xs text-red-600 dark:text-red-400 space-y-2">
              <p>{error}</p>
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSettings();
                  }}
                  className="inline-flex items-center gap-1 underline cursor-pointer"
                >
                  <Settings className="w-3 h-3" />
                  检查 AI 接口设置
                </button>
              )}
            </div>
          ) : result ? (
            <>
              {result.groups && result.groups.length > 0 ? (
                <div className="space-y-3">
                  {result.groups.map((g, gi) => (
                    <div key={gi} className="space-y-1">
                      {g.partOfSpeech && (
                        <span className="inline-block px-1.5 py-0.5 rounded bg-[var(--bg-muted)] text-[11px] font-medium text-[var(--text-soft)]">
                          {g.partOfSpeech}
                        </span>
                      )}
                      <ol className="list-decimal list-inside space-y-1 text-xs sm:text-sm">
                        {g.definitions.map((d, di) => (
                          <li key={di} className="leading-relaxed">
                            <span>{d.definition}</span>
                            {d.example && (
                              <p className="mt-0.5 pl-4 text-xs text-[var(--text-muted)] italic">
                                “{d.example}”
                              </p>
                            )}
                          </li>
                        ))}
                      </ol>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="whitespace-pre-wrap text-xs sm:text-sm leading-relaxed">
                  {result.translation || result.summary}
                </div>
              )}

              <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span>
                  来源：
                  {result.source === "dictionary-api"
                    ? "Free Dictionary API（免费词典）"
                    : result.source === "ai"
                    ? `AI 模型 (${result.model || "默认"})`
                    : "本地提示"}
                </span>
                {result.source === "fallback" && onOpenSettings && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSettings();
                    }}
                    className="inline-flex items-center gap-1 underline text-[var(--text-ink)] cursor-pointer"
                  >
                    <Settings className="w-3 h-3" />
                    去配置 AI
                  </button>
                )}
              </div>
            </>
          ) : null}
        </div>

        {/* Footer Actions */}
        {result && result.source !== "fallback" && (
          <div className="px-4 py-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-paper)]/50 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  已复制
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  复制结果
                </>
              )}
            </button>
            {onSaveAsNote && (
              <button
                type="button"
                onClick={() => {
                  const formatted = buildFormattedResultText();
                  if (formatted) onSaveAsNote(formatted);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-xs font-medium cursor-pointer"
              >
                <NotebookPen className="w-3.5 h-3.5" />
                存为划线笔记
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
