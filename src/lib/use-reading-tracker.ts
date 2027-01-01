"use client";

import { useCallback, useEffect, useRef } from "react";
import { formatLocalDateKey } from "./reading-stats";

interface UseReadingTrackerOptions {
  bookId: string;
  /** Disable while loading, errored, or auth-locked */
  active: boolean;
  /** Keep counting while TTS audiobook playback is actively speaking */
  ttsActive?: boolean;
  /** Monotonic counter or page number that changes when user turns a page */
  pageSignal?: number;
}

const IDLE_THRESHOLD_MS = 90_000; // Stop counting after 90s of no interaction (unless TTS playing)
const FLUSH_INTERVAL_SEC = 30;

/**
 * Tracks genuine foreground reading duration & page-turn deltas for a book,
 * periodically flushing heartbeats to POST /api/stats/heartbeat and flushing
 * remaining seconds via keepalive on tab hide / unmount.
 */
export function useReadingTracker({
  bookId,
  active,
  ttsActive = false,
  pageSignal = 0,
}: UseReadingTrackerOptions) {
  const pendingSecRef = useRef(0);
  const pendingPagesRef = useRef(0);
  const lastActivityAtRef = useRef(Date.now());
  const lastPageSignalRef = useRef(pageSignal);
  const ttsActiveRef = useRef(ttsActive);
  ttsActiveRef.current = ttsActive;

  const notifyActivity = useCallback(() => {
    lastActivityAtRef.current = Date.now();
  }, []);

  // Count page turns as reading activity + pagesDelta
  useEffect(() => {
    if (!active) {
      lastPageSignalRef.current = pageSignal;
      return;
    }
    if (pageSignal !== lastPageSignalRef.current) {
      lastPageSignalRef.current = pageSignal;
      lastActivityAtRef.current = Date.now();
      pendingPagesRef.current += 1;
    }
  }, [active, pageSignal]);

  useEffect(() => {
    if (!active || !bookId) return;

    lastActivityAtRef.current = Date.now();

    const markActive = () => {
      lastActivityAtRef.current = Date.now();
    };

    const flush = (useKeepalive = false) => {
      const sec = Math.floor(pendingSecRef.current);
      const pages = pendingPagesRef.current;
      if (sec <= 0) return;

      pendingSecRef.current = 0;
      pendingPagesRef.current = 0;

      const payload = JSON.stringify({
        bookId,
        durationSec: Math.min(180, sec),
        pagesDelta: Math.min(500, pages),
        dateKey: formatLocalDateKey(new Date()),
      });

      try {
        fetch("/api/stats/heartbeat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: useKeepalive,
        }).catch(() => {});
      } catch {
        // ignore network failures on unload
      }
    };

    const tick = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      const now = Date.now();
      const recentlyActive = now - lastActivityAtRef.current <= IDLE_THRESHOLD_MS;
      if (!recentlyActive && !ttsActiveRef.current) return;

      pendingSecRef.current += 1;
      if (pendingSecRef.current >= FLUSH_INTERVAL_SEC) {
        flush(false);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flush(true);
      } else {
        markActive();
      }
    };

    const handlePageHide = () => {
      flush(true);
    };

    const intervalId = setInterval(tick, 1000);
    window.addEventListener("pointerdown", markActive, { passive: true });
    window.addEventListener("keydown", markActive, { passive: true });
    window.addEventListener("wheel", markActive, { passive: true });
    window.addEventListener("touchstart", markActive, { passive: true });
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      clearInterval(intervalId);
      window.removeEventListener("pointerdown", markActive);
      window.removeEventListener("keydown", markActive);
      window.removeEventListener("wheel", markActive);
      window.removeEventListener("touchstart", markActive);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
      flush(true);
      // Unconditionally clear pending deltas so a bookId switch never attributes pages to the next book
      pendingSecRef.current = 0;
      pendingPagesRef.current = 0;
    };
  }, [bookId, active]);

  return { notifyActivity };
}
