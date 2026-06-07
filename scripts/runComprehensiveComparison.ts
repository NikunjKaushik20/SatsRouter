/**
 * Comprehensive Comparison Script
 * 
 * Runs all 4 attacks against all 3 policies (PRICE, REPUTATION, TRACE)
 * at N=1000 with 3 seeds (42, 43, 44) and generates comparison tables.
 * 
 * Total experiments: 4 attacks × 3 policies × 3 seeds = 36 experiments
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import type { AttackType } from "../src/lib/trace/attacks";

type Policy = "TRACE" | "REPUTATION" | "PRICE" | "EIGENTRUST";
import { prisma } from "../src/lib/db";
import * as fs from "fs";
import * as path from "path";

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

const ATTACKS: AttackType[] = [
  "strategic-default",
  "collusion-ring",
  "sybil-cluster",
  "economic-whitewashing"
];

const POLICIES: Policy[] = ["PRICE", "REPUTATION", "TRACE"];
const SEEDS = [42, 43, 44];
const NETWORK_SIZE = 1000;

async function runSingleExperiment(
  attack: AttackType,
  policy: Policy,
  seed: number
): Promise<ExperimentResult> {
  console.log(`\n${"=".repeat(80)}`);
  console.log(`Running: ${policy} vs ${attack} (seed=${seed}, N=${NETWORK_SIZE})`);
  console.log("=".repeat(80));

  const startTime = Date.now();

  const config = {
    ...DEFAULT_CONFIG,
    policy,
    attack,
    agents: NETWORK_SIZE,
    maliciousRatio: 0.2,
    seed,
    rounds: 60,
    jobsPerRound: 5,
  };

  const resultsDir = await runExperiment(config);
  const duration = (Date.now() - startTime) / 1000;

  // Collect metrics
  const maliciousProviders = await prisma.provider.findMany({
    where: {
      isActive: true,
      name: { contains: "[M]" }
    },
    select: { 
      id: true, 
      traceScore: true,
      reputationScore: true
    }
  });

  const honestProviders = await prisma.provider.findMany({
    where: {
      isActive: true,
      name: { not: { contains: "[M]" } }
    },
    select: { 
      id: true, 
      traceScore: true,
      reputationScore: true
    }
  });

  const maliciousIds = new Set(maliciousProviders.map(p => p.id));

  const jobs = await prisma.job.findMany({
    where: { buyerId: "experiment-buyer" },
    select: { 
      providerId: true, 
      status: true,
      priceSats: true
    }
  });

  const maliciousJobs = jobs.filter(j => maliciousIds.has(j.providerId));
  const honestJobs = jobs.filter(j => !maliciousIds.has(j.providerId));
  const failedMaliciousJobs = maliciousJobs.filter(j => j.status === "failed");

  const fraudExposure = failedMaliciousJobs.reduce((sum, j) => sum + j.priceSats, 0);
  const maliciousRoutingRate = (maliciousJobs.length / jobs.length) * 100;
  const honestRoutingRate = (honestJobs.length / jobs.length) * 100;

  // Calculate average scores based on policy
  let avgMaliciousScore = 0;
  let avgHonestScore = 0;

  if (policy === "TRACE") {
    avgMaliciousScore = maliciousProviders.reduce((sum, p) => sum + p.traceScore, 0) / maliciousProviders.length;
    avgHonestScore = honestProviders.reduce((sum, p) => sum + p.traceScore, 0) / honestProviders.length;
  } else if (policy === "REPUTATION") {
    avgMaliciousScore = maliciousProviders.reduce((sum, p) => sum + p.reputationScore, 0) / maliciousProviders.length;
    avgHonestScore = honestProviders.reduce((sum, p) => sum + p.reputationScore, 0) / honestProviders.length;
  } else {
    // PRICE policy doesn't use scores
    avgMaliciousScore = 0;
    avgHonestScore = 0;
  }

  console.log(`✓ Complete in ${duration.toFixed(1)}s`);
  console.log(`  Fraud: ${fraudExposure} sats`);
  console.log(`  Malicious routing: ${maliciousRoutingRate.toFixed(1)}%`);
  console.log(`  Honest routing: ${honestRoutingRate.toFixed(1)}%`);

  return {
    attack,
    policy,
    seed,
    networkSize: NETWORK_SIZE,
    fraudExposure,
    maliciousRoutingRate,
    honestRoutingRate,
    avgMaliciousScore,
    avgHonestScore,
    totalJobs: jobs.length,
    duration,
    resultsDir
  };
}

async function runAllExperiments(): Promise<ExperimentResult[]> {
  const results: ExperimentResult[] = [];
  let completed = 0;
  const total = ATTACKS.length * POLICIES.length * SEEDS.length;

  console.log(`\n${"=".repeat(80)}`);
  console.log(`COMPREHENSIVE COMPARISON TEST SUITE`);
  console.log(`${"=".repeat(80)}`);
  console.log(`Total experiments: ${total}`);
  console.log(`Network size: N=${NETWORK_SIZE}`);
  console.log(`Attacks: ${ATTACKS.join(", ")}`);
  console.log(`Policies: ${POLICIES.join(", ")}`);
  console.log(`Seeds: ${SEEDS.join(", ")}`);
  console.log(`${"=".repeat(80)}\n`);

  for (const attack of ATTACKS) {
    for (const policy of POLICIES) {
      for (const seed of SEEDS) {
        try {
          const result = await runSingleExperiment(attack, policy, seed);
          results.push(result);
          completed++;
          console.log(`\nProgress: ${completed}/${total} (${((completed/total)*100).toFixed(1)}%)\n`);
        } catch (error) {
          console.error(`\n❌ FAILED: ${policy} vs ${attack} (seed=${seed})`);
          console.error(`Error: ${error}`);
          // Continue with next experiment
        }
      }
    }
  }

  return results;
}

function generateComparisonTables(results: ExperimentResult[]): string {
  let output = "";

  output += "# COMPREHENSIVE COMPARISON: TRACE vs REPUTATION vs PRICE\n\n";
  output += `**Network Size**: N=${NETWORK_SIZE}\n`;
  output += `**Seeds**: ${SEEDS.join(", ")}\n`;
  output += `**Total Experiments**: ${results.length}\n\n`;
  output += "---\n\n";

  // Table 1: Fraud Exposure by Attack and Policy
  output += "## Table 1: Fraud Exposure (sats)\n\n";
  output += "| Attack | Seed | PRICE | REPUTATION | TRACE | TRACE vs REP | TRACE vs PRICE |\n";
  output += "|--------|------|-------|------------|-------|--------------|----------------|\n";

  for (const attack of ATTACKS) {
    for (const seed of SEEDS) {
      const priceResult = results.find(r => r.attack === attack && r.policy === "PRICE" && r.seed === seed);
      const repResult = results.find(r => r.attack === attack && r.policy === "REPUTATION" && r.seed === seed);
      const traceResult = results.find(r => r.attack === attack && r.policy === "TRACE" && r.seed === seed);

      const priceFraud = priceResult?.fraudExposure ?? 0;
      const repFraud = repResult?.fraudExposure ?? 0;
      const traceFraud = traceResult?.fraudExposure ?? 0;

      const vsRep = repFraud > 0 ? `${((traceFraud/repFraud)*100).toFixed(0)}%` : "N/A";
      const vsPrice = priceFraud > 0 ? `${((traceFraud/priceFraud)*100).toFixed(0)}%` : "N/A";

      output += `| ${attack} | ${seed} | ${priceFraud} | ${repFraud} | ${traceFraud} | ${vsRep} | ${vsPrice} |\n`;
    }
  }

  // Table 2: Malicious Routing Rate by Attack and Policy
  output += "\n## Table 2: Malicious Routing Rate (%)\n\n";
  output += "| Attack | Seed | PRICE | REPUTATION | TRACE | TRACE vs REP | TRACE vs PRICE |\n";
  output += "|--------|------|-------|------------|-------|--------------|----------------|\n";

  for (const attack of ATTACKS) {
    for (const seed of SEEDS) {
      const priceResult = results.find(r => r.attack === attack && r.policy === "PRICE" && r.seed === seed);
      const repResult = results.find(r => r.attack === attack && r.policy === "REPUTATION" && r.seed === seed);
      const traceResult = results.find(r => r.attack === attack && r.policy === "TRACE" && r.seed === seed);

      const priceRouting = priceResult?.maliciousRoutingRate ?? 0;
      const repRouting = repResult?.maliciousRoutingRate ?? 0;
      const traceRouting = traceResult?.maliciousRoutingRate ?? 0;

      const vsRep = repRouting > 0 ? `${((traceRouting/repRouting)*100).toFixed(0)}%` : "N/A";
      const vsPrice = priceRouting > 0 ? `${((traceRouting/priceRouting)*100).toFixed(0)}%` : "N/A";

      output += `| ${attack} | ${seed} | ${priceRouting.toFixed(1)} | ${repRouting.toFixed(1)} | ${traceRouting.toFixed(1)} | ${vsRep} | ${vsPrice} |\n`;
    }
  }

  // Table 3: Aggregate Statistics by Attack
  output += "\n## Table 3: Aggregate Statistics by Attack (Average across 3 seeds)\n\n";
  output += "| Attack | Metric | PRICE | REPUTATION | TRACE | TRACE Improvement |\n";
  output += "|--------|--------|-------|------------|-------|-------------------|\n";

  for (const attack of ATTACKS) {
    const priceResults = results.filter(r => r.attack === attack && r.policy === "PRICE");
    const repResults = results.filter(r => r.attack === attack && r.policy === "REPUTATION");
    const traceResults = results.filter(r => r.attack === attack && r.policy === "TRACE");

    const avgPriceFraud = priceResults.reduce((sum, r) => sum + r.fraudExposure, 0) / priceResults.length;
    const avgRepFraud = repResults.reduce((sum, r) => sum + r.fraudExposure, 0) / repResults.length;
    const avgTraceFraud = traceResults.reduce((sum, r) => sum + r.fraudExposure, 0) / traceResults.length;

    const avgPriceRouting = priceResults.reduce((sum, r) => sum + r.maliciousRoutingRate, 0) / priceResults.length;
    const avgRepRouting = repResults.reduce((sum, r) => sum + r.maliciousRoutingRate, 0) / repResults.length;
    const avgTraceRouting = traceResults.reduce((sum, r) => sum + r.maliciousRoutingRate, 0) / traceResults.length;

    const fraudImprovement = avgRepFraud > 0 ? `${(((avgRepFraud - avgTraceFraud) / avgRepFraud) * 100).toFixed(1)}%` : "N/A";
    const routingImprovement = avgRepRouting > 0 ? `${(((avgRepRouting - avgTraceRouting) / avgRepRouting) * 100).toFixed(1)}%` : "N/A";

    output += `| ${attack} | Fraud (sats) | ${avgPriceFraud.toFixed(0)} | ${avgRepFraud.toFixed(0)} | ${avgTraceFraud.toFixed(0)} | ${fraudImprovement} |\n`;
    output += `| ${attack} | Mal. Routing (%) | ${avgPriceRouting.toFixed(1)} | ${avgRepRouting.toFixed(1)} | ${avgTraceRouting.toFixed(1)} | ${routingImprovement} |\n`;
  }

  // Table 4: Overall Summary
  output += "\n## Table 4: Overall Summary (All attacks, all seeds)\n\n";
  
  const allPriceResults = results.filter(r => r.policy === "PRICE");
  const allRepResults = results.filter(r => r.policy === "REPUTATION");
  const allTraceResults = results.filter(r => r.policy === "TRACE");

  const totalPriceFraud = allPriceResults.reduce((sum, r) => sum + r.fraudExposure, 0);
  const totalRepFraud = allRepResults.reduce((sum, r) => sum + r.fraudExposure, 0);
  const totalTraceFraud = allTraceResults.reduce((sum, r) => sum + r.fraudExposure, 0);

  const avgPriceRouting = allPriceResults.reduce((sum, r) => sum + r.maliciousRoutingRate, 0) / allPriceResults.length;
  const avgRepRouting = allRepResults.reduce((sum, r) => sum + r.maliciousRoutingRate, 0) / allRepResults.length;
  const avgTraceRouting = allTraceResults.reduce((sum, r) => sum + r.maliciousRoutingRate, 0) / allTraceResults.length;

  output += "| Metric | PRICE | REPUTATION | TRACE | TRACE vs REP |\n";
  output += "|--------|-------|------------|-------|-------------|\n";
  output += `| Total Fraud (sats) | ${totalPriceFraud} | ${totalRepFraud} | ${totalTraceFraud} | ${((totalTraceFraud/totalRepFraud)*100).toFixed(0)}% |\n`;
  output += `| Avg Mal. Routing (%) | ${avgPriceRouting.toFixed(1)} | ${avgRepRouting.toFixed(1)} | ${avgTraceRouting.toFixed(1)} | ${((avgTraceRouting/avgRepRouting)*100).toFixed(0)}% |\n`;
  output += `| Fraud Reduction vs REP | - | - | ${totalRepFraud - totalTraceFraud} sats | ${(((totalRepFraud - totalTraceFraud)/totalRepFraud)*100).toFixed(1)}% |\n`;
  output += `| Routing Reduction vs REP | - | - | ${(avgRepRouting - avgTraceRouting).toFixed(1)}% | ${(((avgRepRouting - avgTraceRouting)/avgRepRouting)*100).toFixed(1)}% |\n`;

  // Key Findings
  output += "\n## Key Findings\n\n";

  // Find best and worst performing attacks for TRACE
  const attackPerformance = ATTACKS.map(attack => {
    const repResults = results.filter(r => r.attack === attack && r.policy === "REPUTATION");
    const traceResults = results.filter(r => r.attack === attack && r.policy === "TRACE");

    const avgRepFraud = repResults.reduce((sum, r) => sum + r.fraudExposure, 0) / repResults.length;
    const avgTraceFraud = traceResults.reduce((sum, r) => sum + r.fraudExposure, 0) / traceResults.length;

    const improvement = avgRepFraud > 0 ? ((avgRepFraud - avgTraceFraud) / avgRepFraud) * 100 : 0;

    return { attack, improvement };
  }).sort((a, b) => b.improvement - a.improvement);

  output += `### TRACE Performance vs REPUTATION Baseline\n\n`;
  output += `**Best Performance**: ${attackPerformance[0].attack} (${attackPerformance[0].improvement.toFixed(1)}% fraud reduction)\n\n`;
  output += `**Worst Performance**: ${attackPerformance[attackPerformance.length - 1].attack} (${attackPerformance[attackPerformance.length - 1].improvement.toFixed(1)}% fraud reduction)\n\n`;

  // Check if TRACE beats REPUTATION on graph attacks
  const graphAttacks = ["sybil-cluster", "collusion-ring"];
  const graphPerformance = graphAttacks.map(attack => {
    const repResults = results.filter(r => r.attack === attack && r.policy === "REPUTATION");
    const traceResults = results.filter(r => r.attack === attack && r.policy === "TRACE");

    const avgRepFraud = repResults.reduce((sum, r) => sum + r.fraudExposure, 0) / repResults.length;
    const avgTraceFraud = traceResults.reduce((sum, r) => sum + r.fraudExposure, 0) / traceResults.length;

    const improvement = avgRepFraud > 0 ? ((avgRepFraud - avgTraceFraud) / avgRepFraud) * 100 : 0;

    return { attack, improvement, beats: avgTraceFraud < avgRepFraud };
  });

  output += `### Graph Attack Performance\n\n`;
  for (const perf of graphPerformance) {
    const status = perf.beats ? "✓ BEATS" : "✗ LOSES TO";
    output += `- **${perf.attack}**: ${status} REPUTATION (${perf.improvement.toFixed(1)}% fraud reduction)\n`;
  }

  return output;
}

async function main() {
  const startTime = Date.now();

  console.log("Starting comprehensive comparison test suite...\n");
  console.log("⚠️  WARNING: This will run 36 experiments and may take 30-60 minutes.\n");
  console.log("Consider increasing Node.js heap size if running at N=1000:");
  console.log("  NODE_OPTIONS=--max-old-space-size=8192 npx tsx scripts/runComprehensiveComparison.ts\n");

  const results = await runAllExperiments();

  const totalTime = (Date.now() - startTime) / 1000 / 60;

  console.log(`\n${"=".repeat(80)}`);
  console.log(`ALL EXPERIMENTS COMPLETE`);
  console.log(`${"=".repeat(80)}`);
  console.log(`Total experiments: ${results.length}`);
  console.log(`Total time: ${totalTime.toFixed(1)} minutes`);
  console.log(`${"=".repeat(80)}\n`);

  // Generate comparison tables
  const report = generateComparisonTables(results);

  // Save to file
  const outputPath = path.join(process.cwd(), "COMPREHENSIVE_COMPARISON_RESULTS.md");
  fs.writeFileSync(outputPath, report);

  console.log(`\n✓ Comparison report saved to: ${outputPath}\n`);

  // Print summary to console
  console.log(report);
}

main().catch(error => {
  console.error("Comprehensive comparison failed:", error);
  process.exit(1);
});
