/**
 * scripts/runAllPoliciesComparison.ts
 *
 * Runs all 4 policies on collusion-ring at N=1000, 30% malicious, seed=42.
 * DB cleaned between each experiment.
 *
 * Usage:
 *   npx tsx scripts/runAllPoliciesComparison.ts
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import { applyGhostModuleFlags } from "../src/lib/trace/config";
import { prisma } from "../src/lib/db";
import type { RoutingPolicy } from "../src/lib/trace/config";

const POLICIES: RoutingPolicy[] = ["TRACE", "REPUTATION", "PRICE", "EIGENTRUST"];

async function cleanDatabase() {
  await prisma.scoreHistory.deleteMany({});
  await prisma.economicEvent.deleteMany({});
  await prisma.trustEdge.deleteMany({});
  await prisma.job.deleteMany({});
  await prisma.provider.deleteMany({});
  await prisma.buyer.deleteMany({});
}

async function main() {
  console.log("═".repeat(70));
  console.log("  ALL POLICIES — collusion-ring | N=1000 | 30% malicious | seed=42");
  console.log("  (DB cleaned between each experiment)");
  console.log("═".repeat(70));
  console.log("");

  applyGhostModuleFlags({ TEMPORAL_ENABLED: false, CAUSAL_ENABLED: false });

  const results: Array<{ policy: string; fraud: number; mr: number; dur: number }> = [];

  for (const policy of POLICIES) {
    console.log(`\n  ── Cleaning DB...`);
    await cleanDatabase();
    console.log(`  ── Running ${policy} on collusion-ring...`);
    const t0 = Date.now();

    try {
      await runExperiment({
        ...DEFAULT_CONFIG,
        policy,
        attack: "collusion-ring" as const,
        agents: 1000,
        maliciousRatio: 0.30,
        seed: 42,
        rounds: 60,
        jobsPerRound: 5,
      });
      const elapsed = (Date.now() - t0) / 1000;
      results.push({ policy, fraud: -1, mr: -1, dur: elapsed });
    } catch (err) {
      const elapsed = (Date.now() - t0) / 1000;
      console.log(`     ❌ ${err instanceof Error ? err.message.slice(0, 100) : "error"}`);
      results.push({ policy, fraud: -1, mr: -1, dur: elapsed });
    }
  }

  console.log("\n\n" + "═".repeat(70));
  console.log("  DONE — check RESULTS blocks above for fraud/MR numbers");
  console.log("═".repeat(70));
  await prisma.$disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error("Fatal:", err);
  await prisma.$disconnect();
  process.exit(1);
});
