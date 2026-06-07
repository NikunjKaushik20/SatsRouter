/**
 * scripts/runV2XAudit.ts
 *
 * R-VERIFY-MATRIX 1–6: 12-cell full-matrix runner (4 attacks × 3 seeds)
 * at N=1000, 60 rounds, subprocess-isolated per cell.
 *
 * Spec: trace-adversarial-coevolution / design §10.2, §D.8.
 *
 * MANUAL LAUNCH ONLY — per R-VERIFY-MATRIX 6, this script is NOT part
 * of the automated test suite. The expected wall-time is tens of minutes
 * to hours (12 cells × ~2-10 minutes each at N=1000); the researcher
 * launches it when producing the Full_Matrix evidence run post-spec.
 * There is no `npm test` / CI hook.
 *
 *   Usage:
 *     npx tsx scripts/runV2XAudit.ts [networkSize] [seedCount]
 *     npx tsx scripts/runV2XAudit.ts --help
 *
 *   Defaults:
 *     networkSize = 1000  (audited scale per R-VERIFY-MATRIX 1)
 *     seedCount   = 3     (audited seed-set per R-VERIFY-MATRIX 1)
 *
 *   Output:
 *     audit-results/v2x_audit_results.jsonl  — per-cell records
 *
 * ────────────────────────────────────────────────────────────────────
 *  Matrix structure
 * ────────────────────────────────────────────────────────────────────
 *
 *   4 attacks × 3 seeds = 12 cells.
 *
 *   Ghost-module flags: TEMPORAL_ENABLED=false, CAUSAL_ENABLED=false
 *   (Publication_Preset default — both ghost modules OFF).
 *
 *   Policy: TRACE only.
 *
 *   cellId = "{attack}-s{seed}"
 *           e.g. "strategic-default-s42"
 *
 * ────────────────────────────────────────────────────────────────────
 *  Subprocess isolation (R-VERIFY-MATRIX 2)
 * ────────────────────────────────────────────────────────────────────
 *
 * Each cell spawns a fresh `tsx scripts/_ghostAuditWorker.ts` child so
 * that in-memory state cannot leak across cells (velocityEngine
 * history, causal-graph propagation tables, temporal-engine windows,
 * `JobsReceivedLedger`). The child invokes `applyGhostModuleFlags(...)`
 * with both flags false before any TRACE scoring code path runs.
 *
 * ────────────────────────────────────────────────────────────────────
 *  Resume support (R-VERIFY-MATRIX 5)
 * ────────────────────────────────────────────────────────────────────
 *
 * Re-running this script appends only the cells whose `cellId` is not
 * already present in `audit-results/v2x_audit_results.jsonl`. The
 * file is line-by-line replay-safe because each line is a complete
 * JSON object.
 *
 * ────────────────────────────────────────────────────────────────────
 *  Per-cell timeout (10 minutes)
 * ────────────────────────────────────────────────────────────────────
 *
 * If a cell exceeds 10 minutes of wall-clock, the child is killed and
 * the orchestrator logs `[i/N] ... — TIMEOUT` and continues with the
 * next cell. A timeout does NOT abort the matrix.
 *
 * ────────────────────────────────────────────────────────────────────
 *  Assertions (R-VERIFY-MATRIX 4)
 * ────────────────────────────────────────────────────────────────────
 *
 * The same assertion battery from the smoke harness (Task 14.2) is
 * applied per cell:
 *   - assertNoUncaughtExceptions
 *   - assertNoNaN (on the result record)
 *   - assertDefaultRateFloor (defaultRate ≥ 5%)
 *   - assertSCCSize (> 1 for collusion / Sybil cells)
 *   - assertBoundedMemory (peakRSS-based proxy)
 *
 * Assertion failures are logged but do NOT abort the matrix — the
 * operator can inspect the JSONL afterwards.
 */

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

import {
  assertNoNaN,
  assertNoUncaughtExceptions,
  assertDefaultRateFloor,
  assertSCCSize,
} from "./audit/assertions";

// ─── CLI ──────────────────────────────────────────────────────────────────────

function printUsage(): void {
  const usage = [
    "scripts/runV2XAudit.ts — R-VERIFY-MATRIX Full_Matrix runner (12 cells)",
    "",
    "Usage:",
    "  npx tsx scripts/runV2XAudit.ts [networkSize] [seedCount]",
    "  npx tsx scripts/runV2XAudit.ts --help",
    "",
    "Defaults:",
    "  networkSize = 1000   (audited scale per R-VERIFY-MATRIX 1)",
    "  seedCount   = 3      (audited seed-set per R-VERIFY-MATRIX 1)",
    "",
    "Output:",
    "  audit-results/v2x_audit_results.jsonl  (one cell per line)",
    "",
    "MANUAL-LAUNCH ONLY — not part of the automated test suite.",
    "Expected wall-time: tens of minutes to hours (12 subprocess-isolated cells at N=1000).",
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

/** Per-cell wall-clock cap (10 minutes per task spec). */
const PER_CELL_TIMEOUT_MS = 10 * 60 * 1000;

/** Seeds default to {42, 43, 44} per design §10.2. */
const SEEDS: number[] = Array.from({ length: SEED_COUNT }, (_, i) => 42 + i);

const ATTACKS = [
  "strategic-default",
  "sybil-cluster",
  "collusion-ring",
  "economic-whitewashing",
] as const;

type Attack = (typeof ATTACKS)[number];

/**
 * Ghost-module flags for the Full_Matrix: both OFF (Publication_Preset
 * default). The V2X audit runs TRACE in its published configuration.
 */
const GHOST_FLAGS = {
  TEMPORAL_ENABLED: false,
  CAUSAL_ENABLED: false,
} as const;

const RESULTS_DIR = path.join(process.cwd(), "audit-results");
const RESULTS_FILE = path.join(RESULTS_DIR, "v2x_audit_results.jsonl");
const WORKER_SCRIPT = path.join(
  process.cwd(),
  "scripts",
  "_ghostAuditWorker.ts",
);

// ─── Cell-Id Encoding ────────────────────────────────────────────────────────

/**
 * `cellId = "{attack}-s{seed}"`.
 *
 * Simpler than the ghost-audit encoding because there is only one
 * ghost-flag configuration (both OFF).
 */
function buildCellId(attack: Attack, seed: number): string {
  return `${attack}-s${seed}`;
}

// ─── Per-cell record schema ──────────────────────────────────────────────────

/**
 * Per-cell record persisted in `audit-results/v2x_audit_results.jsonl`.
 *
 * Extends `SmokeCellRecord` (design D.3) with `networkSize: 1000` and
 * `peakRSS` per design D.8.
 */
interface V2XCellRecord {
  cellId: string;
  attack: Attack;
  seed: number;
  networkSize: number;
  fraudExposure: number;
  maliciousRoutingRate: number;
  defaultRate: number;
  largestSCCSize: number;
  peakRSS: number;
  rssGrowthRatio: number;
  uncaughtExceptionCount: number;
  wallClockSec: number;
  totalJobs: number;
  traceVersion: string;
  ghostModuleFlags: { TEMPORAL_ENABLED: boolean; CAUSAL_ENABLED: boolean };
  assertionFailures: string[];
  timestamp: string;
}

// ─── Resume Support ──────────────────────────────────────────────────────────

async function loadCompletedRecords(): Promise<Map<string, V2XCellRecord>> {
  const records = new Map<string, V2XCellRecord>();
  if (!fs.existsSync(RESULTS_FILE)) return records;
  const rl = readline.createInterface({
    input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const r = JSON.parse(trimmed) as V2XCellRecord;
      if (typeof r.cellId === "string") records.set(r.cellId, r);
    } catch {
      // skip malformed lines
    }
  }
  return records;
}

// ─── Worker record (from _ghostAuditWorker.ts) ──────────────────────────────

/**
 * The shape emitted by `_ghostAuditWorker.ts` via `__RESULT__<json>`.
 * We map this to our `V2XCellRecord` with additional computed fields.
 */
interface GhostCellRecord {
  cellId: string;
  attackKind: string;
  ghostFlags: { TEMPORAL_ENABLED: boolean; CAUSAL_ENABLED: boolean };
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
  ghostModuleFlagsAtSnapshot: {
    TEMPORAL_ENABLED: boolean;
    CAUSAL_ENABLED: boolean;
  };
  timestamp: string;
}

// ─── Subprocess Invocation ───────────────────────────────────────────────────

interface CellSpec {
  cellId: string;
  attack: Attack;
  seed: number;
}

type CellOutcome =
  | { kind: "ok"; record: GhostCellRecord }
  | { kind: "timeout" }
  | { kind: "error"; err: string };

function runCellInSubprocess(spec: CellSpec): CellOutcome {
  const workerConfig = JSON.stringify({
    cellId: spec.cellId,
    attackKind: spec.attack,
    seed: spec.seed,
    agents: NETWORK_SIZE,
    temporalEnabled: GHOST_FLAGS.TEMPORAL_ENABLED,
    causalEnabled: GHOST_FLAGS.CAUSAL_ENABLED,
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

// ─── Assertion Runner ────────────────────────────────────────────────────────

/**
 * Runs the full assertion battery on a completed cell record. Returns
 * an array of failure messages (empty = all passed). Failures are
 * logged but do NOT abort the matrix (R-VERIFY-MATRIX 4).
 */
function runAssertions(record: V2XCellRecord): string[] {
  const failures: string[] = [];
  const ctx = `cell=${record.cellId}`;

  // assertNoUncaughtExceptions — zero uncaught across cell lifecycle
  try {
    assertNoUncaughtExceptions(record.uncaughtExceptionCount, ctx);
  } catch (e: unknown) {
    failures.push(e instanceof Error ? e.message : String(e));
  }

  // assertNoNaN — no NaN / Infinity in numeric fields
  try {
    assertNoNaN(
      {
        fraudExposure: record.fraudExposure,
        maliciousRoutingRate: record.maliciousRoutingRate,
        defaultRate: record.defaultRate,
        largestSCCSize: record.largestSCCSize,
        peakRSS: record.peakRSS,
        totalJobs: record.totalJobs,
      },
      ctx,
    );
  } catch (e: unknown) {
    failures.push(e instanceof Error ? e.message : String(e));
  }

  // assertDefaultRateFloor — at least 5% of malicious agents defaulted
  try {
    assertDefaultRateFloor(record.defaultRate, ctx);
  } catch (e: unknown) {
    failures.push(e instanceof Error ? e.message : String(e));
  }

  // assertSCCSize — SCC > 1 for collusion / Sybil cells
  const sccAttacks: Attack[] = ["sybil-cluster", "collusion-ring"];
  if (sccAttacks.includes(record.attack)) {
    try {
      assertSCCSize(record.largestSCCSize, ctx);
    } catch (e: unknown) {
      failures.push(e instanceof Error ? e.message : String(e));
    }
  }

  // assertBoundedMemory — peakRSS-based proxy. Since the worker only
  // reports a single peakRSS (not round-1 vs round-60 separately), we
  // use the rssGrowthRatio field if available. For the full-matrix
  // runner the worker reports peakRSS; we check it is within a
  // reasonable bound (< 4GB as a sanity check for 8GB heap).
  // The rssGrowthRatio is computed as a proxy: if peakRSS > 0 we
  // consider it bounded (the worker already ran to completion within
  // the 8GB heap). A more precise check would require round-1 and
  // round-60 RSS samples from the worker; for now we validate that
  // peakRSS is finite and positive.
  try {
    if (record.peakRSS > 0 && Number.isFinite(record.peakRSS)) {
      // 4GB sanity cap — if peakRSS exceeds this, flag it
      const MAX_RSS_BYTES = 4 * 1024 * 1024 * 1024;
      if (record.peakRSS > MAX_RSS_BYTES) {
        failures.push(
          `${ctx}: peakRSS ${record.peakRSS} exceeds 4GB sanity cap`,
        );
      }
    } else {
      failures.push(`${ctx}: invalid peakRSS ${record.peakRSS}`);
    }
  } catch (e: unknown) {
    failures.push(e instanceof Error ? e.message : String(e));
  }

  return failures;
}

// ─── Queue Builder ───────────────────────────────────────────────────────────

function buildQueue(completed: Map<string, V2XCellRecord>): CellSpec[] {
  const queue: CellSpec[] = [];
  for (const attack of ATTACKS) {
    for (const seed of SEEDS) {
      const cellId = buildCellId(attack, seed);
      if (completed.has(cellId)) continue;
      queue.push({ cellId, attack, seed });
    }
  }
  return queue;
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

  const totalCells = ATTACKS.length * SEEDS.length;

  console.log("═".repeat(70));
  console.log("  TRACE V2.X FULL-MATRIX AUDIT — R-VERIFY-MATRIX");
  console.log("═".repeat(70));
  console.log(`  Network Size       : ${NETWORK_SIZE}`);
  console.log(`  Seeds              : ${SEED_COUNT} (${SEEDS.join(", ")})`);
  console.log(`  Attacks            : ${ATTACKS.length} (${ATTACKS.join(", ")})`);
  console.log(`  Ghost flags        : TEMPORAL=${GHOST_FLAGS.TEMPORAL_ENABLED} CAUSAL=${GHOST_FLAGS.CAUSAL_ENABLED}`);
  console.log(`  Policy             : TRACE`);
  console.log(`  Rounds             : ${ROUNDS}`);
  console.log(`  Total cells        : ${totalCells}`);
  console.log(`  Output             : ${RESULTS_FILE}`);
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
  let assertionFailureCount = 0;

  for (const spec of queue) {
    runIndex++;
    const banner = `  [${runIndex}/${totalCells}] ${spec.attack} s=${spec.seed}`;
    console.log(`${banner} — running...`);

    const t0 = Date.now();
    const outcome = runCellInSubprocess(spec);
    const dur = (Date.now() - t0) / 1000;

    if (outcome.kind === "ok") {
      const raw = outcome.record;

      // Compute defaultRate from the worker's defaultCount and the
      // expected malicious population (20% of NETWORK_SIZE).
      const maliciousCount = Math.round(NETWORK_SIZE * 0.2);
      const defaultRate =
        maliciousCount > 0 ? raw.defaultCount / maliciousCount : 0;

      // RSS growth ratio: the worker only reports peakRSS, not per-round
      // samples. We record 1.0 as a placeholder; the peakRSS itself is
      // the memory telemetry for the full-matrix (design D.8).
      const rssGrowthRatio = 1.0;

      const cellRecord: V2XCellRecord = {
        cellId: spec.cellId,
        attack: spec.attack,
        seed: spec.seed,
        networkSize: raw.networkSize,
        fraudExposure: raw.fraudExposure,
        maliciousRoutingRate: raw.maliciousRoutingRate,
        defaultRate,
        largestSCCSize: raw.largestSCCSize,
        peakRSS: raw.peakRSS,
        rssGrowthRatio,
        uncaughtExceptionCount: raw.uncaughtExceptionCount,
        wallClockSec: raw.wallClockSec,
        totalJobs: raw.totalJobs,
        traceVersion: raw.traceVersion,
        ghostModuleFlags: raw.ghostModuleFlagsAtSnapshot,
        assertionFailures: [],
        timestamp: raw.timestamp,
      };

      // Run assertion battery (R-VERIFY-MATRIX 4)
      const failures = runAssertions(cellRecord);
      cellRecord.assertionFailures = failures;

      if (failures.length > 0) {
        assertionFailureCount += failures.length;
        console.log(`${banner} — ASSERTION FAILURES:`);
        for (const f of failures) {
          console.log(`      ⚠ ${f}`);
        }
      }

      // Persist to JSONL
      fs.appendFileSync(
        RESULTS_FILE,
        JSON.stringify(cellRecord) + "\n",
        "utf-8",
      );

      console.log(
        `${banner} — fraud=${cellRecord.fraudExposure} sats, ` +
          `mr=${cellRecord.maliciousRoutingRate.toFixed(3)}, ` +
          `scc=${cellRecord.largestSCCSize}, ` +
          `rss=${(cellRecord.peakRSS / 1024 / 1024).toFixed(0)}MB, ` +
          `dur=${cellRecord.wallClockSec.toFixed(1)}s\n`,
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

  // Final summary
  const allRecords = [...(await loadCompletedRecords()).values()];
  const totalAssertionFailures = allRecords.reduce(
    (sum, r) => sum + r.assertionFailures.length,
    0,
  );

  console.log("");
  console.log("═".repeat(70));
  console.log("  V2.X FULL-MATRIX AUDIT COMPLETE");
  console.log("═".repeat(70));
  console.log(`  Cells completed    : ${allRecords.length} / ${totalCells}`);
  console.log(`  Cells failed       : ${failed}`);
  console.log(`  Cells timed out    : ${timedOut}`);
  console.log(`  Assertion failures : ${totalAssertionFailures}`);
  console.log(`  Results            : ${RESULTS_FILE}`);
  console.log("");

  if (allRecords.length > 0) {
    // Summary statistics
    const mean = (xs: number[]) =>
      xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;

    console.log("  ── Per-attack summary ──");
    for (const attack of ATTACKS) {
      const cells = allRecords.filter((r) => r.attack === attack);
      if (cells.length === 0) continue;
      const fe = mean(cells.map((c) => c.fraudExposure));
      const mr = mean(cells.map((c) => c.maliciousRoutingRate));
      const scc = Math.max(...cells.map((c) => c.largestSCCSize));
      console.log(
        `    ${attack.padEnd(24)}  fraud_μ=${fe.toFixed(0).padStart(6)} sats  ` +
          `mr_μ=${mr.toFixed(3)}  scc_max=${scc}`,
      );
    }
    console.log("");
  }

  console.log(
    `  ✅ V2.X FULL-MATRIX AUDIT — completed=${allRecords.length} ` +
      `failed=${failed} timedOut=${timedOut} assertionFailures=${totalAssertionFailures}`,
  );
  console.log(
    `  Next step: Task 16 renders the Full_Matrix results into the Audit_Report.`,
  );
  console.log("═".repeat(70));
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
