/**
 * _smokeMatrixWorker.ts — Subprocess worker for the N=1000 smoke-validation matrix.
 *
 * Invoked by `scripts/runSmokeMatrixN1000.ts`. Do NOT run directly.
 *
 * Contract:
 *   1. The orchestrator JSON-serialises a WorkerConfig and passes it as argv[2].
 *   2. The worker calls `applyGhostModuleFlags({ TEMPORAL_ENABLED: false,
 *      CAUSAL_ENABLED: false })` (Publication_Preset per R-GHOST 4) BEFORE
 *      any TRACE scoring code path runs.
 *   3. The worker wipes the DB and runs the experiment for the cell.
 *   4. The worker emits a single `__RESULT__<json>` line on stdout with
 *      the per-cell telemetry payload.
 *   5. Calls `global.gc?.()` before exit if available (--expose-gc).
 *
 * Subprocess isolation prevents in-memory state (velocityEngine history,
 * causal-graph propagation tables, temporal-engine windows, attack ledgers)
 * from leaking between cells.
 */

import { runExperiment, DEFAULT_CONFIG, getAblationConfig } from "../src/lib/trace/experiments";
import type { TraceAblationConfig, TraceAblationPreset } from "../src/lib/trace/experiments";
import { applyGhostModuleFlags, snapshotConfig } from "../src/lib/trace/config";
import { detectSybilClusters } from "../src/lib/trace/trustGraph";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as path from "node:path";
import * as crypto from "node:crypto";

// ─── Worker Config Interface ──────────────────────────────────────────────────

export interface SmokeMatrixWorkerConfig {
  cellId: string;
  policyLabel: string;
  policy: "TRACE" | "REPUTATION" | "PRICE" | "EIGENTRUST";
  ablation: TraceAblationConfig | null;
  attack: string;
  seed: number;
  networkSize: number;
  rounds: number;
  jobsPerRound: number;
  maliciousRatio: number;
  configHash: string;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const configArg = process.argv[2];
  if (!configArg) {
    console.error("Missing config arg (path to JSON config file)");
    process.exit(64);
  }

  // Read config from file (avoids Windows shell escaping issues with inline JSON)
  const fs = await import("node:fs");
  let configJson: string;
  if (fs.existsSync(configArg)) {
    configJson = fs.readFileSync(configArg, "utf-8");
  } else {
    // Fallback: try parsing as inline JSON (for backward compat)
    configJson = configArg;
  }
  const wc: SmokeMatrixWorkerConfig = JSON.parse(configJson);

  // Step 1 — Install ghost-module flags: Publication_Preset (both OFF).
  // R-GHOST 4: must happen before any scoring code path runs.
  applyGhostModuleFlags({
    TEMPORAL_ENABLED: false,
    CAUSAL_ENABLED: false,
  });

  // Step 2 — DB cleanup (match _ghostAuditWorker.ts pattern).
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
    // Tables may not exist on a fresh sqlite — proceed.
  }
  await prisma.$disconnect();

  // Step 3 — Count uncaught exceptions during the cell.
  let uncaughtExceptionCount = 0;
  const onUncaught = () => { uncaughtExceptionCount++; };
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onUncaught);

  // Step 4 — Capture RSS at round 1 boundary (approximated by pre-experiment).
  const rssRound1 = process.memoryUsage().rss;

  // Step 5 — Run the experiment.
  const startTime = Date.now();
  const experimentConfig = {
    ...DEFAULT_CONFIG,
    policy: wc.policy as typeof DEFAULT_CONFIG.policy,
    attack: wc.attack as typeof DEFAULT_CONFIG.attack,
    agents: wc.networkSize,
    maliciousRatio: wc.maliciousRatio,
    seed: wc.seed,
    rounds: wc.rounds,
    jobsPerRound: wc.jobsPerRound,
    numBuyers: 5,
    propagationDelayRounds: 2,
    traceAblation: wc.ablation ?? undefined,
  };
  await runExperiment(experimentConfig);
  const wallClockSec = (Date.now() - startTime) / 1000;

  // Step 6 — Capture RSS at round 60 boundary (approximated by post-experiment).
  const rssRound60 = process.memoryUsage().rss;
  const rssGrowthRatio = rssRound1 > 0 ? rssRound60 / rssRound1 : 1;

  // Step 7 — Collect per-cell metrics from the DB.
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
  const defaultRate = wc.networkSize > 0
    ? defaultCount / Math.round(wc.networkSize * wc.maliciousRatio)
    : 0;

  // Largest-SCC measurement.
  let largestSCCSize = 1;
  try {
    const clusters = await detectSybilClusters();
    for (const c of clusters) {
      if (c.providerIds.length > largestSCCSize) {
        largestSCCSize = c.providerIds.length;
      }
    }
  } catch {
    uncaughtExceptionCount++;
  }

  await prisma2.$disconnect();

  // Step 8 — Peak-RSS sample.
  const ru = process.resourceUsage();
  const rssRaw = (ru as { maxRSS?: number }).maxRSS ?? process.memoryUsage().rss;
  const peakRSS = rssRaw < 1024 * 1024 ? rssRaw * 1024 : rssRaw;
  const heapUsed = process.memoryUsage().heapUsed;

  process.off("uncaughtException", onUncaught);
  process.off("unhandledRejection", onUncaught);

  // Step 9 — Emit result.
  const result = {
    cellId: wc.cellId,
    policyLabel: wc.policyLabel,
    policy: wc.policy,
    ablation: wc.ablation,
    attack: wc.attack,
    seed: wc.seed,
    networkSize: wc.networkSize,
    rounds: wc.rounds,
    fraudExposure,
    maliciousRoutingRate,
    defaultCount,
    defaultRate,
    largestSCCSize,
    peakRSS,
    heapUsed,
    rssRound1,
    rssRound60,
    rssGrowthRatio,
    uncaughtExceptionCount,
    wallClockSec,
    totalJobs,
    configHash: wc.configHash,
    timestamp: new Date().toISOString(),
  };

  console.log("__RESULT__" + JSON.stringify(result));

  // Step 10 — GC if available (--expose-gc).
  if (typeof global.gc === "function") {
    global.gc();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
