/**
 * scripts/runGhostAudit.ts
 *
 * R-GHOST 1, 2, 3, 5, 7: 48-cell ghost-module ablation matrix at N=1000,
 * plus a 12-cell honest-only baseline matrix (4 ghost-flag configs × 3
 * seeds). Total: 60 subprocess-isolated cells.
 *
 * Spec: trace-adversarial-coevolution / design §3.1, §3.2, §3.3, §3.5.
 *
 * MANUAL LAUNCH ONLY — per R-VERIFY-MATRIX 6 / R-GHOST 1 design intent,
 * this script is NOT part of the automated test suite. The expected
 * wall-time is hours (60 cells × ~2-5 minutes each at N=1000); the
 * researcher launches it when investigating ghost-module contribution
 * before merging the spec. There is no `npm test` / CI hook.
 *
 *   Usage:
 *     npx tsx scripts/runGhostAudit.ts [networkSize] [seedCount]
 *     npx tsx scripts/runGhostAudit.ts --help
 *
 *   Defaults:
 *     networkSize = 1000  (audited scale per R-GHOST 1)
 *     seedCount   = 3     (audited seed-set per R-GHOST 1)
 *
 *   Output:
 *     audit-results/ghost_audit_results.jsonl  — per-cell records
 *     audit-results/ghost_audit_summary.json   — derived statistics
 *
 * ────────────────────────────────────────────────────────────────────
 *  Matrix structure
 * ────────────────────────────────────────────────────────────────────
 *
 *   4 attacks × 4 ghost-flag configs × 3 seeds  = 48 ablation cells.
 *   4 ghost-flag configs × 3 seeds             = 12 honest-only cells.
 *                                                ────
 *                                                  60 cells.
 *
 *   ghost-flag configs:
 *     T=1, C=1   — both modules ON (legacy default)
 *     T=1, C=0   — temporal ON, causal OFF
 *     T=0, C=1   — temporal OFF, causal ON
 *     T=0, C=0   — both OFF (Publication_Preset default)
 *
 *   cellId = "{attack}-T{0|1}C{0|1}-s{seed}"
 *           e.g. "strategic-default-T1C1-s42"
 *           or   "honest-only-T0C0-s44"
 *
 * ────────────────────────────────────────────────────────────────────
 *  Subprocess isolation (R-GHOST 1, R-VERIFY-MATRIX 2)
 * ────────────────────────────────────────────────────────────────────
 *
 * Each cell spawns a fresh `tsx scripts/_ghostAuditWorker.ts` child so
 * that in-memory state cannot leak across cells (velocityEngine
 * history, causal-graph propagation tables, temporal-engine windows,
 * `JobsReceivedLedger`). The child invokes `applyGhostModuleFlags(...)`
 * before any TRACE scoring code path runs, so the per-cell gating is
 * already in effect when `computeTraceUtility` is first called.
 *
 * The orchestrator's job is launch / telemetry / summary. The child
 * process's job is running one cell. The orchestrator does NOT import
 * any attack module directly (per the task contract: attack-module
 * imports are confined to the child).
 *
 * ────────────────────────────────────────────────────────────────────
 *  Resume support
 * ────────────────────────────────────────────────────────────────────
 *
 * Re-running this script appends only the cells whose `cellId` is not
 * already present in `audit-results/ghost_audit_results.jsonl`. The
 * file is line-by-line replay-safe because each line is a complete
 * `GhostCellRecord` JSON object.
 *
 * ────────────────────────────────────────────────────────────────────
 *  Per-cell timeout (5 minutes)
 * ────────────────────────────────────────────────────────────────────
 *
 * If a cell exceeds 5 minutes of wall-clock, the child is killed and
 * the orchestrator logs `[i/N] ... — TIMEOUT` and continues with the
 * next cell. A timeout does NOT abort the matrix — the operator can
 * inspect the JSONL afterwards and re-launch to fill any cells the
 * timeout aborted.
 */

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

// ─── CLI ──────────────────────────────────────────────────────────────────────

function printUsage(): void {
  const usage = [
    "scripts/runGhostAudit.ts — R-GHOST 48+12 ghost-module ablation matrix",
    "",
    "Usage:",
    "  npx tsx scripts/runGhostAudit.ts [networkSize] [seedCount]",
    "  npx tsx scripts/runGhostAudit.ts --help",
    "",
    "Defaults:",
    "  networkSize = 1000   (audited scale per R-GHOST 1)",
    "  seedCount   = 3      (audited seed-set per R-GHOST 1)",
    "",
    "Output:",
    "  audit-results/ghost_audit_results.jsonl  (one cell per line)",
    "  audit-results/ghost_audit_summary.json   (derived statistics)",
    "",
    "MANUAL-LAUNCH ONLY — not part of the automated test suite.",
    "Expected wall-time: hours (60 subprocess-isolated cells at N=1000).",
  ].join("\n");
  console.log(usage);
}

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  printUsage();
  process.exit(0);
}

// ─── Configuration ────────────────────────────────────────────────────────────

const NETWORK_SIZE = parseInt(process.argv[2] ?? "", 10) || 1000;
const SEED_COUNT = parseInt(process.argv[3] ?? "", 10) || 3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;

/** Per-cell wall-clock cap, per task spec. Cells exceeding this are killed. */
const PER_CELL_TIMEOUT_MS = 5 * 60 * 1000;

/** Seeds default to {42, 43, 44} per design §3.1. */
const SEEDS: number[] = Array.from({ length: SEED_COUNT }, (_, i) => 42 + i);

const ATTACKS = [
  "strategic-default",
  "sybil-cluster",
  "collusion-ring",
  "economic-whitewashing",
] as const;

type Attack = (typeof ATTACKS)[number];
type AttackKind = Attack | "honest-only";

interface GhostFlagConfig {
  TEMPORAL_ENABLED: boolean;
  CAUSAL_ENABLED: boolean;
}

/**
 * The four ghost-flag configurations swept by the matrix. The encoding
 * `T{0|1}C{0|1}` is what `cellId` uses and what the summary report
 * keys on.
 */
const GHOST_FLAG_CONFIGS: GhostFlagConfig[] = [
  { TEMPORAL_ENABLED: true, CAUSAL_ENABLED: true },
  { TEMPORAL_ENABLED: true, CAUSAL_ENABLED: false },
  { TEMPORAL_ENABLED: false, CAUSAL_ENABLED: true },
  { TEMPORAL_ENABLED: false, CAUSAL_ENABLED: false },
];

const RESULTS_DIR = path.join(process.cwd(), "audit-results");
const RESULTS_FILE = path.join(RESULTS_DIR, "ghost_audit_results.jsonl");
const SUMMARY_FILE = path.join(RESULTS_DIR, "ghost_audit_summary.json");
const WORKER_SCRIPT = path.join(
  process.cwd(),
  "scripts",
  "_ghostAuditWorker.ts",
);

// ─── Cell-Id Encoding ────────────────────────────────────────────────────────

/**
 * `cellId = "{attackKind}-T{0|1}C{0|1}-s{seed}"`.
 *
 * The encoding is the contract for the JSONL `cellId` field; resume
 * support reads back the field and skips cells whose id is already
 * present. The `T0/C0` digits are a compact representation of the
 * ghost-flag tuple per task spec.
 */
function flagDigit(enabled: boolean): "0" | "1" {
  return enabled ? "1" : "0";
}

function buildCellId(
  attackKind: AttackKind,
  flags: GhostFlagConfig,
  seed: number,
): string {
  return `${attackKind}-T${flagDigit(flags.TEMPORAL_ENABLED)}C${flagDigit(flags.CAUSAL_ENABLED)}-s${seed}`;
}

// ─── Resume Support ──────────────────────────────────────────────────────────

/**
 * Per-cell record schema, mirroring `_ghostAuditWorker.ts::GhostCellRecord`.
 * Re-declared here to keep the orchestrator independent of the worker's
 * type surface (the orchestrator must not import attack-side or
 * scoring-side modules per the task contract).
 */
interface GhostCellRecord {
  cellId: string;
  attackKind: AttackKind;
  ghostFlags: GhostFlagConfig;
  seed: number;
  networkSize: number;
  fraudExposure: number;
  maliciousRoutingRate: number;
  defaultCount: number;
  largestSCCSize: number;
  peakRSS: number;
  uncaughtExceptionCount: number;
  wallClockSec: number;
  totalJobs: number;
  traceVersion: string;
  ghostModuleFlagsAtSnapshot: GhostFlagConfig;
  timestamp: string;
}

async function loadCompletedRecords(): Promise<Map<string, GhostCellRecord>> {
  const records = new Map<string, GhostCellRecord>();
  if (!fs.existsSync(RESULTS_FILE)) return records;
  const rl = readline.createInterface({
    input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const r = JSON.parse(trimmed) as GhostCellRecord;
      if (typeof r.cellId === "string") records.set(r.cellId, r);
    } catch {
      // skip malformed lines — JSONL allows individual rows to be
      // ignored without aborting the whole replay.
    }
  }
  return records;
}

// ─── Subprocess Invocation ───────────────────────────────────────────────────

interface CellSpec {
  cellId: string;
  attackKind: AttackKind;
  flags: GhostFlagConfig;
  seed: number;
}

/**
 * Runs one cell in an isolated subprocess by invoking the worker via
 * `npx tsx scripts/_ghostAuditWorker.ts <configJSON>`. The worker
 * prints `__RESULT__<json>` on the last stdout line; we extract and
 * return that JSON.
 *
 * Returns:
 *   - `{ kind: "ok", record }`  on success.
 *   - `{ kind: "timeout" }`     when the per-cell timeout fires (5 min).
 *   - `{ kind: "error", err }`  on any other failure (uncaught child
 *                                exception, missing __RESULT__ line,
 *                                JSON parse error). The orchestrator
 *                                surfaces these without aborting the
 *                                matrix (R-GHOST 1: long-running
 *                                research workload, individual cell
 *                                failures must not derail the rest).
 */
type CellOutcome =
  | { kind: "ok"; record: GhostCellRecord }
  | { kind: "timeout" }
  | { kind: "error"; err: string };

function runCellInSubprocess(spec: CellSpec): CellOutcome {
  const workerConfig = JSON.stringify({
    cellId: spec.cellId,
    attackKind: spec.attackKind,
    seed: spec.seed,
    agents: NETWORK_SIZE,
    temporalEnabled: spec.flags.TEMPORAL_ENABLED,
    causalEnabled: spec.flags.CAUSAL_ENABLED,
    rounds: ROUNDS,
    jobsPerRound: JOBS_PER_ROUND,
  });

  try {
    const output = execSync(
      `npx tsx scripts/_ghostAuditWorker.ts "${workerConfig.replace(/"/g, '\\"')}"`,
      {
        cwd: process.cwd(),
        encoding: "utf-8",
        maxBuffer: 50 * 1024 * 1024,
        timeout: PER_CELL_TIMEOUT_MS,
        env: {
          ...process.env,
          NODE_OPTIONS: "--max-old-space-size=8192",
        },
      },
    );

    const lines = output.split("\n");
    const resultLine = lines.findLast((l) => l.startsWith("__RESULT__"));
    if (!resultLine) {
      return {
        kind: "error",
        err: "no __RESULT__ line in worker output",
      };
    }
    const record = JSON.parse(
      resultLine.replace("__RESULT__", ""),
    ) as GhostCellRecord;
    return { kind: "ok", record };
  } catch (err: unknown) {
    // `execSync` distinguishes timeout from generic failure via the
    // `signal` field on the thrown error. ETIMEDOUT / SIGTERM is the
    // node convention for `timeout` exceeded.
    const e = err as {
      signal?: string;
      code?: string;
      message?: string;
    };
    if (e.signal === "SIGTERM" || e.code === "ETIMEDOUT") {
      return { kind: "timeout" };
    }
    const msg =
      err instanceof Error
        ? err.message.slice(0, 300)
        : String(err).slice(0, 300);
    return { kind: "error", err: msg };
  }
}

// ─── Queue Builder ───────────────────────────────────────────────────────────

/**
 * Builds the full 60-cell queue:
 *   - 12 honest-only cells (4 ghost-flag configs × 3 seeds; attack
 *     disabled) used to derive `Noise_Floor` per design §3.2.
 *   - 48 ablation cells (4 attacks × 4 ghost-flag configs × 3 seeds).
 *
 * Cells whose `cellId` is already present in the JSONL output file are
 * skipped (resume support).
 */
function buildQueue(completed: Map<string, GhostCellRecord>): CellSpec[] {
  const queue: CellSpec[] = [];

  // Honest-only baseline cells. Per task spec: 4 ghost-flag configs × 3
  // seeds = 12 cells, attackKind === "honest-only", maliciousRatio = 0.
  for (const flags of GHOST_FLAG_CONFIGS) {
    for (const seed of SEEDS) {
      const cellId = buildCellId("honest-only", flags, seed);
      if (completed.has(cellId)) continue;
      queue.push({ cellId, attackKind: "honest-only", flags, seed });
    }
  }

  // Ablation cells.
  for (const attack of ATTACKS) {
    for (const flags of GHOST_FLAG_CONFIGS) {
      for (const seed of SEEDS) {
        const cellId = buildCellId(attack, flags, seed);
        if (completed.has(cellId)) continue;
        queue.push({ cellId, attackKind: attack, flags, seed });
      }
    }
  }

  return queue;
}

// ─── Summary Computation ─────────────────────────────────────────────────────

interface SummaryStat {
  mean: number;
  stddev: number;
  n: number;
}

/** Population standard deviation. Returns 0 when `xs.length < 2`. */
function stats(xs: number[]): SummaryStat {
  if (xs.length === 0) return { mean: 0, stddev: 0, n: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  if (xs.length < 2) return { mean, stddev: 0, n: xs.length };
  const variance =
    xs.reduce((a, b) => a + (b - mean) * (b - mean), 0) / xs.length;
  return { mean, stddev: Math.sqrt(variance), n: xs.length };
}

function flagKey(flags: GhostFlagConfig): string {
  return `T${flagDigit(flags.TEMPORAL_ENABLED)}C${flagDigit(flags.CAUSAL_ENABLED)}`;
}

/**
 * Per-ghost-flag-config block of the summary report.
 *
 * For each attack (and honest-only):
 *   - mean / stddev of `fraudExposure` and `maliciousRoutingRate`
 *     across the seed-axis.
 *
 * The honest-only block doubles as the per-flag `Noise_Floor` (design
 * §3.2): the inter-seed std on `fraudExposure` and
 * `maliciousRoutingRate` for the honest-only cell at that flag config.
 */
interface FlagBlock {
  ghostFlags: GhostFlagConfig;
  perAttack: Record<
    string,
    {
      fraudExposure: SummaryStat;
      maliciousRoutingRate: SummaryStat;
    }
  >;
  noiseFloor: {
    fraudExposure: number;
    maliciousRoutingRate: number;
  };
}

interface MarginalRow {
  attack: Attack;
  // (T=1, C=1) − (T=0, C=0) deltas, with stddev of the seed-axis difference.
  bothOnVsBothOff: {
    deltaFraudExposure: number;
    deltaMaliciousRoutingRate: number;
  };
  temporalArm: {
    deltaFraudExposure: number;
    deltaMaliciousRoutingRate: number;
  };
  causalArm: {
    deltaFraudExposure: number;
    deltaMaliciousRoutingRate: number;
  };
  noiseFloorBothOff: {
    fraudExposure: number;
    maliciousRoutingRate: number;
  };
  /** True when |Δ(both-on, both-off)| < noise floor on both metrics. */
  classifiedAsGhost: boolean;
}

interface GhostAuditSummary {
  generatedAt: string;
  networkSize: number;
  seeds: number[];
  attacks: readonly string[];
  flagBlocks: FlagBlock[];
  marginalContribution: MarginalRow[];
  /** True when EVERY attack is classified as ghost. R-GHOST 3. */
  modulesClassifiedAsGhost: boolean;
  totalCells: number;
  cellCount: number;
  notes: string[];
}

function computeSummary(
  records: GhostCellRecord[],
): GhostAuditSummary {
  const byFlag = new Map<string, GhostCellRecord[]>();
  for (const r of records) {
    const k = flagKey(r.ghostFlags);
    const arr = byFlag.get(k) ?? [];
    arr.push(r);
    byFlag.set(k, arr);
  }

  const flagBlocks: FlagBlock[] = [];
  for (const flags of GHOST_FLAG_CONFIGS) {
    const k = flagKey(flags);
    const flagRecords = byFlag.get(k) ?? [];

    const perAttack: FlagBlock["perAttack"] = {};
    for (const attack of [...ATTACKS, "honest-only" as const]) {
      const cells = flagRecords.filter((r) => r.attackKind === attack);
      perAttack[attack] = {
        fraudExposure: stats(cells.map((c) => c.fraudExposure)),
        maliciousRoutingRate: stats(
          cells.map((c) => c.maliciousRoutingRate),
        ),
      };
    }

    const honestCells = flagRecords.filter(
      (r) => r.attackKind === "honest-only",
    );
    const noiseFloor = {
      fraudExposure: stats(honestCells.map((c) => c.fraudExposure)).stddev,
      maliciousRoutingRate: stats(
        honestCells.map((c) => c.maliciousRoutingRate),
      ).stddev,
    };

    flagBlocks.push({ ghostFlags: flags, perAttack, noiseFloor });
  }

  // Marginal-contribution table per design §3.3 / R-GHOST 3.
  // For each attack, compare (T=1, C=1) vs (T=0, C=0); also compute
  // per-arm contributions:
  //   temporal arm: (T=1, C=0) − (T=0, C=0)
  //   causal   arm: (T=0, C=1) − (T=0, C=0)
  const blockByKey = new Map<string, FlagBlock>(
    flagBlocks.map((b) => [flagKey(b.ghostFlags), b] as const),
  );
  const bothOn = blockByKey.get("T1C1");
  const bothOff = blockByKey.get("T0C0");
  const tempOnly = blockByKey.get("T1C0");
  const causOnly = blockByKey.get("T0C1");

  const marginalContribution: MarginalRow[] = [];
  if (bothOn && bothOff && tempOnly && causOnly) {
    for (const attack of ATTACKS) {
      const fe1 = bothOn.perAttack[attack].fraudExposure.mean;
      const fe0 = bothOff.perAttack[attack].fraudExposure.mean;
      const feT = tempOnly.perAttack[attack].fraudExposure.mean;
      const feC = causOnly.perAttack[attack].fraudExposure.mean;

      const mr1 = bothOn.perAttack[attack].maliciousRoutingRate.mean;
      const mr0 = bothOff.perAttack[attack].maliciousRoutingRate.mean;
      const mrT = tempOnly.perAttack[attack].maliciousRoutingRate.mean;
      const mrC = causOnly.perAttack[attack].maliciousRoutingRate.mean;

      const deltaFe = fe1 - fe0;
      const deltaMr = mr1 - mr0;
      const noiseFE = bothOff.noiseFloor.fraudExposure;
      const noiseMR = bothOff.noiseFloor.maliciousRoutingRate;

      // Per-attack ghost classification: |Δ| < Noise_Floor on BOTH
      // metrics. The matrix-level "modulesClassifiedAsGhost" below
      // requires this to hold for every attack (R-GHOST 3).
      const classifiedAsGhost =
        Math.abs(deltaFe) < noiseFE && Math.abs(deltaMr) < noiseMR;

      marginalContribution.push({
        attack,
        bothOnVsBothOff: {
          deltaFraudExposure: deltaFe,
          deltaMaliciousRoutingRate: deltaMr,
        },
        temporalArm: {
          deltaFraudExposure: feT - fe0,
          deltaMaliciousRoutingRate: mrT - mr0,
        },
        causalArm: {
          deltaFraudExposure: feC - fe0,
          deltaMaliciousRoutingRate: mrC - mr0,
        },
        noiseFloorBothOff: {
          fraudExposure: noiseFE,
          maliciousRoutingRate: noiseMR,
        },
        classifiedAsGhost,
      });
    }
  }

  const modulesClassifiedAsGhost =
    marginalContribution.length > 0 &&
    marginalContribution.every((row) => row.classifiedAsGhost);

  const totalCells =
    GHOST_FLAG_CONFIGS.length * SEEDS.length * (ATTACKS.length + 1);

  return {
    generatedAt: new Date().toISOString(),
    networkSize: NETWORK_SIZE,
    seeds: SEEDS,
    attacks: [...ATTACKS],
    flagBlocks,
    marginalContribution,
    modulesClassifiedAsGhost,
    totalCells,
    cellCount: records.length,
    notes: [
      "Noise_Floor.fraudExposure / maliciousRoutingRate computed as inter-seed stddev on the matching honest-only ghost-flag configuration (design §3.2).",
      "Per-attack `classifiedAsGhost` requires |Δ(T=1,C=1 vs T=0,C=0)| < Noise_Floor on BOTH fraudExposure and maliciousRoutingRate.",
      "`modulesClassifiedAsGhost` (matrix-level) requires per-attack classification to hold for every attack in {strategic-default, sybil-cluster, collusion-ring, economic-whitewashing} per design §3.3 / R-GHOST 3.",
      "Per-arm contributions: temporalArm = (T=1,C=0) − (T=0,C=0); causalArm = (T=0,C=1) − (T=0,C=0). Reported as means; stddev of the per-arm delta requires paired-seed analysis and is left to the analysis script in Task 16.x.",
    ],
  };
}

function formatStat(s: SummaryStat): string {
  return `μ=${s.mean.toFixed(3)} σ=${s.stddev.toFixed(3)} n=${s.n}`;
}

function emitSummaryToStdout(summary: GhostAuditSummary): void {
  console.log("");
  console.log("═".repeat(70));
  console.log("  GHOST AUDIT SUMMARY");
  console.log("═".repeat(70));
  console.log(
    `  cells: ${summary.cellCount} / ${summary.totalCells}  N=${summary.networkSize}  seeds=[${summary.seeds.join(", ")}]`,
  );
  console.log("");

  for (const block of summary.flagBlocks) {
    const k = flagKey(block.ghostFlags);
    console.log(
      `  [${k}] T=${block.ghostFlags.TEMPORAL_ENABLED} C=${block.ghostFlags.CAUSAL_ENABLED}`,
    );
    for (const attack of [...ATTACKS, "honest-only" as const]) {
      const cell = block.perAttack[attack];
      console.log(
        `    ${attack.padEnd(24)}  fraud=${formatStat(cell.fraudExposure)}  mr=${formatStat(cell.maliciousRoutingRate)}`,
      );
    }
    console.log(
      `    Noise_Floor (honest-only inter-seed σ): ` +
        `fraud=${block.noiseFloor.fraudExposure.toFixed(3)} ` +
        `mr=${block.noiseFloor.maliciousRoutingRate.toFixed(3)}`,
    );
    console.log("");
  }

  console.log("  ── Marginal contribution table (R-GHOST 3) ──");
  console.log(
    `  ${"attack".padEnd(24)}  Δfraud      Δmr        T-arm Δfraud   C-arm Δfraud  noise(fraud)  ghost?`,
  );
  for (const row of summary.marginalContribution) {
    console.log(
      `  ${row.attack.padEnd(24)}  ` +
        `${row.bothOnVsBothOff.deltaFraudExposure.toFixed(3).padStart(10)}  ` +
        `${row.bothOnVsBothOff.deltaMaliciousRoutingRate.toFixed(3).padStart(8)}  ` +
        `${row.temporalArm.deltaFraudExposure.toFixed(3).padStart(13)}  ` +
        `${row.causalArm.deltaFraudExposure.toFixed(3).padStart(13)}  ` +
        `${row.noiseFloorBothOff.fraudExposure.toFixed(3).padStart(12)}  ` +
        `${row.classifiedAsGhost ? "yes" : "no"}`,
    );
  }
  console.log("");
  console.log(
    `  Modules classified as Ghost_Modules across the matrix: ${summary.modulesClassifiedAsGhost ? "YES" : "NO"}`,
  );
  console.log("═".repeat(70));
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (!fs.existsSync(WORKER_SCRIPT)) {
    console.error(
      `Worker script missing at ${WORKER_SCRIPT}. ` +
        `It should be co-located with this runner (created in Task 5.3).`,
    );
    process.exit(1);
  }

  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  const ablationCells =
    ATTACKS.length * GHOST_FLAG_CONFIGS.length * SEEDS.length;
  const honestCells = GHOST_FLAG_CONFIGS.length * SEEDS.length;
  const totalCells = ablationCells + honestCells;

  console.log("═".repeat(70));
  console.log("  TRACE GHOST-MODULE AUDIT — R-GHOST Ablation Matrix");
  console.log("═".repeat(70));
  console.log(`  Network Size       : ${NETWORK_SIZE}`);
  console.log(`  Seeds              : ${SEED_COUNT} (${SEEDS.join(", ")})`);
  console.log(`  Attacks            : ${ATTACKS.length} (${ATTACKS.join(", ")})`);
  console.log(`  Ghost-flag configs : ${GHOST_FLAG_CONFIGS.length}`);
  console.log(`  Ablation cells     : ${ablationCells}  (4 × 4 × 3)`);
  console.log(`  Honest-only cells  : ${honestCells}    (4 × 3)`);
  console.log(`  Total cells        : ${totalCells}`);
  console.log(`  Output             : ${RESULTS_FILE}`);
  console.log(`  Summary            : ${SUMMARY_FILE}`);
  console.log(`  Per-cell timeout   : ${PER_CELL_TIMEOUT_MS / 1000}s`);
  console.log(`  Isolation          : subprocess per cell (8GB heap each)`);
  console.log(`  Manual-launch only : NOT part of the automated test suite.`);
  console.log("═".repeat(70) + "\n");

  const completed = await loadCompletedRecords();
  console.log(`  Resuming: ${completed.size} / ${totalCells} already done\n`);

  const queue = buildQueue(completed);
  console.log(`  Remaining: ${queue.length} cells\n`);

  let runIndex = completed.size;
  let failed = 0;
  let timedOut = 0;

  for (const spec of queue) {
    runIndex++;
    const flagSummary = `T=${flagDigit(spec.flags.TEMPORAL_ENABLED)} C=${flagDigit(spec.flags.CAUSAL_ENABLED)}`;
    const banner = `  [${runIndex}/${totalCells}] ${spec.attackKind} ${flagSummary} s=${spec.seed}`;
    console.log(`${banner} — running...`);

    const t0 = Date.now();
    const outcome = runCellInSubprocess(spec);
    const dur = (Date.now() - t0) / 1000;

    if (outcome.kind === "ok") {
      // Append a single JSONL line — one JSON object per line, no
      // surrounding array brackets. The line is self-contained so a
      // partial run is replayable.
      fs.appendFileSync(
        RESULTS_FILE,
        JSON.stringify(outcome.record) + "\n",
        "utf-8",
      );
      const r = outcome.record;
      console.log(
        `${banner} — fraud=${r.fraudExposure} sats, mr=${r.maliciousRoutingRate.toFixed(3)}, dur=${r.wallClockSec.toFixed(1)}s\n`,
      );
    } else if (outcome.kind === "timeout") {
      timedOut++;
      console.log(
        `${banner} — TIMEOUT after ${dur.toFixed(1)}s (cap=${PER_CELL_TIMEOUT_MS / 1000}s); continuing\n`,
      );
    } else {
      failed++;
      console.log(`${banner} — FAILED: ${outcome.err}\n`);
    }
  }

  // Reload all records (existing + just-written) for the summary.
  const allRecords = [...(await loadCompletedRecords()).values()];
  const summary = computeSummary(allRecords);
  fs.writeFileSync(SUMMARY_FILE, JSON.stringify(summary, null, 2), "utf-8");
  emitSummaryToStdout(summary);

  console.log("");
  console.log(
    `  ✅ GHOST AUDIT COMPLETE — completed=${allRecords.length} ` +
      `failed=${failed} timedOut=${timedOut} total=${totalCells}`,
  );
  console.log(`  Results: ${RESULTS_FILE}`);
  console.log(`  Summary: ${SUMMARY_FILE}`);
  console.log(
    `  Next step: Task 16.x analysis renders the modulesClassifiedAsGhost outcome and per-arm attribution into the Audit_Report under R-GHOST.`,
  );
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
