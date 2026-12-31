"use client";

import { useRef, useState } from "react";
import {
  AlignJustify,
  AlignLeft,
  BookOpen,
  Columns2,
  Keyboard,
  Loader2,
  Monitor,
  ScrollText,
  Smartphone,
  Square,
  Sun,
  Trash2,
  Type,
  Upload,
  X,
} from "lucide-react";
import {
  CustomFontInfo,
  FooterProgressMode,
  ReaderFlow,
  ReaderFont,
  ReaderSettings,
  ReaderTheme,
} from "@/lib/types";
import {
  CJK_BUILTIN_FONTS,
  LATIN_SANS_BUILTIN_FONTS,
  LATIN_SERIF_BUILTIN_FONTS,
  MONO_BUILTIN_FONTS,
} from "@/lib/reader-fonts";
import { DisplayComfortControls } from "./DisplayComfortControls";

interface AppearancePanelProps {
  open: boolean;
  settings: ReaderSettings;
  deviceProfile: "mobile" | "desktop";
  customFonts: CustomFontInfo[];
  onFontsChange: (fonts: CustomFontInfo[]) => void;
  onChange: (patch: Partial<ReaderSettings>) => void;
  onOpenFontSettings?: () => void;
  onOpenShortcuts?: () => void;
  fullscreen?: {
    supported: boolean;
    active: boolean;
    onToggle: () => void;
  };
  wakeLock?: {
    supported: boolean;
    active: boolean;
  };
  onClose: () => void;
}

const THEMES: Array<{ id: ReaderTheme; label: string; bg: string; fg: string }> =
  [
    { id: "light", label: "素白", bg: "#ffffff", fg: "#18181b" },
    { id: "sepia", label: "纸韵", bg: "#f4ecd8", fg: "#3f3222" },
    { id: "dark", label: "墨夜", bg: "#141416", fg: "#e4e4e7" },
  ];

const FONTS: Array<{ id: Exclude<ReaderFont, "custom">; label: string }> = [
  { id: "serif", label: "衬线" },
  { id: "sans", label: "无衬线" },
  { id: "system", label: "系统默认" },
];

const WEIGHTS: Array<{ value: number; label: string }> = [
  { value: 300, label: "细" },
  { value: 400, label: "常" },
  { value: 500, label: "中" },
  { value: 600, label: "粗" },
];

const FOOTER_MODES: Array<{ id: FooterProgressMode; label: string }> = [
  { id: "chapter", label: "本章页数" },
  { id: "percentage", label: "百分比" },
  { id: "pages", label: "全书页码" },
  { id: "time", label: "预计用时" },
  { id: "hidden", label: "隐藏" },
];

export function AppearancePanel({
  open,
  settings,
  deviceProfile,
  customFonts,
  onFontsChange,
  onChange,
  onOpenFontSettings,
  onOpenShortcuts,
  fullscreen,
  wakeLock,
  onClose,
}: AppearancePanelProps) {
  const fontInputRef = useRef<HTMLInputElement>(null);
  const [uploadingFont, setUploadingFont] = useState(false);
  const [fontError, setFontError] = useState("");
  const [tab, setTab] = useState<"typography" | "display">("typography");

  if (!open) return null;

  async function handleUploadFont(file: File) {
    setUploadingFont(true);
    setFontError("");
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/fonts", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) {
        setFontError(data.error || "上传字体失败");
        return;
      }
      onFontsChange(data.fonts || []);
      if (data.font?.file) {
        onChange({ fontFamily: "custom", customFont: data.font.file });
      }
    } catch {
      setFontError("网络异常，字体上传失败");
    } finally {
      setUploadingFont(false);
      if (fontInputRef.current) fontInputRef.current.value = "";
    }
  }

  async function handleDeleteFont(file: string) {
    setFontError("");
    try {
      const res = await fetch(`/api/fonts?file=${encodeURIComponent(file)}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFontError(data.error || "删除字体失败");
        return;
      }
      onFontsChange(data.fonts || []);
      if (settings.customFont === file) {
        onChange({ fontFamily: "serif", customFont: "" });
      }
    } catch {
      setFontError("网络异常，字体删除失败");
    }
  }

  const segActive =
    "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium";
  const segIdle =
    "border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]";

  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-start sm:justify-end bg-black/30 sm:bg-transparent">
      <div className="fixed inset-0" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="排版与显示设置"
        className="relative z-10 w-full sm:w-[356px] max-h-[85vh] overflow-y-auto sm:mt-14 sm:mr-4 rounded-t-2xl sm:rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl p-5 space-y-5 safe-bottom"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold tracking-tight">排版与显示</h3>
            <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
              {deviceProfile === "mobile" ? (
                <>
                  <Smartphone className="w-3 h-3" />
                  字号/行距/边距仅对手机端生效
                </>
              ) : (
                <>
                  <Monitor className="w-3 h-3" />
                  字号/行距/边距仅对电脑端生效
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Panel section switcher */}
        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)]">
          <button
            type="button"
            onClick={() => setTab("typography")}
            className={`inline-flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
              tab === "typography"
                ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
            }`}
          >
            <Type className="w-3.5 h-3.5" />
            排版与字体
          </button>
          <button
            type="button"
            onClick={() => setTab("display")}
            className={`inline-flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
              tab === "display"
                ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
            }`}
          >
            <Sun className="w-3.5 h-3.5" />
            护眼与手势
          </button>
        </div>

        {tab === "display" ? (
          <div className="space-y-4">
            <DisplayComfortControls
              settings={settings}
              onChange={onChange}
              fullscreen={fullscreen}
              wakeLock={wakeLock}
              compact
            />
            {onOpenShortcuts && (
              <div className="pt-3 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenShortcuts();
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-2 rounded-lg border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-medium cursor-pointer"
                >
                  <Keyboard className="w-3.5 h-3.5" />
                  查看全部键盘快捷键 (?)
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-5">
        {/* Theme */}
        <div>
          <div className="text-xs text-[var(--text-muted)] mb-2">阅读主题</div>
          <div className="grid grid-cols-3 gap-2">
            {THEMES.map((t) => (
              <button
                key={t.id}
                onClick={() => onChange({ theme: t.id })}
                style={{ backgroundColor: t.bg, color: t.fg }}
                className={`py-2 rounded-lg text-xs font-medium border transition-all cursor-pointer ${
                  settings.theme === t.id
                    ? "ring-2 ring-[var(--accent)] border-transparent"
                    : "border-[var(--border-strong)]"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* Reading Flow */}
        <div>
          <div className="text-xs text-[var(--text-muted)] mb-2">阅读模式</div>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { id: "paginated", label: "左右翻页", icon: BookOpen },
                { id: "scrolled", label: "上下滚动", icon: ScrollText },
              ] as Array<{ id: ReaderFlow; label: string; icon: typeof BookOpen }>
            ).map((item) => {
              const Icon = item.icon;
              const active = settings.flow === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => onChange({ flow: item.id })}
                  className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs border transition-colors cursor-pointer ${
                    active ? segActive : segIdle
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Desktop spread mode */}
        {settings.flow === "paginated" && (
          <div className="hidden sm:block">
            <div className="text-xs text-[var(--text-muted)] mb-2">
              宽屏栏数（电脑端）
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => onChange({ spread: "none" })}
                className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs border transition-colors cursor-pointer ${
                  settings.spread === "none" ? segActive : segIdle
                }`}
              >
                <Square className="w-3.5 h-3.5" />
                单栏居中
              </button>
              <button
                onClick={() => onChange({ spread: "auto" })}
                className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs border transition-colors cursor-pointer ${
                  settings.spread === "auto" ? segActive : segIdle
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                双栏对开
              </button>
            </div>
          </div>
        )}

        {/* Categorized Built-in Fonts + Local Custom Fonts */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--text-muted)]">字体分类</span>
            <div className="flex items-center gap-2.5">
              {onOpenFontSettings && (
                <button
                  onClick={() => {
                    onClose();
                    onOpenFontSettings();
                  }}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:underline cursor-pointer"
                >
                  预览全部字体
                </button>
              )}
              <button
                onClick={() => fontInputRef.current?.click()}
                disabled={uploadingFont}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer disabled:opacity-50"
                title="上传本地 .woff2 / .ttf / .otf 字体文件到服务器"
              >
                {uploadingFont ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Upload className="w-3 h-3" />
                )}
                <span>上传</span>
              </button>
            </div>
            <input
              ref={fontInputRef}
              type="file"
              accept=".woff2,.woff,.ttf,.otf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleUploadFont(f);
              }}
            />
          </div>

          {/* Base style switch: Serif / Sans / System */}
          <div className="grid grid-cols-3 gap-1.5">
            {FONTS.map((f) => {
              const active = settings.fontFamily === f.id;
              return (
                <button
                  key={f.id}
                  onClick={() => onChange({ fontFamily: f.id, customFont: "" })}
                  className={`py-1.5 px-2 rounded-lg text-xs border transition-colors cursor-pointer ${
                    active ? segActive : segIdle
                  }`}
                >
                  {f.label}
                </button>
              );
            })}
          </div>

          {/* Categorized Chinese & English font selects */}
          {settings.fontFamily !== "system" && settings.fontFamily !== "custom" && (
            <div className="space-y-2 pt-0.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] text-[var(--text-muted)] shrink-0">
                  中文字体
                </label>
                <select
                  value={settings.cjkFont || "LXGW WenKai GB Screen"}
                  onChange={(e) => onChange({ cjkFont: e.target.value })}
                  className="w-44 px-2 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                >
                  <optgroup label="中文 · 楷体">
                    {CJK_BUILTIN_FONTS.filter((f) => f.category === "cjk-kai").map(
                      (f) => (
                        <option key={f.id} value={f.id}>
                          {f.label}
                        </option>
                      )
                    )}
                  </optgroup>
                  <optgroup label="中文 · 衬线（宋体）">
                    {CJK_BUILTIN_FONTS.filter((f) => f.category === "cjk-serif").map(
                      (f) => (
                        <option key={f.id} value={f.id}>
                          {f.label}
                        </option>
                      )
                    )}
                  </optgroup>
                  <optgroup label="中文 · 无衬线（黑体）">
                    {CJK_BUILTIN_FONTS.filter((f) => f.category === "cjk-sans").map(
                      (f) => (
                        <option key={f.id} value={f.id}>
                          {f.label}
                        </option>
                      )
                    )}
                  </optgroup>
                  <option value="system">跟随系统</option>
                </select>
              </div>

              {settings.fontFamily === "serif" ? (
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] text-[var(--text-muted)] shrink-0">
                    英文衬线
                  </label>
                  <select
                    value={settings.serifFont || "Bitter"}
                    onChange={(e) => onChange({ serifFont: e.target.value })}
                    className="w-44 px-2 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                  >
                    {LATIN_SERIF_BUILTIN_FONTS.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                    <option value="system">跟随系统</option>
                  </select>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] text-[var(--text-muted)] shrink-0">
                    英文无衬线
                  </label>
                  <select
                    value={settings.sansFont || "Roboto"}
                    onChange={(e) => onChange({ sansFont: e.target.value })}
                    className="w-44 px-2 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                  >
                    {LATIN_SANS_BUILTIN_FONTS.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                    <option value="system">跟随系统</option>
                  </select>
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] text-[var(--text-muted)] shrink-0">
                  等宽代码
                </label>
                <select
                  value={settings.monoFont || "Fira Code"}
                  onChange={(e) => onChange({ monoFont: e.target.value })}
                  className="w-44 px-2 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                >
                  {MONO_BUILTIN_FONTS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                  <option value="system">跟随系统</option>
                </select>
              </div>
            </div>
          )}

          {customFonts.length > 0 && (
            <div className="space-y-1 pt-1">
              <div className="text-[11px] text-[var(--text-muted)]">
                本地自定义字体
              </div>
              {customFonts.map((font) => {
                const active =
                  settings.fontFamily === "custom" &&
                  settings.customFont === font.file;
                return (
                  <div
                    key={font.file}
                    className={`flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                      active ? segActive : segIdle
                    }`}
                  >
                    <button
                      onClick={() =>
                        onChange({ fontFamily: "custom", customFont: font.file })
                      }
                      className="flex-1 text-left truncate cursor-pointer"
                    >
                      {font.name}
                    </button>
                    <button
                      onClick={() => handleDeleteFont(font.file)}
                      className="p-0.5 opacity-60 hover:opacity-100 cursor-pointer"
                      title="删除字体"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {fontError && (
            <p className="text-[11px] text-red-500">{fontError}</p>
          )}
        </div>

        {/* Font Size */}
        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-[var(--text-muted)]">字号</span>
            <span className="font-medium tabular-nums">
              {settings.fontSize}px
            </span>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              onClick={() =>
                onChange({ fontSize: Math.max(14, settings.fontSize - 1) })
              }
              className="w-8 h-8 rounded-lg border border-[var(--border-subtle)] text-xs font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
            >
              A-
            </button>
            <input
              type="range"
              min={14}
              max={28}
              step={1}
              value={settings.fontSize}
              onChange={(e) => onChange({ fontSize: Number(e.target.value) })}
              className="flex-1 accent-[var(--accent)]"
            />
            <button
              onClick={() =>
                onChange({ fontSize: Math.min(28, settings.fontSize + 1) })
              }
              className="w-8 h-8 rounded-lg border border-[var(--border-subtle)] text-xs font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
            >
              A+
            </button>
          </div>
        </div>

        {/* Font Weight */}
        <div>
          <div className="text-xs text-[var(--text-muted)] mb-1.5">字重</div>
          <div className="grid grid-cols-4 gap-1.5">
            {WEIGHTS.map((w) => (
              <button
                key={w.value}
                onClick={() => onChange({ fontWeight: w.value })}
                className={`py-1.5 rounded-lg text-xs border transition-colors cursor-pointer ${
                  (settings.fontWeight || 400) === w.value ? segActive : segIdle
                }`}
              >
                {w.label}
              </button>
            ))}
          </div>
        </div>

        {/* Line Height */}
        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-[var(--text-muted)]">行距</span>
            <span className="font-medium tabular-nums">
              {settings.lineHeight.toFixed(2)}
            </span>
          </div>
          <input
            type="range"
            min={1.4}
            max={2.2}
            step={0.05}
            value={settings.lineHeight}
            onChange={(e) => onChange({ lineHeight: Number(e.target.value) })}
            className="w-full accent-[var(--accent)]"
          />
        </div>

        {/* Paragraph Spacing */}
        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-[var(--text-muted)]">段间距</span>
            <span className="font-medium tabular-nums">
              {(settings.paragraphSpacing ?? 0.75).toFixed(2)}em
            </span>
          </div>
          <input
            type="range"
            min={0.3}
            max={1.5}
            step={0.05}
            value={settings.paragraphSpacing ?? 0.75}
            onChange={(e) =>
              onChange({ paragraphSpacing: Number(e.target.value) })
            }
            className="w-full accent-[var(--accent)]"
          />
        </div>

        {/* Horizontal Margin */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--text-muted)]">左右页边距</span>
            <span className="font-medium tabular-nums">
              {settings.marginHorizontal}px
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={deviceProfile === "mobile" ? 80 : 400}
            step={deviceProfile === "mobile" ? 2 : 4}
            value={Math.min(
              settings.marginHorizontal,
              deviceProfile === "mobile" ? 80 : 400
            )}
            onChange={(e) =>
              onChange({ marginHorizontal: Number(e.target.value) })
            }
            className="w-full accent-[var(--accent)]"
          />
          <div className="grid grid-cols-4 gap-1.5">
            {(deviceProfile === "mobile"
              ? [
                  { label: "满屏", value: 0 },
                  { label: "紧凑", value: 8 },
                  { label: "标准", value: 16 },
                  { label: "宽松", value: 36 },
                ]
              : [
                  { label: "满屏", value: 0 },
                  { label: "宽幅", value: 40 },
                  { label: "居中", value: 160 },
                  { label: "窄栏", value: 280 },
                ]
            ).map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => onChange({ marginHorizontal: preset.value })}
                className={`py-1 rounded-md text-[11px] border transition-colors cursor-pointer ${
                  settings.marginHorizontal === preset.value
                    ? segActive
                    : segIdle
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* Header & Footer Width (Vertical Margin) */}
        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-[var(--text-muted)]">页眉页脚宽度</span>
            <span className="font-medium tabular-nums">
              {settings.marginVertical ?? 36}px
              {(settings.marginVertical ?? 36) < 20 ? "（极简）" : ""}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={120}
            step={deviceProfile === "mobile" ? 2 : 4}
            value={settings.marginVertical ?? 36}
            onChange={(e) =>
              onChange({ marginVertical: Number(e.target.value) })
            }
            className="w-full accent-[var(--accent)]"
          />
        </div>

        {/* Paper-book Footer Progress Display */}
        <div>
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-[var(--text-muted)]">纸书页脚进度</span>
            <span className="text-[10px] text-[var(--text-muted)]">
              点击页脚也可切换
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {FOOTER_MODES.map((m) => (
              <button
                key={m.id}
                onClick={() => onChange({ footerProgressMode: m.id })}
                className={`py-1.5 rounded-lg text-[11px] border transition-colors cursor-pointer ${
                  (settings.footerProgressMode || "chapter") === m.id
                    ? segActive
                    : segIdle
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {/* Alignment & First-line Indent */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="text-xs text-[var(--text-muted)] mb-1.5">对齐</div>
            <div className="grid grid-cols-2 gap-1">
              <button
                onClick={() => onChange({ textAlign: "left" })}
                className={`flex items-center justify-center py-1.5 rounded-lg text-xs border cursor-pointer ${
                  (settings.textAlign || "left") === "left" ? segActive : segIdle
                }`}
                title="左对齐"
              >
                <AlignLeft className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => onChange({ textAlign: "justify" })}
                className={`flex items-center justify-center py-1.5 rounded-lg text-xs border cursor-pointer ${
                  settings.textAlign === "justify" ? segActive : segIdle
                }`}
                title="两端对齐"
              >
                <AlignJustify className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div>
            <div className="text-xs text-[var(--text-muted)] mb-1.5">
              首行缩进
            </div>
            <div className="grid grid-cols-2 gap-1">
              <button
                onClick={() => onChange({ textIndent: 0 })}
                className={`py-1.5 rounded-lg text-xs border cursor-pointer ${
                  (settings.textIndent ?? 0) === 0 ? segActive : segIdle
                }`}
              >
                无
              </button>
              <button
                onClick={() => onChange({ textIndent: 2 })}
                className={`py-1.5 rounded-lg text-xs border cursor-pointer ${
                  settings.textIndent === 2 ? segActive : segIdle
                }`}
              >
                空两格
              </button>
            </div>
          </div>
        </div>

        {/* Chinese Simplified / Traditional display toggle */}
        <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--text-muted)]">简繁显示转换</span>
            <span className="text-[11px] text-[var(--text-muted)]">
              仅改显示，不改原书
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                { id: "none", label: "原文" },
                { id: "t2s", label: "转为简体" },
                { id: "s2t", label: "转为繁体" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange({ chineseConversion: opt.id })}
                className={`py-1.5 rounded-lg text-xs border transition-colors cursor-pointer ${
                  (settings.chineseConversion || "none") === opt.id
                    ? segActive
                    : segIdle
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Code syntax highlight & override book styles toggles */}
        <div className="space-y-2.5 pt-2 border-t border-[var(--border-subtle)]">
          <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
            <div>
              <div className="text-xs font-medium">代码块语法高亮</div>
              <div className="text-[11px] text-[var(--text-muted)]">
                为技术书代码块着色并随主题自动适配
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.codeHighlight ?? true}
              onChange={(e) => onChange({ codeHighlight: e.target.checked })}
              className="w-4 h-4 accent-[var(--accent)] cursor-pointer shrink-0"
            />
          </label>

          <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
            <div>
              <div className="text-xs font-medium">覆盖原书内置排版</div>
              <div className="text-[11px] text-[var(--text-muted)]">
                关闭后尽量保留出版社原始字体与缩进
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.overrideBookStyles ?? true}
              onChange={(e) =>
                onChange({ overrideBookStyles: e.target.checked })
              }
              className="w-4 h-4 accent-[var(--accent)] cursor-pointer shrink-0"
            />
          </label>
        </div>
          </div>
        )}
      </div>
    </div>
  );
}
