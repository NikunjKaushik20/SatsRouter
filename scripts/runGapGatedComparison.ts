/**
 * Gap-Gated Thompson Sampling (GGTS) comparison experiment.
 *
 * Tests whether the v5.1 gap-gated policy unifies the centralized vs.
 * partitioned regimes — i.e. matches no-bandit on centralized (where greedy
 * wins) and matches/beats full on partitioned (where Thompson exploration
 * helps).
 *
 * Variants: TRACE-full, TRACE-no-bandit, TRACE-gap-gated (τ=0.5),
 *           TRACE-gap-gated-strict (τ=1.0), TRACE-gap-gated-loose (τ=0.25)
 *
 * Modes: centralized (single orchestrator, 300 jobs), partitioned (5 buyers,
 *        60 jobs each, same total)
 *
 * Attacks: strategic-default, collusion-ring, sybil-cluster,
 *          game-theoretic-adversary
 *
 * 5 variants × 2 modes × 4 attacks × 5 seeds = 200 cells.
 *
 * Output: gap_gated_comparison_N1000_5seeds.jsonl
 *
 * Usage:
 *   npx tsx scripts/runGapGatedComparison.ts                # all cells
 *   npx tsx scripts/runGapGatedComparison.ts --mode partitioned   # only partitioned
 *   npx tsx scripts/runGapGatedComparison.ts --variants gap-gated # only one variant
 *
 * Estimated: ~5-7 hours total at typical cell timing.
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

type Mode = "centralized" | "partitioned";
type Variant = "full" | "no-bandit" | "gap-gated" | "gap-gated-strict" | "gap-gated-loose";

const SEEDS = [42, 43, 44, 45, 46];
const ATTACKS = ["strategic-default","collusion-ring","sybil-cluster","game-theoretic-adversary"] as const;
const ALL_VARIANTS: Variant[] = ["full", "no-bandit", "gap-gated", "gap-gated-strict", "gap-gated-loose"];
const ALL_MODES: Mode[] = ["centralized", "partitioned"];

const NETWORK_SIZE = 1000;
const MALICIOUS_RATIO = 0.3;

// Centralized contract — matches main paper table (60 rounds × 5 jobs/round)
const CENTRALIZED_ROUNDS = 60;
const CENTRALIZED_JOBS_PER_ROUND = 5;
const CENTRALIZED_NUM_BUYERS = 5;

// Partitioned contract — matches runPartitionedView.ts (5 sessions × 60 × 1)
const PARTITIONED_NUM_SESSIONS = 5;
const PARTITIONED_ROUNDS_PER_SESSION = 60;
const PARTITIONED_JOBS_PER_ROUND = 1;

const PER_CELL_TIMEOUT_MS = 30 * 60 * 1000;
const WORKER_HEAP_MB = 18336;
const RESULTS_FILE = path.join(process.cwd(), "gap_gated_comparison_N1000_5seeds.jsonl");

const CENTRALIZED_WORKER = path.join(process.cwd(), "scripts", "_traceConcentrationWorker.ts");
const PARTITIONED_WORKER = path.join(process.cwd(), "scripts", "_partitionedViewWorker.ts");

// ── CLI parsing ─────────────────────────────────────────────────────────────

function parseArgs(): { modes: Mode[]; variants: Variant[] } {
  const args = process.argv.slice(2);
  let modes: Mode[] = [...ALL_MODES];
  let variants: Variant[] = [...ALL_VARIANTS];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--mode" && i + 1 < args.length) {
      const m = args[i + 1] as Mode;
      if (ALL_MODES.includes(m)) modes = [m];
      i++;
    } else if (args[i] === "--variants" && i + 1 < args.length) {
      const requested = args[i + 1].split(",").map(s => s.trim()) as Variant[];
      const valid = requested.filter(v => ALL_VARIANTS.includes(v));
      if (valid.length > 0) variants = valid;
      i++;
    }
  }
  return { modes, variants };
}

// ── Cell key + resume support ───────────────────────────────────────────────

function cellKey(mode: Mode, variant: Variant, attack: string, seed: number): string {
  return `${mode}|${variant}|${attack}|${seed}`;
}

async function loadCompleted(): Promise<Set<string>> {
  const set = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return set;
  const rl = readline.createInterface({
    input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    try {
      const r = JSON.parse(line.trim());
      if (!r.error && r.policy && r.attack && r.seed != null && r.mode && r.variant) {
        set.add(cellKey(r.mode, r.variant, r.attack, r.seed));
      }
    } catch { /* skip malformed lines */ }
  }
  return set;
}

// ── Cell builder ────────────────────────────────────────────────────────────

interface CellSpec {
  mode: Mode;
  variant: Variant;
  attack: string;
  seed: number;
}

function buildQueue(modes: Mode[], variants: Variant[], completed: Set<string>): CellSpec[] {
  const queue: CellSpec[] = [];
  for (const mode of modes) {
    for (const variant of variants) {
      for (const attack of ATTACKS) {
        for (const seed of SEEDS) {
          if (!completed.has(cellKey(mode, variant, attack, seed))) {
            queue.push({ mode, variant, attack, seed });
          }
        }
      }
    }
  }
  return queue;
}

// ── Per-cell worker invocation ──────────────────────────────────────────────

function variantToAblationPreset(v: Variant, mode: Mode): string | undefined {
  // The centralized worker requires `ablationPreset` to always be present
  // (it is a required field in `TraceConcentrationWorkerConfig`). The
  // partitioned worker treats it as optional and defaults missing → "full".
  // We normalise here so both workers receive a value consistent with
  // their schemas.
  if (v === "full") return mode === "centralized" ? "full" : undefined;
  return v; // "no-bandit" | "gap-gated" | "gap-gated-strict" | "gap-gated-loose"
}

function runCell(spec: CellSpec): { fraud: number | null; mr: number | null; durSec: string } {
  const ablationPreset = variantToAblationPreset(spec.variant, spec.mode);
  const cfg: Record<string, unknown> = {
    policy: "TRACE",
    attack: spec.attack,
    seed: spec.seed,
    networkSize: NETWORK_SIZE,
    maliciousRatio: MALICIOUS_RATIO,
  };
  if (ablationPreset) cfg.ablationPreset = ablationPreset;

  let workerScript: string;
  if (spec.mode === "centralized") {
    workerScript = CENTRALIZED_WORKER;
    cfg.rounds = CENTRALIZED_ROUNDS;
    cfg.jobsPerRound = CENTRALIZED_JOBS_PER_ROUND;
    cfg.numBuyers = CENTRALIZED_NUM_BUYERS;
  } else {
    workerScript = PARTITIONED_WORKER;
    cfg.numBuyerSessions = PARTITIONED_NUM_SESSIONS;
    cfg.roundsPerSession = PARTITIONED_ROUNDS_PER_SESSION;
    cfg.jobsPerRound = PARTITIONED_JOBS_PER_ROUND;
  }

  const tmp = path.join(process.cwd(), `_tmp_gg_${Date.now()}_${spec.seed}.json`);
  fs.writeFileSync(tmp, JSON.stringify(cfg));

  const t0 = Date.now();
  try {
    const out = execSync(`npx tsx "${workerScript}" "${tmp}"`, {
      cwd: process.cwd(),
      encoding: "utf-8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: PER_CELL_TIMEOUT_MS,
      env: {
        ...process.env,
        NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB} --expose-gc`,
      },
    });
    const dur = ((Date.now() - t0) / 1000).toFixed(0);
    const resultLine = out.split("\n").findLast(l => l.startsWith("__RESULT__"));
    if (!resultLine) return { fraud: null, mr: null, durSec: dur };

    const rawRecord = resultLine.replace("__RESULT__", "");
    // Augment the record with mode + variant before persisting so the resume
    // logic and downstream analysis can demux without re-deriving from the
    // ablation preset.
    const parsed = JSON.parse(rawRecord);
    parsed.mode = spec.mode;
    parsed.variant = spec.variant;
    fs.appendFileSync(RESULTS_FILE, JSON.stringify(parsed) + "\n");

    return {
      fraud: typeof parsed.fraudExposure === "number" ? parsed.fraudExposure : null,
      mr: typeof parsed.maliciousRoutingRate === "number" ? parsed.maliciousRoutingRate : null,
      durSec: dur,
    };
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* ignore cleanup failures */ }
  }
}

// ── Main loop ───────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const { modes, variants } = parseArgs();
  if (!fs.existsSync(CENTRALIZED_WORKER) && modes.includes("centralized")) {
    console.error(`Missing centralized worker: ${CENTRALIZED_WORKER}`);
    process.exit(1);
  }
  if (!fs.existsSync(PARTITIONED_WORKER) && modes.includes("partitioned")) {
    console.error(`Missing partitioned worker: ${PARTITIONED_WORKER}`);
    process.exit(1);
  }

  const completed = await loadCompleted();
  const queue = buildQueue(modes, variants, completed);
  const totalCells = modes.length * variants.length * ATTACKS.length * SEEDS.length;

  console.log("═".repeat(72));
  console.log("  Gap-Gated Thompson Sampling (GGTS) comparison");
  console.log("═".repeat(72));
  console.log(`  Modes      : ${modes.join(", ")}`);
  console.log(`  Variants   : ${variants.join(", ")}`);
  console.log(`  Attacks    : ${ATTACKS.join(", ")}`);
  console.log(`  Seeds      : ${SEEDS.join(", ")}`);
  console.log(`  Total cells: ${totalCells}`);
  console.log(`  Completed  : ${completed.size}`);
  console.log(`  Remaining  : ${queue.length}`);
  console.log(`  Output     : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");

  let i = 0;
  const startTime = Date.now();
  for (const spec of queue) {
    i++;
    const label = `TRACE-${spec.variant}`.padEnd(24);
    console.log(`  [${i}/${queue.length}] ${spec.mode.padEnd(12)} ${label} ${spec.attack.padEnd(28)} s=${spec.seed}`);

    try {
      const { fraud, mr, durSec } = runCell(spec);
      if (fraud !== null && mr !== null) {
        console.log(`    done ${durSec}s — fraud=${fraud} MR=${mr.toFixed(1)}%\n`);
      } else {
        console.log(`    done ${durSec}s — no result line returned\n`);
      }
    } catch (err) {
      const e = err as { message?: string };
      console.error(`    FAILED: ${e.message?.slice(0, 200) ?? "unknown error"}\n`);
    }
  }

  const elapsedMin = ((Date.now() - startTime) / 60000).toFixed(1);
  console.log(`\nDone. Elapsed: ${elapsedMin} min.`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
