"use client";

import { ReactNode, useState } from "react";
import Link from "next/link";
import {
  Bookmark as BookmarkIcon,
  Check,
  Copy,
  Download,
  ExternalLink,
  Highlighter,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Loader2,
  Pin,
  PinOff,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  Bookmark,
  Highlight,
  HighlightColor,
  ReadingAnchor,
  SearchMatch,
} from "@/lib/types";

export interface TocEntry {
  id: string;
  href: string;
  label: string;
  subitems?: TocEntry[];
}

export type NavTab = "toc" | "thumbs" | "bookmarks" | "highlights" | "search";

interface NavigationDrawerProps {
  open: boolean;
  pinned: boolean;
  onTogglePin: () => void;
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  onClose: () => void;
  bookId: string;
  toc: TocEntry[];
  currentHref: string;
  bookmarks: Bookmark[];
  highlights: Highlight[];
  onNavigate: (
    target: string,
    anchor?: ReadingAnchor | null,
    fallbackPercentage?: number
  ) => void;
  onDeleteBookmark: (id: string) => void;
  onDeleteHighlight: (id: string) => void;
  onUpdateHighlightNote: (id: string, note: string) => void;
  onUpdateHighlightColor?: (id: string, color: HighlightColor) => void;
  onOpenQuoteCard?: (highlight: Highlight) => void;
  renderThumbnails?: (closeIfUnpinned: () => void) => ReactNode;
}

const HIGHLIGHT_DOT: Record<HighlightColor, string> = {
  yellow: "bg-amber-300",
  green: "bg-emerald-300",
  blue: "bg-sky-300",
  pink: "bg-rose-300",
};

const HIGHLIGHT_COLORS: Array<{ id: HighlightColor; label: string; cls: string }> = [
  { id: "yellow", label: "琥珀", cls: "bg-amber-300" },
  { id: "green", label: "青绿", cls: "bg-emerald-300" },
  { id: "blue", label: "蔚蓝", cls: "bg-sky-300" },
  { id: "pink", label: "绯红", cls: "bg-rose-300" },
];

export function NavigationDrawer({
  open,
  pinned,
  onTogglePin,
  activeTab,
  onTabChange,
  onClose,
  bookId,
  toc,
  currentHref,
  bookmarks,
  highlights,
  onNavigate,
  onDeleteBookmark,
  onDeleteHighlight,
  onUpdateHighlightNote,
  onUpdateHighlightColor,
  onOpenQuoteCard,
  renderThumbnails,
}: NavigationDrawerProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchMatch[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState("");
  const [copiedHighlightId, setCopiedHighlightId] = useState<string | null>(null);
  const [copyingNotes, setCopyingNotes] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">(
    "idle"
  );

  if (!open) return null;

  function handleJump(
    target: string,
    anchor?: ReadingAnchor | null,
    fallbackPercentage?: number
  ) {
    onNavigate(target, anchor, fallbackPercentage);
    // Keep pinned desktop sidebar open; close overlay drawer on mobile or unpinned mode
    if (!pinned || (typeof window !== "undefined" && window.innerWidth < 1024)) {
      onClose();
    }
  }

  function execCopyFallback(text: string): boolean {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "0";
      ta.style.left = "-9999px";
      ta.style.fontSize = "16px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }

  async function handleCopyMarkdown() {
    setCopyingNotes(true);
    setCopyStatus("idle");
    const exportUrl = `/api/books/${bookId}/export?format=md&inline=1`;
    let ok = false;
    let httpFailed = false;

    try {
      // ClipboardItem with Promise<Blob> preserves user-gesture activation on Safari/iOS
      if (
        typeof ClipboardItem !== "undefined" &&
        navigator.clipboard?.write &&
        window.isSecureContext
      ) {
        try {
          const item = new ClipboardItem({
            "text/plain": fetch(exportUrl, { cache: "no-store" }).then(
              async (res) => {
                if (!res.ok) {
                  httpFailed = true;
                  throw new Error("export failed");
                }
                return new Blob([await res.text()], { type: "text/plain" });
              }
            ),
          });
          await navigator.clipboard.write([item]);
          ok = true;
        } catch {
          // Fall through only when ClipboardItem failed, not on HTTP error
        }
      }

      if (!ok && !httpFailed) {
        const res = await fetch(exportUrl, { cache: "no-store" });
        if (res.ok) {
          const md = await res.text();
          if (navigator.clipboard?.writeText && window.isSecureContext) {
            try {
              await navigator.clipboard.writeText(md);
              ok = true;
            } catch {
              ok = execCopyFallback(md);
            }
          } else {
            ok = execCopyFallback(md);
          }
        }
      }
    } catch {
      ok = false;
    } finally {
      setCopyingNotes(false);
      setCopyStatus(ok ? "copied" : "failed");
      setTimeout(() => setCopyStatus("idle"), 2200);
    }
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    setHasSearched(true);
    try {
      const res = await fetch(
        `/api/books/${bookId}/search?q=${encodeURIComponent(searchQuery.trim())}`
      );
      if (res.ok) {
        const data = await res.json();
        setSearchResults(data.matches || []);
      }
    } finally {
      setSearching(false);
    }
  }

  function normalizeHref(href: string): string {
    const raw = href.split("#")[0].split("?")[0];
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      // keep raw
    }
    const parts: string[] = [];
    for (const seg of decoded.split("/")) {
      if (!seg || seg === ".") continue;
      if (seg === "..") parts.pop();
      else parts.push(seg);
    }
    return parts.join("/");
  }

  function hrefsMatch(current: string, item: string): boolean {
    const a = normalizeHref(current);
    const b = normalizeHref(item);
    if (!a || !b) return false;
    return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
  }

  function renderTocItems(items: TocEntry[], depth = 0) {
    return items.map((item, idx) => {
      const isActive = Boolean(
        currentHref && item.href && hrefsMatch(currentHref, item.href)
      );
      return (
        <div key={`${item.id || item.href}-${idx}`}>
          <button
            onClick={() => handleJump(item.href)}
            style={{ paddingLeft: `${14 + depth * 14}px` }}
            className={`w-full text-left pr-4 py-2.5 text-[13px] border-b border-[var(--border-subtle)]/60 transition-colors cursor-pointer ${
              isActive
                ? "text-[var(--text-ink)] font-semibold bg-[var(--accent-soft)] border-l-2 border-l-[var(--accent)]"
                : "text-[var(--text-soft)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-ink)]"
            }`}
          >
            <span className="line-clamp-2">{item.label.trim()}</span>
          </button>
          {item.subitems && item.subitems.length > 0 && (
            <div>{renderTocItems(item.subitems, depth + 1)}</div>
          )}
        </div>
      );
    });
  }

  const panelBody = (
    <aside
      className={`h-full bg-[var(--bg-card)] text-[var(--text-ink)] border-r border-[var(--border-subtle)] flex flex-col safe-top safe-bottom ${
        pinned
          ? "w-[86vw] max-w-sm lg:w-[296px] lg:max-w-[296px] shadow-2xl lg:shadow-none"
          : "w-[86vw] max-w-sm shadow-2xl"
      }`}
    >
      {/* Tabs header */}
      <div className="flex items-center justify-between gap-1 px-2.5 pt-3 pb-2 border-b border-[var(--border-subtle)]">
        <div className="flex-1 min-w-0 flex items-center gap-0.5 overflow-x-auto no-scrollbar">
          {(
            [
              { id: "toc", label: "目录", icon: List },
              ...(renderThumbnails
                ? [{ id: "thumbs" as NavTab, label: "缩略", icon: LayoutGrid }]
                : []),
              {
                id: "bookmarks",
                label: "书签",
                count: bookmarks.length,
                icon: BookmarkIcon,
              },
              {
                id: "highlights",
                label: "笔记",
                count: highlights.length,
                icon: Highlighter,
              },
              { id: "search", label: "搜索", icon: Search },
            ] as Array<{
              id: NavTab;
              label: string;
              count?: number;
              icon: typeof List;
            }>
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => onTabChange(tab.id)}
                className={`shrink-0 inline-flex items-center gap-1 px-1.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-ink)]"
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
                {typeof tab.count === "number" && tab.count > 0 && (
                  <span className="text-[10px] opacity-75 tabular-nums">
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            onClick={onTogglePin}
            className={`hidden lg:inline-flex p-1.5 rounded-lg transition-colors cursor-pointer ${
              pinned
                ? "bg-[var(--accent-soft)] text-[var(--text-ink)]"
                : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-ink)]"
            }`}
            title={pinned ? "取消固定侧边栏" : "固定侧边栏到左侧"}
          >
            {pinned ? (
              <PinOff className="w-3.5 h-3.5" />
            ) : (
              <Pin className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] cursor-pointer"
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto">
        {activeTab === "toc" && (
          <div>
            {toc.length === 0 ? (
              <p className="p-8 text-center text-sm text-[var(--text-muted)]">
                此书未包含目录信息
              </p>
            ) : (
              renderTocItems(toc)
            )}
          </div>
        )}

        {activeTab === "thumbs" && renderThumbnails && (
          <div className="p-2.5">
            {renderThumbnails(() => {
              if (!pinned || (typeof window !== "undefined" && window.innerWidth < 1024)) {
                onClose();
              }
            })}
          </div>
        )}

        {activeTab === "bookmarks" && (
          <div>
            {bookmarks.length > 0 && (
              <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/60 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    共 {bookmarks.length} 个书签
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyMarkdown}
                    disabled={copyingNotes}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-soft)] transition-colors cursor-pointer disabled:opacity-50"
                    title="复制全部书签与笔记为 Markdown"
                  >
                    {copyStatus === "copied" ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        已复制
                      </>
                    ) : copyStatus === "failed" ? (
                      <span className="text-red-500">复制失败</span>
                    ) : copyingNotes ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        复制 MD
                      </>
                    )}
                  </button>
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-[10px] text-[var(--text-muted)] mr-0.5">
                    导出：
                  </span>
                  {(["md", "json", "csv"] as const).map((fmt) => (
                    <a
                      key={fmt}
                      href={`/api/books/${bookId}/export?format=${fmt}`}
                      download
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[10px] font-medium uppercase text-[var(--text-soft)]"
                      title={`导出 ${fmt.toUpperCase()}`}
                    >
                      <Download className="w-2.5 h-2.5" />
                      {fmt}
                    </a>
                  ))}
                </div>
              </div>
            )}
            <div className="divide-y divide-[var(--border-subtle)]/60">
              {bookmarks.length === 0 ? (
                <p className="p-8 text-center text-sm text-[var(--text-muted)]">
                  暂无书签，点击顶部书签图标或按 B 键即可添加。
                </p>
              ) : (
                bookmarks.map((bm) => (
                  <div
                    key={bm.id}
                    className="flex items-start justify-between gap-2 px-4 py-3 hover:bg-[var(--bg-hover)]"
                  >
                    <button
                      onClick={() => handleJump(bm.cfi, bm.anchor, bm.percentage)}
                      className="flex-1 text-left cursor-pointer"
                    >
                      <div className="text-[13px] font-medium line-clamp-2">
                        {bm.label}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] mt-1 tabular-nums">
                        {Math.round(bm.percentage)}% ·{" "}
                        {new Date(bm.created_at).toLocaleString("zh-CN", {
                          month: "numeric",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </div>
                    </button>
                    <button
                      onClick={() => onDeleteBookmark(bm.id)}
                      className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-red-500 cursor-pointer"
                      title="删除书签"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activeTab === "highlights" && (
          <div>
            <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/60 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                  {highlights.length > 0
                    ? `共 ${highlights.length} 条划线`
                    : bookmarks.length > 0
                      ? `共 ${bookmarks.length} 个书签`
                      : "本书笔记"}
                </span>
                <Link
                  href="/notes"
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:underline"
                  title="打开全库笔记页"
                >
                  全部笔记
                  <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
              {(highlights.length > 0 || bookmarks.length > 0) && (
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1">
                    {(["md", "json", "csv"] as const).map((fmt) => (
                      <a
                        key={fmt}
                        href={`/api/books/${bookId}/export?format=${fmt}`}
                        download
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[10px] font-medium uppercase text-[var(--text-soft)]"
                        title={`导出 ${fmt.toUpperCase()}`}
                      >
                        <Download className="w-2.5 h-2.5" />
                        {fmt}
                      </a>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={handleCopyMarkdown}
                    disabled={copyingNotes}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-soft)] transition-colors cursor-pointer disabled:opacity-50"
                    title="复制全部笔记为 Markdown"
                  >
                    {copyStatus === "copied" ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        已复制
                      </>
                    ) : copyStatus === "failed" ? (
                      <span className="text-red-500">失败</span>
                    ) : copyingNotes ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        复制
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
            <div className="divide-y divide-[var(--border-subtle)]/60">
            {highlights.length === 0 ? (
              <p className="p-8 text-center text-sm text-[var(--text-muted)]">
                暂无划线与笔记，在正文中选中文字即可高亮或添加批注。
              </p>
            ) : (
              highlights.map((hl) => (
                <div key={hl.id} className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      onClick={() => handleJump(hl.cfi_range, hl.anchor)}
                      className="flex-1 text-left cursor-pointer min-w-0"
                    >
                      <div className="flex items-center gap-1.5 mb-1">
                        <span
                          className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                            HIGHLIGHT_DOT[hl.color] || "bg-amber-300"
                          }`}
                        />
                        <span className="text-[11px] text-[var(--text-muted)] truncate">
                          {hl.chapter_title || "正文摘录"}
                        </span>
                      </div>
                      <blockquote className="text-xs leading-relaxed border-l-2 border-[var(--border-strong)] pl-2.5 line-clamp-4">
                        {hl.text}
                      </blockquote>
                    </button>
                    <button
                      onClick={() => onDeleteHighlight(hl.id)}
                      className="p-1 text-[var(--text-muted)] hover:text-red-500 cursor-pointer shrink-0"
                      title="删除划线"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {editingNoteId === hl.id ? (
                    <div className="space-y-1.5">
                      <textarea
                        autoFocus
                        rows={2}
                        value={editingNoteText}
                        onChange={(e) => setEditingNoteText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                          if (e.key === "Escape") {
                            e.stopPropagation();
                            setEditingNoteId(null);
                          } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                            e.preventDefault();
                            onUpdateHighlightNote(hl.id, editingNoteText);
                            setEditingNoteId(null);
                          }
                        }}
                        placeholder="输入你的想法或批注…（Ctrl/Cmd + Enter 保存）"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-transparent text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditingNoteId(null)}
                          className="px-2 py-1 text-[11px] text-[var(--text-muted)] cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onUpdateHighlightNote(hl.id, editingNoteText);
                            setEditingNoteId(null);
                          }}
                          className="px-2.5 py-1 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] text-[11px] cursor-pointer"
                        >
                          保存
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {hl.note.trim() && (
                        <p className="text-xs text-[var(--text-soft)] bg-[var(--accent-soft)] px-2.5 py-1.5 rounded-lg">
                          {hl.note.trim()}
                        </p>
                      )}
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        {onUpdateHighlightColor ? (
                          <div className="flex items-center gap-1" aria-label="修改划线颜色">
                            {HIGHLIGHT_COLORS.map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                aria-label={`换为${c.label}`}
                                aria-pressed={hl.color === c.id}
                                onClick={() => onUpdateHighlightColor(hl.id, c.id)}
                                title={`换为${c.label}`}
                                className={`w-3.5 h-3.5 rounded-full ${c.cls} border border-black/15 cursor-pointer transition-transform ${
                                  hl.color === c.id
                                    ? "ring-1 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-card)] scale-105"
                                    : "opacity-55 hover:opacity-100"
                                }`}
                              />
                            ))}
                          </div>
                        ) : (
                          <span />
                        )}
                        <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                          <button
                            type="button"
                            aria-label="复制摘录"
                            onClick={() => {
                              const content = hl.note.trim()
                                ? `${hl.text.trim()}\n\n批注：${hl.note.trim()}`
                                : hl.text.trim();
                              const finish = () => {
                                setCopiedHighlightId(hl.id);
                                setTimeout(
                                  () =>
                                    setCopiedHighlightId((cur) =>
                                      cur === hl.id ? null : cur
                                    ),
                                  1600
                                );
                              };
                              if (
                                navigator.clipboard?.writeText &&
                                window.isSecureContext
                              ) {
                                navigator.clipboard
                                  .writeText(content)
                                  .then(finish)
                                  .catch(() => {
                                    if (execCopyFallback(content)) finish();
                                  });
                              } else if (execCopyFallback(content)) {
                                finish();
                              }
                            }}
                            className="hover:text-[var(--text-ink)] cursor-pointer inline-flex items-center gap-0.5"
                            title="复制摘录"
                          >
                            {copiedHighlightId === hl.id ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                          {onOpenQuoteCard && (
                            <button
                              type="button"
                              aria-label="生成书摘卡片"
                              onClick={() => onOpenQuoteCard(hl)}
                              className="hover:text-[var(--text-ink)] cursor-pointer inline-flex items-center gap-0.5"
                              title="生成书摘卡片"
                            >
                              <ImageIcon className="w-3 h-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setEditingNoteId(hl.id);
                              setEditingNoteText(hl.note || "");
                            }}
                            className="hover:text-[var(--text-ink)] hover:underline shrink-0 cursor-pointer"
                          >
                            {hl.note.trim() ? "编辑笔记" : "+ 笔记"}
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              ))
            )}
            </div>
          </div>
        )}

        {activeTab === "search" && (
          <div className="p-4 space-y-4">
            <form onSubmit={handleSearch} className="flex gap-2">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="全书关键词搜索…"
                className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-transparent text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
              />
              <button
                type="submit"
                disabled={searching || !searchQuery.trim()}
                className="px-3 py-2 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-[var(--accent-contrast)] text-xs font-medium cursor-pointer shrink-0"
              >
                {searching ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  "搜索"
                )}
              </button>
            </form>

            {hasSearched && !searching && searchResults.length === 0 && (
              <p className="text-center text-xs text-[var(--text-muted)] py-8">
                未找到包含「{searchQuery}」的内容
              </p>
            )}

            <div className="space-y-2">
              {searchResults.map((match, idx) => (
                <button
                  key={`${match.href}-${idx}`}
                  onClick={() => handleJump(match.href)}
                  className="w-full text-left p-3 rounded-lg border border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  <div className="text-[11px] font-semibold text-[var(--text-ink)] mb-1">
                    {match.chapterTitle}
                  </div>
                  <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                    {match.excerpt}
                  </p>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  );

  // When pinned on desktop (lg+), render inline without scrim; on mobile (<lg), render as overlay drawer
  if (pinned) {
    return (
      <>
        <div
          className="fixed inset-0 z-40 bg-black/35 backdrop-blur-[1px] lg:hidden"
          onClick={onClose}
        />
        <div className="fixed inset-y-0 left-0 z-40 lg:static lg:z-20 lg:h-full shrink-0">
          {panelBody}
        </div>
      </>
    );
  }

  return (
    <div className="fixed inset-0 z-40 flex">
      <div
        className="fixed inset-0 bg-black/35 backdrop-blur-[1px]"
        onClick={onClose}
      />
      <div className="relative z-10 h-full">{panelBody}</div>
    </div>
  );
}
