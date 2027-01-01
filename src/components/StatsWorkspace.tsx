"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  Calendar,
  CheckCircle2,
  Clock,
  Flame,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { AuthGate } from "./AuthGate";
import {
  formatLocalDateKey,
  formatReadingDuration,
  getHeatmapLevel,
} from "@/lib/reading-stats";
import type { ReadingDailyStat, ReadingStatsSummary } from "@/lib/types";

const HEATMAP_CELL_CLASSES: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: "bg-[var(--bg-muted)] border-[var(--border-subtle)]/60",
  1: "bg-zinc-300 dark:bg-zinc-700 border-transparent",
  2: "bg-zinc-400 dark:bg-zinc-500 border-transparent",
  3: "bg-zinc-600 dark:bg-zinc-300 border-transparent",
  4: "bg-zinc-900 dark:bg-zinc-100 border-transparent",
};

const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

function getDayOfWeekUtc(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function getMonthShort(dateKey: string): string {
  const m = Number(dateKey.split("-")[1]);
  return `${m}月`;
}

export function StatsWorkspace() {
  const [authLocked, setAuthLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [stats, setStats] = useState<ReadingStatsSummary | null>(null);
  const [chartDays, setChartDays] = useState<14 | 30>(14);
  const [selectedDay, setSelectedDay] = useState<ReadingDailyStat | null>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const todayKey = formatLocalDateKey(new Date());
      const res = await fetch(
        `/api/stats?days=365&today=${encodeURIComponent(todayKey)}`,
        { cache: "no-store" }
      );
      if (res.status === 401) {
        setAuthLocked(true);
        return;
      }
      if (!res.ok) {
        throw new Error("加载阅读统计失败");
      }
      const data = (await res.json()) as ReadingStatsSummary;
      setStats(data);
      const latestActive = [...data.daily]
        .reverse()
        .find((d) => d.seconds > 0);
      setSelectedDay(latestActive ?? data.daily[data.daily.length - 1] ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载统计失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  // Group 365 daily cells into Sunday-aligned columns for the GitHub-style heatmap
  const heatmapGrid = useMemo(() => {
    if (!stats || stats.daily.length === 0) {
      return { weeks: [] as Array<Array<ReadingDailyStat | null>>, monthLabels: new Map<number, string>() };
    }
    const firstDow = getDayOfWeekUtc(stats.daily[0].date);
    const padded: Array<ReadingDailyStat | null> = [
      ...Array.from({ length: firstDow }, () => null),
      ...stats.daily,
    ];
    const weeks: Array<Array<ReadingDailyStat | null>> = [];
    for (let i = 0; i < padded.length; i += 7) {
      const col = padded.slice(i, i + 7);
      while (col.length < 7) col.push(null);
      weeks.push(col);
    }
    const monthLabels = new Map<number, string>();
    let lastMonth = "";
    weeks.forEach((col, colIdx) => {
      const firstReal = col.find((c) => c !== null);
      if (!firstReal) return;
      const ym = firstReal.date.slice(0, 7);
      if (ym !== lastMonth) {
        lastMonth = ym;
        monthLabels.set(colIdx, getMonthShort(firstReal.date));
      }
    });
    return { weeks, monthLabels };
  }, [stats]);

  const recentBars = useMemo(() => {
    if (!stats) return [];
    return stats.daily.slice(-chartDays);
  }, [stats, chartDays]);

  const actualMaxBarSeconds = useMemo(() => {
    return Math.max(0, ...recentBars.map((d) => d.seconds));
  }, [recentBars]);

  const maxBarSeconds = Math.max(60, actualMaxBarSeconds);

  if (authLocked) {
    return (
      <AuthGate
        onUnlocked={() => {
          setAuthLocked(false);
          void loadStats();
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg-paper)] text-[var(--text-ink)]">
      {/* Sticky Header */}
      <header className="sticky top-0 z-20 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Link
              href="/"
              className="p-2 -ml-2 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-ink)] transition-colors"
              title="返回书架"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <BarChart3 className="w-4 h-4 shrink-0" />
            <h1 className="text-sm sm:text-base font-semibold tracking-tight truncate">
              阅读统计与热力图
            </h1>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => void loadStats()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
              />
              刷新
            </button>
            <Link
              href="/notes"
              className="hidden sm:inline-flex items-center px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs"
            >
              全局笔记
            </Link>
            <Link
              href="/settings"
              className="hidden sm:inline-flex items-center px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs"
            >
              设置
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {loading && !stats ? (
          <div className="flex items-center justify-center py-24 text-sm text-[var(--text-muted)] gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            正在汇总阅读记录…
          </div>
        ) : error ? (
          <div className="rounded-xl border border-red-300 dark:border-red-900 bg-red-500/5 p-6 text-center text-sm text-red-600 dark:text-red-400">
            {error}
          </div>
        ) : stats ? (
          <>
            {/* Overview KPI Cards */}
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                  <span>累计阅读时长</span>
                  <Clock className="w-4 h-4" />
                </div>
                <div className="text-xl sm:text-2xl font-bold tracking-tight tabular-nums">
                  {formatReadingDuration(stats.totalSeconds)}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  近 30 天：{formatReadingDuration(stats.monthSeconds)}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                  <span>今日阅读</span>
                  <Calendar className="w-4 h-4" />
                </div>
                <div className="text-xl sm:text-2xl font-bold tracking-tight tabular-nums">
                  {formatReadingDuration(stats.todaySeconds)}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  近 7 天：{formatReadingDuration(stats.weekSeconds)}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                  <span>连续阅读天数</span>
                  <Flame className="w-4 h-4" />
                </div>
                <div className="text-xl sm:text-2xl font-bold tracking-tight tabular-nums">
                  {stats.currentStreakDays}{" "}
                  <span className="text-xs font-normal text-[var(--text-muted)]">
                    天
                  </span>
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  最长连续 {stats.longestStreakDays} 天 · 累计活跃 {stats.activeDays} 天
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                  <span>馆藏与完读</span>
                  <CheckCircle2 className="w-4 h-4" />
                </div>
                <div className="text-xl sm:text-2xl font-bold tracking-tight tabular-nums">
                  {stats.booksFinished}{" "}
                  <span className="text-xs font-normal text-[var(--text-muted)]">
                    / {stats.totalBooks} 本已读完
                  </span>
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  当前在读：{stats.booksReading} 本
                </div>
              </div>
            </section>

            {/* 365-Day Reading Heatmap */}
            <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">年度每日阅读热力图</h2>
                  <p className="text-xs text-[var(--text-muted)]">
                    过去 365 天记录的真实前台阅读与听书时长
                  </p>
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                  <span>少</span>
                  {([0, 1, 2, 3, 4] as const).map((lvl) => (
                    <span
                      key={lvl}
                      className={`w-3 h-3 rounded-[3px] border ${HEATMAP_CELL_CLASSES[lvl]}`}
                    />
                  ))}
                  <span>多</span>
                </div>
              </div>

              <div className="overflow-x-auto pb-1">
                <div className="inline-flex gap-1.5 min-w-max">
                  {/* Weekday labels (aligned with week columns' h-4 header + gap-[3px]) */}
                  <div className="flex flex-col gap-[3px] text-[10px] text-[var(--text-muted)] pr-1">
                    <div className="h-4" />
                    {WEEKDAY_LABELS.map((lbl, idx) => (
                      <span
                        key={lbl}
                        className={`h-3 leading-3 ${
                          idx % 2 === 1 ? "opacity-100" : "opacity-0"
                        }`}
                      >
                        {lbl}
                      </span>
                    ))}
                  </div>

                  {/* Week columns */}
                  <div className="flex gap-[3px]">
                    {heatmapGrid.weeks.map((week, colIdx) => (
                      <div key={colIdx} className="flex flex-col gap-[3px]">
                        <div className="h-4 text-[10px] text-[var(--text-muted)] whitespace-nowrap">
                          {heatmapGrid.monthLabels.get(colIdx) || ""}
                        </div>
                        {week.map((cell, rowIdx) => {
                          if (!cell) {
                            return <div key={rowIdx} className="w-3 h-3" />;
                          }
                          const level = getHeatmapLevel(cell.seconds);
                          const isSelected = selectedDay?.date === cell.date;
                          const cellLabel = `${cell.date} · ${formatReadingDuration(
                            cell.seconds
                          )} · ${cell.booksCount} 本书`;
                          return (
                            <button
                              key={cell.date}
                              type="button"
                              aria-label={cellLabel}
                              onClick={() => setSelectedDay(cell)}
                              onMouseEnter={() => setSelectedDay(cell)}
                              title={cellLabel}
                              className={`w-3 h-3 rounded-[3px] border transition-transform cursor-pointer ${
                                HEATMAP_CELL_CLASSES[level]
                              } ${
                                isSelected
                                  ? "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-card)] scale-110"
                                  : ""
                              }`}
                            />
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {selectedDay && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
                  <span>
                    <strong className="text-[var(--text-ink)] tabular-nums">
                      {selectedDay.date}
                    </strong>{" "}
                    · 阅读{" "}
                    <strong className="text-[var(--text-ink)]">
                      {formatReadingDuration(selectedDay.seconds)}
                    </strong>
                    {selectedDay.booksCount > 0 &&
                      ` · 共翻阅 ${selectedDay.booksCount} 本书`}
                    {selectedDay.pages > 0 && ` · 翻页 ${selectedDay.pages} 次`}
                  </span>
                  <span className="text-[11px]">
                    点击或悬停色块查看每日明细
                  </span>
                </div>
              )}
            </section>

            {/* Bottom 2-column Grid: Recent Trend Bars + Top Books Leaderboard */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* Recent Daily Bar Chart */}
              <section className="lg:col-span-6 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold">近期每日阅读趋势</h2>
                    <p className="text-xs text-[var(--text-muted)]">
                      单日最高：{formatReadingDuration(actualMaxBarSeconds)}
                    </p>
                  </div>
                  <div className="inline-flex rounded-lg border border-[var(--border-subtle)] p-0.5 bg-[var(--bg-paper)] text-xs">
                    {([14, 30] as const).map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setChartDays(n)}
                        className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                          chartDays === n
                            ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                            : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                        }`}
                      >
                        近 {n} 天
                      </button>
                    ))}
                  </div>
                </div>

                <div className="h-44 flex items-end gap-1 sm:gap-1.5 pt-3 border-b border-[var(--border-subtle)]">
                  {recentBars.map((d) => {
                    const pct =
                      d.seconds > 0
                        ? Math.max(6, Math.round((d.seconds / maxBarSeconds) * 100))
                        : 2;
                    return (
                      <div
                        key={d.date}
                        className="flex-1 h-full flex flex-col justify-end items-center group"
                        title={`${d.date}：${formatReadingDuration(d.seconds)}`}
                      >
                        <div
                          style={{ height: `${pct}%` }}
                          className={`w-full rounded-t-[3px] transition-all ${
                            d.seconds > 0
                              ? "bg-[var(--accent)] group-hover:opacity-80"
                              : "bg-[var(--bg-muted)]"
                          }`}
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                  <span>{recentBars[0]?.date || ""}</span>
                  <span>
                    {recentBars[Math.floor(recentBars.length / 2)]?.date || ""}
                  </span>
                  <span>{recentBars[recentBars.length - 1]?.date || ""}</span>
                </div>
              </section>

              {/* Top Read Books Leaderboard */}
              <section className="lg:col-span-6 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-semibold">书籍阅读时长排行</h2>
                    <p className="text-xs text-[var(--text-muted)]">
                      按累计投入时间排序，点击继续阅读
                    </p>
                  </div>
                  <BookOpen className="w-4 h-4 text-[var(--text-muted)]" />
                </div>

                {stats.topBooks.length === 0 ? (
                  <div className="py-10 text-center text-xs text-[var(--text-muted)] space-y-2">
                    <p>暂无阅读时长记录</p>
                    <p>打开任意书籍阅读或开启听书后，系统会自动记录每日学习进度。</p>
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                    {stats.topBooks.map((item, idx) => {
                      const topMax = stats.topBooks[0]?.totalSeconds || 1;
                      const widthPct = Math.max(
                        6,
                        Math.round((item.totalSeconds / topMax) * 100)
                      );
                      return (
                        <Link
                          key={item.bookId}
                          href={`/read/${item.bookId}`}
                          className="block rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 hover:bg-[var(--bg-hover)] p-2.5 transition-colors"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="w-5 h-5 rounded-md bg-[var(--bg-muted)] text-[10px] font-semibold flex items-center justify-center shrink-0 tabular-nums">
                                {idx + 1}
                              </span>
                              <span className="font-medium truncate">
                                {item.title}
                              </span>
                            </div>
                            <span className="shrink-0 font-semibold tabular-nums">
                              {formatReadingDuration(item.totalSeconds)}
                            </span>
                          </div>
                          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                            <span className="truncate">
                              {item.author || "佚名"} ·{" "}
                              {item.format.toUpperCase()}
                            </span>
                            <span className="shrink-0 tabular-nums">
                              进度 {Math.round(item.percentage)}%
                            </span>
                          </div>
                          <div className="mt-1.5 h-1 rounded-full bg-[var(--bg-muted)] overflow-hidden">
                            <div
                              style={{ width: `${widthPct}%` }}
                              className="h-full bg-[var(--accent)] rounded-full"
                            />
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
}
