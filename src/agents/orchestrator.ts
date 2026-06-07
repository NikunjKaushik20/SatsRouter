import OpenAI from "openai";
import { OPENAI_CHAT_MODEL } from "@/lib/openaiModel";
import { prisma } from "@/lib/db";
import { calcFee } from "@/lib/router";
import { checkBudget, deductBudget } from "@/lib/budget";
import { hashInput, isDuplicateLoop, recordCall } from "@/lib/safety";
import { updateReputation } from "@/lib/reputation";
import { logEvent } from "@/lib/events";
import { callL402Endpoint } from "@/lib/lightning";
import { settleProviderPayout } from "@/lib/payouts";
import { createHumanVerificationTask, pollHumanTask } from "./humanVerifier";
import { runJudge } from "./judge";
import { selectProviderTRACE, updateScoreAfterEvent, updateTrustEdge } from "@/lib/trace";
import type { OrchestrationPlan } from "@/types";

const BASE_URL = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";


/**
 * The Orchestrator — Riya's brain.
 *
 * Uses an LLM to plan which agents to hire based on:
 * - The incident description
 * - Available providers and their prices
 * - Remaining budget
 *
 * Then executes the plan step-by-step, chaining outputs.
 */
export async function orchestrate(
  buyerId: string,
  incidentLogs: string[],
  incidentContext?: string
): Promise<{
  steps: Array<{
    capability: string;
    providerName: string;
    priceSats: number;
    result: unknown;
    duration: number;
  }>;
  totalSatsSpent: number;
  summary: string;
}> {
  const results: Array<{
    capability: string;
    providerName: string;
    priceSats: number;
    result: unknown;
    duration: number;
  }> = [];
  let totalSatsSpent = 0;

  await logEvent("orchestrator", "🧠 Riya is analyzing the incident...", {
    buyerId,
    logCount: incidentLogs.length,
  });

  // Get available providers and budget
  const providers = await prisma.provider.findMany({
    where: { isActive: true },
    orderBy: { reputationScore: "desc" },
  });

  const budgetCheck = await checkBudget(buyerId, 0);
  const remainingBudget = budgetCheck.remainingAfter || 0;

  // Plan using LLM
  const plan = await createPlan(incidentLogs, providers, remainingBudget, incidentContext);

  await logEvent("orchestrator", `📋 Plan created: ${plan.steps.length} steps. "${plan.reasoning}"`, {
    plan: plan.steps,
    reasoning: plan.reasoning,
  });

  // Execute plan step by step
  let previousResult: unknown = null;

  for (const step of plan.steps) {
    const startTime = Date.now();

    await logEvent("orchestrator", `🎯 Step: ${step.capability} — ${step.reason}`, {
      capability: step.capability,
    });

    // Find provider using TRACE utility scoring
    const traceResult = await selectProviderTRACE(step.capability);
    if (!traceResult) {
      await logEvent("error", `No provider found for ${step.capability}`, {});
      continue;
    }
    const provider = traceResult.provider;

    // Budget check
    const budget = await checkBudget(buyerId, provider.priceSats);
    if (!budget.allowed) {
      await logEvent("error", `Budget blocked: ${budget.reason}`, {});
      break;
    }

    // Loop detection
    const input = buildInput(step.capability, incidentLogs, previousResult, incidentContext);
    const inputHash = hashInput(input);
    const isLoop = await isDuplicateLoop(buyerId, step.capability, inputHash);
    if (isLoop) {
      await logEvent("error", "Loop detected — skipping to protect budget", {});
      continue;
    }

    // Create job — starts as pending_payment; marked paid after L402 success
    const job = await prisma.job.create({
      data: {
        buyerId,
        providerId: provider.id,
        capability: step.capability,
        inputHash,
        input: JSON.stringify(input),
        status: "pending_payment",
        priceSats: provider.priceSats,
        feeSats: calcFee(provider.priceSats),
      },
    });

    await recordCall(buyerId, step.capability, inputHash);

    await logEvent("payment", `⚡ Initiating L402 payment of ${provider.priceSats} sats to ${provider.name}...`, {
      jobId: job.id,
      providerName: provider.name,
      priceSats: provider.priceSats,
      feeSats: calcFee(provider.priceSats),
    });

    // Execute agent — callL402Endpoint inside pays via real Lightning
    let result: unknown;
    let success = false;
    let paymentHash = "";
    let paymentPreimage = "";

    try {
      await prisma.job.update({
        where: { id: job.id },
        data: { status: "running" },
      });

      await logEvent("execution", `🔄 Running ${provider.name} (paying via L402)...`, {
        jobId: job.id,
      });

      const agentResult = await executeAgent(step.capability, input, job.id);
      result = agentResult.result;
      paymentHash = agentResult.paymentHash;
      paymentPreimage = agentResult.preimage;
      success = true;

      // Real payment completed — mark job as paid with cryptographic proof
      await prisma.job.update({
        where: { id: job.id },
        data: {
          status: "paid",
          paidAt: new Date(),
          paymentHash: paymentHash || null,
          paymentPreimage: paymentPreimage || null,
          // Escrow: funds received from buyer → mark as funded
          escrowStatus: "funded",
        },
      });

      // Deduct budget now that payment confirmed
      await deductBudget(buyerId, provider.priceSats);

      await logEvent("payment", `⚡ ${provider.priceSats} sats paid to ${provider.name} — hash: ${paymentHash ? paymentHash.substring(0, 16) + "..." : "L402 confirmed"} | 🔐 Escrow: funded`, {
        jobId: job.id,
        providerName: provider.name,
        priceSats: provider.priceSats,
        paymentHash,
        paymentPreimage: paymentPreimage ? paymentPreimage.substring(0, 16) + "..." : "",
        escrowStatus: "funded",
      });

      // ─── JUDGE EVALUATION ───
      await logEvent("execution", `⚖️ Judge Agent verifying ${provider.name}'s output...`, { jobId: job.id });
      const judgeResult = await runJudge(step.capability, result);

      if (!judgeResult.pass) {
        await logEvent("error", `🚨 Judge REJECTED output: ${judgeResult.reason} | Escrow refunded`, { jobId: job.id, reason: judgeResult.reason });
        // Refund the buyer's budget
        await deductBudget(buyerId, -provider.priceSats);
        await prisma.job.update({
          where: { id: job.id },
          data: { escrowStatus: "refunded" },
        });
        success = false;
        result = { error: `Judge rejected output: ${judgeResult.reason}`, rawOutput: result };
      } else {
        await logEvent("completion", `✅ Judge APPROVED output: ${judgeResult.reason} | Releasing escrow`, { jobId: job.id });
        
        // Settle the provider's share of the payment via Lightning
        try {
          await settleProviderPayout(job.id);
        } catch (payoutErr) {
          console.error(`Payout settlement failed for job ${job.id}:`, payoutErr);
        }

        await prisma.job.update({
          where: { id: job.id },
          data: { escrowStatus: "settled" },
        });
      }

      // Post a quality-check bounty so humans can earn by reviewing AI outputs
      const bountyTypes: Record<string, { type: string; title: string; desc: string; reward: number }> = {
        quick_scan: {
          type: "rate",
          title: "Rate Quick Scan Quality",
          desc: "Rate the accuracy of this AI log analysis on a scale of 1-5. Was the likely cause identified correctly?",
          reward: 5,
        },
        deep_diagnose: {
          type: "verify",
          title: "Verify Root Cause Analysis",
          desc: "Review this deep diagnosis. Is the root cause correct? Is the recommended fix appropriate?",
          reward: 10,
        },
        incident_summary: {
          type: "rate",
          title: "Rate Incident Summary",
          desc: "Is this incident summary clear and accurate? Rate 1-5 and suggest improvements.",
          reward: 5,
        },
      };

      const bountyConfig = bountyTypes[step.capability];
      if (bountyConfig) {
        try {
          await prisma.bounty.create({
            data: {
              jobId: job.id,
              type: bountyConfig.type,
              title: bountyConfig.title,
              description: bountyConfig.desc,
              context: JSON.stringify({
                capability: step.capability,
                providerName: provider.name,
                resultPreview: typeof result === "string"
                  ? result.substring(0, 500)
                  : JSON.stringify(result).substring(0, 500),
              }),
              rewardSats: bountyConfig.reward,
              status: "open",
              expiresAt: new Date(Date.now() + 15 * 60_000),
            },
          });
          await logEvent("bounty", `🏷️ Bounty: "${bountyConfig.title}" — ${bountyConfig.reward} sats`, {
            jobId: job.id,
            type: bountyConfig.type,
            rewardSats: bountyConfig.reward,
          });
        } catch {
          // Non-fatal — bounty creation failure shouldn't block orchestration
        }
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : "Unknown error";
      await logEvent("error", `❌ ${provider.name} failed: ${errorMsg}`, {
        jobId: job.id,
      });
      result = { error: errorMsg };
    }

    // Update job to final state with payment proof
    await prisma.job.update({
      where: { id: job.id },
      data: {
        status: success ? "completed" : "failed",
        result: JSON.stringify(result),
        completedAt: new Date(),
        ...(success && paymentHash ? { paymentHash, paymentPreimage } : {}),
      },
    });

    // Update reputation (legacy)
    await updateReputation(provider.id, success);

    // ─── TRACE: Economic Event Logging ──────────────────────────────────
    try {
      if (success) {
        await updateScoreAfterEvent(provider.id, "JOB_SUCCESS", job.id, provider.priceSats);
        await updateScoreAfterEvent(provider.id, "PAYMENT_SETTLED", job.id, provider.priceSats);
      } else {
        await updateScoreAfterEvent(provider.id, "JOB_FAILURE", job.id, provider.priceSats);
      }
    } catch (traceErr) {
      // TRACE scoring failures must not break orchestration
      console.error(`TRACE score update failed for ${provider.id}:`, traceErr);
    }

    // ─── TRACE: Trust Graph — update edges between co-participating providers ───
    if (success && results.length > 0) {
      try {
        const prevStep = results[results.length - 1];
        const prevProvider = await prisma.provider.findFirst({
          where: { name: prevStep.providerName, isActive: true },
        });
        if (prevProvider && prevProvider.id !== provider.id) {
          await updateTrustEdge(
            prevProvider.id,
            provider.id,
            provider.priceSats,
            true // escrow success
          );
        }
      } catch (graphErr) {
        console.error(`Trust graph update failed:`, graphErr);
      }
    }

    const duration = Date.now() - startTime;
    totalSatsSpent += provider.priceSats;
    previousResult = result;

    results.push({
      capability: step.capability,
      providerName: provider.name,
      priceSats: provider.priceSats,
      result,
      duration,
    });
  }

  // Generate final summary
  const summary = typeof previousResult === "string"
    ? previousResult
    : `Orchestration complete. ${results.length} agents hired. ${totalSatsSpent} sats spent.`;

  await logEvent("orchestrator", `🏁 Orchestration complete — ${totalSatsSpent} sats spent on ${results.length} agents`, {
    totalSatsSpent,
    stepsCompleted: results.length,
  });

  return { steps: results, totalSatsSpent, summary };
}

/**
 * Use LLM to create an execution plan.
 */
async function createPlan(
  logs: string[],
  providers: Array<{ name: string; capability: string; priceSats: number; reputationScore: number }>,
  budget: number,
  context?: string
): Promise<OrchestrationPlan> {
  const providerList = providers.map(
    (p) => `- ${p.name}: capability="${p.capability}", price=${p.priceSats} sats, reputation=${p.reputationScore}`
  ).join("\n");

  try {
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const response = await client.chat.completions.create({
      model: OPENAI_CHAT_MODEL,
      max_tokens: 500,
      temperature: 0.3,
      messages: [
        {
          role: "system",
          content: `You are Riya, an autonomous AI agent. You have a budget of ${budget} sats.

Available specialist agents:
${providerList}

Create a plan for executing the user's request. 
If the request is about competitor analysis or a URL, select the best agent for competitor_analysis based on price and reputation.
If the request is about environmental data, air quality, or sensors, select the best agent for environmental_data based on price and reputation.

Return ONLY valid JSON:
{
  "steps": [{"capability": "...", "reason": "..."}],
  "reasoning": "one sentence explaining your overall strategy"
}

Rules:
- Stay within budget
- No markdown, just raw JSON`,
        },
        {
          role: "user",
          content: `Task / URL targets:\n${logs.join("\n")}\n\nAdditional context: ${context || "None"}`,
        },
      ],
    });

    const text = response.choices[0]?.message?.content || "";
    return JSON.parse(text) as OrchestrationPlan;
  } catch {
    // Fallback: default 3-step plan
    return {
      steps: [
        { capability: "quick_scan", reason: "Quick initial analysis (5 sats)" },
        { capability: "deep_diagnose", reason: "Deep root-cause analysis (20 sats)" },
        { capability: "incident_summary", reason: "Human-readable summary (10 sats)" },
      ],
      reasoning: "Default escalation plan: scan → diagnose → summarize",
    };
  }
}

/**
 * Build the input object for a given agent capability.
 */
function buildInput(
  capability: string,
  logs: string[],
  previousResult: unknown,
  context?: string
): Record<string, unknown> {
  if (capability === "competitor_analysis") {
    // Treat the first "log" as the target URL
    return { targetUrl: logs[0] || "https://example.com" };
  }
  
  if (capability === "environmental_data") {
    // Pass simulateWarmup flag if the user's logs mention "warmup" or "fail"
    const simulateWarmup = logs.some(l => l.includes("warmup") || l.includes("fail"));
    return { simulateWarmup };
  }
  
  switch (capability) {
    case "quick_scan":
      return { logs };
    case "deep_diagnose":
      return {
        logs,
        context: previousResult
          ? typeof previousResult === "object"
            ? (previousResult as Record<string, unknown>).likelyCause || JSON.stringify(previousResult)
            : String(previousResult)
          : context || "",
      };
    case "incident_summary":
      return {
        diagnosis: previousResult || { root_cause: "Unknown", evidence: [], recommended_fix: "N/A", confidence: 0 },
      };
    case "human_verify":
      return {
        diagnosis: previousResult || {},
        question: "Does this output look correct?",
      };
    default:
      return { logs, context };
  }
}

/**
 * Execute an agent via its L402-gated HTTP endpoint.
 * Riya's MDK node pays the invoice automatically before the agent runs.
 * Returns the agent result AND the Lightning payment proof.
 */
async function executeAgent(
  capability: string,
  input: Record<string, unknown>,
  jobId: string
): Promise<{ result: unknown; paymentHash: string; preimage: string }> {
  if (capability === "human_verify") {
    // Human verify uses a DB-polling flow, not L402
    const taskId = await createHumanVerificationTask(
      jobId,
      (input.question as string) || "Does this look correct?",
      (input.diagnosis as Record<string, unknown>) || {}
    );

    // Also post as a public bounty so any human can earn sats
    await prisma.bounty.create({
      data: {
        jobId,
        type: "verify",
        title: "Verify AI Diagnosis Accuracy",
        description: (input.question as string) || "Review the AI-generated diagnosis and confirm whether the root cause analysis is correct.",
        context: JSON.stringify(input.diagnosis || {}),
        rewardSats: 15,
        status: "open",
        expiresAt: new Date(Date.now() + 10 * 60_000), // 10 min expiry
      },
    });

    await logEvent("bounty", `🏷️ Bounty posted: "Verify AI Diagnosis" — 15 sats reward`, {
      jobId,
      type: "verify",
      rewardSats: 15,
    });

    const result = await pollHumanTask(taskId, 60_000);
    return {
      result: result || { approved: true, feedback: "Auto-approved" },
      paymentHash: "",
      preimage: "",
    };
  }

  // Look up the provider's endpoint URL from the database
  // This enables external agents registered via POST /api/providers to be routed
  const provider = await prisma.provider.findFirst({
    where: { capability, isActive: true },
    orderBy: [{ reputationScore: "desc" }, { priceSats: "asc" }],
  });

  if (!provider) {
    throw new Error(`Unknown capability: ${capability} — no provider found in registry`);
  }

  let url = provider.endpointUrl;
  if (url.startsWith("/")) {
    url = `${BASE_URL}${url}`;
  }

  if (!url) throw new Error(`Unknown capability: ${capability} — no provider endpoint found`);

  // callL402Endpoint: sends POST → gets 402+invoice → pays via MDK node → retries with L402 credential
  const { response, paymentHash, preimage } = await callL402Endpoint(url, input);

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Agent ${capability} returned ${response.status}: ${text}`);
  }

  const result = await response.json();
  return { result, paymentHash, preimage };
}
