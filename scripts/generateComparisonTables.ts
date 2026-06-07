/**
 * Generate Comparison Tables
 * 
 * Reads comprehensive_comparison_results.json and generates formatted tables
 */

import * as fs from "fs";
import * as path from "path";

interface ExperimentResult {
  attack: string;
  policy: string;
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

const RESULTS_FILE = path.join(process.cwd(), "comprehensive_comparison_results.json");
const OUTPUT_FILE = path.join(process.cwd(), "COMPREHENSIVE_COMPARISON_RESULTS.md");

function loadResults(): ExperimentResult[] {
  if (!fs.existsSync(RESULTS_FILE)) {
    throw new Error(`Results file not found: ${RESULTS_FILE}`);
  }
  const data = fs.readFileSync(RESULTS_FILE, "utf-8");
  return JSON.parse(data);
}

function generateTables(results: ExperimentResult[]): string {
  const ATTACKS = ["strategic-default", "collusion-ring", "sybil-cluster", "economic-whitewashing"];
  const SEEDS = [42, 43, 44];

  let output = "";

  output += "# COMPREHENSIVE COMPARISON: TRACE vs REPUTATION vs PRICE\n\n";
  output += `**Network Size**: N=1000\n`;
  output += `**Seeds**: ${SEEDS.join(", ")}\n`;
  output += `**Total Experiments**: ${results.length}\n`;
  output += `**Date**: ${new Date().toISOString().split('T')[0]}\n\n`;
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
  output += "| Attack | Seed | PRICE | REPUTATION | TRACE | TRACE vs REP | Baseline (20%) |\n";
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
      const vsBaseline = `${((traceRouting/20)*100).toFixed(0)}%`;

      output += `| ${attack} | ${seed} | ${priceRouting.toFixed(1)} | ${repRouting.toFixed(1)} | ${traceRouting.toFixed(1)} | ${vsRep} | ${vsBaseline} |\n`;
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

    if (priceResults.length === 0 || repResults.length === 0 || traceResults.length === 0) {
      continue;
    }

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

    if (repResults.length === 0 || traceResults.length === 0) {
      return { attack, improvement: 0 };
    }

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

    if (repResults.length === 0 || traceResults.length === 0) {
      return { attack, improvement: 0, beats: false };
    }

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

  output += "\n---\n\n";
  output += `*Generated from ${results.length} experiments*\n`;

  return output;
}

function main() {
  console.log("Generating comparison tables...\n");

  const results = loadResults();
  console.log(`Loaded ${results.length} experiment results\n`);

  const report = generateTables(results);

  fs.writeFileSync(OUTPUT_FILE, report);

  console.log(`✓ Comparison report saved to: ${OUTPUT_FILE}\n`);
  console.log(report);
}

main();
