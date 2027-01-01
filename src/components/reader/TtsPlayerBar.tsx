"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookMarked,
  Headphones,
  ListMusic,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Settings,
  SkipBack,
  SkipForward,
  Square,
  Timer,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  BookTtsPreferences,
  DEEPGRAM_TTS_VOICES,
  DEFAULT_BOOK_TTS_PREFERENCES,
  DEFAULT_TTS_SETTINGS,
  EDGE_TTS_VOICES,
  TtsChunkMeta,
  TtsPronunciationRule,
  TtsProvider,
  TtsSettingsPublic,
  TtsWordBoundary,
} from "@/lib/types";
import {
  buildSilentWavBytes,
  computeSemanticPauseMs,
  detectSentenceLanguage,
  estimateChunksDurationSeconds,
  formatBrowserPitch,
  preprocessTextForSpeech,
  resolveVoiceForChunk,
} from "@/lib/tts-preprocess";

interface ChapterData {
  spineIndex: number;
  totalChapters: number;
  title: string;
  href: string;
  prevHref: string | null;
  prevSpineIndex: number | null;
  nextHref: string | null;
  nextSpineIndex: number | null;
  chunks: string[];
  chunkItems?: TtsChunkMeta[];
}

interface TtsPlayerBarProps {
  open: boolean;
  onClose: () => void;
  bookId: string;
  bookTitle: string;
  bookAuthor: string;
  hasCover: boolean;
  spineIndex: number;
  settingsVersion?: number;
  pageSyncVersion?: number;
  startFromText?: { text: string; ts: number } | null;
  getVisiblePageAnchor?: () => { visibleText: string; pageRatio: number };
  onSentenceChange?: (
    sentence: string,
    chunkIndex: number,
    totalChunks: number
  ) => void;
  onActiveSentenceChange?: (
    sentence: string | null,
    chunkIndex: number,
    totalChunks: number
  ) => void;
  onAdvanceChapter: (href: string, nextSpineIndex: number) => void;
  onOpenSettings: () => void;
}

function findBestChunkIndex(
  chunks: string[],
  visibleText: string,
  pageRatio: number
): number {
  if (chunks.length <= 1) return 0;

  const fallbackIdx = Math.max(
    0,
    Math.min(chunks.length - 1, Math.floor(pageRatio * chunks.length))
  );

  const normVis = visibleText.replace(/\s+/g, "");
  if (normVis.length < 2) return fallbackIdx;

  const normChunks = chunks.map((c) => c.replace(/\s+/g, ""));

  // If visibleText is short (e.g. a selected phrase from "从此听书"), pick closest match
  if (normVis.length < 6) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < normChunks.length; i++) {
      if (normChunks[i].includes(normVis)) {
        const dist = Math.abs(i - fallbackIdx);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
    }
    return bestIdx !== -1 ? bestIdx : fallbackIdx;
  }

  const probes = [
    normVis.slice(0, Math.min(24, normVis.length)),
    normVis.slice(4, Math.min(28, normVis.length)),
    normVis.slice(0, Math.min(10, normVis.length)),
  ].filter((p) => p.length >= 6);

  const visWindow = normVis.slice(0, 140);

  for (const probe of probes) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < normChunks.length; i++) {
      const nc = normChunks[i];
      if (!nc) continue;
      if (
        nc.includes(probe) ||
        (nc.length >= 6 &&
          visWindow.includes(nc.slice(0, Math.min(18, nc.length))))
      ) {
        const dist = Math.abs(i - fallbackIdx);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
    }
    if (bestIdx !== -1) return bestIdx;
  }

  return fallbackIdx;
}

function formatDurationShort(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return "";
  const secs = Math.round(totalSeconds);
  if (secs < 60) return `约 ${secs} 秒`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return remMins > 0 ? `约 ${hrs} 小时 ${remMins} 分` : `约 ${hrs} 小时`;
  }
  return rem >= 10 ? `约 ${mins} 分 ${rem} 秒` : `约 ${mins} 分钟`;
}

function decodeTimingsHeader(raw: string | null): TtsWordBoundary[] {
  if (!raw) return [];
  try {
    const bin = atob(raw);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    const json = new TextDecoder("utf-8").decode(bytes);
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    const out: TtsWordBoundary[] = [];
    for (const entry of parsed) {
      if (!Array.isArray(entry) || entry.length < 3) continue;
      const offsetMs = Number(entry[0]);
      const durationMs = Number(entry[1]);
      const text = typeof entry[2] === "string" ? entry[2] : "";
      if (!Number.isFinite(offsetMs) || !text) continue;
      out.push({
        offsetMs: Math.max(0, offsetMs),
        durationMs:
          Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0,
        text,
      });
    }
    return out;
  } catch {
    return [];
  }
}

interface KaraokeRange {
  start: number;
  end: number;
  timingIndex: number;
}

function alignTimingsToSentence(
  sentence: string,
  timings: TtsWordBoundary[]
): KaraokeRange[] | null {
  if (!sentence || timings.length === 0) return null;
  const lowerSentence = sentence.toLowerCase();
  const ranges: KaraokeRange[] = [];
  let cursor = 0;
  let matched = 0;

  for (let i = 0; i < timings.length; i++) {
    const token = timings[i].text.trim();
    if (!token) continue;
    const lowerToken = token.toLowerCase();
    const isAsciiWord = /^[a-z0-9]+$/i.test(token);

    let idx = -1;
    if (isAsciiWord) {
      let searchFrom = cursor;
      while (searchFrom < lowerSentence.length && searchFrom - cursor <= 48) {
        const found = lowerSentence.indexOf(lowerToken, searchFrom);
        if (found === -1 || found - cursor > 48) break;
        const prevCh = found > 0 ? lowerSentence[found - 1] : "";
        const nextCh = lowerSentence[found + lowerToken.length] || "";
        if (!/[a-z0-9]/i.test(prevCh) && !/[a-z0-9]/i.test(nextCh)) {
          idx = found;
          break;
        }
        searchFrom = found + 1;
      }
    }
    if (idx === -1) {
      const rawIdx = lowerSentence.indexOf(lowerToken, cursor);
      if (rawIdx !== -1 && rawIdx - cursor <= 48) {
        idx = rawIdx;
      }
    }

    if (idx !== -1) {
      ranges.push({ start: idx, end: idx + token.length, timingIndex: i });
      cursor = idx + token.length;
      matched += 1;
    }
  }

  // Only render karaoke spans if at least half of spoken tokens align cleanly
  if (matched === 0 || matched < Math.ceil(timings.length * 0.45)) {
    return null;
  }
  return ranges;
}

function setAudioPreservesPitch(audio: HTMLAudioElement, preserve: boolean) {
  const el = audio as HTMLAudioElement & {
    preservesPitch?: boolean;
    mozPreservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  if ("preservesPitch" in el) el.preservesPitch = preserve;
  if ("mozPreservesPitch" in el) el.mozPreservesPitch = preserve;
  if ("webkitPreservesPitch" in el) el.webkitPreservesPitch = preserve;
}

const EDGE_VOICE_ID_RE = /^[a-z]{2,3}-[A-Z]{2,4}-[a-zA-Z0-9-]+$/;

function isVoiceCompatibleWithProvider(
  voice: string | null,
  provider: TtsProvider
): voice is string {
  if (!voice) return false;
  const isEdgeFormat = EDGE_VOICE_ID_RE.test(voice);
  if (provider === "edge") return isEdgeFormat;
  if (provider === "deepgram") return !isEdgeFormat;
  return false;
}

const SPEED_OPTIONS = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
const PAUSE_OPTIONS = [0, 200, 400, 600];
const MAX_PREFETCH_ENTRIES = 24;
const PREVIEW_SAMPLE_TEXT = "墨笺听书试听：纸墨留香，静享阅读时光。";
const RESUME_BACKTRACK_THRESHOLD_MS = 8_000;

type SleepMode = "off" | "15" | "30" | "45" | "60" | "chapter" | "3chapters";

interface FetchedAudioResult {
  url: string | null;
  appliedRate: number;
  timings: TtsWordBoundary[];
  empty?: boolean;
  cacheKey: string;
}

export function TtsPlayerBar({
  open,
  onClose,
  bookId,
  bookTitle,
  bookAuthor,
  hasCover,
  spineIndex,
  settingsVersion = 0,
  pageSyncVersion = 0,
  startFromText = null,
  getVisiblePageAnchor,
  onSentenceChange,
  onActiveSentenceChange,
  onAdvanceChapter,
  onOpenSettings,
}: TtsPlayerBarProps) {
  const [provider, setProvider] = useState<TtsProvider>(
    DEFAULT_TTS_SETTINGS.provider
  );
  const [edgeVoice, setEdgeVoice] = useState(DEFAULT_TTS_SETTINGS.edgeVoice);
  const [openaiVoice, setOpenaiVoice] = useState(
    DEFAULT_TTS_SETTINGS.openaiVoice
  );
  const [deepgramVoice, setDeepgramVoice] = useState(
    DEFAULT_TTS_SETTINGS.deepgramVoice
  );
  const [rate, setRate] = useState(DEFAULT_TTS_SETTINGS.rate);
  const [pitch, setPitch] = useState(DEFAULT_TTS_SETTINGS.pitch);
  const [draftPitch, setDraftPitch] = useState<number | null>(null);
  const [volume, setVolume] = useState(DEFAULT_TTS_SETTINGS.volume);
  const [sentencePauseMs, setSentencePauseMs] = useState(
    DEFAULT_TTS_SETTINGS.sentencePauseMs
  );
  const [fallbackToBrowser, setFallbackToBrowser] = useState(
    DEFAULT_TTS_SETTINGS.fallbackToBrowser
  );
  const [cleanTextForSpeech, setCleanTextForSpeech] = useState(
    DEFAULT_TTS_SETTINGS.cleanTextForSpeech
  );
  const [resumeBacktrack, setResumeBacktrack] = useState(
    DEFAULT_TTS_SETTINGS.resumeBacktrack
  );
  const [sleepFadeOutSec, setSleepFadeOutSec] = useState(
    DEFAULT_TTS_SETTINGS.sleepFadeOutSec
  );
  const [semanticPauses, setSemanticPauses] = useState(
    DEFAULT_TTS_SETTINGS.semanticPauses
  );
  const [autoLanguageVoice, setAutoLanguageVoice] = useState(
    DEFAULT_TTS_SETTINGS.autoLanguageVoice
  );
  const [autoEnglishVoice, setAutoEnglishVoice] = useState(
    DEFAULT_TTS_SETTINGS.autoEnglishVoice
  );
  const [autoJapaneseVoice, setAutoJapaneseVoice] = useState(
    DEFAULT_TTS_SETTINGS.autoJapaneseVoice
  );
  const [dialogueVoiceEnabled, setDialogueVoiceEnabled] = useState(
    DEFAULT_TTS_SETTINGS.dialogueVoiceEnabled
  );
  const [dialogueVoice, setDialogueVoice] = useState(
    DEFAULT_TTS_SETTINGS.dialogueVoice
  );
  const [pronunciationRules, setPronunciationRules] = useState<
    TtsPronunciationRule[]
  >(DEFAULT_TTS_SETTINGS.pronunciationRules);

  // Per-book TTS overrides (null = inherit global)
  const [bookPrefs, setBookPrefs] = useState<BookTtsPreferences>(
    DEFAULT_BOOK_TTS_PREFERENCES
  );
  const [bookOverrideMode, setBookOverrideMode] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  const [chapter, setChapter] = useState<ChapterData | null>(null);
  const [chapterReloadNonce, setChapterReloadNonce] = useState(0);
  const [chunkIndex, setChunkIndex] = useState(0);
  const [scrubChunkIndex, setScrubChunkIndex] = useState<number | null>(null);
  const [loadingChapter, setLoadingChapter] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // WordBoundary karaoke state
  const [activeTimings, setActiveTimings] = useState<TtsWordBoundary[]>([]);
  const [activeWordIndex, setActiveWordIndex] = useState(-1);
  const [activeVoiceBadge, setActiveVoiceBadge] = useState("");

  const [sleepMode, setSleepMode] = useState<SleepMode>("off");
  const [sleepMinutesLeft, setSleepMinutesLeft] = useState<number | null>(null);
  const [sleepChaptersLeft, setSleepChaptersLeft] = useState<number | null>(
    null
  );
  const [showControlsPopover, setShowControlsPopover] = useState(false);
  const [showQueueDrawer, setShowQueueDrawer] = useState(false);
  const [previewing, setPreviewing] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const previewSessionRef = useRef(0);
  const previewUsingSpeechRef = useRef(false);
  const queueActiveItemRef = useRef<HTMLButtonElement | null>(null);

  const prefetchCacheRef = useRef<Map<string, Promise<FetchedAudioResult>>>(
    new Map()
  );
  const objectUrlByKeyRef = useRef<Map<string, string>>(new Map());
  const silentWavUrlCacheRef = useRef<Map<number, string>>(new Map());
  const cacheGenerationRef = useRef(0);
  const chapterPrefetchRef = useRef<Map<string, Promise<ChapterData>>>(
    new Map()
  );
  const mountedRef = useRef(true);
  const playSessionRef = useRef(0);
  const pauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedChapterKeyRef = useRef<string | null>(null);
  const lastSettingsVersionRef = useRef(settingsVersion);
  const lastDialogueSplitRef = useRef<boolean | null>(null);
  const shouldAutoPlayOnChapterLoadRef = useRef(false);
  const shouldStartFromBeginningRef = useRef(false);
  const emptySkipCountRef = useRef(0);
  const consecutiveEmptyChunkCountRef = useRef(0);
  const chapterSpokeAnyChunkRef = useRef(false);
  const sleepDeadlineRef = useRef<number | null>(null);
  const sleepChaptersLeftRef = useRef<number | null>(null);
  const lastSyncedPageVersionRef = useRef(pageSyncVersion);
  const lastStartFromTsRef = useRef<number>(0);
  const pendingStartTextRef = useRef<string | null>(null);
  const pausedAtRef = useRef<number | null>(null);
  const preserveNoticeOnceRef = useRef(false);
  const activeAppliedRateRef = useRef(1);
  const isSilentBridgeRef = useRef(false);

  // Derived effective settings (per-book overrides layered over global settings)
  const hasBookOverrides =
    bookPrefs.voice !== null ||
    bookPrefs.rate !== null ||
    bookPrefs.pitch !== null ||
    bookPrefs.autoLanguageVoice !== null ||
    bookPrefs.dialogueVoiceEnabled !== null ||
    bookPrefs.dialogueVoice !== null;

  const globalActiveVoice =
    provider === "edge"
      ? edgeVoice
      : provider === "deepgram"
      ? deepgramVoice
      : openaiVoice;

  const effectiveActiveVoice = isVoiceCompatibleWithProvider(
    bookPrefs.voice,
    provider
  )
    ? bookPrefs.voice
    : globalActiveVoice;

  const effectiveRate = bookPrefs.rate ?? rate;
  const effectivePitch = bookPrefs.pitch ?? pitch;
  const effectiveAutoLanguageVoice =
    bookPrefs.autoLanguageVoice ?? autoLanguageVoice;
  const effectiveDialogueVoiceEnabled =
    bookPrefs.dialogueVoiceEnabled ?? dialogueVoiceEnabled;
  const effectiveDialogueVoice = bookPrefs.dialogueVoice || dialogueVoice;
  // Dialogue dual-voice splitting is Edge-only; avoid fragmenting paragraphs on other providers
  const isEdgeDialogueActive =
    provider === "edge" && effectiveDialogueVoiceEnabled;

  // Refs for callback props & non-restart playback settings (prevents parent re-renders
  // or toggling sleep/pause/fallback/volume/speed from tearing down or restarting active audio)
  const getVisiblePageAnchorRef = useRef(getVisiblePageAnchor);
  getVisiblePageAnchorRef.current = getVisiblePageAnchor;
  const onSentenceChangeRef = useRef(onSentenceChange);
  onSentenceChangeRef.current = onSentenceChange;
  const onActiveSentenceChangeRef = useRef(onActiveSentenceChange);
  onActiveSentenceChangeRef.current = onActiveSentenceChange;
  const onAdvanceChapterRef = useRef(onAdvanceChapter);
  onAdvanceChapterRef.current = onAdvanceChapter;

  const providerRef = useRef(provider);
  providerRef.current = provider;
  const effectiveRateRef = useRef(effectiveRate);
  effectiveRateRef.current = effectiveRate;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const sleepModeRef = useRef(sleepMode);
  sleepModeRef.current = sleepMode;
  const sleepFadeOutSecRef = useRef(sleepFadeOutSec);
  sleepFadeOutSecRef.current = sleepFadeOutSec;
  const sentencePauseMsRef = useRef(sentencePauseMs);
  sentencePauseMsRef.current = sentencePauseMs;
  const semanticPausesRef = useRef(semanticPauses);
  semanticPausesRef.current = semanticPauses;
  const resumeBacktrackRef = useRef(resumeBacktrack);
  resumeBacktrackRef.current = resumeBacktrack;
  const fallbackToBrowserRef = useRef(fallbackToBrowser);
  fallbackToBrowserRef.current = fallbackToBrowser;
  const cleanTextForSpeechRef = useRef(cleanTextForSpeech);
  cleanTextForSpeechRef.current = cleanTextForSpeech;
  const pronunciationRulesRef = useRef(pronunciationRules);
  pronunciationRulesRef.current = pronunciationRules;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const chapterRef = useRef(chapter);
  chapterRef.current = chapter;
  const chunkIndexRef = useRef(chunkIndex);
  chunkIndexRef.current = chunkIndex;
  const isEdgeDialogueActiveRef = useRef(isEdgeDialogueActive);
  isEdgeDialogueActiveRef.current = isEdgeDialogueActive;

  const rulesSignature = useMemo(
    () =>
      JSON.stringify({
        clean: cleanTextForSpeech,
        rules: pronunciationRules
          .filter((r) => r.enabled)
          .map((r) => [r.pattern, r.replacement, r.isRegex]),
      }),
    [cleanTextForSpeech, pronunciationRules]
  );

  const resolveChunkVoice = useCallback(
    (
      text: string,
      meta?: TtsChunkMeta | null
    ): { voice: string; badge: string } => {
      if (provider === "edge") {
        return resolveVoiceForChunk({
          text,
          kind: meta?.kind,
          narratorVoice: effectiveActiveVoice,
          autoLanguageVoice: effectiveAutoLanguageVoice,
          autoEnglishVoice,
          autoJapaneseVoice,
          dialogueVoiceEnabled: effectiveDialogueVoiceEnabled,
          dialogueVoice: effectiveDialogueVoice,
        });
      }
      return {
        voice: effectiveActiveVoice,
        badge: meta?.kind === "heading" ? "标题" : "",
      };
    },
    [
      provider,
      effectiveActiveVoice,
      effectiveAutoLanguageVoice,
      autoEnglishVoice,
      autoJapaneseVoice,
      effectiveDialogueVoiceEnabled,
      effectiveDialogueVoice,
    ]
  );

  const getCurrentOutputVolume = useCallback(() => {
    const base = Math.max(0, Math.min(1, volumeRef.current));
    const deadline = sleepDeadlineRef.current;
    const fadeMs = Math.max(0, sleepFadeOutSecRef.current) * 1000;
    if (deadline && fadeMs > 0) {
      const rem = deadline - Date.now();
      if (rem <= 0) return 0;
      if (rem < fadeMs) {
        return Math.max(0, Math.min(1, base * (rem / fadeMs)));
      }
    }
    return base;
  }, []);

  const getSilentWavUrl = useCallback((pauseMs: number): string => {
    const bucketMs = Math.max(50, Math.min(1200, Math.round(pauseMs / 50) * 50));
    const cached = silentWavUrlCacheRef.current.get(bucketMs);
    if (cached) return cached;
    const bytes = buildSilentWavBytes(bucketMs);
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(bytes)], { type: "audio/wav" })
    );
    silentWavUrlCacheRef.current.set(bucketMs, url);
    return url;
  }, []);

  const revokeSilentWavUrls = useCallback(() => {
    for (const url of silentWavUrlCacheRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    silentWavUrlCacheRef.current.clear();
  }, []);

  // Apply live volume change to active HTMLAudioElement without restarting playback
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = getCurrentOutputVolume();
    }
    if (previewAudioRef.current) {
      previewAudioRef.current.volume = Math.max(0, Math.min(1, volume));
    }
  }, [volume, getCurrentOutputVolume]);

  // Apply live speed change seamlessly to active cloud HTMLAudioElement without restarting or re-fetching
  useEffect(() => {
    if (provider === "browser") return;
    const audio = audioRef.current;
    if (!audio || isSilentBridgeRef.current) return;
    const applied = activeAppliedRateRef.current || 1;
    const playbackRate = Math.max(0.5, Math.min(2.5, effectiveRate / applied));
    setAudioPreservesPitch(audio, true);
    audio.defaultPlaybackRate = playbackRate;
    audio.playbackRate = playbackRate;
  }, [effectiveRate, provider]);

  // Load saved global TTS settings + per-book TTS preferences when opened or SettingsModal closes
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setSettingsLoaded(false);
    Promise.all([
      fetch("/api/settings", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({})),
      fetch(`/api/books/${bookId}/tts-prefs`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({})),
    ])
      .then(
        ([settingsData, prefsData]: [
          { tts?: TtsSettingsPublic },
          { prefs?: BookTtsPreferences },
        ]) => {
          if (cancelled) return;
          if (settingsData.tts) {
            const t = settingsData.tts;
            setProvider(t.provider);
            setEdgeVoice(t.edgeVoice);
            setOpenaiVoice(t.openaiVoice);
            setDeepgramVoice(t.deepgramVoice);
            setRate(t.rate);
            setPitch(t.pitch ?? DEFAULT_TTS_SETTINGS.pitch);
            setDraftPitch(null);
            setVolume(t.volume ?? DEFAULT_TTS_SETTINGS.volume);
            setSentencePauseMs(
              t.sentencePauseMs ?? DEFAULT_TTS_SETTINGS.sentencePauseMs
            );
            setFallbackToBrowser(
              t.fallbackToBrowser ?? DEFAULT_TTS_SETTINGS.fallbackToBrowser
            );
            setCleanTextForSpeech(
              t.cleanTextForSpeech ?? DEFAULT_TTS_SETTINGS.cleanTextForSpeech
            );
            setResumeBacktrack(
              t.resumeBacktrack ?? DEFAULT_TTS_SETTINGS.resumeBacktrack
            );
            setSleepFadeOutSec(
              t.sleepFadeOutSec ?? DEFAULT_TTS_SETTINGS.sleepFadeOutSec
            );
            setSemanticPauses(
              t.semanticPauses ?? DEFAULT_TTS_SETTINGS.semanticPauses
            );
            setAutoLanguageVoice(
              t.autoLanguageVoice ?? DEFAULT_TTS_SETTINGS.autoLanguageVoice
            );
            setAutoEnglishVoice(
              t.autoEnglishVoice ?? DEFAULT_TTS_SETTINGS.autoEnglishVoice
            );
            setAutoJapaneseVoice(
              t.autoJapaneseVoice ?? DEFAULT_TTS_SETTINGS.autoJapaneseVoice
            );
            setDialogueVoiceEnabled(
              t.dialogueVoiceEnabled ??
                DEFAULT_TTS_SETTINGS.dialogueVoiceEnabled
            );
            setDialogueVoice(
              t.dialogueVoice ?? DEFAULT_TTS_SETTINGS.dialogueVoice
            );
            setPronunciationRules(
              Array.isArray(t.pronunciationRules)
                ? t.pronunciationRules
                : DEFAULT_TTS_SETTINGS.pronunciationRules
            );
          }
          const loadedPrefs: BookTtsPreferences = prefsData.prefs
            ? { ...DEFAULT_BOOK_TTS_PREFERENCES, ...prefsData.prefs }
            : { ...DEFAULT_BOOK_TTS_PREFERENCES };
          setBookPrefs(loadedPrefs);
          const anyOverride =
            loadedPrefs.voice !== null ||
            loadedPrefs.rate !== null ||
            loadedPrefs.pitch !== null ||
            loadedPrefs.autoLanguageVoice !== null ||
            loadedPrefs.dialogueVoiceEnabled !== null ||
            loadedPrefs.dialogueVoice !== null;
          setBookOverrideMode(anyOverride);
        }
      )
      .finally(() => {
        if (!cancelled) setSettingsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open, bookId, settingsVersion]);

  const stopPreview = useCallback(() => {
    previewSessionRef.current += 1;
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current.removeAttribute("src");
      previewAudioRef.current.load();
    }
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    if (
      previewUsingSpeechRef.current &&
      typeof window !== "undefined" &&
      "speechSynthesis" in window
    ) {
      window.speechSynthesis.cancel();
    }
    previewUsingSpeechRef.current = false;
    setPreviewing(false);
  }, []);

  const clearPauseTimer = useCallback(() => {
    if (pauseTimerRef.current) {
      clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
  }, []);

  const clearAudioCache = useCallback((preserveActive = false) => {
    cacheGenerationRef.current += 1;
    const activeSrc = preserveActive ? audioRef.current?.src || "" : "";
    const preserved = new Map<string, string>();
    prefetchCacheRef.current.clear();
    for (const [k, url] of objectUrlByKeyRef.current.entries()) {
      if (activeSrc && url === activeSrc) {
        preserved.set(k, url);
      } else {
        URL.revokeObjectURL(url);
      }
    }
    objectUrlByKeyRef.current = preserved;
  }, []);

  const evictAudioKey = useCallback((key: string) => {
    prefetchCacheRef.current.delete(key);
    const oldUrl = objectUrlByKeyRef.current.get(key);
    if (oldUrl) {
      URL.revokeObjectURL(oldUrl);
      objectUrlByKeyRef.current.delete(key);
    }
  }, []);

  const resetMediaSession = useCallback(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    try {
      navigator.mediaSession.playbackState = "none";
      navigator.mediaSession.setActionHandler("play", null);
      navigator.mediaSession.setActionHandler("pause", null);
      navigator.mediaSession.setActionHandler("previoustrack", null);
      navigator.mediaSession.setActionHandler("nexttrack", null);
      navigator.mediaSession.setActionHandler("seekbackward", null);
      navigator.mediaSession.setActionHandler("seekforward", null);
    } catch {
      // ignore unsupported MediaSession handlers
    }
  }, []);

  const stopPlayback = useCallback(
    (recordPauseTimestamp = true) => {
      if (recordPauseTimestamp && playingRef.current) {
        pausedAtRef.current = Date.now();
      } else if (!recordPauseTimestamp) {
        pausedAtRef.current = null;
      }
      playSessionRef.current += 1;
      isSilentBridgeRef.current = false;
      clearPauseTimer();
      if (audioRef.current) {
        audioRef.current.onended = null;
        audioRef.current.onerror = null;
        audioRef.current.onloadedmetadata = null;
        audioRef.current.pause();
        audioRef.current.removeAttribute("src");
        audioRef.current.load();
        audioRef.current.volume = Math.max(0, Math.min(1, volumeRef.current));
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      setActiveTimings([]);
      setActiveWordIndex(-1);
      setPlaying(false);
      setLoadingAudio(false);
    },
    [clearPauseTimer]
  );

  // Clear cached audio & reload chapter chunks when settings (e.g. textFilterRules, codeBlockMode) change
  useEffect(() => {
    if (!open) return;
    if (settingsVersion !== lastSettingsVersionRef.current) {
      lastSettingsVersionRef.current = settingsVersion;
      clearAudioCache(true);
      chapterPrefetchRef.current.clear();
      if (loadedChapterKeyRef.current !== null) {
        loadedChapterKeyRef.current = null;
        setChapterReloadNonce((n) => n + 1);
      }
    }
  }, [open, settingsVersion, clearAudioCache]);

  // Reload chapter chunks if Edge dialogue splitting mode toggles while open
  useEffect(() => {
    if (!open || !settingsLoaded) return;
    if (lastDialogueSplitRef.current === null) {
      lastDialogueSplitRef.current = isEdgeDialogueActive;
      return;
    }
    if (lastDialogueSplitRef.current !== isEdgeDialogueActive) {
      lastDialogueSplitRef.current = isEdgeDialogueActive;
      chapterPrefetchRef.current.clear();
      if (loadedChapterKeyRef.current !== null) {
        loadedChapterKeyRef.current = null;
        setChapterReloadNonce((n) => n + 1);
      }
    }
  }, [open, settingsLoaded, isEdgeDialogueActive]);

  // Clear audio cache if local pronunciation/clean rules change
  useEffect(() => {
    if (!open) return;
    clearAudioCache(true);
  }, [open, rulesSignature, clearAudioCache]);

  // Notify reader of active sentence highlight (and clear when paused/closed)
  useEffect(() => {
    if (!open || !playing || !chapter || chapter.chunks.length === 0) {
      onActiveSentenceChangeRef.current?.(
        null,
        chunkIndex,
        chapter?.chunks.length ?? 0
      );
      return;
    }
    const active = chapter.chunks[chunkIndex] || null;
    onActiveSentenceChangeRef.current?.(active, chunkIndex, chapter.chunks.length);
  }, [open, playing, chapter, chunkIndex]);

  // Track WordBoundary karaoke word index via requestAnimationFrame while playing
  useEffect(() => {
    if (!open || !playing || activeTimings.length === 0 || scrubChunkIndex !== null) {
      setActiveWordIndex(-1);
      return;
    }
    let rafId = 0;
    let lastWordIdx = -1;

    const tick = () => {
      const audio = audioRef.current;
      if (audio && !audio.paused && !isSilentBridgeRef.current) {
        const posMs = audio.currentTime * 1000;
        let idx = -1;
        for (let i = 0; i < activeTimings.length; i++) {
          if (activeTimings[i].offsetMs <= posMs + 35) {
            idx = i;
          } else {
            break;
          }
        }
        if (idx !== lastWordIdx) {
          lastWordIdx = idx;
          setActiveWordIndex(idx);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [open, playing, activeTimings, scrubChunkIndex]);

  // Scroll active sentence into view whenever queue drawer opens or chunk advances
  useEffect(() => {
    if (showQueueDrawer && queueActiveItemRef.current) {
      queueActiveItemRef.current.scrollIntoView({
        block: "nearest",
        behavior: "smooth",
      });
    }
  }, [showQueueDrawer, chunkIndex]);

  // Reset state whenever player transitions to closed (isolated from callback prop changes)
  useEffect(() => {
    if (open) return;
    stopPlayback(false);
    stopPreview();
    clearAudioCache(false);
    revokeSilentWavUrls();
    chapterPrefetchRef.current.clear();
    resetMediaSession();
    loadedChapterKeyRef.current = null;
    lastDialogueSplitRef.current = null;
    shouldAutoPlayOnChapterLoadRef.current = false;
    shouldStartFromBeginningRef.current = false;
    emptySkipCountRef.current = 0;
    consecutiveEmptyChunkCountRef.current = 0;
    chapterSpokeAnyChunkRef.current = false;
    pendingStartTextRef.current = null;
    pausedAtRef.current = null;
    preserveNoticeOnceRef.current = false;
    setSettingsLoaded(false);
    setSleepMode("off");
    setSleepMinutesLeft(null);
    setSleepChaptersLeft(null);
    sleepDeadlineRef.current = null;
    sleepChaptersLeftRef.current = null;
    setShowControlsPopover(false);
    setShowQueueDrawer(false);
    setScrubChunkIndex(null);
    setDraftPitch(null);
    setNotice("");
    setActiveVoiceBadge("");
    onActiveSentenceChangeRef.current?.(null, 0, 0);
  }, [
    open,
    stopPlayback,
    stopPreview,
    clearAudioCache,
    revokeSilentWavUrls,
    resetMediaSession,
  ]);

  // Unmount-only teardown (never fires on parent re-renders while open)
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopPlayback(false);
      stopPreview();
      clearAudioCache(false);
      revokeSilentWavUrls();
      chapterPrefetchRef.current.clear();
      resetMediaSession();
      onActiveSentenceChangeRef.current?.(null, 0, 0);
    };
  }, [
    stopPlayback,
    stopPreview,
    clearAudioCache,
    revokeSilentWavUrls,
    resetMediaSession,
  ]);

  // Sleep timer tick (minutes with smooth fade-out, or chapter countdown)
  useEffect(() => {
    if (!open || sleepMode === "off") {
      sleepDeadlineRef.current = null;
      sleepChaptersLeftRef.current = null;
      setSleepMinutesLeft(null);
      setSleepChaptersLeft(null);
      if (audioRef.current) {
        audioRef.current.volume = Math.max(0, Math.min(1, volumeRef.current));
      }
      return;
    }
    if (sleepMode === "chapter" || sleepMode === "3chapters") {
      sleepDeadlineRef.current = null;
      setSleepMinutesLeft(null);
      const count = sleepMode === "3chapters" ? 3 : 1;
      sleepChaptersLeftRef.current = count;
      setSleepChaptersLeft(count);
      if (audioRef.current) {
        audioRef.current.volume = Math.max(0, Math.min(1, volumeRef.current));
      }
      return;
    }
    sleepChaptersLeftRef.current = null;
    setSleepChaptersLeft(null);
    const mins = Number(sleepMode);
    sleepDeadlineRef.current = Date.now() + mins * 60_000;
    setSleepMinutesLeft(mins);

    const timer = setInterval(() => {
      if (!sleepDeadlineRef.current) return;
      const remainingMs = sleepDeadlineRef.current - Date.now();
      if (remainingMs <= 0) {
        stopPlayback(false);
        sleepDeadlineRef.current = null;
        setSleepMode("off");
        setSleepMinutesLeft(null);
        setNotice("睡眠定时已到，已柔和停止听书");
        return;
      }

      setSleepMinutesLeft(Math.ceil(remainingMs / 60_000));
      const fadeMs = Math.max(0, sleepFadeOutSecRef.current) * 1000;
      if (
        fadeMs > 0 &&
        remainingMs <= fadeMs &&
        audioRef.current &&
        playingRef.current &&
        !isSilentBridgeRef.current
      ) {
        const factor = Math.max(0.02, remainingMs / fadeMs);
        audioRef.current.volume = Math.max(
          0,
          Math.min(1, volumeRef.current * factor)
        );
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [open, sleepMode, stopPlayback]);

  // Handle "从此听书" jump trigger from reader selection popover
  useEffect(() => {
    if (!open || !startFromText || !startFromText.text.trim()) return;
    if (startFromText.ts === lastStartFromTsRef.current) return;
    lastStartFromTsRef.current = startFromText.ts;
    pausedAtRef.current = null;

    const currentChapterKey = `${bookId}:${spineIndex}`;
    if (
      chapter &&
      loadedChapterKeyRef.current === currentChapterKey &&
      chapter.chunks.length > 0
    ) {
      const pageRatio = getVisiblePageAnchorRef.current?.().pageRatio ?? 0;
      const targetIdx = findBestChunkIndex(
        chapter.chunks,
        startFromText.text,
        pageRatio
      );
      setChunkIndex(targetIdx);
      setError("");
      setNotice("");
      setPlaying(true);
    } else {
      pendingStartTextRef.current = startFromText.text;
      shouldAutoPlayOnChapterLoadRef.current = true;
    }
  }, [open, bookId, startFromText, chapter, spineIndex]);

  const fetchChapterData = useCallback(
    (
      targetBookId: string,
      targetSpine: number,
      splitDialogue: boolean
    ): Promise<ChapterData> => {
      const key = `${targetBookId}:${targetSpine}:${splitDialogue ? 1 : 0}`;
      const existing = chapterPrefetchRef.current.get(key);
      if (existing) return existing;

      const promise = fetch(
        `/api/books/${targetBookId}/chapter?spineIndex=${targetSpine}&dialogue=${
          splitDialogue ? "1" : "0"
        }`,
        { cache: "no-store" }
      )
        .then(async (r) => {
          const data = await r.json();
          if (!r.ok) throw new Error(data.error || "无法加载章节文本");
          return data as ChapterData;
        })
        .catch((err) => {
          chapterPrefetchRef.current.delete(key);
          throw err;
        });

      chapterPrefetchRef.current.set(key, promise);
      if (chapterPrefetchRef.current.size > 6) {
        const oldest = chapterPrefetchRef.current.keys().next().value;
        if (oldest) chapterPrefetchRef.current.delete(oldest);
      }
      return promise;
    },
    []
  );

  // Fetch chapter sentences whenever bookId, spineIndex, or chapterReloadNonce changes while player is open
  useEffect(() => {
    if (!open || !settingsLoaded) return;
    const targetChapterKey = `${bookId}:${spineIndex}`;
    if (loadedChapterKeyRef.current === targetChapterKey && chapter) return;

    let cancelled = false;
    const wasPlaying = playingRef.current;
    setLoadingChapter(true);
    setError("");
    setNotice("");
    pausedAtRef.current = null;
    stopPlayback(false);
    clearAudioCache(false);

    fetchChapterData(bookId, spineIndex, isEdgeDialogueActiveRef.current)
      .then((data) => {
        if (cancelled) return;
        loadedChapterKeyRef.current = targetChapterKey;
        setChapter(data);
        lastSyncedPageVersionRef.current = pageSyncVersion;
        consecutiveEmptyChunkCountRef.current = 0;
        chapterSpokeAnyChunkRef.current = false;

        const pendingText = pendingStartTextRef.current;
        pendingStartTextRef.current = null;
        const startFromZero = shouldStartFromBeginningRef.current;
        shouldStartFromBeginningRef.current = false;

        let initialIdx = 0;
        if (pendingText && data.chunks.length > 0) {
          const pageRatio = getVisiblePageAnchorRef.current?.().pageRatio ?? 0;
          initialIdx = findBestChunkIndex(data.chunks, pendingText, pageRatio);
        } else if (
          !startFromZero &&
          data.chunks.length > 0 &&
          getVisiblePageAnchorRef.current
        ) {
          const { visibleText, pageRatio } = getVisiblePageAnchorRef.current();
          initialIdx = findBestChunkIndex(data.chunks, visibleText, pageRatio);
        }
        setChunkIndex(initialIdx);
        setScrubChunkIndex(null);
        setLoadingChapter(false);

        const wantAutoPlay =
          shouldAutoPlayOnChapterLoadRef.current || wasPlaying;
        if (data.chunks.length > 0) {
          if (wantAutoPlay) {
            shouldAutoPlayOnChapterLoadRef.current = false;
            setPlaying(true);
          }
        } else if (wantAutoPlay) {
          if (
            data.nextHref &&
            data.nextSpineIndex !== null &&
            emptySkipCountRef.current < 10
          ) {
            emptySkipCountRef.current += 1;
            shouldAutoPlayOnChapterLoadRef.current = true;
            shouldStartFromBeginningRef.current = true;
            onAdvanceChapterRef.current(data.nextHref, data.nextSpineIndex);
          } else {
            shouldAutoPlayOnChapterLoadRef.current = false;
            emptySkipCountRef.current = 0;
            setError("当前页面无可朗读文本（可能为纯图片或扫描版页面）");
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "加载章节文本失败");
        setLoadingChapter(false);
        shouldAutoPlayOnChapterLoadRef.current = false;
        shouldStartFromBeginningRef.current = false;
        pendingStartTextRef.current = null;
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settingsLoaded, bookId, spineIndex, chapterReloadNonce]);

  // Re-align TTS chunk index when the user manually turns pages within the same chapter
  useEffect(() => {
    if (!open || !chapter || chapter.chunks.length === 0) return;
    if (loadedChapterKeyRef.current !== `${bookId}:${spineIndex}`) return;
    if (lastSyncedPageVersionRef.current === pageSyncVersion) return;
    lastSyncedPageVersionRef.current = pageSyncVersion;
    pausedAtRef.current = null;

    if (!getVisiblePageAnchorRef.current) return;
    const { visibleText, pageRatio } = getVisiblePageAnchorRef.current();
    const matchedIdx = findBestChunkIndex(chapter.chunks, visibleText, pageRatio);
    setChunkIndex((prev) => (prev === matchedIdx ? prev : matchedIdx));
  }, [open, bookId, chapter, spineIndex, pageSyncVersion]);

  const fetchAudioUrl = useCallback(
    (
      text: string,
      p: TtsProvider,
      voice: string,
      pitchHz: number
    ): Promise<FetchedAudioResult> => {
      // Cloud audio is synthesized & cached at canonical 1.0x (clientRateControl: true)
      // so speed changes apply instantaneously via playbackRate without re-fetching.
      const key = `${p}|${voice}|${pitchHz}|${rulesSignature}|${text}`;
      const existing = prefetchCacheRef.current.get(key);
      if (existing) {
        prefetchCacheRef.current.delete(key);
        prefetchCacheRef.current.set(key, existing);
        return existing;
      }

      const evictIfNeeded = () => {
        while (prefetchCacheRef.current.size >= MAX_PREFETCH_ENTRIES) {
          const oldestKey = prefetchCacheRef.current.keys().next().value;
          if (!oldestKey) break;
          const oldUrl = objectUrlByKeyRef.current.get(oldestKey);
          if (oldUrl && audioRef.current?.src === oldUrl) {
            const currentPromise = prefetchCacheRef.current.get(oldestKey)!;
            prefetchCacheRef.current.delete(oldestKey);
            prefetchCacheRef.current.set(oldestKey, currentPromise);
            if (prefetchCacheRef.current.size === 1) break;
            continue;
          }
          prefetchCacheRef.current.delete(oldestKey);
          if (oldUrl) {
            URL.revokeObjectURL(oldUrl);
            objectUrlByKeyRef.current.delete(oldestKey);
          }
        }
      };

      evictIfNeeded();
      const generation = cacheGenerationRef.current;

      const promise = fetch("/api/tts/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          provider: p,
          voice,
          rate: 1.0,
          clientRateControl: true,
          pitch: pitchHz,
          cleanTextForSpeech: cleanTextForSpeechRef.current,
          pronunciationRules: pronunciationRulesRef.current,
        }),
      })
        .then(async (res) => {
          if (res.status === 204 || res.headers.get("X-TTS-Empty") === "1") {
            return {
              url: null,
              appliedRate: 1,
              timings: [],
              empty: true,
              cacheKey: key,
            };
          }
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            throw new Error(data.error || `语音合成失败 (${res.status})`);
          }
          const headerRate = Number(res.headers.get("X-TTS-Audio-Rate"));
          const appliedRate =
            Number.isFinite(headerRate) && headerRate > 0 ? headerRate : 1;
          const timings = decodeTimingsHeader(res.headers.get("X-TTS-Timings"));
          const blob = await res.blob();
          // Guard against cache invalidation / unmount while fetch was in flight
          if (!mountedRef.current || cacheGenerationRef.current !== generation) {
            return {
              url: null,
              appliedRate,
              timings: [],
              empty: false,
              cacheKey: key,
            };
          }
          const url = URL.createObjectURL(blob);
          objectUrlByKeyRef.current.set(key, url);
          return { url, appliedRate, timings, cacheKey: key };
        })
        .catch((err) => {
          if (cacheGenerationRef.current === generation) {
            prefetchCacheRef.current.delete(key);
            const oldUrl = objectUrlByKeyRef.current.get(key);
            if (oldUrl) {
              URL.revokeObjectURL(oldUrl);
              objectUrlByKeyRef.current.delete(key);
            }
          }
          throw err;
        });

      prefetchCacheRef.current.set(key, promise);
      return promise;
    },
    [rulesSignature]
  );

  const handleChunkFinished = useCallback(
    (session: number, immediate = false) => {
      const chap = chapterRef.current;
      const curIdx = chunkIndexRef.current;
      if (playSessionRef.current !== session || !chap) return;

      const advance = () => {
        if (playSessionRef.current !== session) return;
        if (curIdx + 1 < chap.chunks.length) {
          setChunkIndex((idx) => idx + 1);
          return;
        }
        const spokeInChapter = chapterSpokeAnyChunkRef.current;
        if (spokeInChapter) {
          emptySkipCountRef.current = 0;
          const mode = sleepModeRef.current;
          if (mode === "chapter" || mode === "3chapters") {
            const left = (sleepChaptersLeftRef.current ?? 1) - 1;
            if (left <= 0) {
              stopPlayback(false);
              setSleepMode("off");
              setSleepChaptersLeft(null);
              sleepChaptersLeftRef.current = null;
              setNotice("定时章节已播完，已暂停听书");
              return;
            }
            sleepChaptersLeftRef.current = left;
            setSleepChaptersLeft(left);
          }
        } else {
          emptySkipCountRef.current += 1;
          if (emptySkipCountRef.current >= 10) {
            stopPlayback(false);
            emptySkipCountRef.current = 0;
            setError("连续多章无可朗读正文，已停止听书");
            return;
          }
        }

        if (chap.nextHref && chap.nextSpineIndex !== null) {
          shouldAutoPlayOnChapterLoadRef.current = true;
          shouldStartFromBeginningRef.current = true;
          onAdvanceChapterRef.current(chap.nextHref, chap.nextSpineIndex);
        } else {
          stopPlayback(false);
        }
      };

      const pauseMs = computeSemanticPauseMs(
        sentencePauseMsRef.current,
        chap.chunkItems?.[curIdx],
        semanticPausesRef.current
      );

      if (!immediate && pauseMs >= 40 && curIdx + 1 < chap.chunks.length) {
        // Use a tiny silent WAV on the same <audio> element so iOS/Android lock-screen
        // audio session stays continuously active instead of suffering setTimeout suspension.
        if (providerRef.current !== "browser" && audioRef.current) {
          const audio = audioRef.current;
          const silentUrl = getSilentWavUrl(pauseMs);
          let settled = false;
          const finishBridge = (fallbackDelay: boolean) => {
            if (settled || playSessionRef.current !== session) return;
            settled = true;
            isSilentBridgeRef.current = false;
            audio.onended = null;
            audio.onerror = null;
            audio.onloadedmetadata = null;
            if (fallbackDelay) {
              clearPauseTimer();
              pauseTimerRef.current = setTimeout(() => {
                pauseTimerRef.current = null;
                advance();
              }, pauseMs);
            } else {
              advance();
            }
          };

          isSilentBridgeRef.current = true;
          setActiveWordIndex(-1);
          audio.onloadedmetadata = null;
          audio.defaultPlaybackRate = 1;
          audio.playbackRate = 1;
          audio.src = silentUrl;
          audio.onended = () => finishBridge(false);
          audio.onerror = () => finishBridge(false);
          audio.play().catch(() => finishBridge(true));
          return;
        }

        clearPauseTimer();
        pauseTimerRef.current = setTimeout(() => {
          pauseTimerRef.current = null;
          advance();
        }, pauseMs);
      } else {
        advance();
      }
    },
    [clearPauseTimer, getSilentWavUrl, stopPlayback]
  );

  const speakWithBrowser = useCallback(
    (
      rawText: string,
      session: number,
      speed: number,
      pitchHz: number,
      isFallback = false
    ) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        setError("当前浏览器不支持原生 Web Speech API");
        setPlaying(false);
        return;
      }

      const spoken = preprocessTextForSpeech(rawText, {
        cleanTextForSpeech: cleanTextForSpeechRef.current,
        pronunciationRules: pronunciationRulesRef.current,
      });
      if (!spoken) {
        consecutiveEmptyChunkCountRef.current += 1;
        if (consecutiveEmptyChunkCountRef.current >= 25) {
          setError("连续多句无可朗读内容，已停止");
          setPlaying(false);
          return;
        }
        handleChunkFinished(session, true);
        return;
      }

      consecutiveEmptyChunkCountRef.current = 0;
      chapterSpokeAnyChunkRef.current = true;
      setActiveTimings([]);
      setActiveWordIndex(-1);
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(spoken);
      utterance.rate = speed;
      utterance.pitch = formatBrowserPitch(pitchHz);
      utterance.volume = getCurrentOutputVolume();
      const detectedLang = detectSentenceLanguage(spoken);
      const targetLang =
        detectedLang === "ja"
          ? "ja-JP"
          : detectedLang === "en"
          ? "en-US"
          : "zh-CN";
      utterance.lang = targetLang;
      const langPrefix = detectedLang;
      const voices = window.speechSynthesis.getVoices();
      const matched = voices.find((v) =>
        v.lang.toLowerCase().startsWith(langPrefix)
      );
      if (matched) utterance.voice = matched;

      if (isFallback) {
        setNotice("云端语音暂不可用，已自动降级为浏览器语音");
      }

      utterance.onend = () => {
        if (playSessionRef.current !== session) return;
        handleChunkFinished(session, false);
      };
      utterance.onerror = (e) => {
        if (playSessionRef.current !== session) return;
        if (e.error !== "interrupted" && e.error !== "canceled") {
          setError(`浏览器朗读失败: ${e.error}`);
          setPlaying(false);
        }
      };

      window.speechSynthesis.speak(utterance);
    },
    [getCurrentOutputVolume, handleChunkFinished]
  );

  // Only restart core playback on speed change when using Web Speech API (browser)
  const browserRateKey = provider === "browser" ? effectiveRate : 0;

  // Core playback effect: only re-runs on genuine playback/voice/sentence changes
  // (never restarts on cloud speed changes, volume changes, or sleep timer toggles)
  useEffect(() => {
    if (
      !open ||
      !settingsLoaded ||
      !playing ||
      !chapter ||
      chapter.chunks.length === 0
    ) {
      return;
    }
    const text = chapter.chunks[chunkIndex];
    if (!text) return;

    stopPreview();
    clearPauseTimer();
    isSilentBridgeRef.current = false;
    const session = ++playSessionRef.current;

    // Immediately halt any previously playing audio or browser speech so fast skips,
    // scrubs, or provider switches never produce overlapping voices while fetching.
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.onloadedmetadata = null;
      audioRef.current.pause();
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    setError("");
    setActiveTimings([]);
    setActiveWordIndex(-1);
    onSentenceChangeRef.current?.(text, chunkIndex, chapter.chunks.length);

    const chunkMeta = chapter.chunkItems?.[chunkIndex] ?? null;
    const resolvedCurrent = resolveChunkVoice(text, chunkMeta);
    setActiveVoiceBadge(resolvedCurrent.badge);

    if (provider === "browser") {
      if (preserveNoticeOnceRef.current) {
        preserveNoticeOnceRef.current = false;
      } else {
        setNotice("");
      }
      speakWithBrowser(
        text,
        session,
        effectiveRateRef.current,
        effectivePitch,
        false
      );
      return;
    }

    setLoadingAudio(true);

    // Prefetch next 2 chunks in current chapter with per-chunk voice resolution
    for (const offset of [1, 2]) {
      const nextText = chapter.chunks[chunkIndex + offset];
      if (nextText) {
        const nextResolved = resolveChunkVoice(
          nextText,
          chapter.chunkItems?.[chunkIndex + offset]
        );
        fetchAudioUrl(
          nextText,
          provider,
          nextResolved.voice,
          effectivePitch
        ).catch(() => {});
      }
    }

    // Cross-chapter prefetch when nearing the end of the current chapter
    if (
      chunkIndex >= Math.max(0, chapter.chunks.length - 3) &&
      chapter.nextSpineIndex !== null
    ) {
      fetchChapterData(
        bookId,
        chapter.nextSpineIndex,
        isEdgeDialogueActiveRef.current
      )
        .then((nextChap) => {
          const firstChunk = nextChap.chunks[0];
          if (firstChunk && playSessionRef.current === session) {
            const firstResolved = resolveChunkVoice(
              firstChunk,
              nextChap.chunkItems?.[0]
            );
            fetchAudioUrl(
              firstChunk,
              provider,
              firstResolved.voice,
              effectivePitch
            ).catch(() => {});
          }
        })
        .catch(() => {});
    }

    fetchAudioUrl(text, provider, resolvedCurrent.voice, effectivePitch)
      .then(({ url, appliedRate, timings, empty, cacheKey }) => {
        if (playSessionRef.current !== session) return;
        setLoadingAudio(false);
        if (preserveNoticeOnceRef.current) {
          preserveNoticeOnceRef.current = false;
        } else {
          setNotice("");
        }

        if (empty) {
          consecutiveEmptyChunkCountRef.current += 1;
          if (consecutiveEmptyChunkCountRef.current >= 25) {
            setError("连续多句无可朗读内容，已停止");
            setPlaying(false);
            return;
          }
          handleChunkFinished(session, true);
          return;
        }
        if (!url) return;

        consecutiveEmptyChunkCountRef.current = 0;
        chapterSpokeAnyChunkRef.current = true;
        activeAppliedRateRef.current = appliedRate > 0 ? appliedRate : 1;
        setActiveTimings(timings);
        setActiveWordIndex(-1);

        if (!audioRef.current) {
          audioRef.current = new Audio();
        }
        const audio = audioRef.current;
        const applyCurrentPlaybackRate = () => {
          if (playSessionRef.current !== session || isSilentBridgeRef.current) {
            return;
          }
          const applied = activeAppliedRateRef.current || 1;
          const nextRate = Math.max(
            0.5,
            Math.min(2.5, effectiveRateRef.current / applied)
          );
          setAudioPreservesPitch(audio, true);
          audio.defaultPlaybackRate = nextRate;
          audio.playbackRate = nextRate;
        };

        applyCurrentPlaybackRate();
        audio.volume = getCurrentOutputVolume();
        audio.src = url;
        applyCurrentPlaybackRate();
        // Re-apply after metadata loads & play resolves (fixes iOS Safari playbackRate reset on src switch)
        audio.onloadedmetadata = applyCurrentPlaybackRate;
        audio.onended = () => {
          if (playSessionRef.current !== session) return;
          handleChunkFinished(session, false);
        };
        audio.onerror = () => {
          if (playSessionRef.current !== session) return;
          evictAudioKey(cacheKey);
          if (
            fallbackToBrowserRef.current &&
            typeof window !== "undefined" &&
            "speechSynthesis" in window
          ) {
            speakWithBrowser(
              text,
              session,
              effectiveRateRef.current,
              effectivePitch,
              true
            );
          } else {
            setError("音频播放失败");
            setPlaying(false);
          }
        };
        audio
          .play()
          .then(applyCurrentPlaybackRate)
          .catch((err) => {
            if (playSessionRef.current !== session) return;
            setError(
              err instanceof Error
                ? `浏览器阻止自动播放，请点击播放按钮：${err.message}`
                : "请点击播放按钮开始听书"
            );
            setPlaying(false);
          });
      })
      .catch((err) => {
        if (playSessionRef.current !== session) return;
        setLoadingAudio(false);
        if (
          fallbackToBrowserRef.current &&
          typeof window !== "undefined" &&
          "speechSynthesis" in window
        ) {
          speakWithBrowser(
            text,
            session,
            effectiveRateRef.current,
            effectivePitch,
            true
          );
        } else {
          setError(err instanceof Error ? err.message : "语音合成失败");
          setPlaying(false);
        }
      });
  }, [
    open,
    settingsLoaded,
    playing,
    bookId,
    chapter,
    chunkIndex,
    provider,
    browserRateKey,
    effectivePitch,
    resolveChunkVoice,
    rulesSignature,
    stopPreview,
    clearPauseTimer,
    fetchAudioUrl,
    fetchChapterData,
    evictAudioKey,
    getCurrentOutputVolume,
    handleChunkFinished,
    speakWithBrowser,
  ]);

  const handleTogglePlay = useCallback(() => {
    if (playingRef.current) {
      stopPlayback(true);
    } else if (chapterRef.current && chapterRef.current.chunks.length === 0) {
      const chap = chapterRef.current;
      if (chap.nextHref && chap.nextSpineIndex !== null) {
        shouldAutoPlayOnChapterLoadRef.current = true;
        shouldStartFromBeginningRef.current = true;
        emptySkipCountRef.current = 1;
        onAdvanceChapterRef.current(chap.nextHref, chap.nextSpineIndex);
      } else {
        setError("当前页面无可朗读文本（可能为纯图片或扫描版页面）");
      }
    } else {
      stopPreview();
      const pausedAt = pausedAtRef.current;
      pausedAtRef.current = null;
      if (
        resumeBacktrackRef.current &&
        pausedAt !== null &&
        Date.now() - pausedAt >= RESUME_BACKTRACK_THRESHOLD_MS &&
        chunkIndexRef.current > 0
      ) {
        preserveNoticeOnceRef.current = true;
        setNotice("已自动回退 1 句衔接上下文");
        setChunkIndex((idx) => Math.max(0, idx - 1));
      }
      setPlaying(true);
    }
  }, [stopPlayback, stopPreview]);

  const handleSkipBack = useCallback(() => {
    pausedAtRef.current = null;
    const chap = chapterRef.current;
    if (!chap) return;
    if (chunkIndexRef.current > 0) {
      setChunkIndex((idx) => Math.max(0, idx - 1));
    } else if (chap.prevHref && chap.prevSpineIndex !== null) {
      if (playingRef.current) shouldAutoPlayOnChapterLoadRef.current = true;
      shouldStartFromBeginningRef.current = true;
      onAdvanceChapterRef.current(chap.prevHref, chap.prevSpineIndex);
    }
  }, []);

  const handleSkipForward = useCallback(() => {
    pausedAtRef.current = null;
    const chap = chapterRef.current;
    if (!chap) return;
    if (chunkIndexRef.current + 1 < chap.chunks.length) {
      setChunkIndex((idx) => idx + 1);
    } else if (chap.nextHref && chap.nextSpineIndex !== null) {
      if (playingRef.current) shouldAutoPlayOnChapterLoadRef.current = true;
      shouldStartFromBeginningRef.current = true;
      onAdvanceChapterRef.current(chap.nextHref, chap.nextSpineIndex);
    }
  }, []);

  // Mobile lock-screen & Bluetooth Media Session controls (aligned with UI transport buttons)
  useEffect(() => {
    if (
      !open ||
      typeof navigator === "undefined" ||
      !("mediaSession" in navigator)
    ) {
      return;
    }
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: chapter?.title || bookTitle,
        artist: bookAuthor || "墨笺阅读",
        album: bookTitle,
        artwork: hasCover
          ? [
              {
                src: `/api/books/${bookId}/cover`,
                sizes: "512x512",
                type: "image/jpeg",
              },
            ]
          : [],
      });
      navigator.mediaSession.playbackState = playing ? "playing" : "paused";

      navigator.mediaSession.setActionHandler("play", () => {
        if (!playingRef.current) handleTogglePlay();
      });
      navigator.mediaSession.setActionHandler("pause", () =>
        stopPlayback(true)
      );
      navigator.mediaSession.setActionHandler("previoustrack", () =>
        handleSkipBack()
      );
      navigator.mediaSession.setActionHandler("nexttrack", () =>
        handleSkipForward()
      );
      navigator.mediaSession.setActionHandler("seekbackward", () =>
        handleSkipBack()
      );
      navigator.mediaSession.setActionHandler("seekforward", () =>
        handleSkipForward()
      );
    } catch {
      // ignore unsupported MediaSession handlers
    }
  }, [
    open,
    playing,
    bookId,
    bookTitle,
    bookAuthor,
    hasCover,
    chapter?.title,
    handleTogglePlay,
    handleSkipBack,
    handleSkipForward,
    stopPlayback,
  ]);

  function persistTtsPatch(patch: Partial<TtsSettingsPublic>) {
    fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tts: patch }),
    }).catch(() => {});
  }

  function persistBookPrefsPatch(patch: Partial<BookTtsPreferences>) {
    setBookPrefs((prev) => ({ ...prev, ...patch }));
    fetch(`/api/books/${bookId}/tts-prefs`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }).catch(() => {});
  }

  function handleResetBookPrefs() {
    setBookOverrideMode(false);
    setDraftPitch(null);
    persistBookPrefsPatch({ ...DEFAULT_BOOK_TTS_PREFERENCES });
  }

  async function handlePreviewVoice() {
    if (previewing) {
      stopPreview();
      return;
    }
    stopPlayback(false);
    stopPreview();
    const previewSession = ++previewSessionRef.current;
    const previewPitch = draftPitch ?? effectivePitch;
    setPreviewing(true);
    setError("");

    if (provider === "browser") {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        setPreviewing(false);
        setError("当前浏览器不支持原生 Web Speech API");
        return;
      }
      previewUsingSpeechRef.current = true;
      const u = new SpeechSynthesisUtterance(PREVIEW_SAMPLE_TEXT);
      u.rate = effectiveRate;
      u.pitch = formatBrowserPitch(previewPitch);
      u.volume = Math.max(0, Math.min(1, volumeRef.current));
      u.lang = "zh-CN";
      u.onend = () => {
        if (previewSessionRef.current === previewSession) {
          previewUsingSpeechRef.current = false;
          setPreviewing(false);
        }
      };
      u.onerror = () => {
        if (previewSessionRef.current === previewSession) {
          previewUsingSpeechRef.current = false;
          setPreviewing(false);
        }
      };
      window.speechSynthesis.speak(u);
      return;
    }

    try {
      const res = await fetch("/api/tts/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: PREVIEW_SAMPLE_TEXT,
          provider,
          voice: effectiveActiveVoice,
          rate: effectiveRate,
          pitch: previewPitch,
          preview: true,
          cleanTextForSpeech: cleanTextForSpeechRef.current,
          pronunciationRules: pronunciationRulesRef.current,
        }),
      });
      if (previewSessionRef.current !== previewSession) return;
      if (res.status === 204 || res.headers.get("X-TTS-Empty") === "1") {
        stopPreview();
        return;
      }
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || `试听失败 (${res.status})`);
      }
      const headerRate = Number(res.headers.get("X-TTS-Audio-Rate"));
      const appliedRate =
        Number.isFinite(headerRate) && headerRate > 0
          ? headerRate
          : effectiveRate;
      const blob = await res.blob();
      if (previewSessionRef.current !== previewSession) return;
      const url = URL.createObjectURL(blob);
      previewUrlRef.current = url;
      if (!previewAudioRef.current) {
        previewAudioRef.current = new Audio();
      }
      const audio = previewAudioRef.current;
      const playbackRate =
        appliedRate > 0
          ? Math.max(0.5, Math.min(2.5, effectiveRate / appliedRate))
          : 1;
      setAudioPreservesPitch(audio, true);
      audio.defaultPlaybackRate = playbackRate;
      audio.volume = Math.max(0, Math.min(1, volumeRef.current));
      audio.src = url;
      audio.playbackRate = playbackRate;
      audio.onended = () => {
        if (previewSessionRef.current === previewSession) stopPreview();
      };
      audio.onerror = () => {
        if (previewSessionRef.current === previewSession) stopPreview();
      };
      await audio.play();
    } catch (err) {
      if (previewSessionRef.current !== previewSession) return;
      stopPreview();
      setError(err instanceof Error ? err.message : "音色试听失败");
    }
  }

  function handleCycleSpeed() {
    const idx = SPEED_OPTIONS.findIndex(
      (s) => Math.abs(s - effectiveRate) < 0.05
    );
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    if (bookOverrideMode) {
      persistBookPrefsPatch({ rate: next });
    } else {
      if (bookPrefs.rate !== null) {
        persistBookPrefsPatch({ rate: null });
      }
      setRate(next);
      persistTtsPatch({ rate: next });
    }
  }

  function handleCycleSleep() {
    const order: SleepMode[] = [
      "off",
      "15",
      "30",
      "45",
      "60",
      "chapter",
      "3chapters",
    ];
    const next = order[(order.indexOf(sleepMode) + 1) % order.length];
    setSleepMode(next);
  }

  function commitPitch(nextPitch: number) {
    setDraftPitch(null);
    if (nextPitch !== effectivePitch) {
      if (bookOverrideMode) {
        persistBookPrefsPatch({ pitch: nextPitch });
      } else {
        if (bookPrefs.pitch !== null) {
          persistBookPrefsPatch({ pitch: null });
        }
        setPitch(nextPitch);
        persistTtsPatch({ pitch: nextPitch });
      }
    }
  }

  function commitScrubChunk() {
    if (scrubChunkIndex === null) return;
    const nextIdx = scrubChunkIndex;
    setScrubChunkIndex(null);
    pausedAtRef.current = null;
    if (nextIdx !== chunkIndex) {
      setChunkIndex(nextIdx);
    }
  }

  const displayedChunkIndex = scrubChunkIndex ?? chunkIndex;
  const displayedPitch = draftPitch ?? effectivePitch;
  const currentSentence = chapter?.chunks[displayedChunkIndex] || "";

  const karaokeRanges = useMemo(
    () =>
      scrubChunkIndex === null && playing && activeTimings.length > 0
        ? alignTimingsToSentence(currentSentence, activeTimings)
        : null,
    [currentSentence, activeTimings, playing, scrubChunkIndex]
  );

  const remainingDurationLabel = useMemo(() => {
    if (!chapter || chapter.chunks.length === 0) return "";
    const secs = estimateChunksDurationSeconds(
      chapter.chunks,
      displayedChunkIndex,
      effectiveRate,
      sentencePauseMs
    );
    return formatDurationShort(secs);
  }, [chapter, displayedChunkIndex, effectiveRate, sentencePauseMs]);

  if (!open) return null;

  const totalChunks = chapter?.chunks.length || 0;
  const hasPrevChapter = Boolean(
    chapter?.prevHref && chapter.prevSpineIndex !== null
  );
  const hasNextChapter = Boolean(
    chapter?.nextHref && chapter.nextSpineIndex !== null
  );

  const sleepLabel =
    sleepMode === "off"
      ? "定时"
      : sleepMode === "chapter"
      ? "本章"
      : sleepMode === "3chapters"
      ? `${sleepChaptersLeft ?? 3}章`
      : `${sleepMinutesLeft ?? sleepMode}m`;

  return (
    <div className="absolute bottom-16 left-1/2 -translate-x-1/2 z-[35] w-[calc(100%-1rem)] sm:w-[calc(100%-1.5rem)] max-w-2xl rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl overflow-hidden">
      {/* Chapter Sentence Queue Drawer */}
      {showQueueDrawer && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/85">
          <div className="px-3.5 py-2 flex items-center justify-between border-b border-[var(--border-subtle)]/70">
            <span className="text-xs font-semibold flex items-center gap-1.5">
              <ListMusic className="w-3.5 h-3.5" />
              本章朗读队列
              <span className="text-[11px] font-normal text-[var(--text-muted)] tabular-nums">
                ({totalChunks} 句
                {remainingDurationLabel ? ` · 剩余${remainingDurationLabel}` : ""}
                )
              </span>
            </span>
            <button
              onClick={() => setShowQueueDrawer(false)}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
              title="收起列表"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="max-h-52 overflow-y-auto divide-y divide-[var(--border-subtle)]/50">
            {totalChunks === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-[var(--text-muted)]">
                本章暂无可朗读段落
              </div>
            ) : (
              chapter?.chunks.map((c, idx) => {
                const isActive = idx === chunkIndex;
                const kind = chapter.chunkItems?.[idx]?.kind;
                return (
                  <button
                    key={`${chapter.spineIndex}-${idx}`}
                    ref={isActive ? queueActiveItemRef : null}
                    onClick={() => {
                      pausedAtRef.current = null;
                      setChunkIndex(idx);
                      setPlaying(true);
                    }}
                    className={`w-full text-left px-3.5 py-2 text-xs leading-relaxed flex items-start gap-2.5 transition-colors cursor-pointer ${
                      isActive
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                        : "text-[var(--text-ink)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <span
                      className={`shrink-0 tabular-nums text-[10px] mt-0.5 px-1.5 py-0.5 rounded ${
                        isActive
                          ? "bg-[var(--accent-contrast)]/20 text-[var(--accent-contrast)]"
                          : "bg-[var(--bg-muted)] text-[var(--text-muted)]"
                      }`}
                    >
                      {idx + 1}
                    </span>
                    <span className="line-clamp-2 flex-1">
                      {kind === "heading" && (
                        <span
                          className={`inline-block mr-1.5 px-1 py-0 rounded text-[10px] ${
                            isActive
                              ? "bg-[var(--accent-contrast)]/20"
                              : "bg-[var(--bg-muted)] text-[var(--text-muted)]"
                          }`}
                        >
                          标题
                        </span>
                      )}
                      {kind === "dialogue" && isEdgeDialogueActive && (
                        <span
                          className={`inline-block mr-1.5 px-1 py-0 rounded text-[10px] ${
                            isActive
                              ? "bg-[var(--accent-contrast)]/20"
                              : "bg-[var(--bg-muted)] text-[var(--text-muted)]"
                          }`}
                        >
                          对白
                        </span>
                      )}
                      {c}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Quick Voice, Engine & Sound Popover */}
      {showControlsPopover && (
        <div className="p-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/85 max-h-[60vh] overflow-y-auto space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold">听书引擎与音效</span>
              <button
                onClick={() => setBookOverrideMode((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border transition-colors cursor-pointer ${
                  bookOverrideMode
                    ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                    : "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]"
                }`}
                title="开启后，在此处调整的音色、语速、音调与角色模式仅对本书生效"
              >
                <BookMarked className="w-3 h-3" />
                {bookOverrideMode ? "仅调本书" : "单书独立"}
              </button>
              {hasBookOverrides && (
                <button
                  onClick={handleResetBookPrefs}
                  className="inline-flex items-center gap-0.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:underline cursor-pointer"
                  title="清除本书独立听书覆盖，恢复跟随全局设置"
                >
                  <RotateCcw className="w-3 h-3" />
                  恢复全局
                </button>
              )}
            </div>
            <button
              onClick={() => {
                setShowControlsPopover(false);
                onOpenSettings();
              }}
              className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:underline cursor-pointer"
            >
              <Settings className="w-3 h-3" />
              高级配置与发音词典
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {(
              [
                { id: "edge", label: "Edge 神经语音" },
                { id: "openai", label: "OpenAI 兼容" },
                { id: "deepgram", label: "Deepgram" },
                { id: "browser", label: "浏览器原生" },
              ] as Array<{ id: TtsProvider; label: string }>
            ).map((eng) => (
              <button
                key={eng.id}
                onClick={() => {
                  setProvider(eng.id);
                  persistTtsPatch({ provider: eng.id });
                }}
                className={`py-1.5 px-2 rounded-lg text-xs border transition-colors cursor-pointer ${
                  provider === eng.id
                    ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                    : "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {eng.label}
              </button>
            ))}
          </div>

          {/* Voice picker + 1-click preview */}
          <div className="flex items-center gap-2">
            {provider === "edge" && (
              <select
                value={effectiveActiveVoice}
                onChange={(e) => {
                  const nextVoice = e.target.value;
                  if (bookOverrideMode) {
                    persistBookPrefsPatch({ voice: nextVoice });
                  } else {
                    if (isVoiceCompatibleWithProvider(bookPrefs.voice, "edge")) {
                      persistBookPrefsPatch({ voice: null });
                    }
                    setEdgeVoice(nextVoice);
                    persistTtsPatch({ edgeVoice: nextVoice });
                  }
                }}
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
              >
                {!EDGE_TTS_VOICES.some((v) => v.id === effectiveActiveVoice) &&
                  effectiveActiveVoice && (
                    <option value={effectiveActiveVoice}>
                      自定义：{effectiveActiveVoice}
                    </option>
                  )}
                {EDGE_TTS_VOICES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            )}

            {provider === "deepgram" && (
              <select
                value={effectiveActiveVoice}
                onChange={(e) => {
                  const nextVoice = e.target.value;
                  if (bookOverrideMode) {
                    persistBookPrefsPatch({ voice: nextVoice });
                  } else {
                    if (
                      isVoiceCompatibleWithProvider(bookPrefs.voice, "deepgram")
                    ) {
                      persistBookPrefsPatch({ voice: null });
                    }
                    setDeepgramVoice(nextVoice);
                    persistTtsPatch({ deepgramVoice: nextVoice });
                  }
                }}
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
              >
                {!DEEPGRAM_TTS_VOICES.some(
                  (v) => v.id === effectiveActiveVoice
                ) &&
                  effectiveActiveVoice && (
                    <option value={effectiveActiveVoice}>
                      自定义：{effectiveActiveVoice}
                    </option>
                  )}
                <optgroup label="Aura-2（/v1/speak）">
                  {DEEPGRAM_TTS_VOICES.filter((v) => v.group === "Aura-2").map(
                    (v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    )
                  )}
                </optgroup>
                <optgroup label="Flux TTS（/v2/speak · 支持中文）">
                  {DEEPGRAM_TTS_VOICES.filter((v) => v.group === "Flux").map(
                    (v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    )
                  )}
                </optgroup>
              </select>
            )}

            {(provider === "openai" || provider === "browser") && (
              <div className="flex-1 text-[11px] text-[var(--text-muted)] truncate">
                {provider === "openai"
                  ? `当前音色：${openaiVoice || "alloy"}`
                  : "跟随系统默认中英文语音"}
              </div>
            )}

            <button
              onClick={handlePreviewVoice}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-medium cursor-pointer"
              title="试听当前音色与语速"
            >
              {previewing ? (
                <>
                  <Square className="w-3 h-3 fill-current" />
                  停止
                </>
              ) : (
                <>
                  <Play className="w-3 h-3 fill-current" />
                  试听
                </>
              )}
            </button>
          </div>

          {/* Edge smart multi-language & dialogue dual-voice controls */}
          {provider === "edge" && (
            <div className="space-y-2 pt-0.5">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px]">
                <label className="inline-flex items-center gap-1.5 text-[var(--text-soft)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={effectiveAutoLanguageVoice}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      if (bookOverrideMode) {
                        persistBookPrefsPatch({ autoLanguageVoice: checked });
                      } else {
                        if (bookPrefs.autoLanguageVoice !== null) {
                          persistBookPrefsPatch({ autoLanguageVoice: null });
                        }
                        setAutoLanguageVoice(checked);
                        persistTtsPatch({ autoLanguageVoice: checked });
                      }
                    }}
                    className="accent-[var(--accent)]"
                  />
                  中/英/日语种自动切音色
                </label>

                <label className="inline-flex items-center gap-1.5 text-[var(--text-soft)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={effectiveDialogueVoiceEnabled}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      if (bookOverrideMode) {
                        persistBookPrefsPatch({
                          dialogueVoiceEnabled: checked,
                        });
                      } else {
                        if (bookPrefs.dialogueVoiceEnabled !== null) {
                          persistBookPrefsPatch({ dialogueVoiceEnabled: null });
                        }
                        setDialogueVoiceEnabled(checked);
                        persistTtsPatch({ dialogueVoiceEnabled: checked });
                      }
                    }}
                    className="accent-[var(--accent)]"
                  />
                  旁白/对白双音色
                </label>
              </div>

              {effectiveDialogueVoiceEnabled && (
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="text-[var(--text-muted)] shrink-0">
                    对白音色
                  </span>
                  <select
                    value={effectiveDialogueVoice}
                    onChange={(e) => {
                      const nextVoice = e.target.value;
                      if (bookOverrideMode) {
                        persistBookPrefsPatch({ dialogueVoice: nextVoice });
                      } else {
                        if (bookPrefs.dialogueVoice !== null) {
                          persistBookPrefsPatch({ dialogueVoice: null });
                        }
                        setDialogueVoice(nextVoice);
                        persistTtsPatch({ dialogueVoice: nextVoice });
                      }
                    }}
                    className="flex-1 min-w-0 px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                  >
                    {!EDGE_TTS_VOICES.some(
                      (v) => v.id === effectiveDialogueVoice
                    ) &&
                      effectiveDialogueVoice && (
                        <option value={effectiveDialogueVoice}>
                          自定义：{effectiveDialogueVoice}
                        </option>
                      )}
                    {EDGE_TTS_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* Volume & Pitch sliders */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <label className="flex items-center gap-2 text-[11px]">
              {volume <= 0.21 ? (
                <VolumeX className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              )}
              <span className="text-[var(--text-muted)] shrink-0 w-8">音量</span>
              <input
                type="range"
                min={0.2}
                max={1}
                step={0.05}
                value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
                onPointerUp={(e) =>
                  persistTtsPatch({
                    volume: Number((e.target as HTMLInputElement).value),
                  })
                }
                onKeyUp={(e) =>
                  persistTtsPatch({
                    volume: Number((e.target as HTMLInputElement).value),
                  })
                }
                onBlur={(e) =>
                  persistTtsPatch({
                    volume: Number((e.target as HTMLInputElement).value),
                  })
                }
                className="flex-1 accent-[var(--accent)] cursor-pointer"
              />
              <span className="w-9 text-right tabular-nums text-[var(--text-soft)]">
                {Math.round(volume * 100)}%
              </span>
            </label>

            {(provider === "edge" || provider === "browser") && (
              <label className="flex items-center gap-2 text-[11px]">
                <span className="text-[var(--text-muted)] shrink-0 w-8">
                  音调
                </span>
                <input
                  type="range"
                  min={-20}
                  max={20}
                  step={2}
                  value={displayedPitch}
                  onChange={(e) => setDraftPitch(Number(e.target.value))}
                  onPointerUp={(e) =>
                    commitPitch(Number((e.target as HTMLInputElement).value))
                  }
                  onKeyUp={(e) =>
                    commitPitch(Number((e.target as HTMLInputElement).value))
                  }
                  onBlur={(e) =>
                    commitPitch(Number((e.target as HTMLInputElement).value))
                  }
                  className="flex-1 accent-[var(--accent)] cursor-pointer"
                />
                <span className="w-11 text-right tabular-nums text-[var(--text-soft)]">
                  {displayedPitch > 0 ? `+${displayedPitch}` : displayedPitch}Hz
                </span>
              </label>
            )}
          </div>

          {/* Sentence Pause, Semantic Pause & Auto-Fallback */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
            <div className="flex items-center gap-1">
              <span className="text-[var(--text-muted)] mr-1">句间停顿</span>
              {PAUSE_OPTIONS.map((ms) => (
                <button
                  key={ms}
                  onClick={() => {
                    setSentencePauseMs(ms);
                    persistTtsPatch({ sentencePauseMs: ms });
                  }}
                  className={`px-2 py-0.5 rounded border text-[11px] tabular-nums transition-colors cursor-pointer ${
                    sentencePauseMs === ms
                      ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                      : "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {ms === 0 ? "无" : `${ms}ms`}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5 text-[var(--text-soft)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={semanticPauses}
                  onChange={(e) => {
                    setSemanticPauses(e.target.checked);
                    persistTtsPatch({ semanticPauses: e.target.checked });
                  }}
                  className="accent-[var(--accent)]"
                />
                标题/段尾加长停顿
              </label>

              {provider !== "browser" && (
                <label className="inline-flex items-center gap-1.5 text-[var(--text-soft)] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={fallbackToBrowser}
                    onChange={(e) => {
                      setFallbackToBrowser(e.target.checked);
                      persistTtsPatch({ fallbackToBrowser: e.target.checked });
                    }}
                    className="accent-[var(--accent)]"
                  />
                  失败降级浏览器语音
                </label>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Teleprompter / Current Sentence Caption + WordBoundary Karaoke + Progress Scrubber */}
      <div className="px-3.5 sm:px-4 pt-2.5 pb-1.5">
        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] mb-1">
          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
            <Headphones className="w-3 h-3 text-[var(--text-ink)] shrink-0" />
            <span className="truncate">{chapter?.title || "准备朗读…"}</span>
            {hasBookOverrides && (
              <span className="shrink-0 px-1.5 py-0 rounded bg-[var(--bg-muted)] text-[10px] text-[var(--text-soft)]">
                本书独立
              </span>
            )}
            {playing && activeVoiceBadge && (
              <span className="shrink-0 px-1.5 py-0 rounded bg-[var(--accent)] text-[var(--accent-contrast)] text-[10px] font-medium">
                {activeVoiceBadge}
              </span>
            )}
          </span>
          <span className="shrink-0 tabular-nums flex items-center gap-2">
            {remainingDurationLabel && (
              <span className="hidden sm:inline">{remainingDurationLabel}</span>
            )}
            <span>
              {totalChunks > 0
                ? `${displayedChunkIndex + 1} / ${totalChunks}`
                : "0 / 0"}
            </span>
          </span>
        </div>

        {loadingChapter ? (
          <div className="text-xs text-[var(--text-muted)] py-1 flex items-center gap-1.5">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            正在解析本章正文…
          </div>
        ) : error ? (
          <div className="text-xs text-red-500 py-1 flex items-center justify-between gap-2">
            <span className="truncate">{error}</span>
            <button
              onClick={onOpenSettings}
              className="underline shrink-0 cursor-pointer"
            >
              检查设置
            </button>
          </div>
        ) : (
          <p className="text-xs sm:text-sm leading-relaxed line-clamp-2 min-h-[1.5rem]">
            {!currentSentence
              ? hasNextChapter
                ? "本章为封面或空白页，点击播放自动跳至下一章"
                : "本章暂无可朗读的文本内容"
              : karaokeRanges && activeWordIndex >= 0
              ? (() => {
                  const nodes: React.ReactNode[] = [];
                  let cursor = 0;
                  for (let i = 0; i < karaokeRanges.length; i++) {
                    const r = karaokeRanges[i];
                    if (r.start > cursor) {
                      nodes.push(
                        <span key={`g-${i}`}>
                          {currentSentence.slice(cursor, r.start)}
                        </span>
                      );
                    }
                    const isCurrent = r.timingIndex === activeWordIndex;
                    const isSpoken = r.timingIndex < activeWordIndex;
                    nodes.push(
                      <span
                        key={`w-${i}`}
                        className={
                          isCurrent
                            ? "bg-[var(--accent)] text-[var(--accent-contrast)] rounded px-0.5 transition-colors"
                            : isSpoken
                            ? "text-[var(--text-ink)]"
                            : "text-[var(--text-soft)]"
                        }
                      >
                        {currentSentence.slice(r.start, r.end)}
                      </span>
                    );
                    cursor = r.end;
                  }
                  if (cursor < currentSentence.length) {
                    nodes.push(
                      <span key="tail">{currentSentence.slice(cursor)}</span>
                    );
                  }
                  return nodes;
                })()
              : currentSentence}
          </p>
        )}

        {notice && !error && (
          <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5 truncate">
            {notice}
          </p>
        )}

        {totalChunks > 1 && (
          <div className="mt-1.5 flex items-center gap-2">
            <input
              type="range"
              min={0}
              max={totalChunks - 1}
              value={Math.min(displayedChunkIndex, totalChunks - 1)}
              onChange={(e) => setScrubChunkIndex(Number(e.target.value))}
              onPointerUp={commitScrubChunk}
              onKeyUp={commitScrubChunk}
              onBlur={commitScrubChunk}
              aria-label="本章朗读进度"
              className="w-full h-1 accent-[var(--accent)] cursor-pointer"
            />
          </div>
        )}
      </div>

      {/* Controls Row (compact mobile layout to prevent horizontal clipping on 320px+ screens) */}
      <div className="px-2 sm:px-3 py-2 border-t border-[var(--border-subtle)]/70 flex items-center justify-between gap-1">
        <div className="flex items-center gap-1 min-w-0">
          <button
            onClick={() => {
              setShowQueueDrawer(false);
              setShowControlsPopover((v) => !v);
            }}
            className={`inline-flex items-center gap-1 px-1.5 sm:px-2 py-1 rounded-lg text-xs border transition-colors cursor-pointer shrink-0 ${
              showControlsPopover
                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                : "border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
            }`}
            title="切换 TTS 引擎、音色与音效"
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">
              {provider === "edge"
                ? "Edge"
                : provider === "openai"
                ? "OpenAI"
                : provider === "deepgram"
                ? "Deepgram"
                : "原生"}
            </span>
          </button>

          <button
            onClick={handleCycleSpeed}
            className="px-1.5 sm:px-2 py-1 rounded-lg text-[11px] sm:text-xs font-medium tabular-nums border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
            title="实时无缝切换语速"
          >
            {effectiveRate.toFixed(2).replace(/\.00$/, "")}x
          </button>

          <button
            onClick={handleCycleSleep}
            className={`inline-flex items-center gap-0.5 sm:gap-1 px-1.5 sm:px-2 py-1 rounded-lg text-xs border transition-colors cursor-pointer shrink-0 ${
              sleepMode !== "off"
                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                : "border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
            }`}
            title="睡眠定时关闭（点击切换：15/30/45/60分/本章止/3章止）"
          >
            <Timer className="w-3.5 h-3.5" />
            <span className="text-[11px] tabular-nums">{sleepLabel}</span>
          </button>

          <button
            onClick={() => {
              setShowControlsPopover(false);
              setShowQueueDrawer((v) => !v);
            }}
            className={`inline-flex items-center gap-1 px-1.5 sm:px-2 py-1 rounded-lg text-xs border transition-colors cursor-pointer shrink-0 ${
              showQueueDrawer
                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                : "border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]"
            }`}
            title="展开本章朗读队列"
          >
            <ListMusic className="w-3.5 h-3.5" />
            <span className="hidden md:inline text-[11px]">列表</span>
          </button>
        </div>

        {/* Transport buttons */}
        <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
          <button
            onClick={handleSkipBack}
            disabled={chunkIndex <= 0 && !hasPrevChapter}
            className="p-1.5 sm:p-2 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
            title={chunkIndex > 0 ? "上一句" : "上一章"}
          >
            <SkipBack className="w-4 h-4" />
          </button>

          <button
            onClick={handleTogglePlay}
            disabled={loadingChapter || (totalChunks === 0 && !hasNextChapter)}
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-[var(--accent-contrast)] flex items-center justify-center shadow-xs transition-colors cursor-pointer"
            title={playing ? "暂停" : "开始听书"}
          >
            {loadingAudio ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : playing ? (
              <Pause className="w-4 h-4" />
            ) : (
              <Play className="w-4 h-4 translate-x-0.5" />
            )}
          </button>

          <button
            onClick={handleSkipForward}
            disabled={
              !chapter ||
              (chunkIndex >= chapter.chunks.length - 1 && !hasNextChapter)
            }
            className="p-1.5 sm:p-2 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-35 cursor-pointer"
            title={
              chapter && chunkIndex + 1 < chapter.chunks.length
                ? "下一句"
                : "下一章"
            }
          >
            <SkipForward className="w-4 h-4" />
          </button>
        </div>

        <button
          onClick={() => {
            stopPlayback(false);
            stopPreview();
            onClose();
          }}
          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
          title="关闭听书"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
