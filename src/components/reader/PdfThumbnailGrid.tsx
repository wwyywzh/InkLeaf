"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";

interface PdfThumbnailGridProps {
  pdfDoc: PDFDocumentProxy | null;
  numPages: number;
  currentPage: number;
  basePageSize: { w: number; h: number };
  outlinePages: Array<{ page: number; label: string }>;
  ocrPageSet: Set<number>;
  onSelectPage: (page: number) => void;
}

const MAX_CONCURRENT_RENDERS = 2;

class ThumbRenderQueue {
  private active = 0;
  private queue: Array<() => Promise<void>> = [];

  enqueue(task: () => Promise<void>): () => void {
    let cancelled = false;
    const wrapped = async () => {
      if (cancelled) return;
      this.active += 1;
      try {
        await task();
      } finally {
        this.active -= 1;
        this.drain();
      }
    };
    this.queue.push(wrapped);
    this.drain();
    return () => {
      cancelled = true;
      const idx = this.queue.indexOf(wrapped);
      if (idx !== -1) this.queue.splice(idx, 1);
    };
  }

  private drain() {
    while (this.active < MAX_CONCURRENT_RENDERS && this.queue.length > 0) {
      const next = this.queue.shift();
      if (next) void next();
    }
  }
}

interface PdfThumbnailCardProps {
  pdfDoc: PDFDocumentProxy;
  pageNum: number;
  aspectRatio: number;
  isCurrent: boolean;
  isVisible: boolean;
  chapterLabel?: string;
  hasOcr: boolean;
  renderQueue: ThumbRenderQueue;
  onSelect: (page: number) => void;
}

function PdfThumbnailCard({
  pdfDoc,
  pageNum,
  aspectRatio,
  isCurrent,
  isVisible,
  chapterLabel,
  hasOcr,
  renderQueue,
  onSelect,
}: PdfThumbnailCardProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!isVisible) {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      setRendered(false);
      return;
    }

    let cancelled = false;
    let activeTask: { cancel: () => void; promise: Promise<void> } | null = null;

    const cancelQueued = renderQueue.enqueue(async () => {
      if (cancelled) return;
      const targetCanvas = canvasRef.current;
      if (!targetCanvas) return;

      let pageProxy: Awaited<ReturnType<PDFDocumentProxy["getPage"]>> | null =
        null;
      try {
        pageProxy = await pdfDoc.getPage(pageNum);
        if (cancelled) return;

        const baseVp = pageProxy.getViewport({ scale: 1 });
        const targetCssW = 116;
        const scale = targetCssW / Math.max(1, baseVp.width);
        const viewport = pageProxy.getViewport({ scale });
        const cssW = Math.max(1, Math.floor(viewport.width));
        const cssH = Math.max(1, Math.floor(viewport.height));
        const dpr = Math.min(window.devicePixelRatio || 1, 1.25);

        targetCanvas.width = Math.max(1, Math.floor(cssW * dpr));
        targetCanvas.height = Math.max(1, Math.floor(cssH * dpr));
        const ctx = targetCanvas.getContext("2d");
        if (!ctx) return;

        const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined;
        activeTask = pageProxy.render({
          canvasContext: ctx,
          viewport,
          transform,
        });
        await activeTask.promise;
        activeTask = null;
        if (!cancelled) setRendered(true);
      } catch {
        // Ignore cancelled renders on fast scroll
      } finally {
        if (pageProxy) {
          try {
            pageProxy.cleanup();
          } catch {
            // ignore
          }
        }
      }
    });

    return () => {
      cancelled = true;
      cancelQueued();
      if (activeTask) {
        try {
          activeTask.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [pdfDoc, pageNum, isVisible, renderQueue]);

  // Release canvas memory on unmount
  useEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, []);

  return (
    <button
      type="button"
      data-thumb-page={pageNum}
      onClick={() => onSelect(pageNum)}
      title={chapterLabel ? `第 ${pageNum} 页 · ${chapterLabel}` : `第 ${pageNum} 页`}
      className={`group flex flex-col items-center gap-1.5 p-1.5 rounded-xl border transition-colors cursor-pointer text-left ${
        isCurrent
          ? "border-[var(--accent)] bg-[var(--accent-soft)]"
          : "border-transparent hover:border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
      }`}
    >
      <div
        className="relative w-full overflow-hidden rounded-md bg-white border border-[var(--border-subtle)] shadow-xs flex items-center justify-center"
        style={{ aspectRatio: String(aspectRatio) }}
      >
        <canvas
          ref={canvasRef}
          className={`w-full h-full object-contain transition-opacity duration-150 ${
            rendered ? "opacity-100" : "opacity-0"
          }`}
        />
        {!rendered && (
          <span className="absolute inset-0 flex items-center justify-center text-[11px] font-mono text-zinc-400">
            {pageNum}
          </span>
        )}
        {hasOcr && (
          <span
            className="absolute top-1 right-1 px-1 py-0.5 rounded bg-black/75 text-white text-[9px] font-medium leading-none"
            title="该页已完成 OCR 文字识别"
          >
            OCR
          </span>
        )}
      </div>
      <div className="w-full flex items-center justify-between gap-1 px-0.5">
        <span
          className={`text-[11px] tabular-nums ${
            isCurrent
              ? "font-semibold text-[var(--text-ink)]"
              : "text-[var(--text-muted)]"
          }`}
        >
          {pageNum}
        </span>
        {chapterLabel && (
          <span className="text-[10px] text-[var(--text-muted)] truncate">
            {chapterLabel}
          </span>
        )}
      </div>
    </button>
  );
}

export function PdfThumbnailGrid({
  pdfDoc,
  numPages,
  currentPage,
  basePageSize,
  outlinePages,
  ocrPageSet,
  onSelectPage,
}: PdfThumbnailGridProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const queueRef = useRef<ThumbRenderQueue | null>(null);
  if (!queueRef.current) {
    queueRef.current = new ThumbRenderQueue();
  }

  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => {
    const init = new Set<number>();
    const start = Math.max(1, currentPage - 6);
    const end = Math.min(numPages, currentPage + 10);
    for (let p = start; p <= end; p++) init.add(p);
    return init;
  });

  const aspectRatio = useMemo(() => {
    const r = (basePageSize.w || 612) / Math.max(1, basePageSize.h || 792);
    return Math.max(0.55, Math.min(1.6, Math.round(r * 1000) / 1000));
  }, [basePageSize.w, basePageSize.h]);

  const outlineStartMap = useMemo(() => {
    const map = new Map<number, string>();
    for (const item of outlinePages) {
      if (!map.has(item.page)) {
        map.set(item.page, item.label);
      }
    }
    return map;
  }, [outlinePages]);

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, i) => i + 1),
    [numPages]
  );

  const hasMountedRef = useRef(false);

  // Scroll active page thumbnail into view on open and when currentPage changes while pinned
  useEffect(() => {
    const el = containerRef.current;
    if (!el || numPages <= 0) return;
    const activeNode = el.querySelector(
      `[data-thumb-page="${currentPage}"]`
    ) as HTMLElement | null;
    if (activeNode) {
      activeNode.scrollIntoView({
        block: hasMountedRef.current ? "nearest" : "center",
        behavior: hasMountedRef.current ? "smooth" : "auto",
      });
    }
    hasMountedRef.current = true;
  }, [currentPage, numPages]);

  // Lazy-render only thumbnails near the scroll viewport to keep GPU memory bounded
  useEffect(() => {
    const el = containerRef.current;
    if (!el || numPages <= 0) return;

    const scrollParent = el.closest(".overflow-y-auto") as HTMLElement | null;
    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const p = Number((entry.target as HTMLElement).dataset.thumbPage);
            if (!Number.isFinite(p)) continue;
            if (entry.isIntersecting) {
              if (!next.has(p)) {
                next.add(p);
                changed = true;
              }
            } else if (next.has(p)) {
              next.delete(p);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      {
        root: scrollParent || null,
        rootMargin: "280px 0px",
        threshold: 0.01,
      }
    );

    const cards = el.querySelectorAll("[data-thumb-page]");
    cards.forEach((card) => observer.observe(card));
    return () => observer.disconnect();
  }, [numPages]);

  if (!pdfDoc || numPages <= 0) {
    return (
      <div className="py-12 text-center text-xs text-[var(--text-muted)]">
        正在准备页面缩略图…
      </div>
    );
  }

  return (
    <div ref={containerRef} className="space-y-2">
      <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] px-1">
        <span>共 {numPages} 页</span>
        <span>第 {currentPage} 页</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {pageNumbers.map((pageNum) => (
          <PdfThumbnailCard
            key={pageNum}
            pdfDoc={pdfDoc}
            pageNum={pageNum}
            aspectRatio={aspectRatio}
            isCurrent={pageNum === currentPage}
            isVisible={visiblePages.has(pageNum)}
            chapterLabel={outlineStartMap.get(pageNum)}
            hasOcr={ocrPageSet.has(pageNum)}
            renderQueue={queueRef.current!}
            onSelect={onSelectPage}
          />
        ))}
      </div>
    </div>
  );
}
