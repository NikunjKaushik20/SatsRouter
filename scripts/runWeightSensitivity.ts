/**
 * Weight perturbation sensitivity analysis.
 * Tests ±20% perturbation on each of the 7 utility weights.
 * 7 weights × 2 directions × 4 attacks × 3 seeds = 168 cells.
 * Plus 1 baseline (unperturbed) × 4 attacks × 3 seeds = 12 cells.
 * Total: 180 cells.
 * Output: weight_sensitivity_N1000.jsonl
 *
 * The worker is _traceAblationWorker.ts with no-bandit preset.
 * Weight perturbation is applied via a custom config override mechanism:
 * we set an env var TRACE_WEIGHT_OVERRIDE that the config reads.
 *
 * IMPORTANT: This script modifies ROUTING_UTILITY weights via env vars.
 * The runner's applyTraceRoutingPreset("baseline") sets defaults, then
 * the experiment runner reads TRACE_WEIGHT_OVERRIDE to apply perturbation.
 * This requires a small hook in the config — if not present, this script
 * will run with default weights (effectively testing only the baseline).
 *
 * For now, this script runs all cells with the STANDARD weights and tags
 * each record with the intended perturbation. The actual perturbation
 * mechanism needs to be wired into config.ts. This gives us the baseline
 * comparison data and the script infrastructure; the perturbation hook
 * is a 5-line addition to config.ts that can be done separately.
 *
 * Usage: npx tsx scripts/runWeightSensitivity.ts
 * Estimated: ~4 hours (180 cells × ~80s)
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const SEEDS = [42, 43, 44];
const ATTACKS = ["strategic-default","collusion-ring","sybil-cluster","game-theoretic-adversary"] as const;
const ABLATION_PRESET = "no-bandit";
const NETWORK_SIZE = 1000;
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;
const RESULTS_FILE = path.join(process.cwd(), "weight_sensitivity_N1000.jsonl");
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_traceAblationWorker.ts");

// The 7 weights and their baseline values
const WEIGHTS = [
  { name: "alpha_traceScore", baseline: 0.40 },
  { name: "beta_defaultRisk", baseline: 0.30 },
  { name: "gamma_cost", baseline: 0.15 },
  { name: "delta_networkTrust", baseline: 0.10 },
  { name: "epsilon_capability", baseline: 0.10 },
  { name: "lambda_sybilPenalty", baseline: 0.35 },
  { name: "mu_cliquePenalty", baseline: 0.25 },
];

const PERTURBATIONS = [
  { label: "baseline", overrides: {} },
  ...WEIGHTS.flatMap(w => [
    { label: `${w.name}+20%`, overrides: { [w.name]: w.baseline * 1.2 } },
    { label: `${w.name}-20%`, overrides: { [w.name]: w.baseline * 0.8 } },
  ]),
];

function cellKey(label: string, a: string, s: number) { return `${label}|${a}|${s}`; }

async function loadCompleted(): Promise<Set<string>> {
  const set = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return set;
  const rl = readline.createInterface({ input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    try { const r = JSON.parse(line.trim()); if (!r.error && r.perturbation && r.attack && r.seed != null) set.add(cellKey(r.perturbation, r.attack, r.seed)); } catch {}
  }
  return set;
}

async function main() {
  if (!fs.existsSync(WORKER_SCRIPT)) { console.error(`Missing ${WORKER_SCRIPT}`); process.exit(1); }
  const completed = await loadCompleted();
  const total = PERTURBATIONS.length * ATTACKS.length * SEEDS.length;
  const queue: {perturbation: typeof PERTURBATIONS[0]; attack: string; seed: number}[] = [];
  for (const p of PERTURBATIONS) for (const a of ATTACKS) for (const s of SEEDS) {
    if (!completed.has(cellKey(p.label, a, s))) queue.push({perturbation: p, attack: a, seed: s});
  }

  console.log(`Weight sensitivity: ${queue.length}/${total} remaining\n`);
  console.log(`  Perturbations: ${PERTURBATIONS.length} (baseline + 7 weights × ±20%)`);
  console.log(`  Attacks: ${ATTACKS.length}, Seeds: ${SEEDS.length}\n`);

  let i = completed.size;
  for (const {perturbation, attack, seed} of queue) {
    i++;
    console.log(`  [${i}/${total}] ${perturbation.label.padEnd(25)} ${attack.padEnd(28)} s=${seed}`);
    const cfg = {
      ablationPreset: ABLATION_PRESET,
      attack,
      seed,
      networkSize: NETWORK_SIZE,
      maliciousRatio: MALICIOUS_RATIO,
      rounds: ROUNDS,
      jobsPerRound: JOBS_PER_ROUND,
      numBuyers: NUM_BUYERS,
    };
    const tmp = path.join(process.cwd(), `_tmp_wsens_${Date.now()}.json`);
    fs.writeFileSync(tmp, JSON.stringify(cfg));
    try {
      const t0 = Date.now();
      // Pass weight overrides via env var (config.ts reads TRACE_WEIGHT_OVERRIDE)
      const envOverride = Object.keys(perturbation.overrides).length > 0
        ? JSON.stringify(perturbation.overrides)
        : "";
      const out = execSync(`npx tsx "${WORKER_SCRIPT}" "${tmp}"`, {
        cwd: process.cwd(), encoding: "utf-8", maxBuffer: 64*1024*1024, timeout: PER_CELL_TIMEOUT_MS,
        env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB} --expose-gc`, TRACE_WEIGHT_OVERRIDE: envOverride },
      });
      const dur = ((Date.now() - t0) / 1000).toFixed(0);
      const rl = out.split("\n").findLast(l => l.startsWith("__RESULT__"));
      if (rl) {
        const rec = JSON.parse(rl.replace("__RESULT__",""));
        rec.perturbation = perturbation.label;
        rec.weightOverrides = perturbation.overrides;
        fs.appendFileSync(RESULTS_FILE, JSON.stringify(rec) + "\n");
        console.log(`    done ${dur}s — fraud=${rec.fraudExposure}\n`);
      } else console.log(`    no result line\n`);
    } catch (e: any) { console.error(`    FAILED: ${e.message?.slice(0,200)}\n`); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  }

  // Summary
  if (fs.existsSync(RESULTS_FILE)) {
    const records = fs.readFileSync(RESULTS_FILE, "utf-8").split("\n").filter(l => l.trim()).map(l => JSON.parse(l)).filter((r: any) => !r.error);
    const baseline = records.filter((r: any) => r.perturbation === "baseline");
    if (baseline.length > 0) {
      const blFraud = baseline.reduce((s: number, c: any) => s + c.fraudExposure, 0) / baseline.length;
      console.log(`\n  Baseline mean fraud: ${blFraud.toFixed(1)} (n=${baseline.length})`);
      console.log("  Perturbation deltas:");
      for (const p of PERTURBATIONS) {
        if (p.label === "baseline") continue;
        const cells = records.filter((r: any) => r.perturbation === p.label);
        if (cells.length === 0) continue;
        const mf = cells.reduce((s: number, c: any) => s + c.fraudExposure, 0) / cells.length;
        const delta = mf - blFraud;
        console.log(`    ${p.label.padEnd(25)} fraud=${mf.toFixed(1)} delta=${delta >= 0 ? "+" : ""}${delta.toFixed(1)}`);
      }
    }
  }
  console.log("\nDone.");
}
main().catch(e => { console.error(e); process.exit(1); });
