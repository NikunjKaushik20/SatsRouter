/**
 * Adversary ratio sensitivity sweep.
 * Tests no-bandit at 20%, 40%, 50% malicious ratio (30% is the baseline).
 * 3 ratios × 4 attacks × 5 seeds = 60 cells.
 * Output: adversary_ratio_sweep_N1000.jsonl
 *
 * Usage: npx tsx scripts/runAdversaryRatioSweep.ts
 * Estimated: ~80 min
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const SEEDS = [42, 43, 44, 45, 46];
const ATTACKS = ["strategic-default","collusion-ring","sybil-cluster","game-theoretic-adversary"] as const;
const RATIOS = [0.20, 0.40, 0.50];
const ABLATION_PRESET = "no-bandit";
const NETWORK_SIZE = 1000;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;
const RESULTS_FILE = path.join(process.cwd(), "adversary_ratio_sweep_N1000.jsonl");
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_traceAblationWorker.ts");

function cellKey(r: number, a: string, s: number) { return `${r}|${a}|${s}`; }

async function loadCompleted(): Promise<Set<string>> {
  const set = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return set;
  const rl = readline.createInterface({ input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    try { const r = JSON.parse(line.trim()); if (!r.error && r.maliciousRatio && r.attack && r.seed != null) set.add(cellKey(r.maliciousRatio, r.attack, r.seed)); } catch {}
  }
  return set;
}

async function main() {
  if (!fs.existsSync(WORKER_SCRIPT)) { console.error(`Missing ${WORKER_SCRIPT}`); process.exit(1); }
  const completed = await loadCompleted();
  const total = RATIOS.length * ATTACKS.length * SEEDS.length;
  const queue: {ratio: number; attack: string; seed: number}[] = [];
  for (const ratio of RATIOS) for (const a of ATTACKS) for (const s of SEEDS) if (!completed.has(cellKey(ratio, a, s))) queue.push({ratio, attack: a, seed: s});

  console.log(`Adversary ratio sweep: ${queue.length}/${total} remaining\n`);

  let i = completed.size;
  for (const {ratio, attack, seed} of queue) {
    i++;
    console.log(`  [${i}/${total}] MR=${(ratio*100).toFixed(0)}% ${attack.padEnd(28)} s=${seed}`);
    const cfg = { ablationPreset: ABLATION_PRESET, attack, seed, networkSize: NETWORK_SIZE, maliciousRatio: ratio, rounds: ROUNDS, jobsPerRound: JOBS_PER_ROUND, numBuyers: NUM_BUYERS };
    const tmp = path.join(process.cwd(), `_tmp_ratio_${Date.now()}.json`);
    fs.writeFileSync(tmp, JSON.stringify(cfg));
    try {
      const t0 = Date.now();
      const out = execSync(`npx tsx "${WORKER_SCRIPT}" "${tmp}"`, { cwd: process.cwd(), encoding: "utf-8", maxBuffer: 64*1024*1024, timeout: PER_CELL_TIMEOUT_MS, env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB} --expose-gc` } });
      const dur = ((Date.now() - t0) / 1000).toFixed(0);
      const rl = out.split("\n").findLast(l => l.startsWith("__RESULT__"));
      if (rl) { const rec = JSON.parse(rl.replace("__RESULT__","")); rec.maliciousRatio = ratio; fs.appendFileSync(RESULTS_FILE, JSON.stringify(rec) + "\n"); console.log(`    done ${dur}s — fraud=${rec.fraudExposure} MR=${rec.maliciousRoutingRate?.toFixed(1)}%\n`); }
      else console.log(`    no result line\n`);
    } catch (e: any) { console.error(`    FAILED: ${e.message?.slice(0,200)}\n`); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  }
  console.log("Done.");
}
main().catch(e => { console.error(e); process.exit(1); });
