import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";

export const runtime = "nodejs";

type BuiltinFontSpec =
  | {
      kind: "fontsource";
      packageDir: string;
      weights: number[];
    }
  | {
      kind: "lxgw";
      packageDir: string;
    }
  | {
      kind: "misans";
      packageDir: string;
    };

const NODE_MODULES = path.resolve(process.cwd(), "node_modules");

const BUILTIN_FONT_MAP: Record<string, BuiltinFontSpec> = {
  // English Serif
  bitter: {
    kind: "fontsource",
    packageDir: "@fontsource/bitter",
    weights: [300, 400, 500, 600, 700],
  },
  literata: {
    kind: "fontsource",
    packageDir: "@fontsource/literata",
    weights: [300, 400, 500, 600, 700],
  },
  merriweather: {
    kind: "fontsource",
    packageDir: "@fontsource/merriweather",
    weights: [300, 400, 500, 600, 700],
  },
  "noto-serif": {
    kind: "fontsource",
    packageDir: "@fontsource/noto-serif",
    weights: [300, 400, 500, 600, 700],
  },
  // English Sans-Serif
  roboto: {
    kind: "fontsource",
    packageDir: "@fontsource/roboto",
    weights: [300, 400, 500, 600, 700],
  },
  "noto-sans": {
    kind: "fontsource",
    packageDir: "@fontsource/noto-sans",
    weights: [300, 400, 500, 600, 700],
  },
  "open-sans": {
    kind: "fontsource",
    packageDir: "@fontsource/open-sans",
    weights: [300, 400, 500, 600, 700],
  },
  inter: {
    kind: "fontsource",
    packageDir: "@fontsource/inter",
    weights: [300, 400, 500, 600, 700],
  },
  // Monospace
  "fira-code": {
    kind: "fontsource",
    packageDir: "@fontsource/fira-code",
    weights: [300, 400, 500, 600, 700],
  },
  "roboto-mono": {
    kind: "fontsource",
    packageDir: "@fontsource/roboto-mono",
    weights: [300, 400, 500, 600, 700],
  },
  "ibm-plex-mono": {
    kind: "fontsource",
    packageDir: "@fontsource/ibm-plex-mono",
    weights: [300, 400, 500, 600, 700],
  },
  // Chinese CJK
  "noto-serif-sc": {
    kind: "fontsource",
    packageDir: "@fontsource/noto-serif-sc",
    weights: [300, 400, 500, 600, 700],
  },
  "noto-sans-sc": {
    kind: "fontsource",
    packageDir: "@fontsource/noto-sans-sc",
    weights: [300, 400, 500, 600, 700],
  },
  "lxgw-wenkai": {
    kind: "lxgw",
    packageDir: "lxgw-wenkai-screen-web/lxgwwenkaigbscreen",
  },
  misans: {
    kind: "misans",
    packageDir: "misans-webfont",
  },
};

const ALLOWED_EXT_MIME: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

const bundleCssCache = new Map<string, string>();

async function buildBundleCss(
  slug: string,
  spec: BuiltinFontSpec,
  baseDir: string
): Promise<string> {
  const cached = bundleCssCache.get(slug);
  if (cached) return cached;

  let css = "";
  if (spec.kind === "fontsource") {
    const parts: string[] = [];
    for (const w of spec.weights) {
      const p = path.join(baseDir, `${w}.css`);
      try {
        parts.push(await fs.promises.readFile(p, "utf8"));
      } catch {
        // skip unavailable weight
      }
    }
    css = parts.join("\n");
  } else if (spec.kind === "lxgw") {
    const minPath = path.join(baseDir, "result.css");
    css = await fs.promises.readFile(minPath, "utf8");
  } else if (spec.kind === "misans") {
    // Combine MiSans Regular (main Simplified Chinese) + MiSans L3 (GB18030 rare chars)
    const regularPath = path.join(
      baseDir,
      "misans",
      "misans-regular",
      "result.min.css"
    );
    const l3Path = path.join(
      baseDir,
      "misans-l3",
      "misans-l3",
      "result.min.css"
    );
    const regularCss = (await fs.promises.readFile(regularPath, "utf8")).replace(
      /url\(\.\//g,
      "url(./misans/misans-regular/"
    );
    const l3Css = (await fs.promises.readFile(l3Path, "utf8")).replace(
      /url\(\.\//g,
      "url(./misans-l3/misans-l3/"
    );
    css = `${regularCss}\n${l3Css}`;
  }

  bundleCssCache.set(slug, css);
  return css;
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ slug: string; file: string[] }> }
) {
  const { slug, file } = await context.params;
  const spec = BUILTIN_FONT_MAP[slug];
  if (!spec || !Array.isArray(file) || file.length === 0) {
    return NextResponse.json({ error: "字体资源不存在" }, { status: 404 });
  }

  // Reject null bytes, dotfiles, or parent traversal segments
  for (const seg of file) {
    if (
      !seg ||
      seg === "." ||
      seg === ".." ||
      seg.startsWith(".") ||
      seg.includes("\0") ||
      seg.includes("\\")
    ) {
      return NextResponse.json({ error: "非法路径" }, { status: 400 });
    }
  }

  const baseDir = path.resolve(NODE_MODULES, spec.packageDir);

  // Virtual bundled stylesheet endpoint: /api/builtin-fonts/<slug>/bundle.css
  if (file.length === 1 && file[0] === "bundle.css") {
    try {
      const css = await buildBundleCss(slug, spec, baseDir);
      return new NextResponse(css, {
        status: 200,
        headers: {
          "Content-Type": "text/css; charset=utf-8",
          "Cache-Control": "public, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return NextResponse.json({ error: "字体样式表不可用" }, { status: 404 });
    }
  }

  const relPath = file.join("/");
  const ext = path.extname(relPath).toLowerCase();
  const mime = ALLOWED_EXT_MIME[ext];
  if (!mime) {
    return NextResponse.json({ error: "不支持的文件类型" }, { status: 400 });
  }

  const targetPath = path.resolve(baseDir, relPath);
  if (!targetPath.startsWith(baseDir + path.sep)) {
    return NextResponse.json({ error: "非法路径" }, { status: 400 });
  }

  try {
    const stat = await fs.promises.stat(targetPath);
    if (!stat.isFile()) {
      return NextResponse.json({ error: "文件不存在" }, { status: 404 });
    }
    const buf = await fs.promises.readFile(targetPath);
    return new NextResponse(buf, {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Content-Length": String(buf.length),
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "字体文件不存在" }, { status: 404 });
  }
}
