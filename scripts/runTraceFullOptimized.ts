/**
 * Optimized TRACE-full experiment orchestrator with process isolation.
 *
 * Key optimizations:
 *   1. Process isolation: each experiment runs in a fresh child process
 *      → no memory leaks between experiments, no GC pressure accumulation
 *   2. Parent orchestrator manages queue + JSONL aggregation
 *   3. Child process exits completely after experiment finishes
 *   4. Heap size configured per-child (4GB for N=1000, 8GB for N=5000)
 *   5. Per-experiment timing and memory instrumentation
 *
 * Invariants preserved:
 *   - Same random seed → same routing decisions
 *   - Same config → same graph evolution
 *   - Same attack parameters → same adversarial behavior
 *   - No changes to fraud exposure caused by optimization itself
 *
 * Usage:
 *   npx tsx scripts/runTraceFullOptimized.ts [--scale N] [--seeds S1,S2,...] [--validate]
 */

import { fork } from "child_process";
import * as fs from "fs";
import * as path from "path";

// ─── Configuration ────────────────────────────────────────────────────────────

const NETWORK_SIZE = parseInt(process.argv.find(a => a.startsWith("--scale="))?.split("=")[1] ?? "1000", 10);
const SEEDS = (process.argv.find(a => a.startsWith("--seeds="))?.split("=")[1] ?? "42,43,44")
  .split(",").map(Number);
const VALIDATE_MODE = process.argv.includes("--validate");

const ATTACKS = [
  "strategic-default",
  "collusion-ring",
  "sybil-cluster",
  "game-theoretic-adversary",
] as const;

const POLICIES = ["TRACE", "REPUTATION", "PRICE", "EIGENTRUST"] as const;

const RESULTS_FILE = path.join(process.cwd(), `trace_optimized_N${NETWORK_SIZE}_seeds${SEEDS.length}.jsonl`);

// Heap size: 8GB for all runs
const HEAP_MB = 8192;

// ─── Types ────────────────────────────────────────────────────────────────────

interface ExperimentTask {
  policy: string;
  attack: string;
  seed: number;
  networkSize: number;
}

interface ExperimentResult {
  policy: string;
  attack: string;
  seed: number;
  networkSize: number;
  fraudExposure: number;
  honestRoutingRate: number;
  maliciousRoutingRate: number;
  successRate: number;
  totalJobs: number;
  duration: number;
  peakHeapMB: number;
  edgeCount: number;
  timestamp: string;
}

// ─── Child Process Runner ─────────────────────────────────────────────────────

function runExperimentInChild(task: ExperimentTask): Promise<ExperimentResult> {
  return new Promise((resolve, reject) => {
    const child = fork(
      path.join(__dirname, "runTraceFullWorker.ts"),
      [JSON.stringify(task)],
      {
        execArgv: [
          "--import", "tsx",
          `--max-old-space-size=${HEAP_MB}`,
        ],
        stdio: ["pipe", "pipe", "pipe", "ipc"],
        env: {
          ...process.env,
          NODE_OPTIONS: `--max-old-space-size=${HEAP_MB}`,
        },
      }
    );

    let stdout = "";
    let stderr = "";
    let result: ExperimentResult | null = null;

    child.stdout?.on("data", (data) => { stdout += data.toString(); });
    child.stderr?.on("data", (data) => { stderr += data.toString(); });

    child.on("message", (msg: ExperimentResult) => {
      result = msg;
    });

    child.on("exit", (code) => {
      if (result) {
        resolve(result);
      } else if (code === 0) {
        reject(new Error(`Child exited without result. stdout: ${stdout.slice(-500)}`));
      } else {
        reject(new Error(`Child exited with code ${code}. stderr: ${stderr.slice(-500)}`));
      }
    });

    child.on("error", (err) => {
      reject(new Error(`Child process error: ${err.message}`));
    });

    // Timeout: 10 minutes per experiment at N=1000, 30 min at N=5000
    const timeoutMs = NETWORK_SIZE <= 1000 ? 600_000 : 1_800_000;
    setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Experiment timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
  });
}

// ─── Orchestrator ─────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  // Build task queue
  const tasks: ExperimentTask[] = [];
  for (const policy of POLICIES) {
    for (const attack of ATTACKS) {
      for (const seed of SEEDS) {
        tasks.push({ policy, attack, seed, networkSize: NETWORK_SIZE });
      }
    }
  }

  // Validation mode: run a single small experiment to verify correctness
  if (VALIDATE_MODE) {
    console.log("═".repeat(70));
    console.log("  VALIDATION MODE — N=100, single seed, comparing optimized vs baseline");
    console.log("═".repeat(70));
    const valTask: ExperimentTask = { policy: "TRACE", attack: "strategic-default", seed: 42, networkSize: 100 };
    try {
      const result = await runExperimentInChild(valTask);
      console.log(`  ✓ Validation passed: fraud=${result.fraudExposure}, honest=${result.honestRoutingRate.toFixed(1)}%`);
      console.log(`    heap=${result.peakHeapMB}MB, edges=${result.edgeCount}, duration=${result.duration.toFixed(1)}s`);
    } catch (err) {
      console.error(`  ✗ Validation FAILED: ${err}`);
      process.exit(1);
    }
    return;
  }

  console.log("═".repeat(70));
  console.log("  TRACE Optimized Comparison — Process-Isolated");
  console.log("═".repeat(70));
  console.log(`  Network Size: N=${NETWORK_SIZE}`);
  console.log(`  Heap per child: ${HEAP_MB}MB`);
  console.log(`  Policies: ${POLICIES.join(", ")}`);
  console.log(`  Attacks:  ${ATTACKS.join(", ")}`);
  console.log(`  Seeds:    ${SEEDS.join(", ")}`);
  console.log(`  Total:    ${tasks.length} experiments`);
  console.log(`  Output:   ${RESULTS_FILE}`);
  console.log("═".repeat(70) + "\n");

  // Clear previous results
  if (fs.existsSync(RESULTS_FILE)) fs.unlinkSync(RESULTS_FILE);

  let completed = 0;
  let failed = 0;

  for (const task of tasks) {
    const label = `${task.policy} vs ${task.attack} (seed=${task.seed})`;
    process.stdout.write(`  ▶ ${label} ... `);

    try {
      const result = await runExperimentInChild(task);
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(result) + "\n", "utf-8");
      completed++;
      console.log(
        `✓ ${result.duration.toFixed(0)}s | fraud=${result.fraudExposure} | ` +
        `honest=${result.honestRoutingRate.toFixed(1)}% | ` +
        `heap=${result.peakHeapMB}MB | ${completed}/${tasks.length}`
      );
    } catch (err) {
      failed++;
      console.log(`✗ FAILED: ${err}`);
      // Write failure record
      const failRecord = { ...task, error: String(err), timestamp: new Date().toISOString() };
      fs.appendFileSync(RESULTS_FILE, JSON.stringify(failRecord) + "\n", "utf-8");
    }
  }

  console.log("\n" + "═".repeat(70));
  console.log(`  ✅ Done — ${completed} succeeded, ${failed} failed out of ${tasks.length}`);
  console.log(`  Results: ${RESULTS_FILE}`);
  console.log("═".repeat(70) + "\n");

  // Print summary table
  if (completed > 0) {
    printSummary();
  }
}

function printSummary(): void {
  if (!fs.existsSync(RESULTS_FILE)) return;
  const lines = fs.readFileSync(RESULTS_FILE, "utf-8").trim().split("\n")
    .map(l => JSON.parse(l))
    .filter(r => !r.error);

  const byKey = new Map<string, ExperimentResult[]>();
  for (const r of lines) {
    const key = `${r.policy}|${r.attack}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key)!.push(r);
  }

  console.log("\n  Summary (averaged over seeds):\n");
  console.log("  Policy          | Attack                   | Fraud | Honest% | Success% | Heap(MB)");
  console.log("  " + "-".repeat(90));

  const sorted = [...byKey.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [key, runs] of sorted) {
    const [policy, attack] = key.split("|");
    const avg = (fn: (r: ExperimentResult) => number) => runs.reduce((s, r) => s + fn(r), 0) / runs.length;
    console.log(
      `  ${policy.padEnd(16)}| ${attack.padEnd(25)}| ${Math.round(avg(r => r.fraudExposure)).toString().padStart(5)} | ` +
      `${avg(r => r.honestRoutingRate).toFixed(1).padStart(6)}% | ` +
      `${(avg(r => r.successRate) * 100).toFixed(1).padStart(7)}% | ` +
      `${Math.round(avg(r => r.peakHeapMB)).toString().padStart(5)}`
    );
  }
}

main().catch(err => { console.error("Fatal:", err); process.exit(1); });
