/**
 * scripts/runTraceAblation.ts
 *
 * TRACE component ablation matrix for the full paper.
 *
 * 8 ablation presets × 4 attacks × 5 seeds = 160 cells, all under the
 * Table 1 contract (synthetic-empty, N=1000, 30% malicious, 60 rounds,
 * 5 jobs/round, 5 buyers, Publication_Preset ghost flags). Numbers are
 * directly comparable to the primary synthetic-empty results in
 * `paper/data/datatables.md` Table 1 because every parameter except the
 * ablation flag is identical.
 *
 * Ablation presets:
 *   - full         : all mechanisms enabled (anchor; reproduces Table 1)
 *   - no-ppr       : kills Personalized PageRank → tests graph propagation
 *   - no-bayes     : kills Bayesian LCB → tests uncertainty weighting
 *   - no-entropy   : kills counterparty entropy → tests diversity signal
 *   - no-cusum     : kills CUSUM change-point → tests temporal anomaly
 *   - no-bandit    : kills Thompson sampling → tests exploration policy
 *   - no-graph     : kills all graph signals → tests graph contribution
 *   - lite         : only LCB + price + hard filters (minimal TRACE)
 *
 * Subprocess-isolated, OOM-proof, resume-safe. Mirrors `_bitcoinOTCWorker.ts`
 * pattern. Per-cell wall-clock ~75-150s. Estimated total ~4-6 hours.
 *
 * Usage:
 *   npx tsx scripts/runTraceAblation.ts
 *
 * Output: `trace_ablation_N1000_5seeds.jsonl`
 */

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const NETWORK_SIZE = 1000;
const SEEDS = [42, 43, 44, 45, 46];
const ABLATION_PRESETS = [
  "full",
  "no-ppr",
  "no-bayes",
  "no-entropy",
  "no-cusum",
  "no-bandit",
  "no-graph",
  "lite",
] as const;
const ATTACKS = [
  "strategic-default",
  "collusion-ring",
  "sybil-cluster",
  "game-theoretic-adversary",
] as const;

const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;

const RESULTS_FILE = path.join(process.cwd(), "trace_ablation_N1000_5seeds.jsonl");
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_traceAblationWorker.ts");

interface CellSpec {
  ablationPreset: (typeof ABLATION_PRESETS)[number];
  attack: (typeof ATTACKS)[number];
  seed: number;
}

function cellKey(c: { ablationPreset: string; attack: string; seed: number }): string {
  return `${c.ablationPreset}|${c.attack}|${c.seed}`;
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
      const r = JSON.parse(t) as {
        ablationPreset?: string; attack?: string; seed?: number; error?: boolean;
      };
      if (
        !r.error
        && r.ablationPreset
        && r.attack
        && typeof r.seed === "number"
      ) {
        set.add(cellKey({ ablationPreset: r.ablationPreset, attack: r.attack, seed: r.seed }));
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
    ablationPreset: spec.ablationPreset,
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
    `_tmp_traceabl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.json`,
  );
  fs.writeFileSync(tmpFile, JSON.stringify(workerConfig), "utf-8");
  try {
    const output = execSync(`npx tsx scripts/_traceAblationWorker.ts "${tmpFile}"`, {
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

  const total = ABLATION_PRESETS.length * ATTACKS.length * SEEDS.length;

  console.log("═".repeat(72));
  console.log("  TRACE component ablation × synthetic-empty");
  console.log("═".repeat(72));
  console.log(`  Ablations     : ${ABLATION_PRESETS.length} (${ABLATION_PRESETS.join(", ")})`);
  console.log(`  Attacks       : ${ATTACKS.length} (${ATTACKS.join(", ")})`);
  console.log(`  Seeds         : ${SEEDS.length} (${SEEDS[0]}..${SEEDS[SEEDS.length - 1]})`);
  console.log(`  Malicious     : ${MALICIOUS_RATIO * 100}%`);
  console.log(`  Rounds × jobs : ${ROUNDS} × ${JOBS_PER_ROUND}`);
  console.log(`  Total cells   : ${total}`);
  console.log(`  Worker heap   : ${WORKER_HEAP_MB} MB`);
  console.log(`  Output (JSONL): ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");

  const completed = await loadCompleted();
  console.log(`  Resume: ${completed.size}/${total} already done\n`);

  const queue: CellSpec[] = [];
  // Iterate by preset then attack so the table fills row-by-row in the JSONL.
  for (const preset of ABLATION_PRESETS) {
    for (const attack of ATTACKS) {
      for (const seed of SEEDS) {
        const spec: CellSpec = { ablationPreset: preset, attack, seed };
        if (!completed.has(cellKey(spec))) queue.push(spec);
      }
    }
  }

  if (queue.length === 0) {
    console.log("  All cells already complete.\n");
  } else {
    console.log(`  Remaining: ${queue.length} cells\n`);
  }

  const t0 = Date.now();
  let runIndex = completed.size;
  let ok = 0, fail = 0, timeout = 0;

  for (const spec of queue) {
    runIndex++;
    const banner = `  [${runIndex}/${total}] ${spec.ablationPreset.padEnd(12)} | ${spec.attack.padEnd(28)} | s=${spec.seed}`;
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
        networkSize: NETWORK_SIZE, policy: "TRACE", ablationPreset: spec.ablationPreset,
        variant: `TRACE-${spec.ablationPreset}`, attack: spec.attack, seed: spec.seed,
        fraudExposure: -1, maliciousRoutingRate: -1, honestRoutingRate: -1, successRate: -1, totalJobs: 0,
        duration: dur, error: true, errorMessage: `timeout after ${PER_CELL_TIMEOUT_MS / 1000}s`,
        timestamp: new Date().toISOString(),
      };
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(failRec) + "\n", "utf-8");
      console.log(`${banner} — TIMEOUT after ${dur.toFixed(0)}s\n`);
    } else {
      fail++;
      const failRec = {
        networkSize: NETWORK_SIZE, policy: "TRACE", ablationPreset: spec.ablationPreset,
        variant: `TRACE-${spec.ablationPreset}`, attack: spec.attack, seed: spec.seed,
        fraudExposure: -1, maliciousRoutingRate: -1, honestRoutingRate: -1, successRate: -1, totalJobs: 0,
        duration: dur, error: true, errorMessage: outcome.err,
        timestamp: new Date().toISOString(),
      };
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(failRec) + "\n", "utf-8");
      console.log(`${banner} — FAILED: ${outcome.err}\n`);
    }

    // Progress telemetry every 16 cells.
    if ((runIndex - completed.size) % 16 === 0) {
      const elapsed = (Date.now() - t0) / 1000;
      const sessionDone = runIndex - completed.size;
      const remaining = total - runIndex;
      const avg = sessionDone > 0 ? elapsed / sessionDone : 0;
      const eta = remaining * avg;
      console.log(
        `  ── ${ok}/${queue.length} ok, ${fail} failed, ${timeout} timeout ` +
        `| elapsed=${fmtDur(elapsed)} ETA=${fmtDur(eta)} (avg ${avg.toFixed(0)}s/cell) ──\n`,
      );
    }
  }

  const wall = (Date.now() - t0) / 1000;
  console.log("\n" + "═".repeat(72));
  console.log("  TRACE ABLATION COMPLETE");
  console.log("═".repeat(72));

  if (fs.existsSync(RESULTS_FILE)) {
    const records = fs.readFileSync(RESULTS_FILE, "utf-8")
      .split("\n").filter((l) => l.trim())
      .map((l) => JSON.parse(l) as { ablationPreset: string; attack: string; seed: number; fraudExposure: number; maliciousRoutingRate: number; error?: boolean })
      .filter((r) => !r.error);

    const groups = new Map<string, { f: number[]; mr: number[] }>();
    for (const r of records) {
      const k = `${r.ablationPreset}|${r.attack}`;
      if (!groups.has(k)) groups.set(k, { f: [], mr: [] });
      groups.get(k)!.f.push(r.fraudExposure);
      groups.get(k)!.mr.push(r.maliciousRoutingRate);
    }

    console.log(`  Fraud means by ablation × attack:`);
    console.log(`  preset       ${ATTACKS.map((a) => a.slice(0, 22).padEnd(22)).join(" ")}`);
    for (const preset of ABLATION_PRESETS) {
      const row: string[] = [preset.padEnd(12)];
      for (const a of ATTACKS) {
        const g = groups.get(`${preset}|${a}`);
        if (!g || g.f.length === 0) {
          row.push("--".padEnd(22));
          continue;
        }
        const m = g.f.reduce((x, y) => x + y, 0) / g.f.length;
        row.push((m.toFixed(1) + " (n=" + g.f.length + ")").padEnd(22));
      }
      console.log(`  ${row.join(" ")}`);
    }
    console.log("");
    console.log(`  Reference (synthetic-empty TRACE-full at 10 seeds, Table 1):`);
    console.log(`    strategic-default = 10.7, collusion-ring = 46.5, sybil-cluster = 19.0, game-theoretic = 87.9`);
    console.log("");
    console.log(`  Compare 'full' row above to confirm anchor.`);
  }

  console.log(`  Wall-clock: ${fmtDur(wall)}`);
  console.log(`  Output    : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
