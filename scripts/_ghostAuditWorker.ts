/**
 * Ghost-Audit Worker — runs a single ablation cell in an isolated process.
 *
 * Spec: trace-adversarial-coevolution / design §3.1 (R-GHOST 1).
 * Tasks: 5.3 (orchestrator), 5.2 (call-site bypass it exercises).
 *
 * Invoked by `scripts/runGhostAudit.ts`. Do NOT run directly.
 *
 * Contract:
 *   1. The orchestrator JSON-serialises a {@link GhostWorkerConfig} and
 *      passes it as `argv[2]`.
 *   2. The worker calls `applyGhostModuleFlags({ TEMPORAL_ENABLED,
 *      CAUSAL_ENABLED })` ONCE at startup, BEFORE any TRACE scoring or
 *      engine state is touched. R-GHOST 4 / 6: the per-cell flag must
 *      be installed before the call sites in `computeTraceUtility` and
 *      the engine internals are exercised.
 *   3. The worker wipes the DB and runs the experiment for the cell.
 *   4. The worker emits a single `__RESULT__<json>` line on stdout with
 *      a {@link GhostCellRecord} payload that the parent appends to the
 *      JSONL file `audit-results/ghost_audit_results.jsonl`.
 *
 * Subprocess isolation prevents in-memory state (velocityEngine history,
 * causal-graph propagation tables, temporal-engine windows, attack
 * ledgers) from leaking between cells (R-GHOST 1, R-VERIFY-MATRIX 2).
 *
 * The implementation mirrors `scripts/_ablationWorker.ts` so that the
 * subprocess invocation pattern (worker output protocol, DB cleanup,
 * Prisma teardown) stays consistent across the audit harness.
 *
 * Per-cell schema cite: design §10.5 / D.3 (ghost-audit variant). The
 * fields `traceVersion` and `ghostModuleFlagsAtSnapshot` are taken
 * straight from `snapshotConfig()` so any reproducer can replay the
 * cell with the exact gating in effect (R-VERIFY-INTEGRITY 3).
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import { applyGhostModuleFlags, snapshotConfig } from "../src/lib/trace/config";
import { detectSybilClusters } from "../src/lib/trace/trustGraph";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as path from "node:path";

/**
 * Worker-side configuration for one ablation cell, built by
 * `runGhostAudit.ts::buildQueue`.
 *
 * `attackKind` includes the literal `"honest-only"` for the
 * `Honest_Only_Baseline` cells used to derive `Noise_Floor` per
 * design §3.2 (R-GHOST 2). Honest-only cells run with `attack: "none"`
 * so the malicious population is empty and the inter-seed std reflects
 * honest-only variance for the matching ghost-flag configuration.
 */
export interface GhostWorkerConfig {
  cellId: string;
  attackKind:
    | "strategic-default"
    | "sybil-cluster"
    | "collusion-ring"
    | "economic-whitewashing"
    | "honest-only";
  seed: number;
  agents: number;
  temporalEnabled: boolean;
  causalEnabled: boolean;
  rounds: number;
  jobsPerRound: number;
}

/**
 * Per-cell result record persisted in
 * `audit-results/ghost_audit_results.jsonl`.
 *
 * Schema is locked by `runGhostAudit.ts` and the analysis tools in
 * Task 16.x. Field semantics:
 *
 *   - `fraudExposure`        — sum of failed-malicious job prices (sats).
 *   - `maliciousRoutingRate` — fraction of jobs routed to malicious in [0, 1].
 *   - `defaultCount`         — number of malicious agents with ≥ 1 default.
 *   - `largestSCCSize`       — size of the largest non-trivial directed
 *                              SCC in the trust graph at end-of-run; this
 *                              is a faithful proxy for "SCC size at
 *                              round 10" since edges are persistent and
 *                              non-trivial SCCs that form by round 10
 *                              persist through round 60. Honest-only
 *                              cells typically report `1`.
 *   - `peakRSS`              — peak resident-set-size in bytes
 *                              (`process.resourceUsage().maxRSS` on
 *                              Windows; KB on POSIX, normalised to bytes).
 *   - `uncaughtExceptionCount` — count of `uncaughtException` /
 *                                `unhandledRejection` events during the
 *                                cell.
 *   - `wallClockSec`         — wall-clock cell duration (seconds).
 *   - `traceVersion`         — `snapshotConfig().version` at cell start.
 *   - `ghostModuleFlagsAtSnapshot` — `snapshotConfig().ghostModuleFlags`
 *                              after `applyGhostModuleFlags`. Used by
 *                              `assertSeedReproducibility` to confirm
 *                              the cell ran with the requested gating.
 */
interface GhostCellRecord {
  cellId: string;
  attackKind: GhostWorkerConfig["attackKind"];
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

async function main(): Promise<void> {
  const configArg = process.argv[2];
  if (!configArg) {
    console.error("Missing config arg");
    process.exit(64);
  }
  const wc: GhostWorkerConfig = JSON.parse(configArg);

  // Step 1 — install ghost-module flags BEFORE anything else.
  // R-GHOST 4 / 6: this must happen before any scoring code path runs.
  // Otherwise the engine internals (`TEMPORAL_CONFIG.enabled`,
  // `CAUSAL_CONFIG.enabled`) and the call-site bypasses in
  // `computeTraceUtility` see whatever the previous import-side init
  // left behind.
  applyGhostModuleFlags({
    TEMPORAL_ENABLED: wc.temporalEnabled,
    CAUSAL_ENABLED: wc.causalEnabled,
  });

  // Snapshot the live config AFTER the flag mutation so the JSONL row
  // records the gating that actually applied during the cell.
  const cfgSnapshot = snapshotConfig();
  const traceVersion = cfgSnapshot.version;
  const ghostModuleFlagsAtSnapshot = {
    TEMPORAL_ENABLED: cfgSnapshot.ghostModuleFlags.TEMPORAL_ENABLED,
    CAUSAL_ENABLED: cfgSnapshot.ghostModuleFlags.CAUSAL_ENABLED,
  };

  // Step 2 — DB cleanup. Match `_ablationWorker.ts`.
  const dbPath = path.join(process.cwd(), "dev.db");
  const prisma = new PrismaClient({
    log: [],
    adapter: new PrismaBetterSqlite3({ url: `file:${dbPath}` }),
  });
  try {
    await prisma.routingDecision.deleteMany({});
    await prisma.job.deleteMany({});
    await prisma.trustEdge.deleteMany({});
    await prisma.economicEvent.deleteMany({});
    await prisma.scoreHistory.deleteMany({});
    await prisma.buyer.deleteMany({});
    await prisma.provider.deleteMany({});
  } catch {
    // Tables may not exist on a fresh sqlite — proceed; the experiment
    // runner will create them as needed.
  }
  await prisma.$disconnect();

  // Step 3 — count uncaught exceptions during the cell. R-VERIFY-MATRIX 3
  // requires this telemetry; we surface the same count here so the
  // ghost-audit cells share a uniform schema with the full-matrix runner.
  let uncaughtExceptionCount = 0;
  const onUncaught = () => {
    uncaughtExceptionCount++;
  };
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onUncaught);

  // Step 4 — run the experiment. Honest-only cells use `attack: "none"`
  // and `maliciousRatio: 0`, matching design §3.2's Honest_Only_Baseline.
  const startTime = Date.now();
  const isHonestOnly = wc.attackKind === "honest-only";
  const experimentConfig = {
    ...DEFAULT_CONFIG,
    policy: "TRACE" as const,
    attack: (isHonestOnly ? "none" : wc.attackKind) as typeof DEFAULT_CONFIG.attack,
    agents: wc.agents,
    maliciousRatio: isHonestOnly ? 0 : 0.2,
    seed: wc.seed,
    rounds: wc.rounds,
    jobsPerRound: wc.jobsPerRound,
    numBuyers: 5,
    propagationDelayRounds: 2,
    // No `traceAblation` preset — ghost-audit cells use the named ghost
    // flags (installed via `applyGhostModuleFlags` above), not the
    // legacy preset matrix (`no-graph`, `clean`, etc.).
  };
  await runExperiment(experimentConfig);
  const wallClockSec = (Date.now() - startTime) / 1000;

  // Step 5 — collect per-cell metrics from the DB.
  const prisma2 = new PrismaClient({
    log: [],
    adapter: new PrismaBetterSqlite3({ url: `file:${dbPath}` }),
  });

  const maliciousProviders = await prisma2.provider.findMany({
    where: { isActive: true, name: { contains: "[M]" } },
    select: { id: true, defaultedJobs: true },
  });
  const maliciousIds = new Set(maliciousProviders.map((p) => p.id));

  const jobs = await prisma2.job.findMany({
    where: { buyerId: { startsWith: "experiment-buyer" } },
    select: { providerId: true, status: true, priceSats: true },
  });

  const totalJobs = jobs.length;
  const maliciousJobs = jobs.filter((j) => maliciousIds.has(j.providerId));
  const failedMalicious = maliciousJobs.filter((j) => j.status === "failed");

  const fraudExposure = failedMalicious.reduce((s, j) => s + j.priceSats, 0);
  const maliciousRoutingRate =
    totalJobs > 0 ? maliciousJobs.length / totalJobs : 0;
  const defaultCount = maliciousProviders.filter(
    (p) => p.defaultedJobs > 0,
  ).length;

  // Largest-SCC measurement. `detectSybilClusters` runs an iterative
  // Tarjan SCC over the live trust graph and returns only non-trivial
  // SCCs (size ≥ 2). For honest-only cells the result is typically
  // empty → largestSCCSize = 1. For collusion / Sybil cells with the
  // attack active, this captures the directed-cycle topology that
  // R-ATTACK-BUDGET 5 / R-VERIFY-SMOKE 5 rely on.
  let largestSCCSize = 1;
  try {
    const clusters = await detectSybilClusters();
    for (const c of clusters) {
      if (c.providerIds.length > largestSCCSize) {
        largestSCCSize = c.providerIds.length;
      }
    }
  } catch {
    // Graph routines are total on degenerate inputs (Property P7); a
    // throw here would indicate an unexpected error path. We surface
    // it via the `uncaughtExceptionCount` rather than killing the cell.
    uncaughtExceptionCount++;
  }

  await prisma2.$disconnect();

  // Step 6 — peak-RSS sample. `process.resourceUsage().maxRSS` is in
  // kilobytes on POSIX and bytes on Windows; normalise to bytes by
  // multiplying by 1024 if it appears small. The downstream analysis
  // tool only needs ordering, not absolute units, so this is sufficient.
  const ru = process.resourceUsage();
  const rssRaw = (ru as { maxRSS?: number }).maxRSS ?? process.memoryUsage().rss;
  const peakRSS = rssRaw < 1024 * 1024 ? rssRaw * 1024 : rssRaw;

  process.off("uncaughtException", onUncaught);
  process.off("unhandledRejection", onUncaught);

  const result: GhostCellRecord = {
    cellId: wc.cellId,
    attackKind: wc.attackKind,
    ghostFlags: {
      TEMPORAL_ENABLED: wc.temporalEnabled,
      CAUSAL_ENABLED: wc.causalEnabled,
    },
    seed: wc.seed,
    networkSize: wc.agents,
    fraudExposure,
    maliciousRoutingRate,
    defaultCount,
    largestSCCSize,
    peakRSS,
    uncaughtExceptionCount,
    wallClockSec,
    totalJobs,
    traceVersion,
    ghostModuleFlagsAtSnapshot,
    timestamp: new Date().toISOString(),
  };

  // Output result as last line (parent reads this, matching `_ablationWorker.ts`).
  console.log("__RESULT__" + JSON.stringify(result));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
