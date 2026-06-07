/**
 * Game-theoretic adversary percentile threshold sweep.
 * Tests p50, p60, p75, p90 on no-bandit × game-theoretic × 5 seeds = 20 cells.
 * Requires modifying the adversary's threshold per cell — uses env var.
 * Output: p75_threshold_sweep_N1000.jsonl
 *
 * NOTE: The game-theoretic adversary reads its percentile from the
 * attackParams.exploitPercentile field in ExperimentConfig. The worker
 * passes attackParams through to the runner. We set it per cell.
 *
 * Usage: npx tsx scripts/runP75ThresholdSweep.ts
 * Estimated: ~30 min
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const SEEDS = [42, 43, 44, 45, 46];
const PERCENTILES = [50, 60, 75, 90];
const ABLATION_PRESET = "no-bandit";
const ATTACK = "game-theoretic-adversary";
const NETWORK_SIZE = 1000;
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;
const RESULTS_FILE = path.join(process.cwd(), "p75_threshold_sweep_N1000.jsonl");
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_traceAblationWorker.ts");

function cellKey(p: number, s: number) { return `${p}|${s}`; }

async function loadCompleted(): Promise<Set<string>> {
  const set = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return set;
  const rl = readline.createInterface({ input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    try { const r = JSON.parse(line.trim()); if (!r.error && r.exploitPercentile && r.seed != null) set.add(cellKey(r.exploitPercentile, r.seed)); } catch {}
  }
  return set;
}

async function main() {
  if (!fs.existsSync(WORKER_SCRIPT)) { console.error(`Missing ${WORKER_SCRIPT}`); process.exit(1); }
  const completed = await loadCompleted();
  const total = PERCENTILES.length * SEEDS.length;
  const queue: {percentile: number; seed: number}[] = [];
  for (const p of PERCENTILES) for (const s of SEEDS) if (!completed.has(cellKey(p, s))) queue.push({percentile: p, seed: s});

  console.log(`p75 threshold sweep: ${queue.length}/${total} remaining\n`);

  let i = completed.size;
  for (const {percentile, seed} of queue) {
    i++;
    console.log(`  [${i}/${total}] p${percentile} s=${seed}`);
    // The worker reads attackParams from the config; the runner passes them
    // to the attack constructor. exploitPercentile overrides the default p75.
    const cfg = {
      ablationPreset: ABLATION_PRESET,
      attack: ATTACK,
      seed,
      networkSize: NETWORK_SIZE,
      maliciousRatio: MALICIOUS_RATIO,
      rounds: ROUNDS,
      jobsPerRound: JOBS_PER_ROUND,
      numBuyers: NUM_BUYERS,
      attackParams: { exploitPercentile: percentile },
    };
    const tmp = path.join(process.cwd(), `_tmp_p75_${Date.now()}.json`);
    fs.writeFileSync(tmp, JSON.stringify(cfg));
    try {
      const t0 = Date.now();
      const out = execSync(`npx tsx "${WORKER_SCRIPT}" "${tmp}"`, { cwd: process.cwd(), encoding: "utf-8", maxBuffer: 64*1024*1024, timeout: PER_CELL_TIMEOUT_MS, env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB} --expose-gc` } });
      const dur = ((Date.now() - t0) / 1000).toFixed(0);
      const rl = out.split("\n").findLast(l => l.startsWith("__RESULT__"));
      if (rl) {
        const rec = JSON.parse(rl.replace("__RESULT__",""));
        rec.exploitPercentile = percentile; // tag for resume
        fs.appendFileSync(RESULTS_FILE, JSON.stringify(rec) + "\n");
        console.log(`    done ${dur}s — fraud=${rec.fraudExposure} MR=${rec.maliciousRoutingRate?.toFixed(1)}%\n`);
      } else console.log(`    no result line\n`);
    } catch (e: any) { console.error(`    FAILED: ${e.message?.slice(0,200)}\n`); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  }

  // Summary
  if (fs.existsSync(RESULTS_FILE)) {
    const records = fs.readFileSync(RESULTS_FILE, "utf-8").split("\n").filter(l => l.trim()).map(l => JSON.parse(l)).filter((r: any) => !r.error);
    console.log("\n  Summary:");
    for (const p of PERCENTILES) {
      const cells = records.filter((r: any) => r.exploitPercentile === p);
      if (cells.length === 0) continue;
      const mf = cells.reduce((s: number, c: any) => s + c.fraudExposure, 0) / cells.length;
      console.log(`    p${p}: fraud=${mf.toFixed(1)} (n=${cells.length})`);
    }
  }
  console.log("\nDone.");
}
main().catch(e => { console.error(e); process.exit(1); });
