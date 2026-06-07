/**
 * Full Verification Test Suite
 * 
 * Runs comprehensive verification across multiple network sizes:
 * - N=100: 4 attacks × 3 seeds = 12 experiments
 * - N=500: 4 attacks × 3 seeds = 12 experiments  
 * - N=1000: 4 attacks × 3 seeds = 12 experiments
 * 
 * Total: 36 experiments + stability checks + baseline verification
 */

import { 
  runExperiment, 
  runStabilityChecks, 
  verifyBaselineIntegrity, 
  validateResults,
  type ExperimentConfig,
  DEFAULT_CONFIG 
} from "../src/lib/trace/experiments/runner";
import type { AttackType } from "../src/lib/trace/attacks";
import * as fs from "fs";
import * as path from "path";

// ─── Configuration ────────────────────────────────────────────────────────────

const NETWORK_SIZES = [100, 500, 1000];
const ATTACK_TYPES: AttackType[] = [
  "strategic-default",
  "collusion-ring",
  "sybil-cluster",
  "economic-whitewashing"
];
const SEEDS = [42, 43, 44];
const MALICIOUS_RATIO = 0.2;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;

// ─── Results Tracking ─────────────────────────────────────────────────────────

interface TestResult {
  networkSize: number;
  attack: AttackType;
  seed: number;
  experimentId: string;
  status: "success" | "failed" | "skipped";
  error?: string;
  duration: number;
  fraudExposure?: number;
  maliciousRoutingRate?: number;
  recoveryTime?: number;
}

const results: TestResult[] = [];
const startTime = Date.now();

// ─── Helper Functions ─────────────────────────────────────────────────────────

function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  
  if (hours > 0) {
    return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
  } else if (minutes > 0) {
    return `${minutes}m ${seconds % 60}s`;
  } else {
    return `${seconds}s`;
  }
}

function printProgress(current: number, total: number, result: TestResult) {
  const percent = ((current / total) * 100).toFixed(1);
  const status = result.status === "success" ? "✅" : result.status === "failed" ? "❌" : "⏭️";
  
  console.log(
    `[${current}/${total}] ${status} N=${result.networkSize} ` +
    `${result.attack} seed=${result.seed} (${formatDuration(result.duration)})`
  );
  
  if (result.status === "success" && result.fraudExposure !== undefined) {
    console.log(
      `    Fraud: ${result.fraudExposure} sats | ` +
      `Mal. Routing: ${(result.maliciousRoutingRate! * 100).toFixed(1)}% | ` +
      `Recovery: ${result.recoveryTime} rounds`
    );
  }
  
  if (result.status === "failed") {
    console.log(`    Error: ${result.error}`);
  }
}

function saveResults() {
  const outputDir = path.join(process.cwd(), "verification_results");
  fs.mkdirSync(outputDir, { recursive: true });
  
  // Save JSON
  const jsonPath = path.join(outputDir, `verification_${Date.now()}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify({
    timestamp: new Date().toISOString(),
    totalDuration: Date.now() - startTime,
    networkSizes: NETWORK_SIZES,
    attackTypes: ATTACK_TYPES,
    seeds: SEEDS,
    results,
    summary: {
      total: results.length,
      success: results.filter(r => r.status === "success").length,
      failed: results.filter(r => r.status === "failed").length,
      skipped: results.filter(r => r.status === "skipped").length,
    }
  }, null, 2));
  
  // Save CSV
  const csvPath = path.join(outputDir, `verification_${Date.now()}.csv`);
  const csvHeader = "networkSize,attack,seed,status,duration,fraudExposure,maliciousRoutingRate,recoveryTime,error\n";
  const csvRows = results.map(r => 
    `${r.networkSize},${r.attack},${r.seed},${r.status},${r.duration},` +
    `${r.fraudExposure ?? ""},${r.maliciousRoutingRate ?? ""},${r.recoveryTime ?? ""},"${r.error ?? ""}"`
  ).join("\n");
  fs.writeFileSync(csvPath, csvHeader + csvRows);
  
  console.log(`\n📊 Results saved to:`);
  console.log(`   JSON: ${jsonPath}`);
  console.log(`   CSV:  ${csvPath}`);
}

function printSummary() {
  const totalDuration = Date.now() - startTime;
  const success = results.filter(r => r.status === "success").length;
  const failed = results.filter(r => r.status === "failed").length;
  const skipped = results.filter(r => r.status === "skipped").length;
  
  console.log("\n" + "═".repeat(80));
  console.log("  VERIFICATION SUMMARY");
  console.log("═".repeat(80));
  console.log(`  Total Experiments: ${results.length}`);
  console.log(`  ✅ Success: ${success}`);
  console.log(`  ❌ Failed: ${failed}`);
  console.log(`  ⏭️  Skipped: ${skipped}`);
  console.log(`  ⏱️  Total Duration: ${formatDuration(totalDuration)}`);
  console.log(`  📈 Avg Duration: ${formatDuration(totalDuration / results.length)}`);
  
  // Group by network size
  console.log("\n  Results by Network Size:");
  for (const n of NETWORK_SIZES) {
    const nResults = results.filter(r => r.networkSize === n);
    const nSuccess = nResults.filter(r => r.status === "success").length;
    const nFailed = nResults.filter(r => r.status === "failed").length;
    console.log(`    N=${n}: ${nSuccess}/${nResults.length} success, ${nFailed} failed`);
  }
  
  // Group by attack type
  console.log("\n  Results by Attack Type:");
  for (const attack of ATTACK_TYPES) {
    const aResults = results.filter(r => r.attack === attack);
    const aSuccess = aResults.filter(r => r.status === "success").length;
    const aFailed = aResults.filter(r => r.status === "failed").length;
    console.log(`    ${attack}: ${aSuccess}/${aResults.length} success, ${aFailed} failed`);
  }
  
  // Average metrics for successful runs
  const successfulResults = results.filter(r => r.status === "success" && r.fraudExposure !== undefined);
  if (successfulResults.length > 0) {
    const avgFraud = successfulResults.reduce((sum, r) => sum + r.fraudExposure!, 0) / successfulResults.length;
    const avgMalRouting = successfulResults.reduce((sum, r) => sum + r.maliciousRoutingRate!, 0) / successfulResults.length;
    const avgRecovery = successfulResults.reduce((sum, r) => sum + r.recoveryTime!, 0) / successfulResults.length;
    
    console.log("\n  Average Metrics (Successful Runs):");
    console.log(`    Fraud Exposure: ${avgFraud.toFixed(0)} sats`);
    console.log(`    Malicious Routing Rate: ${(avgMalRouting * 100).toFixed(1)}%`);
    console.log(`    Recovery Time: ${avgRecovery.toFixed(1)} rounds`);
  }
  
  console.log("═".repeat(80) + "\n");
}

// ─── Main Verification Flow ───────────────────────────────────────────────────

async function main() {
  console.log("═".repeat(80));
  console.log("  TRACE FULL VERIFICATION TEST SUITE");
  console.log("═".repeat(80));
  console.log(`  Network Sizes: ${NETWORK_SIZES.join(", ")}`);
  console.log(`  Attack Types: ${ATTACK_TYPES.join(", ")}`);
  console.log(`  Seeds: ${SEEDS.join(", ")}`);
  console.log(`  Total Experiments: ${NETWORK_SIZES.length * ATTACK_TYPES.length * SEEDS.length}`);
  console.log("═".repeat(80) + "\n");

  try {
    // ─── Phase 1: Stability Checks ────────────────────────────────────
    console.log("🔍 Phase 1: Running Stability Checks...\n");
    
    for (const attack of ATTACK_TYPES) {
      try {
        console.log(`  Testing ${attack}...`);
        await runStabilityChecks(attack);
      } catch (error) {
        console.error(`  ❌ Stability check failed for ${attack}:`, error);
        throw error;
      }
    }
    
    console.log("✅ All stability checks passed!\n");

    // ─── Phase 2: Baseline Integrity ──────────────────────────────────
    console.log("🔍 Phase 2: Verifying Baseline Integrity...\n");
    
    try {
      await verifyBaselineIntegrity();
      console.log("✅ Baseline integrity verified!\n");
    } catch (error) {
      console.error("❌ Baseline integrity check failed:", error);
      throw error;
    }

    // ─── Phase 3: Full Experiment Matrix ──────────────────────────────
    console.log("🔍 Phase 3: Running Full Experiment Matrix...\n");
    
    let experimentCount = 0;
    const totalExperiments = NETWORK_SIZES.length * ATTACK_TYPES.length * SEEDS.length;
    
    for (const networkSize of NETWORK_SIZES) {
      console.log(`\n${"─".repeat(80)}`);
      console.log(`  Network Size: N=${networkSize}`);
      console.log(`${"─".repeat(80)}\n`);
      
      for (const attack of ATTACK_TYPES) {
        for (const seed of SEEDS) {
          experimentCount++;
          const expStartTime = Date.now();
          
          const config: ExperimentConfig = {
            ...DEFAULT_CONFIG,
            policy: "TRACE",
            attack,
            agents: networkSize,
            maliciousRatio: MALICIOUS_RATIO,
            seed,
            rounds: ROUNDS,
            jobsPerRound: JOBS_PER_ROUND,
            // Scale-aware: increase interaction window for large networks
            interactionHistoryWindowRounds: networkSize >= 500 ? 30 : undefined,
          };
          
          try {
            // Run experiment
            const resultsDir = await runExperiment(config);
            const experimentId = resultsDir.split(path.sep).pop()!;
            
            // Load metrics
            const metricsPath = path.join(resultsDir, "metrics.json");
            const metrics = JSON.parse(fs.readFileSync(metricsPath, "utf-8"));
            
            // Validate results
            await validateResults(experimentId, attack, MALICIOUS_RATIO);
            
            const result: TestResult = {
              networkSize,
              attack,
              seed,
              experimentId,
              status: "success",
              duration: Date.now() - expStartTime,
              fraudExposure: metrics.totalFraudExposureSats,
              maliciousRoutingRate: metrics.maliciousRoutingRate,
              recoveryTime: metrics.recoveryTimeRounds,
            };
            
            results.push(result);
            printProgress(experimentCount, totalExperiments, result);
            
          } catch (error) {
            const result: TestResult = {
              networkSize,
              attack,
              seed,
              experimentId: `failed_${networkSize}_${attack}_${seed}`,
              status: "failed",
              duration: Date.now() - expStartTime,
              error: error instanceof Error ? error.message : String(error),
            };
            
            results.push(result);
            printProgress(experimentCount, totalExperiments, result);
            
            // Continue with other experiments even if one fails
            console.log("  ⚠️  Continuing with remaining experiments...\n");
          }
        }
      }
    }

    // ─── Phase 4: Save and Summarize ──────────────────────────────────
    saveResults();
    printSummary();
    
    // Exit with error if any experiments failed
    const failedCount = results.filter(r => r.status === "failed").length;
    if (failedCount > 0) {
      console.error(`\n❌ ${failedCount} experiments failed. See results for details.`);
      process.exit(1);
    } else {
      console.log("\n✅ All experiments completed successfully!");
      process.exit(0);
    }
    
  } catch (error) {
    console.error("\n❌ Verification suite failed:", error);
    saveResults();
    printSummary();
    process.exit(1);
  }
}

// ─── Run ──────────────────────────────────────────────────────────────────────

main().catch(error => {
  console.error("Fatal error:", error);
  process.exit(1);
});
