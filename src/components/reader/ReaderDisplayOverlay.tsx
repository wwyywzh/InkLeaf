"use client";

import { Sun } from "lucide-react";
import { ReaderTheme } from "@/lib/types";

interface ReaderDisplayOverlayProps {
  brightness: number; // 40 - 100
  warmth: number; // 0 - 60
  theme: ReaderTheme;
}

/**
 * Non-interactive software brightness dimmer + warm night eye-care tint overlay.
 * Dimming is safely capped so UI controls remain legible even at minimum (40%).
 */
export function ReaderDisplayOverlay({
  brightness,
  warmth,
  theme,
}: ReaderDisplayOverlayProps) {
  const safeBrightness = Math.max(40, Math.min(100, brightness ?? 100));
  const safeWarmth = Math.max(0, Math.min(60, warmth ?? 0));

  const dimAlpha =
    safeBrightness < 100 ? ((100 - safeBrightness) / 60) * 0.56 : 0;
  const warmAlpha =
    safeWarmth > 0
      ? (safeWarmth / 60) * (theme === "dark" ? 0.2 : 0.34)
      : 0;

  if (dimAlpha <= 0 && warmAlpha <= 0) return null;

  return (
    <>
      {warmAlpha > 0 && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[65] transition-opacity duration-150"
          style={{
            backgroundColor: `rgba(255, 160, 64, ${warmAlpha.toFixed(3)})`,
            mixBlendMode: theme === "dark" ? "normal" : "multiply",
          }}
        />
      )}
      {dimAlpha > 0 && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[66] transition-opacity duration-150"
          style={{
            backgroundColor: `rgba(0, 0, 0, ${dimAlpha.toFixed(3)})`,
          }}
        />
      )}
    </>
  );
}

export function BrightnessDragHud({
  brightness,
}: {
  brightness: number | null;
}) {
  if (brightness === null) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-[70] flex items-center gap-2.5 px-4 py-2.5 rounded-2xl bg-black/80 text-white text-xs font-medium shadow-2xl backdrop-blur-md"
    >
      <Sun className="w-4 h-4 shrink-0" />
      <div className="w-24 h-1.5 rounded-full bg-white/25 overflow-hidden">
        <div
          className="h-full bg-white rounded-full transition-[width] duration-75"
          style={{ width: `${Math.round(((brightness - 40) / 60) * 100)}%` }}
        />
      </div>
      <span className="tabular-nums w-8 text-right">{Math.round(brightness)}%</span>
    </div>
  );
}
