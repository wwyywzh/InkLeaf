import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-guard";
import { getOpdsSourceById } from "@/lib/db";
import {
  classifyIngestError,
  ingestBookBuffer,
  MAX_BOOK_BYTES,
} from "@/lib/book-ingest";
import { assertHttpUrl, buildScopedOpdsHeaders } from "@/lib/opds";

export const runtime = "nodejs";

function extractDispositionFilename(header: string | null): string {
  if (!header) return "";
  const starMatch = header.match(/filename\*\s*=\s*UTF-8''([^;\s]+)/i);
  if (starMatch?.[1]) {
    try {
      return decodeURIComponent(starMatch[1]);
    } catch {
      return starMatch[1];
    }
  }
  const plainMatch = header.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i);
  return (plainMatch?.[1] || plainMatch?.[2] || "").trim();
}

function inferFilenameFromResponse(
  url: string,
  contentDisposition: string | null,
  effectiveContentType: string
): string {
  const dispName = extractDispositionFilename(contentDisposition);
  if (/\.(epub|pdf|mobi|azw3|azw|prc|txt|md|markdown)$/i.test(dispName)) {
    return dispName;
  }
  try {
    const pathname = new URL(url).pathname;
    const base = decodeURIComponent(pathname.split("/").pop() || "");
    if (/\.(epub|pdf|mobi|azw3|azw|prc|txt|md|markdown)$/i.test(base)) {
      return base;
    }
  } catch {
    // ignore
  }
  const ct = effectiveContentType.toLowerCase();
  if (ct.includes("pdf")) return "opds-book.pdf";
  if (ct.includes("amazon.ebook")) return "opds-book.azw3";
  if (ct.includes("mobipocket") || ct.includes("mobi")) return "opds-book.mobi";
  if (ct.includes("epub")) return "opds-book.epub";
  if (ct.includes("text/markdown")) return "opds-book.md";
  if (ct.startsWith("text/plain")) return "opds-book.txt";
  // Return extensionless name so magic-byte sniffing decides accurately
  return "opds-book";
}

async function readResponseWithLimit(
  res: Response,
  maxBytes: number
): Promise<Buffer> {
  const declaredLen = Number(res.headers.get("content-length") || "0");
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new Error("远程电子书体积超过上限（最大支持 200 MB）");
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error("远程电子书体积超过上限（最大支持 200 MB）");
    }
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("远程电子书体积超过上限（最大支持 200 MB）");
      }
      chunks.push(Buffer.from(value));
    }
  }
  return Buffer.concat(chunks, total);
}

export async function POST(req: NextRequest) {
  const denied = await requireAuth(req);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const url = typeof body?.url === "string" ? body.url.trim() : "";
  const sourceId = typeof body?.sourceId === "string" ? body.sourceId : "";
  const fallbackTitle =
    typeof body?.title === "string" && body.title.trim()
      ? body.title.trim()
      : "OPDS 导入书籍";
  const fallbackAuthor =
    typeof body?.author === "string" ? body.author.trim() : "";
  const hintMime = typeof body?.type === "string" ? body.type.trim() : "";

  if (!url) {
    return NextResponse.json({ error: "缺少电子书下载链接" }, { status: 400 });
  }

  try {
    assertHttpUrl(url);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "无效地址" },
      { status: 400 }
    );
  }

  const source = sourceId ? getOpdsSourceById(sourceId) : null;
  const headers = buildScopedOpdsHeaders(url, source);

  try {
    const upstream = await fetch(url, {
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(60000),
    });

    if (!upstream.ok) {
      return NextResponse.json(
        { error: `下载电子书失败 (${upstream.status})` },
        { status: 502 }
      );
    }

    const buffer = await readResponseWithLimit(upstream, MAX_BOOK_BYTES);
    if (buffer.length === 0) {
      return NextResponse.json({ error: "下载到的文件为空" }, { status: 502 });
    }

    const rawCt = (upstream.headers.get("content-type") || "").toLowerCase();
    const isGenericCt =
      !rawCt ||
      rawCt.includes("octet-stream") ||
      rawCt.includes("binary/octet-stream");
    const effectiveContentType = isGenericCt ? hintMime : rawCt;
    const filename = inferFilenameFromResponse(
      upstream.url || url,
      upstream.headers.get("content-disposition"),
      effectiveContentType
    );

    const pdfPassword =
      typeof body?.password === "string" ? body.password.slice(0, 256) : undefined;

    const result = await ingestBookBuffer({
      buffer,
      filename,
      contentType: effectiveContentType,
      fallbackTitle,
      fallbackAuthor,
      pdfPassword,
    });

    return NextResponse.json(
      {
        book: result.book,
        duplicate: result.duplicate,
        convertedFrom: result.convertedFrom,
      },
      { status: result.duplicate ? 200 : 201 }
    );
  } catch (err) {
    console.error("Failed to import OPDS book:", err);
    const { status, message, code } = classifyIngestError(err, "从 OPDS 导入失败");
    return NextResponse.json(
      { error: message, ...(code ? { code } : {}) },
      { status }
    );
  }
}
