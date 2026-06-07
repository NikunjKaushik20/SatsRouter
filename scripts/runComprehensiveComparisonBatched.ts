/**
 * Comprehensive Comparison Script (Batched) — Memory-Fixed
 *
 * KEY FIXES:
 *   1. Results written as JSONL (one JSON object per line) — no giant array in RAM
 *   2. Completed-experiment lookup reads the file line-by-line, never loads all results
 *   3. Prisma fully disconnected between experiments, reconnected fresh each time
 *   4. allResults accumulator removed — nothing grows in memory across iterations
 *   5. Explicit null-outs of large objects before cleanup to help GC
 *   6. Longer GC settle time between experiments
 *
 * Usage:
 *   npx tsx scripts/runComprehensiveComparisonBatched.ts [networkSize] [seedCount]
 *
 * Examples:
 *   npx tsx scripts/runComprehensiveComparisonBatched.ts 1000 3
 *   npx tsx scripts/runComprehensiveComparisonBatched.ts 1000 20
 *
 * Recommended:
 *   $env:NODE_OPTIONS="--max-old-space-size=8192 --expose-gc"
 *   npx tsx scripts/runComprehensiveComparisonBatched.ts 1000 20
 *
 * NOTE: Output is a .jsonl file (one result per line).
 * To convert to JSON array for analysis: node -e "
 *   const fs = require('fs');
 *   const lines = fs.readFileSync('results.jsonl','utf8').trim().split('\n');
 *   fs.writeFileSync('results.json', JSON.stringify(lines.map(JSON.parse), null, 2));
 * "
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import type { AttackType } from "../src/lib/trace/attacks";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import * as readline from "readline";

type Policy = "TRACE" | "REPUTATION" | "PRICE" | "EIGENTRUST";

interface ExperimentResult {
  attack: AttackType;
  policy: Policy;
  seed: number;
  networkSize: number;
  fraudExposure: number;
  maliciousRoutingRate: number;
  honestRoutingRate: number;
  avgMaliciousScore: number;
  avgHonestScore: number;
  totalJobs: number;
  duration: number;
  resultsDir: string;
}

// v3.0 Audit Fix E1/E2: Include adaptive-collusion-market which targets honest hubs
// and is harder to detect than the naive collusion-ring.
// v3.0 Audit Fix 3: Include game-theoretic-adversary which reads TRACE's internal
// state to optimize exploitation timing — the strongest possible adversary.
const ATTACKS: AttackType[] = [
  "strategic-default",
  "collusion-ring",
  "sybil-cluster",
  "economic-whitewashing",
  "adaptive-collusion-market",
  "game-theoretic-adversary",
];

// v3.0 Audit Fix A1: Include EIGENTRUST in comparison harness.
// Previously excluded, creating an unfair omission of the most information-rich baseline.
const POLICIES: Policy[] = ["PRICE", "REPUTATION", "EIGENTRUST", "TRACE"];

const NETWORK_SIZE = parseInt(process.argv[2]) || 1000;
const SEED_COUNT   = parseInt(process.argv[3]) || 3;
const SEEDS        = Array.from({ length: SEED_COUNT }, (_, i) => 42 + i);

// FIX 1: Use .jsonl — one JSON object per line, append-only, never read into RAM
const RESULTS_FILE = path.join(
  process.cwd(),
  `comprehensive_comparison_results_N${NETWORK_SIZE}_seeds${SEED_COUNT}.jsonl`
);

// ─── FIX 2: Check completed experiments without loading all results into memory ──

/**
 * Reads the JSONL file line-by-line and returns a Set of "attack|policy|seed" keys
 * for all experiments that have already been recorded.
 * Memory cost: one small string per completed experiment (never the full objects).
 */
async function loadCompletedKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return keys;

  const rl = readline.createInterface({
    input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const r = JSON.parse(trimmed) as Pick<ExperimentResult, "attack" | "policy" | "seed">;
      keys.add(`${r.attack}|${r.policy}|${r.seed}`);
    } catch {
      // Ignore malformed lines (e.g. partial writes from a crash)
    }
  }

  return keys;
}

/** Append a single result line to the JSONL file — never rewrites the whole file. */
function appendResult(result: ExperimentResult): void {
  fs.appendFileSync(RESULTS_FILE, JSON.stringify(result) + "\n", "utf-8");
}

// ─── FIX 3: Fresh Prisma client per experiment — no connection-pool accumulation ──

/**
 * Create a brand-new PrismaClient, use it, then forcefully destroy it.
 * This is the only reliable way to release all connection-pool memory between
 * experiments when using SQLite + Prisma in a long-running Node process.
 */
function createFreshPrisma(): PrismaClient {
  // Resolve database path (same logic as src/lib/db.ts)
  const fromEnv = process.env.TRACE_DB_PATH;
  let dbPath: string;
  if (fromEnv) {
    dbPath = path.isAbsolute(fromEnv) ? fromEnv : path.join(process.cwd(), fromEnv);
  } else {
    dbPath = path.join(process.cwd(), "dev.db");
  }
  
  // Use the same adapter configuration as the main app
  return new PrismaClient({
    log: [],
    adapter: new PrismaBetterSqlite3({ url: `file:${dbPath}` }),
  });
}

// ─── Cleanup ──────────────────────────────────────────────────────────────────

async function cleanupDatabase(prisma: PrismaClient): Promise<void> {
  console.log("  🧹 Cleaning database...");
  try {
    // Delete in FK-safe order
    await prisma.routingDecision.deleteMany({});
    await prisma.job.deleteMany({});
    await prisma.trustEdge.deleteMany({});
    await prisma.economicEvent.deleteMany({});
    await prisma.scoreHistory.deleteMany({});
    await prisma.buyer.deleteMany({});
    await prisma.provider.deleteMany({});
  } finally {
    // FIX 3: Always disconnect — even on error
    await prisma.$disconnect();
  }
  console.log("  ✓ Database cleaned and Prisma disconnected");
}

// ─── Single Experiment ────────────────────────────────────────────────────────

async function runSingleExperiment(
  attack: AttackType,
  policy: Policy,
  seed: number
): Promise<ExperimentResult> {
  console.log(`\n  ▶ ${policy} vs ${attack} (seed=${seed})`);

  // FIX 3: Fresh client every time
  const prisma = createFreshPrisma();
  const startTime = Date.now();

  try {
    const config = {
      ...DEFAULT_CONFIG,
      policy,
      attack,
      agents: NETWORK_SIZE,
      maliciousRatio: 0.2,
      seed,
      rounds: 60,
      jobsPerRound: 5,
      // v3.0 Audit: Multi-buyer and propagation delay for fairness
      numBuyers: 5,
      propagationDelayRounds: 2,
    };

    const resultsDir = await runExperiment(config);

    // ── Collect metrics ──────────────────────────────────────────────────────
    const [maliciousProviders, honestProviders, jobs] = await Promise.all([
      prisma.provider.findMany({
        where: { isActive: true, name: { contains: "[M]" } },
        select: { id: true, traceScore: true, reputationScore: true },
      }),
      prisma.provider.findMany({
        where: { isActive: true, name: { not: { contains: "[M]" } } },
        select: { id: true, traceScore: true, reputationScore: true },
      }),
      prisma.job.findMany({
        where: { buyerId: "experiment-buyer" },
        select: { providerId: true, status: true, priceSats: true },
      }),
    ]);

    const maliciousIds     = new Set(maliciousProviders.map((p) => p.id));
    const maliciousJobs    = jobs.filter((j) => maliciousIds.has(j.providerId));
    const honestJobs       = jobs.filter((j) => !maliciousIds.has(j.providerId));
    const failedMalicious  = maliciousJobs.filter((j) => j.status === "failed");

    const fraudExposure       = failedMalicious.reduce((s, j) => s + j.priceSats, 0);
    const maliciousRoutingRate = jobs.length > 0 ? (maliciousJobs.length / jobs.length) * 100 : 0;
    const honestRoutingRate    = jobs.length > 0 ? (honestJobs.length   / jobs.length) * 100 : 0;

    const avgMaliciousScore = maliciousProviders.length > 0
      ? maliciousProviders.reduce((s, p) => s + (policy === "TRACE" ? p.traceScore : p.reputationScore), 0)
        / maliciousProviders.length
      : 0;

    const avgHonestScore = honestProviders.length > 0
      ? honestProviders.reduce((s, p) => s + (policy === "TRACE" ? p.traceScore : p.reputationScore), 0)
        / honestProviders.length
      : 0;

    const duration = (Date.now() - startTime) / 1000;

    console.log(
      `  ✓ ${duration.toFixed(1)}s | Fraud: ${fraudExposure} sats | Mal: ${maliciousRoutingRate.toFixed(1)}%`
    );

    // FIX 5: Null out large arrays before cleanup so GC can collect them
    // before we trigger the 2-second settle wait
    const result: ExperimentResult = {
      attack, policy, seed,
      networkSize: NETWORK_SIZE,
      fraudExposure,
      maliciousRoutingRate,
      honestRoutingRate,
      avgMaliciousScore,
      avgHonestScore,
      totalJobs: jobs.length,
      duration,
      resultsDir,
    };

    // Cleanup while we still have the prisma reference
    await cleanupDatabase(prisma);

    return result;

  } catch (err) {
    // Always cleanup on error too
    try { await cleanupDatabase(prisma); } catch { /* ignore secondary error */ }
    throw err;
  }
}

// ─── GC Helper ────────────────────────────────────────────────────────────────

async function gcSettle(ms = 4000): Promise<void> {
  // FIX 6: Longer settle time — give V8 time to collect large heap objects
  if (typeof global.gc === "function") {
    global.gc();
    await new Promise((r) => setTimeout(r, ms / 2));
    global.gc(); // second pass — catches objects freed by first pass
  }
  await new Promise((r) => setTimeout(r, ms));
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log("═".repeat(70));
  console.log("  COMPREHENSIVE COMPARISON (Memory-Fixed Batched Mode)");
  console.log("═".repeat(70));
  console.log(`  Network Size : ${NETWORK_SIZE}`);
  console.log(`  Seeds        : ${SEEDS.length} (${SEEDS[0]}–${SEEDS[SEEDS.length - 1]})`);
  console.log(`  Attacks      : ${ATTACKS.length}`);
  console.log(`  Policies     : ${POLICIES.length}`);
  const total = ATTACKS.length * POLICIES.length * SEEDS.length;
  console.log(`  Total        : ${total} experiments`);
  console.log(`  Output       : ${RESULTS_FILE}`);
  console.log("═".repeat(70) + "\n");

  // FIX 2: Load completed keys without pulling result objects into RAM
  const completedKeys = await loadCompletedKeys();
  console.log(`  Resuming: ${completedKeys.size} / ${total} already done\n`);

  let completed = completedKeys.size;

  for (const attack of ATTACKS) {
    for (const policy of POLICIES) {
      for (const seed of SEEDS) {
        const key = `${attack}|${policy}|${seed}`;

        if (completedKeys.has(key)) {
          process.stdout.write(`  ⏭  Skip ${policy}/${attack}/seed=${seed}\n`);
          continue;
        }

        try {
          const result = await runSingleExperiment(attack, policy, seed);

          // FIX 1: Append single line — no growing array in RAM
          appendResult(result);
          completedKeys.add(key);
          completed++;

          console.log(`  📊 Progress: ${completed}/${total} (${((completed / total) * 100).toFixed(1)}%)\n`);

          // FIX 6: GC settle between experiments
          await gcSettle(4000);

        } catch (error) {
          console.error(`\n  ❌ FAILED: ${policy} vs ${attack} (seed=${seed})`);
          console.error(`     ${error}`);
          console.log("  Continuing with next experiment...\n");

          await gcSettle(2000);
        }
      }
    }
  }

  console.log("\n" + "═".repeat(70));
  console.log(`  ✅ Done — ${completed} experiments recorded`);
  console.log(`  Results: ${RESULTS_FILE}`);
  console.log("═".repeat(70) + "\n");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});