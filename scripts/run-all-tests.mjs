import { spawn } from "node:child_process";
import path from "node:path";

const SUITES = [
  { name: "upload", script: "scripts/verify-upload.mjs" },
  { name: "phase4", script: "scripts/verify-phase4.mjs" },
  { name: "phase5", script: "scripts/verify-phase5.mjs" },
  { name: "phase6", script: "scripts/verify-phase6.mjs" },
  { name: "phase7", script: "scripts/verify-phase7.mjs" },
  { name: "phase8", script: "scripts/verify-phase8.mjs" },
  { name: "phase9", script: "scripts/verify-phase9.mjs" },
  { name: "phase10", script: "scripts/verify-phase10.mjs" },
  { name: "phase11", script: "scripts/verify-phase11.mjs" },
  { name: "phase12", script: "scripts/verify-phase12.mjs" },
  { name: "tts", script: "scripts/verify-tts.mjs" },
  { name: "fixes", script: "scripts/verify-fixes.mjs" },
  { name: "phase13", script: "scripts/verify-phase13.mjs" },
  { name: "mcp", script: "scripts/verify-mcp.mjs" },
  { name: "core", script: "scripts/verify-core.mjs" },
];

function runSuite(suite) {
  return new Promise((resolve) => {
    const start = Date.now();
    console.log(`\n==================== [${suite.name}] ${suite.script} ====================`);
    const child = spawn(process.execPath, [path.join(process.cwd(), suite.script)], {
      cwd: process.cwd(),
      stdio: "inherit",
    });
    child.on("close", (code) => {
      resolve({
        ...suite,
        ok: code === 0,
        code: code ?? 1,
        ms: Date.now() - start,
      });
    });
  });
}

async function main() {
  const totalStart = Date.now();
  const results = [];
  for (const suite of SUITES) {
    const res = await runSuite(suite);
    results.push(res);
    if (!res.ok) {
      break;
    }
  }

  console.log("\n==================== TEST SUMMARY ====================");
  for (const r of results) {
    const mark = r.ok ? "PASS" : `FAIL (exit ${r.code})`;
    console.log(`- ${r.name.padEnd(8)} ${mark.padEnd(16)} ${(r.ms / 1000).toFixed(2)}s`);
  }
  const failed = results.filter((r) => !r.ok);
  const totalSec = ((Date.now() - totalStart) / 1000).toFixed(2);
  if (failed.length > 0 || results.length < SUITES.length) {
    console.error(`\nFAILED after ${totalSec}s (${results.filter((r) => r.ok).length}/${SUITES.length} suites passed)`);
    process.exit(1);
  }
  console.log(`\nALL ${SUITES.length}/${SUITES.length} TEST SUITES PASSED in ${totalSec}s`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
