/**
 * scripts/runBehavioralGTSynthetic.ts
 *
 * First-test runner for the behavioral game-theoretic adversary
 * (Option 3 — `game-theoretic-behavioral` attack class). Runs all four
 * routing policies on synthetic topology at N=1000, 30% malicious, 10 seeds.
 *
 * Why this exists: the existing GameTheoreticAdversaryAttack reads
 * `traceScore` and uses a percentile gate that becomes structurally
 * unreachable on dense seeded graphs (OTC / Alpha / synthetic-dense all
 * produced fraud=0 across every policy). The behavioral adversary instead
 * gates defection on its own observed routing share — a signal that is
 * dense-graph-robust because routing share is bounded above by 1.0
 * regardless of score-distribution shape.
 *
 * Subprocess-isolated, OOM-proof, resume-safe. Mirrors the worker contract
 * of `_bitcoinOTCWorker.ts` but skips the real-graph seed — synthetic
 * topology only. Reuses a dedicated worker `_behavioralGTWorker.ts` to
 * avoid coupling to the OTC worker's `realGraphSeedFile` requirement.
 *
 * 4 policies × 10 seeds = 40 cells. Per-cell ~75-180 s based on prior
 * baseline runs. Estimated wall-clock 60-100 min.
 *
 * Usage:
 *   npx tsx scripts/runBehavioralGTSynthetic.ts
 *
 * Output: behavioral_gt_synthetic_N1000_10seeds.jsonl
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
const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;

const RESULTS_FILE = path.join(
  process.cwd(),
  "behavioral_gt_synthetic_N1000_10seeds.jsonl",
);
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_behavioralGTWorker.ts");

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
  };
  const tmpFile = path.join(
    process.cwd(),
    `_tmp_behavioral_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.json`,
  );
  fs.writeFileSync(tmpFile, JSON.stringify(workerConfig), "utf-8");
  try {
    const output = execSync(`npx tsx scripts/_behavioralGTWorker.ts "${tmpFile}"`, {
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

  const total = POLICIES.length * SEEDS.length;

  console.log("═".repeat(72));
  console.log("  Behavioral GT × synthetic — TRACE / REPUTATION / PRICE / EIGENTRUST");
  console.log("═".repeat(72));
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
  console.log("  BEHAVIORAL GT × SYNTHETIC COMPLETE");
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

    console.log(`  Policy        n   mean fraud      mean MR      Option-2 (p75) ref`);
    console.log(`  ${"-".repeat(67)}`);
    const refs: Record<string, { fraud: number; mr: number }> = {
      TRACE:      { fraud: 83.7, mr: 24.8 },
      REPUTATION: { fraud: 56.9, mr: 22.5 },
      PRICE:      { fraud: 79.4, mr: 29.3 },
      EIGENTRUST: { fraud: 4.4,  mr: 39.2 },
    };
    for (const p of POLICIES) {
      const g = groups.get(p);
      if (!g || g.fraud.length === 0) {
        console.log(`  ${p.padEnd(12)}  0   --              --           ${refs[p].fraud}`);
        continue;
      }
      const mf = g.fraud.reduce((a, b) => a + b, 0) / g.fraud.length;
      const mm = g.mr.reduce((a, b) => a + b, 0) / g.mr.length;
      console.log(
        `  ${p.padEnd(12)} ${String(g.fraud.length).padStart(2)}   ${mf.toFixed(1).padStart(8)} sats     ${mm.toFixed(2).padStart(6)}%      ${refs[p].fraud}`
      );
    }
    console.log(`  ${"-".repeat(67)}`);
    console.log("");
    console.log("  Reference: Option-2 (p75) numbers are from the existing");
    console.log("  abstract's TRACE × game-theoretic synthetic-empty experiment.");
    console.log("  These behavioral numbers are NOT directly comparable to those");
    console.log("  — different adversary, same routing policy, same topology.");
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
