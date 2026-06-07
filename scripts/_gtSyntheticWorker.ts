/**
 * scripts/_gtSyntheticWorker.ts
 *
 * Subprocess worker for game-theoretic-adversary on synthetic topology
 * (no OTC seed). Invoked by `scripts/runGameTheoreticBaselines.ts`. Do NOT
 * run directly.
 *
 * Mirrors the contract of `scripts/_bitcoinOTCWorker.ts` but skips the
 * realGraphSeedFile parameter, since this worker exercises the synthetic
 * baseline used to anchor the OTC comparison. One subprocess = one cell;
 * after `__RESULT__` is emitted the process exits and its heap is reclaimed
 * by the OS, which is the OOM-proofing the in-process runner lacks.
 */

import {
  runExperiment,
  DEFAULT_CONFIG,
} from "../src/lib/trace/experiments";
import { applyGhostModuleFlags } from "../src/lib/trace/config";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as path from "node:path";
import * as fs from "node:fs";

export interface GTSyntheticWorkerConfig {
  policy: "TRACE" | "REPUTATION" | "PRICE" | "EIGENTRUST";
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

  const wc: GTSyntheticWorkerConfig = JSON.parse(
    fs.existsSync(configArg) ? fs.readFileSync(configArg, "utf-8") : configArg,
  );

  applyGhostModuleFlags({ TEMPORAL_ENABLED: false, CAUSAL_ENABLED: false });

  // DB cleanup.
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

  // Run cell.
  const startTime = Date.now();
  await runExperiment({
    ...DEFAULT_CONFIG,
    policy: wc.policy,
    attack: "game-theoretic-adversary",
    agents: wc.networkSize,
    maliciousRatio: wc.maliciousRatio,
    seed: wc.seed,
    rounds: wc.rounds,
    jobsPerRound: wc.jobsPerRound,
    numBuyers: wc.numBuyers,
    propagationDelayRounds: wc.networkSize >= 100 ? 2 : 1,
  });
  const wallClockSec = (Date.now() - startTime) / 1000;

  // Collect metrics.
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
    policy: wc.policy,
    attack: "game-theoretic-adversary",
    seed: wc.seed,
    thresholdMode: "p75-active",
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
