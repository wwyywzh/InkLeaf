import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { requireAuth } from "@/lib/api-guard";
import { getAiSettings, getTtsSettings } from "@/lib/db";
import { synthesizeDeepgramTts } from "@/lib/deepgram-tts";
import { getTtsCachedAudio, setTtsCachedAudio } from "@/lib/tts-cache";
import {
  formatEdgePitch,
  preprocessTextForSpeech,
  sanitizePronunciationRules,
} from "@/lib/tts-preprocess";

export const runtime = "nodejs";

function formatEdgeRate(rate: number): string {
  const pct = Math.round((rate - 1) * 100);
  if (pct >= 0) return `+${pct}%`;
  return `${pct}%`;
}

function escapeXmlForSsml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function sanitizeEdgeVoice(voice: string): string {
  const trimmed = voice.trim();
  if (/^[a-z]{2,3}-[A-Z]{2,4}-[a-zA-Z0-9-]{1,80}$/.test(trimmed)) return trimmed;
  return "zh-CN-XiaoxiaoNeural";
}

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function detectAudioMime(buffer: Buffer): string {
  if (buffer.length >= 12) {
    const riff = buffer.subarray(0, 4).toString("ascii");
    const wave = buffer.subarray(8, 12).toString("ascii");
    if (riff === "RIFF" && wave === "WAVE") return "audio/wav";
    if (buffer.subarray(0, 4).toString("ascii") === "OggS") return "audio/ogg";
    if (buffer.subarray(0, 4).toString("ascii") === "fLaC") return "audio/flac";
  }
  if (
    buffer.length >= 3 &&
    buffer.subarray(0, 3).toString("ascii") === "ID3"
  ) {
    return "audio/mpeg";
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) {
    return "audio/mpeg";
  }
  if (buffer.length >= 8 && buffer.subarray(4, 8).toString("ascii") === "ftyp") {
    return "audio/mp4";
  }
  return "audio/mpeg";
}

import type { TtsWordBoundary } from "@/lib/types";

// Keep well below Nginx's default 4 KB proxy_buffer_size for response headers
const MAX_TIMINGS_HEADER_BYTES = 3200;

function encodeTimingsHeader(timings?: TtsWordBoundary[]): string | null {
  if (!Array.isArray(timings) || timings.length === 0) return null;
  const compact = timings
    .slice(0, 240)
    .map((t) => [t.offsetMs, t.durationMs, t.text]);
  const b64 = Buffer.from(JSON.stringify(compact), "utf8").toString("base64");
  if (b64.length > MAX_TIMINGS_HEADER_BYTES) return null;
  return b64;
}

function isRetryableEdgeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  // Never retry deterministic validation, auth, locale, or timeout errors
  if (
    msg.includes("voicelocale") ||
    msg.includes("invalid") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("400") ||
    msg.includes("401") ||
    msg.includes("403") ||
    msg.includes("abort")
  ) {
    return false;
  }
  return true;
}

async function synthesizeEdgeTtsOnce(
  text: string,
  voice: string,
  rate: number,
  pitch: number
): Promise<{ buffer: Buffer; timings: TtsWordBoundary[] }> {
  const safeVoice = sanitizeEdgeVoice(voice);
  const safeSsmlText = escapeXmlForSsml(text);
  const tts = new MsEdgeTTS({
    connectionTimeoutMs: 12000,
    synthesisTimeoutMs: 25000,
  });
  try {
    await tts.setMetadata(
      safeVoice,
      OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3,
      { wordBoundaryEnabled: true }
    );
    const { audioStream, metadataStream } = tts.toStream(safeSsmlText, {
      rate: formatEdgeRate(rate),
      pitch: formatEdgePitch(pitch),
    });

    const timings: TtsWordBoundary[] = [];
    if (metadataStream) {
      metadataStream.on("data", (chunk: Buffer | string) => {
        try {
          const parsed = JSON.parse(chunk.toString("utf8")) as {
            Metadata?: Array<{
              Type?: string;
              Data?: {
                Offset?: number;
                Duration?: number;
                text?: { Text?: string };
              };
            }>;
          };
          if (!Array.isArray(parsed?.Metadata)) return;
          for (const item of parsed.Metadata) {
            if (item?.Type !== "WordBoundary") continue;
            const rawOffset = item.Data?.Offset;
            const rawDuration = item.Data?.Duration;
            const wordText = item.Data?.text?.Text;
            if (
              typeof rawOffset === "number" &&
              typeof rawDuration === "number" &&
              typeof wordText === "string" &&
              wordText.length > 0
            ) {
              timings.push({
                offsetMs: Math.max(0, Math.round(rawOffset / 10_000)),
                durationMs: Math.max(0, Math.round(rawDuration / 10_000)),
                text: wordText,
              });
            }
          }
        } catch {
          // ignore malformed metadata chunk
        }
      });
      // Prevent unhandled error events when MsEdgeTTS destroys metadataStream on close
      metadataStream.on("error", () => {});
    }

    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      audioStream.on("data", (chunk: Buffer | Uint8Array) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      audioStream.on("end", () => resolve());
      audioStream.on("error", (err: Error) => reject(err));
    });

    return { buffer: Buffer.concat(chunks), timings };
  } finally {
    try {
      tts.close();
    } catch {
      // ignore close errors
    }
  }
}

async function synthesizeEdgeTts(
  text: string,
  voice: string,
  rate: number,
  pitch: number,
  signal?: AbortSignal
): Promise<{ buffer: Buffer; timings: TtsWordBoundary[] }> {
  const retryDelaysMs = [300, 700];
  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    if (signal?.aborted) {
      throw new Error("请求已取消");
    }
    try {
      const res = await synthesizeEdgeTtsOnce(text, voice, rate, pitch);
      if (res.buffer.length > 0) return res;
      lastErr = new Error("Edge TTS 返回空音频");
    } catch (err) {
      lastErr = err;
      if (!isRetryableEdgeError(err)) {
        break;
      }
    }
    if (attempt < retryDelaysMs.length && !signal?.aborted) {
      await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Edge TTS 合成失败");
}

async function synthesizeOpenAiTts(params: {
  text: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  voice: string;
  rate: number;
}): Promise<Buffer> {
  const url = `${params.baseUrl.replace(/\/+$/, "")}/audio/speech`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (params.apiKey) {
    headers.Authorization = `Bearer ${params.apiKey}`;
  }

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: params.model || "tts-1",
      input: params.text,
      voice: params.voice || "alloy",
      speed: Math.max(0.25, Math.min(4.0, params.rate)),
      response_format: "mp3",
    }),
    signal: AbortSignal.timeout(30000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`OpenAI TTS 接口返回 ${res.status}: ${errText.slice(0, 200)}`);
  }

  return Buffer.from(await res.arrayBuffer());
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const rawText = typeof body?.text === "string" ? body.text.trim() : "";
  if (!rawText) {
    return NextResponse.json({ error: "缺少朗读文本" }, { status: 400 });
  }
  if (rawText.length > 2000) {
    return NextResponse.json({ error: "单次朗读文本过长" }, { status: 400 });
  }

  const savedTts = getTtsSettings();
  const savedAi = getAiSettings();
  const isPreview = body?.preview === true;

  const provider =
    body.provider === "edge" ||
    body.provider === "openai" ||
    body.provider === "deepgram"
      ? body.provider
      : savedTts.provider === "openai" || savedTts.provider === "deepgram"
      ? savedTts.provider
      : "edge";

  const rate =
    typeof body.rate === "number" && Number.isFinite(body.rate)
      ? Math.max(0.5, Math.min(2.5, body.rate))
      : savedTts.rate;

  const pitch =
    typeof body.pitch === "number" && Number.isFinite(body.pitch)
      ? Math.round(Math.max(-20, Math.min(20, body.pitch)))
      : savedTts.pitch;

  const cleanTextForSpeech =
    typeof body.cleanTextForSpeech === "boolean"
      ? body.cleanTextForSpeech
      : savedTts.cleanTextForSpeech;

  const pronunciationRules = Array.isArray(body.pronunciationRules)
    ? sanitizePronunciationRules(body.pronunciationRules)
    : savedTts.pronunciationRules;

  const spokenText = preprocessTextForSpeech(rawText, {
    cleanTextForSpeech,
    pronunciationRules,
  }).slice(0, 3000);

  if (!spokenText) {
    return new NextResponse(null, {
      status: 204,
      headers: {
        "X-TTS-Empty": "1",
      },
    });
  }

  const voice =
    typeof body.voice === "string" && body.voice.trim()
      ? body.voice.trim().slice(0, 120)
      : provider === "edge"
      ? savedTts.edgeVoice
      : provider === "deepgram"
      ? savedTts.deepgramVoice
      : savedTts.openaiVoice;

  const hasPreviewCredentialOverride =
    isPreview &&
    (typeof body.openaiBaseUrl === "string" ||
      typeof body.openaiApiKey === "string" ||
      typeof body.openaiModel === "string" ||
      typeof body.deepgramBaseUrl === "string" ||
      typeof body.deepgramApiKey === "string");

  const openaiBaseUrl = (
    (isPreview && typeof body.openaiBaseUrl === "string"
      ? body.openaiBaseUrl.trim()
      : "") ||
    savedTts.openaiBaseUrl ||
    savedAi.baseUrl ||
    ""
  ).trim();
  const openaiApiKey = (
    (isPreview && typeof body.openaiApiKey === "string" && body.openaiApiKey.trim()
      ? body.openaiApiKey.trim()
      : "") ||
    savedTts.openaiApiKey ||
    savedAi.apiKey ||
    ""
  ).trim();
  const openaiModel = (
    (isPreview && typeof body.openaiModel === "string" && body.openaiModel.trim()
      ? body.openaiModel.trim()
      : "") ||
    savedTts.openaiModel ||
    "tts-1"
  ).trim();

  const deepgramBaseUrl = (
    (isPreview && typeof body.deepgramBaseUrl === "string"
      ? body.deepgramBaseUrl.trim()
      : "") ||
    savedTts.deepgramBaseUrl ||
    "https://api.deepgram.com"
  ).trim();
  const deepgramApiKey = (
    (isPreview &&
    typeof body.deepgramApiKey === "string" &&
    body.deepgramApiKey.trim()
      ? body.deepgramApiKey.trim()
      : "") ||
    savedTts.deepgramApiKey ||
    ""
  ).trim();

  // When client controls playbackRate seamlessly in the browser, synthesize and
  // cache at canonical 1.0x so speed changes never invalidate cache or re-fetch audio.
  const clientRateControl = body?.clientRateControl === true && !isPreview;
  const synthesisRate = clientRateControl ? 1.0 : rate;

  const providerScope =
    provider === "openai"
      ? `${openaiBaseUrl}|${openaiModel}`
      : provider === "deepgram"
      ? deepgramBaseUrl
      : `pitch:${pitch}`;

  const cacheVoice = provider === "edge" ? sanitizeEdgeVoice(voice) : voice;
  const cacheKey = crypto
    .createHash("sha256")
    .update(
      `${provider}|${cacheVoice}|${synthesisRate.toFixed(2)}|${providerScope}|${spokenText}`
    )
    .digest("hex");

  const skipCache = isPreview || hasPreviewCredentialOverride;
  if (!skipCache) {
    const cached = getTtsCachedAudio(cacheKey);
    if (cached) {
      const mime = cached.entry.mime || detectAudioMime(cached.entry.buffer);
      const timingsHeader = encodeTimingsHeader(cached.entry.timings);
      const headers: Record<string, string> = {
        "Content-Type": mime,
        "Content-Length": String(cached.entry.buffer.length),
        "X-TTS-Cache": "HIT",
        "X-TTS-Cache-Tier": cached.tier === "HIT-MEM" ? "memory" : "disk",
        "X-TTS-Audio-Rate": String(cached.entry.appliedRate),
      };
      if (timingsHeader) {
        headers["X-TTS-Timings"] = timingsHeader;
      }
      return new NextResponse(new Uint8Array(cached.entry.buffer), {
        status: 200,
        headers,
      });
    }
  }

  try {
    let audioBuffer: Buffer;
    let appliedRate = synthesisRate;
    let timings: TtsWordBoundary[] | undefined;

    if (provider === "openai") {
      if (!openaiBaseUrl || !isHttpUrl(openaiBaseUrl)) {
        return NextResponse.json(
          { error: "请先在设置中配置有效的 OpenAI 兼容接口地址" },
          { status: 400 }
        );
      }
      audioBuffer = await synthesizeOpenAiTts({
        text: spokenText,
        baseUrl: openaiBaseUrl,
        apiKey: openaiApiKey,
        model: openaiModel,
        voice,
        rate: synthesisRate,
      });
    } else if (provider === "deepgram") {
      if (!deepgramApiKey) {
        return NextResponse.json(
          { error: "请先在设置中配置 Deepgram API Key" },
          { status: 400 }
        );
      }
      if (!isHttpUrl(deepgramBaseUrl)) {
        return NextResponse.json(
          { error: "请先在设置中配置有效的 Deepgram Base URL" },
          { status: 400 }
        );
      }
      const result = await synthesizeDeepgramTts({
        text: spokenText,
        baseUrl: deepgramBaseUrl,
        apiKey: deepgramApiKey,
        voice,
        rate: synthesisRate,
      });
      audioBuffer = result.buffer;
      appliedRate = result.appliedRate;
    } else {
      const edgeRes = await synthesizeEdgeTts(
        spokenText,
        cacheVoice,
        synthesisRate,
        pitch,
        req.signal
      );
      audioBuffer = edgeRes.buffer;
      if (edgeRes.timings.length > 0) {
        timings = edgeRes.timings;
      }
    }

    if (audioBuffer.length === 0) {
      return NextResponse.json({ error: "语音合成返回空音频" }, { status: 502 });
    }

    const mime = detectAudioMime(audioBuffer);
    if (!skipCache) {
      setTtsCachedAudio(cacheKey, {
        buffer: audioBuffer,
        appliedRate,
        mime,
        ...(timings ? { timings } : {}),
      });
    }
    const timingsHeader = encodeTimingsHeader(timings);
    const headers: Record<string, string> = {
      "Content-Type": mime,
      "Content-Length": String(audioBuffer.length),
      "X-TTS-Cache": skipCache ? "BYPASS" : "MISS",
      "X-TTS-Audio-Rate": String(appliedRate),
    };
    if (timingsHeader) {
      headers["X-TTS-Timings"] = timingsHeader;
    }
    return new NextResponse(new Uint8Array(audioBuffer), {
      status: 200,
      headers,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "TTS 语音合成失败";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
