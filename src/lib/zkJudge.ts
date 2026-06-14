import { spawn } from "child_process";
import { prisma } from "./db";
import { Capability, Registry } from "./registry";

export interface ZKJudgeInput {
  capability: Capability;
  providerOutput: unknown;
  qualityCriteria: string;
}

export interface ZKJudgeOutput {
  pass: boolean;
  reason: string;
  schemaValid: boolean;
  criteriaChecks: Array<{
    rule: string;
    passed: boolean;
    details: string;
  }>;
  zkProof?: {
    receipt: Uint8Array;
    verified: boolean;
  };
}

const ZK_JUDGE_HOST_PATH = process.env.ZK_JUDGE_HOST_PATH || "./zk-judge/target/release/zk-judge-host";

const CAPABILITY_MAP: Record<Capability, string> = {
  competitor_analysis: "competitor_analysis",
  market_analyzer: "market_analyzer",
  environmental_data: "environmental_data",
  weather_intelligence: "weather_intelligence",
  railway_network: "railway_network",
  exam_center_mapping: "exam_center_mapping",
  route_vulnerability: "route_vulnerability",
  student_impact: "student_impact",
  historical_pattern: "historical_pattern",
  policy_recommendation: "policy_recommendation",
  adversarial_red_team: "adversarial_red_team",
};

export async function runZKJudge(input: ZKJudgeInput): Promise<ZKJudgeOutput> {
  const capabilityStr = CAPABILITY_MAP[input.capability];

  return new Promise((resolve, reject) => {
    const child = spawn(ZK_JUDGE_HOST_PATH, [
      "--capability", capabilityStr,
      "--input", JSON.stringify({
        capability: input.capability,
        providerOutput: input.providerOutput,
        qualityCriteria: input.qualityCriteria,
      })
    ], {
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      env: { ...process.env, RUST_BACKTRACE: "1" }
    });

    let stdout = "";
    let stderr = "";

    child.stdout?.on("data", (data) => {
      stdout += data.toString();
    });

    child.stderr?.on("data", (data) => {
      stderr += data.toString();
    });

    child.on("close", (code) => {
      if (code !== 0) {
        console.error("ZK Judge host error:", stderr);
        reject(new Error(`ZK Judge exited with code ${code}: ${stderr}`));
        return;
      }

      try {
        const result = JSON.parse(stdout.trim());
        resolve(result);
      } catch (e) {
        console.error("Failed to parse ZK Judge output:", stdout);
        reject(new Error("Failed to parse ZK Judge output"));
      }
    });

    child.on("error", (err) => {
      console.error("ZK Judge spawn error:", err);
      reject(err);
    });
  });
}

async function runLegacyJudge(input: ZKJudgeInput): Promise<ZKJudgeOutput> {
  // Import dynamically to avoid circular dependency
  const { runJudge } = await import("../agents/judge");
  
  const result = await runJudge(input.capability, input.providerOutput);
  
  return {
    pass: result.pass,
    reason: result.reason,
    schemaValid: true,
    criteriaChecks: [],
  };
}

export async function runZKJudgeWithReceipt(
  input: ZKJudgeInput,
  jobId: string
): Promise<ZKJudgeOutput> {
  const startTime = Date.now();
  
  const result = await runZKJudge(input);
  
  // Log ZK proof generation
  await prisma.eventLog.create({
    data: {
      type: "zk_judge",
      message: `ZK Judge verification: ${result.pass ? "PASS" : "FAIL"} (${Date.now() - startTime}ms)`,
      data: JSON.stringify({
        jobId,
        capability: input.capability,
        pass: result.pass,
        reason: result.reason,
        hasZKProof: !!result.zkProof,
        durationMs: Date.now() - startTime,
      }),
    },
  });

  return result;
}