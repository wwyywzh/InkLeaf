"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlignLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Loader2,
  Minus,
  Plus,
  ScanText,
  Sparkles,
  X,
} from "lucide-react";
import {
  buildReflowParagraphsFromPlainText,
  ReflowBlock,
} from "@/lib/pdf-enhancements";

interface PdfReflowPaneProps {
  mode: "compare" | "reflow";
  pageNum: number;
  numPages: number;
  nativeBlocks: ReflowBlock[];
  nativeLoading: boolean;
  ocrText: string;
  hasOcrRecord: boolean;
  ocrLoading?: boolean;
  fontSize: number;
  onFontSizeChange: (nextSize: number) => void;
  onTextSelected: (pageNum: number, text: string) => void;
  onSendToAi: (text: string) => void;
  onOpenOcr: () => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onClose: () => void;
}

export function PdfReflowPane({
  mode,
  pageNum,
  numPages,
  nativeBlocks,
  nativeLoading,
  ocrText,
  hasOcrRecord,
  ocrLoading = false,
  fontSize,
  onFontSizeChange,
  onTextSelected,
  onSendToAi,
  onOpenOcr,
  onPrevPage,
  onNextPage,
  onClose,
}: PdfReflowPaneProps) {
  const [sourceChoice, setSourceChoice] = useState<"auto" | "native" | "ocr">("auto");
  const [copied, setCopied] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  // Reset manual source override when flipping pages so auto source selection stays fresh
  useEffect(() => {
    setSourceChoice("auto");
  }, [pageNum]);

  const nativeCharCount = useMemo(
    () =>
      nativeBlocks.reduce(
        (acc, b) => acc + b.text.replace(/\s+/g, "").length,
        0
      ),
    [nativeBlocks]
  );

  const ocrBlocks = useMemo(
    () => buildReflowParagraphsFromPlainText(ocrText),
    [ocrText]
  );

  const hasNative = nativeCharCount >= 15;
  const hasOcr = ocrBlocks.length > 0;

  const activeSource: "native" | "ocr" = useMemo(() => {
    if (sourceChoice === "ocr" && hasOcr) return "ocr";
    if (sourceChoice === "native" && (hasNative || !hasOcr)) return "native";
    if (hasNative) return "native";
    if (hasOcr) return "ocr";
    return "native";
  }, [sourceChoice, hasNative, hasOcr]);

  const activeBlocks = activeSource === "ocr" ? ocrBlocks : nativeBlocks;
  const plainText = useMemo(
    () => activeBlocks.map((b) => b.text).join("\n\n"),
    [activeBlocks]
  );

  const isWaitingForContent =
    activeBlocks.length === 0 &&
    (nativeLoading || (hasOcrRecord && ocrLoading));

  function handleSelectionEnd() {
    const sel = window.getSelection();
    const text = sel?.toString().trim() || "";
    if (!text || !sel || !bodyRef.current) return;
    const anchorNode = sel.anchorNode;
    if (anchorNode && bodyRef.current.contains(anchorNode)) {
      onTextSelected(pageNum, text);
    }
  }

  function handleCopy() {
    if (!plainText) return;
    navigator.clipboard
      ?.writeText(plainText)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => {});
  }

  return (
    <div
      className={`flex flex-col rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-sm overflow-hidden select-text ${
        mode === "reflow"
          ? "w-full max-w-3xl mx-auto min-h-[70vh]"
          : "w-full h-full min-h-[340px]"
      }`}
    >
      {/* Header Controls */}
      <div
        className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/65 flex-wrap"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 min-w-0">
          <AlignLeft className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          <span className="text-xs font-semibold truncate">
            第 {pageNum} 页 · {mode === "compare" ? "文字重排对照" : "纯文字重排"}
          </span>
          <span className="shrink-0 px-1.5 py-0.5 rounded bg-[var(--bg-muted)] text-[10px] text-[var(--text-muted)]">
            {activeSource === "ocr" ? "OCR 文本" : "PDF 原文层"}
          </span>
          {hasNative && hasOcr && (
            <button
              type="button"
              onClick={() =>
                setSourceChoice(activeSource === "native" ? "ocr" : "native")
              }
              className="shrink-0 px-1.5 py-0.5 rounded border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[10px] text-[var(--text-soft)] cursor-pointer"
              title="切换 PDF 原文层与 OCR 识别文本"
            >
              切至{activeSource === "native" ? " OCR" : "原文"}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <div className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-0.5">
            <button
              type="button"
              onClick={() => onFontSizeChange(Math.max(14, fontSize - 1))}
              className="p-1 hover:bg-[var(--bg-hover)] rounded cursor-pointer"
              title="缩小重排字号"
            >
              <Minus className="w-3 h-3" />
            </button>
            <span className="px-1.5 text-[10px] tabular-nums text-[var(--text-muted)]">
              {fontSize}
            </span>
            <button
              type="button"
              onClick={() => onFontSizeChange(Math.min(26, fontSize + 1))}
              className="p-1 hover:bg-[var(--bg-hover)] rounded cursor-pointer"
              title="放大重排字号"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>

          {plainText && (
            <>
              <button
                type="button"
                onClick={handleCopy}
                className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-soft)] hover:text-[var(--text-ink)] cursor-pointer"
                title="复制本页重排文字"
              >
                {copied ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => onSendToAi(plainText.slice(0, 3000))}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--accent-soft)] hover:bg-[var(--bg-muted)] text-[11px] font-medium cursor-pointer"
                title="将本页文字发给 AI 伴读解读"
              >
                <Sparkles className="w-3 h-3" />
                <span className="hidden sm:inline">AI 精读</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
            title="退出文字重排"
            aria-label="退出文字重排"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Body — tapping empty space bubbles to viewport to toggle chrome bars or dismiss selection */}
      <div
        ref={bodyRef}
        className="flex-1 overflow-y-auto px-5 sm:px-7 py-5 space-y-4 leading-[1.85]"
        style={{ fontSize: `${fontSize}px` }}
        onMouseUp={handleSelectionEnd}
        onTouchEnd={() => setTimeout(handleSelectionEnd, 120)}
      >
        {isWaitingForContent ? (
          <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>
              {hasOcrRecord && ocrLoading
                ? `正在加载第 ${pageNum} 页 OCR 文本…`
                : `正在提取第 ${pageNum} 页文本并重排…`}
            </span>
          </div>
        ) : activeBlocks.length === 0 ? (
          <div className="py-12 px-4 flex flex-col items-center justify-center text-center gap-3">
            <ScanText className="w-7 h-7 text-[var(--text-muted)] opacity-70" />
            <div className="space-y-1">
              <p className="text-sm font-medium">
                第 {pageNum} 页未检测到可提取文本
              </p>
              <p className="text-xs text-[var(--text-muted)] max-w-sm">
                {hasOcrRecord
                  ? "该页已保存的 OCR 识别结果为空，可重新识别或切换识别语言。"
                  : "该页可能是扫描图片或纯插图页，可使用本机 Tesseract OCR 识别后进行文字重排与划线。"}
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenOcr}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-xs font-medium cursor-pointer"
            >
              <ScanText className="w-3.5 h-3.5" />
              打开 OCR 识别本页
            </button>
          </div>
        ) : (
          activeBlocks.map((block, idx) =>
            block.kind === "heading" ? (
              <h3
                key={idx}
                className="font-semibold tracking-tight leading-snug pt-1 text-[var(--text-ink)]"
                style={{ fontSize: `${Math.round(fontSize * 1.18)}px` }}
              >
                {block.text}
              </h3>
            ) : (
              <p
                key={idx}
                className="text-[var(--text-ink)] break-words"
                style={{
                  textIndent: /^[\u3400-\u9fff]/.test(block.text)
                    ? "2em"
                    : undefined,
                }}
              >
                {block.text}
              </p>
            )
          )
        )}
      </div>

      {/* Footer Page Navigation */}
      <div
        className="flex items-center justify-between gap-2 px-4 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onPrevPage}
          disabled={pageNum <= 1}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
          上一页
        </button>
        <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
          第 {pageNum} / {numPages || 1} 页 · 点击正文唤出菜单
        </span>
        <button
          type="button"
          onClick={onNextPage}
          disabled={pageNum >= numPages}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
        >
          下一页
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
