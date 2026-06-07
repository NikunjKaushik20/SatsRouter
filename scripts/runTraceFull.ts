/**
 * Run TRACE-full at multiple network sizes for 10 seeds against all attacks.
 * Also runs REPUTATION, PRICE, EIGENTRUST for comparison.
 *
 * Network sizes: 10, 50, 100, 500, 1000
 * Seeds: 10 (42-51)
 * Policies: TRACE, REPUTATION, PRICE, EIGENTRUST
 * Attacks: strategic-default, collusion-ring, sybil-cluster, game-theoretic-adversary
 * Malicious ratio: 30%
 *
 * Total: 5 sizes × 4 policies × 4 attacks × 10 seeds = 800 experiments
 *
 * Usage:
 *   $env:NODE_OPTIONS='--max-old-space-size=14336'; npx tsx scripts/runTraceFull.ts
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import type { AttackType } from "../src/lib/trace/attacks";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as fs from "fs";
import * as path from "path";

const NETWORK_SIZES = [10, 50, 100, 500, 1000];
const SEEDS = [42, 43, 44, 45, 46, 47, 48, 49, 50, 51];

const ATTACKS: AttackType[] = [
  "strategic-default",
  "collusion-ring",
  "sybil-cluster",
  "game-theoretic-adversary",
];

const POLICIES = ["TRACE", "REPUTATION", "PRICE", "EIGENTRUST"] as const;

const RESULTS_FILE = path.join(process.cwd(), "trace_full_multiN_10seeds.jsonl");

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
    };
  } finally {
    await prisma.$disconnect();
  }
}

async function main(): Promise<void> {
  const total = NETWORK_SIZES.length * POLICIES.length * ATTACKS.length * SEEDS.length;
  console.log("═".repeat(70));
  console.log("  TRACE-full Multi-Scale Comparison — 10 seeds");
  console.log("═".repeat(70));
  console.log(`  Network sizes: ${NETWORK_SIZES.join(", ")}`);
  console.log(`  Policies:      ${POLICIES.join(", ")}`);
  console.log(`  Attacks:       ${ATTACKS.join(", ")}`);
  console.log(`  Seeds:         ${SEEDS.length} (${SEEDS[0]}-${SEEDS[SEEDS.length-1]})`);
  console.log(`  Malicious:     30%`);
  console.log(`  Total:         ${total} experiments`);
  console.log(`  Output:        ${RESULTS_FILE}`);
  console.log("═".repeat(70) + "\n");

  // Resume support: load completed experiments
  const completedKeys = new Set<string>();
  if (fs.existsSync(RESULTS_FILE)) {
    const lines = fs.readFileSync(RESULTS_FILE, "utf-8").split("\n").filter(l => l.trim());
    for (const line of lines) {
      try {
        const r = JSON.parse(line);
        completedKeys.add(`${r.networkSize}|${r.policy}|${r.attack}|${r.seed}`);
      } catch {}
    }
    console.log(`  Resuming: ${completedKeys.size}/${total} already done\n`);
  }

  let completed = completedKeys.size;
  const startTime = Date.now();

  for (const networkSize of NETWORK_SIZES) {
    for (const policy of POLICIES) {
      for (const attack of ATTACKS) {
        for (const seed of SEEDS) {
          const key = `${networkSize}|${policy}|${attack}|${seed}`;
          if (completedKeys.has(key)) continue;

          console.log(`  ▶ N=${networkSize} | ${policy} vs ${attack} (seed=${seed})`);
          const start = Date.now();

          await cleanup();

          try {
            await runExperiment({
              ...DEFAULT_CONFIG,
              policy,
              attack,
              agents: networkSize,
              maliciousRatio: 0.3,
              seed,
              rounds: 60,
              jobsPerRound: 5,
              numBuyers: 5,
              propagationDelayRounds: networkSize >= 100 ? 2 : 1,
            });

            const metrics = await collectMetrics();
            const duration = (Date.now() - start) / 1000;

            const result = {
              networkSize,
              policy,
              attack,
              seed,
              ...metrics,
              duration,
              timestamp: new Date().toISOString(),
            };
            fs.appendFileSync(RESULTS_FILE, JSON.stringify(result) + "\n", "utf-8");

            completed++;
            const elapsed = ((Date.now() - startTime) / 1000 / 60).toFixed(1);
            const eta = completed > 0
              ? (((Date.now() - startTime) / completed) * (total - completed) / 1000 / 60).toFixed(0)
              : "?";
            console.log(
              `    ✓ ${duration.toFixed(0)}s | fraud=${metrics.fraudExposure} | ` +
              `MR=${metrics.maliciousRoutingRate.toFixed(1)}% | ` +
              `${completed}/${total} | elapsed=${elapsed}m ETA=${eta}m\n`
            );
          } catch (err) {
            const duration = (Date.now() - start) / 1000;
            console.error(`    ✗ FAILED (${duration.toFixed(0)}s): ${err}\n`);
            // Write failure record so we can skip on resume
            const failResult = {
              networkSize,
              policy,
              attack,
              seed,
              fraudExposure: -1,
              maliciousRoutingRate: -1,
              honestRoutingRate: -1,
              successRate: -1,
              totalJobs: 0,
              duration,
              error: true,
              timestamp: new Date().toISOString(),
            };
            fs.appendFileSync(RESULTS_FILE, JSON.stringify(failResult) + "\n", "utf-8");
            completed++;
          }

          await cleanup();

          // GC if available
          if (typeof global.gc === "function") global.gc();
        }
      }
    }
  }

  const totalElapsed = ((Date.now() - startTime) / 1000 / 60).toFixed(1);
  console.log("\n" + "═".repeat(70));
  console.log(`  ✅ Done — ${completed}/${total} experiments in ${totalElapsed} minutes`);
  console.log(`  Results: ${RESULTS_FILE}`);
  console.log("═".repeat(70) + "\n");
}

main().catch(err => { console.error("Fatal:", err); process.exit(1); });
