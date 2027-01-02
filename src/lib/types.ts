export type BookFormat = "epub" | "pdf" | "mobi";
export type ReadingStatus = "unread" | "reading" | "finished";
export type BookSortBy =
  | "recent"
  | "created"
  | "progress"
  | "author"
  | "language"
  | "title"
  | "series";
export type SortOrder = "asc" | "desc";

export interface Shelf {
  id: string;
  name: string;
  description: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
  book_count: number;
}

export interface Tag {
  id: string;
  name: string;
  created_at: number;
  book_count: number;
}

export interface ReadingAnchorTextQuote {
  exact: string;
  prefix?: string;
  suffix?: string;
}

/**
 * Format-agnostic redundant location anchor stored alongside CFI so progress,
 * bookmarks, and highlights survive font/layout/renderer changes and prepare
 * for Phase 3 multi-format (PDF/MOBI) support.
 */
export interface ReadingAnchor {
  version: 1;
  format?: BookFormat;
  cfi?: string;
  spineIndex?: number;
  href?: string;
  /** 0..1 chapter-local progression */
  progression?: number;
  /** 0..1 whole-book progression */
  totalProgression?: number;
  /** 0-based paragraph/block index inside chapter */
  blockIndex?: number;
  /** W3C TextQuoteSelector-style snippet for fuzzy fallback */
  textQuote?: ReadingAnchorTextQuote;
  /** 1-based page number (reserved for PDF / fixed layout) */
  page?: number;
}

export interface Book {
  id: string;
  title: string;
  author: string;
  description: string;
  language: string;
  format?: BookFormat;
  content_hash?: string | null;
  file_path: string;
  cover_path: string | null;
  file_size: number;
  created_at: number;
  last_opened_at: number | null;
  // Phase 4: organization metadata
  series?: string;
  series_index?: number | null;
  reading_status?: ReadingStatus;
  reading_status_manual?: boolean;
  shelf_ids?: string[];
  tags?: string[];
  // Phase 7: encrypted PDF indicator (raw password is never exposed on Book)
  is_encrypted?: boolean;
  // Phase 9: KOReader util.partialMD5 document fingerprint
  koreader_hash?: string | null;
  // Joined from reading_progress
  cfi?: string | null;
  percentage?: number;
  chapter_title?: string | null;
  progress_updated_at?: number | null;
}

export interface KoreaderSettings {
  enabled: boolean;
  username: string;
  /** Lowercase 32-char hex MD5 of the sync password (matches KOReader x-auth-key) */
  passwordHash: string;
  allowRegistration: boolean;
}

export interface KoreaderSettingsPublic {
  enabled: boolean;
  username: string;
  hasPassword: boolean;
  allowRegistration: boolean;
}

export interface KoreaderSyncRecord {
  document: string;
  book_id: string | null;
  book_title?: string | null;
  book_format?: BookFormat | null;
  username: string;
  progress: string;
  percentage: number; // 0..1
  device: string;
  device_id: string;
  updated_at: number; // ms
}

export const DEFAULT_KOREADER_SETTINGS: KoreaderSettings = {
  enabled: true,
  username: "inkleaf",
  passwordHash: "",
  allowRegistration: true,
};

export interface PdfOcrCapabilities {
  available: boolean;
  tesseractInstalled: boolean;
  pdftoppmInstalled: boolean;
  languages: string[];
  recommendedLang: string;
  installHint: string;
}

export interface PdfOcrPageRecord {
  book_id: string;
  page_num: number;
  text: string;
  lang: string;
  updated_at: number;
}

export type PdfPageTheme =
  | "follow"
  | "original"
  | "sepia"
  | "green"
  | "dark-smart"
  | "dark-invert";

export type PdfSpreadMode = "single" | "auto" | "double";
export type PdfCropMode = "off" | "auto" | "manual";
export type PdfReflowMode = "off" | "compare" | "reflow";

export interface PdfCropBox {
  /** Fractional inset from top edge (0..0.35) */
  top: number;
  /** Fractional inset from right edge (0..0.35) */
  right: number;
  /** Fractional inset from bottom edge (0..0.35) */
  bottom: number;
  /** Fractional inset from left edge (0..0.35) */
  left: number;
}

export interface PdfBookPreferences {
  cropMode: PdfCropMode;
  manualCrop: PdfCropBox;
  /** Safety breathing margin around detected auto-crop box (0.01..0.06) */
  autoCropPadding: number;
  /** Per-book PDF page theme (with color-illustration preservation modes) */
  pageTheme: PdfPageTheme;
  /** Wide-screen 2-page spread layout */
  spreadMode: PdfSpreadMode;
  /** Keep page 1 standalone as cover in double-page spread */
  coverStandalone: boolean;
  /** Single-page text / OCR reflow & side-by-side compare mode */
  reflowMode: PdfReflowMode;
  /** Reflow typography font size in px (14..26) */
  reflowFontSize: number;
}

export const DEFAULT_PDF_CROP_BOX: PdfCropBox = {
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
};

export const DEFAULT_PDF_BOOK_PREFERENCES: PdfBookPreferences = {
  cropMode: "off",
  manualCrop: { ...DEFAULT_PDF_CROP_BOX },
  autoCropPadding: 0.02,
  pageTheme: "follow",
  spreadMode: "single",
  coverStandalone: true,
  reflowMode: "off",
  reflowFontSize: 17,
};

export interface ReadingProgress {
  book_id: string;
  cfi: string;
  percentage: number;
  chapter_title: string;
  spine_index: number;
  updated_at: number;
  anchor?: ReadingAnchor | null;
}

export interface Bookmark {
  id: string;
  book_id: string;
  cfi: string;
  label: string;
  percentage: number;
  created_at: number;
  anchor?: ReadingAnchor | null;
}

export type HighlightColor = "yellow" | "green" | "blue" | "pink";
export type NotesExportFormat = "md" | "json" | "csv";

export interface Highlight {
  id: string;
  book_id: string;
  cfi_range: string;
  text: string;
  note: string;
  color: HighlightColor;
  chapter_title: string;
  created_at: number;
  updated_at: number;
  anchor?: ReadingAnchor | null;
}

export interface HighlightWithBook extends Highlight {
  book_title: string;
  book_author: string;
  book_cover_path: string | null;
  book_format: BookFormat;
}

export type ReaderTheme = "light" | "sepia" | "dark";
export type ReaderFlow = "paginated" | "scrolled";
export type ReaderFont = "system" | "serif" | "sans" | "custom";
export type ReaderTextAlign = "left" | "justify";
export type FooterProgressMode =
  | "chapter"
  | "percentage"
  | "pages"
  | "time"
  | "hidden";
export type TapZonePreset = "standard" | "both-next" | "inverted" | "menu-only";
export type SwipeSensitivity = "sensitive" | "normal" | "firm";
export type ChineseConversionMode = "none" | "t2s" | "s2t";
export type TextFilterMode = "hide-match" | "hide-paragraph";

export interface TextFilterRule {
  id: string;
  name: string;
  pattern: string;
  flags?: string;
  mode: TextFilterMode;
  enabled: boolean;
}

export interface MobileGestureSettings {
  tapZones: TapZonePreset;
  swipeTurnPage: boolean;
  swipeSensitivity: SwipeSensitivity;
  edgeBrightnessDrag: boolean;
}

export interface DeviceLayoutSettings {
  fontSize: number; // 14 - 28
  lineHeight: number; // 1.4 - 2.2
  marginHorizontal: number; // 0 - 400 (mobile UI: 0 - 80, desktop UI: 0 - 400)
  marginVertical: number; // 0 - 120 (header & footer band width / top-bottom padding)
  spread: "auto" | "none"; // 2-column vs 1-column
}

export interface ReaderSettings extends DeviceLayoutSettings {
  theme: ReaderTheme;
  flow: ReaderFlow;
  fontFamily: ReaderFont;
  customFont: string; // filename in data/fonts
  // Categorized built-in fonts (matching TortoTech/torto-web)
  cjkFont: string; // e.g. "LXGW WenKai GB Screen" | "Noto Serif SC" | "Noto Sans SC" | "MiSans" | "system"
  serifFont: string; // e.g. "Bitter" | "Literata" | "Merriweather" | "Noto Serif" | "system"
  sansFont: string; // e.g. "Roboto" | "Noto Sans" | "Open Sans" | "Inter" | "system"
  monoFont: string; // e.g. "Fira Code" | "Roboto Mono" | "IBM Plex Mono" | "system"
  fontWeight: number; // 300 | 400 | 500 | 600
  paragraphSpacing: number; // 0.3 - 1.5 (em)
  textIndent: number; // 0 | 2 (em)
  textAlign: ReaderTextAlign;
  overrideBookStyles: boolean;
  footerProgressMode: FooterProgressMode;
  // Phase 6: display comfort, Wake Lock & mobile gestures
  brightness: number; // 40 - 100 (%)
  warmth: number; // 0 - 60 (%)
  keepScreenAwake: boolean;
  mobileGestures: MobileGestureSettings;
  // Phase 10: S2T display conversion, code syntax highlight, custom CSS & text filters
  chineseConversion: ChineseConversionMode;
  codeHighlight: boolean;
  customCssEnabled: boolean;
  customCss: string;
  textFilterRules: TextFilterRule[];
  // Separate layout memory for phone (<640px) vs desktop (>=640px)
  mobileLayout?: Partial<DeviceLayoutSettings>;
  desktopLayout?: Partial<DeviceLayoutSettings>;
}

export interface CustomFontInfo {
  file: string;
  name: string;
  size: number;
  url: string;
}

export type AiMode =
  | "chat"
  | "explain"
  | "translate"
  | "simplify"
  | "chapter_summary"
  | "recap"
  | "characters"
  | "quiz"
  | "glossary";

export interface AiModelProfile {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface AiModelProfilePublic {
  id: string;
  name: string;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyPreview: string;
  model: string;
}

export interface AiSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  /** 防剧透边界粒度：chapter=当前章整章可读；sentence=当前章仅开放到当前页最后一句 */
  spoilerGranularity: SpoilerGranularity;
  profiles: AiModelProfile[];
  activeProfileId: string;
}

export type SpoilerGranularity = "chapter" | "sentence";

export interface AiSettingsPublic {
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyPreview: string;
  model: string;
  systemPrompt: string;
  spoilerGranularity: SpoilerGranularity;
  profiles: AiModelProfilePublic[];
  activeProfileId: string;
}

/** Retrieval coverage report attached to answers so "not in snippets" is not confused with "not in book" */
export interface AiRetrievalCoverage {
  scope: "book" | "chapter";
  spoilerFree: boolean;
  granularity: SpoilerGranularity;
  boundaryApplied: "chapter" | "sentence" | "none";
  totalChapters: number;
  searchedChapters: number;
  totalChunks: number;
  selectedChunks: number;
  maxPassages: number;
  maxChars: number;
  selectedChars: number;
  truncated: boolean;
  summary: string;
}

export interface AiCitation {
  ref: string;
  chapterIndex: number;
  chapterTitle: string;
  href: string;
  page?: number;
  blockIndex: number;
  excerpt: string;
  anchor: ReadingAnchor;
}

export interface AiSession {
  id: string;
  book_id: string;
  title: string;
  archived: boolean;
  created_at: number;
  updated_at: number;
  message_count: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface AiUsageModelBreakdown {
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  messages: number;
}

export interface AiUsageStats {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  message_count: number;
  by_model: AiUsageModelBreakdown[];
}

export interface AiMessage {
  id: string;
  book_id: string;
  session_id?: string;
  role: "user" | "assistant";
  content: string;
  context_text?: string | null;
  chapter_title?: string | null;
  model?: string;
  mode?: string;
  citations?: AiCitation[];
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  estimated_tokens?: boolean;
  retrieval_coverage?: AiRetrievalCoverage | null;
  created_at: number;
}

export type VocabReviewRating = "again" | "hard" | "good" | "easy";

export interface VocabularyItem {
  id: string;
  term: string;
  normalized_term: string;
  book_key: string;
  book_id: string | null;
  book_title: string;
  chapter_title: string;
  phonetic: string;
  meaning: string;
  translation: string;
  context: string;
  cfi_range: string;
  anchor?: ReadingAnchor | null;
  lookup_mode: string;
  /** SM-2 style scheduling state */
  ease: number;
  interval_days: number;
  repetitions: number;
  lapses: number;
  /** Epoch ms when the card becomes due (0/<=now means due now) */
  due_at: number;
  last_reviewed_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface VocabularyStats {
  total: number;
  due: number;
  mastered: number;
  reviewedToday: number;
}

export interface EpubChapter {
  index: number;
  href: string;
  title: string;
  text: string;
}

export interface SearchMatch {
  chapterIndex: number;
  chapterTitle: string;
  href: string;
  excerpt: string;
}

export interface OpdsSource {
  id: string;
  name: string;
  url: string;
  username: string;
  password: string;
  created_at: number;
}

export interface OpdsSourcePublic {
  id: string;
  name: string;
  url: string;
  username: string;
  hasPassword: boolean;
  created_at: number;
}

export interface OpdsAcquisitionLink {
  href: string;
  type: string;
  title?: string;
  format?: BookFormat | "txt" | "md";
}

export interface OpdsEntry {
  id: string;
  title: string;
  author: string;
  summary: string;
  coverUrl: string | null;
  navigationHref: string | null;
  epubLinks: OpdsAcquisitionLink[];
  updated?: string;
}

export interface OpdsFeed {
  title: string;
  url: string;
  kind: "navigation" | "acquisition";
  entries: OpdsEntry[];
  nextUrl: string | null;
  prevUrl: string | null;
  searchUrl: string | null;
}

export type TtsProvider = "edge" | "openai" | "deepgram" | "browser";

export type TtsCodeBlockMode = "skip" | "announce" | "read";

export type TtsChunkKind = "heading" | "narration" | "dialogue";

export interface TtsChunkMeta {
  text: string;
  kind: TtsChunkKind;
  isParagraphEnd: boolean;
}

export interface TtsWordBoundary {
  offsetMs: number;
  durationMs: number;
  text: string;
}

export interface TtsPronunciationRule {
  id: string;
  pattern: string;
  replacement: string;
  isRegex?: boolean;
  enabled: boolean;
}

export interface BookTtsPreferences {
  voice: string | null;
  rate: number | null;
  pitch: number | null;
  autoLanguageVoice: boolean | null;
  dialogueVoiceEnabled: boolean | null;
  dialogueVoice: string | null;
}

export const DEFAULT_BOOK_TTS_PREFERENCES: BookTtsPreferences = {
  voice: null,
  rate: null,
  pitch: null,
  autoLanguageVoice: null,
  dialogueVoiceEnabled: null,
  dialogueVoice: null,
};

export interface TtsSettings {
  provider: TtsProvider;
  edgeVoice: string;
  openaiBaseUrl: string;
  openaiApiKey: string;
  openaiModel: string;
  openaiVoice: string;
  deepgramBaseUrl: string;
  deepgramApiKey: string;
  deepgramVoice: string;
  rate: number; // 0.5 - 2.5
  /** Pitch offset in Hz (-20 .. +20) for Edge TTS / proportional pitch for Browser TTS */
  pitch: number;
  /** Playback volume (0.2 .. 1.0) */
  volume: number;
  /** Pause between consecutive sentences in ms (0 .. 1200) */
  sentencePauseMs: number;
  /** Automatically fall back to browser offline TTS if remote engine fails */
  fallbackToBrowser: boolean;
  /** Clean URLs, footnote brackets, dividers, and filter-hidden lines before speaking */
  cleanTextForSpeech: boolean;
  /** How to handle <pre><code> blocks in technical books during TTS */
  codeBlockMode: TtsCodeBlockMode;
  /** Step back 1 sentence when resuming after a pause >= 8s */
  resumeBacktrack: boolean;
  /** Smoothly fade out audio volume over last N seconds of minute-based sleep timer (0..60) */
  sleepFadeOutSec: number;
  /** Use longer natural pauses after headings and paragraph endings */
  semanticPauses: boolean;
  /** Automatically switch Edge voice for English/Japanese sentences */
  autoLanguageVoice: boolean;
  /** Edge voice used for English sentences when autoLanguageVoice is enabled */
  autoEnglishVoice: string;
  /** Edge voice used for Japanese sentences when autoLanguageVoice is enabled */
  autoJapaneseVoice: string;
  /** Use a distinct voice for quoted dialogue segments */
  dialogueVoiceEnabled: boolean;
  /** Secondary Edge voice used for dialogue segments */
  dialogueVoice: string;
  /** Custom pronunciation substitution lexicon (applied to spoken text only) */
  pronunciationRules: TtsPronunciationRule[];
}

export interface TtsSettingsPublic {
  provider: TtsProvider;
  edgeVoice: string;
  openaiBaseUrl: string;
  hasOpenaiApiKey: boolean;
  openaiApiKeyPreview: string;
  openaiModel: string;
  openaiVoice: string;
  deepgramBaseUrl: string;
  hasDeepgramApiKey: boolean;
  deepgramApiKeyPreview: string;
  deepgramVoice: string;
  rate: number;
  pitch: number;
  volume: number;
  sentencePauseMs: number;
  fallbackToBrowser: boolean;
  cleanTextForSpeech: boolean;
  codeBlockMode: TtsCodeBlockMode;
  resumeBacktrack: boolean;
  sleepFadeOutSec: number;
  semanticPauses: boolean;
  autoLanguageVoice: boolean;
  autoEnglishVoice: string;
  autoJapaneseVoice: string;
  dialogueVoiceEnabled: boolean;
  dialogueVoice: string;
  pronunciationRules: TtsPronunciationRule[];
}

export const EDGE_TTS_VOICES = [
  { id: "zh-CN-XiaoxiaoNeural", label: "晓晓（中文女声 · 温暖自然）" },
  { id: "zh-CN-YunxiNeural", label: "云希（中文男声 · 阳光叙事）" },
  { id: "zh-CN-YunjianNeural", label: "云健（中文男声 · 沉稳播音）" },
  { id: "zh-CN-XiaoyiNeural", label: "晓伊（中文女声 · 温柔清亮）" },
  { id: "zh-CN-XiaochenNeural", label: "晓辰（中文女声 · 亲切休闲）" },
  { id: "zh-CN-YunyangNeural", label: "云扬（中文男声 · 新闻解说）" },
  { id: "zh-CN-YunzeNeural", label: "云泽（中文男声 · 纪录片旁白）" },
  { id: "zh-CN-liaoning-XiaobeiNeural", label: "晓北（东北女声 · 幽默生动）" },
  { id: "zh-TW-HsiaoChenNeural", label: "曉臻（繁體中文女聲）" },
  { id: "zh-TW-YunJheNeural", label: "雲哲（繁體中文男聲）" },
  { id: "zh-HK-HiuMaanNeural", label: "曉曼（粵語女聲）" },
  { id: "en-US-AriaNeural", label: "Aria (English Female)" },
  { id: "en-US-GuyNeural", label: "Guy (English Male)" },
  { id: "en-US-JennyNeural", label: "Jenny (English Female · Conversational)" },
  { id: "ja-JP-NanamiNeural", label: "Nanami（日本語女性）" },
] as const;

export const DEEPGRAM_TTS_VOICES = [
  // Aura-2 (/v1/speak)
  { id: "aura-2-thalia-en", label: "Thalia（Aura-2 · 英文女声 · 清晰自然）", group: "Aura-2" },
  { id: "aura-2-andromeda-en", label: "Andromeda（Aura-2 · 英文女声 · 富有表现力）", group: "Aura-2" },
  { id: "aura-2-helena-en", label: "Helena（Aura-2 · 英文女声 · 温暖亲切）", group: "Aura-2" },
  { id: "aura-2-apollo-en", label: "Apollo（Aura-2 · 英文男声 · 自信沉稳）", group: "Aura-2" },
  { id: "aura-2-arcas-en", label: "Arcas（Aura-2 · 英文男声 · 流畅自然）", group: "Aura-2" },
  { id: "aura-2-aries-en", label: "Aries（Aura-2 · 英文男声 · 温暖有力）", group: "Aura-2" },
  { id: "aura-2-ama-ja", label: "Ama（Aura-2 · 日语女声）", group: "Aura-2" },
  // Flux TTS (/v2/speak)
  { id: "flux-lijuan-zh", label: "Lijuan（Flux · 中文女声 · 清晰温婉）", group: "Flux" },
  { id: "flux-wenjing-zh", label: "Wenjing（Flux · 中文女声 · 温暖柔和）", group: "Flux" },
  { id: "flux-haoran-zh", label: "Haoran（Flux · 中文男声 · 沉稳叙事）", group: "Flux" },
  { id: "flux-bo-zh", label: "Bo（Flux · 中文男声 · 温暖自然）", group: "Flux" },
  { id: "flux-chiaying-zh", label: "Chiaying（Flux · 台灣國語女聲）", group: "Flux" },
  { id: "flux-manlok-zh", label: "Manlok（Flux · 粵語男聲）", group: "Flux" },
  { id: "flux-haley-en", label: "Haley（Flux · 英文女声）", group: "Flux" },
  { id: "flux-alexis-en", label: "Alexis（Flux · 英文女声）", group: "Flux" },
  { id: "flux-kit-en", label: "Kit（Flux · 英文男声）", group: "Flux" },
] as const;

export const DEFAULT_TTS_SETTINGS: TtsSettings = {
  provider: "edge",
  edgeVoice: "zh-CN-XiaoxiaoNeural",
  openaiBaseUrl: "",
  openaiApiKey: "",
  openaiModel: "tts-1",
  openaiVoice: "alloy",
  deepgramBaseUrl: "https://api.deepgram.com",
  deepgramApiKey: "",
  deepgramVoice: "aura-2-thalia-en",
  rate: 1.0,
  pitch: 0,
  volume: 1.0,
  sentencePauseMs: 200,
  fallbackToBrowser: true,
  cleanTextForSpeech: true,
  codeBlockMode: "skip",
  resumeBacktrack: true,
  sleepFadeOutSec: 15,
  semanticPauses: true,
  autoLanguageVoice: true,
  autoEnglishVoice: "en-US-AriaNeural",
  autoJapaneseVoice: "ja-JP-NanamiNeural",
  dialogueVoiceEnabled: false,
  dialogueVoice: "zh-CN-XiaoyiNeural",
  pronunciationRules: [],
};

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  theme: "light",
  flow: "paginated",
  fontFamily: "serif",
  customFont: "",
  cjkFont: "LXGW WenKai GB Screen",
  serifFont: "Bitter",
  sansFont: "Roboto",
  monoFont: "Fira Code",
  fontSize: 18,
  lineHeight: 1.75,
  marginHorizontal: 40,
  marginVertical: 36,
  spread: "auto",
  fontWeight: 400,
  paragraphSpacing: 0.75,
  textIndent: 0,
  textAlign: "left",
  overrideBookStyles: true,
  footerProgressMode: "chapter",
  brightness: 100,
  warmth: 0,
  keepScreenAwake: false,
  mobileGestures: {
    tapZones: "standard",
    swipeTurnPage: true,
    swipeSensitivity: "normal",
    edgeBrightnessDrag: false,
  },
  chineseConversion: "none",
  codeHighlight: true,
  customCssEnabled: false,
  customCss: "",
  textFilterRules: [],
  mobileLayout: {
    fontSize: 18,
    lineHeight: 1.75,
    marginHorizontal: 12,
    marginVertical: 28,
    spread: "none",
  },
  desktopLayout: {
    fontSize: 18,
    lineHeight: 1.75,
    marginHorizontal: 40,
    marginVertical: 36,
    spread: "auto",
  },
};

export const DEFAULT_AI_SETTINGS: AiSettings = {
  baseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  systemPrompt:
    "你是一位博学、克制且善于启发思考的电子书伴读助手。请结合书籍上下文，用清晰、自然的中文回答读者的问题。",
  spoilerGranularity: "sentence",
  profiles: [
    {
      id: "default",
      name: "默认模型",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      model: "gpt-4o-mini",
    },
  ],
  activeProfileId: "default",
};

// ─── Phase 12: Reading Stats, Lookup / Bilingual & Backup ────────────

export interface ReadingDailyStat {
  date: string; // YYYY-MM-DD
  seconds: number;
  pages: number;
  booksCount: number;
}

export interface ReadingTopBookStat {
  bookId: string;
  title: string;
  author: string;
  format: BookFormat;
  hasCover: boolean;
  totalSeconds: number;
  totalPages: number;
  percentage: number;
  lastReadAt: number;
}

export interface ReadingStatsSummary {
  totalSeconds: number;
  todaySeconds: number;
  weekSeconds: number;
  monthSeconds: number;
  currentStreakDays: number;
  longestStreakDays: number;
  activeDays: number;
  totalBooks: number;
  booksFinished: number;
  booksReading: number;
  daily: ReadingDailyStat[];
  topBooks: ReadingTopBookStat[];
}

export type LookupMode = "dictionary" | "translate" | "encyclopedia";
export type BilingualTargetLang = "zh-CN" | "en" | "ja";

export interface LookupDefinitionGroup {
  partOfSpeech: string;
  definitions: Array<{
    definition: string;
    example?: string;
  }>;
}

export interface LookupResult {
  mode: LookupMode;
  query: string;
  source: "dictionary-api" | "ai" | "fallback";
  phonetic?: string;
  audioUrl?: string;
  translation?: string;
  summary: string;
  groups?: LookupDefinitionGroup[];
  model?: string;
}

export interface BackupRestoreReport {
  restoredBooks: number;
  skippedBooks: number;
  restoredProgress: number;
  restoredBookmarks: number;
  restoredHighlights: number;
  restoredShelves: number;
  restoredTags: number;
  restoredSessions: number;
  restoredVocab: number;
  restoredFonts: number;
  restoredSettings: boolean;
}

// ─── MCP (Model Context Protocol) Server ─────────────────────────────

export interface McpSettings {
  enabled: boolean;
  token: string;
  allowWrites: boolean;
}

export interface McpSettingsPublic {
  enabled: boolean;
  hasToken: boolean;
  tokenPreview: string;
  allowWrites: boolean;
}

export const DEFAULT_MCP_SETTINGS: McpSettings = {
  enabled: false,
  token: "",
  allowWrites: true,
};

export type McpWritePlanStatus =
  | "planned"
  | "confirmed"
  | "applying"
  | "applied"
  | "cancelled"
  | "failed";

export interface McpWritePlan {
  id: string;
  action: string;
  summary: string;
  payload: Record<string, unknown>;
  status: McpWritePlanStatus;
  result: Record<string, unknown> | null;
  error: string | null;
  created_at: number;
  confirmed_at: number | null;
  applied_at: number | null;
  expires_at: number;
}

export interface McpAuditLogEntry {
  id: string;
  plan_id: string | null;
  action: string;
  status: "applied" | "failed" | "cancelled";
  summary: string;
  entity_id: string | null;
  error: string | null;
  created_at: number;
}


