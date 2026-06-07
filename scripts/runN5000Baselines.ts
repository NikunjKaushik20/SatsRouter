/**
 * Fix weakness #4: N=5000 baselines at 5 seeds (REPUTATION, PRICE, EIGENTRUST).
 * 3 policies × 4 attacks × 5 seeds = 60 cells.
 * Output: n5000_baselines_5seeds.jsonl
 *
 * Uses _bitcoinOTCWorker.ts (accepts any policy, no real-graph seed needed
 * for synthetic — just don't pass realGraphSeedFile).
 *
 * NOTE: This is expensive (~10 hours). Run overnight.
 *
 * Usage: npx tsx scripts/runN5000Baselines.ts
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const SEEDS = [42, 43, 44, 45, 46];
const ATTACKS = ["strategic-default","collusion-ring","sybil-cluster","game-theoretic-adversary"] as const;
const POLICIES = ["REPUTATION", "PRICE", "EIGENTRUST"] as const;
const NETWORK_SIZE = 5000;
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 30 * 60 * 1000; // 30 min for N=5000
const WORKER_HEAP_MB = 18336;
const RESULTS_FILE = path.join(process.cwd(), "n5000_baselines_5seeds.jsonl");
// Use the ablation worker for TRACE variants, but for baselines we need
// a worker that accepts arbitrary policies. The _bitcoinOTCWorker accepts
// policy + no realGraphSeedFile = synthetic run.
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_bitcoinOTCWorker.ts");

function cellKey(p: string, a: string, s: number) { return `${p}|${a}|${s}`; }

async function loadCompleted(): Promise<Set<string>> {
  const set = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return set;
  const rl = readline.createInterface({ input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    try { const r = JSON.parse(line.trim()); if (!r.error && r.policy && r.attack && r.seed != null) set.add(cellKey(r.policy, r.attack, r.seed)); } catch {}
  }
  return set;
}

async function main() {
  if (!fs.existsSync(WORKER_SCRIPT)) { console.error(`Missing ${WORKER_SCRIPT}`); process.exit(1); }
  const completed = await loadCompleted();
  const total = POLICIES.length * ATTACKS.length * SEEDS.length;
  const queue: {policy: string; attack: string; seed: number}[] = [];
  for (const p of POLICIES) for (const a of ATTACKS) for (const s of SEEDS) if (!completed.has(cellKey(p, a, s))) queue.push({policy: p, attack: a, seed: s});

  console.log(`N=5000 baselines: ${queue.length}/${total} remaining\n`);

  let i = completed.size;
  for (const {policy, attack, seed} of queue) {
    i++;
    console.log(`  [${i}/${total}] ${policy.padEnd(11)} ${attack.padEnd(28)} s=${seed}`);
    // _bitcoinOTCWorker expects: policy, attack, seed, networkSize, maliciousRatio,
    // rounds, jobsPerRound, numBuyers, realGraphSeedFile
    // For synthetic (no real graph), we pass a dummy that doesn't exist — but
    // actually the worker requires it. Let's just not pass it and see if it works.
    // Actually, looking at the worker code, realGraphSeedFile is required in the interface.
    // We need to pass an empty string or handle it. Let's pass empty string.
    const cfg = { policy, attack, seed, networkSize: NETWORK_SIZE, maliciousRatio: MALICIOUS_RATIO, rounds: ROUNDS, jobsPerRound: JOBS_PER_ROUND, numBuyers: NUM_BUYERS, realGraphSeedFile: "" };
    const tmp = path.join(process.cwd(), `_tmp_n5k_bl_${Date.now()}.json`);
    fs.writeFileSync(tmp, JSON.stringify(cfg));
    try {
      const t0 = Date.now();
      const out = execSync(`npx tsx "${WORKER_SCRIPT}" "${tmp}"`, { cwd: process.cwd(), encoding: "utf-8", maxBuffer: 64*1024*1024, timeout: PER_CELL_TIMEOUT_MS, env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB} --expose-gc` } });
      const dur = ((Date.now() - t0) / 1000).toFixed(0);
      const rl = out.split("\n").findLast(l => l.startsWith("__RESULT__"));
      if (rl) { const rec = rl.replace("__RESULT__",""); fs.appendFileSync(RESULTS_FILE, rec + "\n"); const r = JSON.parse(rec); console.log(`  [${i}/${total}] done ${dur}s — fraud=${r.fraudExposure} MR=${r.maliciousRoutingRate?.toFixed(1)}%\n`); }
      else console.log(`  [${i}/${total}] no result line\n`);
    } catch (e: any) { console.error(`  [${i}/${total}] FAILED: ${e.message?.slice(0,200)}\n`); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  }
  console.log("Done.");
}
main().catch(e => { console.error(e); process.exit(1); });
