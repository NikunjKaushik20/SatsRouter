/**
 * scripts/runTraceNoBanditSFSC.ts
 *
 * Tests Proposal 1 (SFSC â€” Selection-Frequency Soft Cap) of the openness
 * recovery investigation. See `paper/newfindings/Trace_NoBandit.md` Â§13.
 *
 * Mechanism: the no-bandit greedy branch demotes `eligible[0]` to
 * `eligible[1]` whenever `eligible[0]` has been selected â‰¥ 4 times in
 * the last 20 routing calls. Soft demotion, not a permanent ban; the
 * cap recovers as the window slides. Selection stays inside the post-
 * filter eligible set so fraud-defense is unchanged by construction.
 *
 * Citation: Kelly et al. 1998, "Rate control for communication networks:
 * shadow prices, proportional fairness and stability", J. Operational
 * Research Society 49.3.
 *
 * Theoretical prediction:
 *   - Fraud per attack within 1Ïƒ of no-bandit n=10 anchors.
 *   - `served honest providers` rises (more providers receive â‰¥1 job).
 *   - `top-10 share` falls (top-1 cap prevents monopolisation).
 *   - `HHI*` falls.
 *   - MR essentially unchanged.
 *
 * Falsification criteria (from Â§14): a candidate "wins" iff fraud per
 * attack is within 1Ïƒ of no-bandit (anchors below) AND served-honest
 * providers â‰¥ 90 (vs no-bandit's 66) AND top-10 share â‰¤ 25% on at
 * least 3 of 4 attacks.
 *
 * Anchors:
 *   no-bandit fraud (n=10):   4.7 Â± 4.3 (strategic), 6.4 Â± 3.3 (collusion),
 *                             7.1 Â± 3.2 (sybil),     31.7 Â± 5.3 (GT-p75)
 *   no-bandit concentration   served=66/700, top-10=30.6%, HHI*=0.019
 *     (n=3, strategic only)
 *   full TRACE concentration  served=125/700, top-10=19.4%, HHI*=0.009
 *     (n=3, strategic only)
 *
 * Reuses `_traceConcentrationWorker.ts` so every cell captures fraud +
 * MR + concentration in one pass. The ablation preset is `no-bandit-aia`,
 * registered in `src/lib/trace/experiments/runner.ts`.
 *
 * Matrix:
 *   Network size : 1000
 *   Ablation     : no-bandit-aia
 *   Attacks      : strategic-default, collusion-ring, sybil-cluster,
 *                  game-theoretic-adversary
 *   Seeds        : [42..51]   (10 seeds; matches no-bandit n=10 row)
 *   Total cells  : 4 Ã— 10 = 40
 *
 * Output: trace_no_bandit_sfsc_N1000_10seeds.jsonl
 *
 * Estimated runtime: ~50-60 minutes.
 *
 * Usage:
 *   npx tsx scripts/runTraceNoBanditSFSC.ts
 */

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

// â”€â”€â”€ Configuration â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const NETWORK_SIZE = 1000;
const SEEDS = [42, 43, 44, 45, 46, 47, 48, 49, 50, 51];
const ATTACKS = [
  "strategic-default",
  "collusion-ring",
  "sybil-cluster",
  "game-theoretic-adversary",
] as const;

const ABLATION_PRESET = "no-bandit-aia";
const SFSC_CAP = 0;  // not used â€” AI-Î± only
const SFSC_WINDOW = 0;  // not used â€” AI-Î± only

const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;

const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;

const RESULTS_FILE = path.join(
  process.cwd(),
  "trace_no_bandit_aia_N1000_10seeds.jsonl",
);
const WORKER_SCRIPT = path.join(
  process.cwd(),
  "scripts",
  "_traceConcentrationWorker.ts",
);

// â”€â”€â”€ Anchors â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const NO_BANDIT_FRAUD_N10: Record<string, { mean: number; sd: number }> = {
  "strategic-default":         { mean: 4.7,  sd: 4.3 },
  "collusion-ring":            { mean: 6.4,  sd: 3.3 },
  "sybil-cluster":             { mean: 7.1,  sd: 3.2 },
  "game-theoretic-adversary":  { mean: 31.7, sd: 5.3 },
};

const NO_BANDIT_CONCENTRATION_N3 = {
  servedHonest: 66,
  servedHonestTotal: 700,
  top10Share: 0.306,
  hhi: 0.019,
};
const FULL_CONCENTRATION_N3 = {
  servedHonest: 125,
  servedHonestTotal: 700,
  top10Share: 0.194,
  hhi: 0.009,
};

// â”€â”€â”€ Cell shape â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

interface CellSpec {
  attack: (typeof ATTACKS)[number];
  seed: number;
}

function cellKey(c: { ablationPreset?: string; attack: string; seed: number }): string {
  return `${c.ablationPreset ?? ABLATION_PRESET}|${c.attack}|${c.seed}`;
}

// â”€â”€â”€ Resume support â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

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

// â”€â”€â”€ Build queue â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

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

// â”€â”€â”€ Subprocess invocation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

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
    `_tmp_sfsc_cell_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.json`,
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

// â”€â”€â”€ Telemetry â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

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

function stdev(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / (arr.length - 1));
}

// â”€â”€â”€ Main â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

async function main(): Promise<void> {
  if (!fs.existsSync(WORKER_SCRIPT)) {
    console.error(`Worker script missing at ${WORKER_SCRIPT}`);
    process.exit(1);
  }

  const total = ATTACKS.length * SEEDS.length;

  console.log("â•".repeat(72));
  console.log("  TRACE-no-bandit-aia Ã— synthetic-empty matrix");
  console.log("â•".repeat(72));
  console.log(`  Network size       : ${NETWORK_SIZE}`);
  console.log(`  Ablation preset    : ${ABLATION_PRESET}`);
  console.log(`     mechanism       : Adaptive Inertia Î± (Robbins-Monro schedule)`);
  console.log(`     Î±(n)           : max(0.3, 1/âˆš(1+totalJobs))`);
  console.log(`     cold-start Î±   : 1.0 (no smoothing)`);
  console.log(`     citation        : Robbins & Monro 1951 (stochastic approximation)`);
  console.log(`  Attacks            : ${ATTACKS.join(", ")}`);
  console.log(`  Seeds              : ${SEEDS.length} (${SEEDS[0]}..${SEEDS[SEEDS.length - 1]})`);
  console.log(`  Malicious          : ${MALICIOUS_RATIO * 100}%`);
  console.log(`  Rounds Ã— jobs/rd   : ${ROUNDS} Ã— ${JOBS_PER_ROUND}`);
  console.log(`  Total cells        : ${total}`);
  console.log(`  Worker heap        : ${WORKER_HEAP_MB} MB (--expose-gc)`);
  console.log(`  Output (JSONL)     : ${RESULTS_FILE}`);
  console.log("â•".repeat(72) + "\n");
  console.log("  Anchors:");
  console.log("    no-bandit fraud (n=10):");
  for (const [att, anc] of Object.entries(NO_BANDIT_FRAUD_N10)) {
    console.log(`      ${att.padEnd(28)} ${anc.mean.toFixed(1).padStart(5)} Â± ${anc.sd.toFixed(1)}`);
  }
  console.log(`    no-bandit concentration (strategic, n=3):`);
  console.log(`      served=${NO_BANDIT_CONCENTRATION_N3.servedHonest}/${NO_BANDIT_CONCENTRATION_N3.servedHonestTotal}, top10=${(NO_BANDIT_CONCENTRATION_N3.top10Share * 100).toFixed(1)}%, HHI*=${NO_BANDIT_CONCENTRATION_N3.hhi.toFixed(3)}`);
  console.log(`    full TRACE concentration (strategic, n=3):`);
  console.log(`      served=${FULL_CONCENTRATION_N3.servedHonest}/${FULL_CONCENTRATION_N3.servedHonestTotal}, top10=${(FULL_CONCENTRATION_N3.top10Share * 100).toFixed(1)}%, HHI*=${FULL_CONCENTRATION_N3.hhi.toFixed(3)}`);
  console.log("");
  console.log("  Hypothesis: AI-Î± expands the eligible set by letting cold-start");
  console.log("  providers' scores reflect raw signal. More providers pass the");
  console.log("  trace-score filter, raising served without changing the tie-breaker.");
  console.log("");

  const completed = await loadCompletedKeys();
  console.log(`  Resume: ${completed.size}/${total} already done\n`);

  const queue = buildQueue(completed);
  if (queue.length === 0) {
    console.log("  All cells already complete. Falling through to summary.\n");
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
    const banner = `  [${runIndex}/${total}] ${spec.attack.padEnd(28)} | s=${spec.seed}`;
    console.log(`${banner} â€” running...`);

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
      };
      const fraud = typeof r.fraudExposure === "number" ? r.fraudExposure : "?";
      const mr = typeof r.maliciousRoutingRate === "number" ? r.maliciousRoutingRate.toFixed(1) : "?";
      const served = typeof r.honestProvidersServed === "number" ? r.honestProvidersServed : "?";
      const totalH = typeof r.honestProvidersTotal === "number" ? r.honestProvidersTotal : "?";
      const hhi = typeof r.honestHHINormalized === "number" ? r.honestHHINormalized.toFixed(3) : "?";
      const top10 = typeof r.honestTop10Share === "number" ? (r.honestTop10Share * 100).toFixed(1) : "?";
      console.log(
        `${banner} â€” âœ“ ${dur.toFixed(0)}s | fraud=${fraud} | MR=${mr}% | served=${served}/${totalH} | HHI*=${hhi} | top10=${top10}%\n`,
      );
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
      console.log(`${banner} â€” TIMEOUT after ${dur.toFixed(0)}s; continuing\n`);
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
      console.log(`${banner} â€” FAILED: ${outcome.err}\n`);
    }

    if ((runIndex - completed.size) % 8 === 0) {
      const elapsed = (Date.now() - matrixStart) / 1000;
      const sessionDone = runIndex - completed.size;
      const remaining = total - runIndex;
      const avg = sessionDone > 0 ? elapsed / sessionDone : 0;
      const eta = remaining * avg;
      console.log(
        `  â”€â”€ ${succeeded}/${total} ok, ${failed} failed, ${timedOut} timeout ` +
        `| elapsed=${fmtDur(elapsed)} ETA=${fmtDur(eta)} (avg ${avg.toFixed(0)}s/cell) â”€â”€\n`,
      );
    }
  }

  const totalElapsed = (Date.now() - matrixStart) / 1000;
  console.log("\n" + "â•".repeat(72));
  console.log("  TRACE-no-bandit-aia MATRIX COMPLETE");
  console.log("â•".repeat(72));
  console.log(`  Succeeded : ${succeeded}/${total}`);
  console.log(`  Failed    : ${failed}`);
  console.log(`  Timed out : ${timedOut}`);
  console.log(`  Wall-clock: ${fmtDur(totalElapsed)}`);
  console.log(`  Results   : ${RESULTS_FILE}`);
  console.log("â•".repeat(72) + "\n");

  if (!fs.existsSync(RESULTS_FILE)) return;

  const records = fs.readFileSync(RESULTS_FILE, "utf-8")
    .split("\n").filter((l) => l.trim())
    .map((l) => JSON.parse(l) as {
      ablationPreset: string;
      attack: string;
      seed: number;
      fraudExposure: number;
      maliciousRoutingRate: number;
      honestRoutingRate: number;
      honestProvidersServed: number;
      honestProvidersTotal: number;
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
    .filter((r) => !r.error && r.ablationPreset === ABLATION_PRESET);

  if (records.length === 0) {
    console.log("  No completed cells to summarise.");
    return;
  }

  console.log("  Means by attack (no-bandit-aia, n seeds):");
  console.log("");
  console.log("  " + ["attack", "n", "fraud", "MR%", "served/700", "top10%", "HHI*", "Gini", "maxJ"].map((s) => s.padEnd(13)).join(""));
  console.log("  " + "-".repeat(13 * 9));

  for (const att of ATTACKS) {
    const cells = records.filter((r) => r.attack === att);
    if (cells.length === 0) {
      console.log("  " + [att, "0", "â€”", "â€”", "â€”", "â€”", "â€”", "â€”", "â€”"].map((s) => String(s).padEnd(13)).join(""));
      continue;
    }
    const mf = mean(cells.map((c) => c.fraudExposure));
    const sd = stdev(cells.map((c) => c.fraudExposure));
    const mm = mean(cells.map((c) => c.maliciousRoutingRate));
    const sv = mean(cells.map((c) => c.honestProvidersServed));
    const tot = mean(cells.map((c) => c.honestProvidersTotal));
    const t10 = mean(cells.map((c) => c.honestTop10Share));
    const hhi = mean(cells.map((c) => c.honestHHINormalized));
    const gi = mean(cells.map((c) => c.honestGini));
    const mj = mean(cells.map((c) => c.maxJobsPerHonest));

    console.log("  " + [
      att,
      String(cells.length),
      `${mf.toFixed(1)}Â±${sd.toFixed(1)}`,
      mm.toFixed(1),
      `${sv.toFixed(0)}/${tot.toFixed(0)}`,
      (t10 * 100).toFixed(1),
      hhi.toFixed(3),
      gi.toFixed(3),
      mj.toFixed(0),
    ].map((s) => String(s).padEnd(13)).join(""));
  }

  console.log("");
  console.log("  Falsification check (per-attack fraud preservation, 1Ïƒ):");

  let fraudPassCount = 0;
  for (const att of ATTACKS) {
    const cells = records.filter((r) => r.attack === att);
    if (cells.length === 0) continue;
    const mf = mean(cells.map((c) => c.fraudExposure));
    const anchor = NO_BANDIT_FRAUD_N10[att];
    if (!anchor) continue;
    const delta = mf - anchor.mean;
    const within = Math.abs(delta) <= anchor.sd;
    if (within) fraudPassCount++;
    console.log(
      `    ${att.padEnd(28)} ` +
      `sfsc=${mf.toFixed(1).padStart(5)}  nb=${anchor.mean.toFixed(1).padStart(5)}  ` +
      `delta=${(delta >= 0 ? "+" : "") + delta.toFixed(1).padStart(5)}  ` +
      `(1Ïƒ=Â±${anchor.sd.toFixed(1)})  ${within ? "PASS" : "FAIL"}`,
    );
  }

  console.log("");
  console.log("  Openness check (strategic-default, the only attack with");
  console.log("  no-bandit concentration anchors):");

  const stratCells = records.filter((r) => r.attack === "strategic-default");
  if (stratCells.length > 0) {
    const sv = mean(stratCells.map((c) => c.honestProvidersServed));
    const t10 = mean(stratCells.map((c) => c.honestTop10Share));
    const hhi = mean(stratCells.map((c) => c.honestHHINormalized));
    const gi = mean(stratCells.map((c) => c.honestGini));
    const nb = NO_BANDIT_CONCENTRATION_N3;
    const fl = FULL_CONCENTRATION_N3;

    const servedPass = sv >= nb.servedHonest + 30;
    const top10Pass = t10 < nb.top10Share - 0.05;
    const hhiPass = hhi <= nb.hhi;

    console.log(`    served honest (n=${stratCells.length})       sfsc=${sv.toFixed(0)}/700   nb=${nb.servedHonest}/700   full=${fl.servedHonest}/700   ${servedPass ? "PASS" : "FAIL"}  (need â‰¥${nb.servedHonest + 30})`);
    console.log(`    top-10 honest share        sfsc=${(t10 * 100).toFixed(1)}%      nb=${(nb.top10Share * 100).toFixed(1)}%      full=${(fl.top10Share * 100).toFixed(1)}%      ${top10Pass ? "PASS" : "FAIL"}  (need <${(nb.top10Share * 100 - 5).toFixed(0)}%)`);
    console.log(`    HHI* (normalised)          sfsc=${hhi.toFixed(3)}     nb=${nb.hhi.toFixed(3)}     full=${fl.hhi.toFixed(3)}     ${hhiPass ? "PASS" : "FAIL"}  (need â‰¤${nb.hhi.toFixed(3)})`);
    console.log(`    Gini                       sfsc=${gi.toFixed(3)}     (no anchor â€” for reference only)`);
    console.log("");

    const allFraudPass = fraudPassCount === ATTACKS.length;
    if (allFraudPass && servedPass && top10Pass) {
      console.log("    OVERALL: SFSC recovers openness without regressing fraud.");
      console.log("    Promote no-bandit-aia as the headline candidate.");
      console.log("    Update Trace_NoBandit.md Â§7 / Â§13 with the win.");
    } else if (allFraudPass && !servedPass) {
      console.log("    OVERALL: fraud preserved but openness gain too small.");
      console.log("    Try lowering selectionFreqCapMax to 3 or shrinking window to 12.");
    } else if (!allFraudPass) {
      console.log("    OVERALL: fraud regressed on at least one attack.");
      console.log("    The eligible[1] demotion target had higher malicious leak than expected.");
      console.log("    Per-attack check above shows which regimes failed.");
    } else {
      console.log("    OVERALL: mixed result.");
    }
  }

  console.log("");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});

