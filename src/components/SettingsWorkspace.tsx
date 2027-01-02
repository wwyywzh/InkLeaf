"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlignJustify,
  AlignLeft,
  Archive,
  ArrowLeft,
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  Columns2,
  Copy,
  Download,
  Hand,
  Headphones,
  KeyRound,
  Keyboard,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Rss,
  ScrollText,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Type,
  Upload,
  Volume2,
  X,
} from "lucide-react";
import {
  AiSettingsPublic,
  AiUsageStats,
  ChineseConversionMode,
  CustomFontInfo,
  DEEPGRAM_TTS_VOICES,
  DEFAULT_READER_SETTINGS,
  DEFAULT_TTS_SETTINGS,
  EDGE_TTS_VOICES,
  FooterProgressMode,
  KoreaderSettingsPublic,
  KoreaderSyncRecord,
  McpSettingsPublic,
  ReaderFlow,
  ReaderFont,
  ReaderSettings,
  ReaderTheme,
  TextFilterMode,
  TtsCodeBlockMode,
  TtsPronunciationRule,
  TtsProvider,
  TtsSettingsPublic,
} from "@/lib/types";
import {
  ALL_BUILTIN_FONTS,
  BuiltinFontOption,
  CJK_BUILTIN_FONTS,
  LATIN_SANS_BUILTIN_FONTS,
  LATIN_SERIF_BUILTIN_FONTS,
  MONO_BUILTIN_FONTS,
  ensureBuiltinFontsInDocument,
  getBuiltinFontStylesheetUrl,
  getCompositeReaderFontStack,
} from "@/lib/reader-fonts";
import { isSafeRegexPattern } from "@/lib/regex-safety";
import {
  formatBrowserPitch,
  preprocessTextForSpeech,
} from "@/lib/tts-preprocess";
import { McpSettingsPanel } from "./McpSettingsPanel";
import { DisplayComfortControls } from "./reader/DisplayComfortControls";

export type SettingsSectionId =
  | "reading"
  | "fonts"
  | "interaction"
  | "tts"
  | "ai"
  | "sync"
  | "security";

interface SettingsWorkspaceProps {
  mode: "page" | "modal";
  initialSection?: SettingsSectionId;
  onClose?: () => void;
  onSaved?: () => void;
}

const SECTION_GROUPS = [
  { id: "reading", label: "阅读体验" },
  { id: "extensions", label: "智能扩展" },
  { id: "system", label: "数据与系统" },
] as const;

const SECTIONS: Array<{
  id: SettingsSectionId;
  group: (typeof SECTION_GROUPS)[number]["id"];
  label: string;
  desc: string;
  icon: typeof SlidersHorizontal;
}> = [
  {
    id: "reading",
    group: "reading",
    label: "排版与外观",
    desc: "主题、版面尺寸、简繁转换、自定义 CSS 与正文过滤",
    icon: SlidersHorizontal,
  },
  {
    id: "fonts",
    group: "reading",
    label: "字体",
    desc: "正文风格、字重、15 款内置字体与本地上传",
    icon: Type,
  },
  {
    id: "interaction",
    group: "reading",
    label: "护眼与交互",
    desc: "亮度与暖色滤镜、屏幕常亮、触屏手势与快捷键",
    icon: Hand,
  },
  {
    id: "tts",
    group: "extensions",
    label: "听书语音",
    desc: "语音引擎、音效节奏、智能语种/对白配音、词典与缓存",
    icon: Headphones,
  },
  {
    id: "ai",
    group: "extensions",
    label: "AI 伴读与 MCP",
    desc: "多模型配置、提示词、Token 统计与外部 AI MCP 协议服务",
    icon: Sparkles,
  },
  {
    id: "sync",
    group: "system",
    label: "同步与书源",
    desc: "KOReader 进度互通与 OPDS 远程书库",
    icon: RefreshCw,
  },
  {
    id: "security",
    group: "system",
    label: "安全与备份",
    desc: "访问密码保护、设置 JSON 与全库 ZIP 备份恢复",
    icon: KeyRound,
  },
];

const AI_PRESETS = [
  {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
  },
  {
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
  },
  {
    label: "Ollama (本地)",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5:7b",
  },
  {
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4o-mini",
  },
];

const THEMES: Array<{
  id: ReaderTheme;
  label: string;
  bg: string;
  fg: string;
}> = [
  { id: "light", label: "素白", bg: "#ffffff", fg: "#18181b" },
  { id: "sepia", label: "纸韵", bg: "#f4ecd8", fg: "#3f3222" },
  { id: "dark", label: "墨夜", bg: "#141416", fg: "#e4e4e7" },
];

const WEIGHTS = [
  { value: 300, label: "细 300" },
  { value: 400, label: "常规 400" },
  { value: 500, label: "中等 500" },
  { value: 600, label: "半粗 600" },
];

const KEYBOARD_SHORTCUTS: Array<[string, string]> = [
  ["← / → / Space", "上一页 / 下一页"],
  ["[ / ]", "上一章 / 下一章"],
  ["T", "目录与笔记侧边栏"],
  ["/", "全书搜索"],
  ["B", "添加或取消书签"],
  ["Backspace", "返回跳转前位置"],
  ["Shift + F", "进入 / 退出全屏"],
  ["?", "打开快捷键帮助面板"],
];

function FontChoiceGroup({
  title,
  activeGroupBadge,
  options,
  selectedId,
  onSelect,
  includeSystem = true,
}: {
  title: string;
  activeGroupBadge?: string;
  options: readonly BuiltinFontOption[];
  selectedId: string;
  onSelect: (id: string) => void;
  includeSystem?: boolean;
}) {
  const isSystem = selectedId === "system";
  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 overflow-hidden flex flex-col">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/85">
        <div className="flex items-center gap-1.5 min-w-0">
          <h4 className="text-xs font-semibold text-[var(--text-ink)] truncate">
            {title}
          </h4>
          {activeGroupBadge && (
            <span className="shrink-0 px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--text-ink)] text-[10px] font-medium leading-none">
              {activeGroupBadge}
            </span>
          )}
        </div>
        {includeSystem && (
          <button
            type="button"
            onClick={() => onSelect("system")}
            className={`shrink-0 px-2 py-0.5 rounded text-[11px] border transition-colors cursor-pointer ${
              isSystem
                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:border-[var(--border-strong)]"
            }`}
          >
            系统默认
          </button>
        )}
      </div>

      <div className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-card)]">
        {options.map((opt) => {
          const active = selectedId === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onSelect(opt.id)}
              className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 text-left transition-colors cursor-pointer ${
                active
                  ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                  : "text-[var(--text-ink)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <span
                  className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                    active
                      ? "border-current bg-white/15"
                      : "border-[var(--border-strong)]"
                  }`}
                >
                  {active && <Check className="w-2.5 h-2.5" />}
                </span>
                <span className="text-xs font-medium shrink-0">{opt.label}</span>
                <span
                  style={{ fontFamily: opt.cssFamily }}
                  className={`text-xs truncate ${
                    active ? "opacity-85" : "text-[var(--text-muted)]"
                  }`}
                >
                  {opt.sample}
                </span>
              </div>
              <span
                className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] leading-none ${
                  active
                    ? "border border-current/25 text-[var(--accent-contrast)]"
                    : "bg-[var(--bg-muted)] text-[var(--text-muted)]"
                }`}
              >
                {opt.badge}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function SettingsWorkspace({
  mode,
  initialSection = "reading",
  onClose,
  onSaved,
}: SettingsWorkspaceProps) {
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [readingSubTab, setReadingSubTab] = useState<"layout" | "enhance">(
    "layout"
  );
  const [ttsSubTab, setTtsSubTab] = useState<"playback" | "advanced">(
    "playback"
  );
  const [aiSubTab, setAiSubTab] = useState<"models" | "mcp">("models");
  const [mcpEnabled, setMcpEnabled] = useState(false);
  const [mcpAllowWrites, setMcpAllowWrites] = useState(true);
  const [mcpSavedEnabled, setMcpSavedEnabled] = useState(false);
  const [mcpSavedAllowWrites, setMcpSavedAllowWrites] = useState(true);
  const [mcpSaveVersion, setMcpSaveVersion] = useState(0);
  const [mcpHasToken, setMcpHasToken] = useState(false);
  const [mcpTokenPreview, setMcpTokenPreview] = useState("");
  const handleMcpPublicSync = useCallback((pub: McpSettingsPublic) => {
    setMcpHasToken(Boolean(pub.hasToken));
    setMcpTokenPreview(pub.tokenPreview || "");
    setMcpSavedEnabled(Boolean(pub.enabled));
    setMcpSavedAllowWrites(Boolean(pub.allowWrites));
  }, []);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  // Reader & Font settings
  const [reader, setReader] = useState<ReaderSettings>(DEFAULT_READER_SETTINGS);
  const [layoutDeviceTab, setLayoutDeviceTab] = useState<"desktop" | "mobile">(
    "desktop"
  );
  const [customFonts, setCustomFonts] = useState<CustomFontInfo[]>([]);
  const [uploadingFont, setUploadingFont] = useState(false);
  const [fontError, setFontError] = useState("");
  const fontInputRef = useRef<HTMLInputElement>(null);
  const [newFilterName, setNewFilterName] = useState("");
  const [newFilterPattern, setNewFilterPattern] = useState("");
  const [newFilterMode, setNewFilterMode] = useState<TextFilterMode>("hide-paragraph");
  const [newFilterIgnoreCase, setNewFilterIgnoreCase] = useState(false);
  const [filterError, setFilterError] = useState("");

  // AI multi-model settings
  interface DraftAiProfile {
    id: string;
    name: string;
    baseUrl: string;
    model: string;
    apiKey: string;
    hasApiKey: boolean;
    apiKeyPreview: string;
    clearApiKey: boolean;
  }
  const [aiProfiles, setAiProfiles] = useState<DraftAiProfile[]>([
    {
      id: "default",
      name: "默认模型",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: "",
      hasApiKey: false,
      apiKeyPreview: "",
      clearApiKey: false,
    },
  ]);
  const [activeAiProfileId, setActiveAiProfileId] = useState("default");
  const [editingAiProfileId, setEditingAiProfileId] = useState("default");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [aiSpoilerGranularity, setAiSpoilerGranularity] = useState<
    "sentence" | "chapter"
  >("sentence");
  const [globalAiUsage, setGlobalAiUsage] = useState<AiUsageStats | null>(null);

  // TTS settings
  const [ttsProvider, setTtsProvider] = useState<TtsProvider>(
    DEFAULT_TTS_SETTINGS.provider
  );
  const [edgeVoice, setEdgeVoice] = useState(DEFAULT_TTS_SETTINGS.edgeVoice);
  const [ttsOpenaiBaseUrl, setTtsOpenaiBaseUrl] = useState("");
  const [ttsOpenaiApiKey, setTtsOpenaiApiKey] = useState("");
  const [hasTtsApiKey, setHasTtsApiKey] = useState(false);
  const [clearTtsApiKey, setClearTtsApiKey] = useState(false);
  const [ttsApiKeyPreview, setTtsApiKeyPreview] = useState("");
  const [ttsOpenaiModel, setTtsOpenaiModel] = useState(
    DEFAULT_TTS_SETTINGS.openaiModel
  );
  const [ttsOpenaiVoice, setTtsOpenaiVoice] = useState(
    DEFAULT_TTS_SETTINGS.openaiVoice
  );
  const [deepgramBaseUrl, setDeepgramBaseUrl] = useState(
    DEFAULT_TTS_SETTINGS.deepgramBaseUrl
  );
  const [deepgramApiKey, setDeepgramApiKey] = useState("");
  const [hasDeepgramApiKey, setHasDeepgramApiKey] = useState(false);
  const [clearDeepgramApiKey, setClearDeepgramApiKey] = useState(false);
  const [deepgramApiKeyPreview, setDeepgramApiKeyPreview] = useState("");
  const [deepgramVoice, setDeepgramVoice] = useState(
    DEFAULT_TTS_SETTINGS.deepgramVoice
  );
  const [ttsRate, setTtsRate] = useState(DEFAULT_TTS_SETTINGS.rate);
  const [ttsPitch, setTtsPitch] = useState(DEFAULT_TTS_SETTINGS.pitch);
  const [ttsVolume, setTtsVolume] = useState(DEFAULT_TTS_SETTINGS.volume);
  const [ttsSentencePauseMs, setTtsSentencePauseMs] = useState(
    DEFAULT_TTS_SETTINGS.sentencePauseMs
  );
  const [ttsFallbackToBrowser, setTtsFallbackToBrowser] = useState(
    DEFAULT_TTS_SETTINGS.fallbackToBrowser
  );
  const [ttsCleanTextForSpeech, setTtsCleanTextForSpeech] = useState(
    DEFAULT_TTS_SETTINGS.cleanTextForSpeech
  );
  const [ttsCodeBlockMode, setTtsCodeBlockMode] = useState<TtsCodeBlockMode>(
    DEFAULT_TTS_SETTINGS.codeBlockMode
  );
  const [ttsResumeBacktrack, setTtsResumeBacktrack] = useState(
    DEFAULT_TTS_SETTINGS.resumeBacktrack
  );
  const [ttsSleepFadeOutSec, setTtsSleepFadeOutSec] = useState(
    DEFAULT_TTS_SETTINGS.sleepFadeOutSec
  );
  const [ttsSemanticPauses, setTtsSemanticPauses] = useState(
    DEFAULT_TTS_SETTINGS.semanticPauses
  );
  const [ttsAutoLanguageVoice, setTtsAutoLanguageVoice] = useState(
    DEFAULT_TTS_SETTINGS.autoLanguageVoice
  );
  const [ttsAutoEnglishVoice, setTtsAutoEnglishVoice] = useState(
    DEFAULT_TTS_SETTINGS.autoEnglishVoice
  );
  const [ttsAutoJapaneseVoice, setTtsAutoJapaneseVoice] = useState(
    DEFAULT_TTS_SETTINGS.autoJapaneseVoice
  );
  const [ttsDialogueVoiceEnabled, setTtsDialogueVoiceEnabled] = useState(
    DEFAULT_TTS_SETTINGS.dialogueVoiceEnabled
  );
  const [ttsDialogueVoice, setTtsDialogueVoice] = useState(
    DEFAULT_TTS_SETTINGS.dialogueVoice
  );
  const [ttsPronunciationRules, setTtsPronunciationRules] = useState<
    TtsPronunciationRule[]
  >(DEFAULT_TTS_SETTINGS.pronunciationRules);
  const [newPronPattern, setNewPronPattern] = useState("");
  const [newPronReplacement, setNewPronReplacement] = useState("");
  const [newPronIsRegex, setNewPronIsRegex] = useState(false);
  const [pronRuleError, setPronRuleError] = useState("");
  const [ttsPreviewText, setTtsPreviewText] = useState(
    "墨笺听书试听：纸墨留香，静享阅读时光。"
  );
  const [ttsPreviewing, setTtsPreviewing] = useState(false);
  const [ttsPreviewError, setTtsPreviewError] = useState("");
  const [ttsCacheStats, setTtsCacheStats] = useState<{
    files: number;
    totalBytes: number;
    memoryEntries: number;
  } | null>(null);
  const [clearingTtsCache, setClearingTtsCache] = useState(false);
  const ttsPreviewAudioRef = useRef<HTMLAudioElement | null>(null);
  const ttsPreviewUrlRef = useRef<string | null>(null);
  const ttsPreviewSessionRef = useRef(0);
  const ttsPreviewUsingSpeechRef = useRef(false);

  // Security / password & backup settings
  const [hasPassword, setHasPassword] = useState(false);
  const [envPasswordLocked, setEnvPasswordLocked] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [backupIncludeSecrets, setBackupIncludeSecrets] = useState(false);
  const [exportingKind, setExportingKind] = useState<"settings" | "library" | null>(
    null
  );
  const [importingSettings, setImportingSettings] = useState(false);
  const [importingLibrary, setImportingLibrary] = useState(false);
  const [backupNotice, setBackupNotice] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);
  const settingsImportInputRef = useRef<HTMLInputElement | null>(null);
  const libraryImportInputRef = useRef<HTMLInputElement | null>(null);

  async function handleExportBackup(kind: "settings" | "library") {
    setExportingKind(kind);
    setBackupNotice(null);
    try {
      const url = `/api/backup/${kind}${
        backupIncludeSecrets ? "?includeSecrets=1" : ""
      }`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(
          errData.error ||
            (res.status === 401
              ? "登录会话已过期，请刷新页面重新登录"
              : `导出失败 (HTTP ${res.status})`)
        );
      }
      const blob = await res.blob();
      const cd = res.headers.get("content-disposition") || "";
      const nameMatch = cd.match(/filename="([^"]+)"/i);
      const fallbackName =
        kind === "settings"
          ? "inkleaf-settings-backup.json"
          : "inkleaf-library-backup.zip";
      const fileName = nameMatch?.[1] || fallbackName;
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
      setBackupNotice({
        type: "ok",
        text:
          kind === "settings"
            ? `已导出设置备份文件 ${fileName}`
            : `已导出全库完整备份 ${fileName}`,
      });
    } catch (err) {
      setBackupNotice({
        type: "err",
        text: err instanceof Error ? err.message : "导出备份失败",
      });
    } finally {
      setExportingKind(null);
    }
  }

  async function handleImportSettingsFile(file: File) {
    setImportingSettings(true);
    setBackupNotice(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/backup/settings", {
        method: "POST",
        body: form,
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        report?: Record<string, number>;
      };
      if (!res.ok) {
        throw new Error(data.error || `导入设置失败 (HTTP ${res.status})`);
      }
      const r = data.report || {};
      setBackupNotice({
        type: "ok",
        text: `设置导入成功（书架 +${r.mergedShelves ?? 0}，标签 +${r.mergedTags ?? 0}，OPDS +${r.mergedOpdsSources ?? 0}），正在刷新页面配置…`,
      });
      onSaved?.();
      setTimeout(() => {
        if (typeof window !== "undefined") window.location.reload();
      }, 900);
    } catch (err) {
      setBackupNotice({
        type: "err",
        text: err instanceof Error ? err.message : "导入设置失败",
      });
    } finally {
      setImportingSettings(false);
      if (settingsImportInputRef.current) {
        settingsImportInputRef.current.value = "";
      }
    }
  }

  async function handleImportLibraryZip(file: File) {
    setImportingLibrary(true);
    setBackupNotice(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/backup/library", {
        method: "POST",
        body: form,
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        report?: Record<string, number | boolean>;
      };
      if (!res.ok) {
        throw new Error(data.error || `恢复全库备份失败 (HTTP ${res.status})`);
      }
      const r = data.report || {};
      setBackupNotice({
        type: "ok",
        text: `全库恢复完成：新增书籍 ${r.restoredBooks ?? 0} 本（跳过已有 ${r.skippedBooks ?? 0} 本），恢复进度 ${r.restoredProgress ?? 0} 条、划线 ${r.restoredHighlights ?? 0} 条、书签 ${r.restoredBookmarks ?? 0} 条、阅读统计 ${r.restoredSessions ?? 0} 条、字体 ${r.restoredFonts ?? 0} 款${r.restoredSettings ? "，正在刷新配置…" : "。"}`,
      });
      onSaved?.();
      if (r.restoredSettings) {
        setTimeout(() => {
          if (typeof window !== "undefined") window.location.reload();
        }, 1200);
      }
    } catch (err) {
      setBackupNotice({
        type: "err",
        text: err instanceof Error ? err.message : "恢复全库备份失败",
      });
    } finally {
      setImportingLibrary(false);
      if (libraryImportInputRef.current) {
        libraryImportInputRef.current.value = "";
      }
    }
  }

  // KOReader progress sync (kosync) settings
  const [koEnabled, setKoEnabled] = useState(true);
  const [koUsername, setKoUsername] = useState("inkleaf");
  const [koHasPassword, setKoHasPassword] = useState(false);
  const [koPassword, setKoPassword] = useState("");
  const [koClearPassword, setKoClearPassword] = useState(false);
  const [koAllowReg, setKoAllowReg] = useState(true);
  const [koServerUrl, setKoServerUrl] = useState("");
  const [koCopiedUrl, setKoCopiedUrl] = useState(false);
  const [opdsServerUrl, setOpdsServerUrl] = useState("");
  const [opdsCopiedUrl, setOpdsCopiedUrl] = useState(false);
  const [koRecords, setKoRecords] = useState<KoreaderSyncRecord[]>([]);

  const [statusMsg, setStatusMsg] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setKoServerUrl(`${window.location.origin}/api/koreader`);
      setOpdsServerUrl(`${window.location.origin}/api/opds`);
      if (window.innerWidth < 640) {
        setLayoutDeviceTab("mobile");
      }
    }
  }, []);

  function stopTtsPreview() {
    ttsPreviewSessionRef.current += 1;
    if (ttsPreviewAudioRef.current) {
      ttsPreviewAudioRef.current.pause();
      ttsPreviewAudioRef.current.removeAttribute("src");
      ttsPreviewAudioRef.current.load();
    }
    if (ttsPreviewUrlRef.current) {
      URL.revokeObjectURL(ttsPreviewUrlRef.current);
      ttsPreviewUrlRef.current = null;
    }
    if (
      ttsPreviewUsingSpeechRef.current &&
      typeof window !== "undefined" &&
      "speechSynthesis" in window
    ) {
      window.speechSynthesis.cancel();
    }
    ttsPreviewUsingSpeechRef.current = false;
    setTtsPreviewing(false);
  }

  useEffect(() => {
    return () => {
      stopTtsPreview();
    };
  }, []);

  function copyToClipboard(val: string, onDone: () => void) {
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      navigator.clipboard.writeText(val).then(onDone).catch(() => {});
    } else {
      const ta = document.createElement("textarea");
      ta.value = val;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      onDone();
    }
  }

  function hydrateAiProfilesFromPublic(ai: AiSettingsPublic) {
    const mapped: DraftAiProfile[] =
      Array.isArray(ai.profiles) && ai.profiles.length > 0
        ? ai.profiles.map((p) => ({
            id: p.id,
            name: p.name,
            baseUrl: p.baseUrl,
            model: p.model,
            apiKey: "",
            hasApiKey: p.hasApiKey,
            apiKeyPreview: p.apiKeyPreview,
            clearApiKey: false,
          }))
        : [
            {
              id: "default",
              name: ai.model || "默认模型",
              baseUrl: ai.baseUrl,
              model: ai.model,
              apiKey: "",
              hasApiKey: ai.hasApiKey,
              apiKeyPreview: ai.apiKeyPreview,
              clearApiKey: false,
            },
          ];
    setAiProfiles(mapped);
    const activeId = ai.activeProfileId || mapped[0].id;
    setActiveAiProfileId(activeId);
    setEditingAiProfileId((prev) =>
      mapped.some((p) => p.id === prev) ? prev : activeId
    );
    setSystemPrompt(ai.systemPrompt);
    setAiSpoilerGranularity(
      ai.spoilerGranularity === "chapter" ? "chapter" : "sentence"
    );
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setStatusMsg(null);
    setTtsOpenaiApiKey("");
    setClearTtsApiKey(false);
    setDeepgramApiKey("");
    setClearDeepgramApiKey(false);
    setNewPassword("");
    setClearPassword(false);
    setKoPassword("");
    setKoClearPassword(false);

    Promise.all([
      fetch("/api/settings", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/fonts", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : { fonts: [] }))
        .catch(() => ({ fonts: [] })),
      fetch("/api/ai/sessions", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : { usage: null }))
        .catch(() => ({ usage: null })),
      fetch("/api/koreader/status", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : { records: [] }))
        .catch(() => ({ records: [] })),
      fetch("/api/tts/cache", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ])
      .then(
        ([data, fontsData, aiUsageData, koStatusData, cacheStatsData]: [
          {
            reader?: ReaderSettings;
            ai?: AiSettingsPublic;
            tts?: TtsSettingsPublic;
            koreader?: KoreaderSettingsPublic;
            mcp?: McpSettingsPublic;
            hasPassword?: boolean;
            envPasswordLocked?: boolean;
          },
          { fonts?: CustomFontInfo[] },
          { usage?: AiUsageStats | null },
          { records?: KoreaderSyncRecord[] },
          { files: number; totalBytes: number; memoryEntries: number } | null,
        ]) => {
          if (cancelled) return;
          if (data.reader) {
            setReader({
              ...DEFAULT_READER_SETTINGS,
              ...data.reader,
              mobileGestures: {
                ...DEFAULT_READER_SETTINGS.mobileGestures!,
                ...(data.reader.mobileGestures || {}),
              },
              mobileLayout: {
                ...DEFAULT_READER_SETTINGS.mobileLayout,
                ...(data.reader.mobileLayout || {}),
              },
              desktopLayout: {
                ...DEFAULT_READER_SETTINGS.desktopLayout,
                ...(data.reader.desktopLayout || {}),
              },
            });
          }
          setCustomFonts(fontsData.fonts || []);
          if (data.ai) {
            hydrateAiProfilesFromPublic(data.ai);
          }
          if (aiUsageData?.usage) {
            setGlobalAiUsage(aiUsageData.usage);
          }
          if (data.koreader) {
            setKoEnabled(Boolean(data.koreader.enabled));
            setKoUsername(data.koreader.username || "inkleaf");
            setKoHasPassword(Boolean(data.koreader.hasPassword));
            setKoAllowReg(Boolean(data.koreader.allowRegistration));
          }
          if (data.mcp) {
            setMcpEnabled(Boolean(data.mcp.enabled));
            setMcpAllowWrites(Boolean(data.mcp.allowWrites));
            setMcpSavedEnabled(Boolean(data.mcp.enabled));
            setMcpSavedAllowWrites(Boolean(data.mcp.allowWrites));
            setMcpHasToken(Boolean(data.mcp.hasToken));
            setMcpTokenPreview(data.mcp.tokenPreview || "");
          }
          if (Array.isArray(koStatusData?.records)) {
            setKoRecords(koStatusData.records);
          }
          if (cacheStatsData && typeof cacheStatsData.files === "number") {
            setTtsCacheStats(cacheStatsData);
          }
          if (data.tts) {
            setTtsProvider(data.tts.provider);
            setEdgeVoice(data.tts.edgeVoice);
            setTtsOpenaiBaseUrl(data.tts.openaiBaseUrl);
            setHasTtsApiKey(data.tts.hasOpenaiApiKey);
            setTtsApiKeyPreview(data.tts.openaiApiKeyPreview);
            setTtsOpenaiModel(data.tts.openaiModel);
            setTtsOpenaiVoice(data.tts.openaiVoice);
            setDeepgramBaseUrl(data.tts.deepgramBaseUrl);
            setHasDeepgramApiKey(data.tts.hasDeepgramApiKey);
            setDeepgramApiKeyPreview(data.tts.deepgramApiKeyPreview);
            setDeepgramVoice(data.tts.deepgramVoice);
            setTtsRate(data.tts.rate);
            setTtsPitch(data.tts.pitch ?? DEFAULT_TTS_SETTINGS.pitch);
            setTtsVolume(data.tts.volume ?? DEFAULT_TTS_SETTINGS.volume);
            setTtsSentencePauseMs(
              data.tts.sentencePauseMs ?? DEFAULT_TTS_SETTINGS.sentencePauseMs
            );
            setTtsFallbackToBrowser(
              data.tts.fallbackToBrowser ??
                DEFAULT_TTS_SETTINGS.fallbackToBrowser
            );
            setTtsCleanTextForSpeech(
              data.tts.cleanTextForSpeech ??
                DEFAULT_TTS_SETTINGS.cleanTextForSpeech
            );
            setTtsCodeBlockMode(
              data.tts.codeBlockMode ?? DEFAULT_TTS_SETTINGS.codeBlockMode
            );
            setTtsResumeBacktrack(
              data.tts.resumeBacktrack ?? DEFAULT_TTS_SETTINGS.resumeBacktrack
            );
            setTtsSleepFadeOutSec(
              data.tts.sleepFadeOutSec ?? DEFAULT_TTS_SETTINGS.sleepFadeOutSec
            );
            setTtsSemanticPauses(
              data.tts.semanticPauses ?? DEFAULT_TTS_SETTINGS.semanticPauses
            );
            setTtsAutoLanguageVoice(
              data.tts.autoLanguageVoice ??
                DEFAULT_TTS_SETTINGS.autoLanguageVoice
            );
            setTtsAutoEnglishVoice(
              data.tts.autoEnglishVoice ?? DEFAULT_TTS_SETTINGS.autoEnglishVoice
            );
            setTtsAutoJapaneseVoice(
              data.tts.autoJapaneseVoice ??
                DEFAULT_TTS_SETTINGS.autoJapaneseVoice
            );
            setTtsDialogueVoiceEnabled(
              data.tts.dialogueVoiceEnabled ??
                DEFAULT_TTS_SETTINGS.dialogueVoiceEnabled
            );
            setTtsDialogueVoice(
              data.tts.dialogueVoice ?? DEFAULT_TTS_SETTINGS.dialogueVoice
            );
            setTtsPronunciationRules(
              Array.isArray(data.tts.pronunciationRules)
                ? data.tts.pronunciationRules
                : DEFAULT_TTS_SETTINGS.pronunciationRules
            );
          }
          setHasPassword(Boolean(data.hasPassword));
          setEnvPasswordLocked(Boolean(data.envPasswordLocked));
        }
      )
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Load built-in font stylesheets when visiting the Fonts section so live previews render accurately
  useEffect(() => {
    if (section !== "fonts" || typeof document === "undefined") return;
    const urls = ALL_BUILTIN_FONTS.map((f) =>
      getBuiltinFontStylesheetUrl(f.id)
    ).filter((u): u is string => Boolean(u));
    ensureBuiltinFontsInDocument(document, urls);
  }, [section]);

  // Also inject selected custom font for live preview if active
  useEffect(() => {
    if (section !== "fonts" || typeof document === "undefined") return;
    const existing = document.getElementById("inkleaf-settings-custom-font");
    if (reader.fontFamily !== "custom" || !reader.customFont) {
      existing?.remove();
      return;
    }
    const font = customFonts.find((f) => f.file === reader.customFont);
    if (!font) {
      existing?.remove();
      return;
    }
    const lower = font.file.toLowerCase();
    const fmt = lower.endsWith(".woff2")
      ? "woff2"
      : lower.endsWith(".woff")
      ? "woff"
      : lower.endsWith(".otf")
      ? "opentype"
      : "truetype";
    const css = `@font-face { font-family: "InkLeafSettingsCustomFont"; src: url("${font.url}") format("${fmt}"); font-display: swap; }`;
    if (existing) {
      existing.textContent = css;
    } else {
      const style = document.createElement("style");
      style.id = "inkleaf-settings-custom-font";
      style.textContent = css;
      document.head.appendChild(style);
    }
  }, [section, reader.fontFamily, reader.customFont, customFonts]);

  const activeLayout =
    layoutDeviceTab === "mobile"
      ? {
          fontSize: reader.mobileLayout?.fontSize ?? reader.fontSize ?? 18,
          lineHeight: reader.mobileLayout?.lineHeight ?? reader.lineHeight ?? 1.75,
          marginHorizontal:
            reader.mobileLayout?.marginHorizontal ?? reader.marginHorizontal ?? 12,
          marginVertical:
            reader.mobileLayout?.marginVertical ?? reader.marginVertical ?? 28,
          spread: "none" as const,
        }
      : {
          fontSize: reader.desktopLayout?.fontSize ?? reader.fontSize ?? 18,
          lineHeight:
            reader.desktopLayout?.lineHeight ?? reader.lineHeight ?? 1.75,
          marginHorizontal:
            reader.desktopLayout?.marginHorizontal ??
            reader.marginHorizontal ??
            40,
          marginVertical:
            reader.desktopLayout?.marginVertical ?? reader.marginVertical ?? 36,
          spread: reader.desktopLayout?.spread ?? reader.spread ?? "auto",
        };

  function updateActiveLayout(
    patch: Partial<{
      fontSize: number;
      lineHeight: number;
      marginHorizontal: number;
      marginVertical: number;
      spread: "auto" | "none";
    }>
  ) {
    setReader((prev) => {
      if (layoutDeviceTab === "mobile") {
        return {
          ...prev,
          mobileLayout: {
            ...(prev.mobileLayout || {}),
            ...patch,
            spread: "none",
          },
        };
      }
      return {
        ...prev,
        ...patch,
        desktopLayout: {
          ...(prev.desktopLayout || {}),
          ...patch,
        },
      };
    });
  }

  async function handleUploadFont(file: File) {
    setUploadingFont(true);
    setFontError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/fonts", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFontError(data.error || "字体上传失败");
        return;
      }
      setCustomFonts(data.fonts || []);
      if (data.font?.file) {
        setReader((prev) => ({
          ...prev,
          fontFamily: "custom",
          customFont: data.font.file,
        }));
      }
    } catch {
      setFontError("网络异常，字体上传失败");
    } finally {
      setUploadingFont(false);
      if (fontInputRef.current) fontInputRef.current.value = "";
    }
  }

  async function handleDeleteFont(file: string) {
    setFontError("");
    try {
      const res = await fetch(`/api/fonts?file=${encodeURIComponent(file)}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFontError(data.error || "删除字体失败");
        return;
      }
      setCustomFonts(data.fonts || []);
      if (reader.customFont === file) {
        setReader((prev) => ({
          ...prev,
          fontFamily: "serif",
          customFont: "",
        }));
      }
    } catch {
      setFontError("网络异常，字体删除失败");
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    try {
      const payload: Record<string, unknown> = {
        reader: {
          theme: reader.theme,
          flow: reader.flow,
          fontFamily: reader.fontFamily,
          customFont: reader.customFont,
          cjkFont: reader.cjkFont,
          serifFont: reader.serifFont,
          sansFont: reader.sansFont,
          monoFont: reader.monoFont,
          fontWeight: reader.fontWeight,
          paragraphSpacing: reader.paragraphSpacing,
          textIndent: reader.textIndent,
          textAlign: reader.textAlign,
          overrideBookStyles: reader.overrideBookStyles,
          footerProgressMode: reader.footerProgressMode || "chapter",
          brightness: reader.brightness ?? 100,
          warmth: reader.warmth ?? 0,
          keepScreenAwake: reader.keepScreenAwake ?? false,
          mobileGestures: reader.mobileGestures,
          chineseConversion: reader.chineseConversion || "none",
          codeHighlight: reader.codeHighlight ?? true,
          customCssEnabled: Boolean(reader.customCssEnabled),
          customCss: reader.customCss || "",
          textFilterRules: reader.textFilterRules || [],
          mobileLayout: reader.mobileLayout,
          desktopLayout: reader.desktopLayout,
        },
        ai: {
          systemPrompt,
          spoilerGranularity: aiSpoilerGranularity,
          activeProfileId: activeAiProfileId,
          profiles: aiProfiles.map((p) => ({
            id: p.id,
            name: p.name.trim() || p.model.trim() || "自定义模型",
            baseUrl: p.baseUrl.trim(),
            model: p.model.trim(),
            ...(p.clearApiKey
              ? { clearApiKey: true }
              : p.apiKey.trim()
              ? { apiKey: p.apiKey.trim() }
              : {}),
          })),
        },
        tts: {
          provider: ttsProvider,
          edgeVoice,
          openaiBaseUrl: ttsOpenaiBaseUrl,
          openaiModel: ttsOpenaiModel,
          openaiVoice: ttsOpenaiVoice,
          deepgramBaseUrl,
          deepgramVoice,
          rate: ttsRate,
          pitch: ttsPitch,
          volume: ttsVolume,
          sentencePauseMs: ttsSentencePauseMs,
          fallbackToBrowser: ttsFallbackToBrowser,
          cleanTextForSpeech: ttsCleanTextForSpeech,
          codeBlockMode: ttsCodeBlockMode,
          resumeBacktrack: ttsResumeBacktrack,
          sleepFadeOutSec: ttsSleepFadeOutSec,
          semanticPauses: ttsSemanticPauses,
          autoLanguageVoice: ttsAutoLanguageVoice,
          autoEnglishVoice: ttsAutoEnglishVoice,
          autoJapaneseVoice: ttsAutoJapaneseVoice,
          dialogueVoiceEnabled: ttsDialogueVoiceEnabled,
          dialogueVoice: ttsDialogueVoice,
          pronunciationRules: ttsPronunciationRules,
          ...(clearTtsApiKey
            ? { clearOpenaiApiKey: true }
            : ttsOpenaiApiKey.trim()
            ? { openaiApiKey: ttsOpenaiApiKey.trim() }
            : {}),
          ...(clearDeepgramApiKey
            ? { clearDeepgramApiKey: true }
            : deepgramApiKey.trim()
            ? { deepgramApiKey: deepgramApiKey.trim() }
            : {}),
        },
        koreader: {
          enabled: koEnabled,
          username: koUsername.trim() || "inkleaf",
          allowRegistration: koAllowReg,
          ...(koClearPassword
            ? { clearPassword: true }
            : koPassword.trim()
            ? { password: koPassword.trim() }
            : {}),
        },
        mcp: {
          enabled: mcpEnabled,
          allowWrites: mcpAllowWrites,
        },
      };
      if (!envPasswordLocked) {
        if (clearPassword) {
          payload.accessPassword = "";
        } else if (newPassword.trim()) {
          payload.accessPassword = newPassword.trim();
        }
      }

      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg({ type: "err", text: data.error || "保存失败" });
        return;
      }
      if (data.reader) {
        setReader({ ...DEFAULT_READER_SETTINGS, ...data.reader });
      }
      if (data.ai) {
        hydrateAiProfilesFromPublic(data.ai);
      }
      if (data.tts) {
        setHasTtsApiKey(data.tts.hasOpenaiApiKey);
        setTtsApiKeyPreview(data.tts.openaiApiKeyPreview);
        setHasDeepgramApiKey(data.tts.hasDeepgramApiKey);
        setDeepgramApiKeyPreview(data.tts.deepgramApiKeyPreview);
        if (Array.isArray(data.tts.pronunciationRules)) {
          setTtsPronunciationRules(data.tts.pronunciationRules);
        }
      }
      if (data.koreader) {
        setKoEnabled(Boolean(data.koreader.enabled));
        setKoUsername(data.koreader.username || "inkleaf");
        setKoHasPassword(Boolean(data.koreader.hasPassword));
        setKoAllowReg(Boolean(data.koreader.allowRegistration));
      }
      if (data.mcp) {
        setMcpEnabled(Boolean(data.mcp.enabled));
        setMcpAllowWrites(Boolean(data.mcp.allowWrites));
        setMcpSavedEnabled(Boolean(data.mcp.enabled));
        setMcpSavedAllowWrites(Boolean(data.mcp.allowWrites));
        setMcpHasToken(Boolean(data.mcp.hasToken));
        setMcpTokenPreview(data.mcp.tokenPreview || "");
        setMcpSaveVersion((v) => v + 1);
      }
      setHasPassword(Boolean(data.hasPassword));
      setTtsOpenaiApiKey("");
      setClearTtsApiKey(false);
      setDeepgramApiKey("");
      setClearDeepgramApiKey(false);
      setNewPassword("");
      setClearPassword(false);
      setKoPassword("");
      setKoClearPassword(false);
      setStatusMsg({ type: "ok", text: "设置已保存到本地 SQLite" });
      onSaved?.();
    } catch {
      setStatusMsg({ type: "err", text: "网络请求失败" });
    } finally {
      setSaving(false);
    }
  }

  async function handleTtsPreview() {
    if (ttsPreviewing) {
      stopTtsPreview();
      return;
    }
    const sample = ttsPreviewText.trim() || "墨笺听书试听：纸墨留香，静享阅读时光。";
    stopTtsPreview();
    const session = ++ttsPreviewSessionRef.current;
    setTtsPreviewing(true);
    setTtsPreviewError("");

    if (ttsProvider === "browser") {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        setTtsPreviewing(false);
        setTtsPreviewError("当前浏览器不支持原生 Web Speech API");
        return;
      }
      const spoken = preprocessTextForSpeech(sample, {
        cleanTextForSpeech: ttsCleanTextForSpeech,
        pronunciationRules: ttsPronunciationRules,
      });
      if (!spoken) {
        setTtsPreviewing(false);
        setTtsPreviewError("试听文本经清理后为空，请输入可读文字");
        return;
      }
      ttsPreviewUsingSpeechRef.current = true;
      const u = new SpeechSynthesisUtterance(spoken);
      u.rate = ttsRate;
      u.pitch = formatBrowserPitch(ttsPitch);
      u.volume = Math.max(0.2, Math.min(1, ttsVolume));
      u.lang = /[\u4e00-\u9fa5]/.test(spoken) ? "zh-CN" : "en-US";
      u.onend = () => {
        if (ttsPreviewSessionRef.current === session) {
          ttsPreviewUsingSpeechRef.current = false;
          setTtsPreviewing(false);
        }
      };
      u.onerror = () => {
        if (ttsPreviewSessionRef.current === session) {
          ttsPreviewUsingSpeechRef.current = false;
          setTtsPreviewing(false);
        }
      };
      window.speechSynthesis.speak(u);
      return;
    }

    try {
      const voice =
        ttsProvider === "edge"
          ? edgeVoice
          : ttsProvider === "deepgram"
          ? deepgramVoice
          : ttsOpenaiVoice;
      const res = await fetch("/api/tts/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: sample,
          provider: ttsProvider,
          voice,
          rate: ttsRate,
          pitch: ttsPitch,
          preview: true,
          cleanTextForSpeech: ttsCleanTextForSpeech,
          pronunciationRules: ttsPronunciationRules,
          ...(ttsProvider === "openai"
            ? {
                openaiBaseUrl: ttsOpenaiBaseUrl.trim() || undefined,
                openaiApiKey: ttsOpenaiApiKey.trim() || undefined,
                openaiModel: ttsOpenaiModel.trim() || undefined,
              }
            : {}),
          ...(ttsProvider === "deepgram"
            ? {
                deepgramBaseUrl: deepgramBaseUrl.trim() || undefined,
                deepgramApiKey: deepgramApiKey.trim() || undefined,
              }
            : {}),
        }),
      });
      if (ttsPreviewSessionRef.current !== session) return;
      if (res.status === 204 || res.headers.get("X-TTS-Empty") === "1") {
        stopTtsPreview();
        setTtsPreviewError("试听文本经清理后为空，请输入可读文字");
        return;
      }
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || `试听失败 (${res.status})`);
      }
      const headerRate = Number(res.headers.get("X-TTS-Audio-Rate"));
      const appliedRate =
        Number.isFinite(headerRate) && headerRate > 0 ? headerRate : ttsRate;
      const blob = await res.blob();
      if (ttsPreviewSessionRef.current !== session) return;
      const url = URL.createObjectURL(blob);
      ttsPreviewUrlRef.current = url;
      if (!ttsPreviewAudioRef.current) {
        ttsPreviewAudioRef.current = new Audio();
      }
      const audio = ttsPreviewAudioRef.current;
      const playbackRate =
        appliedRate > 0
          ? Math.max(0.5, Math.min(2.5, ttsRate / appliedRate))
          : 1;
      audio.defaultPlaybackRate = playbackRate;
      audio.volume = Math.max(0.2, Math.min(1, ttsVolume));
      audio.src = url;
      audio.playbackRate = playbackRate;
      audio.onended = () => {
        if (ttsPreviewSessionRef.current === session) stopTtsPreview();
      };
      audio.onerror = () => {
        if (ttsPreviewSessionRef.current === session) stopTtsPreview();
      };
      await audio.play();
    } catch (err) {
      if (ttsPreviewSessionRef.current !== session) return;
      stopTtsPreview();
      setTtsPreviewError(err instanceof Error ? err.message : "试听失败");
    }
  }

  async function handleRefreshTtsCache() {
    try {
      const r = await fetch("/api/tts/cache", { cache: "no-store" });
      if (r.ok) {
        const st = await r.json();
        setTtsCacheStats(st);
      }
    } catch {
      // ignore
    }
  }

  async function handleClearTtsCache() {
    setClearingTtsCache(true);
    try {
      const r = await fetch("/api/tts/cache", { method: "DELETE" });
      if (r.ok) {
        const d = await r.json();
        if (d.stats) setTtsCacheStats(d.stats);
        setStatusMsg({
          type: "ok",
          text: `已清理 ${d.removedFiles ?? 0} 条缓存音频`,
        });
      }
    } catch {
      setStatusMsg({ type: "err", text: "清理 TTS 缓存失败" });
    } finally {
      setClearingTtsCache(false);
    }
  }

  function handleAddPronunciationRule(preset?: {
    pattern: string;
    replacement: string;
    isRegex?: boolean;
  }) {
    const pattern = (preset ? preset.pattern : newPronPattern).trim();
    const replacement = preset ? preset.replacement : newPronReplacement;
    const isRegex = preset ? Boolean(preset.isRegex) : newPronIsRegex;
    setPronRuleError("");

    if (!pattern) {
      setPronRuleError("请输入需要替换的原词或正则");
      return;
    }
    if (ttsPronunciationRules.length >= 50) {
      setPronRuleError("最多可添加 50 条发音替换规则");
      return;
    }
    if (isRegex) {
      if (!isSafeRegexPattern(pattern)) {
        setPronRuleError("正则包含高风险嵌套量词，请简化表达式");
        return;
      }
      try {
        new RegExp(pattern, "g");
      } catch {
        setPronRuleError("正则表达式语法无效");
        return;
      }
    }
    if (
      ttsPronunciationRules.some(
        (r) => r.pattern === pattern && r.isRegex === isRegex
      )
    ) {
      setPronRuleError("该替换规则已存在");
      return;
    }

    setTtsPronunciationRules((prev) => [
      ...prev,
      {
        id: `pron-${Date.now()}-${prev.length}`,
        pattern,
        replacement,
        isRegex,
        enabled: true,
      },
    ]);
    if (!preset) {
      setNewPronPattern("");
      setNewPronReplacement("");
      setNewPronIsRegex(false);
    }
  }

  const editingAiProfile =
    aiProfiles.find((p) => p.id === editingAiProfileId) || aiProfiles[0];

  function updateEditingAiProfile(
    patch: Partial<{
      name: string;
      baseUrl: string;
      model: string;
      apiKey: string;
      clearApiKey: boolean;
    }>
  ) {
    if (!editingAiProfile) return;
    setAiProfiles((prev) =>
      prev.map((p) => (p.id === editingAiProfile.id ? { ...p, ...patch } : p))
    );
  }

  function handleAddAiProfile() {
    if (aiProfiles.length >= 20) return;
    const newId = `profile-${Date.now().toString(36)}`;
    const nextProfile = {
      id: newId,
      name: `模型配置 ${aiProfiles.length + 1}`,
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: "",
      hasApiKey: false,
      apiKeyPreview: "",
      clearApiKey: false,
    };
    setAiProfiles((prev) => [...prev, nextProfile]);
    setEditingAiProfileId(newId);
  }

  function handleDeleteAiProfile(id: string) {
    if (aiProfiles.length <= 1) return;
    const remaining = aiProfiles.filter((p) => p.id !== id);
    setAiProfiles(remaining);
    if (editingAiProfileId === id) {
      setEditingAiProfileId(remaining[0].id);
    }
    if (activeAiProfileId === id) {
      setActiveAiProfileId(remaining[0].id);
    }
  }

  async function handleTestAi() {
    if (!editingAiProfile) return;
    setTesting(true);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profileId: editingAiProfile.id,
          baseUrl: editingAiProfile.baseUrl,
          model: editingAiProfile.model,
          clearApiKey: editingAiProfile.clearApiKey,
          ...(editingAiProfile.apiKey.trim()
            ? { apiKey: editingAiProfile.apiKey.trim() }
            : {}),
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setStatusMsg({
          type: "ok",
          text: `「${editingAiProfile.name}」连接成功（回复：${String(
            data.reply
          ).slice(0, 40)}）`,
        });
      } else {
        setStatusMsg({ type: "err", text: data.error || "连接测试失败" });
      }
    } catch {
      setStatusMsg({ type: "err", text: "测试请求失败" });
    } finally {
      setTesting(false);
    }
  }

  const activeMeta = SECTIONS.find((s) => s.id === section) || SECTIONS[0];
  const previewStacks = getCompositeReaderFontStack(
    reader,
    "InkLeafSettingsCustomFont"
  );

  const segActive =
    "bg-[var(--accent)] text-[var(--accent-contrast)] border-[var(--accent)] font-medium";
  const segIdle =
    "bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]";

  const activeCjkLabel =
    CJK_BUILTIN_FONTS.find((f) => f.id === (reader.cjkFont || "LXGW WenKai GB Screen"))
      ?.label || (reader.cjkFont === "system" ? "系统默认" : reader.cjkFont || "霞鹜文楷");
  const activeSerifLabel =
    LATIN_SERIF_BUILTIN_FONTS.find((f) => f.id === (reader.serifFont || "Bitter"))
      ?.label || (reader.serifFont === "system" ? "系统默认" : reader.serifFont || "Bitter");
  const activeSansLabel =
    LATIN_SANS_BUILTIN_FONTS.find((f) => f.id === (reader.sansFont || "Roboto"))
      ?.label || (reader.sansFont === "system" ? "系统默认" : reader.sansFont || "Roboto");
  const activeMonoLabel =
    MONO_BUILTIN_FONTS.find((f) => f.id === (reader.monoFont || "Fira Code"))
      ?.label || (reader.monoFont === "system" ? "系统默认" : reader.monoFont || "Fira Code");

  return (
    <div
      className={
        mode === "modal"
          ? "flex h-[min(820px,92vh)] w-[min(1120px,96vw)] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-ink)] shadow-2xl sm:flex-row"
          : "min-h-screen flex flex-col bg-[var(--bg-paper)] text-[var(--text-ink)] safe-top safe-bottom"
      }
    >
      {/* Page-mode top bar */}
      {mode === "page" && (
        <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)]/92 backdrop-blur-md">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 h-13 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Link
                href="/"
                className="p-2 -ml-2 rounded-lg hover:bg-[var(--bg-hover)] transition-colors"
                title="返回书架"
              >
                <ArrowLeft className="w-5 h-5" />
              </Link>
              <div className="flex items-baseline gap-2.5 truncate">
                <h1 className="text-sm sm:text-base font-semibold tracking-tight">
                  墨笺设置
                </h1>
                <span className="hidden sm:inline text-xs text-[var(--text-muted)] truncate">
                  排版、字体、护眼交互、听书、AI、同步与安全
                </span>
              </div>
            </div>
          </div>
        </header>
      )}

      <div
        className={
          mode === "modal"
            ? "flex flex-1 min-h-0 flex-col sm:flex-row"
            : "flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row gap-4"
        }
      >
        {/* Left Navigation Sidebar (horizontal pill bar on mobile, grouped on desktop) */}
        <aside
          className={
            mode === "modal"
              ? "w-full shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-paper)] p-2 sm:w-44 sm:border-b-0 sm:border-r sm:p-3"
              : "w-full shrink-0 sm:w-44"
          }
        >
          {mode === "modal" && (
            <div className="hidden sm:block mb-3 px-2.5 text-sm font-semibold tracking-tight">
              设置
            </div>
          )}
          {/* Mobile flat pill strip */}
          <nav className="flex gap-1 overflow-x-auto sm:hidden">
            {SECTIONS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSection(item.id);
                    setStatusMsg(null);
                    if (mode === "page" && typeof window !== "undefined") {
                      const url = new URL(window.location.href);
                      url.searchParams.set("tab", item.id);
                      window.history.replaceState({}, "", url.toString());
                    }
                  }}
                  className={`shrink-0 flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium shadow-xs"
                      : "text-[var(--text-soft)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-ink)]"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Desktop grouped navigation */}
          <nav className="hidden sm:block space-y-4">
            {SECTION_GROUPS.map((grp) => (
              <div key={grp.id} className="space-y-1">
                <div className="px-2.5 text-[10px] font-semibold tracking-wider uppercase text-[var(--text-muted)]">
                  {grp.label}
                </div>
                {SECTIONS.filter((s) => s.group === grp.id).map((item) => {
                  const Icon = item.icon;
                  const active = section === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSection(item.id);
                        setStatusMsg(null);
                        if (mode === "page" && typeof window !== "undefined") {
                          const url = new URL(window.location.href);
                          url.searchParams.set("tab", item.id);
                          window.history.replaceState({}, "", url.toString());
                        }
                      }}
                      className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                        active
                          ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium shadow-xs"
                          : "text-[var(--text-soft)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-ink)]"
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </aside>

        {/* Right Content Pane */}
        <section
          className={
            mode === "modal"
              ? "flex min-w-0 flex-1 flex-col bg-[var(--bg-card)]"
              : "flex min-w-0 flex-1 flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-hidden"
          }
        >
          {/* Section Header + Contextual Sub-Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 px-5 py-3 border-b border-[var(--border-subtle)]">
            <div className="min-w-0 flex items-baseline gap-2.5">
              <h2 className="text-sm sm:text-base font-semibold tracking-tight shrink-0">
                {activeMeta.label}
              </h2>
              <p className="text-xs text-[var(--text-muted)] truncate hidden lg:block">
                {activeMeta.desc}
              </p>
            </div>

            <div className="flex items-center gap-2 ml-auto">
              {section === "reading" && (
                <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setReadingSubTab("layout")}
                    className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                      readingSubTab === "layout"
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                        : "text-[var(--text-soft)] hover:text-[var(--text-ink)]"
                    }`}
                  >
                    版面与外观
                  </button>
                  <button
                    type="button"
                    onClick={() => setReadingSubTab("enhance")}
                    className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer inline-flex items-center gap-1 ${
                      readingSubTab === "enhance"
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                        : "text-[var(--text-soft)] hover:text-[var(--text-ink)]"
                    }`}
                  >
                    <span>增强与过滤</span>
                    {(reader.textFilterRules || []).length > 0 && (
                      <span
                        className={`text-[10px] px-1 rounded tabular-nums ${
                          readingSubTab === "enhance"
                            ? "bg-[var(--accent-contrast)]/20"
                            : "bg-[var(--bg-muted)] text-[var(--text-muted)]"
                        }`}
                      >
                        {(reader.textFilterRules || []).length}
                      </span>
                    )}
                  </button>
                </div>
              )}

              {section === "tts" && (
                <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setTtsSubTab("playback")}
                    className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                      ttsSubTab === "playback"
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                        : "text-[var(--text-soft)] hover:text-[var(--text-ink)]"
                    }`}
                  >
                    引擎与音效
                  </button>
                  <button
                    type="button"
                    onClick={() => setTtsSubTab("advanced")}
                    className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer inline-flex items-center gap-1 ${
                      ttsSubTab === "advanced"
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                        : "text-[var(--text-soft)] hover:text-[var(--text-ink)]"
                    }`}
                  >
                    <span>配音、词典与缓存</span>
                    {ttsPronunciationRules.length > 0 && (
                      <span
                        className={`text-[10px] px-1 rounded tabular-nums ${
                          ttsSubTab === "advanced"
                            ? "bg-[var(--accent-contrast)]/20"
                            : "bg-[var(--bg-muted)] text-[var(--text-muted)]"
                        }`}
                      >
                        {ttsPronunciationRules.length}
                      </span>
                    )}
                  </button>
                </div>
              )}

              {section === "ai" && (
                <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setAiSubTab("models")}
                    className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                      aiSubTab === "models"
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                        : "text-[var(--text-soft)] hover:text-[var(--text-ink)]"
                    }`}
                  >
                    模型与提示词
                  </button>
                  <button
                    type="button"
                    onClick={() => setAiSubTab("mcp")}
                    className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer inline-flex items-center gap-1 ${
                      aiSubTab === "mcp"
                        ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                        : "text-[var(--text-soft)] hover:text-[var(--text-ink)]"
                    }`}
                  >
                    <span>MCP 协议服务</span>
                    {mcpSavedEnabled && (
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{
                          backgroundColor:
                            aiSubTab === "mcp"
                              ? "var(--accent-contrast)"
                              : "var(--status-ok-fg)",
                        }}
                      />
                    )}
                  </button>
                </div>
              )}

              {mode === "modal" && onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer shrink-0"
                  aria-label="关闭设置"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div className="flex-1 p-16 flex items-center justify-center text-[var(--text-muted)] text-sm">
              <Loader2 className="w-5 h-5 animate-spin mr-2" />
              加载配置中…
            </div>
          ) : (
            <form onSubmit={handleSave} className="flex flex-1 min-h-0 flex-col">
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
                {/* ─── Section 1: Reading & Appearance ─── */}
                {section === "reading" && (
                  <div className="space-y-5">
                    {readingSubTab === "layout" && (
                      <>
                    {/* Top row: Appearance/Mode + Paragraph/Footer */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                      {/* Left card: Theme & Flow */}
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3.5">
                        <div className="text-xs font-semibold">主题与阅读模式</div>

                        <div className="space-y-1.5">
                          <div className="text-[11px] font-medium text-[var(--text-muted)]">
                            阅读主题
                          </div>
                          <div className="grid grid-cols-3 gap-2">
                            {THEMES.map((t) => (
                              <button
                                key={t.id}
                                type="button"
                                onClick={() =>
                                  setReader((prev) => ({ ...prev, theme: t.id }))
                                }
                                style={{ backgroundColor: t.bg, color: t.fg }}
                                className={`py-2 rounded-lg text-xs font-medium border transition-all cursor-pointer ${
                                  reader.theme === t.id
                                    ? "ring-2 ring-[var(--accent)] border-transparent"
                                    : "border-[var(--border-strong)]"
                                }`}
                              >
                                {t.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="space-y-1.5">
                            <div className="text-[11px] font-medium text-[var(--text-muted)]">
                              翻页方式
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                              {(
                                [
                                  { id: "paginated", label: "左右翻页", icon: BookOpen },
                                  { id: "scrolled", label: "上下滚动", icon: ScrollText },
                                ] as Array<{
                                  id: ReaderFlow;
                                  label: string;
                                  icon: typeof BookOpen;
                                }>
                              ).map((item) => {
                                const Icon = item.icon;
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    onClick={() =>
                                      setReader((prev) => ({ ...prev, flow: item.id }))
                                    }
                                    className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs border transition-colors cursor-pointer ${
                                      reader.flow === item.id ? segActive : segIdle
                                    }`}
                                  >
                                    <Icon className="w-3.5 h-3.5" />
                                    {item.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="text-[11px] font-medium text-[var(--text-muted)]">
                              电脑端宽屏栏数
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                disabled={reader.flow !== "paginated"}
                                onClick={() =>
                                  setReader((prev) => ({
                                    ...prev,
                                    spread: "none",
                                    desktopLayout: {
                                      ...(prev.desktopLayout || {}),
                                      spread: "none",
                                    },
                                  }))
                                }
                                className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs border transition-colors cursor-pointer disabled:opacity-45 ${
                                  (reader.desktopLayout?.spread ?? reader.spread) ===
                                  "none"
                                    ? segActive
                                    : segIdle
                                }`}
                              >
                                <Square className="w-3.5 h-3.5" />
                                单栏居中
                              </button>
                              <button
                                type="button"
                                disabled={reader.flow !== "paginated"}
                                onClick={() =>
                                  setReader((prev) => ({
                                    ...prev,
                                    spread: "auto",
                                    desktopLayout: {
                                      ...(prev.desktopLayout || {}),
                                      spread: "auto",
                                    },
                                  }))
                                }
                                className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs border transition-colors cursor-pointer disabled:opacity-45 ${
                                  (reader.desktopLayout?.spread ?? reader.spread) ===
                                  "auto"
                                    ? segActive
                                    : segIdle
                                }`}
                              >
                                <Columns2 className="w-3.5 h-3.5" />
                                双栏对开
                              </button>
                            </div>
                          </div>
                        </div>

                        <label className="flex items-center justify-between gap-3 pt-2.5 border-t border-[var(--border-subtle)] cursor-pointer select-none">
                          <div>
                            <div className="text-xs font-medium">覆盖原书内置排版</div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              关闭后尽量保留出版社原始字体、行高与首行缩进
                            </div>
                          </div>
                          <input
                            type="checkbox"
                            checked={reader.overrideBookStyles ?? true}
                            onChange={(e) =>
                              setReader((prev) => ({
                                ...prev,
                                overrideBookStyles: e.target.checked,
                              }))
                            }
                            className="w-4 h-4 accent-[var(--accent)] cursor-pointer shrink-0"
                          />
                        </label>
                      </div>

                      {/* Right card: Paragraph & Footer Progress */}
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3.5">
                        <div className="text-xs font-semibold">段落样式与页脚进度</div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-medium text-[var(--text-muted)]">
                              纸书页脚进度显示
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)]">
                              阅读时点击页脚右侧可循环切换
                            </span>
                          </div>
                          <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                            {(
                              [
                                { id: "chapter", label: "本章页数" },
                                { id: "percentage", label: "全书比例" },
                                { id: "pages", label: "全书页码" },
                                { id: "time", label: "预计用时" },
                                { id: "hidden", label: "隐藏" },
                              ] as Array<{ id: FooterProgressMode; label: string }>
                            ).map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() =>
                                  setReader((prev) => ({
                                    ...prev,
                                    footerProgressMode: item.id,
                                  }))
                                }
                                className={`py-1.5 rounded-lg text-xs border transition-colors cursor-pointer ${
                                  (reader.footerProgressMode || "chapter") === item.id
                                    ? segActive
                                    : segIdle
                                }`}
                              >
                                {item.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex justify-between text-xs">
                            <span className="text-[var(--text-muted)]">段间距</span>
                            <span className="font-medium tabular-nums">
                              {(reader.paragraphSpacing ?? 0.75).toFixed(2)}em
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0.3}
                            max={1.5}
                            step={0.05}
                            value={reader.paragraphSpacing ?? 0.75}
                            onChange={(e) =>
                              setReader((prev) => ({
                                ...prev,
                                paragraphSpacing: Number(e.target.value),
                              }))
                            }
                            className="w-full accent-[var(--accent)]"
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-3 pt-0.5">
                          <div className="space-y-1.5">
                            <div className="text-[11px] font-medium text-[var(--text-muted)]">
                              对齐方式
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setReader((prev) => ({
                                    ...prev,
                                    textAlign: "left",
                                  }))
                                }
                                className={`flex items-center justify-center gap-1 py-1.5 rounded-lg text-xs border cursor-pointer ${
                                  (reader.textAlign || "left") === "left"
                                    ? segActive
                                    : segIdle
                                }`}
                                title="左对齐"
                              >
                                <AlignLeft className="w-3.5 h-3.5" />
                                左对齐
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setReader((prev) => ({
                                    ...prev,
                                    textAlign: "justify",
                                  }))
                                }
                                className={`flex items-center justify-center gap-1 py-1.5 rounded-lg text-xs border cursor-pointer ${
                                  reader.textAlign === "justify"
                                    ? segActive
                                    : segIdle
                                }`}
                                title="两端对齐"
                              >
                                <AlignJustify className="w-3.5 h-3.5" />
                                两端
                              </button>
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="text-[11px] font-medium text-[var(--text-muted)]">
                              段首缩进
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setReader((prev) => ({ ...prev, textIndent: 0 }))
                                }
                                className={`py-1.5 rounded-lg text-xs border cursor-pointer ${
                                  (reader.textIndent ?? 0) === 0
                                    ? segActive
                                    : segIdle
                                }`}
                              >
                                无缩进
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setReader((prev) => ({ ...prev, textIndent: 2 }))
                                }
                                className={`py-1.5 rounded-lg text-xs border cursor-pointer ${
                                  reader.textIndent === 2 ? segActive : segIdle
                                }`}
                              >
                                空两格
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Per-device layout controls */}
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold">
                            分设备版式参数
                          </div>
                          <p className="text-[11px] text-[var(--text-muted)]">
                            电脑端与手机端独立记忆字号、行距与页边距
                          </p>
                        </div>
                        <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-0.5">
                          <button
                            type="button"
                            onClick={() => setLayoutDeviceTab("desktop")}
                            className={`px-3 py-1 rounded-md text-xs cursor-pointer transition-colors ${
                              layoutDeviceTab === "desktop"
                                ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                                : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                            }`}
                          >
                            电脑端
                          </button>
                          <button
                            type="button"
                            onClick={() => setLayoutDeviceTab("mobile")}
                            className={`px-3 py-1 rounded-md text-xs cursor-pointer transition-colors ${
                              layoutDeviceTab === "mobile"
                                ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                                : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                            }`}
                          >
                            手机端
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-4">
                        <div>
                          <div className="flex justify-between text-xs mb-1.5">
                            <span className="text-[var(--text-muted)]">字号</span>
                            <span className="font-medium tabular-nums">
                              {activeLayout.fontSize}px
                            </span>
                          </div>
                          <input
                            type="range"
                            min={14}
                            max={28}
                            step={1}
                            value={activeLayout.fontSize}
                            onChange={(e) =>
                              updateActiveLayout({
                                fontSize: Number(e.target.value),
                              })
                            }
                            className="w-full accent-[var(--accent)]"
                          />
                        </div>

                        <div>
                          <div className="flex justify-between text-xs mb-1.5">
                            <span className="text-[var(--text-muted)]">行距</span>
                            <span className="font-medium tabular-nums">
                              {activeLayout.lineHeight.toFixed(2)}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={1.4}
                            max={2.2}
                            step={0.05}
                            value={activeLayout.lineHeight}
                            onChange={(e) =>
                              updateActiveLayout({
                                lineHeight: Number(e.target.value),
                              })
                            }
                            className="w-full accent-[var(--accent)]"
                          />
                        </div>

                        <div className="space-y-2">
                          <div className="flex justify-between text-xs">
                            <span className="text-[var(--text-muted)]">左右页边距</span>
                            <span className="font-medium tabular-nums">
                              {activeLayout.marginHorizontal}px
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={layoutDeviceTab === "mobile" ? 80 : 400}
                            step={layoutDeviceTab === "mobile" ? 2 : 4}
                            value={Math.min(
                              activeLayout.marginHorizontal,
                              layoutDeviceTab === "mobile" ? 80 : 400
                            )}
                            onChange={(e) =>
                              updateActiveLayout({
                                marginHorizontal: Number(e.target.value),
                              })
                            }
                            className="w-full accent-[var(--accent)]"
                          />
                          <div className="grid grid-cols-4 gap-1.5">
                            {(layoutDeviceTab === "mobile"
                              ? [
                                  { label: "满屏", value: 0 },
                                  { label: "紧凑", value: 8 },
                                  { label: "标准", value: 16 },
                                  { label: "宽松", value: 36 },
                                ]
                              : [
                                  { label: "满屏", value: 0 },
                                  { label: "宽幅", value: 40 },
                                  { label: "居中", value: 160 },
                                  { label: "窄栏", value: 280 },
                                ]
                            ).map((preset) => (
                              <button
                                key={preset.label}
                                type="button"
                                onClick={() =>
                                  updateActiveLayout({
                                    marginHorizontal: preset.value,
                                  })
                                }
                                className={`py-1 rounded-md text-[11px] border transition-colors cursor-pointer ${
                                  activeLayout.marginHorizontal === preset.value
                                    ? segActive
                                    : segIdle
                                }`}
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-2">
                          <div className="flex justify-between text-xs">
                            <span className="text-[var(--text-muted)]">页眉页脚宽度</span>
                            <span className="font-medium tabular-nums">
                              {activeLayout.marginVertical}px
                              {activeLayout.marginVertical < 20 ? "（极简）" : ""}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={120}
                            step={layoutDeviceTab === "mobile" ? 2 : 4}
                            value={activeLayout.marginVertical}
                            onChange={(e) =>
                              updateActiveLayout({
                                marginVertical: Number(e.target.value),
                              })
                            }
                            className="w-full accent-[var(--accent)]"
                          />
                          <div className="grid grid-cols-4 gap-1.5">
                            {[
                              { label: "极简", value: 12 },
                              { label: "紧凑", value: 28 },
                              { label: "标准", value: 44 },
                              { label: "宽松", value: 72 },
                            ].map((preset) => (
                              <button
                                key={preset.label}
                                type="button"
                                onClick={() =>
                                  updateActiveLayout({
                                    marginVertical: preset.value,
                                  })
                                }
                                className={`py-1 rounded-md text-[11px] border transition-colors cursor-pointer ${
                                  activeLayout.marginVertical === preset.value
                                    ? segActive
                                    : segIdle
                                }`}
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                      </>
                    )}

                    {/* Sub-tab 2: Display conversion, Code Highlight, Custom CSS & Text Filters */}
                    {readingSubTab === "enhance" && (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
                      {/* Left card: S2T + Code Highlight + Custom CSS */}
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3.5">
                        <div className="text-xs font-semibold">
                          简繁转换、代码高亮与自定义 CSS
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-medium text-[var(--text-muted)]">
                              简繁显示转换
                            </span>
                            <span className="text-[var(--text-muted)]">
                              纯显示层转换，不改原书与划线位置
                            </span>
                          </div>
                          <div className="grid grid-cols-3 gap-1.5">
                            {(
                              [
                                { id: "none", label: "原文" },
                                { id: "t2s", label: "转为简体" },
                                { id: "s2t", label: "转为繁体" },
                              ] as Array<{ id: ChineseConversionMode; label: string }>
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() =>
                                  setReader((prev) => ({
                                    ...prev,
                                    chineseConversion: opt.id,
                                  }))
                                }
                                className={`py-1.5 rounded-lg text-xs border transition-colors cursor-pointer ${
                                  (reader.chineseConversion || "none") === opt.id
                                    ? segActive
                                    : segIdle
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <label className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--border-subtle)] cursor-pointer select-none">
                          <div>
                            <div className="text-xs font-medium">代码块语法高亮</div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              自动为 EPUB / Markdown 代码块着色并适配当前主题
                            </div>
                          </div>
                          <input
                            type="checkbox"
                            checked={reader.codeHighlight ?? true}
                            onChange={(e) =>
                              setReader((prev) => ({
                                ...prev,
                                codeHighlight: e.target.checked,
                              }))
                            }
                            className="w-4 h-4 accent-[var(--accent)] cursor-pointer shrink-0"
                          />
                        </label>

                        <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium">自定义 CSS 注入</span>
                            <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={Boolean(reader.customCssEnabled)}
                                onChange={(e) =>
                                  setReader((prev) => ({
                                    ...prev,
                                    customCssEnabled: e.target.checked,
                                  }))
                                }
                                className="rounded accent-[var(--accent)]"
                              />
                              启用
                            </label>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {[
                              {
                                label: "段首加粗",
                                css: "p::first-line { font-weight: 500; }",
                              },
                              {
                                label: "隐藏图注",
                                css: "figcaption, .caption { display: none !important; }",
                              },
                              {
                                label: "引用左框",
                                css: "blockquote { border-left: 3px solid currentColor; padding-left: 0.9em; opacity: 0.88; }",
                              },
                            ].map((tpl) => (
                              <button
                                key={tpl.label}
                                type="button"
                                onClick={() =>
                                  setReader((prev) => {
                                    const current = prev.customCss || "";
                                    if (current.includes(tpl.css)) {
                                      return { ...prev, customCssEnabled: true };
                                    }
                                    const nextCss = current.trim()
                                      ? `${current.trim()}\n${tpl.css}`
                                      : tpl.css;
                                    return {
                                      ...prev,
                                      customCssEnabled: true,
                                      customCss: nextCss.slice(0, 20000),
                                    };
                                  })
                                }
                                className="px-2 py-0.5 rounded-md text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-soft)] hover:border-[var(--border-strong)] hover:text-[var(--text-ink)] cursor-pointer"
                              >
                                + {tpl.label}
                              </button>
                            ))}
                          </div>
                          <textarea
                            rows={4}
                            maxLength={20000}
                            value={reader.customCss || ""}
                            onChange={(e) =>
                              setReader((prev) => ({
                                ...prev,
                                customCss: e.target.value,
                              }))
                            }
                            placeholder="/* 例如：blockquote { font-style: italic; } */"
                            className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] font-mono text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)] resize-y"
                          />
                          <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                            <span>若样式被阅读器默认主题覆盖，可加上 !important</span>
                            <span className="tabular-nums shrink-0">
                              {(reader.customCss || "").length}/20000
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Right card: Regex Text Filter Rules */}
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="text-xs font-semibold">
                              正则文字过滤规则
                            </div>
                            <p className="text-[11px] text-[var(--text-muted)]">
                              纯显示隐藏网文水印或广告行，不改动原书与划线位置
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const pattern = "求月票|求推荐票|本章完|手机用户请浏览";
                              const list = reader.textFilterRules || [];
                              if (list.some((r) => r.pattern === pattern)) {
                                return;
                              }
                              if (list.length >= 30) {
                                setFilterError("最多支持 30 条过滤规则");
                                return;
                              }
                              setFilterError("");
                              const preset = {
                                id: `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                                name: "网文求票/水印行",
                                pattern,
                                flags: "g",
                                mode: "hide-paragraph" as TextFilterMode,
                                enabled: true,
                              };
                              setReader((prev) => {
                                const current = prev.textFilterRules || [];
                                if (current.some((r) => r.pattern === pattern) || current.length >= 30) {
                                  return prev;
                                }
                                return {
                                  ...prev,
                                  textFilterRules: [...current, preset],
                                };
                              });
                            }}
                            className="shrink-0 px-2 py-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)] text-[11px] text-[var(--text-soft)] hover:text-[var(--text-ink)] cursor-pointer"
                          >
                            + 常用水印预设
                          </button>
                        </div>

                        <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2.5">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="text"
                              value={newFilterName}
                              onChange={(e) => setNewFilterName(e.target.value)}
                              placeholder="规则名称（可选）"
                              className="px-2.5 py-1.5 rounded-md border border-[var(--border-strong)] bg-transparent text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            />
                            <select
                              value={newFilterMode}
                              onChange={(e) =>
                                setNewFilterMode(e.target.value as TextFilterMode)
                              }
                              className="px-2.5 py-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            >
                              <option value="hide-paragraph">隐藏匹配整段</option>
                              <option value="hide-match">仅隐藏匹配文字</option>
                            </select>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={newFilterPattern}
                              onChange={(e) => {
                                setNewFilterPattern(e.target.value);
                                setFilterError("");
                              }}
                              placeholder="输入正则表达式，例如：本章未完|广告链接"
                              className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-md border border-[var(--border-strong)] bg-transparent font-mono text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            />
                            <label
                              className="shrink-0 inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] cursor-pointer select-none"
                              title="忽略大小写（添加 i 标志）"
                            >
                              <input
                                type="checkbox"
                                checked={newFilterIgnoreCase}
                                onChange={(e) => setNewFilterIgnoreCase(e.target.checked)}
                                className="rounded accent-[var(--accent)]"
                              />
                              忽略大小写
                            </label>
                            <button
                              type="button"
                              onClick={() => {
                                const pattern = newFilterPattern.trim();
                                if (!pattern) {
                                  setFilterError("请输入正则表达式");
                                  return;
                                }
                                if ((reader.textFilterRules || []).length >= 30) {
                                  setFilterError("最多支持 30 条过滤规则");
                                  return;
                                }
                                if (!isSafeRegexPattern(pattern)) {
                                  setFilterError(
                                    "正则表达式存在性能风险（避免嵌套量词、反向引用或过大重复次数）"
                                  );
                                  return;
                                }
                                const flags = newFilterIgnoreCase ? "gi" : "g";
                                try {
                                  new RegExp(pattern, flags);
                                } catch {
                                  setFilterError("正则表达式语法无效");
                                  return;
                                }
                                setFilterError("");
                                const rule = {
                                  id: `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                                  name: newFilterName.trim() || pattern.slice(0, 20),
                                  pattern,
                                  flags,
                                  mode: newFilterMode,
                                  enabled: true,
                                };
                                setReader((prev) => ({
                                  ...prev,
                                  textFilterRules: [
                                    ...(prev.textFilterRules || []).slice(0, 29),
                                    rule,
                                  ],
                                }));
                                setNewFilterName("");
                                setNewFilterPattern("");
                                setNewFilterIgnoreCase(false);
                              }}
                              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-medium cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              添加
                            </button>
                          </div>
                          {filterError && (
                            <p className="text-[11px] text-red-500">{filterError}</p>
                          )}
                        </div>

                        {(reader.textFilterRules || []).length === 0 ? (
                          <p className="text-xs text-[var(--text-muted)]">
                            暂无过滤规则。添加并点击底部「保存设置」后将在 EPUB 阅读时生效。
                          </p>
                        ) : (
                          <>
                            <div className="space-y-1.5 max-h-48 overflow-y-auto">
                              {(reader.textFilterRules || []).map((rule) => (
                                <div
                                  key={rule.id}
                                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs"
                                >
                                  <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={rule.enabled}
                                      onChange={(e) =>
                                        setReader((prev) => ({
                                          ...prev,
                                          textFilterRules: (
                                            prev.textFilterRules || []
                                          ).map((r) =>
                                            r.id === rule.id
                                              ? { ...r, enabled: e.target.checked }
                                              : r
                                          ),
                                        }))
                                      }
                                      className="rounded accent-[var(--accent)] shrink-0"
                                    />
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5">
                                        <span className="font-medium truncate">
                                          {rule.name}
                                        </span>
                                        <span className="shrink-0 px-1.5 py-0.5 rounded bg-[var(--bg-muted)] text-[10px] text-[var(--text-muted)] leading-none">
                                          {rule.mode === "hide-paragraph"
                                            ? "隐藏整段"
                                            : "隐藏文字"}
                                        </span>
                                      </div>
                                      <div className="font-mono text-[11px] text-[var(--text-muted)] truncate">
                                        /{rule.pattern}/{rule.flags || "g"}
                                      </div>
                                    </div>
                                  </label>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setReader((prev) => ({
                                        ...prev,
                                        textFilterRules: (
                                          prev.textFilterRules || []
                                        ).filter((r) => r.id !== rule.id),
                                      }))
                                    }
                                    className="p-1 text-[var(--text-muted)] hover:text-red-500 cursor-pointer shrink-0"
                                    title="删除规则"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                            <p className="text-[10px] text-[var(--text-muted)]">
                              修改或增删规则后请点击底部「保存设置」生效（{(reader.textFilterRules || []).length}/30）。
                            </p>
                          </>
                        )}
                      </div>
                    </div>
                    )}
                  </div>
                )}

                {/* ─── Section 2: Fonts (Scheme B: Compact 2x2 Single-Row Matrix) ─── */}
                {section === "fonts" && (
                  <div className="space-y-3.5">
                    {/* Top row: Style/Weight controls + Live Mixed Preview */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                      <div className="lg:col-span-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-3.5 space-y-3">
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-medium text-[var(--text-muted)]">
                            默认正文风格
                          </div>
                          <div
                            className={`grid gap-1.5 ${
                              customFonts.length > 0 ? "grid-cols-4" : "grid-cols-3"
                            }`}
                          >
                            {(
                              [
                                { id: "serif", label: "衬线" },
                                { id: "sans", label: "无衬线" },
                                { id: "system", label: "系统默认" },
                                ...(customFonts.length > 0
                                  ? [{ id: "custom" as ReaderFont, label: "自定义" }]
                                  : []),
                              ] as Array<{ id: ReaderFont; label: string }>
                            ).map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() =>
                                  setReader((prev) => ({
                                    ...prev,
                                    fontFamily: item.id,
                                    customFont:
                                      item.id === "custom"
                                        ? prev.customFont ||
                                          customFonts[0]?.file ||
                                          ""
                                        : "",
                                  }))
                                }
                                className={`py-1.5 px-2 rounded-lg text-xs border transition-colors cursor-pointer ${
                                  reader.fontFamily === item.id ? segActive : segIdle
                                }`}
                              >
                                {item.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="text-[11px] font-medium text-[var(--text-muted)]">
                            正文字重
                          </div>
                          <div className="grid grid-cols-4 gap-1.5">
                            {WEIGHTS.map((w) => (
                              <button
                                key={w.value}
                                type="button"
                                onClick={() =>
                                  setReader((prev) => ({
                                    ...prev,
                                    fontWeight: w.value,
                                  }))
                                }
                                className={`py-1.5 rounded-lg text-xs border transition-colors cursor-pointer ${
                                  (reader.fontWeight || 400) === w.value
                                    ? segActive
                                    : segIdle
                                }`}
                              >
                                {w.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div className="lg:col-span-7 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)] p-3.5 flex flex-col justify-between gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-[var(--text-muted)]">
                          <span className="font-medium text-[var(--text-soft)]">
                            实时混排预览（15 款内置字体完全离线自托管）
                          </span>
                          <span className="truncate">
                            {reader.fontFamily === "custom"
                              ? `自定义 · ${
                                  customFonts.find((f) => f.file === reader.customFont)
                                    ?.name || reader.customFont
                                }`
                              : reader.fontFamily === "system"
                              ? "系统默认字体"
                              : `${activeCjkLabel} + ${
                                  reader.fontFamily === "sans"
                                    ? activeSansLabel
                                    : activeSerifLabel
                                } · ${activeMonoLabel}`}
                          </span>
                        </div>
                        <p
                          style={{
                            fontFamily: previewStacks.body,
                            fontWeight: reader.fontWeight || 400,
                          }}
                          className="text-[15px] leading-relaxed text-[var(--text-ink)]"
                        >
                          纸墨之间见天地，静读之时闻远声。Quiet typography keeps your
                          eyes focused on the story without visual noise.
                        </p>
                        <code
                          style={{ fontFamily: previewStacks.mono }}
                          className="block text-xs text-[var(--text-soft)] bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-md px-2.5 py-1 truncate"
                        >
                          {`const book = await open("InkLeaf.epub"); // ${activeMonoLabel}`}
                        </code>
                      </div>
                    </div>

                    {/* 2x2 Compact Single-Row Font Matrix */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <FontChoiceGroup
                        title="中文字体（CJK）"
                        activeGroupBadge={
                          reader.fontFamily === "serif" || reader.fontFamily === "sans"
                            ? "生效中"
                            : undefined
                        }
                        options={CJK_BUILTIN_FONTS}
                        selectedId={reader.cjkFont || "LXGW WenKai GB Screen"}
                        onSelect={(id) =>
                          setReader((prev) => ({
                            ...prev,
                            cjkFont: id,
                            ...(prev.fontFamily === "system" ||
                            prev.fontFamily === "custom"
                              ? { fontFamily: "serif", customFont: "" }
                              : {}),
                          }))
                        }
                      />

                      <FontChoiceGroup
                        title="英文衬线（Serif）"
                        activeGroupBadge={
                          reader.fontFamily === "serif" ? "当前正文" : undefined
                        }
                        options={LATIN_SERIF_BUILTIN_FONTS}
                        selectedId={reader.serifFont || "Bitter"}
                        onSelect={(id) =>
                          setReader((prev) => ({
                            ...prev,
                            fontFamily: "serif",
                            customFont: "",
                            serifFont: id,
                          }))
                        }
                      />

                      <FontChoiceGroup
                        title="英文无衬线（Sans-Serif）"
                        activeGroupBadge={
                          reader.fontFamily === "sans" ? "当前正文" : undefined
                        }
                        options={LATIN_SANS_BUILTIN_FONTS}
                        selectedId={reader.sansFont || "Roboto"}
                        onSelect={(id) =>
                          setReader((prev) => ({
                            ...prev,
                            fontFamily: "sans",
                            customFont: "",
                            sansFont: id,
                          }))
                        }
                      />

                      <FontChoiceGroup
                        title="等宽代码（Monospace）"
                        activeGroupBadge="代码块"
                        options={MONO_BUILTIN_FONTS}
                        selectedId={reader.monoFont || "Fira Code"}
                        onSelect={(id) =>
                          setReader((prev) => ({ ...prev, monoFont: id }))
                        }
                      />
                    </div>

                    {/* Compact Local Custom Font Bar */}
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 px-3.5 py-2.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-baseline gap-2 min-w-0">
                          <h4 className="text-xs font-semibold shrink-0">
                            本地自定义字体
                          </h4>
                          <span className="text-[11px] text-[var(--text-muted)] truncate">
                            支持上传 .woff2 / .woff / .ttf / .otf 到本机服务器
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={uploadingFont}
                          onClick={() => fontInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                        >
                          {uploadingFont ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Upload className="w-3.5 h-3.5" />
                          )}
                          上传字体
                        </button>
                        <input
                          ref={fontInputRef}
                          type="file"
                          accept=".woff2,.woff,.ttf,.otf"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) handleUploadFont(f);
                          }}
                        />
                      </div>

                      {customFonts.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {customFonts.map((font) => {
                            const active =
                              reader.fontFamily === "custom" &&
                              reader.customFont === font.file;
                            return (
                              <div
                                key={font.file}
                                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                                  active ? segActive : segIdle
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReader((prev) => ({
                                      ...prev,
                                      fontFamily: "custom",
                                      customFont: font.file,
                                    }))
                                  }
                                  className="max-w-[180px] truncate cursor-pointer"
                                >
                                  {font.name}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteFont(font.file)}
                                  className="p-0.5 opacity-65 hover:opacity-100 cursor-pointer"
                                  title="删除字体"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {fontError && (
                        <p className="text-xs text-red-500">{fontError}</p>
                      )}
                    </div>
                  </div>
                )}

                {/* ─── Section 3: Eye-Care & Interaction ─── */}
                {section === "interaction" && (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                    <div className="lg:col-span-7 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4">
                      <DisplayComfortControls
                        settings={reader}
                        onChange={(patch) =>
                          setReader((prev) => ({
                            ...prev,
                            ...patch,
                            mobileGestures: {
                              ...DEFAULT_READER_SETTINGS.mobileGestures,
                              ...(prev.mobileGestures || {}),
                              ...(patch.mobileGestures || {}),
                            },
                          }))
                        }
                      />
                    </div>

                    <div className="lg:col-span-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold">
                          <Keyboard className="w-3.5 h-3.5" />
                          <span>阅读器键盘快捷键</span>
                        </div>
                        <span className="text-[11px] text-[var(--text-muted)]">
                          电脑端阅读时生效
                        </span>
                      </div>

                      <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-hidden">
                        {KEYBOARD_SHORTCUTS.map(([key, label]) => (
                          <div
                            key={key}
                            className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                          >
                            <span className="text-[var(--text-soft)]">{label}</span>
                            <kbd className="shrink-0 px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-paper)] font-mono text-[11px] font-semibold text-[var(--text-ink)]">
                              {key}
                            </kbd>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* ─── Section 4: TTS Audiobook ─── */}
                {section === "tts" && (
                  <>
                    {ttsSubTab === "playback" && (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                    {/* Left Column: Engine & Live Voice Preview */}
                    <div className="lg:col-span-7 space-y-4">
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-4">
                        <div className="space-y-1.5">
                          <div className="text-xs font-semibold">语音合成引擎</div>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            {(
                              [
                                { id: "edge", label: "Edge 神经语音" },
                                { id: "openai", label: "OpenAI 兼容" },
                                { id: "deepgram", label: "Deepgram" },
                                { id: "browser", label: "浏览器原生" },
                              ] as Array<{ id: TtsProvider; label: string }>
                            ).map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => setTtsProvider(item.id)}
                                className={`py-2 px-2 rounded-lg text-xs border transition-colors cursor-pointer ${
                                  ttsProvider === item.id ? segActive : segIdle
                                }`}
                              >
                                {item.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {ttsProvider === "edge" && (
                          <div>
                            <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                              Edge 神经音色（免费免配置 · {EDGE_TTS_VOICES.length} 种精选音色）
                            </label>
                            <select
                              value={edgeVoice}
                              onChange={(e) => setEdgeVoice(e.target.value)}
                              className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            >
                              {!EDGE_TTS_VOICES.some((v) => v.id === edgeVoice) &&
                                edgeVoice && (
                                  <option value={edgeVoice}>
                                    自定义：{edgeVoice}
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

                        {ttsProvider === "openai" && (
                          <div className="space-y-3">
                            <div>
                              <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                                TTS Base URL（留空则复用 AI Base URL）
                              </label>
                              <input
                                type="url"
                                value={ttsOpenaiBaseUrl}
                                onChange={(e) => setTtsOpenaiBaseUrl(e.target.value)}
                                placeholder="例如 http://127.0.0.1:8880/v1（Kokoro-FastAPI）"
                                className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                              />
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                              <div>
                                <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                                  TTS API Key {hasTtsApiKey && `(${ttsApiKeyPreview})`}
                                </label>
                                <input
                                  type="password"
                                  value={ttsOpenaiApiKey}
                                  onChange={(e) => {
                                    setTtsOpenaiApiKey(e.target.value);
                                    setClearTtsApiKey(false);
                                  }}
                                  placeholder="留空复用 AI Key"
                                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                                />
                                {hasTtsApiKey && (
                                  <label className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={clearTtsApiKey}
                                      onChange={(e) =>
                                        setClearTtsApiKey(e.target.checked)
                                      }
                                      className="rounded accent-[var(--accent)]"
                                    />
                                    清除 TTS Key
                                  </label>
                                )}
                              </div>
                              <div>
                                <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                                  TTS 模型
                                </label>
                                <input
                                  type="text"
                                  value={ttsOpenaiModel}
                                  onChange={(e) => setTtsOpenaiModel(e.target.value)}
                                  placeholder="tts-1 / kokoro"
                                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                                />
                              </div>
                              <div>
                                <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                                  音色 (Voice)
                                </label>
                                <input
                                  type="text"
                                  value={ttsOpenaiVoice}
                                  onChange={(e) => setTtsOpenaiVoice(e.target.value)}
                                  placeholder="alloy / zf_xiaoxiao"
                                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                                />
                              </div>
                            </div>
                          </div>
                        )}

                        {ttsProvider === "deepgram" && (
                          <div className="space-y-3">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div>
                                <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                                  Deepgram API Key{" "}
                                  {hasDeepgramApiKey && `(${deepgramApiKeyPreview})`}
                                </label>
                                <input
                                  type="password"
                                  value={deepgramApiKey}
                                  onChange={(e) => {
                                    setDeepgramApiKey(e.target.value);
                                    setClearDeepgramApiKey(false);
                                  }}
                                  placeholder={
                                    hasDeepgramApiKey
                                      ? "留空保持原 Key 不变"
                                      : "输入 Deepgram API Key"
                                  }
                                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                                />
                                {hasDeepgramApiKey && (
                                  <label className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={clearDeepgramApiKey}
                                      onChange={(e) =>
                                        setClearDeepgramApiKey(e.target.checked)
                                      }
                                      className="rounded accent-[var(--accent)]"
                                    />
                                    清除 Deepgram Key
                                  </label>
                                )}
                              </div>
                              <div>
                                <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                                  API Base URL
                                </label>
                                <input
                                  type="url"
                                  value={deepgramBaseUrl}
                                  onChange={(e) => setDeepgramBaseUrl(e.target.value)}
                                  placeholder="https://api.deepgram.com"
                                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                                />
                              </div>
                            </div>

                            <div>
                              <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                                Deepgram 音色（Aura-2 / Flux 中文）
                              </label>
                              <select
                                value={deepgramVoice}
                                onChange={(e) => setDeepgramVoice(e.target.value)}
                                className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                              >
                                {!DEEPGRAM_TTS_VOICES.some(
                                  (v) => v.id === deepgramVoice
                                ) &&
                                  deepgramVoice && (
                                    <option value={deepgramVoice}>
                                      自定义：{deepgramVoice}
                                    </option>
                                  )}
                                <optgroup label="Aura-2 (/v1/speak)">
                                  {DEEPGRAM_TTS_VOICES.filter(
                                    (v) => v.group === "Aura-2"
                                  ).map((v) => (
                                    <option key={v.id} value={v.id}>
                                      {v.label}
                                    </option>
                                  ))}
                                </optgroup>
                                <optgroup label="Flux TTS (/v2/speak · 中文)">
                                  {DEEPGRAM_TTS_VOICES.filter(
                                    (v) => v.group === "Flux"
                                  ).map((v) => (
                                    <option key={v.id} value={v.id}>
                                      {v.label}
                                    </option>
                                  ))}
                                </optgroup>
                              </select>
                            </div>
                          </div>
                        )}

                        {ttsProvider === "browser" && (
                          <p className="text-xs text-[var(--text-muted)] bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg p-3">
                            使用当前设备浏览器内置的 Web Speech API 离线朗读，无需网络或 API Key。
                          </p>
                        )}

                        {/* Live Voice Preview Box */}
                        <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-medium text-[var(--text-soft)]">
                              在线试听（实时套用当前音色、语速、音调与发音词典）
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={ttsPreviewText}
                              onChange={(e) => setTtsPreviewText(e.target.value)}
                              maxLength={240}
                              placeholder="输入试听句子…"
                              className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            />
                            <button
                              type="button"
                              onClick={handleTtsPreview}
                              className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-contrast)] text-xs font-medium cursor-pointer"
                            >
                              {ttsPreviewing ? (
                                <>
                                  <Square className="w-3.5 h-3.5 fill-current" />
                                  停止试听
                                </>
                              ) : (
                                <>
                                  <Play className="w-3.5 h-3.5 fill-current" />
                                  试听音色
                                </>
                              )}
                            </button>
                          </div>
                          {ttsPreviewError && (
                            <p className="text-[11px] text-red-500">
                              {ttsPreviewError}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Right Column (playback): Sound Parameters & Listening Rhythm */}
                    <div className="lg:col-span-5 space-y-4">
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3.5">
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold">默认朗读语速</span>
                            <span className="font-semibold tabular-nums">
                              {ttsRate.toFixed(2)}x
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0.5}
                            max={2.5}
                            step={0.05}
                            value={ttsRate}
                            onChange={(e) => setTtsRate(Number(e.target.value))}
                            className="w-full accent-[var(--accent)]"
                          />
                          <div className="grid grid-cols-3 gap-1.5">
                            {[0.8, 1.0, 1.25, 1.5, 1.75, 2.0].map((v) => (
                              <button
                                key={v}
                                type="button"
                                onClick={() => setTtsRate(v)}
                                className={`py-1.5 rounded-lg text-xs border tabular-nums transition-colors cursor-pointer ${
                                  Math.abs(ttsRate - v) < 0.01 ? segActive : segIdle
                                }`}
                              >
                                {v.toFixed(v % 1 === 0 ? 1 : 2)}x
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium">
                              音调微调（Edge / 浏览器原生）
                            </span>
                            <div className="flex items-center gap-2">
                              <span className="tabular-nums font-semibold">
                                {ttsPitch > 0 ? `+${ttsPitch}` : ttsPitch}Hz
                              </span>
                              {ttsPitch !== 0 && (
                                <button
                                  type="button"
                                  onClick={() => setTtsPitch(0)}
                                  className="text-[11px] text-[var(--text-muted)] hover:underline cursor-pointer"
                                >
                                  重置
                                </button>
                              )}
                            </div>
                          </div>
                          <input
                            type="range"
                            min={-20}
                            max={20}
                            step={2}
                            value={ttsPitch}
                            onChange={(e) => setTtsPitch(Number(e.target.value))}
                            className="w-full accent-[var(--accent)]"
                          />
                        </div>

                        <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium inline-flex items-center gap-1">
                              <Volume2 className="w-3.5 h-3.5" />
                              默认朗读音量
                            </span>
                            <span className="tabular-nums font-semibold">
                              {Math.round(ttsVolume * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0.2}
                            max={1}
                            step={0.05}
                            value={ttsVolume}
                            onChange={(e) => setTtsVolume(Number(e.target.value))}
                            className="w-full accent-[var(--accent)]"
                          />
                        </div>

                        <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium">句间自然停顿</span>
                            <span className="tabular-nums text-[var(--text-muted)]">
                              {ttsSentencePauseMs === 0
                                ? "无缝连读"
                                : `${ttsSentencePauseMs} ms`}
                            </span>
                          </div>
                          <div className="grid grid-cols-4 gap-1.5">
                            {[0, 200, 400, 600].map((ms) => (
                              <button
                                key={ms}
                                type="button"
                                onClick={() => setTtsSentencePauseMs(ms)}
                                className={`py-1.5 rounded-lg text-xs border tabular-nums transition-colors cursor-pointer ${
                                  ttsSentencePauseMs === ms ? segActive : segIdle
                                }`}
                              >
                                {ms === 0 ? "无" : `${ms}ms`}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium">睡眠定时柔和淡出</span>
                            <span className="tabular-nums text-[var(--text-muted)]">
                              {ttsSleepFadeOutSec === 0
                                ? "直接停止"
                                : `最后 ${ttsSleepFadeOutSec} 秒渐弱`}
                            </span>
                          </div>
                          <div className="grid grid-cols-4 gap-1.5">
                            {[0, 10, 15, 30].map((sec) => (
                              <button
                                key={sec}
                                type="button"
                                onClick={() => setTtsSleepFadeOutSec(sec)}
                                className={`py-1.5 rounded-lg text-xs border tabular-nums transition-colors cursor-pointer ${
                                  ttsSleepFadeOutSec === sec
                                    ? segActive
                                    : segIdle
                                }`}
                              >
                                {sec === 0 ? "关闭" : `${sec}秒`}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2.5 text-xs">
                          <label className="flex items-start gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={ttsSemanticPauses}
                              onChange={(e) =>
                                setTtsSemanticPauses(e.target.checked)
                              }
                              className="mt-0.5 accent-[var(--accent)]"
                            />
                            <span>
                              <span className="font-medium block">
                                语义分级停顿（标题 &gt; 段尾 &gt; 句间）
                              </span>
                              <span className="text-[11px] text-[var(--text-muted)]">
                                章节标题与段落结尾自动拉长停顿，通过静音缓冲保持手机锁屏连续不断流
                              </span>
                            </span>
                          </label>

                          <label className="flex items-start gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={ttsResumeBacktrack}
                              onChange={(e) =>
                                setTtsResumeBacktrack(e.target.checked)
                              }
                              className="mt-0.5 accent-[var(--accent)]"
                            />
                            <span>
                              <span className="font-medium block">
                                暂停续播自动回退 1 句
                              </span>
                              <span className="text-[11px] text-[var(--text-muted)]">
                                暂停超过 8 秒后重新播放时自动回退一句，帮助衔接上下文
                              </span>
                            </span>
                          </label>

                          <label className="flex items-start gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={ttsFallbackToBrowser}
                              onChange={(e) =>
                                setTtsFallbackToBrowser(e.target.checked)
                              }
                              className="mt-0.5 accent-[var(--accent)]"
                            />
                            <span>
                              <span className="font-medium block">
                                云端语音失败时自动降级浏览器原生语音
                              </span>
                              <span className="text-[11px] text-[var(--text-muted)]">
                                网络波动或上游限流时不停播，无缝切换设备离线语音续听
                              </span>
                            </span>
                          </label>
                        </div>
                      </div>
                    </div>
                  </div>
                    )}

                    {ttsSubTab === "advanced" && (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                    {/* Left Column (advanced): Pronunciation Lexicon & Text/Code Cleanup */}
                    <div className="lg:col-span-7 space-y-4">
                      {/* Pronunciation Lexicon Card */}
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <h3 className="text-xs font-semibold">
                              发音替换词典（仅影响朗读音频，不改写原文）
                            </h3>
                            <p className="text-[11px] text-[var(--text-muted)]">
                              纠正多音字、人名地名或英文缩写读音，最多 50 条
                            </p>
                          </div>
                          <span className="text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
                            {ttsPronunciationRules.length} / 50
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-[var(--text-muted)]">
                            常用示例：
                          </span>
                          {[
                            { pattern: "长老", replacement: "掌老" },
                            { pattern: "银行", replacement: "银航" },
                            { pattern: "AI", replacement: "人工智能" },
                          ].map((preset) => (
                            <button
                              key={preset.pattern}
                              type="button"
                              onClick={() => handleAddPronunciationRule(preset)}
                              className="px-2 py-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-soft)] cursor-pointer"
                            >
                              + {preset.pattern} → {preset.replacement}
                            </button>
                          ))}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                          <input
                            type="text"
                            value={newPronPattern}
                            onChange={(e) => {
                              setNewPronPattern(e.target.value);
                              setPronRuleError("");
                            }}
                            placeholder={
                              newPronIsRegex ? "正则表达式，如 \\bGPU\\b" : "原词，如 角色"
                            }
                            className="sm:col-span-4 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                          />
                          <input
                            type="text"
                            value={newPronReplacement}
                            onChange={(e) => setNewPronReplacement(e.target.value)}
                            placeholder="改读为（留空则跳过不读）"
                            className="sm:col-span-4 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                          />
                          <label className="sm:col-span-2 inline-flex items-center gap-1.5 text-xs text-[var(--text-soft)] cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={newPronIsRegex}
                              onChange={(e) => setNewPronIsRegex(e.target.checked)}
                              className="accent-[var(--accent)]"
                            />
                            正则
                          </label>
                          <button
                            type="button"
                            onClick={() => handleAddPronunciationRule()}
                            className="sm:col-span-2 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-medium cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            添加
                          </button>
                        </div>

                        {pronRuleError && (
                          <p className="text-[11px] text-red-500">{pronRuleError}</p>
                        )}

                        {ttsPronunciationRules.length === 0 ? (
                          <p className="text-xs text-[var(--text-muted)] text-center py-3 rounded-lg border border-dashed border-[var(--border-subtle)]">
                            暂无自定义发音规则
                          </p>
                        ) : (
                          <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                            {ttsPronunciationRules.map((rule) => (
                              <div
                                key={rule.id}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs"
                              >
                                <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={rule.enabled}
                                    onChange={(e) =>
                                      setTtsPronunciationRules((prev) =>
                                        prev.map((r) =>
                                          r.id === rule.id
                                            ? { ...r, enabled: e.target.checked }
                                            : r
                                        )
                                      )
                                    }
                                    className="accent-[var(--accent)] shrink-0"
                                  />
                                  <span
                                    className={`truncate font-mono ${
                                      rule.enabled ? "" : "line-through opacity-50"
                                    }`}
                                  >
                                    {rule.pattern}
                                  </span>
                                  <span className="text-[var(--text-muted)] shrink-0">
                                    →
                                  </span>
                                  <span
                                    className={`truncate ${
                                      rule.enabled ? "" : "line-through opacity-50"
                                    }`}
                                  >
                                    {rule.replacement || "(跳过)"}
                                  </span>
                                  {rule.isRegex && (
                                    <span className="shrink-0 px-1.5 py-0.5 rounded bg-[var(--bg-muted)] text-[10px] text-[var(--text-muted)]">
                                      正则
                                    </span>
                                  )}
                                </label>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setTtsPronunciationRules((prev) =>
                                      prev.filter((r) => r.id !== rule.id)
                                    )
                                  }
                                  className="p-1 rounded text-[var(--text-muted)] hover:text-red-500 hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                                  title="删除规则"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Text Cleanup & Technical Book Code Block Strategy */}
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3.5 text-xs">
                        <div className="font-semibold">文本净化与技术书代码块</div>

                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="font-medium">代码块朗读策略</span>
                            <span className="text-[11px] text-[var(--text-muted)]">
                              技术书 &lt;pre&gt;&lt;code&gt;
                            </span>
                          </div>
                          <div className="grid grid-cols-3 gap-1.5">
                            {(
                              [
                                { id: "skip", label: "跳过代码" },
                                { id: "announce", label: "仅报跳过" },
                                { id: "read", label: "原样朗读" },
                              ] as Array<{ id: TtsCodeBlockMode; label: string }>
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setTtsCodeBlockMode(opt.id)}
                                className={`py-1.5 rounded-lg text-xs border transition-colors cursor-pointer ${
                                  ttsCodeBlockMode === opt.id
                                    ? segActive
                                    : segIdle
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <label className="flex items-start gap-2 pt-2.5 border-t border-[var(--border-subtle)] cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={ttsCleanTextForSpeech}
                            onChange={(e) =>
                              setTtsCleanTextForSpeech(e.target.checked)
                            }
                            className="mt-0.5 accent-[var(--accent)]"
                          />
                          <span>
                            <span className="font-medium block">
                              自动清理网址、脚注编号与装饰符号
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)]">
                              跳过 http 链接、[1]、① 及分割线，仅净化音频不影响正文显示
                            </span>
                          </span>
                        </label>
                      </div>
                    </div>

                    {/* Right Column (advanced): Smart Voices & Audio Cache */}
                    <div className="lg:col-span-5 space-y-4">
                      {/* Smart Multi-Language & Dialogue Dual-Voice Card */}
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">
                            智能语种与角色配音
                          </span>
                          <span className="text-[11px] text-[var(--text-muted)]">
                            Edge 支持 · 可按书覆盖
                          </span>
                        </div>

                        <label className="flex items-start gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={ttsAutoLanguageVoice}
                            onChange={(e) =>
                              setTtsAutoLanguageVoice(e.target.checked)
                            }
                            className="mt-0.5 accent-[var(--accent)]"
                          />
                          <span>
                            <span className="font-medium block">
                              中 / 英 / 日语种自动匹配音色
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)]">
                              读到英文或日文整句时自动切换原生外语音色，告别中文音色硬读外文
                            </span>
                          </span>
                        </label>

                        {ttsAutoLanguageVoice && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pl-5">
                            <label className="space-y-1">
                              <span className="text-[11px] text-[var(--text-muted)] block">
                                英文句子音色
                              </span>
                              <select
                                value={ttsAutoEnglishVoice}
                                onChange={(e) =>
                                  setTtsAutoEnglishVoice(e.target.value)
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                              >
                                {EDGE_TTS_VOICES.filter((v) =>
                                  v.id.startsWith("en-")
                                ).map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {v.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="space-y-1">
                              <span className="text-[11px] text-[var(--text-muted)] block">
                                日文句子音色
                              </span>
                              <select
                                value={ttsAutoJapaneseVoice}
                                onChange={(e) =>
                                  setTtsAutoJapaneseVoice(e.target.value)
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                              >
                                {EDGE_TTS_VOICES.filter((v) =>
                                  v.id.startsWith("ja-")
                                ).map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {v.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                        )}

                        <div className="pt-2.5 border-t border-[var(--border-subtle)] space-y-2">
                          <label className="flex items-start gap-2 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={ttsDialogueVoiceEnabled}
                              onChange={(e) =>
                                setTtsDialogueVoiceEnabled(e.target.checked)
                              }
                              className="mt-0.5 accent-[var(--accent)]"
                            />
                            <span>
                              <span className="font-medium block">
                                小说旁白 / 对话双音色（轻量广播剧模式）
                              </span>
                              <span className="text-[11px] text-[var(--text-muted)]">
                                自动识别引号对白（“...”/「...」/&quot;...&quot;）并切换对白音色
                              </span>
                            </span>
                          </label>

                          {ttsDialogueVoiceEnabled && (
                            <div className="pl-5">
                              <label className="space-y-1 block">
                                <span className="text-[11px] text-[var(--text-muted)] block">
                                  默认对白音色
                                </span>
                                <select
                                  value={ttsDialogueVoice}
                                  onChange={(e) =>
                                    setTtsDialogueVoice(e.target.value)
                                  }
                                  className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                                >
                                  {EDGE_TTS_VOICES.map((v) => (
                                    <option key={v.id} value={v.id}>
                                      {v.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Persistent Server Audio Cache Card */}
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold">
                            服务端音频磁盘缓存
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={handleRefreshTtsCache}
                              className="p-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
                              title="刷新缓存统计"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={handleClearTtsCache}
                              disabled={
                                clearingTtsCache ||
                                (ttsCacheStats !== null &&
                                  ttsCacheStats.files === 0 &&
                                  ttsCacheStats.memoryEntries === 0)
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs disabled:opacity-40 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              {clearingTtsCache ? "清理中…" : "清空缓存"}
                            </button>
                          </div>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2">
                            <div className="text-sm font-semibold tabular-nums">
                              {ttsCacheStats?.files ?? 0}
                            </div>
                            <div className="text-[10px] text-[var(--text-muted)]">
                              磁盘音频段
                            </div>
                          </div>
                          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2">
                            <div className="text-sm font-semibold tabular-nums">
                              {ttsCacheStats
                                ? ttsCacheStats.totalBytes >= 1024 * 1024
                                  ? `${(
                                      ttsCacheStats.totalBytes /
                                      (1024 * 1024)
                                    ).toFixed(1)} MB`
                                  : `${Math.round(ttsCacheStats.totalBytes / 1024)} KB`
                                : "0 KB"}
                            </div>
                            <div className="text-[10px] text-[var(--text-muted)]">
                              占用空间
                            </div>
                          </div>
                          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2">
                            <div className="text-sm font-semibold tabular-nums">
                              {ttsCacheStats?.memoryEntries ?? 0}
                            </div>
                            <div className="text-[10px] text-[var(--text-muted)]">
                              内存热缓存
                            </div>
                          </div>
                        </div>
                        <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                          云端按 1.0x 基准缓存并同步保存逐词时间戳（上限 300 条 / 100 MB 自动 LRU 淘汰），变速无需重新合成，重启服务仍可秒开回听。
                        </p>
                      </div>
                    </div>
                  </div>
                    )}
                  </>
                )}

                {/* ─── Section 5: AI Assistant & MCP ─── */}
                {section === "ai" && aiSubTab === "models" && editingAiProfile && (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                    {/* Left: Profiles + Selected Profile Editor */}
                    <div className="lg:col-span-7 space-y-3.5">
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="text-xs font-semibold">
                              多模型配置（阅读时可一键切换）
                            </h3>
                            <p className="text-[11px] text-[var(--text-muted)] truncate">
                              可同时保存 OpenAI、DeepSeek、OpenRouter、本地 Ollama 等方案
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={handleAddAiProfile}
                            disabled={aiProfiles.length >= 20}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-medium disabled:opacity-40 cursor-pointer shrink-0"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            新增模型
                          </button>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {aiProfiles.map((profile) => {
                            const isSelected = profile.id === editingAiProfile.id;
                            const isDefault = profile.id === activeAiProfileId;
                            return (
                              <button
                                key={profile.id}
                                type="button"
                                onClick={() => setEditingAiProfileId(profile.id)}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-colors cursor-pointer ${
                                  isSelected
                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-soft)] hover:border-[var(--border-strong)] hover:text-[var(--text-ink)]"
                                }`}
                              >
                                <span className="truncate max-w-[140px]">
                                  {profile.name || profile.model || "未命名"}
                                </span>
                                {isDefault && (
                                  <span
                                    className={`px-1 py-0.5 rounded text-[9px] leading-none ${
                                      isSelected
                                        ? "border border-current/30 text-current"
                                        : "bg-[var(--accent-soft)] text-[var(--text-ink)]"
                                    }`}
                                  >
                                    默认
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Selected Profile Editor Card */}
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
                          <div className="text-xs font-semibold">
                            编辑配置：{editingAiProfile.name || "未命名"}
                          </div>
                          <div className="flex items-center gap-1.5">
                            {editingAiProfile.id !== activeAiProfileId ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setActiveAiProfileId(editingAiProfile.id)
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[11px] font-medium cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                设为默认
                              </button>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[var(--accent-soft)] text-[11px] font-medium">
                                <Check className="w-3 h-3" />
                                当前默认
                              </span>
                            )}
                            {aiProfiles.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleDeleteAiProfile(editingAiProfile.id)
                                }
                                className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                                title="删除此模型配置"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-[var(--text-muted)] mr-1">
                            快捷预设：
                          </span>
                          {AI_PRESETS.map((p) => (
                            <button
                              key={p.label}
                              type="button"
                              onClick={() => {
                                updateEditingAiProfile({
                                  baseUrl: p.baseUrl,
                                  model: p.model,
                                  name:
                                    editingAiProfile.name.startsWith("模型配置") ||
                                    editingAiProfile.name === "默认模型"
                                      ? p.label.split(" ")[0]
                                      : editingAiProfile.name,
                                });
                              }}
                              className="px-2 py-0.5 rounded-md text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-soft)] hover:border-[var(--border-strong)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                              配置名称
                            </label>
                            <input
                              type="text"
                              value={editingAiProfile.name}
                              onChange={(e) =>
                                updateEditingAiProfile({ name: e.target.value })
                              }
                              placeholder="例如 DeepSeek / GPT-4o / Ollama"
                              className="w-full px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                              模型名称 (Model)
                            </label>
                            <input
                              type="text"
                              value={editingAiProfile.model}
                              onChange={(e) =>
                                updateEditingAiProfile({ model: e.target.value })
                              }
                              placeholder="gpt-4o-mini / deepseek-chat"
                              className="w-full px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                              Base URL
                            </label>
                            <input
                              type="url"
                              value={editingAiProfile.baseUrl}
                              onChange={(e) =>
                                updateEditingAiProfile({ baseUrl: e.target.value })
                              }
                              placeholder="https://api.openai.com/v1"
                              className="w-full px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            />
                          </div>

                          <div>
                            <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                              API Key{" "}
                              {editingAiProfile.hasApiKey &&
                                `(${editingAiProfile.apiKeyPreview})`}
                            </label>
                            <input
                              type="password"
                              value={editingAiProfile.apiKey}
                              onChange={(e) =>
                                updateEditingAiProfile({
                                  apiKey: e.target.value,
                                  clearApiKey: false,
                                })
                              }
                              placeholder={
                                editingAiProfile.hasApiKey
                                  ? "留空保持原 Key 不变"
                                  : "本地 Ollama 可留空"
                              }
                              className="w-full px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            />
                            {editingAiProfile.hasApiKey && (
                              <label className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={editingAiProfile.clearApiKey}
                                  onChange={(e) =>
                                    updateEditingAiProfile({
                                      clearApiKey: e.target.checked,
                                    })
                                  }
                                  className="rounded accent-[var(--accent)]"
                                />
                                清除已保存的 API Key
                              </label>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={handleTestAi}
                            disabled={testing}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs font-medium hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                          >
                            {testing && (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            )}
                            测试当前配置连接
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Right: System Prompt + Global Token Usage */}
                    <div className="lg:col-span-5 space-y-3.5">
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-2">
                        <label className="block text-xs font-semibold">
                          伴读人设提示词（System Prompt）
                        </label>
                        <p className="text-[11px] text-[var(--text-muted)]">
                          全部模型配置共享，用于约束 AI 伴读的回答风格与语气。
                        </p>
                        <textarea
                          rows={5}
                          value={systemPrompt}
                          onChange={(e) => setSystemPrompt(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-xs sm:text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)] resize-y"
                        />
                        <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
                          <div className="text-xs font-semibold">
                            防剧透边界粒度
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {(
                              [
                                {
                                  id: "sentence" as const,
                                  label: "当前页末句（推荐）",
                                },
                                { id: "chapter" as const, label: "整章开放" },
                              ]
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setAiSpoilerGranularity(opt.id)}
                                className={`px-2 py-1.5 rounded-lg border text-[11px] transition-colors cursor-pointer ${
                                  aiSpoilerGranularity === opt.id
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-ink)] font-medium"
                                    : "border-[var(--border-subtle)] text-[var(--text-soft)] hover:bg-[var(--bg-hover)]"
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                          <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                            开启严防剧透时，句级边界仅开放当前章已读到当前页最后一句的内容；整章模式允许检索当前章全文。阅读器 AI 抽屉内也可随时切换。
                          </p>
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-2.5">
                        <div className="flex items-center gap-1.5 text-xs font-semibold">
                          <BarChart3 className="w-3.5 h-3.5" />
                          <span>全库 AI Token 用量统计</span>
                        </div>
                        {globalAiUsage && globalAiUsage.message_count > 0 ? (
                          <>
                            <div className="grid grid-cols-3 gap-2 text-center">
                              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-2">
                                <div className="text-[11px] text-[var(--text-muted)]">
                                  总计 Tokens
                                </div>
                                <div className="text-sm font-semibold tabular-nums mt-0.5">
                                  {globalAiUsage.total_tokens.toLocaleString()}
                                </div>
                              </div>
                              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-2">
                                <div className="text-[11px] text-[var(--text-muted)]">
                                  输入 / 输出
                                </div>
                                <div className="text-[11px] font-medium tabular-nums mt-1">
                                  {globalAiUsage.prompt_tokens.toLocaleString()} /{" "}
                                  {globalAiUsage.completion_tokens.toLocaleString()}
                                </div>
                              </div>
                              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-2">
                                <div className="text-[11px] text-[var(--text-muted)]">
                                  AI 回复数
                                </div>
                                <div className="text-sm font-semibold tabular-nums mt-0.5">
                                  {globalAiUsage.message_count}
                                </div>
                              </div>
                            </div>
                            {globalAiUsage.by_model.length > 0 && (
                              <div className="space-y-1 pt-1">
                                {globalAiUsage.by_model.slice(0, 6).map((row) => (
                                  <div
                                    key={row.model}
                                    className="flex items-center justify-between text-[11px] text-[var(--text-soft)] px-1"
                                  >
                                    <span className="font-mono truncate max-w-[60%]">
                                      {row.model}
                                    </span>
                                    <span className="tabular-nums text-[var(--text-muted)]">
                                      {row.total_tokens.toLocaleString()} tokens ·{" "}
                                      {row.messages} 次
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </>
                        ) : (
                          <p className="text-xs text-[var(--text-muted)]">
                            暂无 AI 对话记录。在阅读器中打开 AI 伴读提问后，此处将自动统计各模型 Token 消耗。
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {section === "ai" && aiSubTab === "mcp" && (
                  <McpSettingsPanel
                    enabled={mcpEnabled}
                    allowWrites={mcpAllowWrites}
                    savedEnabled={mcpSavedEnabled}
                    savedAllowWrites={mcpSavedAllowWrites}
                    saving={saving}
                    saveVersion={mcpSaveVersion}
                    hasToken={mcpHasToken}
                    tokenPreview={mcpTokenPreview}
                    onEnabledChange={setMcpEnabled}
                    onAllowWritesChange={setMcpAllowWrites}
                    onMcpPublicSync={handleMcpPublicSync}
                  />
                )}

                {/* ─── Section 6: Sync & Catalog Sources (KOReader + OPDS) ─── */}
                {section === "sync" && (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                    {/* Left: KOReader kosync server config */}
                    <div className="lg:col-span-7 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <h3 className="text-xs font-semibold">
                            KOReader 进度同步（Kindle / Kobo / 墨水屏）
                          </h3>
                          <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                            完整兼容官方 kosync 协议，让 KOReader 与 Web 端双向共享 EPUB / PDF 阅读进度。
                          </p>
                        </div>
                        <label className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer shrink-0">
                          <input
                            type="checkbox"
                            checked={koEnabled}
                            onChange={(e) => setKoEnabled(e.target.checked)}
                            className="rounded accent-[var(--accent)]"
                          />
                          启用
                        </label>
                      </div>

                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-[var(--text-muted)]">
                          自定义同步服务器地址（Custom Sync Server）
                        </div>
                        <div className="flex items-center gap-2">
                          <code className="flex-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] font-mono text-xs break-all">
                            {koServerUrl || "/api/koreader"}
                          </code>
                          <button
                            type="button"
                            onClick={() =>
                              copyToClipboard(
                                koServerUrl || `${window.location.origin}/api/koreader`,
                                () => {
                                  setKoCopiedUrl(true);
                                  setTimeout(() => setKoCopiedUrl(false), 1800);
                                }
                              )
                            }
                            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs cursor-pointer"
                          >
                            {koCopiedUrl ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            {koCopiedUrl ? "已复制" : "复制"}
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                            同步用户名
                          </label>
                          <input
                            type="text"
                            value={koUsername}
                            onChange={(e) => setKoUsername(e.target.value)}
                            placeholder="inkleaf"
                            className="w-full px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                            同步密码 {koHasPassword && "（已设置）"}
                          </label>
                          <input
                            type="password"
                            value={koPassword}
                            onChange={(e) => {
                              setKoPassword(e.target.value);
                              setKoClearPassword(false);
                            }}
                            placeholder={
                              koHasPassword
                                ? "留空保持当前同步密码"
                                : "设置供 KOReader 登录的密码"
                            }
                            className="w-full px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                          />
                          {koHasPassword && (
                            <label className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={koClearPassword}
                                onChange={(e) =>
                                  setKoClearPassword(e.target.checked)
                                }
                                className="rounded accent-[var(--accent)]"
                              />
                              清除已保存的同步密码
                            </label>
                          )}
                        </div>
                      </div>

                      <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-soft)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={koAllowReg}
                          onChange={(e) => setKoAllowReg(e.target.checked)}
                          className="rounded accent-[var(--accent)]"
                        />
                        允许在 KOReader 设备端首次点击「注册」自动创建/绑定同步账号
                      </label>

                      <div className="rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] p-3 text-[11px] text-[var(--text-muted)] space-y-1 leading-relaxed">
                        <div className="font-medium text-[var(--text-soft)]">
                          KOReader 配置步骤：
                        </div>
                        <div>
                          1. 打开书籍 → 顶部菜单「工具（扳手）」→「进度同步」→「自定义同步服务器」，填入上方地址。
                        </div>
                        <div>
                          2. 使用上方用户名与密码点击「登录」（若未设密码且勾选允许注册，也可直接点「注册」）。
                        </div>
                        <div>
                          3. 保持默认「二进制（Binary）」文档匹配方式，通过 OPDS 或下载同一电子书即可自动双向同步。
                        </div>
                      </div>
                    </div>

                    {/* Right: OPDS Catalogs + Recent KOReader Sync Activity */}
                    <div className="lg:col-span-5 space-y-4">
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <h3 className="text-xs font-semibold">OPDS 远程书库</h3>
                            <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                              浏览远程 OPDS 1.2 / 2.0 书源导入书籍，或对外发布本地书库订阅。
                            </p>
                          </div>
                          <Link
                            href="/opds"
                            onClick={() => onClose?.()}
                            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-medium"
                          >
                            <Rss className="w-3.5 h-3.5" />
                            前往 OPDS
                          </Link>
                        </div>

                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-[var(--text-muted)]">
                            本地书库 OPDS 订阅地址（供 KOReader / 静读天下订阅）
                          </div>
                          <div className="flex items-center gap-2">
                            <code className="flex-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] font-mono text-xs break-all">
                              {opdsServerUrl || "/api/opds"}
                            </code>
                            <button
                              type="button"
                              onClick={() =>
                                copyToClipboard(
                                  opdsServerUrl || `${window.location.origin}/api/opds`,
                                  () => {
                                    setOpdsCopiedUrl(true);
                                    setTimeout(() => setOpdsCopiedUrl(false), 1800);
                                  }
                                )
                              }
                              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs cursor-pointer"
                            >
                              {opdsCopiedUrl ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              {opdsCopiedUrl ? "已复制" : "复制"}
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-2.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold">
                            最近 KOReader 同步记录（{koRecords.length}）
                          </span>
                          <button
                            type="button"
                            onClick={async () => {
                              const r = await fetch("/api/koreader/status", {
                                cache: "no-store",
                              }).catch(() => null);
                              if (r?.ok) {
                                const d = await r.json();
                                if (Array.isArray(d.records)) setKoRecords(d.records);
                              }
                            }}
                            className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" />
                            刷新
                          </button>
                        </div>

                        {koRecords.length === 0 ? (
                          <p className="text-xs text-[var(--text-muted)]">
                            暂无来自 KOReader 设备的同步记录。
                          </p>
                        ) : (
                          <div className="space-y-1.5 max-h-56 overflow-y-auto">
                            {koRecords.slice(0, 12).map((rec) => (
                              <div
                                key={rec.document}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs"
                              >
                                <div className="min-w-0">
                                  <div className="font-medium truncate">
                                    {rec.book_title ||
                                      `未入库文档 (${rec.document.slice(0, 10)}…)`}
                                  </div>
                                  <div className="text-[11px] text-[var(--text-muted)] truncate">
                                    {rec.device || "KOReader"} ·{" "}
                                    {Math.round((rec.percentage || 0) * 100)}% ·{" "}
                                    {new Date(rec.updated_at).toLocaleString()}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const r = await fetch(
                                      `/api/koreader/status?document=${encodeURIComponent(
                                        rec.document
                                      )}`,
                                      { method: "DELETE" }
                                    );
                                    if (r.ok) {
                                      const d = await r.json();
                                      if (Array.isArray(d.records))
                                        setKoRecords(d.records);
                                    }
                                  }}
                                  className="p-1 rounded text-[var(--text-muted)] hover:text-red-500 cursor-pointer shrink-0"
                                  title="删除此同步记录"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* ─── Section 7: Access Security & Backup ─── */}
                {section === "security" && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                      <div className="lg:col-span-7 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <h3 className="text-xs font-semibold">单用户访问密码</h3>
                            <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                              在局域网或公网部署时保护你的书库、笔记、AI 配置与阅读进度。
                            </p>
                          </div>
                          <span
                            className={`shrink-0 px-2 py-0.5 rounded text-[11px] font-medium ${
                              hasPassword || envPasswordLocked
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                                : "bg-[var(--bg-muted)] text-[var(--text-muted)]"
                            }`}
                          >
                            {hasPassword || envPasswordLocked ? "已启用保护" : "免密访问"}
                          </span>
                        </div>

                        {envPasswordLocked ? (
                          <p className="text-xs text-[var(--text-muted)] bg-[var(--bg-card)] border border-[var(--border-subtle)] rounded-lg p-3 leading-relaxed">
                            当前访问密码由服务器环境变量{" "}
                            <code className="font-mono">ACCESS_PASSWORD</code>{" "}
                            锁定管理，如需修改请更新环境变量并重启服务。
                          </p>
                        ) : (
                          <div className="space-y-2.5">
                            <input
                              type="password"
                              value={newPassword}
                              onChange={(e) => {
                                setNewPassword(e.target.value);
                                setClearPassword(false);
                              }}
                              placeholder={
                                hasPassword
                                  ? "已启用密码保护（输入新密码可修改）"
                                  : "留空则免密访问；输入密码即可启用保护"
                              }
                              className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] text-sm focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            />
                            {hasPassword && (
                              <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={clearPassword}
                                  onChange={(e) =>
                                    setClearPassword(e.target.checked)
                                  }
                                  className="rounded accent-[var(--accent)]"
                                />
                                取消密码保护（下次免密直接进入）
                              </label>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="lg:col-span-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-2 text-xs text-[var(--text-muted)] leading-relaxed">
                        <div className="font-semibold text-[var(--text-ink)]">
                          保护范围说明
                        </div>
                        <p>
                          · 开启后，所有网页入口、API 接口与本地 OPDS 订阅（Basic Auth）均会校验此访问密码。
                        </p>
                        <p>
                          · KOReader 进度同步使用「同步与书源」中独立设置的用户名与密码，互不影响。
                        </p>
                      </div>
                    </div>

                    {/* Data Backup & Restore */}
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-paper)]/55 p-4 space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-xs font-semibold flex items-center gap-1.5">
                            <Archive className="w-3.5 h-3.5 text-[var(--accent)]" />
                            数据备份与迁移恢复
                          </h3>
                          <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                            支持轻量 JSON 配置迁移与完整书库 ZIP 打包备份，恢复时按书籍指纹安全合并，不覆盖已有书籍。
                          </p>
                        </div>
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={backupIncludeSecrets}
                            onChange={(e) =>
                              setBackupIncludeSecrets(e.target.checked)
                            }
                            className="rounded accent-[var(--accent)]"
                          />
                          导出时包含 API Key / OPDS 密码等敏感凭据
                        </label>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {/* Settings JSON Card */}
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 flex flex-col justify-between gap-3">
                          <div className="space-y-1">
                            <div className="text-xs font-semibold">
                              设置配置备份（JSON）
                            </div>
                            <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                              包含排版主题、自定义 CSS、过滤规则、听书配置与发音词典、AI 模型列表、OPDS 书源、书架与标签定义。
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={exportingKind !== null || importingSettings || importingLibrary}
                              onClick={() => handleExportBackup("settings")}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-paper)] hover:bg-[var(--bg-hover)] disabled:opacity-50 text-xs font-medium transition-colors cursor-pointer"
                            >
                              {exportingKind === "settings" ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Download className="w-3.5 h-3.5" />
                              )}
                              {exportingKind === "settings" ? "导出中…" : "导出设置 JSON"}
                            </button>
                            <input
                              ref={settingsImportInputRef}
                              type="file"
                              accept=".json,application/json"
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) handleImportSettingsFile(f);
                              }}
                            />
                            <button
                              type="button"
                              disabled={importingSettings || importingLibrary || exportingKind !== null}
                              onClick={() => settingsImportInputRef.current?.click()}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:opacity-90 disabled:opacity-50 text-xs font-medium transition-opacity cursor-pointer"
                            >
                              {importingSettings ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Upload className="w-3.5 h-3.5" />
                              )}
                              {importingSettings ? "导入中…" : "导入设置 JSON"}
                            </button>
                          </div>
                        </div>

                        {/* Full Library ZIP Card */}
                        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 flex flex-col justify-between gap-3">
                          <div className="space-y-1">
                            <div className="text-xs font-semibold">
                              全库完整备份（ZIP）
                            </div>
                            <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                              打包全部电子书原文件、封面、自定义字体、阅读进度、划线批注、书签、阅读统计、双语译文缓存、AI 对话与系统配置，便于整机迁移。
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={exportingKind !== null || importingLibrary || importingSettings}
                              onClick={() => handleExportBackup("library")}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-paper)] hover:bg-[var(--bg-hover)] disabled:opacity-50 text-xs font-medium transition-colors cursor-pointer"
                            >
                              {exportingKind === "library" ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Download className="w-3.5 h-3.5" />
                              )}
                              {exportingKind === "library" ? "打包中…" : "导出全库 ZIP"}
                            </button>
                            <input
                              ref={libraryImportInputRef}
                              type="file"
                              accept=".zip,application/zip"
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) handleImportLibraryZip(f);
                              }}
                            />
                            <button
                              type="button"
                              disabled={importingLibrary || importingSettings || exportingKind !== null}
                              onClick={() => libraryImportInputRef.current?.click()}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] hover:opacity-90 disabled:opacity-50 text-xs font-medium transition-opacity cursor-pointer"
                            >
                              {importingLibrary ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Upload className="w-3.5 h-3.5" />
                              )}
                              {importingLibrary ? "恢复中…" : "从 ZIP 恢复（安全合并）"}
                            </button>
                          </div>
                        </div>
                      </div>

                      {backupNotice && (
                        <div
                          className={`flex items-start gap-2 px-3 py-2 rounded-lg text-xs leading-relaxed ${
                            backupNotice.type === "ok"
                              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20"
                              : "bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20"
                          }`}
                        >
                          {backupNotice.type === "ok" ? (
                            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                          ) : (
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                          )}
                          <span>{backupNotice.text}</span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Sticky Footer with inline status feedback */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 px-5 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-card)]">
                <div className="min-w-0 flex-1">
                  {statusMsg && (
                    <div
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs ${
                        statusMsg.type === "ok"
                          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                          : "bg-red-500/10 text-red-600 dark:text-red-400"
                      }`}
                    >
                      {statusMsg.type === "ok" ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className="truncate">{statusMsg.text}</span>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {mode === "modal" && onClose && (
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-4 py-1.5 rounded-lg text-xs sm:text-sm text-[var(--text-muted)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                    >
                      关闭
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-5 py-1.5 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 text-[var(--accent-contrast)] text-xs sm:text-sm font-medium transition-colors cursor-pointer"
                  >
                    {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                    保存设置
                  </button>
                </div>
              </div>
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
