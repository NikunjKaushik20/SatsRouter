/**
 * scripts/runTraceNoBanditBehavioral.ts
 *
 * Falsification probe for the "exploration-is-costly-under-adversaries"
 * hypothesis: does TRACE-no-bandit's advantage hold under the behavioral
 * game-theoretic adversary, which gates defection on routing-share
 * concentration?
 *
 * Why this run
 * ────────────
 * The score-based ablation showed that disabling Thompson sampling reduces
 * fraud across the four score-based attacks at synthetic-empty, N=1000.
 * Our scientific argument is that bandit exploration concentrates queries
 * on high-uncertainty arms, and adversaries are precisely the high-
 * uncertainty population in early rounds. Removing exploration starves
 * adversaries of jobs.
 *
 * The behavioral game-theoretic adversary is the regime where this
 * mechanism should *invert*. The adversary defects when its observed
 * routing share exceeds 1.5× fair-share-under-uniform plus a value gate.
 * Greedy argmax (no-bandit) concentrates routing harder than Thompson
 * sampling, so a no-bandit policy that locks onto an over-confidently
 * high-LCB malicious provider triggers the behavioral gate sooner and
 * harder than the bandit-driven variant. If the result inverts, that
 * confirms the regime-conditional caveat empirically. If it does not
 * invert, one of our five "might not hold" arguments fails and the
 * no-bandit advantage is more general than predicted.
 *
 * Either outcome strengthens the paper.
 *
 * Comparison anchors (already in the repo):
 *   - TRACE-full vs behavioral GT, n=5, fraud=28 (synthetic-empty)
 *     from `behavioral_gt_synthetic_N1000_10seeds.jsonl`
 *   - REPUTATION vs behavioral GT, n=5, fraud=2.2
 *     same file
 *   - PRICE / EIGENTRUST baselines also in same file
 *
 * Matrix:
 *   Network size  : 1000
 *   Ablation      : no-bandit
 *   Attack        : game-theoretic-behavioral
 *   Seeds         : [42..46] (5 seeds; matches the existing behavioral
 *                   GT baseline so the paired comparison is direct)
 *   Total cells   : 1 × 1 × 5 = 5
 *
 * Output: trace_no_bandit_behavioral_N1000_5seeds.jsonl
 *
 * Usage:
 *   npx tsx scripts/runTraceNoBanditBehavioral.ts
 */

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

// ─── Configuration ────────────────────────────────────────────────────────────

const NETWORK_SIZE = 1000;
const SEEDS = [42, 43, 44, 45, 46];

const ABLATION_PRESET = "no-bandit";
const ATTACK = "game-theoretic-behavioral";
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;

const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;

const RESULTS_FILE = path.join(
  process.cwd(),
  "trace_no_bandit_behavioral_N1000_5seeds.jsonl",
);
const WORKER_SCRIPT = path.join(
  process.cwd(),
  "scripts",
  "_traceNoBanditBehavioralWorker.ts",
);

// Reference numbers for the summary block at end-of-run. Pulled from the
// existing behavioral-GT × synthetic-empty baseline (5 seeds, same N,
// same MR, same rounds × jobsPerRound).
const REFERENCE_BEHAVIORAL_GT: Record<string, { fraud: number; mr: number; n: number }> = {
  "TRACE-full":  { fraud: 28.0, mr: 30.0, n: 5 },
  REPUTATION:    { fraud:  2.2, mr: 18.5, n: 5 },
  PRICE:         { fraud: 33.4, mr: 28.0, n: 5 },
  EIGENTRUST:    { fraud:  9.0, mr: 22.0, n: 5 },
};

// ─── Cell shape ───────────────────────────────────────────────────────────────

interface CellSpec {
  seed: number;
}

function cellKey(c: { ablationPreset?: string; attack?: string; seed: number }): string {
  return `${c.ablationPreset ?? ABLATION_PRESET}|${c.attack ?? ATTACK}|${c.seed}`;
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
        && r.attack === ATTACK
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
  for (const seed of SEEDS) {
    const spec: CellSpec = { seed };
    if (completed.has(cellKey({ seed }))) continue;
    queue.push(spec);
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
    seed: spec.seed,
    networkSize: NETWORK_SIZE,
    maliciousRatio: MALICIOUS_RATIO,
    rounds: ROUNDS,
    jobsPerRound: JOBS_PER_ROUND,
    numBuyers: NUM_BUYERS,
  };

  const tmpFile = path.join(
    process.cwd(),
    `_tmp_nbbeh_cell_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.json`,
  );
  fs.writeFileSync(tmpFile, JSON.stringify(workerConfig), "utf-8");

  try {
    const output = execSync(
      `npx tsx scripts/_traceNoBanditBehavioralWorker.ts "${tmpFile}"`,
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

  const total = SEEDS.length;

  console.log("═".repeat(72));
  console.log("  TRACE-no-bandit × behavioral GT — falsification probe");
  console.log("═".repeat(72));
  console.log(`  Network size       : ${NETWORK_SIZE}`);
  console.log(`  Ablation preset    : ${ABLATION_PRESET}`);
  console.log(`  Attack             : ${ATTACK}`);
  console.log(`  Seeds              : ${SEEDS.length} (${SEEDS[0]}..${SEEDS[SEEDS.length - 1]})`);
  console.log(`  Malicious          : ${MALICIOUS_RATIO * 100}%`);
  console.log(`  Rounds × jobs/rd   : ${ROUNDS} × ${JOBS_PER_ROUND}`);
  console.log(`  Total cells        : ${total}`);
  console.log(`  Per-cell timeout   : ${PER_CELL_TIMEOUT_MS / 1000}s (${PER_CELL_TIMEOUT_MS / 60000} min)`);
  console.log(`  Worker heap        : ${WORKER_HEAP_MB} MB (--expose-gc)`);
  console.log(`  Output (JSONL)     : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");
  console.log("  Reference (behavioral GT × synthetic-empty, n=5):");
  for (const [k, v] of Object.entries(REFERENCE_BEHAVIORAL_GT)) {
    console.log(`    ${k.padEnd(12)} fraud=${v.fraud.toFixed(1).padStart(6)}  MR=${v.mr.toFixed(1).padStart(5)}%  (n=${v.n})`);
  }
  console.log("");
  console.log("  Hypothesis: no-bandit will INVERT here. If fraud rises above");
  console.log("  TRACE-full's 28.0 sats baseline (let alone reputation's 2.2),");
  console.log("  the falsification holds and the regime-conditional caveat is");
  console.log("  empirically grounded. If fraud stays low, the no-bandit");
  console.log("  advantage is more general than predicted.");
  console.log("");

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
    const banner = `  [${runIndex}/${total}] ${ABLATION_PRESET} × ${ATTACK} | s=${spec.seed}`;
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
        attack: ATTACK,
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
        attack: ATTACK,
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
  }

  const totalElapsed = (Date.now() - matrixStart) / 1000;
  console.log("\n" + "═".repeat(72));
  console.log("  TRACE-no-bandit × BEHAVIORAL GT COMPLETE");
  console.log("═".repeat(72));
  console.log(`  Succeeded : ${succeeded}/${total}`);
  console.log(`  Failed    : ${failed}`);
  console.log(`  Timed out : ${timedOut}`);
  console.log(`  Wall-clock: ${fmtDur(totalElapsed)}`);
  console.log(`  Results   : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");

  if (fs.existsSync(RESULTS_FILE)) {
    const records = fs.readFileSync(RESULTS_FILE, "utf-8")
      .split("\n").filter((l) => l.trim())
      .map((l) => JSON.parse(l) as {
        ablationPreset: string; attack: string; seed: number;
        fraudExposure: number; maliciousRoutingRate: number; error?: boolean;
      })
      .filter((r) => !r.error);

    if (records.length > 0) {
      const fraud = records.map((r) => r.fraudExposure);
      const mr = records.map((r) => r.maliciousRoutingRate);
      const meanFraud = fraud.reduce((a, b) => a + b, 0) / fraud.length;
      const meanMR = mr.reduce((a, b) => a + b, 0) / mr.length;
      const sortedFraud = [...fraud].sort((a, b) => a - b);
      const minF = sortedFraud[0];
      const maxF = sortedFraud[sortedFraud.length - 1];

      console.log("  TRACE-no-bandit × behavioral GT result:");
      console.log(`    fraud  mean=${meanFraud.toFixed(1)}  range=[${minF}, ${maxF}]  (n=${records.length})`);
      console.log(`    MR     mean=${meanMR.toFixed(1)}%  (n=${records.length})`);
      console.log("");
      console.log("  Comparison vs n=5 behavioral GT baselines:");
      const ref = REFERENCE_BEHAVIORAL_GT;
      console.log(`    TRACE-full       fraud=${ref["TRACE-full"].fraud.toFixed(1).padStart(6)}  → no-bandit fraud=${meanFraud.toFixed(1).padStart(6)}   delta=${(meanFraud - ref["TRACE-full"].fraud).toFixed(1)}`);
      console.log(`    REPUTATION       fraud=${ref.REPUTATION.fraud.toFixed(1).padStart(6)}  → no-bandit fraud=${meanFraud.toFixed(1).padStart(6)}   delta=${(meanFraud - ref.REPUTATION.fraud).toFixed(1)}`);
      console.log(`    PRICE            fraud=${ref.PRICE.fraud.toFixed(1).padStart(6)}  → no-bandit fraud=${meanFraud.toFixed(1).padStart(6)}   delta=${(meanFraud - ref.PRICE.fraud).toFixed(1)}`);
      console.log(`    EIGENTRUST       fraud=${ref.EIGENTRUST.fraud.toFixed(1).padStart(6)}  → no-bandit fraud=${meanFraud.toFixed(1).padStart(6)}   delta=${(meanFraud - ref.EIGENTRUST.fraud).toFixed(1)}`);
      console.log("");
      console.log("  Per-seed fraud:");
      for (const r of records.sort((a, b) => a.seed - b.seed)) {
        console.log(`    s=${r.seed}  fraud=${String(r.fraudExposure).padStart(4)}  MR=${r.maliciousRoutingRate.toFixed(1)}%`);
      }
      console.log("");
    }
  }
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
