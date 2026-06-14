import { NextRequest, NextResponse } from "next/server";
import { runKavach } from "@/agents/kavachOrchestrator";
import { logEvent } from "@/lib/events";

export async function POST(req: NextRequest) {
  const body = await req.json();
  const {
    buyerId = "kavach-demo",
    timeLimitMinutes = 47,
    budgetSats = 500,
  } = body as {
    buyerId?: string;
    timeLimitMinutes?: number;
    budgetSats?: number;
  };

  await logEvent("kavach", "POST /api/kavach — Operation Kavach triggered", {
    buyerId,
    timeLimitMinutes,
    budgetSats,
  });

  try {
    const result = await runKavach(buyerId, timeLimitMinutes, budgetSats);

    return NextResponse.json({
      ...result,
      success: result.success,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    await logEvent("kavach", `POST /api/kavach failed: ${msg}`, { buyerId, error: msg });
    return NextResponse.json(
      { success: false, error: msg },
      { status: 500 }
    );
  }
}