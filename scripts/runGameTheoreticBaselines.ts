/**
 * scripts/runGameTheoreticBaselines.ts
 *
 * Subprocess-isolated runner that re-runs game-theoretic-adversary on
 * synthetic for the three baselines (REPUTATION, PRICE, EIGENTRUST) under
 * the new principled p75 exploit threshold. TRACE was handled separately
 * by `scripts/runGameTheoreticSyntheticTest.ts` and is already KEEP'd.
 *
 * Why subprocess isolation: the in-process runner OOMs around cell 9 when
 * heap state from prior cells (Prisma client, V8 hidden classes, JIT codegen,
 * temporal/causal engine internals) accumulates past 14 GB. Spawning a fresh
 * subprocess per cell guarantees per-cell memory is bounded by design.
 *
 * Output JSONL shape matches the existing in-process script so the two
 * files (`gt_synthetic_p75_baselines_N1000_10seeds.jsonl` here, plus the
 * already-generated TRACE file) can be concatenated when we patch the
 * abstract JSONL.
 *
 * 10 seeds × 3 policies = 30 cells. Per-cell wall-clock ~75-90 s.
 * Estimated total wall-clock: 40-55 min.
 *
 * Usage:
 *   npx tsx scripts/runGameTheoreticBaselines.ts
 *
 * The parent does NOT need a high heap — every cell runs in a fresh
 * subprocess that gets `--max-old-space-size=18336 --expose-gc` via
 * NODE_OPTIONS injection.
 */

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const NETWORK_SIZE = 1000;
const SEEDS = [42, 43, 44, 45, 46, 47, 48, 49, 50, 51];
const POLICIES = ["REPUTATION", "PRICE", "EIGENTRUST"] as const;

const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;

const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000; // 20 min, generous for slowest baseline
const WORKER_HEAP_MB = 18336;                // matches the user's chosen synthetic heap

const RESULTS_FILE = path.join(
  process.cwd(),
  "gt_synthetic_p75_baselines_N1000_10seeds.jsonl",
);
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_gtSyntheticWorker.ts");

interface CellSpec {
  policy: (typeof POLICIES)[number];
  seed: number;
}

function cellKey(c: { policy: string; seed: number }): string {
  return `${c.policy}|${c.seed}`;
}

async function loadCompleted(): Promise<Set<string>> {
  const set = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return set;
  const rl = readline.createInterface({
    input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    const t = line.trim();
    if (!t) continue;
    try {
      const r = JSON.parse(t) as { policy?: string; seed?: number; error?: boolean };
      if (!r.error && r.policy && typeof r.seed === "number") {
        set.add(cellKey({ policy: r.policy, seed: r.seed }));
      }
    } catch {
      /* ignore malformed */
    }
  }
  return set;
}

type Outcome =
  | { kind: "ok"; record: Record<string, unknown> }
  | { kind: "timeout" }
  | { kind: "error"; err: string };

function runCell(spec: CellSpec): Outcome {
  const workerConfig = {
    policy: spec.policy,
    seed: spec.seed,
    networkSize: NETWORK_SIZE,
    maliciousRatio: MALICIOUS_RATIO,
    rounds: ROUNDS,
    jobsPerRound: JOBS_PER_ROUND,
    numBuyers: NUM_BUYERS,
  };

  const tmpFile = path.join(
    process.cwd(),
    `_tmp_gtsyn_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.json`,
  );
  fs.writeFileSync(tmpFile, JSON.stringify(workerConfig), "utf-8");

  try {
    const output = execSync(`npx tsx scripts/_gtSyntheticWorker.ts "${tmpFile}"`, {
      cwd: process.cwd(),
      encoding: "utf-8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: PER_CELL_TIMEOUT_MS,
      env: {
        ...process.env,
        NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB} --expose-gc`,
      },
    });
    const lines = output.split("\n");
    const resultLine = lines.findLast((l) => l.startsWith("__RESULT__"));
    if (!resultLine) return { kind: "error", err: "no __RESULT__ line in worker output" };
    const record = JSON.parse(resultLine.replace("__RESULT__", "")) as Record<string, unknown>;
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
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h${m}m${s}s`;
  if (m > 0) return `${m}m${s}s`;
  return `${s}s`;
}

async function main(): Promise<void> {
  if (!fs.existsSync(WORKER_SCRIPT)) {
    console.error(`Worker script missing at ${WORKER_SCRIPT}`);
    process.exit(1);
  }

  const total = POLICIES.length * SEEDS.length;

  console.log("═".repeat(72));
  console.log("  GT × p75 — synthetic baselines (subprocess-isolated)");
  console.log("═".repeat(72));
  console.log(`  Network size       : ${NETWORK_SIZE}`);
  console.log(`  Policies           : ${POLICIES.join(", ")}`);
  console.log(`  Attack             : game-theoretic-adversary (p75 threshold)`);
  console.log(`  Seeds              : ${SEEDS.length} (${SEEDS[0]}..${SEEDS[SEEDS.length - 1]})`);
  console.log(`  Malicious          : ${MALICIOUS_RATIO * 100}%`);
  console.log(`  Total cells        : ${total}`);
  console.log(`  Per-cell timeout   : ${PER_CELL_TIMEOUT_MS / 60000} min`);
  console.log(`  Worker heap        : ${WORKER_HEAP_MB} MB (--expose-gc)`);
  console.log(`  Output (JSONL)     : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");

  const completed = await loadCompleted();
  console.log(`  Resume: ${completed.size}/${total} already done\n`);

  // Build queue
  const queue: CellSpec[] = [];
  for (const policy of POLICIES) {
    for (const seed of SEEDS) {
      const spec: CellSpec = { policy, seed };
      if (!completed.has(cellKey(spec))) queue.push(spec);
    }
  }

  if (queue.length === 0) {
    console.log("  All cells already complete. Nothing to do.\n");
  } else {
    console.log(`  Remaining: ${queue.length} cells\n`);
  }

  const matrixStart = Date.now();
  let succeeded = completed.size;
  let failed = 0;
  let timedOut = 0;
  let runIndex = completed.size;

  for (const spec of queue) {
    runIndex++;
    const banner = `  [${runIndex}/${total}] ${spec.policy} | s=${spec.seed}`;
    console.log(`${banner} — running...`);

    const t0 = Date.now();
    const outcome = runCell(spec);
    const dur = (Date.now() - t0) / 1000;

    if (outcome.kind === "ok") {
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(outcome.record) + "\n", "utf-8");
      succeeded++;
      const r = outcome.record as { fraudExposure?: number; maliciousRoutingRate?: number; peakRSS?: number };
      const fraud = typeof r.fraudExposure === "number" ? r.fraudExposure : "?";
      const mr = typeof r.maliciousRoutingRate === "number" ? r.maliciousRoutingRate.toFixed(1) : "?";
      const rssMB = typeof r.peakRSS === "number" ? Math.round(r.peakRSS / 1024 / 1024) : "?";
      console.log(`${banner} — ✓ ${dur.toFixed(0)}s | fraud=${fraud} | MR=${mr}% | rss=${rssMB}MB\n`);
    } else if (outcome.kind === "timeout") {
      timedOut++;
      const failRec = {
        networkSize: NETWORK_SIZE, policy: spec.policy, attack: "game-theoretic-adversary", seed: spec.seed,
        thresholdMode: "p75-active",
        fraudExposure: -1, maliciousRoutingRate: -1, honestRoutingRate: -1, successRate: -1, totalJobs: 0,
        duration: dur, error: true, errorMessage: `timeout after ${PER_CELL_TIMEOUT_MS / 1000}s`,
        timestamp: new Date().toISOString(),
      };
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(failRec) + "\n", "utf-8");
      console.log(`${banner} — TIMEOUT after ${dur.toFixed(0)}s; continuing\n`);
    } else {
      failed++;
      const failRec = {
        networkSize: NETWORK_SIZE, policy: spec.policy, attack: "game-theoretic-adversary", seed: spec.seed,
        thresholdMode: "p75-active",
        fraudExposure: -1, maliciousRoutingRate: -1, honestRoutingRate: -1, successRate: -1, totalJobs: 0,
        duration: dur, error: true, errorMessage: outcome.err,
        timestamp: new Date().toISOString(),
      };
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(failRec) + "\n", "utf-8");
      console.log(`${banner} — FAILED: ${outcome.err}\n`);
    }
  }

  const totalElapsed = (Date.now() - matrixStart) / 1000;

  // Summary table
  console.log("\n" + "═".repeat(72));
  console.log("  GT BASELINES SUMMARY (p75 threshold)");
  console.log("═".repeat(72));

  if (fs.existsSync(RESULTS_FILE)) {
    const lines = fs.readFileSync(RESULTS_FILE, "utf-8").split("\n").filter((l) => l.trim());
    const records = lines
      .map((l) => JSON.parse(l) as { policy: string; seed: number; fraudExposure: number; maliciousRoutingRate: number; error?: boolean })
      .filter((r) => !r.error);
    const groups = new Map<string, { fraud: number[]; mr: number[] }>();
    for (const r of records) {
      if (!groups.has(r.policy)) groups.set(r.policy, { fraud: [], mr: [] });
      groups.get(r.policy)!.fraud.push(r.fraudExposure);
      groups.get(r.policy)!.mr.push(r.maliciousRoutingRate);
    }
    console.log(`  Policy        n   mean fraud      mean MR`);
    console.log(`  -----------------------------------------------`);
    for (const p of POLICIES) {
      const g = groups.get(p);
      if (!g || g.fraud.length === 0) {
        console.log(`  ${p.padEnd(12)}  0   --              --`);
        continue;
      }
      const mf = g.fraud.reduce((a, b) => a + b, 0) / g.fraud.length;
      const mm = g.mr.reduce((a, b) => a + b, 0) / g.mr.length;
      console.log(`  ${p.padEnd(12)} ${String(g.fraud.length).padStart(2)}   ${mf.toFixed(1).padStart(8)} sats     ${mm.toFixed(2).padStart(6)}%`);
    }
    console.log("  -----------------------------------------------");
    console.log(`  Reference (absolute-650 threshold, currently in abstract):`);
    console.log(`    REPUTATION : 72.6 sats, 28.7% MR`);
    console.log(`    PRICE      : 79.4 sats, 29.6% MR`);
    console.log(`    EIGENTRUST :  3.0 sats, 41.2% MR`);
    console.log(`  TRACE p75 (already KEEP'd): 83.7 sats, 24.8% MR (vs 87.9, 27.5%)`);
  }

  console.log(`  Wall-clock: ${fmtDur(totalElapsed)}`);
  console.log(`  Succeeded : ${succeeded}/${total}`);
  console.log(`  Failed    : ${failed}`);
  console.log(`  Timed out : ${timedOut}`);
  console.log(`  Output    : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
