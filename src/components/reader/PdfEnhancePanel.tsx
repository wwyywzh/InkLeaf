"use client";

import {
  AlignLeft,
  Columns2,
  Crop,
  Loader2,
  Palette,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import {
  DEFAULT_PDF_CROP_BOX,
  PdfBookPreferences,
  PdfCropBox,
  PdfCropMode,
  PdfPageTheme,
  PdfReflowMode,
  PdfSpreadMode,
} from "@/lib/types";

interface PdfEnhancePanelProps {
  open: boolean;
  prefs: PdfBookPreferences;
  autoCropBox: PdfCropBox;
  autoCropScanning: boolean;
  viewMode: "single" | "scroll";
  onChange: (patch: Partial<PdfBookPreferences>) => void;
  onRescanAutoCrop: () => void;
  onClose: () => void;
}

const PAGE_THEME_OPTIONS: Array<{
  id: PdfPageTheme;
  label: string;
  desc: string;
  swatchBg: string;
  swatchFg: string;
  preserveColor?: boolean;
}> = [
  {
    id: "follow",
    label: "跟随全局",
    desc: "随阅读器主题切换",
    swatchBg: "linear-gradient(135deg, #ffffff 50%, #18181b 50%)",
    swatchFg: "#71717a",
  },
  {
    id: "original",
    label: "纸面原色",
    desc: "纯白原样不偏色",
    swatchBg: "#ffffff",
    swatchFg: "#18181b",
  },
  {
    id: "sepia",
    label: "暖纸护眼",
    desc: "柔和米黄底色",
    swatchBg: "#f4ead2",
    swatchFg: "#3f3222",
    preserveColor: true,
  },
  {
    id: "green",
    label: "豆沙护眼绿",
    desc: "低疲劳浅绿纸面",
    swatchBg: "#e3eedc",
    swatchFg: "#1f3a25",
    preserveColor: true,
  },
  {
    id: "dark-smart",
    label: "智能夜间",
    desc: "暗底亮字不反彩图",
    swatchBg: "#18181b",
    swatchFg: "#e4e4e7",
    preserveColor: true,
  },
  {
    id: "dark-invert",
    label: "经典反色",
    desc: "全局像素反相",
    swatchBg: "#09090b",
    swatchFg: "#f4f4f5",
  },
];

const CROP_EDGES: Array<{ key: keyof PdfCropBox; label: string }> = [
  { key: "top", label: "上边" },
  { key: "bottom", label: "下边" },
  { key: "left", label: "左边" },
  { key: "right", label: "右边" },
];

export function PdfEnhancePanel({
  open,
  prefs,
  autoCropBox,
  autoCropScanning,
  viewMode,
  onChange,
  onRescanAutoCrop,
  onClose,
}: PdfEnhancePanelProps) {
  if (!open) return null;

  const segActive =
    "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium";
  const segIdle =
    "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-soft)] hover:border-[var(--border-strong)] hover:text-[var(--text-ink)]";

  const pct = (v: number) => `${Math.round(v * 100)}%`;

  function updateManualEdge(key: keyof PdfCropBox, valuePct: number) {
    const oppositeKey: keyof PdfCropBox =
      key === "left"
        ? "right"
        : key === "right"
          ? "left"
          : key === "top"
            ? "bottom"
            : "top";
    const oppositePct = Math.round((prefs.manualCrop[oppositeKey] || 0) * 100);
    const maxAllowedPct = Math.min(35, Math.max(0, 65 - oppositePct));
    const val = Math.max(0, Math.min(maxAllowedPct, valuePct)) / 100;
    onChange({
      cropMode: "manual",
      manualCrop: {
        ...prefs.manualCrop,
        [key]: val,
      },
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-start sm:justify-end sm:pt-14 sm:pr-4 bg-black/25 sm:bg-transparent"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="PDF 排版、去白边与独立主题设置"
        className="w-full sm:w-[376px] max-h-[84vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl p-4 space-y-4 safe-bottom"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-sm font-semibold">
            <Crop className="w-4 h-4" />
            <span>PDF 深度排版（本书独立保存）</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
            aria-label="关闭 PDF 排版面板"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 1. Margin Cropping */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <Crop className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              <span>去白边裁切</span>
            </div>
            {prefs.cropMode !== "off" && (
              <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                {prefs.cropMode === "auto"
                  ? `上${pct(autoCropBox.top)} 下${pct(autoCropBox.bottom)} 左${pct(autoCropBox.left)} 右${pct(autoCropBox.right)}`
                  : `上${pct(prefs.manualCrop.top)} 下${pct(prefs.manualCrop.bottom)} 左${pct(prefs.manualCrop.left)} 右${pct(prefs.manualCrop.right)}`}
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                { id: "off", label: "关闭" },
                { id: "auto", label: "自动去白边" },
                { id: "manual", label: "手动裁切" },
              ] as Array<{ id: PdfCropMode; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange({ cropMode: opt.id })}
                className={`py-1.5 rounded-lg text-xs border transition-colors cursor-pointer ${
                  prefs.cropMode === opt.id ? segActive : segIdle
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {prefs.cropMode === "auto" && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/65 p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[var(--text-muted)]">留白呼吸边距</span>
                <div className="flex items-center gap-1">
                  {[
                    { label: "紧凑", val: 0.01 },
                    { label: "标准", val: 0.02 },
                    { label: "宽松", val: 0.04 },
                  ].map((p) => {
                    const active = Math.abs(prefs.autoCropPadding - p.val) < 0.004;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => onChange({ autoCropPadding: p.val })}
                        className={`px-2 py-0.5 rounded-md text-[10px] border cursor-pointer ${
                          active ? segActive : segIdle
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onRescanAutoCrop}
                  disabled={autoCropScanning}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[11px] font-medium cursor-pointer disabled:opacity-50"
                >
                  {autoCropScanning ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3 h-3" />
                  )}
                  重新扫描当前页
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onChange({
                      cropMode: "manual",
                      manualCrop: { ...autoCropBox },
                    })
                  }
                  className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-soft)] hover:text-[var(--text-ink)] cursor-pointer"
                >
                  转手动微调
                </button>
              </div>
            </div>
          )}

          {prefs.cropMode === "manual" && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/65 p-2.5 space-y-2">
              <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                {CROP_EDGES.map((edge) => {
                  const valPct = Math.round(prefs.manualCrop[edge.key] * 100);
                  return (
                    <div key={edge.key} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-[var(--text-muted)]">{edge.label}</span>
                        <span className="tabular-nums font-medium">{valPct}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={35}
                        step={1}
                        value={valPct}
                        onChange={(e) =>
                          updateManualEdge(edge.key, Number(e.target.value))
                        }
                        className="w-full accent-[var(--accent)] h-1.5"
                      />
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center justify-between gap-1.5 pt-1">
                <div className="flex items-center gap-1">
                  {[
                    { label: "轻度 6%", box: { top: 0.06, bottom: 0.06, left: 0.06, right: 0.06 } },
                    { label: "论文 12%", box: { top: 0.09, bottom: 0.09, left: 0.12, right: 0.12 } },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => onChange({ manualCrop: preset.box })}
                      className="px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[10px] text-[var(--text-soft)] cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onChange({ manualCrop: { ...DEFAULT_PDF_CROP_BOX } })
                  }
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  清零
                </button>
              </div>
            </div>
          )}
        </section>

        {/* 2. Per-book PDF Page Theme (Color Preserving) */}
        <section className="space-y-2 pt-3 border-t border-[var(--border-subtle)]">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <Palette className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              <span>本书独立纸面主题</span>
            </div>
            <span className="text-[10px] text-[var(--text-muted)]">
              保彩模式保留原插图色彩
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {PAGE_THEME_OPTIONS.map((opt) => {
              const active = prefs.pageTheme === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChange({ pageTheme: opt.id })}
                  className={`flex items-center gap-2 p-2 rounded-xl border text-left transition-colors cursor-pointer ${
                    active ? segActive : segIdle
                  }`}
                >
                  <span
                    className="w-6 h-6 rounded-lg border border-black/15 shrink-0 flex items-center justify-center text-[10px] font-serif font-semibold"
                    style={{
                      background: opt.swatchBg,
                      color: opt.swatchFg,
                    }}
                  >
                    文
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1">
                      <span className="text-xs leading-tight truncate">
                        {opt.label}
                      </span>
                      {opt.preserveColor && (
                        <span
                          className={`shrink-0 px-1 py-0.5 rounded text-[9px] leading-none ${
                            active
                              ? "border border-current/30 text-current opacity-90"
                              : "bg-[var(--bg-muted)] text-[var(--text-muted)]"
                          }`}
                        >
                          保彩
                        </span>
                      )}
                    </div>
                    <div
                      className={`text-[10px] truncate mt-0.5 ${
                        active ? "opacity-80" : "text-[var(--text-muted)]"
                      }`}
                    >
                      {opt.desc}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* 3. Wide-Screen Double-Page Spread */}
        <section className="space-y-2 pt-3 border-t border-[var(--border-subtle)]">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <Columns2 className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>宽屏双页对开</span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                { id: "single", label: "单页" },
                { id: "auto", label: "宽屏自动" },
                { id: "double", label: "强制双页" },
              ] as Array<{ id: PdfSpreadMode; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange({ spreadMode: opt.id })}
                className={`py-1.5 rounded-lg text-xs border transition-colors cursor-pointer ${
                  prefs.spreadMode === opt.id ? segActive : segIdle
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {prefs.spreadMode !== "single" && (
            <label className="flex items-center justify-between gap-2 text-xs pt-0.5 cursor-pointer select-none">
              <span className="text-[var(--text-soft)]">
                首页封面独立成页（1，2-3，4-5…）
              </span>
              <input
                type="checkbox"
                checked={prefs.coverStandalone}
                onChange={(e) => onChange({ coverStandalone: e.target.checked })}
                className="w-4 h-4 rounded accent-[var(--accent)] cursor-pointer"
              />
            </label>
          )}
          {(viewMode === "scroll" || prefs.reflowMode !== "off") &&
            prefs.spreadMode !== "single" && (
              <p className="text-[10px] text-[var(--text-muted)]">
                提示：连续滚动或文字重排/对照模式下将自动回退单页显示。
              </p>
            )}
        </section>

        {/* 4. Single-Page Text / OCR Reflow & Compare View */}
        <section className="space-y-2 pt-3 border-t border-[var(--border-subtle)]">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <AlignLeft className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>单页文字 / OCR 重排对照</span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                { id: "off", label: "原始版面" },
                { id: "compare", label: "对照视图" },
                { id: "reflow", label: "纯文字重排" },
              ] as Array<{ id: PdfReflowMode; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange({ reflowMode: opt.id })}
                className={`py-1.5 rounded-lg text-xs border transition-colors cursor-pointer ${
                  prefs.reflowMode === opt.id ? segActive : segIdle
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {prefs.reflowMode !== "off" && (
            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-xs text-[var(--text-muted)] shrink-0">
                重排字号
              </span>
              <input
                type="range"
                min={14}
                max={26}
                step={1}
                value={prefs.reflowFontSize}
                onChange={(e) =>
                  onChange({ reflowFontSize: Number(e.target.value) })
                }
                className="flex-1 accent-[var(--accent)] h-1.5"
              />
              <span className="text-xs tabular-nums w-9 text-right">
                {prefs.reflowFontSize}px
              </span>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
