/**
 * scripts/_traceNoBanditBehavioralWorker.ts
 *
 * Subprocess worker for `runTraceNoBanditBehavioral.ts`.
 *
 * Hybrid of `_traceAblationWorker.ts` (so it can apply a TRACE ablation
 * preset, here pinned to `no-bandit`) and `_behavioralGTWorker.ts` (so it
 * can run the behavioral game-theoretic adversary, which needs
 * `attackParams: { jobsPerRound }` for the routing-share gate).
 *
 * Why a separate worker
 * ─────────────────────
 * `_traceAblationWorker.ts` does not pass `attackParams` and is wired for
 * synthetic-empty score-based attacks; `_behavioralGTWorker.ts` does pass
 * `attackParams` but does not accept an ablation preset. To test the
 * "exploration is costly under adversaries that reward concentration"
 * hypothesis on the behavioral GT regime, we need both knobs at once.
 * Rather than mutating either existing worker (both are checked-in
 * baselines for already-published numbers), we add a dedicated worker
 * that combines the two contracts.
 *
 * Contract (identical to other workers in this project):
 *   1. Parent serialises a WorkerConfig and passes the JSON file path as argv[2].
 *   2. Worker calls `applyGhostModuleFlags({ TEMPORAL_ENABLED: false,
 *      CAUSAL_ENABLED: false })` BEFORE any TRACE scoring runs.
 *   3. Worker wipes the DB, runs ONE cell, and emits a single
 *      `__RESULT__<json>` line on stdout.
 *   4. Worker exits, freeing all in-process state.
 */

import {
  runExperiment,
  DEFAULT_CONFIG,
  getAblationConfig,
} from "../src/lib/trace/experiments";
import type { TraceAblationPreset } from "../src/lib/trace/experiments";
import { applyGhostModuleFlags } from "../src/lib/trace/config";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as path from "node:path";
import * as fs from "node:fs";

export interface TraceNoBanditBehavioralWorkerConfig {
  ablationPreset: TraceAblationPreset;
  seed: number;
  networkSize: number;
  maliciousRatio: number;
  rounds: number;
  jobsPerRound: number;
  numBuyers: number;
}

async function main(): Promise<void> {
  const configArg = process.argv[2];
  if (!configArg) {
    console.error("Missing config arg (path to JSON config file)");
    process.exit(64);
  }

  const wc: TraceNoBanditBehavioralWorkerConfig = JSON.parse(
    fs.existsSync(configArg) ? fs.readFileSync(configArg, "utf-8") : configArg,
  );

  applyGhostModuleFlags({ TEMPORAL_ENABLED: false, CAUSAL_ENABLED: false });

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
    // tables may not exist on a fresh sqlite — proceed
  }
  await prisma.$disconnect();

  const startTime = Date.now();
  await runExperiment({
    ...DEFAULT_CONFIG,
    policy: "TRACE",
    attack: "game-theoretic-behavioral",
    agents: wc.networkSize,
    maliciousRatio: wc.maliciousRatio,
    seed: wc.seed,
    rounds: wc.rounds,
    jobsPerRound: wc.jobsPerRound,
    numBuyers: wc.numBuyers,
    propagationDelayRounds: wc.networkSize >= 100 ? 2 : 1,
    traceAblation: getAblationConfig(wc.ablationPreset),
    // Behavioral adversary uses jobsPerRound to calibrate its routing-share
    // gate against the fair-share-under-uniform baseline.
    attackParams: { jobsPerRound: wc.jobsPerRound },
  });
  const wallClockSec = (Date.now() - startTime) / 1000;

  const prisma2 = new PrismaClient({
    log: [],
    adapter: new PrismaBetterSqlite3({ url: `file:${dbPath}` }),
  });

  const malicious = await prisma2.provider.findMany({
    where: { isActive: true, name: { contains: "[M]" } },
    select: { id: true },
  });
  const maliciousIds = new Set(malicious.map((p) => p.id));

  const jobs = await prisma2.job.findMany({
    where: { buyerId: { startsWith: "experiment-buyer" } },
    select: { providerId: true, status: true, priceSats: true },
  });

  const totalJobs = jobs.length;
  const malJobs = jobs.filter((j) => maliciousIds.has(j.providerId));
  const honJobs = jobs.filter((j) => !maliciousIds.has(j.providerId));
  const failedMal = malJobs.filter((j) => j.status === "failed");
  const successful = jobs.filter((j) => j.status === "completed");

  const fraudExposure = failedMal.reduce((s, j) => s + j.priceSats, 0);
  const maliciousRoutingRate = totalJobs > 0 ? (malJobs.length / totalJobs) * 100 : 0;
  const honestRoutingRate = totalJobs > 0 ? (honJobs.length / totalJobs) * 100 : 0;
  const successRate = totalJobs > 0 ? successful.length / totalJobs : 1;

  await prisma2.$disconnect();

  const ru = process.resourceUsage();
  const rssRaw = (ru as { maxRSS?: number }).maxRSS ?? process.memoryUsage().rss;
  const peakRSS = rssRaw < 1024 * 1024 ? rssRaw * 1024 : rssRaw;

  const result = {
    networkSize: wc.networkSize,
    policy: "TRACE",
    ablationPreset: wc.ablationPreset,
    variant: `TRACE-${wc.ablationPreset}`,
    attack: "game-theoretic-behavioral",
    seed: wc.seed,
    fraudExposure,
    maliciousRoutingRate,
    honestRoutingRate,
    successRate,
    totalJobs,
    duration: wallClockSec,
    peakRSS,
    timestamp: new Date().toISOString(),
  };

  console.log("__RESULT__" + JSON.stringify(result));

  if (typeof global.gc === "function") global.gc();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
