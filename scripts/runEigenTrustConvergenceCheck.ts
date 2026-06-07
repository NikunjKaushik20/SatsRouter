/**
 * EigenTrust convergence check at N=5000, seed=42.
 *
 * Reruns ONLY the 4 EIGENTRUST cells with maxIterations=50 (vs the
 * default 20 used in abstract_results_N5000_1seed.jsonl) to test
 * whether EigenTrust's power iteration was capping out at the default
 * limit before convergence at large N.
 *
 * Methodology:
 *   1. The harness assumes EIGENTRUST_CONFIG.maxIterations has already
 *      been bumped from 20 to 50 in src/lib/trace/config.ts before this
 *      script runs.
 *   2. The script runs the 4 EIGENTRUST cells (one per attack) and
 *      writes results to eigentrust_convergence_check_N5000_iter50.jsonl.
 *   3. After the script completes, the operator MUST revert
 *      maxIterations back to 20 to keep the main results consistent.
 *
 * Compare cell-by-cell:
 *   - If iter50 results match iter20 results (within ~5% on fraud and
 *     ~2% on MR), the cap was fine.
 *   - If iter50 results differ materially, the iter20 numbers were
 *     biased and the paper should report iter50 (or larger) numbers
 *     plus a robustness note.
 *
 * Usage:
 *   $env:NODE_OPTIONS='--max-old-space-size=14336'; npx tsx scripts/runEigenTrustConvergenceCheck.ts
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import type { AttackType } from "../src/lib/trace/attacks";
import { EIGENTRUST_CONFIG } from "../src/lib/trace/config";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as fs from "fs";
import * as path from "path";

const NETWORK_SIZE = 5000;
const SEED = 42;

const ATTACKS: AttackType[] = [
  "strategic-default",
  "collusion-ring",
  "sybil-cluster",
  "game-theoretic-adversary",
];

const RESULTS_FILE = path.join(
  process.cwd(),
  "eigentrust_convergence_check_N5000_iter50.jsonl"
);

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
    const maliciousIds = new Set(malicious.map((p) => p.id));

    const jobs = await prisma.job.findMany({
      where: { buyerId: { startsWith: "experiment-buyer" } },
      select: { providerId: true, status: true, priceSats: true },
    });

    const total = jobs.length;
    const malJobs = jobs.filter((j) => maliciousIds.has(j.providerId));
    const honJobs = jobs.filter((j) => !maliciousIds.has(j.providerId));
    const failedMal = malJobs.filter((j) => j.status === "failed");
    const successful = jobs.filter((j) => j.status === "completed");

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
  console.log("═".repeat(70));
  console.log("  EigenTrust Convergence Check — N=5000, seed=42");
  console.log("═".repeat(70));
  console.log(`  EIGENTRUST_CONFIG.maxIterations: ${EIGENTRUST_CONFIG.maxIterations}`);
  console.log(`  EIGENTRUST_CONFIG.alpha:         ${EIGENTRUST_CONFIG.alpha}`);
  console.log(`  EIGENTRUST_CONFIG.threshold:     ${EIGENTRUST_CONFIG.convergenceThreshold}`);
  console.log("");
  if (EIGENTRUST_CONFIG.maxIterations === 20) {
    console.warn("  ⚠ maxIterations is still 20. Did you forget to bump it to 50?");
    console.warn("    Edit src/lib/trace/config.ts before running this script.");
    console.warn("");
  }
  console.log(`  Attacks: ${ATTACKS.join(", ")}`);
  console.log(`  Output:  ${RESULTS_FILE}`);
  console.log("═".repeat(70) + "\n");

  // Resume support
  const completedKeys = new Set<string>();
  if (fs.existsSync(RESULTS_FILE)) {
    const lines = fs.readFileSync(RESULTS_FILE, "utf-8").split("\n").filter((l) => l.trim());
    for (const line of lines) {
      try {
        const r = JSON.parse(line);
        completedKeys.add(`${r.networkSize}|${r.policy}|${r.attack}|${r.seed}`);
      } catch {}
    }
    console.log(`  Resuming: ${completedKeys.size}/${ATTACKS.length} already done\n`);
  }

  const startTime = Date.now();
  let completed = completedKeys.size;

  for (const attack of ATTACKS) {
    const key = `${NETWORK_SIZE}|EIGENTRUST|${attack}|${SEED}`;
    if (completedKeys.has(key)) continue;

    console.log(`  ▶ N=${NETWORK_SIZE} | EIGENTRUST vs ${attack} (seed=${SEED}, iter=${EIGENTRUST_CONFIG.maxIterations})`);
    const start = Date.now();

    await cleanup();

    try {
      await runExperiment({
        ...DEFAULT_CONFIG,
        policy: "EIGENTRUST",
        attack,
        agents: NETWORK_SIZE,
        maliciousRatio: 0.3,
        seed: SEED,
        rounds: 60,
        jobsPerRound: 5,
        numBuyers: 5,
        propagationDelayRounds: 2,
      });

      const metrics = await collectMetrics();
      const duration = (Date.now() - start) / 1000;

      const result = {
        networkSize: NETWORK_SIZE,
        policy: "EIGENTRUST",
        attack,
        seed: SEED,
        eigenTrustMaxIter: EIGENTRUST_CONFIG.maxIterations,
        ...metrics,
        duration,
        timestamp: new Date().toISOString(),
      };
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(result) + "\n", "utf-8");

      completed++;
      console.log(
        `    ✓ ${duration.toFixed(0)}s | fraud=${metrics.fraudExposure} | ` +
          `MR=${metrics.maliciousRoutingRate.toFixed(1)}% | ${completed}/${ATTACKS.length}\n`
      );
    } catch (err) {
      const duration = (Date.now() - start) / 1000;
      console.error(`    ✗ FAILED (${duration.toFixed(0)}s): ${err}\n`);
      const failResult = {
        networkSize: NETWORK_SIZE,
        policy: "EIGENTRUST",
        attack,
        seed: SEED,
        eigenTrustMaxIter: EIGENTRUST_CONFIG.maxIterations,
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
    if (typeof global.gc === "function") global.gc();
  }

  const totalElapsed = ((Date.now() - startTime) / 1000 / 60).toFixed(1);
  console.log("\n" + "═".repeat(70));
  console.log(`  ✅ Done — ${completed}/${ATTACKS.length} cells in ${totalElapsed}m`);
  console.log(`  Results: ${RESULTS_FILE}`);
  console.log("═".repeat(70));
  console.log("\n  REMINDER: revert EIGENTRUST_CONFIG.maxIterations to 20 in");
  console.log("  src/lib/trace/config.ts before running any other experiments.\n");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
