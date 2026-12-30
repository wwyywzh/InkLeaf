"use client";

import { useEffect, useRef, useState } from "react";
import { Download, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";

interface ImageLightboxProps {
  src: string | null;
  caption?: string;
  onClose: () => void;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4.0;

function clampZoom(z: number): number {
  return Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z)) * 100) / 100;
}

export function ImageLightbox({ src, caption, onClose }: ImageLightboxProps) {
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
    moved: false,
  });

  const pinchRef = useRef<{
    active: boolean;
    startDist: number;
    startZoom: number;
  }>({
    active: false,
    startDist: 0,
    startZoom: 1,
  });

  const lastTapRef = useRef(0);
  const pinchEndedAtRef = useRef(0);
  const lastDragAtRef = useRef(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!src) return;
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    setIsDragging(false);
    requestAnimationFrame(() => closeBtnRef.current?.focus());
  }, [src]);

  // Native non-passive wheel listener so preventDefault works without browser warnings
  useEffect(() => {
    if (!src) return;
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.2 : -0.2;
      setZoom((prev) => {
        const next = clampZoom(prev + delta);
        if (next <= 1) setOffset({ x: 0, y: 0 });
        return next;
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [src]);

  useEffect(() => {
    if (!src) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        e.stopPropagation();
        setZoom((z) => clampZoom(z + 0.25));
      } else if (e.key === "-") {
        e.preventDefault();
        e.stopPropagation();
        setZoom((z) => {
          const next = clampZoom(z - 0.25);
          if (next <= 1) setOffset({ x: 0, y: 0 });
          return next;
        });
      } else if (e.key === "0") {
        e.preventDefault();
        e.stopPropagation();
        setZoom(1);
        setOffset({ x: 0, y: 0 });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [src, onClose]);

  if (!src) return null;

  const isSafeUrl = src.startsWith("blob:") || src.startsWith("data:image/");
  const downloadFilename = (() => {
    const match = src.match(/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml)/i);
    if (!match) return "illustration";
    const ext = match[1].toLowerCase().replace("svg+xml", "svg").replace("jpeg", "jpg");
    return `illustration.${ext}`;
  })();

  function resetView() {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  }

  function stepZoom(delta: number) {
    setZoom((prev) => {
      const next = clampZoom(prev + delta);
      if (next <= 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  }

  function toggleQuickZoom() {
    setZoom((prev) => {
      if (prev > 1.05) {
        setOffset({ x: 0, y: 0 });
        return 1;
      }
      return 2;
    });
  }

  function clampOffset(x: number, y: number, currentZoom: number) {
    if (currentZoom <= 1) return { x: 0, y: 0 };
    const limitX = Math.max(200, window.innerWidth * 0.45 * (currentZoom - 0.5));
    const limitY = Math.max(200, window.innerHeight * 0.45 * (currentZoom - 0.5));
    return {
      x: Math.max(-limitX, Math.min(limitX, x)),
      y: Math.max(-limitY, Math.min(limitY, y)),
    };
  }

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label="插图查看"
      className="fixed inset-0 z-50 bg-black/92 backdrop-blur-sm flex flex-col select-none"
      onClick={() => {
        if (Date.now() - lastDragAtRef.current < 300) return;
        onClose();
      }}
    >
      {/* Top control bar */}
      <div
        className="flex items-center justify-between gap-2 px-4 py-3 safe-top z-20"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-xs text-white/60 hidden sm:block">
          滚轮或双指缩放 · 放大后可拖拽平移 · 双击切换 200%
        </div>
        <div className="flex items-center gap-1.5 ml-auto">
          <button
            type="button"
            onClick={() => stepZoom(-0.25)}
            disabled={zoom <= MIN_ZOOM}
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-35 text-white cursor-pointer"
            title="缩小 (-)"
            aria-label="缩小"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={resetView}
            className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs tabular-nums cursor-pointer"
            title="重置为 100% (0)"
          >
            {zoom !== 1 && <RotateCcw className="w-3 h-3 opacity-80" />}
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => stepZoom(0.25)}
            disabled={zoom >= MAX_ZOOM}
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-35 text-white cursor-pointer"
            title="放大 (+)"
            aria-label="放大"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          {isSafeUrl && (
            <a
              href={src}
              download={downloadFilename}
              className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
              title="保存图片"
              aria-label="保存图片"
            >
              <Download className="w-4 h-4" />
            </a>
          )}
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
            title="关闭 (Esc)"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Interactive image stage */}
      <div
        className="flex-1 min-h-0 flex items-center justify-center overflow-hidden p-4 touch-none"
        onMouseDown={(e) => {
          if (zoom <= 1) return;
          e.stopPropagation();
          e.preventDefault();
          dragRef.current = {
            active: true,
            startX: e.clientX,
            startY: e.clientY,
            origX: offset.x,
            origY: offset.y,
            moved: false,
          };
          setIsDragging(true);
        }}
        onMouseMove={(e) => {
          if (!dragRef.current.active) return;
          const dx = e.clientX - dragRef.current.startX;
          const dy = e.clientY - dragRef.current.startY;
          if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
            dragRef.current.moved = true;
          }
          setOffset(
            clampOffset(dragRef.current.origX + dx, dragRef.current.origY + dy, zoom)
          );
        }}
        onMouseUp={() => {
          if (dragRef.current.active && dragRef.current.moved) {
            lastDragAtRef.current = Date.now();
          }
          dragRef.current.active = false;
          setIsDragging(false);
        }}
        onMouseLeave={() => {
          if (dragRef.current.active && dragRef.current.moved) {
            lastDragAtRef.current = Date.now();
          }
          dragRef.current.active = false;
          setIsDragging(false);
        }}
        onTouchStart={(e) => {
          e.stopPropagation();
          if (e.touches.length === 2) {
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            pinchRef.current = {
              active: true,
              startDist: Math.hypot(dx, dy) || 1,
              startZoom: zoom,
            };
            dragRef.current.active = false;
          } else if (e.touches.length === 1 && zoom > 1) {
            dragRef.current = {
              active: true,
              startX: e.touches[0].clientX,
              startY: e.touches[0].clientY,
              origX: offset.x,
              origY: offset.y,
              moved: false,
            };
          }
        }}
        onTouchMove={(e) => {
          e.stopPropagation();
          if (pinchRef.current.active && e.touches.length === 2) {
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            const dist = Math.hypot(dx, dy);
            const next = clampZoom(
              pinchRef.current.startZoom * (dist / pinchRef.current.startDist)
            );
            setZoom(next);
            if (next <= 1) setOffset({ x: 0, y: 0 });
          } else if (dragRef.current.active && e.touches.length === 1) {
            const dx = e.touches[0].clientX - dragRef.current.startX;
            const dy = e.touches[0].clientY - dragRef.current.startY;
            if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
              dragRef.current.moved = true;
            }
            setOffset(
              clampOffset(dragRef.current.origX + dx, dragRef.current.origY + dy, zoom)
            );
          }
        }}
        onTouchEnd={(e) => {
          e.stopPropagation();
          if (pinchRef.current.active && e.touches.length < 2) {
            pinchRef.current.active = false;
            pinchEndedAtRef.current = Date.now();
          }
          if (e.touches.length === 0) {
            const wasMoved = dragRef.current.moved;
            dragRef.current.active = false;
            dragRef.current.moved = false;
            if (wasMoved) {
              lastDragAtRef.current = Date.now();
              return;
            }
            if (Date.now() - pinchEndedAtRef.current < 400) {
              return;
            }
            const now = Date.now();
            if (now - lastTapRef.current < 300) {
              lastTapRef.current = 0;
              toggleQuickZoom();
            } else {
              lastTapRef.current = now;
            }
          }
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt={caption || "插图预览"}
          draggable={false}
          onClick={(e) => {
            e.stopPropagation();
            if (dragRef.current.moved) {
              dragRef.current.moved = false;
              return;
            }
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            toggleQuickZoom();
          }}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${zoom})`,
            transition: isDragging || pinchRef.current.active
              ? "none"
              : "transform 140ms ease-out",
          }}
          className={`max-w-[92vw] max-h-[82vh] object-contain rounded-lg will-change-transform ${
            zoom > 1
              ? isDragging
                ? "cursor-grabbing"
                : "cursor-grab"
              : "cursor-zoom-in"
          }`}
        />
      </div>

      {/* Optional image caption */}
      {caption && caption.trim() && (
        <div
          className="px-6 pb-4 pt-1 text-center text-xs text-white/75 max-w-2xl mx-auto safe-bottom"
          onClick={(e) => e.stopPropagation()}
        >
          <p className="line-clamp-3 leading-relaxed">{caption.trim()}</p>
        </div>
      )}
    </div>
  );
}
