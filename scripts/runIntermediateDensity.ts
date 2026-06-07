/**
 * Fix weakness #3: Test intermediate densities (0.5%, 0.8%) to characterize
 * the transition boundary between sparse and dense regimes.
 *
 * Generates synthetic graphs at target densities, then runs no-bandit on
 * collusion-ring (the attack most affected by density) at 5 seeds each.
 * 2 densities × 5 seeds = 10 cells.
 *
 * Output: intermediate_density_sweep_N1000.jsonl
 *
 * NOTE: This script generates its own seed files at the target densities
 * using the same generator as synthetic-dense but with fewer edges.
 * Seed files are written to data/real/synthetic-{density}-seed-N1000.json.
 *
 * Usage: npx tsx scripts/runIntermediateDensity.ts
 * Estimated: ~20 min
 */
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

const SEEDS = [42, 43, 44, 45, 46];
const ATTACK = "collusion-ring"; // most density-sensitive attack
const DENSITIES = [0.005, 0.008]; // 0.5% and 0.8%
const ABLATION_PRESET = "no-bandit";
const NETWORK_SIZE = 1000;
const MALICIOUS_RATIO = 0.3;
const ROUNDS = 60;
const JOBS_PER_ROUND = 5;
const NUM_BUYERS = 5;
const PER_CELL_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_HEAP_MB = 18336;
const RESULTS_FILE = path.join(process.cwd(), "intermediate_density_sweep_N1000.jsonl");
const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_traceNoBanditRealGraphWorker.ts");

function seedFileFor(density: number): string {
  const pct = (density * 100).toFixed(1).replace(".", "_");
  return path.join(process.cwd(), "data", "real", `synthetic-density-${pct}-seed-N1000.json`);
}

function generateSeedFile(density: number): void {
  const filePath = seedFileFor(density);
  if (fs.existsSync(filePath)) return;

  // Generate a random graph at the target density
  const N = NETWORK_SIZE;
  const maxEdges = N * (N - 1); // directed
  const targetEdges = Math.round(maxEdges * density);
  const edges: Array<{source: number; target: number; weight: number; escrowReliability: number; successfulCoJobs: number; economicVolume: number}> = [];
  const edgeSet = new Set<string>();

  const rng = { seed: 12345, next() { this.seed = (this.seed * 1664525 + 1013904223) & 0xffffffff; return (this.seed >>> 0) / 0xffffffff; } };

  while (edges.length < targetEdges) {
    const src = Math.floor(rng.next() * N);
    const tgt = Math.floor(rng.next() * N);
    if (src === tgt) continue;
    const key = `${src}-${tgt}`;
    if (edgeSet.has(key)) continue;
    edgeSet.add(key);
    const positive = rng.next() < 0.895; // 89.5% positive, matching dense
    const reliability = positive ? 0.5 + rng.next() * 0.45 : 0.05 + rng.next() * 0.3;
    edges.push({
      source: src, target: tgt,
      weight: Math.min(5.0, Math.log2(1 + 2) * (1 + Math.log10(1 + 50/100)) * reliability),
      escrowReliability: reliability,
      successfulCoJobs: Math.ceil(rng.next() * 5),
      economicVolume: Math.max(20, Math.round(rng.next() * 100)),
    });
  }

  const seedData = {
    subsetNodeCount: N,
    edgeCount: edges.length,
    density: edges.length / maxEdges,
    positiveReliabilityFraction: edges.filter(e => e.escrowReliability >= 0.5).length / edges.length,
    edges: edges.map(e => ({
      sourceIndex: e.source, targetIndex: e.target,
      weight: e.weight, escrowReliability: e.escrowReliability,
      successfulCoJobs: e.successfulCoJobs, economicVolume: e.economicVolume,
    })),
  };

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(seedData));
  console.log(`  Generated seed file: ${filePath} (${edges.length} edges, ${(edges.length/maxEdges*100).toFixed(2)}% density)`);
}

function cellKey(d: number, s: number) { return `${d}|${ATTACK}|${s}`; }

async function loadCompleted(): Promise<Set<string>> {
  const set = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return set;
  const rl = readline.createInterface({ input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    try { const r = JSON.parse(line.trim()); if (!r.error && r.density != null && r.seed != null) set.add(cellKey(r.density, r.seed)); } catch {}
  }
  return set;
}

async function main() {
  if (!fs.existsSync(WORKER_SCRIPT)) { console.error(`Missing ${WORKER_SCRIPT}`); process.exit(1); }

  // Generate seed files for intermediate densities
  for (const d of DENSITIES) generateSeedFile(d);

  const completed = await loadCompleted();
  const total = DENSITIES.length * SEEDS.length;
  const queue: {density: number; seed: number}[] = [];
  for (const d of DENSITIES) for (const s of SEEDS) if (!completed.has(cellKey(d, s))) queue.push({density: d, seed: s});
  console.log(`Intermediate density sweep: ${queue.length}/${total} remaining\n`);

  let i = completed.size;
  for (const {density, seed} of queue) {
    i++;
    const pct = (density * 100).toFixed(1);
    console.log(`  [${i}/${total}] density=${pct}% ${ATTACK} s=${seed}`);
    const cfg = { ablationPreset: ABLATION_PRESET, attack: ATTACK, seed, networkSize: NETWORK_SIZE, maliciousRatio: MALICIOUS_RATIO, rounds: ROUNDS, jobsPerRound: JOBS_PER_ROUND, numBuyers: NUM_BUYERS, realGraphSeedFile: seedFileFor(density) };
    const tmp = path.join(process.cwd(), `_tmp_intdens_${Date.now()}.json`);
    fs.writeFileSync(tmp, JSON.stringify(cfg));
    try {
      const t0 = Date.now();
      const out = execSync(`npx tsx "${WORKER_SCRIPT}" "${tmp}"`, { cwd: process.cwd(), encoding: "utf-8", maxBuffer: 64*1024*1024, timeout: PER_CELL_TIMEOUT_MS, env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${WORKER_HEAP_MB} --expose-gc` } });
      const dur = ((Date.now() - t0) / 1000).toFixed(0);
      const rl = out.split("\n").findLast(l => l.startsWith("__RESULT__"));
      if (rl) {
        const rec = JSON.parse(rl.replace("__RESULT__",""));
        rec.density = density;
        fs.appendFileSync(RESULTS_FILE, JSON.stringify(rec) + "\n");
        console.log(`    done ${dur}s — fraud=${rec.fraudExposure}\n`);
      } else console.log(`    no result line\n`);
    } catch (e: any) { console.error(`    FAILED: ${e.message?.slice(0,200)}\n`); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  }

  // Summary
  if (fs.existsSync(RESULTS_FILE)) {
    const records = fs.readFileSync(RESULTS_FILE, "utf-8").split("\n").filter(l => l.trim()).map(l => JSON.parse(l)).filter((r: any) => !r.error);
    console.log("\n  Density → Collusion fraud:");
    console.log("    0.0% (sparse):  6.4 sats (from main results)");
    for (const d of DENSITIES) {
      const cells = records.filter((r: any) => Math.abs(r.density - d) < 0.001);
      if (cells.length === 0) continue;
      const mf = cells.reduce((s: number, c: any) => s + c.fraudExposure, 0) / cells.length;
      console.log(`    ${(d*100).toFixed(1)}%:          ${mf.toFixed(1)} sats (n=${cells.length})`);
    }
    console.log("    1.2% (Alpha):   47.1 sats (from Alpha results)");
    console.log("    1.85% (OTC):    45.1 sats (from OTC results)");
  }
  console.log("\nDone.");
}
main().catch(e => { console.error(e); process.exit(1); });
