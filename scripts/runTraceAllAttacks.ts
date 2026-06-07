/**
 * scripts/runTraceAllAttacks.ts
 *
 * Runs TRACE-full on all attack types at N=1000, 30% malicious, seed=42.
 * Cleans the database between each experiment for isolation.
 *
 * Usage:
 *   npx tsx scripts/runTraceAllAttacks.ts
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import { applyGhostModuleFlags } from "../src/lib/trace/config";
import { prisma } from "../src/lib/db";

const ATTACKS = [
  "strategic-default",
  "collusion-ring",
  "sybil-cluster",
  "economic-whitewashing",
] as const;

interface Result {
  attack: string;
  fraudExposure: number;
  maliciousRoutingRate: number;
  successRate: number;
  duration: number;
}

async function cleanDatabase() {
  // Delete all simulation data in correct order (foreign key constraints)
  await prisma.scoreHistory.deleteMany({});
  await prisma.economicEvent.deleteMany({});
  await prisma.trustEdge.deleteMany({});
  await prisma.job.deleteMany({});
  await prisma.provider.deleteMany({});
  await prisma.buyer.deleteMany({});
}

async function main() {
  console.log("═".repeat(70));
  console.log("  TRACE-full ALL ATTACKS — N=1000, 30% malicious, seed=42");
  console.log("  (DB cleaned between each experiment)");
  console.log("═".repeat(70));
  console.log("");

  applyGhostModuleFlags({ TEMPORAL_ENABLED: false, CAUSAL_ENABLED: false });

  const results: Result[] = [];

  for (const attack of ATTACKS) {
    // Clean DB before each experiment
    console.log(`\n  ── Cleaning DB...`);
    await cleanDatabase();
    console.log(`  ── Running ${attack}...`);
    const t0 = Date.now();

    const config = {
      ...DEFAULT_CONFIG,
      policy: "TRACE" as const,
      attack,
      agents: 1000,
      maliciousRatio: 0.30,
      seed: 42,
      rounds: 60,
      jobsPerRound: 5,
    };

    try {
      const resultsDir = await runExperiment(config);
      const elapsed = (Date.now() - t0) / 1000;

      // Parse from console output (runner prints RESULTS block)
      const fs = await import("node:fs");
      const path = await import("node:path");

      // Read the experiment log to extract metrics
      const files = fs.readdirSync(resultsDir);
      const metricsFile = files.find((f: string) => f === "metrics.json");

      let fraudExposure = -1;
      let maliciousRoutingRate = -1;
      let successRate = -1;

      if (metricsFile) {
        const metrics = JSON.parse(fs.readFileSync(path.join(resultsDir, metricsFile), "utf-8"));
        fraudExposure = metrics.totalFraudExposure ?? metrics.fraudExposure ?? -1;
        maliciousRoutingRate = metrics.maliciousRoutingRate ?? -1;
        successRate = metrics.overallSuccessRate ?? -1;
      }

      results.push({ attack, fraudExposure, maliciousRoutingRate, successRate, duration: elapsed });
      console.log(`     ✓ fraud=${fraudExposure} MR=${maliciousRoutingRate >= 0 ? (maliciousRoutingRate*100).toFixed(1) + '%' : 'N/A'} dur=${elapsed.toFixed(0)}s`);
    } catch (err) {
      const elapsed = (Date.now() - t0) / 1000;
      console.log(`     ❌ ${err instanceof Error ? err.message.slice(0, 100) : "unknown error"}`);
      results.push({ attack, fraudExposure: -1, maliciousRoutingRate: -1, successRate: -1, duration: elapsed });
    }
  }

  // Print table
  console.log("\n\n" + "═".repeat(70));
  console.log("  TRACE-full RESULTS — N=1000 | 30% malicious | seed=42");
  console.log("═".repeat(70));
  console.log("");
  console.log("  Attack                      │ Fraud (sats) │ Mal.Routing │ Success");
  console.log("  ────────────────────────────┼──────────────┼─────────────┼────────");

  for (const r of results) {
    const atk = r.attack.padEnd(28);
    const fraud = r.fraudExposure >= 0 ? r.fraudExposure.toString().padStart(6) : "  FAIL";
    const mr = r.maliciousRoutingRate >= 0 ? (r.maliciousRoutingRate * 100).toFixed(1).padStart(7) + "%" : "    FAIL";
    const sr = r.successRate >= 0 ? (r.successRate * 100).toFixed(1).padStart(6) + "%" : "  FAIL";
    console.log(`  ${atk}│ ${fraud}       │ ${mr}    │ ${sr}`);
  }

  console.log("\n" + "═".repeat(70));
  await prisma.$disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error("Fatal:", err);
  await prisma.$disconnect();
  process.exit(1);
});
