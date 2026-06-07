/**
 * scripts/_partitionedViewWorker.ts
 *
 * Simulates partitioned-view (multi-buyer, local-evidence) routing.
 *
 * Instead of one global router seeing all outcomes, this worker runs
 * 5 independent "buyer sessions" sequentially. Each buyer:
 *   - Routes its own jobs (60 rounds × 1 job/round = 60 jobs per buyer)
 *   - Only its own job outcomes update the provider's DB stats
 *   - Between buyer sessions, provider stats are RESET to the pre-session state
 *   - Graph signals (trust edges, PPR) remain shared (realistic: edges are public)
 *
 * This models a decentralized system where each buyer maintains a local view
 * of provider reliability based only on its own interactions.
 *
 * The total job count matches the single-orchestrator contract:
 *   5 buyers × 60 jobs = 300 total jobs (same as 60 rounds × 5 jobs/round)
 *
 * Metrics are aggregated across all 5 buyer sessions.
 *
 * Contract: read config from argv[2], wipe DB, run, emit __RESULT__<json>.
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

export interface PartitionedViewWorkerConfig {
  policy: "TRACE" | "REPUTATION" | "PRICE" | "EIGENTRUST";
  ablationPreset?: TraceAblationPreset;
  attack: string;
  seed: number;
  networkSize: number;
  maliciousRatio: number;
  numBuyerSessions: number; // typically 5
  roundsPerSession: number; // typically 60
  jobsPerRound: number;     // typically 1 (so each buyer gets 60 jobs)
}

async function main(): Promise<void> {
  const configArg = process.argv[2];
  if (!configArg) { console.error("Missing config arg"); process.exit(64); }

  const wc: PartitionedViewWorkerConfig = JSON.parse(
    fs.existsSync(configArg) ? fs.readFileSync(configArg, "utf-8") : configArg,
  );

  applyGhostModuleFlags({ TEMPORAL_ENABLED: false, CAUSAL_ENABLED: false });

  const dbPath = path.join(process.cwd(), "dev.db");

  // Run each buyer session independently. Between sessions, we reset
  // provider job stats but keep the trust graph (edges are public).
  // Each session uses a different sub-seed for RNG isolation.
  let totalFraud = 0;
  let totalMalJobs = 0;
  let totalHonJobs = 0;
  let totalJobs = 0;
  let totalSuccessful = 0;

  const startTime = Date.now();

  for (let session = 0; session < wc.numBuyerSessions; session++) {
    // Wipe job-level state but keep providers and trust edges
    const prisma = new PrismaClient({
      log: [],
      adapter: new PrismaBetterSqlite3({ url: `file:${dbPath}` }),
    });

    if (session === 0) {
      // First session: full wipe
      await prisma.routingDecision.deleteMany({});
      await prisma.job.deleteMany({});
      await prisma.trustEdge.deleteMany({});
      await prisma.economicEvent.deleteMany({});
      await prisma.scoreHistory.deleteMany({});
      await prisma.buyer.deleteMany({});
      await prisma.provider.deleteMany({});
    } else {
      // Subsequent sessions: reset job outcomes but keep providers + edges
      await prisma.routingDecision.deleteMany({});
      await prisma.job.deleteMany({});
      await prisma.economicEvent.deleteMany({});
      await prisma.scoreHistory.deleteMany({});
      // Reset provider stats to simulate local view
      await prisma.provider.updateMany({
        data: {
          successfulJobs: 0,
          failedJobs: 0,
          totalJobs: 0,
          defaultProbability: 0.05,
          reputationScore: 5.0,
        },
      });
    }
    await prisma.$disconnect();

    // Run one session with a unique sub-seed
    const sessionSeed = wc.seed * 100 + session;
    const traceAblation = wc.ablationPreset ? getAblationConfig(wc.ablationPreset) : undefined;

    await runExperiment({
      ...DEFAULT_CONFIG,
      policy: wc.policy,
      attack: wc.attack as typeof DEFAULT_CONFIG.attack,
      agents: wc.networkSize,
      maliciousRatio: wc.maliciousRatio,
      seed: sessionSeed,
      rounds: wc.roundsPerSession,
      jobsPerRound: wc.jobsPerRound,
      numBuyers: 1, // Each session is ONE buyer
      propagationDelayRounds: wc.networkSize >= 100 ? 2 : 1,
      ...(traceAblation ? { traceAblation } : {}),
    });

    // Collect metrics for this session
    const prisma2 = new PrismaClient({
      log: [],
      adapter: new PrismaBetterSqlite3({ url: `file:${dbPath}` }),
    });

    const malicious = await prisma2.provider.findMany({
      where: { isActive: true, name: { contains: "[M]" } },
      select: { id: true },
    });
    const maliciousIds = new Set(malicious.map(p => p.id));

    const jobs = await prisma2.job.findMany({
      where: { buyerId: { startsWith: "experiment-buyer" } },
      select: { providerId: true, status: true, priceSats: true },
    });

    const malJobs = jobs.filter(j => maliciousIds.has(j.providerId));
    const honJobs = jobs.filter(j => !maliciousIds.has(j.providerId));
    const failedMal = malJobs.filter(j => j.status === "failed");
    const successful = jobs.filter(j => j.status === "completed");

    totalFraud += failedMal.reduce((s, j) => s + j.priceSats, 0);
    totalMalJobs += malJobs.length;
    totalHonJobs += honJobs.length;
    totalJobs += jobs.length;
    totalSuccessful += successful.length;

    await prisma2.$disconnect();
  }

  const wallClockSec = (Date.now() - startTime) / 1000;

  const result = {
    networkSize: wc.networkSize,
    policy: wc.policy,
    ablationPreset: wc.ablationPreset ?? "full",
    attack: wc.attack,
    seed: wc.seed,
    partitionedView: true,
    numBuyerSessions: wc.numBuyerSessions,
    fraudExposure: totalFraud,
    maliciousRoutingRate: totalJobs > 0 ? (totalMalJobs / totalJobs) * 100 : 0,
    honestRoutingRate: totalJobs > 0 ? (totalHonJobs / totalJobs) * 100 : 0,
    successRate: totalJobs > 0 ? totalSuccessful / totalJobs : 1,
    totalJobs,
    duration: wallClockSec,
    timestamp: new Date().toISOString(),
  };

  console.log("__RESULT__" + JSON.stringify(result));
  if (typeof global.gc === "function") global.gc();
}

main().catch(err => { console.error(err); process.exit(1); });
