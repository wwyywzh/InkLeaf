import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";

export const runtime = "nodejs";

const PDFJS_ROOT = path.resolve(process.cwd(), "node_modules", "pdfjs-dist");

const ALLOWED_STATIC_FILES: Record<string, { relPath: string; contentType: string }> = {
  "pdf.worker.min.mjs": {
    relPath: "legacy/build/pdf.worker.min.mjs",
    contentType: "application/javascript; charset=utf-8",
  },
  "pdf.worker.mjs": {
    relPath: "legacy/build/pdf.worker.mjs",
    contentType: "application/javascript; charset=utf-8",
  },
};

const ALLOWED_SUBDIRS: Record<string, { extMime: Record<string, string> }> = {
  cmaps: {
    extMime: {
      ".bcmap": "application/octet-stream",
    },
  },
  standard_fonts: {
    extMime: {
      ".pfb": "application/octet-stream",
      ".ttf": "font/ttf",
      ".otf": "font/otf",
      ".woff": "font/woff",
      ".woff2": "font/woff2",
    },
  },
};

function isSafeSegment(seg: string): boolean {
  return (
    seg.length > 0 &&
    seg.length <= 128 &&
    seg !== "." &&
    seg !== ".." &&
    !seg.includes("/") &&
    !seg.includes("\\") &&
    !seg.includes("\0") &&
    /^[a-zA-Z0-9._-]+$/.test(seg)
  );
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ file: string[] }> }
) {
  const { file } = await context.params;
  if (!Array.isArray(file) || file.length === 0 || file.length > 2) {
    return NextResponse.json({ error: "Invalid asset path" }, { status: 400 });
  }

  for (const seg of file) {
    if (!isSafeSegment(seg)) {
      return NextResponse.json({ error: "Invalid asset segment" }, { status: 400 });
    }
  }

  let absPath: string | null = null;
  let contentType = "application/octet-stream";

  if (file.length === 1) {
    const entry = ALLOWED_STATIC_FILES[file[0]];
    if (!entry) {
      return NextResponse.json({ error: "Asset not found" }, { status: 404 });
    }
    absPath = path.resolve(PDFJS_ROOT, entry.relPath);
    contentType = entry.contentType;
  } else {
    const [subdir, name] = file;
    const rule = ALLOWED_SUBDIRS[subdir];
    if (!rule) {
      return NextResponse.json({ error: "Asset directory not allowed" }, { status: 404 });
    }
    const ext = path.extname(name).toLowerCase();
    const mime = rule.extMime[ext];
    if (!mime) {
      return NextResponse.json({ error: "Asset type not allowed" }, { status: 404 });
    }
    const baseDir = path.resolve(PDFJS_ROOT, subdir);
    const candidate = path.resolve(baseDir, name);
    if (!candidate.startsWith(baseDir + path.sep)) {
      return NextResponse.json({ error: "Forbidden path" }, { status: 400 });
    }
    absPath = candidate;
    contentType = mime;
  }

  if (!absPath.startsWith(PDFJS_ROOT + path.sep)) {
    return NextResponse.json({ error: "Forbidden path" }, { status: 400 });
  }

  try {
    const realRoot = await fs.promises.realpath(PDFJS_ROOT);
    const lstat = await fs.promises.lstat(absPath);
    if (!lstat.isFile() || lstat.isSymbolicLink()) {
      return NextResponse.json({ error: "Asset not found" }, { status: 404 });
    }
    const realTarget = await fs.promises.realpath(absPath);
    if (!realTarget.startsWith(realRoot + path.sep)) {
      return NextResponse.json({ error: "Forbidden path" }, { status: 400 });
    }
    const data = await fs.promises.readFile(realTarget);
    const hasVersion = Boolean(_req.nextUrl.searchParams.get("v"));
    return new NextResponse(data, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(data.length),
        "Cache-Control": hasVersion
          ? "public, max-age=31536000, immutable"
          : "public, max-age=86400, must-revalidate",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "Asset not found" }, { status: 404 });
  }
}
