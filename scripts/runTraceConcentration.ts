/**
 * scripts/runTraceConcentration.ts
 *
 * Falsification probe for the "no-bandit locks newcomers out" concern.
 *
 * The abstract claims TRACE-no-bandit reduces fraud across four attacks
 * by removing exploration spend on high-uncertainty arms. The reviewer-
 * style pushback: greedy argmax over the trace-score may concentrate
 * routing onto a handful of proven providers, choking newcomer access.
 * That is a real cost since "stay open to newcomers" is one of the three
 * stated pressures in the abstract.
 *
 * This run measures provider-distribution metrics (HHI, Gini, top-K share,
 * served-provider share) for full TRACE vs no-bandit on strategic-default,
 * the regime where greedy locks in fastest. If no-bandit's served-honest
 * share is meaningfully smaller than full-TRACE's (e.g. less than 60% of
 * full-TRACE's), the openness cost is real and the abstract should
 * acknowledge it. If it's within ~20% of full-TRACE's, the openness cost
 * is mild and the current abstract framing stands.
 *
 * Matrix:
 *   Network size : 1000
 *   Ablations    : full, no-bandit
 *   Attack       : strategic-default
 *   Seeds        : [42, 43, 44]   (3 seeds — paired comparison; we already
 *                                  have n=5 score-based ablation numbers
 *                                  to anchor against, this is just for
 *                                  the concentration metrics)
 *   Total cells  : 2 × 3 = 6
 *
 * Output: trace_concentration_N1000_3seeds.jsonl
 *
 * Estimated runtime: ~7-9 minutes (6 cells × ~75s)
 *
 * Usage:
 *   npx tsx scripts/runTraceConcentration.ts
 */

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

// ─── Configuration ────────────────────────────────────────────────────────────

const NETWORK_SIZE = 1000;
const SEEDS = [42, 43, 44];
const ABLATIONS = ["full", "no-bandit"] as const;
const ATTACK = "strategic-default";

const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;

const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;

const RESULTS_FILE = path.join(
  process.cwd(),
  "trace_concentration_N1000_3seeds.jsonl",
);
const WORKER_SCRIPT = path.join(
  process.cwd(),
  "scripts",
  "_traceConcentrationWorker.ts",
);

// ─── Cell shape ───────────────────────────────────────────────────────────────

interface CellSpec {
  ablationPreset: (typeof ABLATIONS)[number];
  seed: number;
}

function cellKey(c: { ablationPreset: string; attack?: string; seed: number }): string {
  return `${c.ablationPreset}|${c.attack ?? ATTACK}|${c.seed}`;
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
        && typeof r.ablationPreset === "string"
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
  for (const ablationPreset of ABLATIONS) {
    for (const seed of SEEDS) {
      const spec: CellSpec = { ablationPreset, seed };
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
    ablationPreset: spec.ablationPreset,
    attack: ATTACK,
    seed: spec.seed,
    networkSize: NETWORK_SIZE,
    maliciousRatio: MALICIOUS_RATIO,
    rounds: ROUNDS,
    jobsPerRound: JOBS_PER_ROUND,
    numBuyers: NUM_BUYERS,
  };

  const tmpFile = path.join(
    process.cwd(),
    `_tmp_conc_cell_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.json`,
  );
  fs.writeFileSync(tmpFile, JSON.stringify(workerConfig), "utf-8");

  try {
    const output = execSync(
      `npx tsx scripts/_traceConcentrationWorker.ts "${tmpFile}"`,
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

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (!fs.existsSync(WORKER_SCRIPT)) {
    console.error(`Worker script missing at ${WORKER_SCRIPT}`);
    process.exit(1);
  }

  const total = ABLATIONS.length * SEEDS.length;

  console.log("═".repeat(72));
  console.log("  TRACE concentration probe — full vs no-bandit (strategic-default)");
  console.log("═".repeat(72));
  console.log(`  Network size       : ${NETWORK_SIZE}`);
  console.log(`  Ablations          : ${ABLATIONS.join(", ")}`);
  console.log(`  Attack             : ${ATTACK}`);
  console.log(`  Seeds              : ${SEEDS.length} (${SEEDS[0]}..${SEEDS[SEEDS.length - 1]})`);
  console.log(`  Malicious          : ${MALICIOUS_RATIO * 100}%`);
  console.log(`  Rounds × jobs/rd   : ${ROUNDS} × ${JOBS_PER_ROUND}`);
  console.log(`  Total cells        : ${total}`);
  console.log(`  Per-cell timeout   : ${PER_CELL_TIMEOUT_MS / 1000}s (${PER_CELL_TIMEOUT_MS / 60000} min)`);
  console.log(`  Worker heap        : ${WORKER_HEAP_MB} MB (--expose-gc)`);
  console.log(`  Output (JSONL)     : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");
  console.log("  Question: does no-bandit concentrate honest routing onto a");
  console.log("  small set of proven honest providers (locking newcomers out)?");
  console.log("");
  console.log("  Compare full vs no-bandit on:");
  console.log("    honestProvidersServedShare   higher = more open to newcomers");
  console.log("    honestHHINormalized           lower  = more open");
  console.log("    honestTop10Share              lower  = more open");
  console.log("    honestGini                    lower  = more open");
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
    const banner = `  [${runIndex}/${total}] ${spec.ablationPreset.padEnd(11)} | ${ATTACK.padEnd(20)} | s=${spec.seed}`;
    console.log(`${banner} — running...`);

    const t0 = Date.now();
    const outcome = runCell(spec);
    const dur = (Date.now() - t0) / 1000;

    if (outcome.kind === "ok") {
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(outcome.record) + "\n", "utf-8");
      succeeded++;
      const r = outcome.record as {
        fraudExposure?: number;
        maliciousRoutingRate?: number;
        honestProvidersServed?: number;
        honestProvidersTotal?: number;
        honestHHINormalized?: number;
        honestTop10Share?: number;
        honestGini?: number;
      };
      const fraud = typeof r.fraudExposure === "number" ? r.fraudExposure : "?";
      const mr = typeof r.maliciousRoutingRate === "number" ? r.maliciousRoutingRate.toFixed(1) : "?";
      const served = typeof r.honestProvidersServed === "number" ? r.honestProvidersServed : "?";
      const total = typeof r.honestProvidersTotal === "number" ? r.honestProvidersTotal : "?";
      const hhi = typeof r.honestHHINormalized === "number" ? r.honestHHINormalized.toFixed(3) : "?";
      const top10 = typeof r.honestTop10Share === "number" ? (r.honestTop10Share * 100).toFixed(1) : "?";
      const giniS = typeof r.honestGini === "number" ? r.honestGini.toFixed(3) : "?";
      console.log(
        `${banner} — ✓ ${dur.toFixed(0)}s | fraud=${fraud} | MR=${mr}% | ` +
        `served=${served}/${total} | HHI*=${hhi} | top10=${top10}% | gini=${giniS}\n`,
      );
    } else if (outcome.kind === "timeout") {
      timedOut++;
      const failRec = {
        networkSize: NETWORK_SIZE,
        policy: "TRACE",
        ablationPreset: spec.ablationPreset,
        variant: `TRACE-${spec.ablationPreset}`,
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
        ablationPreset: spec.ablationPreset,
        variant: `TRACE-${spec.ablationPreset}`,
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
  console.log("  CONCENTRATION PROBE COMPLETE");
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
        fraudExposure: number;
        maliciousRoutingRate: number;
        honestRoutingRate: number;
        honestProvidersTotal: number;
        honestProvidersServed: number;
        honestProvidersServedShare: number;
        honestHHI: number;
        honestHHINormalized: number;
        honestGini: number;
        honestTop1Share: number;
        honestTop5Share: number;
        honestTop10Share: number;
        meanJobsPerServed: number;
        maxJobsPerHonest: number;
        error?: boolean;
      })
      .filter((r) => !r.error);

    console.log("  Means by ablation (n=" + SEEDS.length + ", attack=" + ATTACK + "):");
    console.log("");
    const cols = [
      "ablation", "fraud", "MR%", "honestMR%",
      "served/total", "servedShare", "HHI*", "Gini",
      "top1%", "top5%", "top10%", "meanJ/served", "maxJ/honest",
    ];
    console.log("  " + cols.map((c) => c.padEnd(13)).join(""));
    console.log("  " + "-".repeat(13 * cols.length));

    const summaries: Record<string, {
      fraud: number; mr: number; honestMR: number;
      servedShare: number; hhi: number; gini: number;
      top1: number; top5: number; top10: number;
      meanJ: number; maxJ: number; n: number;
    }> = {};

    for (const ab of ABLATIONS) {
      const cells = records.filter((r) => r.ablationPreset === ab);
      if (cells.length === 0) {
        console.log(`  ${ab.padEnd(13)} — no completed cells`);
        continue;
      }
      const s = {
        fraud: mean(cells.map((c) => c.fraudExposure)),
        mr: mean(cells.map((c) => c.maliciousRoutingRate)),
        honestMR: mean(cells.map((c) => c.honestRoutingRate)),
        servedShare: mean(cells.map((c) => c.honestProvidersServedShare)),
        hhi: mean(cells.map((c) => c.honestHHINormalized)),
        gini: mean(cells.map((c) => c.honestGini)),
        top1: mean(cells.map((c) => c.honestTop1Share)),
        top5: mean(cells.map((c) => c.honestTop5Share)),
        top10: mean(cells.map((c) => c.honestTop10Share)),
        meanJ: mean(cells.map((c) => c.meanJobsPerServed)),
        maxJ: mean(cells.map((c) => c.maxJobsPerHonest)),
        n: cells.length,
      };
      summaries[ab] = s;

      const servedAbs = mean(cells.map((c) => c.honestProvidersServed));
      const totalAbs = mean(cells.map((c) => c.honestProvidersTotal));

      const row = [
        ab,
        s.fraud.toFixed(1),
        s.mr.toFixed(1),
        s.honestMR.toFixed(1),
        `${servedAbs.toFixed(0)}/${totalAbs.toFixed(0)}`,
        s.servedShare.toFixed(3),
        s.hhi.toFixed(3),
        s.gini.toFixed(3),
        (s.top1 * 100).toFixed(1),
        (s.top5 * 100).toFixed(1),
        (s.top10 * 100).toFixed(1),
        s.meanJ.toFixed(2),
        s.maxJ.toFixed(0),
      ];
      console.log("  " + row.map((c) => c.padEnd(13)).join(""));
    }

    if (summaries.full && summaries["no-bandit"]) {
      console.log("");
      console.log("  Verdict (no-bandit relative to full):");
      const f = summaries.full;
      const nb = summaries["no-bandit"];
      const pctChange = (a: number, b: number): string => {
        if (a === 0) return "n/a";
        const d = ((b - a) / a) * 100;
        return (d >= 0 ? "+" : "") + d.toFixed(1) + "%";
      };
      console.log(`    fraud           ${f.fraud.toFixed(1).padStart(7)} → ${nb.fraud.toFixed(1).padStart(7)}  (${pctChange(f.fraud, nb.fraud)})`);
      console.log(`    served share    ${f.servedShare.toFixed(3).padStart(7)} → ${nb.servedShare.toFixed(3).padStart(7)}  (${pctChange(f.servedShare, nb.servedShare)})`);
      console.log(`    HHI*            ${f.hhi.toFixed(3).padStart(7)} → ${nb.hhi.toFixed(3).padStart(7)}  (${pctChange(f.hhi, nb.hhi)})`);
      console.log(`    Gini            ${f.gini.toFixed(3).padStart(7)} → ${nb.gini.toFixed(3).padStart(7)}  (${pctChange(f.gini, nb.gini)})`);
      console.log(`    top10 share     ${(f.top10 * 100).toFixed(1).padStart(6)}% → ${(nb.top10 * 100).toFixed(1).padStart(6)}%  (${pctChange(f.top10, nb.top10)})`);
      console.log(`    max jobs/agent  ${f.maxJ.toFixed(0).padStart(7)} → ${nb.maxJ.toFixed(0).padStart(7)}  (${pctChange(f.maxJ, nb.maxJ)})`);
      console.log("");
      console.log("  Read the verdict like this:");
      console.log("    - served share down by 5-15%, HHI up <0.05, Gini up <0.05 → mild cost, abstract holds");
      console.log("    - served share down by 30%+, HHI up >0.10, Gini up >0.10 → real openness penalty, disclose");
      console.log("    - max-jobs/agent up >2x → small clique dominates, frame as concentration trade-off");
    }
    console.log("");
  }
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
