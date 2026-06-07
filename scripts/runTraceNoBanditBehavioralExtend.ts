/**
 * Extends trace_no_bandit_behavioral_N1000_5seeds.jsonl from n=5 to n=10.
 * Seeds [47..51] (the existing file has [42..46]).
 * Reuses _traceNoBanditBehavioralWorker.ts.
 *
 * Usage: npx tsx scripts/runTraceNoBanditBehavioralExtend.ts
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const SEEDS = [47, 48, 49, 50, 51];
const ABLATION_PRESET = "no-bandit";
const ATTACK = "game-theoretic-behavioral";
const NETWORK_SIZE = 1000;
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;
const RESULTS_FILE = path.join(process.cwd(), "trace_no_bandit_behavioral_N1000_5seeds.jsonl");
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_traceNoBanditBehavioralWorker.ts");

function cellKey(seed: number) { return `${ABLATION_PRESET}|${ATTACK}|${seed}`; }

async function loadCompleted(): Promise<Set<string>> {
  const set = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return set;
  const rl = readline.createInterface({ input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    try { const r = JSON.parse(line.trim()); if (!r.error && r.seed) set.add(cellKey(r.seed)); } catch {}
  }
  return set;
}

async function main() {
  if (!fs.existsSync(WORKER_SCRIPT)) { console.error(`Missing ${WORKER_SCRIPT}`); process.exit(1); }
  const completed = await loadCompleted();
  const queue = SEEDS.filter(s => !completed.has(cellKey(s)));
  console.log(`Behavioral GT extension: ${queue.length} cells remaining (seeds ${queue.join(",")})\n`);

  for (const seed of queue) {
    console.log(`  [s=${seed}] running...`);
    const cfg = { ablationPreset: ABLATION_PRESET, seed, networkSize: NETWORK_SIZE, maliciousRatio: MALICIOUS_RATIO, rounds: ROUNDS, jobsPerRound: JOBS_PER_ROUND, numBuyers: NUM_BUYERS };
    const tmp = path.join(process.cwd(), `_tmp_beh_ext_${Date.now()}.json`);
    fs.writeFileSync(tmp, JSON.stringify(cfg));
    try {
      const out = execSync(`npx tsx "${WORKER_SCRIPT}" "${tmp}"`, { cwd: process.cwd(), encoding: "utf-8", maxBuffer: 64*1024*1024, timeout: PER_CELL_TIMEOUT_MS, env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB} --expose-gc` } });
      const rl = out.split("\n").findLast(l => l.startsWith("__RESULT__"));
      if (rl) { fs.appendFileSync(RESULTS_FILE, rl.replace("__RESULT__","") + "\n"); const r = JSON.parse(rl.replace("__RESULT__","")); console.log(`  [s=${seed}] done — fraud=${r.fraudExposure} MR=${r.maliciousRoutingRate?.toFixed(1)}%\n`); }
      else console.log(`  [s=${seed}] no result line\n`);
    } catch (e: any) { console.error(`  [s=${seed}] FAILED: ${e.message?.slice(0,200)}\n`); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  }
  console.log("Done.");
}
main().catch(e => { console.error(e); process.exit(1); });
