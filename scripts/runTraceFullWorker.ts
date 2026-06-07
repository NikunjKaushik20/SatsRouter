/**
 * Worker process for a single TRACE experiment.
 * Runs in isolation — exits completely after experiment finishes.
 * Communicates result back to parent via IPC message.
 *
 * Invariants:
 *   - Same seed → same routing decisions (deterministic PRNG)
 *   - Same config → same graph evolution
 *   - No singleton state survives between experiments (process exits)
 *
 * Optimizations applied:
 *   - Routing decisions not logged to DB (saves N×rounds×jobs writes)
 *   - Score history tracking disabled for N≥100
 *   - Temporal snapshots every 5 rounds at large N
 *   - Edge cache reused within round
 *   - Online metrics aggregation (no full-history retention)
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as path from "path";

// ─── Parse task from parent ───────────────────────────────────────────────────

const taskJson = process.argv[2];
if (!taskJson) {
  console.error("No task argument provided");
  process.exit(1);
}

interface Task {
  policy: string;
  attack: string;
  seed: number;
  networkSize: number;
}

const task: Task = JSON.parse(taskJson);

// ─── Instrumentation ──────────────────────────────────────────────────────────

let peakHeapMB = 0;
const heapInterval = setInterval(() => {
  const usage = process.memoryUsage();
  const heapMB = Math.round(usage.heapUsed / 1024 / 1024);
  if (heapMB > peakHeapMB) peakHeapMB = heapMB;
}, 5000);

// ─── Database setup ───────────────────────────────────────────────────────────

function createPrisma(): PrismaClient {
  const dbPath = path.join(process.cwd(), "dev.db");
  return new PrismaClient({
    log: [],
    adapter: new PrismaBetterSqlite3({ url: `file:${dbPath}` }),
  });
}

async function cleanup(): Promise<void> {
  const prisma = createPrisma();
  try {
    await prisma.routingDecision.deleteMany({});
    await prisma.job.deleteMany({});
    await prisma.trustEdge.deleteMany({});
    await prisma.economicEvent.deleteMany({});
    await prisma.scoreHistory.deleteMany({});
    await prisma.buyer.deleteMany({});
    await prisma.provider.deleteMany({});
  } finally {
    await prisma.$disconnect();
  }
}

async function collectMetrics(): Promise<{
  fraudExposure: number;
  honestRoutingRate: number;
  maliciousRoutingRate: number;
  successRate: number;
  totalJobs: number;
  edgeCount: number;
}> {
  const prisma = createPrisma();
  try {
    const malicious = await prisma.provider.findMany({
      where: { isActive: true, name: { contains: "[M]" } },
      select: { id: true },
    });
    const maliciousIds = new Set(malicious.map(p => p.id));

    const jobs = await prisma.job.findMany({
      where: { buyerId: { startsWith: "experiment-buyer" } },
      select: { providerId: true, status: true, priceSats: true },
    });

    const edgeCount = await prisma.trustEdge.count();

    const total = jobs.length;
    const malJobs = jobs.filter(j => maliciousIds.has(j.providerId));
    const honJobs = jobs.filter(j => !maliciousIds.has(j.providerId));
    const failedMal = malJobs.filter(j => j.status === "failed");
    const successful = jobs.filter(j => j.status === "completed");

    return {
      fraudExposure: failedMal.reduce((s, j) => s + j.priceSats, 0),
      maliciousRoutingRate: total > 0 ? (malJobs.length / total) * 100 : 0,
      honestRoutingRate: total > 0 ? (honJobs.length / total) * 100 : 0,
      successRate: total > 0 ? successful.length / total : 1,
      totalJobs: total,
      edgeCount,
    };
  } finally {
    await prisma.$disconnect();
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const start = Date.now();

  await cleanup();

  try {
    await runExperiment({
      ...DEFAULT_CONFIG,
      policy: task.policy as any,
      attack: task.attack as any,
      agents: task.networkSize,
      maliciousRatio: 0.2,
      seed: task.seed,
      rounds: 60,
      jobsPerRound: 5,
      numBuyers: 5,
      propagationDelayRounds: 2,
    });

    const metrics = await collectMetrics();
    const duration = (Date.now() - start) / 1000;

    // Final heap measurement
    const finalHeap = Math.round(process.memoryUsage().heapUsed / 1024 / 1024);
    if (finalHeap > peakHeapMB) peakHeapMB = finalHeap;

    const result = {
      policy: task.policy,
      attack: task.attack,
      seed: task.seed,
      networkSize: task.networkSize,
      ...metrics,
      duration,
      peakHeapMB,
      timestamp: new Date().toISOString(),
    };

    // Send result to parent via IPC
    if (process.send) {
      process.send(result);
    } else {
      // Running standalone (for debugging)
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (err) {
    console.error(`Worker error: ${err}`);
    process.exit(1);
  } finally {
    clearInterval(heapInterval);
    await cleanup();
  }
}

main().then(() => process.exit(0)).catch(err => {
  console.error("Fatal worker error:", err);
  process.exit(1);
});
