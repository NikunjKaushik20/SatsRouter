/**
 * All 4 policies × synthetic-dense × 3 attacks × 5 seeds = 60 cells.
 * Attacks: strategic-default, collusion-ring, sybil-cluster.
 * (game-theoretic already done — fraud=0 for all policies on dense)
 *
 * Uses _bitcoinOTCWorker.ts which accepts any policy + realGraphSeedFile.
 * For TRACE this runs full TRACE (no ablation preset = all mechanisms on).
 *
 * Usage: npx tsx scripts/runTraceFullDense.ts
 * Estimated: 60 cells × ~120s = ~120 min
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const SEEDS = [42, 43, 44, 45, 46];
const ATTACKS = ["strategic-default", "collusion-ring", "sybil-cluster"] as const;
const POLICIES = ["TRACE", "REPUTATION", "PRICE", "EIGENTRUST"] as const;
const NETWORK_SIZE = 1000;
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;
const SEED_FILE = path.join(process.cwd(), "data", "real", "synthetic-dense-seed-N1000.json");
const RESULTS_FILE = path.join(process.cwd(), "dense_all_policies_N1000_5seeds.jsonl");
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
  if (!fs.existsSync(SEED_FILE)) { console.error(`Missing seed file: ${SEED_FILE}`); process.exit(1); }
  const completed = await loadCompleted();
  const total = POLICIES.length * ATTACKS.length * SEEDS.length;
  const queue: {policy: string; attack: string; seed: number}[] = [];
  for (const p of POLICIES) for (const a of ATTACKS) for (const s of SEEDS) if (!completed.has(cellKey(p, a, s))) queue.push({policy: p, attack: a, seed: s});

  console.log("═".repeat(72));
  console.log("  All policies × synthetic-dense × 3 attacks × 5 seeds");
  console.log("═".repeat(72));
  console.log(`  Policies : ${POLICIES.join(", ")}`);
  console.log(`  Attacks  : ${ATTACKS.join(", ")}`);
  console.log(`  Seeds    : ${SEEDS.length} (${SEEDS[0]}..${SEEDS[SEEDS.length-1]})`);
  console.log(`  Total    : ${total} cells`);
  console.log(`  Resume   : ${completed.size}/${total} done`);
  console.log(`  Remaining: ${queue.length}`);
  console.log(`  Output   : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");

  let i = completed.size;
  for (const {policy, attack, seed} of queue) {
    i++;
    console.log(`  [${i}/${total}] ${policy.padEnd(11)} ${attack.padEnd(28)} s=${seed} — running...`);
    const cfg = { policy, attack, seed, networkSize: NETWORK_SIZE, maliciousRatio: MALICIOUS_RATIO, rounds: ROUNDS, jobsPerRound: JOBS_PER_ROUND, numBuyers: NUM_BUYERS, realGraphSeedFile: SEED_FILE };
    const tmp = path.join(process.cwd(), `_tmp_dense_all_${Date.now()}.json`);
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

  // Summary
  if (fs.existsSync(RESULTS_FILE)) {
    const records = fs.readFileSync(RESULTS_FILE, "utf-8").split("\n").filter(l => l.trim()).map(l => JSON.parse(l)).filter((r: any) => !r.error);
    console.log("\n  Summary (means):");
    console.log("  " + ["policy","attack","n","fraud","MR%"].map(s => s.padEnd(14)).join(""));
    for (const p of POLICIES) {
      for (const a of ATTACKS) {
        const cells = records.filter((r: any) => r.policy === p && r.attack === a);
        if (cells.length === 0) continue;
        const mf = cells.reduce((s: number, c: any) => s + c.fraudExposure, 0) / cells.length;
        const mm = cells.reduce((s: number, c: any) => s + c.maliciousRoutingRate, 0) / cells.length;
        console.log("  " + [p, a, String(cells.length), mf.toFixed(1), mm.toFixed(1)+"%"].map(s => s.padEnd(14)).join(""));
      }
    }
  }
  console.log("\nDone.");
}
main().catch(e => { console.error(e); process.exit(1); });
