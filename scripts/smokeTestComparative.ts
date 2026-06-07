/**
 * TRACE v2.5 — Comparative Smoke Test: All 4 Policies × 3 Adaptive Attacks
 * 
 * Runs 12 experiments (3 attacks × 4 policies) at N=100 and prints
 * a side-by-side comparison table for each attack type.
 */

import { runExperiment, DEFAULT_CONFIG } from "../src/lib/trace/experiments";
import * as fs from "fs";
import * as path from "path";

type Policy = "TRACE" | "REPUTATION" | "PRICE" | "EIGENTRUST";

const ATTACKS = ["adaptive-sybil-swarm", "economic-whitewashing", "adaptive-collusion-market"] as const;
const POLICIES: Policy[] = ["TRACE", "REPUTATION", "PRICE", "EIGENTRUST"];

interface Result {
  policy: string;
  attack: string;
  successRate: number;
  fraudSats: number;
  maliciousRouting: number;
  duringAttackSuccess: number;
}

async function main() {
  console.log("🚀 Comparative Smoke Test — All 4 Policies × 3 Attacks (N=100)\n");

  const results: Result[] = [];

  for (const attack of ATTACKS) {
    for (const policy of POLICIES) {
      const label = `${attack} | ${policy}`;
      console.log(`▶ Running: ${label}`);

      const config = {
        ...DEFAULT_CONFIG,
        policy,
        attack: attack as any,
        agents: 100,
        rounds: 30,
        jobsPerRound: 10,
        seed: 42,
        maliciousRatio: 0.2,
        traceRoutingPreset: "baseline" as const,
      };

      try {
        const resultsDir = await runExperiment(config);
        const metricsPath = path.join(resultsDir, "metrics.json");
        const m = JSON.parse(fs.readFileSync(metricsPath, "utf-8"));

        results.push({
          policy,
          attack,
          successRate: m.overallSuccessRate * 100,
          fraudSats: m.totalFraudExposureSats,
          maliciousRouting: (m.maliciousRoutingRate ?? 0) * 100,
          duringAttackSuccess: (m.duringAttackSuccessRate ?? 0) * 100,
        });
        console.log(`  ✅ Done — Fraud: ${m.totalFraudExposureSats} sats, Success: ${(m.overallSuccessRate * 100).toFixed(1)}%`);
      } catch (e: any) {
        console.error(`  ❌ Failed: ${e.message}`);
        results.push({ policy, attack, successRate: 0, fraudSats: -1, maliciousRouting: 0, duringAttackSuccess: 0 });
      }
    }
  }

  // Print comparison tables
  console.log("\n\n" + "═".repeat(90));
  console.log("  COMPARATIVE RESULTS — N=100, 20% threat, seed=42");
  console.log("═".repeat(90));

  for (const attack of ATTACKS) {
    const attackResults = results.filter(r => r.attack === attack);
    console.log(`\n  ── ${attack.toUpperCase()} ${"─".repeat(60)}`);
    console.log(`  ${"Metric".padEnd(28)} ${"TRACE".padEnd(15)} ${"REPUTATION".padEnd(15)} ${"PRICE".padEnd(15)} ${"STAKE_W".padEnd(15)}`);
    console.log(`  ${"─".repeat(85)}`);

    const metrics = [
      { label: "Total Fraud (sats)", key: "fraudSats" as const, lower: true },
      { label: "Success Rate (%)", key: "successRate" as const, higher: true },
      { label: "Malicious Routing (%)", key: "maliciousRouting" as const, lower: true },
      { label: "During-Attack Success (%)", key: "duringAttackSuccess" as const, higher: true },
    ];

    for (const metric of metrics) {
      const vals = POLICIES.map(p => {
        const r = attackResults.find(r => r.policy === p);
        return r ? r[metric.key] : -1;
      });

      // Find best value
      const validVals = vals.filter(v => v >= 0);
      const best = metric.lower ? Math.min(...validVals) : Math.max(...validVals);

      const formatted = vals.map(v => {
        if (v < 0) return "ERR".padEnd(15);
        const s = metric.key === "fraudSats" ? `${v}` : `${v.toFixed(1)}%`;
        return (v === best ? `${s}🏆` : s).padEnd(15);
      });

      console.log(`  ${metric.label.padEnd(28)} ${formatted.join(" ")}`);
    }
  }

  console.log("\n" + "═".repeat(90));
  console.log("✨ Comparative Smoke Test Complete.");
}

main().catch(console.error);
