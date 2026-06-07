/**
 * TRACE Ablation Study — Process-Isolated Memory-Safe Execution
 *
 * Each experiment runs in a FRESH CHILD PROCESS to prevent:
 *   - Singleton/cache accumulation across experiments
 *   - Prisma connection pool leaks
 *   - V8 heap fragmentation from long-running processes
 *
 * The parent orchestrator handles:
 *   - Scheduling experiments
 *   - JSONL result aggregation
 *   - Resume support (skips completed experiments)
 *   - Heap telemetry logging
 *
 * Usage:
 *   npx tsx scripts/runAblationStudy.ts [networkSize] [seedCount]
 *
 * Output: ablation_results_N{size}_seeds{count}.jsonl
 */

import { execSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as readline from "readline";

// ─── Configuration ────────────────────────────────────────────────────────────

const NETWORK_SIZE = parseInt(process.argv[2]) || 1000;
const SEED_COUNT = parseInt(process.argv[3]) || 3;
const SEEDS = Array.from({ length: SEED_COUNT }, (_, i) => 42 + i);

type AblationPreset =
  | "full" | "clean" | "no-ppr" | "no-bayes" | "no-entropy"
  | "no-cusum" | "no-bandit" | "no-graph" | "lite" | "graph-only" | "reputation-only";

const ABLATION_PRESETS: AblationPreset[] = [
  "full", "clean", "no-ppr", "no-bayes", "no-entropy",
  "no-cusum", "no-bandit", "no-graph", "lite", "graph-only", "reputation-only",
];

type AttackType = "strategic-default" | "collusion-ring" | "sybil-cluster" | "game-theoretic-adversary" | "none";

const ATTACKS: AttackType[] = [
  "strategic-default", "collusion-ring", "sybil-cluster", "game-theoretic-adversary", "none",
];

const BASELINES: Array<"REPUTATION" | "PRICE" | "EIGENTRUST"> = [
  "REPUTATION", "PRICE", "EIGENTRUST",
];

// ─── Output ───────────────────────────────────────────────────────────────────

const RESULTS_FILE = path.join(
  process.cwd(),
  `ablation_results_N${NETWORK_SIZE}_seeds${SEED_COUNT}.jsonl`
);

// ─── Resume Support ───────────────────────────────────────────────────────────

async function loadCompletedKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  if (!fs.existsSync(RESULTS_FILE)) return keys;
  const rl = readline.createInterface({
    input: fs.createReadStream(RESULTS_FILE, { encoding: "utf-8" }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const r = JSON.parse(trimmed);
      keys.add(`${r.variant}|${r.attack}|${r.seed}`);
    } catch { /* skip malformed */ }
  }
  return keys;
}

// ─── Child Process Worker Script ──────────────────────────────────────────────

const WORKER_SCRIPT = path.join(process.cwd(), "scripts", "_ablationWorker.ts");

function ensureWorkerScript(): void {
  if (fs.existsSync(WORKER_SCRIPT)) return;
  fs.writeFileSync(WORKER_SCRIPT, `
/**
 * Ablation Worker — runs a single experiment in an isolated process.
 * Invoked by runAblationStudy.ts. Do not run directly.
 *
 * Args: <configJSON>
 * Outputs: JSON result to stdout (last line)
 */
import { runExperiment, DEFAULT_CONFIG, getAblationConfig } from "../src/lib/trace/experiments";
import type { TraceAblationPreset } from "../src/lib/trace/experiments";
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import * as path from "path";

interface WorkerConfig {
  variant: string;
  policy: string;
  attack: string;
  seed: number;
  agents: number;
  ablationPreset?: string;
}

async function main() {
  const configArg = process.argv[2];
  if (!configArg) { process.exit(1); }
  const wc: WorkerConfig = JSON.parse(configArg);

  const dbPath = path.join(process.cwd(), "dev.db");
  const prisma = new PrismaClient({
    log: [],
    adapter: new PrismaBetterSqlite3({ url: \`file:\${dbPath}\` }),
  });

  // Full cleanup before experiment
  try {
    await prisma.routingDecision.deleteMany({});
    await prisma.job.deleteMany({});
    await prisma.trustEdge.deleteMany({});
    await prisma.economicEvent.deleteMany({});
    await prisma.scoreHistory.deleteMany({});
    await prisma.buyer.deleteMany({});
    await prisma.provider.deleteMany({});
  } catch {}

  await prisma.$disconnect();

  // Run experiment
  const startTime = Date.now();
  const experimentConfig = {
    ...DEFAULT_CONFIG,
    policy: wc.policy as any,
    attack: wc.attack as any,
    agents: wc.agents,
    maliciousRatio: 0.2,
    seed: wc.seed,
    rounds: 60,
    jobsPerRound: 5,
    numBuyers: 5,
    propagationDelayRounds: 2,
    traceAblation: wc.ablationPreset ? getAblationConfig(wc.ablationPreset as TraceAblationPreset) : undefined,
  };

  await runExperiment(experimentConfig);
  const duration = (Date.now() - startTime) / 1000;

  // Collect metrics
  const prisma2 = new PrismaClient({
    log: [],
    adapter: new PrismaBetterSqlite3({ url: \`file:\${dbPath}\` }),
  });

  const maliciousProviders = await prisma2.provider.findMany({
    where: { isActive: true, name: { contains: "[M]" } },
    select: { id: true },
  });
  const maliciousIds = new Set(maliciousProviders.map(p => p.id));

  const jobs = await prisma2.job.findMany({
    where: { buyerId: { startsWith: "experiment-buyer" } },
    select: { providerId: true, status: true, priceSats: true },
  });

  const totalJobs = jobs.length;
  const maliciousJobs = jobs.filter(j => maliciousIds.has(j.providerId));
  const honestJobs = jobs.filter(j => !maliciousIds.has(j.providerId));
  const failedMalicious = maliciousJobs.filter(j => j.status === "failed");
  const successfulJobs = jobs.filter(j => j.status === "completed");

  const result = {
    variant: wc.variant,
    attack: wc.attack,
    seed: wc.seed,
    networkSize: wc.agents,
    fraudExposure: failedMalicious.reduce((s, j) => s + j.priceSats, 0),
    maliciousRoutingRate: totalJobs > 0 ? (maliciousJobs.length / totalJobs) * 100 : 0,
    honestRoutingRate: totalJobs > 0 ? (honestJobs.length / totalJobs) * 100 : 0,
    successRate: totalJobs > 0 ? successfulJobs.length / totalJobs : 1,
    totalJobs,
    duration,
    timestamp: new Date().toISOString(),
  };

  await prisma2.$disconnect();

  // Output result as last line (parent reads this)
  console.log("__RESULT__" + JSON.stringify(result));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
`);
}

// ─── Experiment Execution ─────────────────────────────────────────────────────

function runExperimentInSubprocess(
  variant: string,
  policy: string,
  attack: string,
  seed: number,
  ablationPreset?: string
): { variant: string; attack: string; seed: number; fraudExposure: number; honestRoutingRate: number; maliciousRoutingRate: number; successRate: number; totalJobs: number; duration: number } | null {
  const workerConfig = JSON.stringify({
    variant, policy, attack, seed, agents: NETWORK_SIZE, ablationPreset,
  });

  try {
    const output = execSync(
      `npx tsx scripts/_ablationWorker.ts "${workerConfig.replace(/"/g, '\\"')}"`,
      {
        cwd: process.cwd(),
        encoding: "utf-8",
        maxBuffer: 50 * 1024 * 1024, // 50MB output buffer
        timeout: 600_000, // 10 minute timeout per experiment
        env: {
          ...process.env,
          NODE_OPTIONS: "--max-old-space-size=8192",
        },
      }
    );

    // Extract result from last __RESULT__ line
    const lines = output.split("\n");
    const resultLine = lines.findLast(l => l.startsWith("__RESULT__"));
    if (!resultLine) {
      console.error("    ✗ No result line in worker output");
      return null;
    }
    return JSON.parse(resultLine.replace("__RESULT__", ""));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200);
    console.error(`    ✗ Subprocess failed: ${msg}`);
    return null;
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  ensureWorkerScript();

  console.log("═".repeat(70));
  console.log("  TRACE ABLATION STUDY — Process-Isolated Execution");
  console.log("═".repeat(70));
  console.log(`  Network Size : ${NETWORK_SIZE}`);
  console.log(`  Seeds        : ${SEED_COUNT}`);
  console.log(`  Variants     : ${ABLATION_PRESETS.length} TRACE + ${BASELINES.length} baselines`);
  console.log(`  Attacks      : ${ATTACKS.length}`);
  const total = (ABLATION_PRESETS.length + BASELINES.length) * ATTACKS.length * SEED_COUNT;
  console.log(`  Total        : ${total} experiments`);
  console.log(`  Output       : ${RESULTS_FILE}`);
  console.log(`  Isolation    : subprocess per experiment (8GB heap each)`);
  console.log("═".repeat(70) + "\n");

  const completedKeys = await loadCompletedKeys();
  console.log(`  Resuming: ${completedKeys.size} / ${total} already done\n`);

  let completed = completedKeys.size;
  let failed = 0;

  // Build experiment queue
  interface ExperimentSpec {
    variant: string;
    policy: string;
    attack: AttackType;
    seed: number;
    ablationPreset?: string;
  }

  const queue: ExperimentSpec[] = [];

  for (const preset of ABLATION_PRESETS) {
    for (const attack of ATTACKS) {
      for (const seed of SEEDS) {
        const key = `TRACE-${preset}|${attack}|${seed}`;
        if (!completedKeys.has(key)) {
          queue.push({ variant: `TRACE-${preset}`, policy: "TRACE", attack, seed, ablationPreset: preset });
        }
      }
    }
  }

  for (const policy of BASELINES) {
    for (const attack of ATTACKS) {
      for (const seed of SEEDS) {
        const key = `${policy}|${attack}|${seed}`;
        if (!completedKeys.has(key)) {
          queue.push({ variant: policy, policy, attack, seed });
        }
      }
    }
  }

  console.log(`  Remaining: ${queue.length} experiments\n`);

  for (const spec of queue) {
    const key = `${spec.variant}|${spec.attack}|${spec.seed}`;
    console.log(`  ▶ ${spec.variant} vs ${spec.attack} (seed=${spec.seed})`);

    const result = runExperimentInSubprocess(
      spec.variant, spec.policy, spec.attack, spec.seed, spec.ablationPreset
    );

    if (result) {
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(result) + "\n", "utf-8");
      completed++;
      console.log(
        `    ✓ ${result.duration.toFixed(0)}s | fraud=${result.fraudExposure} | ` +
        `honest=${result.honestRoutingRate.toFixed(1)}% | ` +
        `${completed}/${total} (${((completed / total) * 100).toFixed(1)}%)\n`
      );
    } else {
      failed++;
      console.log(`    ✗ Failed | ${completed}/${total}\n`);
    }
  }

  console.log("\n" + "═".repeat(70));
  console.log(`  ✅ ABLATION STUDY COMPLETE`);
  console.log(`  Completed: ${completed} | Failed: ${failed} | Total: ${total}`);
  console.log(`  Results: ${RESULTS_FILE}`);
  console.log("═".repeat(70) + "\n");
}

main().catch(err => {
  console.error("Fatal:", err);
  process.exit(1);
});
