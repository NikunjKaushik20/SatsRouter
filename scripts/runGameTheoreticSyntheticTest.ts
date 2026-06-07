/**
 * scripts/runGameTheoreticSyntheticTest.ts
 *
 * Sanity-check runner for the game-theoretic adversary's principled
 * 75th-percentile exploit threshold (Option 2).
 *
 * Re-runs ONLY the TRACE × game-theoretic-adversary cells on the synthetic
 * topology, N=1000, 30% malicious, 10 seeds. Output is appended to a
 * dedicated JSONL so the existing `abstract_results_N1000_10seeds.jsonl`
 * is not modified until we decide to commit the threshold change.
 *
 * Decision rule:
 *   - If new fraud is in the qualitative range [50, 150] sats: keep the
 *     change, then patch the existing abstract JSONL to use the new numbers
 *     and re-run OTC's TRACE × game-theoretic row.
 *   - If new fraud is < 10 or > 300 sats: revert the threshold change in
 *     gameTheoreticAdversary.ts and keep the absolute-650 behavior with a
 *     paper-side footnote.
 *
 * Runs in-process (matches runAbstractTest.ts pattern) since this is just a
 * 10-cell sanity check. No need for subprocess isolation overhead here.
 *
 * Usage:
 *   $env:NODE_OPTIONS='--max-old-space-size=14336'; npx tsx scripts/runGameTheoreticSyntheticTest.ts
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import type { AttackType } from "../src/lib/trace/attacks";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as fs from "fs";
import * as path from "path";

const NETWORK_SIZE = 1000;
const SEEDS = [42, 43, 44, 45, 46, 47, 48, 49, 50, 51];
const ATTACK: AttackType = "game-theoretic-adversary";
const POLICY = "TRACE" as const;

const RESULTS_FILE = path.join(
  process.cwd(),
  "gt_synthetic_p75_results_N1000_10seeds.jsonl",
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
  console.log("  GT × p75 — synthetic sanity check (10 seeds)");
  console.log("═".repeat(70));
  console.log(`  Network size : ${NETWORK_SIZE}`);
  console.log(`  Attack       : ${ATTACK}`);
  console.log(`  Policy       : ${POLICY}`);
  console.log(`  Seeds        : ${SEEDS.length} (${SEEDS[0]}-${SEEDS[SEEDS.length - 1]})`);
  console.log(`  Malicious    : 30%`);
  console.log(`  Output       : ${RESULTS_FILE}`);
  console.log("═".repeat(70) + "\n");

  // Resume support
  const completed = new Set<number>();
  if (fs.existsSync(RESULTS_FILE)) {
    const lines = fs.readFileSync(RESULTS_FILE, "utf-8").split("\n").filter((l) => l.trim());
    for (const l of lines) {
      try {
        const r = JSON.parse(l) as { seed?: number };
        if (typeof r.seed === "number") completed.add(r.seed);
      } catch { /* ignore */ }
    }
  }

  const fraudList: number[] = [];
  const mrList: number[] = [];
  const startTime = Date.now();

  for (let i = 0; i < SEEDS.length; i++) {
    const seed = SEEDS[i];
    if (completed.has(seed)) {
      // Read prior result for the running summary
      const lines = fs.readFileSync(RESULTS_FILE, "utf-8").split("\n").filter((l) => l.trim());
      for (const l of lines) {
        try {
          const r = JSON.parse(l) as { seed: number; fraudExposure: number; maliciousRoutingRate: number };
          if (r.seed === seed) {
            fraudList.push(r.fraudExposure);
            mrList.push(r.maliciousRoutingRate);
            break;
          }
        } catch { /* ignore */ }
      }
      console.log(`  ▶ seed=${seed} — already done, skipping`);
      continue;
    }

    console.log(`  ▶ seed=${seed} (${i + 1}/${SEEDS.length})`);
    const cellStart = Date.now();
    await cleanup();

    try {
      await runExperiment({
        ...DEFAULT_CONFIG,
        policy: POLICY,
        attack: ATTACK,
        agents: NETWORK_SIZE,
        maliciousRatio: 0.3,
        seed,
        rounds: 60,
        jobsPerRound: 5,
        numBuyers: 5,
        propagationDelayRounds: 2,
      });

      const metrics = await collectMetrics();
      const duration = (Date.now() - cellStart) / 1000;

      const result = {
        networkSize: NETWORK_SIZE,
        policy: POLICY,
        attack: ATTACK,
        seed,
        thresholdMode: "p75-active",
        ...metrics,
        duration,
        timestamp: new Date().toISOString(),
      };
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(result) + "\n", "utf-8");
      fraudList.push(metrics.fraudExposure);
      mrList.push(metrics.maliciousRoutingRate);

      console.log(
        `    ✓ ${duration.toFixed(0)}s | fraud=${metrics.fraudExposure} | ` +
          `MR=${metrics.maliciousRoutingRate.toFixed(1)}%`,
      );
    } catch (err) {
      const duration = (Date.now() - cellStart) / 1000;
      console.error(`    ✗ FAILED (${duration.toFixed(0)}s): ${err}`);
      const failResult = {
        networkSize: NETWORK_SIZE,
        policy: POLICY,
        attack: ATTACK,
        seed,
        thresholdMode: "p75-active",
        fraudExposure: -1,
        maliciousRoutingRate: -1,
        honestRoutingRate: -1,
        successRate: -1,
        totalJobs: 0,
        duration,
        error: true,
        errorMessage: String(err).slice(0, 500),
        timestamp: new Date().toISOString(),
      };
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(failResult) + "\n", "utf-8");
    }

    await cleanup();
    if (typeof global.gc === "function") global.gc();
  }

  const totalElapsed = ((Date.now() - startTime) / 1000 / 60).toFixed(1);

  // Summary + decision
  const validFraud = fraudList.filter((x) => x >= 0);
  const validMR = mrList.filter((x) => x >= 0);
  const meanFraud = validFraud.length > 0 ? validFraud.reduce((a, b) => a + b, 0) / validFraud.length : -1;
  const meanMR = validMR.length > 0 ? validMR.reduce((a, b) => a + b, 0) / validMR.length : -1;

  console.log("\n" + "═".repeat(70));
  console.log(`  Done in ${totalElapsed} min — ${validFraud.length}/${SEEDS.length} seeds completed`);
  console.log("═".repeat(70));
  console.log(`  Fraud values        : ${validFraud.join(", ")}`);
  console.log(`  Mean fraud (new p75): ${meanFraud.toFixed(1)} sats`);
  console.log(`  Mean MR (new p75)   : ${meanMR.toFixed(1)}%`);
  console.log(`  Synthetic baseline  : 87.9 sats fraud, 27.5% MR (absolute-650 threshold)`);
  console.log("");

  // Decision rule
  let decision: string;
  if (meanFraud < 10) {
    decision = "REVERT — new threshold produced fraud < 10 sats. Keep absolute-650 and footnote.";
  } else if (meanFraud > 300) {
    decision = "REVERT — new threshold produced fraud > 300 sats. Too volatile; keep absolute-650.";
  } else if (meanFraud >= 50 && meanFraud <= 150) {
    decision = "KEEP — new threshold produced qualitatively similar fraud range. Commit the change.";
  } else {
    decision = "BORDERLINE — fraud is " + meanFraud.toFixed(1) + " sats (outside [50, 150] but not pathological). Manual review.";
  }
  console.log(`  Decision: ${decision}`);
  console.log("═".repeat(70) + "\n");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
