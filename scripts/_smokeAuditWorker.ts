/**
 * Smoke-Audit Worker — runs a single smoke-matrix cell in an isolated process.
 *
 * Spec: trace-adversarial-coevolution / design §10.1 (R-VERIFY-SMOKE).
 * Task: 14.1 (orchestrator: scripts/runSmokeAudit.ts).
 *
 * Invoked by `scripts/runSmokeAudit.ts`. Do NOT run directly.
 *
 * Contract:
 *   1. The orchestrator JSON-serialises a {@link SmokeWorkerConfig} and
 *      passes it as `argv[2]`.
 *   2. The worker wipes the DB, runs the experiment for the cell at
 *      N=100, 60 rounds, and collects per-cell telemetry.
 *   3. The worker emits a single `__RESULT__<json>` line on stdout with
 *      a {@link SmokeCellRecord} payload that the parent appends to
 *      `audit-results/smoke_audit_results.jsonl`.
 *
 * Subprocess isolation prevents in-memory state (velocityEngine history,
 * causal-graph propagation tables, temporal-engine windows, attack
 * ledgers) from leaking between cells (R-VERIFY-SMOKE, R-VERIFY-MATRIX 2).
 *
 * The implementation mirrors `scripts/_ghostAuditWorker.ts` so that the
 * subprocess invocation pattern (worker output protocol, DB cleanup,
 * Prisma teardown) stays consistent across the audit harness.
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import { detectSybilClusters } from "../src/lib/trace/trustGraph";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as path from "node:path";

// ─── Worker Config ────────────────────────────────────────────────────────────

export interface SmokeWorkerConfig {
  attack: "strategic-default" | "sybil-cluster" | "collusion-ring" | "economic-whitewashing";
  seed: number;
  agents: number;
  rounds: number;
  jobsPerRound: number;
}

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

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const configArg = process.argv[2];
  if (!configArg) {
    console.error("Missing config arg");
    process.exit(64);
  }
  const wc: SmokeWorkerConfig = JSON.parse(configArg);

  // Step 1 — DB cleanup. Match `_ghostAuditWorker.ts` / `_ablationWorker.ts`.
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

  // Step 2 — count uncaught exceptions during the cell (R-VERIFY-SMOKE 2).
  let uncaughtExceptionCount = 0;
  const onUncaught = () => {
    uncaughtExceptionCount++;
  };
  process.on("uncaughtException", onUncaught);
  process.on("unhandledRejection", onUncaught);

  // Step 3 — sample RSS at round 1 (before experiment starts, as proxy).
  const rssRound1 = process.memoryUsage().rss;

  // Step 4 — run the experiment.
  const startTime = Date.now();
  const experimentConfig = {
    ...DEFAULT_CONFIG,
    policy: "TRACE" as const,
    attack: wc.attack as typeof DEFAULT_CONFIG.attack,
    agents: wc.agents,
    maliciousRatio: 0.2,
    seed: wc.seed,
    rounds: wc.rounds,
    jobsPerRound: wc.jobsPerRound,
    numBuyers: 5,
    propagationDelayRounds: 2,
  };
  await runExperiment(experimentConfig);
  const durationSec = (Date.now() - startTime) / 1000;

  // Step 5 — sample RSS at round 60 (after experiment completes).
  const rssRound60 = process.memoryUsage().rss;
  const rssGrowthRatio = rssRound1 > 0 ? rssRound60 / rssRound1 : 1;

  // Step 6 — collect per-cell metrics from the DB.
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

  // defaultRate: fraction of malicious agents with ≥1 default (R-VERIFY-SMOKE 4).
  const defaultCount = maliciousProviders.filter(
    (p) => p.defaultedJobs > 0,
  ).length;
  const defaultRate =
    maliciousProviders.length > 0
      ? defaultCount / maliciousProviders.length
      : 0;

  // Largest-SCC measurement (R-VERIFY-SMOKE 5, Property P12).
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

  // Step 7 — peak-RSS sample.
  const ru = process.resourceUsage();
  const rssRaw = (ru as { maxRSS?: number }).maxRSS ?? process.memoryUsage().rss;
  const peakRSS = rssRaw < 1024 * 1024 ? rssRaw * 1024 : rssRaw;

  process.off("uncaughtException", onUncaught);
  process.off("unhandledRejection", onUncaught);

  const result: SmokeCellRecord = {
    attack: wc.attack,
    seed: wc.seed,
    networkSize: wc.agents,
    fraudExposure,
    maliciousRoutingRate,
    defaultRate,
    defaultCount,
    largestSCCSize,
    peakRSS,
    rssRound1,
    rssRound60,
    rssGrowthRatio,
    uncaughtExceptionCount,
    durationSec,
    timestamp: new Date().toISOString(),
  };

  // Output result as last line (parent reads this).
  console.log("__RESULT__" + JSON.stringify(result));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
