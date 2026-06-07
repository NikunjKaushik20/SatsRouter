
/**
 * Ablation Worker — runs a single experiment in an isolated process.
 * Invoked by runAblationStudy.ts. Do not run directly.
 *
 * Args: <configJSON>
 * Outputs: JSON result to stdout (last line)
 */
import { runExperiment, DEFAULT_CONFIG, getAblationConfig } from "../src/lib/trace/experiments";
import type { TraceAblationPreset } from "../src/lib/trace/experiments";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as path from "path";

interface WorkerConfig {
  variant: string;
  policy: string;
  attack: string;
  seed: number;
  agents: number;
  ablationPreset?: string;
}

async function main() {
  const configArg = process.argv[2];
  if (!configArg) { process.exit(1); }
  const wc: WorkerConfig = JSON.parse(configArg);

  const dbPath = path.join(process.cwd(), "dev.db");
  const prisma = new PrismaClient({
    log: [],
    adapter: new PrismaBetterSqlite3({ url: `file:${dbPath}` }),
  });

  // Full cleanup before experiment
  try {
    await prisma.routingDecision.deleteMany({});
    await prisma.job.deleteMany({});
    await prisma.trustEdge.deleteMany({});
    await prisma.economicEvent.deleteMany({});
    await prisma.scoreHistory.deleteMany({});
    await prisma.buyer.deleteMany({});
    await prisma.provider.deleteMany({});
  } catch {}

  await prisma.$disconnect();

  // Run experiment
  const startTime = Date.now();
  const experimentConfig = {
    ...DEFAULT_CONFIG,
    policy: wc.policy as any,
    attack: wc.attack as any,
    agents: wc.agents,
    maliciousRatio: 0.2,
    seed: wc.seed,
    rounds: 60,
    jobsPerRound: 5,
    numBuyers: 5,
    propagationDelayRounds: 2,
    traceAblation: wc.ablationPreset ? getAblationConfig(wc.ablationPreset as TraceAblationPreset) : undefined,
  };

  await runExperiment(experimentConfig);
  const duration = (Date.now() - startTime) / 1000;

  // Collect metrics
  const prisma2 = new PrismaClient({
    log: [],
    adapter: new PrismaBetterSqlite3({ url: `file:${dbPath}` }),
  });

  const maliciousProviders = await prisma2.provider.findMany({
    where: { isActive: true, name: { contains: "[M]" } },
    select: { id: true },
  });
  const maliciousIds = new Set(maliciousProviders.map(p => p.id));

  const jobs = await prisma2.job.findMany({
    where: { buyerId: { startsWith: "experiment-buyer" } },
    select: { providerId: true, status: true, priceSats: true },
  });

  const totalJobs = jobs.length;
  const maliciousJobs = jobs.filter(j => maliciousIds.has(j.providerId));
  const honestJobs = jobs.filter(j => !maliciousIds.has(j.providerId));
  const failedMalicious = maliciousJobs.filter(j => j.status === "failed");
  const successfulJobs = jobs.filter(j => j.status === "completed");

  const result = {
    variant: wc.variant,
    attack: wc.attack,
    seed: wc.seed,
    networkSize: wc.agents,
    fraudExposure: failedMalicious.reduce((s, j) => s + j.priceSats, 0),
    maliciousRoutingRate: totalJobs > 0 ? (maliciousJobs.length / totalJobs) * 100 : 0,
    honestRoutingRate: totalJobs > 0 ? (honestJobs.length / totalJobs) * 100 : 0,
    successRate: totalJobs > 0 ? successfulJobs.length / totalJobs : 1,
    totalJobs,
    duration,
    timestamp: new Date().toISOString(),
  };

  await prisma2.$disconnect();

  // Output result as last line (parent reads this)
  console.log("__RESULT__" + JSON.stringify(result));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
