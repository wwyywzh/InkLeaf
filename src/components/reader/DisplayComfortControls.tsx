"use client";

import {
  Flame,
  Hand,
  Maximize,
  Minimize,
  Smartphone,
  Sun,
} from "lucide-react";
import {
  DEFAULT_READER_SETTINGS,
  MobileGestureSettings,
  ReaderSettings,
  SwipeSensitivity,
  TapZonePreset,
} from "@/lib/types";

interface DisplayComfortControlsProps {
  settings: ReaderSettings;
  onChange: (patch: Partial<ReaderSettings>) => void;
  fullscreen?: {
    supported: boolean;
    active: boolean;
    onToggle: () => void;
  };
  wakeLock?: {
    supported: boolean;
    active: boolean;
  };
  compact?: boolean;
}

const DISPLAY_PRESETS = [
  { label: "明亮标准", brightness: 100, warmth: 0 },
  { label: "护眼暖光", brightness: 92, warmth: 26 },
  { label: "深夜微光", brightness: 62, warmth: 44 },
];

const TAP_ZONE_OPTIONS: Array<{
  id: TapZonePreset;
  label: string;
  desc: string;
}> = [
  { id: "standard", label: "标准三区", desc: "左上一页 · 中菜单 · 右下一页" },
  { id: "both-next", label: "单手顺读", desc: "左右都翻下一页 · 中菜单" },
  { id: "inverted", label: "左手模式", desc: "左下一页 · 中菜单 · 右上一页" },
  { id: "menu-only", label: "仅滑动翻页", desc: "点击屏幕只呼出/隐藏菜单" },
];

const SWIPE_SENSITIVITY_OPTIONS: Array<{
  id: SwipeSensitivity;
  label: string;
}> = [
  { id: "sensitive", label: "灵敏" },
  { id: "normal", label: "标准" },
  { id: "firm", label: "沉稳" },
];

export function DisplayComfortControls({
  settings,
  onChange,
  fullscreen,
  wakeLock,
  compact = false,
}: DisplayComfortControlsProps) {
  const brightness = settings.brightness ?? 100;
  const warmth = settings.warmth ?? 0;
  const keepScreenAwake = settings.keepScreenAwake ?? false;
  const gestures: MobileGestureSettings = {
    ...DEFAULT_READER_SETTINGS.mobileGestures,
    ...(settings.mobileGestures || {}),
  };

  const segActive =
    "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium";
  const segIdle =
    "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]";

  function patchGestures(patch: Partial<MobileGestureSettings>) {
    onChange({
      mobileGestures: {
        ...gestures,
        ...patch,
      },
    });
  }

  return (
    <div className="space-y-4">
      {/* Brightness & Warmth */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-[var(--text-muted)]">
            屏幕亮度与护眼滤镜
          </span>
          {(brightness < 100 || warmth > 0) && (
            <button
              type="button"
              onClick={() => onChange({ brightness: 100, warmth: 0 })}
              className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] underline cursor-pointer"
            >
              还原默认
            </button>
          )}
        </div>

        {/* Presets */}
        <div className="grid grid-cols-3 gap-1.5">
          {DISPLAY_PRESETS.map((p) => {
            const active = brightness === p.brightness && warmth === p.warmth;
            return (
              <button
                key={p.label}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  onChange({ brightness: p.brightness, warmth: p.warmth })
                }
                className={`py-1.5 rounded-lg text-[11px] border transition-colors cursor-pointer ${
                  active ? segActive : segIdle
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {/* Brightness slider */}
        <div>
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="inline-flex items-center gap-1.5 text-[var(--text-muted)]">
              <Sun className="w-3.5 h-3.5" />
              画面亮度
            </span>
            <span className="font-medium tabular-nums">{brightness}%</span>
          </div>
          <input
            type="range"
            min={40}
            max={100}
            step={2}
            value={brightness}
            onChange={(e) => onChange({ brightness: Number(e.target.value) })}
            className="w-full accent-[var(--accent)]"
          />
        </div>

        {/* Warmth slider */}
        <div>
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="inline-flex items-center gap-1.5 text-[var(--text-muted)]">
              <Flame className="w-3.5 h-3.5" />
              夜间暖色滤镜
            </span>
            <span className="font-medium tabular-nums">
              {warmth === 0 ? "关闭" : `${warmth}%`}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={60}
            step={2}
            value={warmth}
            onChange={(e) => onChange({ warmth: Number(e.target.value) })}
            className="w-full accent-amber-500"
          />
        </div>
      </div>

      {/* Fullscreen & Screen Wake Lock */}
      <div className="space-y-2.5 pt-3 border-t border-[var(--border-subtle)]">
        {fullscreen && (
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium">全屏沉浸阅读</div>
              <div className="text-[11px] text-[var(--text-muted)]">
                {fullscreen.supported
                  ? "隐藏浏览器地址栏与系统边框（Shift+F）"
                  : "当前浏览器不支持网页全屏 API"}
              </div>
            </div>
            <button
              type="button"
              disabled={!fullscreen.supported}
              onClick={fullscreen.onToggle}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs transition-colors cursor-pointer disabled:opacity-40 ${
                fullscreen.active ? segActive : segIdle
              }`}
            >
              {fullscreen.active ? (
                <>
                  <Minimize className="w-3.5 h-3.5" />
                  退出全屏
                </>
              ) : (
                <>
                  <Maximize className="w-3.5 h-3.5" />
                  进入全屏
                </>
              )}
            </button>
          </div>
        )}

        <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
          <div>
            <div className="text-xs font-medium flex items-center gap-1.5">
              <span>屏幕常亮（Wake Lock）</span>
              {wakeLock?.active && (
                <span className="px-1.5 py-0.5 rounded bg-emerald-600/15 text-emerald-700 dark:text-emerald-400 text-[10px]">
                  已生效
                </span>
              )}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              {wakeLock && !wakeLock.supported
                ? "当前浏览器或非 HTTPS 环境可能不支持屏幕常亮"
                : "阅读期间防止手机或电脑自动息屏"}
            </div>
          </div>
          <input
            type="checkbox"
            checked={keepScreenAwake}
            onChange={(e) => onChange({ keepScreenAwake: e.target.checked })}
            className="w-4 h-4 accent-[var(--accent)] cursor-pointer shrink-0"
          />
        </label>
      </div>

      {/* Mobile & Touch Gestures */}
      <div className="space-y-3 pt-3 border-t border-[var(--border-subtle)]">
        <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
          <Hand className="w-3.5 h-3.5" />
          <span>触屏与点击手势</span>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] text-[var(--text-muted)]">点击翻页热区</div>
          <div className={`grid ${compact ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-4"} gap-1.5`}>
            {TAP_ZONE_OPTIONS.map((opt) => {
              const active = gestures.tapZones === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => patchGestures({ tapZones: opt.id })}
                  className={`p-2 rounded-lg text-left border transition-colors cursor-pointer ${
                    active ? segActive : segIdle
                  }`}
                >
                  <div className="text-xs font-medium leading-tight">{opt.label}</div>
                  <div
                    className={`text-[10px] mt-0.5 leading-snug ${
                      active ? "opacity-80" : "text-[var(--text-muted)]"
                    }`}
                  >
                    {opt.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
          <div>
            <div className="text-xs font-medium">左右滑动翻页</div>
            <div className="text-[11px] text-[var(--text-muted)]">
              在分页 / 单页模式下左右轻滑切换页面
            </div>
          </div>
          <input
            type="checkbox"
            checked={gestures.swipeTurnPage}
            onChange={(e) => patchGestures({ swipeTurnPage: e.target.checked })}
            className="w-4 h-4 accent-[var(--accent)] cursor-pointer shrink-0"
          />
        </label>

        {gestures.swipeTurnPage && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[var(--text-muted)]">
              滑动翻页灵敏度
            </span>
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] p-0.5">
              {SWIPE_SENSITIVITY_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={gestures.swipeSensitivity === opt.id}
                  onClick={() => patchGestures({ swipeSensitivity: opt.id })}
                  className={`px-2.5 py-0.5 rounded-md text-[11px] transition-colors cursor-pointer ${
                    gestures.swipeSensitivity === opt.id
                      ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                      : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
          <div>
            <div className="text-xs font-medium flex items-center gap-1">
              <Smartphone className="w-3 h-3 opacity-65" />
              <span>左侧边缘上下滑动调亮度</span>
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              在屏幕左边缘上下拖动即可无级调节画面亮度
            </div>
          </div>
          <input
            type="checkbox"
            checked={gestures.edgeBrightnessDrag}
            onChange={(e) =>
              patchGestures({ edgeBrightnessDrag: e.target.checked })
            }
            className="w-4 h-4 accent-[var(--accent)] cursor-pointer shrink-0"
          />
        </label>
      </div>
    </div>
  );
}
