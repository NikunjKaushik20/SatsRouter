/**
 * Smoke test: v2.1-full vs no-bandit on synthetic-dense graph.
 * 3 seeds × 4 attacks × 2 configs = 24 cells.
 *
 * Usage: npx tsx scripts/runDenseSmokeTest.ts
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import Database from "better-sqlite3";

const SEEDS = [42, 43];
const ATTACKS = ["strategic-default", "collusion-ring", "sybil-cluster", "game-theoretic-adversary"] as const;
const NETWORK_SIZE = 1000;
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const SEED_FILE = path.join(process.cwd(), "data", "real", "synthetic-dense-seed-N1000.json");
const RESULTS_FILE = path.join(process.cwd(), "results_www", "dense_smoke_test.jsonl");
const V2_WORKER = path.join(process.cwd(), "scripts", "_v2MatrixWorker.ts");
const NB_WORKER = path.join(process.cwd(), "scripts", "_traceNoBanditRealGraphWorker.ts");
const DB_PATH = path.join(process.cwd(), "dev.db");

interface CellSpec {
  label: string;
  attack: string;
  seed: number;
  workerType: "no-bandit" | "v2-full" | "v1-baseline" | "policy-baseline";
  policy?: "REPUTATION" | "PRICE" | "EIGENTRUST";
}

function wipeDB() {
  try {
    const db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = OFF");
    for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_prisma%' AND name NOT LIKE 'sqlite_%'").all() as any[]) {
      db.exec(`DELETE FROM "${row.name}"`);
    }
    db.pragma("foreign_keys = ON");
    db.exec("VACUUM");
    db.close();
  } catch {}
}

async function main() {
  if (!fs.existsSync(SEED_FILE)) {
    console.error(`Missing seed: ${SEED_FILE}\nRun: npx tsx scripts/generateSyntheticDenseSeed.ts`);
    process.exit(1);
  }

  // Ensure output dir
  const outDir = path.dirname(RESULTS_FILE);
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  // Remove old results
  if (fs.existsSync(RESULTS_FILE)) fs.unlinkSync(RESULTS_FILE);

  // Build cell queue: all configs for each attack×seed
  const queue: CellSpec[] = [];
  for (const seed of SEEDS) {
    for (const attack of ATTACKS) {
      queue.push({ label: "v1-baseline", attack, seed, workerType: "v1-baseline" });
      queue.push({ label: "no-bandit", attack, seed, workerType: "no-bandit" });
      queue.push({ label: "v2.1-full", attack, seed, workerType: "v2-full" });
      queue.push({ label: "REPUTATION", attack, seed, workerType: "policy-baseline", policy: "REPUTATION" });
      queue.push({ label: "PRICE", attack, seed, workerType: "policy-baseline", policy: "PRICE" });
      queue.push({ label: "EIGENTRUST", attack, seed, workerType: "policy-baseline", policy: "EIGENTRUST" });
    }
  }

  const total = queue.length;
  console.log(`\n═══════════════════════════════════════════════════════════`);
  console.log(`  DENSE SMOKE TEST: 6 configs × 4 attacks × ${SEEDS.length} seeds`);
  console.log(`  Graph: synthetic-dense-seed-N1000`);
  console.log(`  Cells: ${total}`);
  console.log(`═══════════════════════════════════════════════════════════\n`);

  for (let i = 0; i < queue.length; i++) {
    const cell = queue[i];
    console.log(`  [${i + 1}/${total}] ${cell.label.padEnd(12)} | ${cell.attack.padEnd(28)} | s${cell.seed}`);

    wipeDB();

    const tmp = path.join(process.cwd(), `_tmp_dense_smoke_${Date.now()}.json`);
    let workerScript: string;

    if (cell.workerType === "v2-full" || cell.workerType === "v1-baseline" || cell.workerType === "policy-baseline") {
      // v2 worker config — v1-baseline uses all flags false, v2.1-full uses all true
      // policy-baseline uses the specified policy with no v2 flags
      const isV1orBaseline = cell.workerType === "v1-baseline" || cell.workerType === "policy-baseline";
      const policy = cell.policy || "TRACE";
      const cfg = {
        cellId: `dense|${cell.label}|${cell.attack}|s${cell.seed}`,
        policyLabel: policy,
        policy: policy,
        ablation: null,
        attack: cell.attack,
        seed: cell.seed,
        networkSize: NETWORK_SIZE,
        rounds: ROUNDS,
        jobsPerRound: JOBS_PER_ROUND,
        maliciousRatio: MALICIOUS_RATIO,
        configHash: "dense-smoke",
        v2Config: {
          DR_ENABLED: !isV1orBaseline,
          CR_ENABLED: !isV1orBaseline,
          XS_ENABLED: !isV1orBaseline,
          LG_ENABLED: !isV1orBaseline,
          GG_ENABLED: !isV1orBaseline,
          PT_ENABLED: !isV1orBaseline,
        },
        v2Label: cell.label,
        realGraphSeedFile: SEED_FILE,
      };
      fs.writeFileSync(tmp, JSON.stringify(cfg));
      workerScript = V2_WORKER;
    } else {
      // no-bandit config with dense seed
      const cfg = {
        ablationPreset: "no-bandit",
        attack: cell.attack,
        seed: cell.seed,
        networkSize: NETWORK_SIZE,
        maliciousRatio: MALICIOUS_RATIO,
        rounds: ROUNDS,
        jobsPerRound: JOBS_PER_ROUND,
        numBuyers: NUM_BUYERS,
        realGraphSeedFile: SEED_FILE,
      };
      fs.writeFileSync(tmp, JSON.stringify(cfg));
      workerScript = NB_WORKER;
    }

    try {
      const out = execSync(`npx tsx "${workerScript}" "${tmp}"`, {
        cwd: process.cwd(),
        encoding: "utf-8",
        maxBuffer: 64 * 1024 * 1024,
        timeout: PER_CELL_TIMEOUT_MS,
        env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=8192 --expose-gc" },
      });
      const rl = out.split("\n").findLast(l => l.startsWith("__RESULT__"));
      if (rl) {
        const rec = rl.replace("__RESULT__", "");
        const r = JSON.parse(rec);
        // Augment with our label
        r.configLabel = cell.label;
        r.graphType = "synthetic-dense";
        fs.appendFileSync(RESULTS_FILE, JSON.stringify(r) + "\n");
        console.log(`    ✓ fraud=${r.fraudExposure ?? r.totalFraud} sats (${((r.wallClockMs ?? 0) / 1000).toFixed(1)}s)`);
      } else {
        console.log(`    ⚠ no result line`);
      }
    } catch (e: any) {
      console.error(`    ✗ FAILED: ${e.message?.slice(0, 200)}`);
      // Write error record
      fs.appendFileSync(RESULTS_FILE, JSON.stringify({
        error: true, configLabel: cell.label, attack: cell.attack, seed: cell.seed,
        message: e.message?.slice(0, 500),
      }) + "\n");
    } finally {
      try { fs.unlinkSync(tmp); } catch {}
    }
  }

  // ── Print summary ──
  console.log(`\n═══════════════════════════════════════════════════════════`);
  console.log(`  RESULTS SUMMARY`);
  console.log(`═══════════════════════════════════════════════════════════\n`);

  const results: any[] = [];
  if (fs.existsSync(RESULTS_FILE)) {
    for (const line of fs.readFileSync(RESULTS_FILE, "utf-8").split("\n").filter(Boolean)) {
      try { results.push(JSON.parse(line)); } catch {}
    }
  }

  // Group by config × attack
  const table: Record<string, Record<string, number[]>> = {};
  for (const r of results) {
    if (r.error) continue;
    const label = r.configLabel || r.v2Label || "unknown";
    const attack = r.attack;
    const fraud = r.fraudExposure ?? r.totalFraud ?? 0;
    if (!table[label]) table[label] = {};
    if (!table[label][attack]) table[label][attack] = [];
    table[label][attack].push(fraud);
  }

  for (const [label, attacks] of Object.entries(table)) {
    console.log(`  ${label}:`);
    for (const [attack, frauds] of Object.entries(attacks)) {
      const mean = frauds.reduce((a, b) => a + b, 0) / frauds.length;
      console.log(`    ${attack.padEnd(28)} ${frauds.join(", ").padEnd(20)} mean=${mean.toFixed(1)}`);
    }
    console.log();
  }

  console.log(`Done. Results: ${RESULTS_FILE}`);
}

main().catch(e => { console.error(e); process.exit(1); });
