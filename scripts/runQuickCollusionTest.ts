/**
 * scripts/runQuickCollusionTest.ts
 *
 * Quick validation: Run a single TRACE collusion-ring experiment at N=1000
 * to verify the v4.3 fixes (dual-CUSUM, co-failure propagation, lowered
 * spectral participation threshold) reduce fraud exposure.
 *
 * Expected improvement: 78.7 sats (prior) → <30 sats (target)
 *
 * Usage:
 *   npx tsx scripts/runQuickCollusionTest.ts
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import { applyGhostModuleFlags } from "../src/lib/trace/config";

async function main() {
  console.log("═".repeat(70));
  console.log("  v4.3 COLLUSION-RING VALIDATION — N=1000, seed=42");
  console.log("═".repeat(70));
  console.log("");
  console.log("  Fixes under test:");
  console.log("    1. Dual-CUSUM (K₂=0.90, H₂=2.5) — catches 15% failure rate");
  console.log("    2. Co-failure correlation propagation — catches invisible ring agents");
  console.log("    3. Lowered spectral participation threshold (0.5 → 0.3)");
  console.log("");
  console.log("  Prior performance: TRACE = 78.7 sats avg fraud");
  console.log("  Target: < 30 sats (beat REPUTATION's 18 sats or close)");
  console.log("");

  // Apply publication preset (ghost modules off)
  applyGhostModuleFlags({ TEMPORAL_ENABLED: false, CAUSAL_ENABLED: false });

  const config = {
    ...DEFAULT_CONFIG,
    policy: "TRACE" as const,
    attack: "collusion-ring" as const,
    agents: 1000,
    maliciousRatio: 0.2,
    seed: 42,
    rounds: 60,
    jobsPerRound: 5,
  };

  console.log("  Running experiment...\n");
  const t0 = Date.now();

  const resultsDir = await runExperiment(config);

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\n  Experiment complete in ${elapsed}s`);
  console.log(`  Results: ${resultsDir}`);

  // Read the results
  const fs = await import("node:fs");
  const path = await import("node:path");
  const summaryPath = path.join(resultsDir, "summary.json");

  if (fs.existsSync(summaryPath)) {
    const summary = JSON.parse(fs.readFileSync(summaryPath, "utf-8"));
    console.log("\n" + "─".repeat(70));
    console.log("  RESULTS");
    console.log("─".repeat(70));
    console.log(`  Fraud Exposure:        ${summary.fraudExposure ?? summary.totalFraudExposure ?? "N/A"} sats`);
    console.log(`  Malicious Routing:     ${(summary.maliciousRoutingRate ?? 0).toFixed(2)}%`);
    console.log(`  Honest Routing:        ${(summary.honestRoutingRate ?? 0).toFixed(2)}%`);
    console.log(`  Default Count:         ${summary.defaultCount ?? "N/A"}`);

    const fraud = summary.fraudExposure ?? summary.totalFraudExposure ?? 999;
    const priorFraud = 68; // seed 42 prior result
    const repFraud = 10;   // REPUTATION seed 42 result

    console.log("\n" + "─".repeat(70));
    console.log("  COMPARISON");
    console.log("─".repeat(70));
    console.log(`  Prior TRACE (v2.9):    ${priorFraud} sats`);
    console.log(`  Current TRACE (v4.3):  ${fraud} sats`);
    console.log(`  REPUTATION baseline:   ${repFraud} sats`);
    console.log(`  Improvement:           ${((1 - fraud / priorFraud) * 100).toFixed(1)}%`);

    if (fraud < repFraud) {
      console.log("\n  ✅ TRACE BEATS REPUTATION!");
    } else if (fraud < priorFraud) {
      console.log(`\n  ⚠ Improved but still behind REPUTATION (${fraud} vs ${repFraud})`);
    } else {
      console.log(`\n  ❌ No improvement (${fraud} vs prior ${priorFraud})`);
    }
  }

  console.log("\n" + "═".repeat(70));
  process.exit(0);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
