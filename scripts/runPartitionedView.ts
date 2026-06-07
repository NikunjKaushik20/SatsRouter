/**
 * Multi-buyer partitioned-view experiment.
 * Tests whether the exploration-cost finding survives under partial observability.
 *
 * 4 policies × 4 attacks × 5 seeds = 80 cells.
 * Each cell runs 5 independent buyer sessions (local evidence only).
 *
 * Output: partitioned_view_N1000_5seeds.jsonl
 *
 * Usage: npx tsx scripts/runPartitionedView.ts
 * Estimated: ~2-3 hours (80 cells × ~90-120s each due to 5 sessions per cell)
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const SEEDS = [42, 43, 44, 45, 46];
const ATTACKS = ["strategic-default","collusion-ring","sybil-cluster","game-theoretic-adversary"] as const;
const POLICIES = ["TRACE", "REPUTATION", "PRICE", "EIGENTRUST"] as const;
// For TRACE, we test both full and no-bandit
const TRACE_ABLATIONS = ["full", "no-bandit"] as const;
const NETWORK_SIZE = 1000;
const MALICIOUS_RATIO = 0.3;
const NUM_BUYER_SESSIONS = 5;
const ROUNDS_PER_SESSION = 60;
const JOBS_PER_ROUND = 1; // 1 job/round × 60 rounds × 5 sessions = 300 total (matches contract)
const PER_CELL_TIMEOUT_MS = 30 * 60 * 1000; // 30 min (5 sessions per cell)
const WORKER_HEAP_MB = 18336;
const RESULTS_FILE = path.join(process.cwd(), "partitioned_view_N1000_5seeds.jsonl");
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_partitionedViewWorker.ts");

function cellKey(p: string, ab: string, a: string, s: number) { return `${p}|${ab}|${a}|${s}`; }

async function loadCompleted(): Promise<Set<string>> {
  const set = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return set;
  const rl = readline.createInterface({ input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    try {
      const r = JSON.parse(line.trim());
      if (!r.error && r.policy && r.attack && r.seed != null) {
        set.add(cellKey(r.policy, r.ablationPreset || "full", r.attack, r.seed));
      }
    } catch {}
  }
  return set;
}

interface CellSpec {
  policy: string;
  ablationPreset: string | undefined;
  attack: string;
  seed: number;
}

function buildQueue(completed: Set<string>): CellSpec[] {
  const queue: CellSpec[] = [];
  // TRACE-full and TRACE-no-bandit
  for (const ab of TRACE_ABLATIONS) {
    for (const a of ATTACKS) {
      for (const s of SEEDS) {
        if (!completed.has(cellKey("TRACE", ab, a, s))) {
          queue.push({ policy: "TRACE", ablationPreset: ab === "full" ? undefined : ab, attack: a, seed: s });
        }
      }
    }
  }
  // Baselines (no ablation)
  for (const p of ["REPUTATION", "PRICE", "EIGENTRUST"] as const) {
    for (const a of ATTACKS) {
      for (const s of SEEDS) {
        if (!completed.has(cellKey(p, "full", a, s))) {
          queue.push({ policy: p, ablationPreset: undefined, attack: a, seed: s });
        }
      }
    }
  }
  return queue;
}

async function main() {
  if (!fs.existsSync(WORKER_SCRIPT)) { console.error(`Missing ${WORKER_SCRIPT}`); process.exit(1); }
  const completed = await loadCompleted();
  const queue = buildQueue(completed);
  const total = (TRACE_ABLATIONS.length + 3) * ATTACKS.length * SEEDS.length; // 5 variants × 4 × 5 = 100

  console.log("═".repeat(72));
  console.log("  Partitioned-view multi-buyer experiment");
  console.log("═".repeat(72));
  console.log(`  Policies       : TRACE-full, TRACE-no-bandit, REPUTATION, PRICE, EIGENTRUST`);
  console.log(`  Attacks        : ${ATTACKS.join(", ")}`);
  console.log(`  Seeds          : ${SEEDS.length}`);
  console.log(`  Buyer sessions : ${NUM_BUYER_SESSIONS} (local evidence per session)`);
  console.log(`  Jobs/session   : ${ROUNDS_PER_SESSION} × ${JOBS_PER_ROUND} = ${ROUNDS_PER_SESSION * JOBS_PER_ROUND}`);
  console.log(`  Total jobs/cell: ${NUM_BUYER_SESSIONS * ROUNDS_PER_SESSION * JOBS_PER_ROUND} (matches single-orchestrator contract)`);
  console.log(`  Total cells    : ${total}`);
  console.log(`  Remaining      : ${queue.length}`);
  console.log(`  Output         : ${RESULTS_FILE}`);
  console.log("═".repeat(72) + "\n");

  let i = completed.size;
  for (const spec of queue) {
    i++;
    const label = spec.ablationPreset ? `${spec.policy}-${spec.ablationPreset}` : spec.policy;
    console.log(`  [${i}/${total}] ${label.padEnd(16)} ${spec.attack.padEnd(28)} s=${spec.seed}`);

    const cfg: any = {
      policy: spec.policy,
      attack: spec.attack,
      seed: spec.seed,
      networkSize: NETWORK_SIZE,
      maliciousRatio: MALICIOUS_RATIO,
      numBuyerSessions: NUM_BUYER_SESSIONS,
      roundsPerSession: ROUNDS_PER_SESSION,
      jobsPerRound: JOBS_PER_ROUND,
    };
    if (spec.ablationPreset) cfg.ablationPreset = spec.ablationPreset;

    const tmp = path.join(process.cwd(), `_tmp_pv_${Date.now()}.json`);
    fs.writeFileSync(tmp, JSON.stringify(cfg));
    try {
      const t0 = Date.now();
      const out = execSync(`npx tsx "${WORKER_SCRIPT}" "${tmp}"`, {
        cwd: process.cwd(), encoding: "utf-8", maxBuffer: 64*1024*1024,
        timeout: PER_CELL_TIMEOUT_MS,
        env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB} --expose-gc` },
      });
      const dur = ((Date.now() - t0) / 1000).toFixed(0);
      const rl = out.split("\n").findLast(l => l.startsWith("__RESULT__"));
      if (rl) {
        const rec = rl.replace("__RESULT__","");
        fs.appendFileSync(RESULTS_FILE, rec + "\n");
        const r = JSON.parse(rec);
        console.log(`    done ${dur}s — fraud=${r.fraudExposure} MR=${r.maliciousRoutingRate?.toFixed(1)}%\n`);
      } else console.log(`    no result line\n`);
    } catch (e: any) { console.error(`    FAILED: ${e.message?.slice(0,200)}\n`); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  }
  console.log("Done.");
}
main().catch(e => { console.error(e); process.exit(1); });
