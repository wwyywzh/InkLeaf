"use client";

import { useEffect, useRef } from "react";
import { Keyboard, X } from "lucide-react";

interface ShortcutsModalProps {
  open: boolean;
  mode: "epub" | "pdf";
  onClose: () => void;
}

interface ShortcutItem {
  keys: string[];
  label: string;
}

interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

const EPUB_GROUPS: ShortcutGroup[] = [
  {
    title: "翻页与导航",
    items: [
      { keys: ["→", "PageDown", "Space"], label: "下一页" },
      { keys: ["←", "PageUp", "Shift + Space"], label: "上一页" },
      { keys: ["]"], label: "下一章" },
      { keys: ["["], label: "上一章" },
      { keys: ["Backspace", "Alt + ←"], label: "返回上一阅读位置" },
    ],
  },
  {
    title: "书签与目录",
    items: [
      { keys: ["T"], label: "打开 / 关闭目录侧边栏" },
      { keys: ["F", "/"], label: "全书关键词搜索" },
      { keys: ["B"], label: "添加 / 取消当前页书签" },
    ],
  },
  {
    title: "显示与全屏",
    items: [
      { keys: ["Shift + F"], label: "进入 / 退出全屏模式" },
      { keys: ["?"], label: "打开快捷键帮助面板" },
      { keys: ["Esc"], label: "关闭当前弹窗、抽屉或插图预览" },
    ],
  },
  {
    title: "插图预览模式",
    items: [
      { keys: ["+", "-"], label: "放大 / 缩小插图" },
      { keys: ["0"], label: "重置插图缩放为 100%" },
      { keys: ["双击 / 双指"], label: "快速缩放与拖拽平移" },
    ],
  },
];

const PDF_GROUPS: ShortcutGroup[] = [
  {
    title: "翻页与导航",
    items: [
      { keys: ["→", "PageDown"], label: "下一页" },
      { keys: ["←", "PageUp"], label: "上一页" },
      { keys: ["Space", "Shift + Space"], label: "单页模式下翻 / 上翻" },
    ],
  },
  {
    title: "书签与目录",
    items: [
      { keys: ["T"], label: "打开 / 关闭目录与书签侧栏" },
      { keys: ["/"], label: "全文关键词搜索" },
      { keys: ["B"], label: "添加 / 取消当前页书签" },
    ],
  },
  {
    title: "页面缩放",
    items: [
      { keys: ["+", "="], label: "放大页面" },
      { keys: ["-"], label: "缩小页面" },
      { keys: ["0"], label: "适应宽度" },
    ],
  },
  {
    title: "显示与深度排版",
    items: [
      { keys: ["C"], label: "打开 / 关闭去白边与独立主题面板" },
      { keys: ["D"], label: "切换单页 / 宽屏双页对开" },
      { keys: ["R"], label: "切换原始 / 对照 / 文字重排视图" },
      { keys: ["Shift + F"], label: "进入 / 退出全屏模式" },
      { keys: ["?"], label: "打开快捷键帮助面板" },
      { keys: ["Esc"], label: "关闭选区浮层或当前面板" },
    ],
  },
];

export function ShortcutsModal({ open, mode, onClose }: ShortcutsModalProps) {
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => closeBtnRef.current?.focus());
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape" || e.key === "?") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const groups = mode === "pdf" ? PDF_GROUPS : EPUB_GROUPS;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
      <div className="fixed inset-0" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="快捷键帮助"
        className="relative z-10 w-full max-w-xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-[var(--text-soft)]" />
            <h2 className="text-sm font-semibold tracking-tight">
              键盘快捷键（{mode === "pdf" ? "PDF 模式" : "EPUB 模式"}）
            </h2>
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

        <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-5 max-h-[75vh] overflow-y-auto">
          {groups.map((group) => (
            <div key={group.title} className="space-y-2.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                {group.title}
              </h3>
              <div className="space-y-2">
                {group.items.map((item) => (
                  <div
                    key={item.label}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="text-[var(--text-soft)]">{item.label}</span>
                    <div className="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                      {item.keys.map((k) => (
                        <kbd
                          key={k}
                          className="px-1.5 py-0.5 rounded border border-[var(--border-strong)] bg-[var(--bg-paper)] text-[11px] font-mono text-[var(--text-ink)] leading-none"
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="px-5 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-paper)]/60 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
          <span>在正文中按 ? 可随时打开或关闭此面板</span>
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 rounded-md border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[var(--text-ink)] cursor-pointer"
          >
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}
