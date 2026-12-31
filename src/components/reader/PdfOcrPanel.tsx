"use client";

import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Loader2,
  RefreshCw,
  ScanText,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { PdfOcrCapabilities } from "@/lib/types";

interface PdfOcrPanelProps {
  open: boolean;
  bookId: string;
  currentPage: number;
  numPages: number;
  pageLooksScanned: boolean;
  capabilities: PdfOcrCapabilities | null;
  ocrPages: number[];
  currentPageOcrText: string;
  onCaptureCurrentPagePng: () => Promise<string | null> | string | null;
  onOcrUpdated: (nextOcrPages: number[], pageTexts?: Record<number, string>) => void;
  onRefreshCapabilities: () => Promise<void>;
  onSendToAi: (text: string) => void;
  onClose: () => void;
}

export function PdfOcrPanel({
  open,
  bookId,
  currentPage,
  numPages,
  pageLooksScanned,
  capabilities,
  ocrPages,
  currentPageOcrText,
  onCaptureCurrentPagePng,
  onOcrUpdated,
  onRefreshCapabilities,
  onSendToAi,
  onClose,
}: PdfOcrPanelProps) {
  const [selectedLang, setSelectedLang] = useState(
    capabilities?.recommendedLang || ""
  );
  const [running, setRunning] = useState(false);
  const [runningLabel, setRunningLabel] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);
  const [copiedInstall, setCopiedInstall] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (capabilities?.recommendedLang) {
      setSelectedLang((prev) => prev || capabilities.recommendedLang);
    }
  }, [capabilities?.recommendedLang]);

  useEffect(() => {
    if (!open) return;
    setError("");
    setNotice("");
  }, [open, currentPage]);

  if (!open) return null;

  const langOptions = (() => {
    const langs = capabilities?.languages || [];
    const opts: Array<{ id: string; label: string }> = [];
    if (langs.includes("chi_sim") && langs.includes("eng")) {
      opts.push({ id: "chi_sim+eng", label: "简体中文 + 英文 (chi_sim+eng)" });
    }
    if (langs.includes("chi_tra") && langs.includes("eng")) {
      opts.push({ id: "chi_tra+eng", label: "繁体中文 + 英文 (chi_tra+eng)" });
    }
    if (langs.includes("chi_sim")) {
      opts.push({ id: "chi_sim", label: "简体中文 (chi_sim)" });
    }
    if (langs.includes("eng")) {
      opts.push({ id: "eng", label: "英文 (eng)" });
    }
    for (const l of langs) {
      if (!opts.some((o) => o.id === l)) {
        opts.push({ id: l, label: l });
      }
    }
    if (opts.length === 0) {
      opts.push({ id: "chi_sim+eng", label: "chi_sim+eng" });
    }
    return opts;
  })();

  const effectiveLang = langOptions.some((o) => o.id === selectedLang)
    ? selectedLang
    : langOptions[0].id;

  const canRunCurrentPage = Boolean(capabilities?.tesseractInstalled);
  const canRunBatch = Boolean(
    capabilities?.tesseractInstalled && capabilities?.pdftoppmInstalled
  );

  async function runCurrentPageOcr(force = false) {
    if (!canRunCurrentPage || running) return;
    setRunning(true);
    setRunningLabel(`正在识别第 ${currentPage} 页…`);
    setError("");
    setNotice("");
    try {
      const useCanvasFallback = !capabilities?.pdftoppmInstalled;
      const body: Record<string, unknown> = {
        pageNum: currentPage,
        lang: effectiveLang,
        force,
      };
      if (useCanvasFallback) {
        const pngDataUrl = await onCaptureCurrentPagePng();
        if (!pngDataUrl) {
          throw new Error("当前页面尚未渲染完成，请稍后再试");
        }
        body.imageDataUrl = pngDataUrl;
      }

      const res = await fetch(`/api/books/${bookId}/ocr`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "OCR 识别失败");
      }
      const texts: Record<number, string> = {};
      for (const item of data.processed || []) {
        texts[item.pageNum] = item.text;
      }
      onOcrUpdated(data.ocrPages || ocrPages, texts);
      const charCount = data.processed?.[0]?.chars ?? 0;
      setNotice(
        charCount > 0
          ? `第 ${currentPage} 页识别完成（约 ${charCount} 字），已接入搜索、听书与 AI 伴读。`
          : `第 ${currentPage} 页未检测到可识别文字。`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "OCR 识别失败");
    } finally {
      setRunning(false);
      setRunningLabel("");
    }
  }

  async function runBatchOcr(count: number) {
    if (!canRunBatch || running) return;
    const endPage = Math.min(numPages, currentPage + count - 1);
    setRunning(true);
    setRunningLabel(`正在批量识别第 ${currentPage} – ${endPage} 页…`);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/books/${bookId}/ocr`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startPage: currentPage,
          endPage,
          lang: effectiveLang,
          force: false,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "批量 OCR 识别失败");
      }
      const texts: Record<number, string> = {};
      for (const item of data.processed || []) {
        texts[item.pageNum] = item.text;
      }
      onOcrUpdated(data.ocrPages || ocrPages, texts);
      const doneCount = (data.processed || []).length;
      const skipCount = (data.skipped || []).length;
      setNotice(
        `批量识别完成：新识别 ${doneCount} 页${
          skipCount > 0 ? `，跳过已识别 ${skipCount} 页` : ""
        }。`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "批量 OCR 识别失败");
    } finally {
      setRunning(false);
      setRunningLabel("");
    }
  }

  async function handleClearOcr(singlePage?: number) {
    if (running) return;
    setRunning(true);
    setError("");
    setNotice("");
    try {
      const url =
        singlePage !== undefined
          ? `/api/books/${bookId}/ocr?page=${singlePage}`
          : `/api/books/${bookId}/ocr`;
      const res = await fetch(url, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "清除失败");
      const clearedMap: Record<number, string> =
        singlePage !== undefined ? { [singlePage]: "" } : {};
      onOcrUpdated(data.ocrPages || [], clearedMap);
      setNotice(
        singlePage !== undefined
          ? `已清除第 ${singlePage} 页 OCR 缓存`
          : "已清空本书全部 OCR 缓存"
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "清除失败");
    } finally {
      setRunning(false);
    }
  }

  function copyText(value: string, markInstall = false) {
    navigator.clipboard?.writeText(value).then(() => {
      if (markInstall) {
        setCopiedInstall(true);
        setTimeout(() => setCopiedInstall(false), 1800);
      } else {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      }
    }).catch(() => {});
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-start sm:justify-end sm:pt-14 sm:pr-4 bg-black/25 sm:bg-transparent"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="扫描版 PDF OCR 识别"
        className="w-full sm:w-[370px] max-h-[84vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl p-4 space-y-4 safe-bottom"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-sm font-semibold">
            <ScanText className="w-4 h-4" />
            <span>扫描版 OCR 识别</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={refreshing || running}
              onClick={async () => {
                setRefreshing(true);
                await onRefreshCapabilities();
                setRefreshing(false);
              }}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer disabled:opacity-40"
              title="重新检测本机 Tesseract"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭 OCR 面板"
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Status summary */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/70 p-3 space-y-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--text-muted)]">本机 Tesseract 引擎</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${
                capabilities?.tesseractInstalled
                  ? "bg-emerald-600/15 text-emerald-700 dark:text-emerald-400"
                  : "bg-[var(--bg-muted)] text-[var(--text-muted)]"
              }`}
            >
              {capabilities === null
                ? "检测中…"
                : capabilities.tesseractInstalled
                ? "已就绪"
                : "未安装"}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--text-muted)]">本书已识别页数</span>
            <span className="tabular-nums font-medium">
              {ocrPages.length} / {numPages} 页
            </span>
          </div>
          {pageLooksScanned && !currentPageOcrText && (
            <p className="text-[11px] text-amber-700 dark:text-amber-400 pt-1">
              第 {currentPage} 页未检测到可选文字层，疑似扫描图片页。
            </p>
          )}
        </div>

        {/* Install instructions when Tesseract is not installed */}
        {capabilities && !capabilities.tesseractInstalled && (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3 space-y-2 text-xs">
            <p className="text-[var(--text-soft)] leading-relaxed">
              请在运行 InkLeaf 的服务器安装本机{" "}
              <code className="px-1 py-0.5 rounded bg-[var(--bg-muted)] text-[11px]">
                tesseract
              </code>{" "}
              与{" "}
              <code className="px-1 py-0.5 rounded bg-[var(--bg-muted)] text-[11px]">
                poppler-utils
              </code>{" "}
              后点击右上角刷新图标：
            </p>
            <div className="p-2 rounded-lg bg-[var(--bg-muted)] font-mono text-[10px] break-all leading-relaxed text-[var(--text-ink)]">
              {capabilities.installHint}
            </div>
            <button
              type="button"
              onClick={() => copyText(capabilities.installHint, true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] cursor-pointer"
            >
              {copiedInstall ? (
                <>
                  <Check className="w-3 h-3 text-emerald-600" />
                  已复制安装命令
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  复制安装命令
                </>
              )}
            </button>
          </div>
        )}

        {/* Language selector + Run buttons */}
        {canRunCurrentPage && (
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-[11px] text-[var(--text-muted)] block">
                识别语言包
              </label>
              <select
                value={effectiveLang}
                disabled={running}
                onChange={(e) => setSelectedLang(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-paper)] text-xs focus:outline-none"
              >
                {langOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={running}
                onClick={() => void runCurrentPageOcr(Boolean(currentPageOcrText))}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {running ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ScanText className="w-3.5 h-3.5" />
                )}
                {currentPageOcrText ? "重识当前页" : "识别当前页"}
              </button>

              <button
                type="button"
                disabled={running || !canRunBatch}
                onClick={() => void runBatchOcr(5)}
                title={
                  canRunBatch
                    ? `批量识别第 ${currentPage} 页起的连续 5 页`
                    : "批量识别需服务器安装 poppler-utils (pdftoppm)"
                }
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-medium disabled:opacity-40 cursor-pointer"
              >
                批量 5 页
              </button>
            </div>

            {canRunBatch && numPages > currentPage + 4 && (
              <button
                type="button"
                disabled={running}
                onClick={() => void runBatchOcr(10)}
                className="w-full py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-soft)] disabled:opacity-40 cursor-pointer"
              >
                批量识别后续 10 页（第 {currentPage} –{" "}
                {Math.min(numPages, currentPage + 9)} 页）
              </button>
            )}
          </div>
        )}

        {running && runningLabel && (
          <div className="flex items-center gap-2 text-xs text-[var(--text-soft)]">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>{runningLabel}</span>
          </div>
        )}

        {error && (
          <div className="px-3 py-2 rounded-lg bg-red-500/10 text-red-600 dark:text-red-400 text-xs">
            {error}
          </div>
        )}

        {notice && (
          <div className="px-3 py-2 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-xs">
            {notice}
          </div>
        )}

        {/* Current page OCR text preview & actions */}
        {currentPageOcrText && (
          <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium">
                第 {currentPage} 页识别文本
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => copyText(currentPageOcrText)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] cursor-pointer"
                >
                  {copied ? (
                    <Check className="w-3 h-3 text-emerald-600" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  {copied ? "已复制" : "复制"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSendToAi(currentPageOcrText.slice(0, 1200));
                    onClose();
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[var(--accent-soft)] hover:bg-[var(--bg-muted)] text-[11px] font-medium cursor-pointer"
                >
                  <Sparkles className="w-3 h-3" />
                  AI 解读
                </button>
              </div>
            </div>
            <div className="max-h-48 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-2.5 text-xs leading-relaxed whitespace-pre-wrap select-text">
              {currentPageOcrText}
            </div>
            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                disabled={running}
                onClick={() => void handleClearOcr(currentPage)}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-red-600 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                清除本页缓存
              </button>
              {ocrPages.length > 1 && (
                <button
                  type="button"
                  disabled={running}
                  onClick={() => void handleClearOcr()}
                  className="text-[11px] text-[var(--text-muted)] hover:text-red-600 cursor-pointer"
                >
                  清空全书 OCR
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
