/**
 * scripts/runBehavioralGTDense.ts
 *
 * Behavioral game-theoretic adversary on dense seeded graphs.
 *
 * One CLI parameter `--dataset` selects which seed file to load:
 *   --dataset synthetic-dense   → data/real/synthetic-dense-seed-N1000.json
 *   --dataset bitcoin-otc       → data/real/bitcoin-otc-seed-N1000.json
 *   --dataset bitcoin-alpha     → data/real/bitcoin-alpha-seed-N1000.json
 *
 * Runs all four policies (TRACE, REPUTATION, PRICE, EIGENTRUST) × 10 seeds
 * with the behavioral game-theoretic adversary (`game-theoretic-behavioral`).
 *
 * Output: behavioral_gt_{dataset}_N1000_10seeds.jsonl
 *
 * The behavioral adversary's trigger is a routing-share gate, not a score
 * percentile — so unlike the existing GT adversary, the behavioral one
 * SHOULD still fire on dense graphs because routing share is observable
 * regardless of score-distribution bifurcation.
 *
 * Usage:
 *   npx tsx scripts/runBehavioralGTDense.ts --dataset synthetic-dense
 *   npx tsx scripts/runBehavioralGTDense.ts --dataset bitcoin-otc
 *   npx tsx scripts/runBehavioralGTDense.ts --dataset bitcoin-alpha
 *
 * 4 policies × 10 seeds = 40 cells. Per-cell ~150-300s on dense graphs
 * (graph signals do real work every round). Estimated wall-clock 1.5-3 hr.
 */

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const NETWORK_SIZE = 1000;
const SEEDS = [42, 43, 44, 45, 46];
const POLICIES = ["TRACE", "REPUTATION", "PRICE", "EIGENTRUST"] as const;
const ATTACK = "game-theoretic-behavioral";
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 25 * 60 * 1000;
const WORKER_HEAP_MB = 18336;
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_behavioralGTDenseWorker.ts");

// ─── CLI ──────────────────────────────────────────────────────────────────────

function parseDataset(): "synthetic-dense" | "bitcoin-otc" | "bitcoin-alpha" {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--dataset" && args[i + 1]) {
      const v = args[i + 1];
      if (v === "synthetic-dense" || v === "bitcoin-otc" || v === "bitcoin-alpha") return v;
      console.error(`Invalid --dataset: ${v}. Choose synthetic-dense | bitcoin-otc | bitcoin-alpha.`);
      process.exit(1);
    }
    if (args[i] === "--help" || args[i] === "-h") {
      console.log("Usage: npx tsx scripts/runBehavioralGTDense.ts --dataset {synthetic-dense|bitcoin-otc|bitcoin-alpha}");
      process.exit(0);
    }
  }
  console.error("Missing --dataset argument. Choose synthetic-dense | bitcoin-otc | bitcoin-alpha.");
  process.exit(1);
}

const DATASET = parseDataset();

const SEED_FILE: string = (() => {
  if (DATASET === "synthetic-dense") return path.join(process.cwd(), "data", "real", `synthetic-dense-seed-N${NETWORK_SIZE}.json`);
  if (DATASET === "bitcoin-otc")     return path.join(process.cwd(), "data", "real", `bitcoin-otc-seed-N${NETWORK_SIZE}.json`);
  return path.join(process.cwd(), "data", "real", `bitcoin-alpha-seed-N${NETWORK_SIZE}.json`);
})();

const RESULTS_FILE = path.join(process.cwd(), `behavioral_gt_${DATASET}_N1000_10seeds.jsonl`);

// ─── Cell shape ───────────────────────────────────────────────────────────────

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
    } catch { /* ignore malformed */ }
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
    realGraphSeedFile: SEED_FILE,
    datasetLabel: DATASET,
  };
  const tmpFile = path.join(
    process.cwd(),
    `_tmp_behavioral_dense_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.json`,
  );
  fs.writeFileSync(tmpFile, JSON.stringify(workerConfig), "utf-8");
  try {
    const output = execSync(`npx tsx scripts/_behavioralGTDenseWorker.ts "${tmpFile}"`, {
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
    console.error(`Missing ${WORKER_SCRIPT}`);
    process.exit(1);
  }
  if (!fs.existsSync(SEED_FILE)) {
    console.error(`Seed file missing: ${SEED_FILE}`);
    if (DATASET === "synthetic-dense") {
      console.error(`Run: npx tsx scripts/generateSyntheticDenseSeed.ts --n ${NETWORK_SIZE}`);
    } else if (DATASET === "bitcoin-otc") {
      console.error(`Run: npx tsx scripts/loadBitcoinOTC.ts --n ${NETWORK_SIZE}`);
    } else {
      console.error(`Run: npx tsx scripts/loadBitcoinAlpha.ts --n ${NETWORK_SIZE}`);
    }
    process.exit(1);
  }

  const total = POLICIES.length * SEEDS.length;

  console.log("═".repeat(72));
  console.log(`  Behavioral GT × ${DATASET} — TRACE / REPUTATION / PRICE / EIGENTRUST`);
  console.log("═".repeat(72));
  console.log(`  Dataset       : ${DATASET}`);
  console.log(`  Seed file     : ${SEED_FILE}`);
  console.log(`  Policies      : ${POLICIES.join(", ")}`);
  console.log(`  Attack        : ${ATTACK} (Option 3 — routing-share gated)`);
  console.log(`  Seeds         : ${SEEDS.length} (${SEEDS[0]}..${SEEDS[SEEDS.length - 1]})`);
  console.log(`  Malicious     : ${MALICIOUS_RATIO * 100}%`);
  console.log(`  Total cells   : ${total}`);
  console.log(`  Worker heap   : ${WORKER_HEAP_MB} MB`);
  console.log(`  Output (JSONL): ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");

  const completed = await loadCompleted();
  console.log(`  Resume: ${completed.size}/${total} already done\n`);

  const queue: CellSpec[] = [];
  for (const policy of POLICIES) {
    for (const seed of SEEDS) {
      const spec: CellSpec = { policy, seed };
      if (!completed.has(cellKey(spec))) queue.push(spec);
    }
  }

  if (queue.length === 0) {
    console.log("  All cells already complete.\n");
  } else {
    console.log(`  Remaining: ${queue.length} cells\n`);
  }

  const t0 = Date.now();
  let runIndex = completed.size;
  let ok = 0;
  let fail = 0;
  let timeout = 0;

  for (const spec of queue) {
    runIndex++;
    const banner = `  [${runIndex}/${total}] ${spec.policy} | s=${spec.seed}`;
    console.log(`${banner} — running...`);

    const cellStart = Date.now();
    const outcome = runCell(spec);
    const dur = (Date.now() - cellStart) / 1000;

    if (outcome.kind === "ok") {
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(outcome.record) + "\n", "utf-8");
      ok++;
      const r = outcome.record as { fraudExposure?: number; maliciousRoutingRate?: number };
      const fraud = typeof r.fraudExposure === "number" ? r.fraudExposure : "?";
      const mr = typeof r.maliciousRoutingRate === "number" ? r.maliciousRoutingRate.toFixed(1) : "?";
      console.log(`${banner} — ✓ ${dur.toFixed(0)}s | fraud=${fraud} | MR=${mr}%\n`);
    } else if (outcome.kind === "timeout") {
      timeout++;
      const failRec = {
        networkSize: NETWORK_SIZE, policy: spec.policy, attack: ATTACK, seed: spec.seed,
        dataset: DATASET,
        fraudExposure: -1, maliciousRoutingRate: -1, honestRoutingRate: -1, successRate: -1, totalJobs: 0,
        duration: dur, error: true, errorMessage: `timeout after ${PER_CELL_TIMEOUT_MS / 1000}s`,
        timestamp: new Date().toISOString(),
      };
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(failRec) + "\n", "utf-8");
      console.log(`${banner} — TIMEOUT after ${dur.toFixed(0)}s\n`);
    } else {
      fail++;
      const failRec = {
        networkSize: NETWORK_SIZE, policy: spec.policy, attack: ATTACK, seed: spec.seed,
        dataset: DATASET,
        fraudExposure: -1, maliciousRoutingRate: -1, honestRoutingRate: -1, successRate: -1, totalJobs: 0,
        duration: dur, error: true, errorMessage: outcome.err,
        timestamp: new Date().toISOString(),
      };
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(failRec) + "\n", "utf-8");
      console.log(`${banner} — FAILED: ${outcome.err}\n`);
    }
  }

  const wall = (Date.now() - t0) / 1000;
  console.log("\n" + "═".repeat(72));
  console.log(`  BEHAVIORAL GT × ${DATASET} COMPLETE`);
  console.log("═".repeat(72));

  if (fs.existsSync(RESULTS_FILE)) {
    const records = fs.readFileSync(RESULTS_FILE, "utf-8")
      .split("\n").filter((l) => l.trim())
      .map((l) => JSON.parse(l) as { policy: string; seed: number; fraudExposure: number; maliciousRoutingRate: number; error?: boolean })
      .filter((r) => !r.error);

    const groups = new Map<string, { fraud: number[]; mr: number[] }>();
    for (const r of records) {
      if (!groups.has(r.policy)) groups.set(r.policy, { fraud: [], mr: [] });
      groups.get(r.policy)!.fraud.push(r.fraudExposure);
      groups.get(r.policy)!.mr.push(r.maliciousRoutingRate);
    }

    console.log(`  Policy        n   mean fraud      mean MR`);
    console.log(`  ${"-".repeat(48)}`);
    for (const p of POLICIES) {
      const g = groups.get(p);
      if (!g || g.fraud.length === 0) {
        console.log(`  ${p.padEnd(12)}  0   --              --`);
        continue;
      }
      const mf = g.fraud.reduce((a, b) => a + b, 0) / g.fraud.length;
      const mm = g.mr.reduce((a, b) => a + b, 0) / g.mr.length;
      console.log(
        `  ${p.padEnd(12)} ${String(g.fraud.length).padStart(2)}   ${mf.toFixed(1).padStart(8)} sats     ${mm.toFixed(2).padStart(6)}%`
      );
    }
    console.log(`  ${"-".repeat(48)}`);
    console.log("");
    console.log(`  Reference points (other adversary, other regimes):`);
    console.log(`    Old GT (p75) × ${DATASET} TRACE       : fraud≈0`);
    console.log(`    Old GT (p75) × synthetic-empty TRACE: fraud=83.7`);
    console.log("");
    console.log(`  If behavioral fraud > 0 here, the adversary fires on dense graphs`);
    console.log(`  where the percentile-gated GT could not. This is the cleaner`);
    console.log(`  per-policy comparison for Section 4.`);
  }
  console.log("");
  console.log(`  Wall-clock: ${fmtDur(wall)}`);
  console.log(`  Output    : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
