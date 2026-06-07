/**
 * scripts/runTraceNoBanditMatrix.ts
 *
 * Subprocess-isolated runner for the **TRACE-no-bandit** policy at the same
 * synthetic-empty contract used by `runAbstractTest.ts`/Table 1:
 *   N = 1000, 30% malicious, 60 rounds × 5 jobs/round, 5 buyers,
 *   propagationDelayRounds = 2, Publication_Preset ghost flags off.
 *
 * Why this exists
 * ───────────────
 * The component ablation (`scripts/runTraceAblation.ts`) showed that the
 * `no-bandit` preset (Thompson Sampling disabled → greedy argmax over the
 * trace-score) dominates the full TRACE configuration on every attack
 * regime in synthetic-empty. To promote `no-bandit` to the headline policy
 * for the abstract, we need 10 seeds (not 5) so the headline numbers carry
 * the same statistical weight as the existing baselines reported in
 * `abstract_results_N1000_10seeds.jsonl`.
 *
 * What this runner does NOT do
 * ────────────────────────────
 * It does NOT re-run REPUTATION / PRICE / EIGENTRUST. Those baselines are
 * unchanged at this contract and are already at 10 seeds in
 * `abstract_results_N1000_10seeds.jsonl`. We only need to add the
 * TRACE-no-bandit row.
 *
 * Mirror of `runBitcoinOTCMatrix.ts`
 * ──────────────────────────────────
 * Same subprocess isolation pattern, same resume support, same per-cell
 * 20-minute timeout, same telemetry. The worker is the existing
 * `_traceAblationWorker.ts` which already accepts `ablationPreset`.
 *
 * Matrix:
 *   Network sizes : [1000]
 *   Seeds         : [42..51]   (10 seeds)
 *   Attacks       : strategic-default, collusion-ring, sybil-cluster,
 *                   game-theoretic-adversary
 *   Ablation      : no-bandit   (single ablation; greedy argmax)
 *   Total cells   : 1 × 10 × 4 × 1 = 40
 *
 * Output: trace_no_bandit_N1000_10seeds.jsonl
 *   Same record shape as the ablation worker emits (variant: "TRACE-no-bandit").
 *
 * Usage:
 *   npx tsx scripts/runTraceNoBanditMatrix.ts
 *
 * The parent does NOT need a high heap (cells run in subprocesses). The
 * worker runs at 18336 MB matching the other ablation/synthetic runners.
 */

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

// ─── Configuration ────────────────────────────────────────────────────────────

const NETWORK_SIZE = 1000;
const SEEDS = [42, 43, 44, 45, 46, 47, 48, 49, 50, 51];
const ATTACKS = [
  "strategic-default",
  "collusion-ring",
  "sybil-cluster",
  "game-theoretic-adversary",
] as const;

const ABLATION_PRESET = "no-bandit";
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;

const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000; // 20 minutes
const WORKER_HEAP_MB = 18336;

const RESULTS_FILE = path.join(process.cwd(), "trace_no_bandit_N1000_10seeds.jsonl");
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_traceAblationWorker.ts");

// ─── Cell shape ───────────────────────────────────────────────────────────────

interface CellSpec {
  attack: (typeof ATTACKS)[number];
  seed: number;
}

function cellKey(c: { ablationPreset?: string; attack: string; seed: number }): string {
  return `${c.ablationPreset ?? ABLATION_PRESET}|${c.attack}|${c.seed}`;
}

// ─── Resume support ───────────────────────────────────────────────────────────

async function loadCompletedKeys(): Promise<Set<string>> {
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
      const r = JSON.parse(t) as {
        ablationPreset?: string;
        attack?: string;
        seed?: number;
        error?: boolean;
      };
      if (
        !r.error
        && r.ablationPreset === ABLATION_PRESET
        && typeof r.attack === "string"
        && typeof r.seed === "number"
      ) {
        set.add(cellKey({ ablationPreset: r.ablationPreset, attack: r.attack, seed: r.seed }));
      }
    } catch {
      // skip malformed
    }
  }
  return set;
}

// ─── Build queue ──────────────────────────────────────────────────────────────

function buildQueue(completed: Set<string>): CellSpec[] {
  const queue: CellSpec[] = [];
  for (const attack of ATTACKS) {
    for (const seed of SEEDS) {
      const spec: CellSpec = { attack, seed };
      if (completed.has(cellKey(spec))) continue;
      queue.push(spec);
    }
  }
  return queue;
}

// ─── Subprocess invocation ────────────────────────────────────────────────────

type Outcome =
  | { kind: "ok"; record: Record<string, unknown> }
  | { kind: "timeout" }
  | { kind: "error"; err: string };

function runCell(spec: CellSpec): Outcome {
  const workerConfig = {
    ablationPreset: ABLATION_PRESET,
    attack: spec.attack,
    seed: spec.seed,
    networkSize: NETWORK_SIZE,
    maliciousRatio: MALICIOUS_RATIO,
    rounds: ROUNDS,
    jobsPerRound: JOBS_PER_ROUND,
    numBuyers: NUM_BUYERS,
  };

  const tmpFile = path.join(
    process.cwd(),
    `_tmp_nobandit_cell_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.json`,
  );
  fs.writeFileSync(tmpFile, JSON.stringify(workerConfig), "utf-8");

  try {
    const output = execSync(
      `npx tsx scripts/_traceAblationWorker.ts "${tmpFile}"`,
      {
        cwd: process.cwd(),
        encoding: "utf-8",
        maxBuffer: 64 * 1024 * 1024,
        timeout: PER_CELL_TIMEOUT_MS,
        env: {
          ...process.env,
          NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB} --expose-gc`,
        },
      },
    );

    const lines = output.split("\n");
    const resultLine = lines.findLast((l) => l.startsWith("__RESULT__"));
    if (!resultLine) {
      return { kind: "error", err: "no __RESULT__ line in worker output" };
    }
    const record = JSON.parse(resultLine.replace("__RESULT__", "")) as Record<string, unknown>;
    return { kind: "ok", record };
  } catch (err: unknown) {
    const e = err as { signal?: string; code?: string; message?: string };
    if (e.signal === "SIGTERM" || e.code === "ETIMEDOUT") {
      return { kind: "timeout" };
    }
    const msg = err instanceof Error
      ? err.message.slice(0, 600)
      : String(err).slice(0, 600);
    return { kind: "error", err: msg };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
  }
}

// ─── Telemetry ────────────────────────────────────────────────────────────────

function fmtDur(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h${m}m${s}s`;
  if (m > 0) return `${m}m${s}s`;
  return `${s}s`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (!fs.existsSync(WORKER_SCRIPT)) {
    console.error(`Worker script missing at ${WORKER_SCRIPT}`);
    process.exit(1);
  }

  const total = ATTACKS.length * SEEDS.length;

  console.log("═".repeat(72));
  console.log("  TRACE-no-bandit × synthetic-empty matrix — subprocess-isolated");
  console.log("═".repeat(72));
  console.log(`  Network size       : ${NETWORK_SIZE}`);
  console.log(`  Ablation preset    : ${ABLATION_PRESET}`);
  console.log(`  Attacks            : ${ATTACKS.join(", ")}`);
  console.log(`  Seeds              : ${SEEDS.length} (${SEEDS[0]}..${SEEDS[SEEDS.length - 1]})`);
  console.log(`  Malicious          : ${MALICIOUS_RATIO * 100}%`);
  console.log(`  Rounds × jobs/rd   : ${ROUNDS} × ${JOBS_PER_ROUND}`);
  console.log(`  Total cells        : ${total}`);
  console.log(`  Per-cell timeout   : ${PER_CELL_TIMEOUT_MS / 1000}s (${PER_CELL_TIMEOUT_MS / 60000} min)`);
  console.log(`  Worker heap        : ${WORKER_HEAP_MB} MB (--expose-gc)`);
  console.log(`  Output (JSONL)     : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");

  const completed = await loadCompletedKeys();
  console.log(`  Resume: ${completed.size}/${total} already done\n`);

  const queue = buildQueue(completed);
  if (queue.length === 0) {
    console.log("  All cells already complete. Nothing to do.\n");
    return;
  }
  console.log(`  Remaining: ${queue.length} cells\n`);

  const matrixStart = Date.now();
  let succeeded = completed.size;
  let failed = 0;
  let timedOut = 0;
  let runIndex = completed.size;

  for (const spec of queue) {
    runIndex++;
    const banner = `  [${runIndex}/${total}] ${spec.attack.padEnd(28)} | s=${spec.seed}`;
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
        networkSize: NETWORK_SIZE,
        policy: "TRACE",
        ablationPreset: ABLATION_PRESET,
        variant: `TRACE-${ABLATION_PRESET}`,
        attack: spec.attack,
        seed: spec.seed,
        fraudExposure: -1,
        maliciousRoutingRate: -1,
        honestRoutingRate: -1,
        successRate: -1,
        totalJobs: 0,
        duration: dur,
        error: true,
        errorMessage: `timeout after ${PER_CELL_TIMEOUT_MS / 1000}s`,
        timestamp: new Date().toISOString(),
      };
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(failRec) + "\n", "utf-8");
      console.log(`${banner} — TIMEOUT after ${dur.toFixed(0)}s; continuing\n`);
    } else {
      failed++;
      const failRec = {
        networkSize: NETWORK_SIZE,
        policy: "TRACE",
        ablationPreset: ABLATION_PRESET,
        variant: `TRACE-${ABLATION_PRESET}`,
        attack: spec.attack,
        seed: spec.seed,
        fraudExposure: -1,
        maliciousRoutingRate: -1,
        honestRoutingRate: -1,
        successRate: -1,
        totalJobs: 0,
        duration: dur,
        error: true,
        errorMessage: outcome.err,
        timestamp: new Date().toISOString(),
      };
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(failRec) + "\n", "utf-8");
      console.log(`${banner} — FAILED: ${outcome.err}\n`);
    }

    // Progress telemetry every 8 cells.
    if ((runIndex - completed.size) % 8 === 0) {
      const elapsed = (Date.now() - matrixStart) / 1000;
      const sessionDone = runIndex - completed.size;
      const remaining = total - runIndex;
      const avg = sessionDone > 0 ? elapsed / sessionDone : 0;
      const eta = remaining * avg;
      console.log(
        `  ── ${succeeded}/${total} ok, ${failed} failed, ${timedOut} timeout ` +
        `| elapsed=${fmtDur(elapsed)} ETA=${fmtDur(eta)} (avg ${avg.toFixed(0)}s/cell) ──\n`,
      );
    }
  }

  const totalElapsed = (Date.now() - matrixStart) / 1000;
  console.log("\n" + "═".repeat(72));
  console.log("  TRACE-no-bandit MATRIX COMPLETE");
  console.log("═".repeat(72));
  console.log(`  Succeeded : ${succeeded}/${total}`);
  console.log(`  Failed    : ${failed}`);
  console.log(`  Timed out : ${timedOut}`);
  console.log(`  Wall-clock: ${fmtDur(totalElapsed)}`);
  console.log(`  Results   : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");

  // Quick summary block
  if (fs.existsSync(RESULTS_FILE)) {
    const records = fs.readFileSync(RESULTS_FILE, "utf-8")
      .split("\n").filter((l) => l.trim())
      .map((l) => JSON.parse(l) as {
        ablationPreset: string; attack: string; seed: number;
        fraudExposure: number; maliciousRoutingRate: number; error?: boolean;
      })
      .filter((r) => !r.error);

    console.log("  Means by attack (n seeds):");
    for (const a of ATTACKS) {
      const cells = records.filter((r) => r.attack === a);
      if (cells.length === 0) {
        console.log(`    ${a.padEnd(28)} — no completed cells`);
        continue;
      }
      const fraud = cells.reduce((s, c) => s + c.fraudExposure, 0) / cells.length;
      const mr = cells.reduce((s, c) => s + c.maliciousRoutingRate, 0) / cells.length;
      console.log(`    ${a.padEnd(28)} fraud=${fraud.toFixed(1).padStart(6)}  MR=${mr.toFixed(1).padStart(5)}%  (n=${cells.length})`);
    }
    console.log("");
  }
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
