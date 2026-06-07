/**
 * Quick smoke test: N=1000, seed=3, sybil-cluster + collusion-ring
 * Runs 6 experiments (2 attacks × 3 policies) and prints comparison table.
 */
import { runExperiment, DEFAULT_CONFIG, MODEL_PRESETS, type ExperimentConfig, type AgentModelSpec } from "../src/lib/trace/experiments";
import { OPENAI_CHAT_MODEL } from "../src/lib/openaiModel";
import type { RoutingPolicy } from "../src/lib/trace";
import type { AttackType } from "../src/lib/trace/attacks";
import * as fs from "fs";
import * as path from "path";
import { exec } from "child_process";
import { promisify } from "util";
import dotenv from "dotenv";
dotenv.config();

const execAsync = promisify(exec);

function buildMix(n: number): AgentModelSpec[] {
  const gpt = MODEL_PRESETS[OPENAI_CHAT_MODEL];
  const sarvam = MODEL_PRESETS["sarvam"];
  const llama = MODEL_PRESETS["llama-3.2-3b"];
  const third = Math.floor(n / 3);
  const rem = n - third * 3;
  return [
    { ...gpt, count: third + (rem > 0 ? 1 : 0) },
    { ...sarvam, count: third + (rem > 1 ? 1 : 0) },
    { ...llama, count: third },
  ];
}

interface Result {
  attack: string;
  policy: string;
  successRate: number;
  fraudExposure: number;
  malRouteRate: number;
  duringAttackSuccess: number;
  recoveryTime: number;
}

async function main() {
  const attacks: AttackType[] = ["sybil-cluster", "collusion-ring"];
  const policies: RoutingPolicy[] = ["TRACE", "REPUTATION", "PRICE"];
  const scale = 1000;
  const seed = 3;
  const mix = buildMix(scale);
  const results: Result[] = [];

  console.log("\n╔══════════════════════════════════════════════════════════════╗");
  console.log("║          SMOKE TEST — Post-Audit Validation                 ║");
  console.log("║          N=1000, seed=3, 20% threat                         ║");
  console.log("╚══════════════════════════════════════════════════════════════╝\n");

  for (const attack of attacks) {
    for (const policy of policies) {
      const config: ExperimentConfig = {
        ...DEFAULT_CONFIG,
        policy,
        attack,
        agents: scale,
        agentMix: mix,
        maliciousRatio: 0.2,
        rounds: 60,
        jobsPerRound: 5,
        seed,
        traceRoutingPreset: "baseline",
      };

      console.log(`\n>>> Running: ${attack} | ${policy} | N=${scale} | seed=${seed}`);
      
      const configBase64 = Buffer.from(JSON.stringify(config)).toString("base64");
      const cmd = `npx tsx scripts/runSingle.ts ${configBase64}`;
      const { stdout } = await execAsync(cmd, { maxBuffer: 1024 * 1024 * 50 });

      const match = stdout.match(/__DIR__(.*)__DIR__/);
      if (!match) { console.error("Failed to parse dir"); continue; }

      const metricsPath = path.join(match[1], "metrics.json");
      const m = JSON.parse(fs.readFileSync(metricsPath, "utf-8"));

      results.push({
        attack,
        policy,
        successRate: m.overallSuccessRate,
        fraudExposure: m.totalFraudExposureSats,
        malRouteRate: m.maliciousRoutingRate,
        duringAttackSuccess: m.duringAttackSuccessRate,
        recoveryTime: m.recoveryTimeRounds,
      });

      console.log(`    ✓ Success=${(m.overallSuccessRate*100).toFixed(1)}% Fraud=${m.totalFraudExposureSats}sats MalRoute=${(m.maliciousRoutingRate*100).toFixed(1)}%`);
    }
  }

  // Print comparison tables
  for (const attack of attacks) {
    const attackResults = results.filter(r => r.attack === attack);
    console.log(`\n${"═".repeat(70)}`);
    console.log(`  ${attack.toUpperCase()} — N=1000, 20% threat, seed=3`);
    console.log(`${"═".repeat(70)}`);
    console.log(`  ${"Metric".padEnd(28)} ${"TRACE".padEnd(14)} ${"Reputation".padEnd(14)} ${"Price".padEnd(14)}`);
    console.log(`  ${"─".repeat(66)}`);

    const tr = attackResults.find(r => r.policy === "TRACE")!;
    const rep = attackResults.find(r => r.policy === "REPUTATION")!;
    const pr = attackResults.find(r => r.policy === "PRICE")!;

    const best = (vals: number[], lower: boolean) => {
      const b = lower ? Math.min(...vals) : Math.max(...vals);
      return vals.map(v => v === b ? "🏆" : "  ");
    };

    const row = (label: string, vals: number[], fmt: (v: number) => string, lowerBetter: boolean) => {
      const badges = best(vals, lowerBetter);
      console.log(`  ${label.padEnd(28)} ${(fmt(vals[0])+badges[0]).padEnd(14)} ${(fmt(vals[1])+badges[1]).padEnd(14)} ${(fmt(vals[2])+badges[2]).padEnd(14)}`);
    };

    row("Total Fraud Exposure", [tr.fraudExposure, rep.fraudExposure, pr.fraudExposure], v => `${v} sats`, true);
    row("Malicious Routing Rate", [tr.malRouteRate, rep.malRouteRate, pr.malRouteRate], v => `${(v*100).toFixed(1)}%`, true);
    row("During-Attack Success", [tr.duringAttackSuccess, rep.duringAttackSuccess, pr.duringAttackSuccess], v => `${(v*100).toFixed(1)}%`, false);
    row("Overall Success Rate", [tr.successRate, rep.successRate, pr.successRate], v => `${(v*100).toFixed(1)}%`, false);
    row("Recovery Time", [tr.recoveryTime, rep.recoveryTime, pr.recoveryTime], v => `${v} rounds`, true);
  }

  console.log(`\n${"═".repeat(70)}`);
  console.log("  SMOKE TEST COMPLETE");
  console.log(`${"═".repeat(70)}\n`);
}

main().catch(console.error);
