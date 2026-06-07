/**
 * Run Stability Checks Only
 * 
 * Quick smoke test to verify system stability without running full experiments.
 */

import { runStabilityChecks } from "../src/lib/trace/experiments/runner";
import type { AttackType } from "../src/lib/trace/attacks";

const ATTACK_TYPES: AttackType[] = [
  "strategic-default",
  "collusion-ring",
  "sybil-cluster",
  "economic-whitewashing"
];

async function main() {
  console.log("═".repeat(80));
  console.log("  TRACE STABILITY CHECKS");
  console.log("═".repeat(80));
  console.log(`  Testing ${ATTACK_TYPES.length} attack types`);
  console.log("═".repeat(80) + "\n");

  let passed = 0;
  let failed = 0;

  for (const attack of ATTACK_TYPES) {
    try {
      console.log(`\n🔍 Testing ${attack}...`);
      await runStabilityChecks(attack);
      passed++;
    } catch (error) {
      console.error(`\n❌ Stability check failed for ${attack}:`, error);
      failed++;
    }
  }

  console.log("\n" + "═".repeat(80));
  console.log("  SUMMARY");
  console.log("═".repeat(80));
  console.log(`  ✅ Passed: ${passed}/${ATTACK_TYPES.length}`);
  console.log(`  ❌ Failed: ${failed}/${ATTACK_TYPES.length}`);
  console.log("═".repeat(80) + "\n");

  if (failed > 0) {
    console.error(`\n❌ ${failed} stability checks failed.`);
    process.exit(1);
  } else {
    console.log("\n✅ All stability checks passed!");
    process.exit(0);
  }
}

main().catch(error => {
  console.error("Fatal error:", error);
  process.exit(1);
});
