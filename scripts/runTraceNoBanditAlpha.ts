/**
 * TRACE-no-bandit × Bitcoin Alpha × 4 attacks × 10 seeds = 40 cells.
 * Uses _traceNoBanditRealGraphWorker.ts with the Alpha seed.
 *
 * Usage: npx tsx scripts/runTraceNoBanditAlpha.ts
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const SEEDS = [42, 43, 44, 45, 46, 47, 48, 49, 50, 51];
const ATTACKS = ["strategic-default","collusion-ring","sybil-cluster","game-theoretic-adversary"] as const;
const ABLATION_PRESET = "no-bandit";
const NETWORK_SIZE = 1000;
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;
const SEED_FILE = path.join(process.cwd(), "data", "real", "bitcoin-alpha-seed-N1000.json");
const RESULTS_FILE = path.join(process.cwd(), "trace_no_bandit_alpha_N1000_10seeds.jsonl");
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_traceNoBanditRealGraphWorker.ts");

function cellKey(a: string, s: number) { return `${ABLATION_PRESET}|${a}|${s}`; }

async function loadCompleted(): Promise<Set<string>> {
  const set = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return set;
  const rl = readline.createInterface({ input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    try { const r = JSON.parse(line.trim()); if (!r.error && r.attack && r.seed) set.add(cellKey(r.attack, r.seed)); } catch {}
  }
  return set;
}

async function main() {
  if (!fs.existsSync(WORKER_SCRIPT)) { console.error(`Missing ${WORKER_SCRIPT}`); process.exit(1); }
  if (!fs.existsSync(SEED_FILE)) { console.error(`Missing seed file: ${SEED_FILE}\nRun: npx tsx scripts/loadBitcoinAlpha.ts --n 1000`); process.exit(1); }
  const completed = await loadCompleted();
  const total = ATTACKS.length * SEEDS.length;
  const queue: {attack: string; seed: number}[] = [];
  for (const a of ATTACKS) for (const s of SEEDS) if (!completed.has(cellKey(a, s))) queue.push({attack: a, seed: s});
  console.log(`no-bandit × Bitcoin Alpha: ${queue.length}/${total} remaining\n`);

  let i = completed.size;
  for (const {attack, seed} of queue) {
    i++;
    console.log(`  [${i}/${total}] ${attack.padEnd(28)} s=${seed} — running...`);
    const cfg = { ablationPreset: ABLATION_PRESET, attack, seed, networkSize: NETWORK_SIZE, maliciousRatio: MALICIOUS_RATIO, rounds: ROUNDS, jobsPerRound: JOBS_PER_ROUND, numBuyers: NUM_BUYERS, realGraphSeedFile: SEED_FILE };
    const tmp = path.join(process.cwd(), `_tmp_alpha_nb_${Date.now()}.json`);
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
