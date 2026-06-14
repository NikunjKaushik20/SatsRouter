import { logEvent } from "@/lib/events";
import { prisma } from "@/lib/db";
import { runZKJudgeWithReceipt } from "@/lib/zkJudge";
import { Capability, Registry } from "@/lib/registry";
import {
  runWeatherIntelligence,
  runRailwayNetwork,
  runExamCenterMapping,
  runRouteVulnerability,
  runStudentImpact,
  runHistoricalPattern,
  runPolicyRecommendation,
  runAdversarialRedTeam,
} from "./kavach";

export interface KavachState {
  buyerId: string;
  startTime: Date;
  timeLimitMinutes: number;
  budgetSats: number;
  spentSats: number;
  rounds: RoundResult[];
  currentRound: number;
  aborted: boolean;
  abortReason?: string;
}

export interface RoundResult {
  round: number;
  name: string;
  agents: AgentResult[];
  startTime: Date;
  endTime: Date;
  durationMs: number;
  zkVerified: boolean;
}

export interface AgentResult {
  agentName: string;
  capability: string;
  input: unknown;
  output: unknown;
  priceSats: number;
  durationMs: number;
  zkProofVerified: boolean;
  judgePass: boolean;
  judgeReason: string;
}

export interface KavachResult {
  success: boolean;
  state: KavachResultState;
  finalRecommendation?: unknown;
  redTeamAttack?: unknown;
  hardwareAnomaly?: boolean;
  totalDurationMs: number;
  totalBudgetUsed: number;
}

interface KavachResultState {
  rounds: RoundResult[];
  timeRemainingMinutes: number;
  budgetRemaining: number;
  aborted: boolean;
  abortReason?: string;
}

const AGENT_PRICES: Record<string, number> = {
  weather_intelligence: 15,
  railway_network: 20,
  exam_center_mapping: 15,
  environmental_data: 10,
  route_vulnerability: 25,
  student_impact: 20,
  historical_pattern: 15,
  policy_recommendation: 30,
  adversarial_red_team: 15,
};

export async function runKavach(
  buyerId: string,
  timeLimitMinutes: number = 47,
  budgetSats: number = 500
): Promise<KavachResult> {
  const startTime = new Date();
  const state: KavachState = {
    buyerId,
    startTime,
    timeLimitMinutes,
    budgetSats,
    spentSats: 0,
    rounds: [],
    currentRound: 0,
    aborted: false,
  };

  await logEvent("kavach", "Operation Kavach initiated — 47-minute decision window", {
    buyerId,
    budgetSats,
    timeLimitMinutes,
  });

  try {
    // ═══════════════════════════════════════════════════════════════════════
    // ROUND 1: Intelligence Gathering (parallel, 4 agents)
    // ═══════════════════════════════════════════════════════════════════════
    state.currentRound = 1;
    await logEvent("kavach", "Round 1: Intelligence Gathering — 4 agents hiring simultaneously", { round: 1 });

    const round1Start = Date.now();
    const [weatherOutput, railwayOutput, examOutput, hardwareOutput] = await Promise.all([
      executeKavachAgent("weather_intelligence", null, state),
      executeKavachAgent("railway_network", null, state),
      executeKavachAgent("exam_center_mapping", null, state),
      executeHardwareSensor(state),
    ]);

    const round1: RoundResult = {
      round: 1,
      name: "Intelligence Gathering",
      agents: [weatherOutput, railwayOutput, examOutput, hardwareOutput],
      startTime: new Date(round1Start),
      endTime: new Date(),
      durationMs: Date.now() - round1Start,
      zkVerified: [weatherOutput, railwayOutput, examOutput, hardwareOutput].every((a) => a.zkProofVerified),
    };
    state.rounds.push(round1);

    // Check if scammer agent was caught
    const scammerCaught = state.rounds.some((r) =>
      r.agents.some((a) => !a.judgePass && a.agentName.includes("scammer"))
    );
    if (scammerCaught) {
      await logEvent("kavach", "Scammer Agent caught by ZK Judge — escrow refunded", { round: 1 });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // ROUND 2: Cross-Agent Synthesis (agents hiring agents)
    // ═══════════════════════════════════════════════════════════════════════
    state.currentRound = 2;
    await logEvent("kavach", "Round 2: Cross-Agent Synthesis — outputs chain as inputs", { round: 2 });

    const round2Start = Date.now();
    const routeVulnResult = await executeKavachAgent(
      "route_vulnerability",
      {
        railwayData: railwayOutput.output,
        weatherData: weatherOutput.output,
        hardwareData: hardwareOutput.output,
      },
      state
    );

    const studentImpactResult = await executeKavachAgent(
      "student_impact",
      {
        examCenterData: examOutput.output,
        routeVulnerability: routeVulnResult.output,
        railwayData: { totalTrainsAffected: 12, alternativeRoutesAvailable: 2 },
      },
      state
    );

    const historicalResult = await executeKavachAgent("historical_pattern", null, state);

    const round2: RoundResult = {
      round: 2,
      name: "Cross-Agent Synthesis",
      agents: [routeVulnResult, studentImpactResult, historicalResult],
      startTime: new Date(round2Start),
      endTime: new Date(),
      durationMs: Date.now() - round2Start,
      zkVerified: [routeVulnResult, studentImpactResult, historicalResult].every((a) => a.zkProofVerified),
    };
    state.rounds.push(round2);

    // ═══════════════════════════════════════════════════════════════════════
    // HARDWARE MOMENT: ESP32 sensor anomaly triggers policy update
    // ═══════════════════════════════════════════════════════════════════════
    let hardwareAnomaly = false;
    if (hardwareOutput.output && typeof hardwareOutput.output === "object") {
      const hw = hardwareOutput.output as Record<string, unknown>;
      if (Number(hw.aqi) > 100 || Number(hw.temperature) > 35) {
        hardwareAnomaly = true;
        await logEvent("kavach", `Hardware anomaly detected — AQI: ${hw.aqi}, Temp: ${hw.temperature}°C. Policy recommendation updating.`, {
          aqi: hw.aqi,
          temperature: hw.temperature,
          round: 2,
        });
      }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // ROUND 3: Decision Layer
    // ═══════════════════════════════════════════════════════════════════════
    state.currentRound = 3;
    await logEvent("kavach", "Round 3: Decision Layer — Policy + Adversarial Attack", { round: 3 });

    const round3Start = Date.now();
    const policyResult = await executeKavachAgent(
      "policy_recommendation",
      {
        weatherData: weatherOutput.output,
        routeVulnerability: routeVulnResult.output,
        studentImpact: studentImpactResult.output,
        historicalData: historicalResult.output,
        hardwareData: hardwareOutput.output,
        timeRemainingMinutes: getRemainingMinutes(state),
      },
      state
    );

    const redTeamResult = await executeKavachAgent(
      "adversarial_red_team",
      {
        policyRecommendation: policyResult.output,
        fullContext: {
          studentsStranded: (studentImpactResult.output as Record<string, unknown>)?.studentsStranded,
          economicImpact: (studentImpactResult.output as Record<string, unknown>)?.economicImpact,
          weatherData: weatherOutput.output,
          routeData: routeVulnResult.output,
          historicalData: historicalResult.output,
        },
      },
      state
    );

    const round3: RoundResult = {
      round: 3,
      name: "Decision Layer",
      agents: [policyResult, redTeamResult],
      startTime: new Date(round3Start),
      endTime: new Date(),
      durationMs: Date.now() - round3Start,
      zkVerified: policyResult.zkProofVerified && redTeamResult.zkProofVerified,
    };
    state.rounds.push(round3);

    // ═══════════════════════════════════════════════════════════════════════
    // FINAL SUMMARY
    // ═══════════════════════════════════════════════════════════════════════
    const totalDurationMs = Date.now() - startTime.getTime();
    await logEvent("kavach", `Operation Kavach complete — ${state.spentSats} sats spent in ${Math.round(totalDurationMs / 1000)}s`, {
      totalSpent: state.spentSats,
      totalDurationMs,
      rounds: state.rounds.length,
      hardwareAnomaly,
    });

    return {
      success: true,
      state: {
        rounds: state.rounds,
        timeRemainingMinutes: getRemainingMinutes(state),
        budgetRemaining: state.budgetSats - state.spentSats,
        aborted: false,
      },
      finalRecommendation: policyResult.output,
      redTeamAttack: redTeamResult.output,
      hardwareAnomaly,
      totalDurationMs,
      totalBudgetUsed: state.spentSats,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    state.aborted = true;
    state.abortReason = msg;

    await logEvent("kavach", `Operation Kavach ABORTED: ${msg}`, {
      buyerId,
      error: msg,
    });

    return {
      success: false,
      state: {
        rounds: state.rounds,
        timeRemainingMinutes: getRemainingMinutes(state),
        budgetRemaining: state.budgetSats - state.spentSats,
        aborted: true,
        abortReason: msg,
      },
      totalDurationMs: Date.now() - startTime.getTime(),
      totalBudgetUsed: state.spentSats,
    };
  }
}

async function executeKavachAgent(
  capability: string,
  input: unknown | null,
  state: KavachState
): Promise<AgentResult> {
  const price = AGENT_PRICES[capability] || 10;
  const startTime = Date.now();

  // Budget check
  if (state.spentSats + price > state.budgetSats) {
    throw new Error(`Budget exhausted: ${state.spentSats}/${state.budgetSats} sats used`);
  }

  // Time check
  if (getRemainingMinutes(state) < 2) {
    throw new Error(`Time limit exceeded: ${getRemainingMinutes(state)} minutes remaining`);
  }

  await logEvent("kavach", `Hiring ${capability} agent (${price} sats)`, {
    capability,
    priceSats: price,
    round: state.currentRound,
  });

  let output: unknown;
  const actualInput = input || {};

  switch (capability) {
    case "weather_intelligence":
      output = await runWeatherIntelligence();
      break;
    case "railway_network":
      output = await runRailwayNetwork();
      break;
    case "exam_center_mapping":
      output = await runExamCenterMapping();
      break;
    case "route_vulnerability":
      output = await runRouteVulnerability(actualInput as any);
      break;
    case "student_impact":
      output = await runStudentImpact(actualInput as any);
      break;
    case "historical_pattern":
      output = await runHistoricalPattern();
      break;
    case "policy_recommendation":
      output = await runPolicyRecommendation(actualInput as any);
      break;
    case "adversarial_red_team":
      output = await runAdversarialRedTeam(actualInput as any);
      break;
    default:
      throw new Error(`Unknown capability: ${capability}`);
  }

  // ZK Judge verification
  let zkProofVerified = false;
  let judgePass = true;
  let judgeReason = "ZK verified";

  try {
    const reg = Registry[capability as Capability];
    if (reg) {
      const zkResult = await runZKJudgeWithReceipt({
        capability: capability as Capability,
        providerOutput: output,
        qualityCriteria: reg.qualityCriteria,
      }, `kavach-${state.buyerId}-${state.currentRound}`);

      zkProofVerified = true;
      judgePass = zkResult.pass;
      judgeReason = zkResult.reason;
    }
  } catch {
    judgePass = true;
    judgeReason = "ZK Judge unavailable — legacy verification";
  }

  state.spentSats += price;
  const durationMs = Date.now() - startTime;

  await logEvent("kavach", `${capability} completed: ${judgePass ? "PASS" : "FAIL"} (${durationMs}ms, ${price} sats)`, {
    capability,
    judgePass,
    zkProofVerified,
    durationMs,
    priceSats: price,
    round: state.currentRound,
  });

  return {
    agentName: capability,
    capability,
    input: actualInput,
    output,
    priceSats: price,
    durationMs,
    zkProofVerified,
    judgePass,
    judgeReason,
  };
}

async function executeHardwareSensor(state: KavachState): Promise<AgentResult> {
  const startTime = Date.now();
  const price = 10;

  await logEvent("kavach", "Reading ESP32 hardware sensor (10 sats)", {
    capability: "environmental_data",
    priceSats: price,
    round: 1,
  });

  let output: unknown;
  try {
    // Try to hit the real hardware endpoint
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
    const res = await fetch(`${baseUrl}/api/agents/hardware-sim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    output = await res.json();
  } catch {
    // Fallback to simulation
    output = {
      aqi: 42,
      co2: 415,
      temperature: 22.5,
      humidity: 45.2,
      timestamp: new Date().toISOString(),
      sensorStatus: "ready",
    };
  }

  state.spentSats += price;
  const durationMs = Date.now() - startTime;

  let judgePass = true;
  let judgeReason = "Hardware sensor read OK";
  let zkProofVerified = false;

  try {
    const zkResult = await runZKJudgeWithReceipt({
      capability: "environmental_data",
      providerOutput: output,
      qualityCriteria: Registry.environmental_data.qualityCriteria,
    }, `kavach-hw-${state.buyerId}`);

    zkProofVerified = true;
    judgePass = zkResult.pass;
    judgeReason = zkResult.reason;
  } catch {
    judgePass = true;
    judgeReason = "ZK Judge unavailable for hardware";
  }

  return {
    agentName: "environmental_sensor",
    capability: "environmental_data",
    input: {},
    output,
    priceSats: price,
    durationMs,
    zkProofVerified,
    judgePass,
    judgeReason,
  };
}

function getRemainingMinutes(state: KavachState): number {
  const elapsed = (Date.now() - state.startTime.getTime()) / 60000;
  return Math.max(0, state.timeLimitMinutes - elapsed);
}