/**
 * scripts/_traceConcentrationWorker.ts
 *
 * Subprocess worker for `runTraceConcentration.ts`.
 *
 * Captures provider-distribution metrics that the standard ablation worker
 * does NOT capture, so we can answer the reviewer-style question:
 *   "Disabling Thompson sampling reduces fraud, but does it concentrate
 *    routing onto a small set of proven providers and lock newcomers out?"
 *
 * Metrics computed per cell, restricted to honest providers and honest jobs
 * (we already track maliciousRoutingRate elsewhere; the concentration
 * question is about whether honest jobs are spread across honest providers
 * or hoarded by a few):
 *
 *   honestProvidersTotal       : count of honest providers in this run
 *   honestProvidersServed      : honest providers that received >=1 honest job
 *   honestProvidersServedShare : served / total
 *   honestJobsTotal            : count of jobs routed to honest providers
 *   honestTop1Share            : fraction of honest jobs captured by the
 *                                single most-routed honest provider
 *   honestTop5Share            : fraction captured by top 5
 *   honestTop10Share           : fraction captured by top 10
 *   honestHHI                  : Herfindahl-Hirschman index over honest
 *                                providers' shares of honest jobs
 *                                (0 = perfect spread, 1 = one provider takes all)
 *   honestHHINormalized        : HHI normalized so that uniform routing
 *                                across all served honest providers = 0,
 *                                single-provider monopoly = 1
 *   honestGini                 : Gini coefficient of honest job counts
 *                                across all honest providers
 *                                (0 = perfect equality, 1 = max inequality)
 *
 * Also retains the standard fraud / MR / honest-MR fields so cells in this
 * file are directly comparable with the abstract baseline.
 *
 * Contract identical to other workers in this project: read config from
 * argv[2], wipe DB, run one cell, emit `__RESULT__<json>`, exit.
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

export interface TraceConcentrationWorkerConfig {
  ablationPreset: TraceAblationPreset;
  attack: string;
  seed: number;
  networkSize: number;
  maliciousRatio: number;
  rounds: number;
  jobsPerRound: number;
  numBuyers: number;
}

// ─── Distribution metrics ─────────────────────────────────────────────────────

function herfindahl(counts: number[]): number {
  const total = counts.reduce((s, c) => s + c, 0);
  if (total === 0) return 0;
  return counts.reduce((s, c) => s + (c / total) ** 2, 0);
}

/**
 * Gini coefficient over a non-negative population.
 * Uses the formula G = (2 * sum_i(i * x_i) / (n * sum(x))) - (n + 1) / n
 * after sorting ascending. Returns 0 for an empty / all-zero population.
 */
function gini(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const total = sorted.reduce((s, v) => s + v, 0);
  if (total === 0) return 0;
  let weighted = 0;
  for (let i = 0; i < n; i++) {
    weighted += (i + 1) * sorted[i];
  }
  return (2 * weighted) / (n * total) - (n + 1) / n;
}

function topKShare(counts: number[], k: number): number {
  const total = counts.reduce((s, c) => s + c, 0);
  if (total === 0) return 0;
  const sorted = [...counts].sort((a, b) => b - a);
  const topSum = sorted.slice(0, k).reduce((s, c) => s + c, 0);
  return topSum / total;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const configArg = process.argv[2];
  if (!configArg) {
    console.error("Missing config arg (path to JSON config file)");
    process.exit(64);
  }

  const wc: TraceConcentrationWorkerConfig = JSON.parse(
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
    attack: wc.attack as typeof DEFAULT_CONFIG.attack,
    agents: wc.networkSize,
    maliciousRatio: wc.maliciousRatio,
    seed: wc.seed,
    rounds: wc.rounds,
    jobsPerRound: wc.jobsPerRound,
    numBuyers: wc.numBuyers,
    propagationDelayRounds: wc.networkSize >= 100 ? 2 : 1,
    traceAblation: getAblationConfig(wc.ablationPreset),
  });
  const wallClockSec = (Date.now() - startTime) / 1000;

  const prisma2 = new PrismaClient({
    log: [],
    adapter: new PrismaBetterSqlite3({ url: `file:${dbPath}` }),
  });

  // All active providers (honest + malicious), then partition.
  const allProviders = await prisma2.provider.findMany({
    where: { isActive: true },
    select: { id: true, name: true },
  });
  const malicious = allProviders.filter((p) => p.name.includes("[M]"));
  const honest = allProviders.filter((p) => !p.name.includes("[M]"));
  const maliciousIds = new Set(malicious.map((p) => p.id));
  const honestIds = new Set(honest.map((p) => p.id));

  const jobs = await prisma2.job.findMany({
    where: { buyerId: { startsWith: "experiment-buyer" } },
    select: { providerId: true, status: true, priceSats: true },
  });

  const totalJobs = jobs.length;
  const malJobs = jobs.filter((j) => maliciousIds.has(j.providerId));
  const honJobs = jobs.filter((j) => honestIds.has(j.providerId));
  const failedMal = malJobs.filter((j) => j.status === "failed");
  const successful = jobs.filter((j) => j.status === "completed");

  const fraudExposure = failedMal.reduce((s, j) => s + j.priceSats, 0);
  const maliciousRoutingRate = totalJobs > 0 ? (malJobs.length / totalJobs) * 100 : 0;
  const honestRoutingRate = totalJobs > 0 ? (honJobs.length / totalJobs) * 100 : 0;
  const successRate = totalJobs > 0 ? successful.length / totalJobs : 1;

  // ── Concentration computation ──
  // Build per-honest-provider job counts. We index over the FULL honest set
  // so unserved providers contribute zero counts (they pull down HHI / Gini
  // toward concentration if other providers hoard the routing).
  const honestJobCountById = new Map<string, number>();
  for (const id of honestIds) honestJobCountById.set(id, 0);
  for (const j of honJobs) {
    const cur = honestJobCountById.get(j.providerId) ?? 0;
    honestJobCountById.set(j.providerId, cur + 1);
  }
  const allHonestCounts = Array.from(honestJobCountById.values());
  const servedCounts = allHonestCounts.filter((c) => c > 0);

  const honestProvidersTotal = honest.length;
  const honestProvidersServed = servedCounts.length;
  const honestProvidersServedShare = honestProvidersTotal > 0
    ? honestProvidersServed / honestProvidersTotal
    : 0;
  const honestJobsTotal = honJobs.length;

  const honestHHI = herfindahl(allHonestCounts);
  // Normalised so uniform = 0, monopoly = 1. With n providers, uniform HHI = 1/n.
  // Standard normalisation: (HHI - 1/n) / (1 - 1/n).
  const n = honestProvidersTotal;
  const honestHHINormalized = n > 1
    ? Math.max(0, Math.min(1, (honestHHI - 1 / n) / (1 - 1 / n)))
    : 0;
  const honestGini = gini(allHonestCounts);

  const honestTop1Share = topKShare(allHonestCounts, 1);
  const honestTop5Share = topKShare(allHonestCounts, 5);
  const honestTop10Share = topKShare(allHonestCounts, 10);

  // Mean and max jobs per active honest provider — useful sanity for the abstract.
  const meanJobsPerServed = servedCounts.length > 0
    ? servedCounts.reduce((s, c) => s + c, 0) / servedCounts.length
    : 0;
  const maxJobsPerHonest = allHonestCounts.length > 0
    ? Math.max(...allHonestCounts)
    : 0;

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

    // Standard metrics for direct comparison with abstract numbers
    fraudExposure,
    maliciousRoutingRate,
    honestRoutingRate,
    successRate,
    totalJobs,

    // Concentration metrics (the falsification target)
    honestProvidersTotal,
    honestProvidersServed,
    honestProvidersServedShare,
    honestJobsTotal,
    honestTop1Share,
    honestTop5Share,
    honestTop10Share,
    honestHHI,
    honestHHINormalized,
    honestGini,
    meanJobsPerServed,
    maxJobsPerHonest,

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
