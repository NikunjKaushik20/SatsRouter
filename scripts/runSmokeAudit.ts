/**
 * scripts/runSmokeAudit.ts
 *
 * R-VERIFY-SMOKE: 12-cell smoke matrix at N=100, 4 attacks × 3 seeds,
 * subprocess-isolated per cell following the pattern of
 * `scripts/runAblationStudy.ts`.
 *
 * Spec: trace-adversarial-coevolution / design §10.1, T.3.
 * Task: 14.1.
 *
 * Each cell spawns a fresh `tsx scripts/_smokeAuditWorker.ts` child so
 * that in-memory state cannot leak across cells (velocityEngine history,
 * causal-graph propagation tables, temporal-engine windows, attack
 * ledgers). The parent orchestrator handles scheduling, JSONL result
 * aggregation, resume support, and assertion evaluation.
 *
 * Usage:
 *   npx tsx scripts/runSmokeAudit.ts
 *
 * Output:
 *   audit-results/smoke_audit_results.jsonl  — per-cell SmokeCellRecord
 *
 * Per-cell assertions (from scripts/audit/assertions.ts):
 *   - assertNoNaN           — no NaN/Infinity in score fields (R-VERIFY-SMOKE 3)
 *   - assertSCCSize         — SCC > 1 for collusion/Sybil cells (R-VERIFY-SMOKE 5)
 *   - assertBoundedMemory   — RSS60 < 2×RSS1 (R-VERIFY-SMOKE 6)
 *   - assertDefaultRateFloor — ≥5% malicious agents defaulted (R-VERIFY-SMOKE 4)
 *
 * Per-cell telemetry:
 *   fraudExposure, maliciousRoutingRate, defaultCount, largestSCCSize,
 *   peakRSS, uncaughtExceptionCount.
 */

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

import {
  assertNoNaN,
  assertSCCSize,
  assertBoundedMemory,
  assertDefaultRateFloor,
} from "./audit/assertions";

// ─── Configuration ────────────────────────────────────────────────────────────

const NETWORK_SIZE = 100;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const SEED_COUNT = 3;
const SEEDS: number[] = Array.from({ length: SEED_COUNT }, (_, i) => 42 + i);

const ATTACKS = [
  "strategic-default",
  "sybil-cluster",
  "collusion-ring",
  "economic-whitewashing",
] as const;

type Attack = (typeof ATTACKS)[number];

/** Per-cell wall-clock cap. Smoke cells at N=100 should finish quickly. */
const PER_CELL_TIMEOUT_MS = 5 * 60 * 1000;

const RESULTS_DIR = path.join(process.cwd(), "audit-results");
const RESULTS_FILE = path.join(RESULTS_DIR, "smoke_audit_results.jsonl");
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_smokeAuditWorker.ts");

// ─── SmokeCellRecord (design D.3) ────────────────────────────────────────────

interface SmokeCellRecord {
  attack: string;
  seed: number;
  networkSize: number;
  fraudExposure: number;
  maliciousRoutingRate: number;
  defaultRate: number;
  defaultCount: number;
  largestSCCSize: number;
  peakRSS: number;
  rssRound1: number;
  rssRound60: number;
  rssGrowthRatio: number;
  uncaughtExceptionCount: number;
  durationSec: number;
  timestamp: string;
}

// ─── Resume Support ──────────────────────────────────────────────────────────

function buildCellKey(attack: string, seed: number): string {
  return `${attack}|${seed}`;
}

async function loadCompletedKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return keys;
  const rl = readline.createInterface({
    input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const r = JSON.parse(trimmed) as Pick<SmokeCellRecord, "attack" | "seed">;
      keys.add(buildCellKey(r.attack, r.seed));
    } catch {
      // skip malformed lines
    }
  }
  return keys;
}

// ─── Cell Spec ────────────────────────────────────────────────────────────────

interface CellSpec {
  attack: Attack;
  seed: number;
}

// ─── Subprocess Invocation ───────────────────────────────────────────────────

type CellOutcome =
  | { kind: "ok"; record: SmokeCellRecord }
  | { kind: "timeout" }
  | { kind: "error"; err: string };

function runCellInSubprocess(spec: CellSpec): CellOutcome {
  const workerConfig = JSON.stringify({
    attack: spec.attack,
    seed: spec.seed,
    agents: NETWORK_SIZE,
    rounds: ROUNDS,
    jobsPerRound: JOBS_PER_ROUND,
  });

  try {
    const output = execSync(
      `npx tsx scripts/_smokeAuditWorker.ts "${workerConfig.replace(/"/g, '\\"')}"`,
      {
        cwd: process.cwd(),
        encoding: "utf-8",
        maxBuffer: 50 * 1024 * 1024,
        timeout: PER_CELL_TIMEOUT_MS,
        env: {
          ...process.env,
          NODE_OPTIONS: "--max-old-space-size=4096",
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
    ) as SmokeCellRecord;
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

// ─── Assertion Evaluation ────────────────────────────────────────────────────

interface AssertionResult {
  name: string;
  passed: boolean;
  error?: string;
}

/**
 * Run the assertion battery on a completed cell record.
 * Returns an array of assertion results (pass/fail per assertion).
 */
function evaluateAssertions(record: SmokeCellRecord): AssertionResult[] {
  const ctx = `cell=${record.attack} seed=${record.seed}`;
  const results: AssertionResult[] = [];

  // assertNoNaN — no NaN/Infinity in the record's numeric fields (R-VERIFY-SMOKE 3)
  try {
    assertNoNaN(record, ctx);
    results.push({ name: "assertNoNaN", passed: true });
  } catch (e) {
    results.push({ name: "assertNoNaN", passed: false, error: (e as Error).message });
  }

  // assertDefaultRateFloor — ≥5% malicious agents defaulted (R-VERIFY-SMOKE 4)
  try {
    assertDefaultRateFloor(record.defaultRate, ctx);
    results.push({ name: "assertDefaultRateFloor", passed: true });
  } catch (e) {
    results.push({ name: "assertDefaultRateFloor", passed: false, error: (e as Error).message });
  }

  // assertSCCSize — SCC > 1 for collusion/Sybil cells at round ≥ 10 (R-VERIFY-SMOKE 5)
  const sccAttacks: string[] = ["collusion-ring", "sybil-cluster"];
  if (sccAttacks.includes(record.attack)) {
    try {
      assertSCCSize(record.largestSCCSize, ctx);
      results.push({ name: "assertSCCSize", passed: true });
    } catch (e) {
      results.push({ name: "assertSCCSize", passed: false, error: (e as Error).message });
    }
  }

  // assertBoundedMemory — RSS60 < 2×RSS1 (R-VERIFY-SMOKE 6)
  try {
    assertBoundedMemory(record.rssRound1, record.rssRound60, ctx);
    results.push({ name: "assertBoundedMemory", passed: true });
  } catch (e) {
    results.push({ name: "assertBoundedMemory", passed: false, error: (e as Error).message });
  }

  return results;
}

// ─── Queue Builder ───────────────────────────────────────────────────────────

function buildQueue(completed: Set<string>): CellSpec[] {
  const queue: CellSpec[] = [];
  for (const attack of ATTACKS) {
    for (const seed of SEEDS) {
      const key = buildCellKey(attack, seed);
      if (completed.has(key)) continue;
      queue.push({ attack, seed });
    }
  }
  return queue;
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (!fs.existsSync(WORKER_SCRIPT)) {
    console.error(
      `Worker script missing at ${WORKER_SCRIPT}. ` +
        `It should be co-located with this runner (scripts/_smokeAuditWorker.ts).`,
    );
    process.exit(1);
  }

  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  const totalCells = ATTACKS.length * SEEDS.length;

  console.log("═".repeat(70));
  console.log("  TRACE SMOKE AUDIT — R-VERIFY-SMOKE 12-Cell Matrix");
  console.log("═".repeat(70));
  console.log(`  Network Size       : ${NETWORK_SIZE}`);
  console.log(`  Rounds             : ${ROUNDS}`);
  console.log(`  Seeds              : ${SEED_COUNT} (${SEEDS.join(", ")})`);
  console.log(`  Attacks            : ${ATTACKS.length} (${ATTACKS.join(", ")})`);
  console.log(`  Total cells        : ${totalCells}`);
  console.log(`  Output             : ${RESULTS_FILE}`);
  console.log(`  Per-cell timeout   : ${PER_CELL_TIMEOUT_MS / 1000}s`);
  console.log(`  Isolation          : subprocess per cell`);
  console.log("═".repeat(70) + "\n");

  const completedKeys = await loadCompletedKeys();
  console.log(`  Resuming: ${completedKeys.size} / ${totalCells} already done\n`);

  const queue = buildQueue(completedKeys);
  console.log(`  Remaining: ${queue.length} cells\n`);

  let runIndex = completedKeys.size;
  let passed = 0;
  let failed = 0;
  let timedOut = 0;
  const assertionFailures: Array<{ cell: string; assertions: AssertionResult[] }> = [];

  for (const spec of queue) {
    runIndex++;
    const banner = `  [${runIndex}/${totalCells}] ${spec.attack} seed=${spec.seed}`;
    console.log(`${banner} — running...`);

    const t0 = Date.now();
    const outcome = runCellInSubprocess(spec);
    const dur = (Date.now() - t0) / 1000;

    if (outcome.kind === "ok") {
      const record = outcome.record;

      // Append to JSONL
      fs.appendFileSync(
        RESULTS_FILE,
        JSON.stringify(record) + "\n",
        "utf-8",
      );

      // Run assertion battery
      const assertionResults = evaluateAssertions(record);
      const allPassed = assertionResults.every((a) => a.passed);

      if (allPassed) {
        passed++;
        console.log(
          `${banner} — ✓ ${dur.toFixed(1)}s | fraud=${record.fraudExposure} ` +
            `mr=${(record.maliciousRoutingRate * 100).toFixed(1)}% ` +
            `defaults=${record.defaultCount} scc=${record.largestSCCSize} ` +
            `rss=${record.rssGrowthRatio.toFixed(2)}x ` +
            `exceptions=${record.uncaughtExceptionCount}\n`,
        );
      } else {
        failed++;
        const failedAssertions = assertionResults.filter((a) => !a.passed);
        assertionFailures.push({
          cell: `${spec.attack} seed=${spec.seed}`,
          assertions: failedAssertions,
        });
        console.log(
          `${banner} — ✗ ASSERTIONS FAILED (${failedAssertions.length}):`,
        );
        for (const a of failedAssertions) {
          console.log(`      ${a.name}: ${a.error}`);
        }
        console.log("");
      }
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

  // ─── Summary ────────────────────────────────────────────────────────────────

  console.log("\n" + "═".repeat(70));
  console.log("  SMOKE AUDIT SUMMARY");
  console.log("═".repeat(70));
  console.log(`  Total cells    : ${totalCells}`);
  console.log(`  Passed         : ${passed + completedKeys.size}`);
  console.log(`  Failed         : ${failed}`);
  console.log(`  Timed out      : ${timedOut}`);
  console.log(`  Results        : ${RESULTS_FILE}`);

  if (assertionFailures.length > 0) {
    console.log("\n  ── Assertion Failures ──");
    for (const f of assertionFailures) {
      console.log(`  Cell: ${f.cell}`);
      for (const a of f.assertions) {
        console.log(`    ${a.name}: ${a.error}`);
      }
    }
  }

  console.log("═".repeat(70) + "\n");

  if (failed > 0 || timedOut > 0) {
    console.log(
      `  ⚠  ${failed + timedOut} cell(s) did not pass. ` +
        `Review the JSONL output and assertion failures above.`,
    );
    process.exit(1);
  }

  console.log("  ✅ All smoke-audit cells passed.");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
