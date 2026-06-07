/**
 * scripts/runV43CollusionComparison.ts
 *
 * v4.3 Collusion-Ring Comparison — All 4 baselines at N=1000, 30% malicious.
 *
 * Runs: TRACE, REPUTATION, PRICE, EIGENTRUST × collusion-ring × seed=42
 * Compares fraud exposure, malicious routing rate, honest routing rate.
 *
 * Usage:
 *   npx tsx scripts/runV43CollusionComparison.ts
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import { applyGhostModuleFlags } from "../src/lib/trace/config";
import type { RoutingPolicy } from "../src/lib/trace/config";

interface Result {
  policy: string;
  fraudExposure: number;
  maliciousRoutingRate: number;
  honestRoutingRate: number;
  duration: number;
}

async function main() {
  console.log("═".repeat(70));
  console.log("  v4.3 COLLUSION-RING COMPARISON — N=1000, 30% malicious, seed=42");
  console.log("═".repeat(70));
  console.log("");
  console.log("  Policies: TRACE, REPUTATION, PRICE, EIGENTRUST");
  console.log("  Attack:   collusion-ring");
  console.log("  N=1000, maliciousRatio=0.30, rounds=60, jobsPerRound=5");
  console.log("");

  // Apply publication preset (ghost modules off)
  applyGhostModuleFlags({ TEMPORAL_ENABLED: false, CAUSAL_ENABLED: false });

  const policies: RoutingPolicy[] = ["TRACE", "REPUTATION", "PRICE", "EIGENTRUST"];
  const results: Result[] = [];

  for (const policy of policies) {
    console.log(`\n  ── Running ${policy}...`);
    const t0 = Date.now();

    const config = {
      ...DEFAULT_CONFIG,
      policy,
      attack: "collusion-ring" as const,
      agents: 1000,
      maliciousRatio: 0.30,
      seed: 42,
      rounds: 60,
      jobsPerRound: 5,
    };

    try {
      const resultsDir = await runExperiment(config);
      const elapsed = (Date.now() - t0) / 1000;

      // Read summary
      const fs = await import("node:fs");
      const path = await import("node:path");
      const summaryPath = path.join(resultsDir, "summary.json");

      if (fs.existsSync(summaryPath)) {
        const summary = JSON.parse(fs.readFileSync(summaryPath, "utf-8"));
        const result: Result = {
          policy,
          fraudExposure: summary.fraudExposure ?? summary.totalFraudExposure ?? 0,
          maliciousRoutingRate: summary.maliciousRoutingRate ?? 0,
          honestRoutingRate: summary.honestRoutingRate ?? 0,
          duration: elapsed,
        };
        results.push(result);
        console.log(`     ✓ fraud=${result.fraudExposure} sats, malRouting=${result.maliciousRoutingRate.toFixed(1)}%, dur=${elapsed.toFixed(1)}s`);
      } else {
        console.log(`     ⚠ No summary.json found at ${summaryPath}`);
        results.push({ policy, fraudExposure: -1, maliciousRoutingRate: -1, honestRoutingRate: -1, duration: elapsed });
      }
    } catch (err) {
      const elapsed = (Date.now() - t0) / 1000;
      console.log(`     ❌ FAILED: ${err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200)}`);
      results.push({ policy, fraudExposure: -1, maliciousRoutingRate: -1, honestRoutingRate: -1, duration: elapsed });
    }
  }

  // Print comparison table
  console.log("\n\n" + "═".repeat(70));
  console.log("  RESULTS — collusion-ring | N=1000 | 30% malicious | seed=42");
  console.log("═".repeat(70));
  console.log("");
  console.log("  ┌────────────────┬───────────────┬──────────────────┬─────────────────┬──────────┐");
  console.log("  │ Policy         │ Fraud (sats)  │ Mal. Routing (%) │ Honest Rte (%)  │ Time (s) │");
  console.log("  ├────────────────┼───────────────┼──────────────────┼─────────────────┼──────────┤");

  for (const r of results) {
    const fraud = r.fraudExposure >= 0 ? r.fraudExposure.toString().padStart(6) : "  FAIL";
    const malR = r.maliciousRoutingRate >= 0 ? r.maliciousRoutingRate.toFixed(1).padStart(10) : "      FAIL";
    const honR = r.honestRoutingRate >= 0 ? r.honestRoutingRate.toFixed(1).padStart(10) : "      FAIL";
    const dur = r.duration.toFixed(1).padStart(6);
    console.log(`  │ ${r.policy.padEnd(14)} │ ${fraud}        │ ${malR}         │ ${honR}        │ ${dur}   │`);
  }

  console.log("  └────────────────┴───────────────┴──────────────────┴─────────────────┴──────────┘");

  // Comparison with prior results
  const traceResult = results.find(r => r.policy === "TRACE");
  const repResult = results.find(r => r.policy === "REPUTATION");

  if (traceResult && repResult && traceResult.fraudExposure >= 0 && repResult.fraudExposure >= 0) {
    console.log("\n  ── COMPARISON WITH PRIOR ──");
    console.log(`  Prior TRACE (v2.9, 20% mal):  68 sats`);
    console.log(`  Current TRACE (v4.3, 30% mal): ${traceResult.fraudExposure} sats`);
    console.log(`  REPUTATION (30% mal):          ${repResult.fraudExposure} sats`);

    if (traceResult.fraudExposure <= repResult.fraudExposure) {
      console.log("\n  ✅ TRACE BEATS OR MATCHES REPUTATION!");
    } else {
      const gap = ((traceResult.fraudExposure / repResult.fraudExposure - 1) * 100).toFixed(0);
      console.log(`\n  ⚠ TRACE still ${gap}% behind REPUTATION`);
    }
  }

  console.log("\n" + "═".repeat(70));
  process.exit(0);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
