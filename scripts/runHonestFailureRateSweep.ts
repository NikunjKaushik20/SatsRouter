/**
 * Honest failure rate sensitivity sweep.
 * Tests no-bandit at 5% (baseline), 15%, and 25% honest failure rate.
 * 3 rates × 4 attacks × 5 seeds = 60 cells.
 * Output: honest_failure_rate_sweep_N1000.jsonl
 *
 * The honestFailureRate parameter controls the base probability that an
 * honest provider fails a job (simulating real-world stochastic quality).
 * Higher rates reduce the signal-to-noise ratio of the trace-score filter.
 *
 * Usage: npx tsx scripts/runHonestFailureRateSweep.ts
 * Estimated: ~80 min
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const SEEDS = [42, 43, 44, 45, 46];
const ATTACKS = ["strategic-default","collusion-ring","sybil-cluster","game-theoretic-adversary"] as const;
const FAILURE_RATES = [0.05, 0.15, 0.25];
const ABLATION_PRESET = "no-bandit";
const NETWORK_SIZE = 1000;
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;
const RESULTS_FILE = path.join(process.cwd(), "honest_failure_rate_sweep_N1000.jsonl");
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_traceAblationWorker.ts");

function cellKey(rate: number, a: string, s: number) { return `${rate}|${a}|${s}`; }

async function loadCompleted(): Promise<Set<string>> {
  const set = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return set;
  const rl = readline.createInterface({ input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    try { const r = JSON.parse(line.trim()); if (!r.error && r.honestFailureRate != null && r.attack && r.seed != null) set.add(cellKey(r.honestFailureRate, r.attack, r.seed)); } catch {}
  }
  return set;
}

async function main() {
  if (!fs.existsSync(WORKER_SCRIPT)) { console.error(`Missing ${WORKER_SCRIPT}`); process.exit(1); }
  const completed = await loadCompleted();
  const total = FAILURE_RATES.length * ATTACKS.length * SEEDS.length;
  const queue: {rate: number; attack: string; seed: number}[] = [];
  for (const rate of FAILURE_RATES) for (const a of ATTACKS) for (const s of SEEDS) if (!completed.has(cellKey(rate, a, s))) queue.push({rate, attack: a, seed: s});

  console.log(`Honest failure rate sweep: ${queue.length}/${total} remaining\n`);

  let i = completed.size;
  for (const {rate, attack, seed} of queue) {
    i++;
    console.log(`  [${i}/${total}] HFR=${(rate*100).toFixed(0)}% ${attack.padEnd(28)} s=${seed}`);
    const cfg = {
      ablationPreset: ABLATION_PRESET,
      attack,
      seed,
      networkSize: NETWORK_SIZE,
      maliciousRatio: MALICIOUS_RATIO,
      rounds: ROUNDS,
      jobsPerRound: JOBS_PER_ROUND,
      numBuyers: NUM_BUYERS,
      honestFailureRate: rate,
    };
    const tmp = path.join(process.cwd(), `_tmp_hfr_${Date.now()}.json`);
    fs.writeFileSync(tmp, JSON.stringify(cfg));
    try {
      const t0 = Date.now();
      const out = execSync(`npx tsx "${WORKER_SCRIPT}" "${tmp}"`, { cwd: process.cwd(), encoding: "utf-8", maxBuffer: 64*1024*1024, timeout: PER_CELL_TIMEOUT_MS, env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB} --expose-gc` } });
      const dur = ((Date.now() - t0) / 1000).toFixed(0);
      const rl = out.split("\n").findLast(l => l.startsWith("__RESULT__"));
      if (rl) {
        const rec = JSON.parse(rl.replace("__RESULT__",""));
        rec.honestFailureRate = rate;
        fs.appendFileSync(RESULTS_FILE, JSON.stringify(rec) + "\n");
        console.log(`    done ${dur}s — fraud=${rec.fraudExposure} MR=${rec.maliciousRoutingRate?.toFixed(1)}%\n`);
      } else console.log(`    no result line\n`);
    } catch (e: any) { console.error(`    FAILED: ${e.message?.slice(0,200)}\n`); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  }
  console.log("Done.");
}
main().catch(e => { console.error(e); process.exit(1); });
