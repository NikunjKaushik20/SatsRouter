/**
 * scripts/_traceAblationWorker.ts
 *
 * Subprocess worker for `runTraceAblation.ts`.
 *
 * Mirrors the contract of `_bitcoinOTCWorker.ts` and `_behavioralGTWorker.ts`
 * but configures TRACE with a specific ablation preset (`getAblationConfig`).
 * Used to produce the TRACE component ablation table for the full paper.
 *
 * Contract identical to other workers: read config from JSON file path in
 * argv[2], wipe DB, run one cell, emit `__RESULT__<json>` line, exit.
 *
 * Run config matches the Table 1 contract (synthetic-empty, N=1000, 30%
 * malicious, 60 rounds × 5 jobs/round, 5 buyers, propagationDelayRounds=2,
 * Publication_Preset ghost flags) so ablation numbers are directly comparable
 * to the primary synthetic-empty results.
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

export interface TraceAblationWorkerConfig {
  ablationPreset: TraceAblationPreset;
  attack: string;
  seed: number;
  networkSize: number;
  maliciousRatio: number;
  rounds: number;
  jobsPerRound: number;
  numBuyers: number;
  attackParams?: Record<string, number | string | boolean | number[]>;
  honestFailureRate?: number;
}

async function main(): Promise<void> {
  const configArg = process.argv[2];
  if (!configArg) {
    console.error("Missing config arg (path to JSON config file)");
    process.exit(64);
  }

  const wc: TraceAblationWorkerConfig = JSON.parse(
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
    // tables may not exist yet — proceed
  }
  await prisma.$disconnect();

  const startTime = Date.now();
  await runExperiment({
    ...DEFAULT_CONFIG,
    policy: "TRACE",
    attack: wc.attack as typeof DEFAULT_CONFIG.attack,
    agents: wc.networkSize,
    maliciousRatio: wc.maliciousRatio,
    seed: wc.seed,
    rounds: wc.rounds,
    jobsPerRound: wc.jobsPerRound,
    numBuyers: wc.numBuyers,
    propagationDelayRounds: wc.networkSize >= 100 ? 2 : 1,
    traceAblation: getAblationConfig(wc.ablationPreset),
    ...(wc.attackParams ? { attackParams: wc.attackParams } : {}),
    ...(wc.honestFailureRate != null ? { honestFailureRate: wc.honestFailureRate } : {}),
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
    attack: wc.attack,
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
