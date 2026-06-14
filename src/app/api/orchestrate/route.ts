import { NextRequest, NextResponse } from "next/server";
import { orchestrate } from "@/agents/orchestrator";
import { logEvent } from "@/lib/events";

/**
 * POST /api/orchestrate
 * Trigger a full autonomous orchestration run.
 * This is the "one-click demo" endpoint.
 */
export async function POST(req: NextRequest) {
  const body = await req.json();
  const {
    buyerId = "riya-demo",
    logs,
    context,
    prompt,
    preGeneratedPlan
  } = body as {
    buyerId?: string;
    logs?: string[];
    context?: string;
    prompt?: string;
    preGeneratedPlan?: any;
  };

  const incidentLogs = prompt ? [prompt] : (logs || [
    "I need live air quality data from the physical sensor node. (simulate a warmup failure)",
  ]);

  await logEvent("orchestrator", "🚀 Autonomous orchestration triggered", {
    buyerId,
    logCount: incidentLogs.length,
  });

  try {
    const result = await orchestrate(buyerId, incidentLogs, context, preGeneratedPlan);

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    await logEvent("error", `Orchestration failed: ${msg}`, { buyerId });
    return NextResponse.json(
      { success: false, error: msg },
      { status: 500 }
    );
  }
}
