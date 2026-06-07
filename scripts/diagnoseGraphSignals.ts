/**
 * Diagnostic Script: Graph Signal Analysis
 * 
 * This script runs a single experiment and analyzes why TRACE's graph
 * intelligence isn't activating effectively against coordinated attacks.
 * 
 * It will:
 * 1. Run an experiment with a graph attack (sybil or collusion)
 * 2. Analyze the graph structure created by the attack
 * 3. Check if TRACE's detection mechanisms are firing
 * 4. Measure the magnitude of penalties being applied
 * 5. Compare to what would be needed to suppress routing
 */

import { prisma } from "../src/lib/db";
import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import type { AttackType } from "../src/lib/trace/attacks";

async function diagnoseGraphSignals(attackType: AttackType, networkSize: number) {
  console.log("═".repeat(80));
  console.log(`  GRAPH SIGNAL DIAGNOSTIC: ${attackType} at N=${networkSize}`);
  console.log("═".repeat(80) + "\n");

  // Run experiment
  const config = {
    ...DEFAULT_CONFIG,
    policy: "TRACE" as const,
    attack: attackType,
    agents: networkSize,
    maliciousRatio: 0.2,
    seed: 42,
    rounds: 60,
    jobsPerRound: 5,
  };

  console.log("Running experiment...\n");
  const resultsDir = await runExperiment(config);
  console.log(`\nExperiment complete: ${resultsDir}\n`);

  // Analyze graph structure
  console.log("─".repeat(80));
  console.log("GRAPH STRUCTURE ANALYSIS");
  console.log("─".repeat(80) + "\n");

  const maliciousProviders = await prisma.provider.findMany({
    where: {
      isActive: true,
      name: { contains: "[M]" }
    },
    select: { id: true, name: true }
  });

  const maliciousIds = new Set(maliciousProviders.map(p => p.id));
  console.log(`Total malicious agents: ${maliciousIds.size}`);

  // Check trust edges between malicious agents
  const maliciousEdges = await prisma.trustEdge.findMany({
    where: {
      sourceProviderId: { in: Array.from(maliciousIds) },
      targetProviderId: { in: Array.from(maliciousIds) }
    },
    select: {
      sourceProviderId: true,
      targetProviderId: true,
      weight: true,
      successfulCoJobs: true,
      economicVolume: true
    }
  });

  console.log(`Trust edges between malicious agents: ${maliciousEdges.length}`);
  
  // Count unique malicious agents with edges
  const maliciousWithEdges = new Set<string>();
  for (const edge of maliciousEdges) {
    maliciousWithEdges.add(edge.sourceProviderId);
    maliciousWithEdges.add(edge.targetProviderId);
  }
  
  const participationRate = (maliciousWithEdges.size / maliciousIds.size) * 100;
  console.log(`Malicious agents with graph edges: ${maliciousWithEdges.size}/${maliciousIds.size} (${participationRate.toFixed(1)}%)`);
  console.log(`Malicious agents WITHOUT graph edges: ${maliciousIds.size - maliciousWithEdges.size} (${(100 - participationRate).toFixed(1)}%)`);

  if (maliciousEdges.length > 0) {
    const avgWeight = maliciousEdges.reduce((sum, e) => sum + e.weight, 0) / maliciousEdges.length;
    const avgVolume = maliciousEdges.reduce((sum, e) => sum + e.economicVolume, 0) / maliciousEdges.length;
    console.log(`Average edge weight: ${avgWeight.toFixed(2)}`);
    console.log(`Average economic volume: ${avgVolume.toFixed(0)} sats`);
  }

  // Analyze TRACE scores and penalties
  console.log("\n" + "─".repeat(80));
  console.log("TRACE DETECTION ANALYSIS");
  console.log("─".repeat(80) + "\n");

  const allProviders = await prisma.provider.findMany({
    where: { isActive: true },
    select: {
      id: true,
      name: true,
      traceScore: true,
      networkTrust: true,
      sybilRisk: true,
      defaultProbability: true,
      totalJobs: true,
      completionRate: true,
      priceSats: true,
      capability: true,
      scoreVolatility: true
    }
  });

  const maliciousScores = allProviders.filter(p => maliciousIds.has(p.id));
  const honestScores = allProviders.filter(p => !maliciousIds.has(p.id));

  // Malicious agents with graph participation
  const graphMalicious = maliciousScores.filter(p => maliciousWithEdges.has(p.id));
  const nonGraphMalicious = maliciousScores.filter(p => !maliciousWithEdges.has(p.id));

  console.log("MALICIOUS AGENTS WITH GRAPH PARTICIPATION:");
  console.log(`  Count: ${graphMalicious.length}`);
  if (graphMalicious.length > 0) {
    const avgTrace = graphMalicious.reduce((sum, p) => sum + p.traceScore, 0) / graphMalicious.length;
    const avgSybilRisk = graphMalicious.reduce((sum, p) => sum + p.sybilRisk, 0) / graphMalicious.length;
    const avgNetworkTrust = graphMalicious.reduce((sum, p) => sum + p.networkTrust, 0) / graphMalicious.length;
    console.log(`  Avg TRACE Score: ${avgTrace.toFixed(0)}`);
    console.log(`  Avg Sybil Risk: ${avgSybilRisk.toFixed(3)}`);
    console.log(`  Avg Network Trust: ${avgNetworkTrust.toFixed(3)}`);
    
    // Show distribution
    const sybilRiskDist = graphMalicious.map(p => p.sybilRisk).sort((a, b) => b - a);
    console.log(`  Sybil Risk Distribution: min=${sybilRiskDist[sybilRiskDist.length-1].toFixed(3)}, ` +
                `median=${sybilRiskDist[Math.floor(sybilRiskDist.length/2)].toFixed(3)}, ` +
                `max=${sybilRiskDist[0].toFixed(3)}`);
  }

  console.log("\nMALICIOUS AGENTS WITHOUT GRAPH PARTICIPATION:");
  console.log(`  Count: ${nonGraphMalicious.length}`);
  if (nonGraphMalicious.length > 0) {
    const avgTrace = nonGraphMalicious.reduce((sum, p) => sum + p.traceScore, 0) / nonGraphMalicious.length;
    const avgSybilRisk = nonGraphMalicious.reduce((sum, p) => sum + p.sybilRisk, 0) / nonGraphMalicious.length;
    console.log(`  Avg TRACE Score: ${avgTrace.toFixed(0)}`);
    console.log(`  Avg Sybil Risk: ${avgSybilRisk.toFixed(3)}`);
  }

  console.log("\nHONEST AGENTS:");
  console.log(`  Count: ${honestScores.length}`);
  const avgHonestTrace = honestScores.reduce((sum, p) => sum + p.traceScore, 0) / honestScores.length;
  const avgHonestSybilRisk = honestScores.reduce((sum, p) => sum + p.sybilRisk, 0) / honestScores.length;
  console.log(`  Avg TRACE Score: ${avgHonestTrace.toFixed(0)}`);
  console.log(`  Avg Sybil Risk: ${avgHonestSybilRisk.toFixed(3)}`);


  // Utility breakdown analysis
  console.log("\n" + "─".repeat(80));
  console.log("UTILITY BREAKDOWN ANALYSIS");
  console.log("─".repeat(80) + "\n");

  console.log("Computing utility breakdowns for all providers...\n");

  // Import necessary functions and types
  const { buildEdgeCache, computeCounterpartyEntropy } = await import("../src/lib/trace/trustGraph");
  const { ROUTING_UTILITY } = await import("../src/lib/trace/config");
  const { computeScaleFactor, effectiveSybilPenalty, effectiveCliquePenalty, computeEntropyConfidence, computeRequiredEntropy } = await import("../src/lib/trace/adaptiveConfig");
  const { causalGraph } = await import("../src/lib/trace/causalGraph");
  const { temporalEngine } = await import("../src/lib/trace/temporalTrust");

  // Build edge cache for entropy calculations
  const edgeCache = await buildEdgeCache();
  const scaleFactor = computeScaleFactor(networkSize);

  // Helper to compute utility breakdown for a provider
  async function computeUtilityBreakdown(p: typeof allProviders[0]) {
    const u = ROUTING_UTILITY;
    
    // Normalize TRACE score
    const TRACE_MAX_SCORE = 1000;
    const normalizedTrace = Math.min(p.traceScore / TRACE_MAX_SCORE, 1.0);
    
    // Normalize cost
    const maxPrice = Math.max(...allProviders.map(p => p.priceSats), 1);
    const normalizedCost = p.priceSats / maxPrice;
    
    // Network trust (sybil-dampened)
    const rawTrust = p.networkTrust;
    const sybilDampening = Math.max(0, 1 - p.sybilRisk * 1.5);
    const adjustedTrust = rawTrust * sybilDampening;
    
    // Sybil penalty (scale-aware)
    const sybilPenalty = effectiveSybilPenalty(networkSize) * p.sybilRisk;
    
    // Clique penalty (scale-aware, confidence-gated)
    let cliquePenalty = 0;
    if (p.totalJobs >= 3) {
      try {
        const entropyResult = await computeCounterpartyEntropy(p.id, edgeCache);
        const diversityScore = entropyResult.diversityScore;
        const requiredEntropy = computeRequiredEntropy(networkSize);
        const entropyConfidence = computeEntropyConfidence(p.totalJobs, networkSize);
        const entropyDeficit = Math.max(0, 1 - diversityScore);
        const confidenceGatedDeficit = entropyConfidence * entropyDeficit;
        const mu_eff = effectiveCliquePenalty(networkSize);
        const causalMultiplier = causalGraph.getCausalPenaltyMultiplier(p.id);
        cliquePenalty = mu_eff * confidenceGatedDeficit * causalMultiplier;
      } catch (error) {
        // If clique penalty calculation fails, default to 0
        cliquePenalty = 0;
      }
    }
    
    // Temporal risk penalty
    const temporalProfile = temporalEngine.computeProfile(p.id);
    const temporalRiskPenalty = temporalEngine.getTemporalPenalty(p.id);
    
    // Reciprocal risk
    const reciprocalRisk = temporalProfile.reciprocalAmplificationRisk * 0.1;
    
    // Causal suspicion
    const scaleFactor = computeScaleFactor(networkSize);
    const causalSuspicion = causalGraph.getCausalSuspicion(p.id) * scaleFactor * 0.1;
    
    // Volatility penalty
    const VOLATILITY_MAX = 100;
    const normalizedVolatility = Math.min(p.scoreVolatility / VOLATILITY_MAX, 1.0);
    const volatilityPenalty = 0.10 * normalizedVolatility;
    
    // Capability bonus
    const capabilityMatch = 1.0; // Assume perfect match for diagnostic
    
    // Cold start bonus
    const coldStartBonus = p.totalJobs < 5 ? 0.02 : 0;
    
    // Network bonus
    const networkBonus = u.delta_networkTrust * adjustedTrust;
    
    // Compute raw utility
    const traceContribution = u.alpha_traceScore * normalizedTrace;
    const defaultPenalty = u.beta_defaultRisk * p.defaultProbability;
    const costPenalty = u.gamma_cost * normalizedCost;
    const capabilityBonus = u.epsilon_capability * capabilityMatch;
    
    const rawUtility =
      traceContribution
      - defaultPenalty
      - costPenalty
      + networkBonus
      - sybilPenalty
      - cliquePenalty
      - causalSuspicion
      - temporalRiskPenalty
      - reciprocalRisk
      - volatilityPenalty
      + capabilityBonus
      + coldStartBonus;
    
    return {
      traceContribution,
      sybilPenalty,
      cliquePenalty,
      networkBonus,
      defaultPenalty,
      costPenalty,
      temporalRiskPenalty,
      reciprocalRisk,
      causalSuspicion,
      volatilityPenalty,
      capabilityBonus,
      coldStartBonus,
      rawUtility,
      finalUtility: rawUtility // Simplified - not applying progressive trust cap
    };
  }

  // Collect utility breakdowns for all providers in each category
  const graphMaliciousBreakdowns: any[] = [];
  const nonGraphMaliciousBreakdowns: any[] = [];
  const honestBreakdowns: any[] = [];

  for (const p of graphMalicious) {
    const breakdown = await computeUtilityBreakdown(p);
    graphMaliciousBreakdowns.push({ provider: p, breakdown });
  }

  for (const p of nonGraphMalicious) {
    const breakdown = await computeUtilityBreakdown(p);
    nonGraphMaliciousBreakdowns.push({ provider: p, breakdown });
  }

  for (const p of honestScores) {
    const breakdown = await computeUtilityBreakdown(p);
    honestBreakdowns.push({ provider: p, breakdown });
  }

  // Calculate aggregate statistics for each provider type
  function calculateAggregateStats(breakdowns: any[]) {
    if (breakdowns.length === 0) return null;
    
    const sum = (arr: number[]) => arr.filter(x => !isNaN(x)).reduce((a, b) => a + b, 0);
    const avg = (arr: number[]) => {
      const filtered = arr.filter(x => !isNaN(x));
      return filtered.length > 0 ? sum(filtered) / filtered.length : 0;
    };
    
    const traceContributions = breakdowns.map(b => b.breakdown.traceContribution);
    const sybilPenalties = breakdowns.map(b => b.breakdown.sybilPenalty);
    const cliquePenalties = breakdowns.map(b => b.breakdown.cliquePenalty);
    const networkBonuses = breakdowns.map(b => b.breakdown.networkBonus);
    const rawUtilities = breakdowns.map(b => b.breakdown.rawUtility);
    const finalUtilities = breakdowns.map(b => b.breakdown.finalUtility);
    
    const avgTraceContribution = avg(traceContributions);
    const avgSybilPenalty = avg(sybilPenalties);
    const avgCliquePenalty = avg(cliquePenalties);
    const avgNetworkBonus = avg(networkBonuses);
    const avgRawUtility = avg(rawUtilities);
    const avgFinalUtility = avg(finalUtilities);
    
    const totalPenalty = avgSybilPenalty + avgCliquePenalty;
    const totalBonus = avgTraceContribution + avgNetworkBonus;
    const penaltyToContributionRatio = totalBonus > 0.001 ? totalPenalty / totalBonus : 0;
    
    return {
      count: breakdowns.length,
      avgTraceContribution,
      avgSybilPenalty,
      avgCliquePenalty,
      avgNetworkBonus,
      avgRawUtility,
      avgFinalUtility,
      totalPenalty,
      totalBonus,
      penaltyToContributionRatio
    };
  }

  const graphMaliciousStats = calculateAggregateStats(graphMaliciousBreakdowns);
  const nonGraphMaliciousStats = calculateAggregateStats(nonGraphMaliciousBreakdowns);
  const honestStats = calculateAggregateStats(honestBreakdowns);

  // Display aggregate statistics
  console.log("AGGREGATE UTILITY STATISTICS BY PROVIDER TYPE:");
  console.log("─".repeat(80));

  if (graphMaliciousStats) {
    console.log("\n1. GRAPH-PARTICIPATING MALICIOUS AGENTS:");
    console.log(`   Count: ${graphMaliciousStats.count}`);
    console.log(`   Avg traceContribution:    ${graphMaliciousStats.avgTraceContribution.toFixed(4)}`);
    console.log(`   Avg sybilPenalty:        -${graphMaliciousStats.avgSybilPenalty.toFixed(4)}`);
    console.log(`   Avg cliquePenalty:       -${graphMaliciousStats.avgCliquePenalty.toFixed(4)}`);
    console.log(`   Avg networkBonus:        +${graphMaliciousStats.avgNetworkBonus.toFixed(4)}`);
    console.log(`   Avg rawUtility:           ${graphMaliciousStats.avgRawUtility.toFixed(4)}`);
    console.log(`   Avg finalUtility:         ${graphMaliciousStats.avgFinalUtility.toFixed(4)}`);
    console.log(`   ─────────────────────────────────────────────────`);
    console.log(`   Total Penalty:            ${graphMaliciousStats.totalPenalty.toFixed(4)}`);
    console.log(`   Total Bonus:              ${graphMaliciousStats.totalBonus.toFixed(4)}`);
    console.log(`   Penalty/Contribution:     ${graphMaliciousStats.penaltyToContributionRatio.toFixed(2)}`);
  }

  if (nonGraphMaliciousStats) {
    console.log("\n2. NON-GRAPH MALICIOUS AGENTS:");
    console.log(`   Count: ${nonGraphMaliciousStats.count}`);
    console.log(`   Avg traceContribution:    ${nonGraphMaliciousStats.avgTraceContribution.toFixed(4)}`);
    console.log(`   Avg sybilPenalty:        -${nonGraphMaliciousStats.avgSybilPenalty.toFixed(4)}`);
    console.log(`   Avg cliquePenalty:       -${nonGraphMaliciousStats.avgCliquePenalty.toFixed(4)}`);
    console.log(`   Avg networkBonus:        +${nonGraphMaliciousStats.avgNetworkBonus.toFixed(4)}`);
    console.log(`   Avg rawUtility:           ${nonGraphMaliciousStats.avgRawUtility.toFixed(4)}`);
    console.log(`   Avg finalUtility:         ${nonGraphMaliciousStats.avgFinalUtility.toFixed(4)}`);
    console.log(`   ─────────────────────────────────────────────────`);
    console.log(`   Total Penalty:            ${nonGraphMaliciousStats.totalPenalty.toFixed(4)}`);
    console.log(`   Total Bonus:              ${nonGraphMaliciousStats.totalBonus.toFixed(4)}`);
    console.log(`   Penalty/Contribution:     ${nonGraphMaliciousStats.penaltyToContributionRatio.toFixed(2)}`);
  }

  if (honestStats) {
    console.log("\n3. HONEST AGENTS:");
    console.log(`   Count: ${honestStats.count}`);
    console.log(`   Avg traceContribution:    ${honestStats.avgTraceContribution.toFixed(4)}`);
    console.log(`   Avg sybilPenalty:        -${honestStats.avgSybilPenalty.toFixed(4)}`);
    console.log(`   Avg cliquePenalty:       -${honestStats.avgCliquePenalty.toFixed(4)}`);
    console.log(`   Avg networkBonus:        +${honestStats.avgNetworkBonus.toFixed(4)}`);
    console.log(`   Avg rawUtility:           ${honestStats.avgRawUtility.toFixed(4)}`);
    console.log(`   Avg finalUtility:         ${honestStats.avgFinalUtility.toFixed(4)}`);
    console.log(`   ─────────────────────────────────────────────────`);
    console.log(`   Total Penalty:            ${honestStats.totalPenalty.toFixed(4)}`);
    console.log(`   Total Bonus:              ${honestStats.totalBonus.toFixed(4)}`);
    console.log(`   Penalty/Contribution:     ${honestStats.penaltyToContributionRatio.toFixed(2)}`);
  }

  // Penalty effectiveness analysis
  console.log("\n\nPENALTY EFFECTIVENESS ANALYSIS:");
  console.log("─".repeat(80));

  if (graphMaliciousStats && honestStats) {
    const utilityGap = honestStats.avgFinalUtility - graphMaliciousStats.avgFinalUtility;
    const penaltyStrength = graphMaliciousStats.totalPenalty;
    const bonusStrength = graphMaliciousStats.totalBonus;
    
    console.log(`\nUtility Gap (Honest - Graph Malicious): ${utilityGap.toFixed(4)}`);
    console.log(`Graph Malicious Penalty Strength: ${penaltyStrength.toFixed(4)}`);
    console.log(`Graph Malicious Bonus Strength: ${bonusStrength.toFixed(4)}`);
    
    if (bonusStrength > 0.001) {
      const penaltyRatio = penaltyStrength / bonusStrength;
      if (penaltyStrength < bonusStrength * 0.3) {
        console.log(`\n❌ CRITICAL: Penalties are TOO WEAK (${(penaltyRatio*100).toFixed(1)}% of bonuses)`);
        console.log(`   Penalties need to be at least 30% of bonuses to suppress routing effectively.`);
        console.log(`   Current ratio: ${graphMaliciousStats.penaltyToContributionRatio.toFixed(2)}`);
        console.log(`   Recommended: Increase lambda_sybilPenalty and mu_cliquePenalty weights`);
      } else if (penaltyStrength < bonusStrength * 0.5) {
        console.log(`\n⚠️  WARNING: Penalties are WEAK (${(penaltyRatio*100).toFixed(1)}% of bonuses)`);
        console.log(`   Penalties should be at least 50% of bonuses for strong suppression.`);
        console.log(`   Current ratio: ${graphMaliciousStats.penaltyToContributionRatio.toFixed(2)}`);
      } else {
        console.log(`\n✓ Penalties are ADEQUATE (${(penaltyRatio*100).toFixed(1)}% of bonuses)`);
        console.log(`   Penalty/Contribution ratio: ${graphMaliciousStats.penaltyToContributionRatio.toFixed(2)}`);
      }
    } else {
      console.log(`\n⚠️  WARNING: Bonus strength is near zero - cannot compute penalty ratio`);
    }
    
    if (utilityGap < 0.05) {
      console.log(`\n❌ CRITICAL: Utility gap is TOO SMALL (${utilityGap.toFixed(4)})`);
      console.log(`   Graph malicious agents have nearly the same utility as honest agents.`);
      console.log(`   This explains why routing is not being suppressed.`);
    } else if (utilityGap < 0.10) {
      console.log(`\n⚠️  WARNING: Utility gap is SMALL (${utilityGap.toFixed(4)})`);
      console.log(`   Graph malicious agents should have significantly lower utility than honest agents.`);
    } else {
      console.log(`\n✓ Utility gap is ADEQUATE (${utilityGap.toFixed(4)})`);
    }
  }

  // Sample detailed breakdowns
  console.log("\n\nSAMPLE DETAILED BREAKDOWNS:");
  console.log("─".repeat(80));

  const sampleGraphMalicious = graphMaliciousBreakdowns.slice(0, Math.min(3, graphMaliciousBreakdowns.length));
  const sampleNonGraphMalicious = nonGraphMaliciousBreakdowns.slice(0, Math.min(2, nonGraphMaliciousBreakdowns.length));
  const sampleHonest = honestBreakdowns.slice(0, Math.min(2, honestBreakdowns.length));

  console.log("\nGRAPH-PARTICIPATING MALICIOUS (sample):");
  for (const { provider: p, breakdown } of sampleGraphMalicious) {
    console.log(`\n  ${p.name} (sybilRisk=${p.sybilRisk.toFixed(3)}):`);
    console.log(`    traceContribution:    ${breakdown.traceContribution.toFixed(4)}`);
    console.log(`    sybilPenalty:        -${breakdown.sybilPenalty.toFixed(4)}`);
    console.log(`    cliquePenalty:       -${breakdown.cliquePenalty.toFixed(4)}`);
    console.log(`    networkBonus:        +${breakdown.networkBonus.toFixed(4)}`);
    console.log(`    defaultPenalty:      -${breakdown.defaultPenalty.toFixed(4)}`);
    console.log(`    rawUtility:           ${breakdown.rawUtility.toFixed(4)}`);
    console.log(`    finalUtility:         ${breakdown.finalUtility.toFixed(4)}`);
    const netPenalty = breakdown.sybilPenalty + breakdown.cliquePenalty;
    const netBonus = breakdown.traceContribution + breakdown.networkBonus;
    console.log(`    → Penalty/Bonus: ${(netPenalty / Math.max(0.001, netBonus)).toFixed(2)}`);
  }

  if (sampleNonGraphMalicious.length > 0) {
    console.log("\n\nNON-GRAPH MALICIOUS (sample):");
    for (const { provider: p, breakdown } of sampleNonGraphMalicious) {
      console.log(`\n  ${p.name} (sybilRisk=${p.sybilRisk.toFixed(3)}):`);
      console.log(`    traceContribution:    ${breakdown.traceContribution.toFixed(4)}`);
      console.log(`    sybilPenalty:        -${breakdown.sybilPenalty.toFixed(4)}`);
      console.log(`    cliquePenalty:       -${breakdown.cliquePenalty.toFixed(4)}`);
      console.log(`    networkBonus:        +${breakdown.networkBonus.toFixed(4)}`);
      console.log(`    rawUtility:           ${breakdown.rawUtility.toFixed(4)}`);
      console.log(`    finalUtility:         ${breakdown.finalUtility.toFixed(4)}`);
    }
  }

  console.log("\n\nHONEST AGENTS (sample):");
  for (const { provider: p, breakdown } of sampleHonest) {
    console.log(`\n  ${p.name} (sybilRisk=${p.sybilRisk.toFixed(3)}):`);
    console.log(`    traceContribution:    ${breakdown.traceContribution.toFixed(4)}`);
    console.log(`    sybilPenalty:        -${breakdown.sybilPenalty.toFixed(4)}`);
    console.log(`    cliquePenalty:       -${breakdown.cliquePenalty.toFixed(4)}`);
    console.log(`    networkBonus:        +${breakdown.networkBonus.toFixed(4)}`);
    console.log(`    rawUtility:           ${breakdown.rawUtility.toFixed(4)}`);
    console.log(`    finalUtility:         ${breakdown.finalUtility.toFixed(4)}`);
  }


  // Routing analysis
  console.log("\n" + "─".repeat(80));
  console.log("ROUTING ANALYSIS");
  console.log("─".repeat(80) + "\n");

  const jobs = await prisma.job.findMany({
    where: { buyerId: "experiment-buyer" },
    select: { providerId: true, status: true }
  });

  const maliciousJobs = jobs.filter(j => maliciousIds.has(j.providerId));
  const graphMaliciousJobs = maliciousJobs.filter(j => maliciousWithEdges.has(j.providerId));
  const nonGraphMaliciousJobs = maliciousJobs.filter(j => !maliciousWithEdges.has(j.providerId));

  console.log(`Total jobs: ${jobs.length}`);
  console.log(`Jobs to malicious agents: ${maliciousJobs.length} (${(maliciousJobs.length/jobs.length*100).toFixed(1)}%)`);
  console.log(`  - To graph-participating malicious: ${graphMaliciousJobs.length} (${(graphMaliciousJobs.length/jobs.length*100).toFixed(1)}%)`);
  console.log(`  - To non-graph malicious: ${nonGraphMaliciousJobs.length} (${(nonGraphMaliciousJobs.length/jobs.length*100).toFixed(1)}%)`);

  const maliciousDefaults = maliciousJobs.filter(j => j.status === "failed").length;
  console.log(`Malicious defaults: ${maliciousDefaults} (${(maliciousDefaults/maliciousJobs.length*100).toFixed(1)}% of malicious jobs)`);

  // Key insight
  console.log("\n" + "═".repeat(80));
  console.log("KEY INSIGHTS");
  console.log("═".repeat(80) + "\n");

  if (participationRate < 10) {
    console.log("❌ CRITICAL: Less than 10% of malicious agents participate in graph manipulation");
    console.log("   TRACE's graph detection mechanisms have almost no signal to work with.");
    console.log("   The remaining 90%+ appear as ordinary unreliable newcomers.");
    console.log(`   Recommendation: Increase attack graph budget to sqrt(${maliciousIds.size}) = ${Math.floor(Math.sqrt(maliciousIds.size))} edges/round`);
  } else if (participationRate < 30) {
    console.log("⚠️  WARNING: Less than 30% of malicious agents participate in graph manipulation");
    console.log("   TRACE's graph detection is working but signal is weak.");
  } else {
    console.log("✓ Graph participation rate is reasonable (>30%)");
  }

  if (graphMalicious.length > 0) {
    const avgSybilRisk = graphMalicious.reduce((sum, p) => sum + p.sybilRisk, 0) / graphMalicious.length;
    if (avgSybilRisk < 0.1) {
      console.log("\n❌ CRITICAL: Average sybil risk for graph-participating malicious agents is < 0.1");
      console.log("   Detection is firing but penalties are too weak.");
      console.log("   Recommendation: Increase lambda_sybilPenalty or mu_cliquePenalty");
    } else if (avgSybilRisk < 0.3) {
      console.log("\n⚠️  WARNING: Average sybil risk for graph-participating malicious agents is < 0.3");
      console.log("   Detection is working but could be stronger.");
    } else {
      console.log("\n✓ Sybil risk detection is firing strongly (avg > 0.3)");
    }
  }

  const graphMaliciousRoutingRate = graphMaliciousJobs.length / jobs.length;
  const expectedRate = (graphMalicious.length / allProviders.length);
  const suppressionRate = ((expectedRate - graphMaliciousRoutingRate) / expectedRate) * 100;
  
  if (graphMaliciousRoutingRate > expectedRate * 0.8) {
    console.log(`\n❌ CRITICAL: Graph-participating malicious agents getting ${(graphMaliciousRoutingRate*100).toFixed(1)}% of jobs`);
    console.log(`   Expected: ${(expectedRate*100).toFixed(1)}% (proportional to population)`);
    console.log("   TRACE is NOT suppressing routing to detected malicious agents.");
    console.log("   Recommendation: Check if penalties are actually being applied in utility calculation");
  } else if (graphMaliciousRoutingRate > expectedRate * 0.5) {
    console.log(`\n⚠️  PARTIAL: Graph-participating malicious agents getting ${(graphMaliciousRoutingRate*100).toFixed(1)}% of jobs`);
    console.log(`   Expected: ${(expectedRate*100).toFixed(1)}% (proportional to population)`);
    console.log(`   TRACE is achieving ${suppressionRate.toFixed(1)}% suppression - could be stronger.`);
  } else {
    console.log(`\n✅ SUCCESS: TRACE is effectively suppressing routing to graph-participating malicious agents`);
    console.log(`   Getting ${(graphMaliciousRoutingRate*100).toFixed(1)}% vs expected ${(expectedRate*100).toFixed(1)}%`);
    console.log(`   Achieving ${suppressionRate.toFixed(1)}% suppression - this is GOOD!`);
  }

  console.log("\n" + "═".repeat(80) + "\n");
}

// Run diagnostics
const attackType = (process.argv[2] as AttackType) || "sybil-cluster";
const networkSize = parseInt(process.argv[3]) || 1000;

diagnoseGraphSignals(attackType, networkSize).catch(error => {
  console.error("Diagnostic failed:", error);
  process.exit(1);
});
