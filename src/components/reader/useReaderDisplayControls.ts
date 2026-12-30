"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SwipeSensitivity, TapZonePreset } from "@/lib/types";

interface FullscreenDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

type NavigatorWithWakeLock = Omit<Navigator, "wakeLock"> & {
  wakeLock?: {
    request: (type: "screen") => Promise<WakeLockSentinelLike>;
  };
};

export function useFullscreen() {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const doc = document as FullscreenDocument;
    const root = document.documentElement as FullscreenElement;
    const canFs = Boolean(
      (doc.fullscreenEnabled ?? true) &&
        (typeof root.requestFullscreen === "function" ||
          typeof root.webkitRequestFullscreen === "function")
    );
    setSupported(canFs);

    const syncState = () => {
      setIsFullscreen(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement));
    };
    syncState();
    document.addEventListener("fullscreenchange", syncState);
    document.addEventListener("webkitfullscreenchange", syncState);
    return () => {
      document.removeEventListener("fullscreenchange", syncState);
      document.removeEventListener("webkitfullscreenchange", syncState);
    };
  }, []);

  const toggleFullscreen = useCallback(async (): Promise<boolean> => {
    if (typeof document === "undefined") return false;
    const doc = document as FullscreenDocument;
    const root = document.documentElement as FullscreenElement;
    try {
      if (doc.fullscreenElement || doc.webkitFullscreenElement) {
        if (typeof doc.exitFullscreen === "function") {
          await doc.exitFullscreen();
        } else if (typeof doc.webkitExitFullscreen === "function") {
          await doc.webkitExitFullscreen();
        }
        return false;
      } else {
        if (typeof root.requestFullscreen === "function") {
          await root.requestFullscreen();
          return true;
        } else if (typeof root.webkitRequestFullscreen === "function") {
          await root.webkitRequestFullscreen();
          return true;
        }
      }
    } catch {
      // Browser denied fullscreen (e.g., non-gesture or unsupported mobile browser)
    }
    return false;
  }, []);

  return { isFullscreen, fullscreenSupported: supported, toggleFullscreen };
}

export function useWakeLock(enabled: boolean) {
  const [supported, setSupported] = useState(false);
  const [active, setActive] = useState(false);
  const sentinelRef = useRef<WakeLockSentinelLike | null>(null);

  useEffect(() => {
    if (typeof navigator === "undefined") return;
    const nav = navigator as NavigatorWithWakeLock;
    setSupported(Boolean(nav.wakeLock && typeof nav.wakeLock.request === "function"));
  }, []);

  useEffect(() => {
    if (typeof navigator === "undefined" || typeof document === "undefined") {
      return;
    }
    const nav = navigator as NavigatorWithWakeLock;
    if (!nav.wakeLock || typeof nav.wakeLock.request !== "function") {
      setActive(false);
      return;
    }

    let cancelled = false;

    const releaseCurrent = async () => {
      const s = sentinelRef.current;
      sentinelRef.current = null;
      if (s && !s.released) {
        try {
          await s.release();
        } catch {
          // ignore
        }
      }
      if (!cancelled) setActive(false);
    };

    const requestLock = async () => {
      if (cancelled || !enabled || document.visibilityState !== "visible") return;
      if (sentinelRef.current && !sentinelRef.current.released) {
        setActive(true);
        return;
      }
      try {
        const sentinel = await nav.wakeLock!.request("screen");
        if (cancelled) {
          sentinel.release().catch(() => {});
          return;
        }
        sentinelRef.current = sentinel;
        setActive(true);
        const onReleased = () => {
          if (sentinelRef.current === sentinel) {
            sentinelRef.current = null;
          }
          if (!cancelled) setActive(false);
        };
        sentinel.addEventListener?.("release", onReleased);
      } catch {
        if (!cancelled) setActive(false);
      }
    };

    if (enabled) {
      requestLock();
    } else {
      releaseCurrent();
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && enabled) {
        requestLock();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      const s = sentinelRef.current;
      sentinelRef.current = null;
      if (s && !s.released) {
        s.release().catch(() => {});
      }
    };
  }, [enabled]);

  return { wakeLockSupported: supported, wakeLockActive: active };
}

export function getSwipeThresholdPx(sensitivity?: SwipeSensitivity): number {
  if (sensitivity === "sensitive") return 30;
  if (sensitivity === "firm") return 72;
  return 48;
}

export function resolveTapZoneAction(
  ratio: number,
  preset?: TapZonePreset
): "prev" | "next" | "menu" {
  const mode = preset || "standard";
  if (mode === "menu-only") return "menu";
  if (ratio < 0.28) {
    if (mode === "both-next" || mode === "inverted") return "next";
    return "prev";
  }
  if (ratio > 0.72) {
    if (mode === "inverted") return "prev";
    return "next";
  }
  return "menu";
}
