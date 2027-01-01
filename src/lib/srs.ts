import { VocabReviewRating, VocabularyItem } from "./types";

export const VOCAB_MASTERED_MIN_REPETITIONS = 5;
export const VOCAB_MASTERED_MIN_INTERVAL_DAYS = 21;

export const VOCAB_RATINGS: VocabReviewRating[] = [
  "again",
  "hard",
  "good",
  "easy",
];

export function normalizeVocabTerm(term: string): string {
  return term.replace(/\s+/g, " ").trim().toLowerCase();
}

export function isVocabRating(value: unknown): value is VocabReviewRating {
  return (
    value === "again" ||
    value === "hard" ||
    value === "good" ||
    value === "easy"
  );
}

export interface VocabScheduleState {
  ease: number;
  interval_days: number;
  repetitions: number;
  lapses: number;
  due_at: number;
}

export interface VocabReviewResult extends VocabScheduleState {
  mastered: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const AGAIN_DELAY_MS = 10 * 60 * 1000; // 10 minutes
const HARD_DELAY_MS = 6 * 60 * 60 * 1000; // 6 hours

/**
 * Simple SM-2 inspired spaced-repetition scheduler.
 * - again: reset streak, lapse++, ease - 0.2, due in 10 minutes
 * - hard: keep streak, ease - 0.15, short interval (or 6h when new)
 * - good: standard 1d -> 6d -> interval * ease progression
 * - easy: like good with ease bonus and 1.3x interval multiplier
 */
export function scheduleVocabReview(
  state: VocabScheduleState,
  rating: VocabReviewRating,
  now = Date.now()
): VocabReviewResult {
  const prevEase = Number.isFinite(state.ease) && state.ease > 0 ? state.ease : 2.5;
  const prevInterval = Math.max(0, Math.floor(state.interval_days || 0));
  const prevReps = Math.max(0, Math.floor(state.repetitions || 0));
  const prevLapses = Math.max(0, Math.floor(state.lapses || 0));

  let ease = prevEase;
  let interval = prevInterval;
  let repeats = prevReps;
  let lapses = prevLapses;
  let dueAt = now;

  if (rating === "again") {
    lapses = prevLapses + 1;
    repeats = 0;
    ease = Math.max(1.3, Math.round((prevEase - 0.2) * 100) / 100);
    interval = 0;
    dueAt = now + AGAIN_DELAY_MS;
  } else if (rating === "hard") {
    ease = Math.max(1.3, Math.round((prevEase - 0.15) * 100) / 100);
    repeats = prevReps + 1;
    if (prevReps === 0 || prevInterval <= 0) {
      interval = 0;
      dueAt = now + HARD_DELAY_MS;
    } else {
      interval = Math.max(1, Math.round(prevInterval * 1.2));
      dueAt = now + interval * DAY_MS;
    }
  } else if (rating === "good") {
    repeats = prevReps + 1;
    if (prevReps === 0 || prevInterval <= 0) interval = 1;
    else if (prevReps === 1) interval = 3;
    else if (prevReps === 2) interval = 6;
    else interval = Math.max(prevInterval + 1, Math.round(prevInterval * prevEase));
    dueAt = now + interval * DAY_MS;
  } else {
    // easy
    repeats = prevReps + 1;
    ease = Math.min(3.5, Math.round((prevEase + 0.15) * 100) / 100);
    if (prevReps === 0 || prevInterval <= 0) interval = 3;
    else interval = Math.max(prevInterval + 1, Math.round(prevInterval * prevEase * 1.3));
    dueAt = now + interval * DAY_MS;
  }

  return {
    ease,
    interval_days: interval,
    repetitions: repeats,
    lapses,
    due_at: dueAt,
    mastered: isVocabMastered({ repetitions: repeats, interval_days: interval }),
  };
}

export function isVocabMastered(
  item: Pick<VocabularyItem, "repetitions" | "interval_days">
): boolean {
  return (
    (item.repetitions || 0) >= VOCAB_MASTERED_MIN_REPETITIONS &&
    (item.interval_days || 0) >= VOCAB_MASTERED_MIN_INTERVAL_DAYS
  );
}

export function isVocabDue(item: Pick<VocabularyItem, "due_at">, now = Date.now()): boolean {
  return (item.due_at || 0) <= now;
}

export function startOfLocalDayMs(now = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Localized short label for the next review due time (e.g. "10 分钟后", "3 天后"). */
export function formatVocabDueLabel(dueAt: number, now = Date.now()): string {
  if (!dueAt || dueAt <= now) return "现在";
  const diffMs = dueAt - now;
  const minutes = Math.round(diffMs / 60000);
  if (minutes < 60) return `${Math.max(1, minutes)} 分钟后`;
  const hours = Math.round(diffMs / 3600000);
  if (hours < 24) return `${hours} 小时后`;
  const days = Math.round(diffMs / DAY_MS);
  if (days < 30) return `${days} 天后`;
  const months = Math.round(days / 30);
  return `${months} 个月后`;
}
