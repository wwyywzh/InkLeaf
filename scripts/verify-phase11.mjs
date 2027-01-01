import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function buildMinimalPdf({ title, text }) {
  const esc = (s) =>
    s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = `BT\n/F1 18 Tf\n72 720 Td\n(${esc(text)}) Tj\nET\n`;

  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream\nendobj\n`,
    `6 0 obj\n<< /Title (${esc(title)}) /Author (InkLeaf Phase 11) >>\nendobj\n`,
  ];

  const chunks = ["%PDF-1.4\n"];
  const offsets = [0];
  let cursor = Buffer.byteLength(chunks[0], "latin1");
  for (const obj of objects) {
    offsets.push(cursor);
    chunks.push(obj);
    cursor += Buffer.byteLength(obj, "latin1");
  }

  const xrefOffset = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(xref, trailer);

  return Buffer.from(chunks.join(""), "latin1");
}

async function waitForServer(url, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

function loadPdfEnhancementsModule(tmpDir) {
  const outDir = path.join(tmpDir, "compiled");
  fs.mkdirSync(outDir, { recursive: true });
  const tscBin = path.join(process.cwd(), "node_modules", ".bin", "tsc");
  execFileSync(
    tscBin,
    [
      "--module",
      "commonjs",
      "--target",
      "ES2022",
      "--esModuleInterop",
      "--skipLibCheck",
      "--outDir",
      outDir,
      path.join(process.cwd(), "src/lib/pdf-enhancements.ts"),
    ],
    { stdio: "pipe" }
  );
  return import(pathToFileURL(path.join(outDir, "pdf-enhancements.js")).href);
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inkleaf-verify-phase11-"));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const server = spawn(
    process.execPath,
    [
      path.join(process.cwd(), "node_modules/next/dist/bin/next"),
      "start",
      "-H",
      "127.0.0.1",
      "-p",
      String(port),
    ],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DATA_DIR: tmpDir,
        ACCESS_PASSWORD: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  try {
    // ─── Check 1: Auto white-margin detection (normal, dust, single dark corner, blank, cover, tiny, union) ───
    const pdfEnh = await loadPdfEnhancementsModule(tmpDir);
    const {
      detectContentBoundsFromRgba,
      unionCropBoxes,
      applySmartPdfCanvasTheme,
      getSpreadPages,
      getNextSpreadPage,
      getPrevSpreadPage,
      buildReflowParagraphsFromPdfItems,
      buildReflowParagraphsFromPlainText,
      resolvePdfPageTheme,
    } = pdfEnh.default || pdfEnh;

    const w = 200;
    const h = 200;
    const makePage = (bgR, bgG, bgB) => {
      const buf = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < buf.length; i += 4) {
        buf[i] = bgR;
        buf[i + 1] = bgG;
        buf[i + 2] = bgB;
        buf[i + 3] = 255;
      }
      return buf;
    };

    const drawTextBlock = (buf, x0, y0, x1, y1) => {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          if (y % 6 < 2 && x % 4 < 3) {
            const idx = (y * w + x) * 4;
            buf[idx] = 20;
            buf[idx + 1] = 20;
            buf[idx + 2] = 20;
          }
        }
      }
    };

    // Yellowed scan paper with 20% L/R, 15% T/B margins + isolated dust + 1 dark corner shadow
    const pageRgba = makePage(245, 238, 220);
    drawTextBlock(pageRgba, 40, 30, 160, 170);
    // 1 isolated dust pixel
    pageRgba[(10 * w + 10) * 4] = 0;
    pageRgba[(10 * w + 10) * 4 + 1] = 0;
    pageRgba[(10 * w + 10) * 4 + 2] = 0;
    // 1 dark top-left corner 3x3 patch (binding shadow / corner mark) — median corner ignores it
    for (let y = 0; y < 3; y++) {
      for (let x = 0; x < 3; x++) {
        const idx = (y * w + x) * 4;
        pageRgba[idx] = 15;
        pageRgba[idx + 1] = 15;
        pageRgba[idx + 2] = 15;
      }
    }

    const detected = detectContentBoundsFromRgba(pageRgba, w, h, 0.02);
    assert.ok(detected.right >= 0.16 && detected.right <= 0.2, `Unexpected right crop: ${detected.right}`);
    assert.ok(detected.bottom >= 0.11 && detected.bottom <= 0.15, `Unexpected bottom crop: ${detected.bottom}`);

    // Blank white page -> zero crop
    assert.deepEqual(detectContentBoundsFromRgba(makePage(255, 255, 255), w, h, 0.02), {
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    });
    // Tiny page-number-only page (< 25% W) -> zero crop
    const tinyPage = makePage(255, 255, 255);
    drawTextBlock(tinyPage, 95, 180, 110, 190);
    assert.deepEqual(detectContentBoundsFromRgba(tinyPage, w, h, 0.02), {
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    });
    // Tiny <16px buffer -> zero crop
    assert.deepEqual(detectContentBoundsFromRgba(new Uint8ClampedArray(10 * 10 * 4), 10, 10, 0.02), {
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    });
    // Dark cover page -> zero crop
    const coverCrop = detectContentBoundsFromRgba(makePage(20, 25, 40), w, h, 0.02);
    assert.deepEqual(coverCrop, { top: 0, right: 0, bottom: 0, left: 0 });

    // Real-scan regression: aged tan paper (lum ~157 < old 175 cutoff) with grain noise,
    // outer 1px cut-line shadow and blue-channel paper tint drift must NOT be treated as ink.
    const agedNoisy = new Uint8ClampedArray(w * h * 4);
    let grainSeed = 42;
    const nextNoise = () => {
      grainSeed = (grainSeed * 16807) % 2147483647;
      return (grainSeed / 2147483647 - 0.5) * 22;
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const isOuterCutLine = x === 0 || y === 0 || x === w - 1 || y === h - 1;
        const blueDrift = Math.round((1 - Math.abs(x - w / 2) / (w / 2)) * 36);
        const n = nextNoise();
        agedNoisy[i] = (isOuterCutLine ? 138 : 178) + n;
        agedNoisy[i + 1] = (isOuterCutLine ? 114 : 152) + n;
        agedNoisy[i + 2] = (isOuterCutLine ? 90 : 120) + blueDrift + n;
        agedNoisy[i + 3] = 255;
      }
    }
    for (let y = 36; y < 164; y++) {
      for (let x = 32; x < 168; x++) {
        if (y % 6 < 2 && x % 4 < 3) {
          const i = (y * w + x) * 4;
          agedNoisy[i] = 24;
          agedNoisy[i + 1] = 22;
          agedNoisy[i + 2] = 20;
        }
      }
    }
    const agedCrop = detectContentBoundsFromRgba(agedNoisy, w, h, 0.02);
    for (const edge of ["top", "right", "bottom", "left"]) {
      assert.ok(
        agedCrop[edge] >= 0.08 && agedCrop[edge] <= 0.2,
        `Aged/noisy/tint-drift paper ${edge} crop should be ~0.12-0.16, got ${agedCrop[edge]}`
      );
    }

    const merged = unionCropBoxes([
      coverCrop,
      { top: 0.14, right: 0.18, bottom: 0.12, left: 0.16 },
      { top: 0.10, right: 0.12, bottom: 0.15, left: 0.20 },
    ]);
    assert.deepEqual(merged, { top: 0.1, right: 0.12, bottom: 0.12, left: 0.16 });
    console.log("  PASS 1/6: Auto white-margin detection (yellowed paper, 1 dark corner, blank/tiny/cover guards) verified");

    // ─── Check 2: Color-preserving smart canvas theme + border caption contrast & colored-link guard ───
    const tw = 160;
    const th = 160;
    const makeSampleCanvas = () => {
      const buf = new Uint8ClampedArray(tw * th * 4);
      buf.fill(255);
      // Black body text pixel at (10, 10)
      const txtIdx = (10 * tw + 10) * 4;
      buf[txtIdx] = 10;
      buf[txtIdx + 1] = 10;
      buf[txtIdx + 2] = 10;
      // Sparse blue hyperlink stroke (4 pixels on white background in tile (2, 1))
      for (let x = 34; x < 38; x++) {
        const idx = (20 * tw + x) * 4;
        buf[idx] = 20;
        buf[idx + 1] = 90;
        buf[idx + 2] = 220;
      }
      // Contiguous 32x32 crimson-red color illustration block at x=[80..112), y=[80..112) (4 tiles)
      for (let y = 80; y < 112; y++) {
        for (let x = 80; x < 112; x++) {
          const idx = (y * tw + x) * 4;
          buf[idx] = 220;
          buf[idx + 1] = 35;
          buf[idx + 2] = 45;
        }
      }
      // Black caption text just 4px BELOW the color illustration at y=116, x=88..94
      for (let x = 88; x < 94; x++) {
        const idx = (116 * tw + x) * 4;
        buf[idx] = 12;
        buf[idx + 1] = 12;
        buf[idx + 2] = 12;
      }
      return buf;
    };

    const darkBuf = makeSampleCanvas();
    applySmartPdfCanvasTheme(darkBuf, tw, th, "dark-smart");
    // White paper at (4, 4) turns dark slate
    assert.ok(darkBuf[(4 * tw + 4) * 4] < 40, "White paper must turn dark in dark-smart");
    // Black text at (10, 10) turns light ink
    assert.ok(darkBuf[(10 * tw + 10) * 4] > 190, "Black text must turn bright in dark-smart");
    // Paper right next to sparse blue hyperlink (x=32, y=20) stays dark slate (NO bright patch!)
    assert.ok(
      darkBuf[(20 * tw + 32) * 4] < 45,
      `Paper around colored link must stay dark, got ${darkBuf[(20 * tw + 32) * 4]}`
    );
    // Blue hyperlink itself keeps blue dominance on dark background
    const linkIdx = (20 * tw + 35) * 4;
    assert.ok(
      darkBuf[linkIdx + 2] > darkBuf[linkIdx] + 40,
      "Colored hyperlink must keep blue hue on dark slate"
    );
    // Contiguous red illustration stays vivid red, NOT inverted cyan
    const illIdx = (96 * tw + 96) * 4;
    assert.ok(
      darkBuf[illIdx] > 160 && darkBuf[illIdx + 1] < 60 && darkBuf[illIdx + 2] < 70,
      `Color illustration must stay red in dark-smart, got RGB(${darkBuf[illIdx]},${darkBuf[illIdx + 1]},${darkBuf[illIdx + 2]})`
    );
    // Regression for Critical #2: black caption 4px below illustration vs paper next to it must have high contrast!
    const capTextLum = darkBuf[(116 * tw + 90) * 4];
    const capBgLum = darkBuf[(116 * tw + 82) * 4];
    assert.ok(
      Math.abs(capTextLum - capBgLum) >= 150,
      `Adjacent caption must keep high contrast (no gray-on-gray collapse), got text=${capTextLum}, bg=${capBgLum}`
    );

    const sepiaBuf = makeSampleCanvas();
    applySmartPdfCanvasTheme(sepiaBuf, tw, th, "sepia");
    assert.ok(sepiaBuf[(4 * tw + 4) * 4] > sepiaBuf[(4 * tw + 4) * 4 + 2]);
    assert.ok(sepiaBuf[illIdx] > 200 && sepiaBuf[illIdx + 1] < 50);

    const greenBuf = makeSampleCanvas();
    applySmartPdfCanvasTheme(greenBuf, tw, th, "green");
    const gp = (4 * tw + 4) * 4;
    assert.ok(greenBuf[gp + 1] > greenBuf[gp] && greenBuf[gp + 1] > greenBuf[gp + 2]);
    assert.equal(resolvePdfPageTheme("follow", "dark"), "dark-smart");
    assert.equal(resolvePdfPageTheme("original", "dark"), "original");
    console.log("  PASS 2/6: Color-preserving smart canvas themes, caption contrast & link preservation verified");

    // ─── Check 3: 2-page spread boundaries & reflow (jitter, rotation, 2-column, OCR) ───
    assert.deepEqual(getSpreadPages(1, 5, true, true), [1]);
    assert.deepEqual(getSpreadPages(2, 5, true, true), [2, 3]);
    assert.deepEqual(getSpreadPages(3, 5, true, true), [2, 3]);
    assert.deepEqual(getSpreadPages(4, 5, true, true), [4, 5]);
    assert.equal(getNextSpreadPage(1, 5, true, true), 2);
    assert.equal(getNextSpreadPage(2, 5, true, true), 4);
    // Boundary no-op regressions (Medium #7)
    assert.equal(getNextSpreadPage(4, 5, true, true), 4, "Already on final spread [4,5] -> no-op");
    assert.equal(getPrevSpreadPage(2, 5, true, false), 2, "Already on first spread [1,2] -> no-op");
    assert.equal(getPrevSpreadPage(4, 5, true, true), 2);
    assert.equal(getPrevSpreadPage(2, 5, true, true), 1);
    assert.deepEqual(getSpreadPages(1, 1, true, true), [1]);

    // Standard + soft hyphen + jittered baseline (non-transitive comparator regression)
    const reflowBlocks = buildReflowParagraphsFromPdfItems([
      { str: "第一章 算法导论", transform: [18, 0, 0, 18, 72, 740], height: 18, width: 120 },
      { str: "现代计算机系", transform: [12, 0, 0, 12, 72, 700], height: 12, width: 80 },
      { str: "统依赖高效", transform: [12, 0, 0, 12, 152, 701.5], height: 12, width: 60 },
      { str: "的数据结构与算", transform: [12, 0, 0, 12, 72, 684], height: 12, width: 90 },
      { str: "法设计。", transform: [12, 0, 0, 12, 162, 682.5], height: 12, width: 50 },
      { str: "The algo-", transform: [12, 0, 0, 12, 72, 648], height: 12, width: 60 },
      { str: "rithm runs fast.", transform: [12, 0, 0, 12, 72, 632], height: 12, width: 90 },
    ]);
    assert.equal(reflowBlocks.length, 3);
    assert.equal(reflowBlocks[0].kind, "heading");
    assert.equal(reflowBlocks[0].text, "第一章 算法导论");
    assert.equal(reflowBlocks[1].text, "现代计算机系统依赖高效的数据结构与算法设计。");
    assert.equal(reflowBlocks[2].text, "The algorithm runs fast.");

    // Rotated 90-degree page via viewportTransform [0, 1, 1, 0, 0, 0]
    const rotatedBlocks = buildReflowParagraphsFromPdfItems(
      [
        { str: "Second line.", transform: [12, 0, 0, 12, 120, 40], height: 12, width: 60 },
        { str: "First", transform: [12, 0, 0, 12, 100, 40], height: 12, width: 30 },
        { str: "line.", transform: [12, 0, 0, 12, 100, 80], height: 12, width: 30 },
      ],
      [0, 1, 1, 0, 0, 0]
    );
    assert.equal(rotatedBlocks.length, 1);
    assert.ok(rotatedBlocks[0].text.startsWith("First line."), `Rotated text failed: ${rotatedBlocks[0].text}`);

    // Two-column academic layout: left column read fully before right column
    const twoColItems = [
      // Left column (x=40..220)
      { str: "Left line one", transform: [11, 0, 0, 11, 40, 700], height: 11, width: 160 },
      { str: "left line two", transform: [11, 0, 0, 11, 40, 685], height: 11, width: 160 },
      { str: "left line three", transform: [11, 0, 0, 11, 40, 670], height: 11, width: 160 },
      { str: "left line four", transform: [11, 0, 0, 11, 40, 655], height: 11, width: 160 },
      { str: "left line five.", transform: [11, 0, 0, 11, 40, 640], height: 11, width: 160 },
      // Right column (x=310..490)
      { str: "Right line one", transform: [11, 0, 0, 11, 310, 700], height: 11, width: 160 },
      { str: "right line two", transform: [11, 0, 0, 11, 310, 685], height: 11, width: 160 },
      { str: "right line three", transform: [11, 0, 0, 11, 310, 670], height: 11, width: 160 },
      { str: "right line four", transform: [11, 0, 0, 11, 310, 655], height: 11, width: 160 },
      { str: "right line five.", transform: [11, 0, 0, 11, 310, 640], height: 11, width: 160 },
      // Extra spans so >= 12 spans threshold triggers 2-column detector
      { str: "left line six.", transform: [11, 0, 0, 11, 40, 625], height: 11, width: 160 },
      { str: "right line six.", transform: [11, 0, 0, 11, 310, 625], height: 11, width: 160 },
    ];
    const twoColBlocks = buildReflowParagraphsFromPdfItems(twoColItems);
    assert.equal(twoColBlocks.length, 2, "Two-column page should emit left column then right column");
    assert.ok(twoColBlocks[0].text.includes("Left line one") && twoColBlocks[0].text.includes("left line six"));
    assert.ok(twoColBlocks[1].text.includes("Right line one") && twoColBlocks[1].text.includes("right line six"));
    assert.deepEqual(buildReflowParagraphsFromPdfItems([]), []);

    const ocrBlocks = buildReflowParagraphsFromPlainText(
      "第一章 扫描章节\n\n这是一段通过\nOCR 识别出的文字。\n\n第二段正文内容。"
    );
    assert.equal(ocrBlocks.length, 3);
    assert.equal(ocrBlocks[0].kind, "heading");
    assert.ok(ocrBlocks[1].text.includes("这是一段通过OCR"));
    console.log("  PASS 3/6: 2-page spread boundaries & native/rotated/2-column/OCR reflow verified");

    // ─── Check 4: Per-book PDF preferences API persistence, partial merge, sanitization, non-PDF guard ───
    await waitForServer(`${baseUrl}/api/books`);

    const uploadPdf = async (title, text, filename) => {
      const form = new FormData();
      form.append(
        "file",
        new Blob([buildMinimalPdf({ title, text })], { type: "application/pdf" }),
        filename
      );
      const res = await fetch(`${baseUrl}/api/books`, { method: "POST", body: form });
      assert.equal(res.status, 201, `PDF upload failed: ${await res.clone().text()}`);
      return (await res.json()).book;
    };

    const bookA = await uploadPdf("PDF Alpha", "Alpha body content for phase 11", "alpha.pdf");
    const bookB = await uploadPdf("PDF Beta", "Beta body content for phase 11", "beta.pdf");

    // Upload a non-PDF book (TXT->EPUB) to verify non-PDF rejection
    const txtForm = new FormData();
    txtForm.append(
      "file",
      new Blob([Buffer.from("第一章 文本书\n不是 PDF 文档。\n", "utf8")], { type: "text/plain" }),
      "not-a-pdf.txt"
    );
    const epubBook = (await (await fetch(`${baseUrl}/api/books`, { method: "POST", body: txtForm })).json()).book;
    const epubMeta = await (await fetch(`${baseUrl}/api/books/${epubBook.id}`)).json();
    assert.equal(epubMeta.pdfPrefs, undefined, "Non-PDF book GET /api/books/[id] must omit pdfPrefs");
    assert.equal((await fetch(`${baseUrl}/api/books/${epubBook.id}/pdf-prefs`)).status, 400);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/books/${epubBook.id}/pdf-prefs`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prefs: { cropMode: "auto" } }),
        })
      ).status,
      400
    );

    const metaA = await (await fetch(`${baseUrl}/api/books/${bookA.id}`)).json();
    assert.equal(metaA.pdfPrefs.cropMode, "off");
    assert.equal(metaA.pdfPrefs.pageTheme, "follow");

    // Full PUT with clamping & axis-sum scaling
    const putRes = await fetch(`${baseUrl}/api/books/${bookA.id}/pdf-prefs`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prefs: {
          cropMode: "manual",
          manualCrop: { top: 0.9, bottom: 0.9, left: 0.15, right: 0.12 },
          autoCropPadding: 0.5,
          pageTheme: "dark-smart",
          spreadMode: "auto",
          coverStandalone: false,
          reflowMode: "compare",
          reflowFontSize: 99,
        },
      }),
    });
    assert.equal(putRes.status, 200);
    const putJson = await putRes.json();
    assert.ok(putJson.prefs.manualCrop.top + putJson.prefs.manualCrop.bottom <= 0.6501);
    assert.equal(putJson.prefs.manualCrop.left, 0.15);
    assert.equal(putJson.prefs.manualCrop.right, 0.12);
    assert.equal(putJson.prefs.autoCropPadding, 0.08);
    assert.equal(putJson.prefs.reflowFontSize, 26);

    // Partial PUT merge + partial manualCrop preserves sibling fields
    const partialRes = await fetch(`${baseUrl}/api/books/${bookA.id}/pdf-prefs`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prefs: {
          spreadMode: "double",
          manualCrop: { top: 0.2 },
        },
      }),
    });
    assert.equal(partialRes.status, 200);
    const partialJson = await partialRes.json();
    assert.equal(partialJson.prefs.spreadMode, "double");
    assert.equal(partialJson.prefs.pageTheme, "dark-smart", "Partial PUT must preserve sibling fields");
    assert.equal(partialJson.prefs.manualCrop.top, 0.2);
    assert.equal(partialJson.prefs.manualCrop.left, 0.15, "Partial manualCrop must preserve untouched edges");

    // Book B remains isolated
    const getPrefsB = await (await fetch(`${baseUrl}/api/books/${bookB.id}/pdf-prefs`)).json();
    assert.equal(getPrefsB.prefs.pageTheme, "follow");
    assert.equal(getPrefsB.prefs.cropMode, "off");

    // 404 & 400 validation guards (including malformed { prefs: [] })
    assert.equal((await fetch(`${baseUrl}/api/books/nonexistent-id/pdf-prefs`)).status, 404);
    for (const badBody of ["[]", JSON.stringify({ prefs: [] }), JSON.stringify({ prefs: "bad" })]) {
      const badRes = await fetch(`${baseUrl}/api/books/${bookA.id}/pdf-prefs`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: badBody,
      });
      assert.equal(badRes.status, 400, `Expected 400 for body ${badBody}`);
    }
    console.log("  PASS 4/6: Per-book pdf-prefs API partial merge, clamping, non-PDF guard & malformed body checks verified");

    // ─── Check 5: SQLite CASCADE deletion + reader HTTP 200 ───
    const readRes = await fetch(`${baseUrl}/read/${bookA.id}`);
    assert.equal(readRes.status, 200);

    const db = new Database(path.join(tmpDir, "reader.db"), { readonly: true });
    const rowBefore = db
      .prepare("SELECT book_id FROM book_pdf_preferences WHERE book_id = ?")
      .get(bookA.id);
    assert.ok(rowBefore, "book_pdf_preferences row should exist before deletion");
    db.close();

    const delRes = await fetch(`${baseUrl}/api/books/${bookA.id}`, { method: "DELETE" });
    assert.equal(delRes.status, 200);

    const dbAfter = new Database(path.join(tmpDir, "reader.db"), { readonly: true });
    const rowAfter = dbAfter
      .prepare("SELECT book_id FROM book_pdf_preferences WHERE book_id = ?")
      .get(bookA.id);
    dbAfter.close();
    assert.equal(rowAfter, undefined, "book_pdf_preferences row must be removed via ON DELETE CASCADE");
    console.log("  PASS 5/6: Reader page HTTP 200 & real SQLite ON DELETE CASCADE verified");

    // ─── Check 6: requireAuth 401 guard on /api/books/[id]/pdf-prefs ───
    const enableAuth = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessPassword: "phase11-secret-pass" }),
    });
    assert.equal(enableAuth.status, 200);
    const unauthGet = await fetch(`${baseUrl}/api/books/${bookB.id}/pdf-prefs`);
    assert.equal(unauthGet.status, 401, "Unauthenticated GET pdf-prefs must return 401");
    const unauthPut = await fetch(`${baseUrl}/api/books/${bookB.id}/pdf-prefs`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefs: { cropMode: "auto" } }),
    });
    assert.equal(unauthPut.status, 401, "Unauthenticated PUT pdf-prefs must return 401");
    console.log("  PASS 6/6: Auth 401 guard on GET & PUT /api/books/[id]/pdf-prefs verified");

    console.log("\nAll 6 Phase 11 verification checks passed!");
  } finally {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("Phase 11 verification failed:", err);
  process.exit(1);
});
