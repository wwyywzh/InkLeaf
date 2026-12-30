"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, Download, Image as ImageIcon, X } from "lucide-react";
import {
  QUOTE_CARD_THEMES,
  QuoteCardData,
  QuoteCardLayout,
  QuoteCardThemeId,
  renderQuoteCardToCanvas,
} from "@/lib/quote-card";

interface QuoteCardModalProps {
  data: QuoteCardData | null;
  onClose: () => void;
}

const LAYOUT_OPTIONS: Array<{ id: QuoteCardLayout; label: string }> = [
  { id: "auto", label: "自适应" },
  { id: "portrait", label: "竖屏 3:4" },
  { id: "square", label: "方形 1:1" },
];

export function QuoteCardModal({ data, onClose }: QuoteCardModalProps) {
  const [theme, setTheme] = useState<QuoteCardThemeId>("paper");
  const [layout, setLayout] = useState<QuoteCardLayout>("auto");
  const [showNote, setShowNote] = useState(true);
  const [showMeta, setShowMeta] = useState(true);
  const [showColorAccent, setShowColorAccent] = useState(true);
  const [showWatermark, setShowWatermark] = useState(true);

  const [quoteText, setQuoteText] = useState("");
  const [noteText, setNoteText] = useState("");
  const [editingText, setEditingText] = useState(false);

  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "unsupported">(
    "idle"
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!data) {
      // Release backing buffer memory when closed
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
      return;
    }
    setQuoteText(data.text || "");
    setNoteText(data.note || "");
    setShowNote(Boolean(data.note?.trim()));
    setEditingText(false);
    setCopyStatus("idle");
    // Move initial focus inside dialog for keyboard accessibility
    requestAnimationFrame(() => closeBtnRef.current?.focus());
  }, [data]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
    };
  }, []);

  useEffect(() => {
    if (!data) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [data, onClose]);

  useEffect(() => {
    if (!data) return;
    let cancelled = false;

    const draw = () => {
      if (cancelled || !canvasRef.current) return;
      renderQuoteCardToCanvas(
        canvasRef.current,
        {
          ...data,
          text: quoteText,
          note: noteText,
        },
        {
          theme,
          layout,
          showNote,
          showMeta,
          showColorAccent,
          showWatermark,
        }
      );
    };

    // Light debounce when user is typing in the text tweak boxes; immediate otherwise
    const timer = editingText ? setTimeout(draw, 60) : null;
    if (!timer) draw();

    if (document.fonts?.ready) {
      document.fonts.ready.then(draw).catch(() => {});
    }

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [
    data,
    quoteText,
    noteText,
    editingText,
    theme,
    layout,
    showNote,
    showMeta,
    showColorAccent,
    showWatermark,
  ]);

  if (!data) return null;

  function setTimedCopyStatus(status: "copied" | "unsupported", ms: number) {
    setCopyStatus(status);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopyStatus("idle"), ms);
  }

  function handleDownload() {
    const canvas = canvasRef.current;
    if (!canvas || !data) return;
    const safeTitle = Array.from(
      (data.bookTitle || "书摘").replace(/[\\/:*?"<>|]/g, "_").trim()
    )
      .slice(0, 40)
      .join("");
    const filename = `${safeTitle || "书摘"}-书摘卡.png`;

    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, "image/png");
  }

  async function handleCopyImage() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (
      typeof ClipboardItem === "undefined" ||
      !navigator.clipboard?.write ||
      !window.isSecureContext
    ) {
      setTimedCopyStatus("unsupported", 2600);
      return;
    }

    const createBlob = () =>
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error("failed to create png blob"));
        }, "image/png");
      });

    try {
      // Safari preserves gesture activation with Promise<Blob>; older browsers expect resolved Blob
      try {
        const item = new ClipboardItem({ "image/png": createBlob() });
        await navigator.clipboard.write([item]);
      } catch (err) {
        if (err instanceof TypeError) {
          const blob = await createBlob();
          const item = new ClipboardItem({ "image/png": blob });
          await navigator.clipboard.write([item]);
        } else {
          throw err;
        }
      }
      setTimedCopyStatus("copied", 2200);
    } catch {
      setTimedCopyStatus("unsupported", 2600);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-3 sm:p-5">
      <div className="fixed inset-0" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="生成书摘卡片"
        className="relative z-10 w-full max-w-4xl max-h-[92vh] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--border-subtle)] shrink-0">
          <div className="flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-[var(--text-soft)]" />
            <h2 className="text-sm font-semibold tracking-tight">生成书摘卡片</h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-y-auto md:overflow-hidden">
          {/* Live Preview rendered directly on Canvas (no synchronous PNG encode on every keystroke) */}
          <div className="md:flex-1 bg-[var(--bg-muted)]/60 p-4 sm:p-6 flex items-center justify-center overflow-y-auto min-h-[260px]">
            <canvas
              ref={canvasRef}
              aria-label="书摘卡片预览"
              className="max-h-[60vh] md:max-h-[72vh] w-auto max-w-full rounded-xl shadow-lg object-contain"
            />
          </div>

          {/* Controls */}
          <div className="w-full md:w-80 shrink-0 border-t md:border-t-0 md:border-l border-[var(--border-subtle)] p-4 sm:p-5 flex flex-col justify-between gap-5 overflow-y-auto">
            <div className="space-y-4">
              {/* Theme */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-[var(--text-soft)]">
                  卡片风格
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {QUOTE_CARD_THEMES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={theme === t.id}
                      onClick={() => setTheme(t.id)}
                      className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border text-xs transition-colors cursor-pointer ${
                        theme === t.id
                          ? "border-[var(--accent)] ring-1 ring-[var(--accent)] font-medium"
                          : "border-[var(--border-subtle)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      <span
                        className="w-4 h-4 rounded-full border border-black/15 shrink-0"
                        style={{ backgroundColor: t.swatchBg }}
                      />
                      <span className="truncate">{t.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Layout */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-[var(--text-soft)]">
                  版式比例
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {LAYOUT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={layout === opt.id}
                      onClick={() => setLayout(opt.id)}
                      className={`py-1.5 rounded-lg text-xs border transition-colors cursor-pointer ${
                        layout === opt.id
                          ? "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium"
                          : "border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Display switches */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-[var(--text-soft)]">
                  显示元素
                </div>
                <div className="space-y-1.5 text-xs">
                  <label className="flex items-center justify-between py-1 cursor-pointer select-none">
                    <span className="text-[var(--text-soft)]">显示个人批注</span>
                    <input
                      type="checkbox"
                      checked={showNote}
                      onChange={(e) => setShowNote(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                  </label>
                  <label className="flex items-center justify-between py-1 cursor-pointer select-none">
                    <span className="text-[var(--text-soft)]">显示章节与日期</span>
                    <input
                      type="checkbox"
                      checked={showMeta}
                      onChange={(e) => setShowMeta(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                  </label>
                  {data.color && (
                    <label className="flex items-center justify-between py-1 cursor-pointer select-none">
                      <span className="text-[var(--text-soft)]">使用划线色条</span>
                      <input
                        type="checkbox"
                        checked={showColorAccent}
                        onChange={(e) => setShowColorAccent(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                    </label>
                  )}
                  <label className="flex items-center justify-between py-1 cursor-pointer select-none">
                    <span className="text-[var(--text-soft)]">显示「墨笺」角标</span>
                    <input
                      type="checkbox"
                      checked={showWatermark}
                      onChange={(e) => setShowWatermark(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                  </label>
                </div>
              </div>

              {/* Optional temporary text tweak for prettier card */}
              <div className="space-y-2 pt-1 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setEditingText((v) => !v)}
                  className="text-xs text-[var(--text-muted)] hover:text-[var(--text-ink)] underline cursor-pointer"
                >
                  {editingText ? "收起文案微调" : "微调卡片文案（不影响原笔记）"}
                </button>
                {editingText && (
                  <div className="space-y-2">
                    <textarea
                      rows={4}
                      value={quoteText}
                      onChange={(e) => setQuoteText(e.target.value)}
                      placeholder="摘录正文…"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-transparent text-xs leading-relaxed focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                    />
                    <textarea
                      rows={2}
                      value={noteText}
                      onChange={(e) => {
                        setNoteText(e.target.value);
                        if (e.target.value.trim() && !showNote) setShowNote(true);
                      }}
                      placeholder="可选批注…"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-transparent text-xs leading-relaxed focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Action buttons */}
            <div className="space-y-2 pt-3 border-t border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={handleDownload}
                className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-xs font-medium transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                下载高清 PNG 图片
              </button>
              <button
                type="button"
                onClick={handleCopyImage}
                className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-medium transition-colors cursor-pointer"
              >
                {copyStatus === "copied" ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    已复制到剪贴板
                  </>
                ) : copyStatus === "unsupported" ? (
                  <span className="text-[var(--text-muted)]">
                    当前浏览器不支持直接复制图片，请点击下载
                  </span>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    复制图片到剪贴板
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
