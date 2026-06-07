/**
 * scripts/runSyntheticDenseGTTest.ts
 *
 * Subprocess-isolated runner: synthetic-dense-edge graph, TRACE policy,
 * game-theoretic-adversary attack, 5 seeds.
 *
 * Reuses `_bitcoinOTCWorker.ts` because that worker accepts any seed JSON
 * via `realGraphSeedFile`. Same shape as `runAlphaGTTest.ts`, different
 * seed file path.
 *
 * Pre-flight:
 *   1. `npx tsx scripts/generateSyntheticDenseSeed.ts --n 1000`
 *   2. `npx tsx scripts/runSyntheticDenseGTTest.ts`
 *
 * Output: synthetic_dense_gt_results_N1000_5seeds.jsonl
 */

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const NETWORK_SIZE = 1000;
const SEEDS = [42, 43, 44, 45, 46];
const POLICY = "TRACE" as const;
const ATTACK = "game-theoretic-adversary";
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;

const RESULTS_FILE = path.join(process.cwd(), "synthetic_dense_gt_results_N1000_5seeds.jsonl");
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_bitcoinOTCWorker.ts");
const SEED_FILE = path.join(process.cwd(), "data", "real", `synthetic-dense-seed-N${NETWORK_SIZE}.json`);

interface CellSpec { seed: number; }

async function loadCompleted(): Promise<Set<number>> {
  const set = new Set<number>();
  if (!fs.existsSync(RESULTS_FILE)) return set;
  const rl = readline.createInterface({
    input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    const t = line.trim();
    if (!t) continue;
    try {
      const r = JSON.parse(t) as { seed?: number; error?: boolean };
      if (!r.error && typeof r.seed === "number") set.add(r.seed);
    } catch { /* ignore */ }
  }
  return set;
}

type Outcome =
  | { kind: "ok"; record: Record<string, unknown> }
  | { kind: "timeout" }
  | { kind: "error"; err: string };

function runCell(spec: CellSpec): Outcome {
  const workerConfig = {
    policy: POLICY,
    attack: ATTACK,
    seed: spec.seed,
    networkSize: NETWORK_SIZE,
    maliciousRatio: MALICIOUS_RATIO,
    rounds: ROUNDS,
    jobsPerRound: JOBS_PER_ROUND,
    numBuyers: NUM_BUYERS,
    realGraphSeedFile: SEED_FILE,
  };
  const tmpFile = path.join(
    process.cwd(),
    `_tmp_synthdense_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.json`,
  );
  fs.writeFileSync(tmpFile, JSON.stringify(workerConfig), "utf-8");
  try {
    const output = execSync(`npx tsx scripts/_bitcoinOTCWorker.ts "${tmpFile}"`, {
      cwd: process.cwd(),
      encoding: "utf-8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: PER_CELL_TIMEOUT_MS,
      env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB} --expose-gc` },
    });
    const lines = output.split("\n");
    const resultLine = lines.findLast((l) => l.startsWith("__RESULT__"));
    if (!resultLine) return { kind: "error", err: "no __RESULT__ line in worker output" };
    const record = JSON.parse(resultLine.replace("__RESULT__", "")) as Record<string, unknown>;
    record.dataset = "synthetic-dense";
    return { kind: "ok", record };
  } catch (err: unknown) {
    const e = err as { signal?: string; code?: string; message?: string };
    if (e.signal === "SIGTERM" || e.code === "ETIMEDOUT") return { kind: "timeout" };
    const msg = err instanceof Error ? err.message.slice(0, 600) : String(err).slice(0, 600);
    return { kind: "error", err: msg };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  }
}

function fmtDur(seconds: number): string {
  const m = Math.floor(seconds / 60); const s = Math.floor(seconds % 60);
  return m > 0 ? `${m}m${s}s` : `${s}s`;
}

async function main(): Promise<void> {
  if (!fs.existsSync(WORKER_SCRIPT)) { console.error(`Missing ${WORKER_SCRIPT}`); process.exit(1); }
  if (!fs.existsSync(SEED_FILE)) {
    console.error(`Seed file missing: ${SEED_FILE}`);
    console.error(`Run: npx tsx scripts/generateSyntheticDenseSeed.ts --n ${NETWORK_SIZE}`);
    process.exit(1);
  }

  console.log("═".repeat(72));
  console.log("  Synthetic-dense — TRACE × game-theoretic-adversary (5 seeds)");
  console.log("═".repeat(72));
  console.log(`  Seeds         : ${SEEDS.join(", ")}`);
  console.log(`  Worker heap   : ${WORKER_HEAP_MB} MB`);
  console.log(`  Output (JSONL): ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");

  const completed = await loadCompleted();
  const remaining = SEEDS.filter((s) => !completed.has(s));
  console.log(`  Resume: ${completed.size}/${SEEDS.length} done. Remaining: ${remaining.length}\n`);

  const t0 = Date.now();
  let ok = 0, fail = 0, timeout = 0;
  for (const seed of remaining) {
    const banner = `  [${SEEDS.indexOf(seed) + 1}/${SEEDS.length}] seed=${seed}`;
    console.log(`${banner} — running...`);
    const cellStart = Date.now();
    const outcome = runCell({ seed });
    const dur = (Date.now() - cellStart) / 1000;

    if (outcome.kind === "ok") {
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(outcome.record) + "\n", "utf-8");
      ok++;
      const r = outcome.record as { fraudExposure?: number; maliciousRoutingRate?: number };
      console.log(`${banner} — ✓ ${dur.toFixed(0)}s | fraud=${r.fraudExposure ?? "?"} | MR=${(r.maliciousRoutingRate as number)?.toFixed(1) ?? "?"}%\n`);
    } else if (outcome.kind === "timeout") {
      timeout++;
      console.log(`${banner} — TIMEOUT after ${dur.toFixed(0)}s\n`);
    } else {
      fail++;
      console.log(`${banner} — FAILED: ${outcome.err}\n`);
    }
  }

  const wall = (Date.now() - t0) / 1000;
  console.log("\n" + "═".repeat(72));
  console.log("  SYNTHETIC-DENSE GT TEST COMPLETE");
  console.log("═".repeat(72));

  if (fs.existsSync(RESULTS_FILE)) {
    const records = fs.readFileSync(RESULTS_FILE, "utf-8").split("\n").filter((l) => l.trim())
      .map((l) => JSON.parse(l) as { seed: number; fraudExposure: number; maliciousRoutingRate: number; error?: boolean });
    const valid = records.filter((r) => !r.error);
    if (valid.length > 0) {
      const mf = valid.reduce((a, b) => a + b.fraudExposure, 0) / valid.length;
      const mm = valid.reduce((a, b) => a + b.maliciousRoutingRate, 0) / valid.length;
      console.log(`  Per-seed fraud values: ${valid.map((r) => r.fraudExposure).join(", ")}`);
      console.log(`  Mean fraud           : ${mf.toFixed(2)} sats`);
      console.log(`  Mean MR              : ${mm.toFixed(2)}%`);
      console.log("");
      console.log(`  Reference values:`);
      console.log(`    OTC TRACE × GT (p75)             : fraud≈0.00, MR≈29.5%`);
      console.log(`    Synthetic empty TRACE × GT (p75) : fraud=83.7,  MR≈24.8%`);
      console.log("");
      console.log(`  Interpretation:`);
      console.log(`    fraud ≈ 0    → density alone explains OTC result. Defensible to mention in abstract IF Alpha also confirms.`);
      console.log(`    fraud ≈ 83.7 → density is NOT the driver. OTC effect is structure-specific. Don't add to abstract.`);
      console.log(`    fraud in 30-60 sats range → mixed signal. Don't add to abstract.`);
    }
  }
  console.log(`  Wall-clock: ${fmtDur(wall)}`);
  console.log(`  Output    : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");
}

main().catch((err) => { console.error("Fatal:", err); process.exit(1); });
