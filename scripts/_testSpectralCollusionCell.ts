/**
 * Quick single-cell test: collusion-ring at N=1000, seed=42, 30% malicious.
 * Runs all 4 policies sequentially to compare fraud exposure.
 *
 * Usage: npx tsx scripts/_testSpectralCollusionCell.ts
 */

import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const NETWORK_SIZE = 1000;
const SEED = 42;
const ROUNDS = 20;
const JOBS_PER_ROUND = 15;
const MALICIOUS_RATIO = 0.3;
const ATTACK = "collusion-ring";
const PER_CELL_TIMEOUT_MS = 15 * 60 * 1000;

const POLICIES = ["REPUTATION", "PRICE", "TRACE", "EIGENTRUST"] as const;

interface CellResult {
  policy: string;
  fraudExposure: number;
  maliciousRoutingRate: number;
  wallClockSec: number;
  largestSCCSize: number;
}

function runCell(policy: string): CellResult | null {
  const workerConfig = {
    cellId: `${policy}|${ATTACK}|s${SEED}`,
    policyLabel: policy,
    policy,
    ablation: policy === "TRACE" ? {} : null,
    attack: ATTACK,
    seed: SEED,
    networkSize: NETWORK_SIZE,
    rounds: ROUNDS,
    jobsPerRound: JOBS_PER_ROUND,
    maliciousRatio: MALICIOUS_RATIO,
    configHash: "test",
  };

  const tmpFile = path.join(process.cwd(), `_tmp_spectral_test_${policy}_${Date.now()}.json`);
  fs.writeFileSync(tmpFile, JSON.stringify(workerConfig), "utf-8");

  try {
    const output = execSync(
      `npx tsx scripts/_smokeMatrixWorker.ts "${tmpFile}"`,
      {
        cwd: process.cwd(),
        encoding: "utf-8",
        maxBuffer: 50 * 1024 * 1024,
        timeout: PER_CELL_TIMEOUT_MS,
        env: {
          ...process.env,
          NODE_OPTIONS: "--max-old-space-size=12288 --expose-gc",
        },
      },
    );

    const lines = output.split("\n");
    const resultLine = lines.findLast((l) => l.startsWith("__RESULT__"));
    if (!resultLine) {
      console.error(`  No __RESULT__ line for ${policy}`);
      return null;
    }
    const record = JSON.parse(resultLine.replace("__RESULT__", ""));
    return {
      policy,
      fraudExposure: record.fraudExposure,
      maliciousRoutingRate: record.maliciousRoutingRate,
      wallClockSec: record.wallClockSec,
      largestSCCSize: record.largestSCCSize,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200);
    console.error(`  FAILED ${policy}: ${msg}`);
    return null;
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

async function main() {
  console.log("═".repeat(70));
  console.log("  SPECTRAL GAP FIX — COLLUSION-RING TARGETED TEST");
  console.log("═".repeat(70));
  console.log(`  Attack: ${ATTACK}`);
  console.log(`  N=${NETWORK_SIZE}, seed=${SEED}, malicious=${MALICIOUS_RATIO * 100}%`);
  console.log(`  Rounds=${ROUNDS}, jobs/round=${JOBS_PER_ROUND}`);
  console.log("═".repeat(70));
  console.log("");

  const results: CellResult[] = [];

  for (const policy of POLICIES) {
    console.log(`  Running ${policy}...`);
    const t0 = Date.now();
    const result = runCell(policy);
    const dur = ((Date.now() - t0) / 1000).toFixed(1);
    if (result) {
      results.push(result);
      console.log(`    ✓ fraud=${result.fraudExposure} sats, malicious_routing=${(result.maliciousRoutingRate * 100).toFixed(1)}%, SCC=${result.largestSCCSize}, time=${dur}s`);
    } else {
      console.log(`    ✗ failed (${dur}s)`);
    }
    console.log("");
  }

  // ─── Comparison Table ─────────────────────────────────────────────────────
  console.log("═".repeat(70));
  console.log("  RESULTS: collusion-ring | N=1000 | seed=42 | 30% malicious");
  console.log("═".repeat(70));
  console.log("  Policy       | Fraud (sats) | Malicious Routing % | Largest SCC");
  console.log("  " + "─".repeat(64));

  for (const r of results) {
    const policy = r.policy.padEnd(12);
    const fraud = String(r.fraudExposure).padStart(5);
    const routing = (r.maliciousRoutingRate * 100).toFixed(1).padStart(6);
    const scc = String(r.largestSCCSize).padStart(5);
    console.log(`  ${policy} | ${fraud}        | ${routing}%              | ${scc}`);
  }

  // ─── Before/After Comparison ──────────────────────────────────────────────
  const traceResult = results.find(r => r.policy === "TRACE");
  const repResult = results.find(r => r.policy === "REPUTATION");

  if (traceResult && repResult) {
    console.log("");
    console.log("  " + "─".repeat(64));
    console.log(`  TRACE vs REPUTATION: ${traceResult.fraudExposure} vs ${repResult.fraudExposure} sats`);

    // Prior results for comparison
    const priorTraceFraud = 68; // seed=42 from comprehensive_comparison_results
    const priorRepFraud = 10;   // seed=42 from comprehensive_comparison_results

    console.log(`  Prior (before spectral fix): TRACE=${priorTraceFraud}, REPUTATION=${priorRepFraud}`);
    if (priorTraceFraud > 0) {
      const reduction = ((priorTraceFraud - traceResult.fraudExposure) / priorTraceFraud * 100).toFixed(1);
      console.log(`  TRACE fraud reduction: ${priorTraceFraud} → ${traceResult.fraudExposure} sats (${reduction}% reduction)`);
    }

    if (traceResult.fraudExposure <= repResult.fraudExposure) {
      console.log("  ✅ TRACE now BEATS or MATCHES REPUTATION on collusion-ring!");
    } else {
      console.log(`  ⚠ TRACE still ${((traceResult.fraudExposure / repResult.fraudExposure - 1) * 100).toFixed(0)}% worse than REPUTATION`);
    }
  }

  console.log("═".repeat(70));
}

main().catch(err => {
  console.error("Fatal:", err);
  process.exit(1);
});
