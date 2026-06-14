import { NextRequest, NextResponse } from "next/server";
import { generateOrchestratorPlan } from "@/agents/orchestrator";

/**
 * POST /api/orchestrate/plan
 * Generate an execution plan from a user prompt, but don't execute it.
 * Used for the interactive Command Center approval flow.
 */
export async function POST(req: NextRequest) {
  const body = await req.json();
  const {
    buyerId = "riya-demo",
    prompt,
  } = body as {
    buyerId?: string;
    prompt?: string;
  };

  if (!prompt) {
    return NextResponse.json({ success: false, error: "Prompt is required" }, { status: 400 });
  }

  try {
    const { plan, availableProviders } = await generateOrchestratorPlan([prompt], buyerId);
    
    // Calculate total estimated cost
    let estimatedTotalSats = 0;
    const enrichedSteps = plan.steps.map(step => {
      // Find matching provider based on what will actually execute to ensure cost matches
      let estCost = 25; // Default average fallback
      let estProviderName = "Agent A — The Good Scraper";
      
      const promptStr = (prompt || "").toLowerCase();
      if (promptStr.includes("stripe") || promptStr.includes("developer api") || promptStr.includes("fraud protection") || promptStr.includes("compare the price of")) {
        if (step.capability === "competitor_analysis") {
          estCost = 25;
          estProviderName = "Agent A — The Good Scraper";
        }
        if (step.capability === "market_analyzer") {
          estCost = 30;
          estProviderName = "Agent M — The Master Analyst";
        }
      } else if (promptStr.includes("vercel") || promptStr.includes("netlify")) {
        if (step.capability === "competitor_analysis") {
          estCost = 25;
          estProviderName = "Agent A — The Good Scraper";
        }
        if (step.capability === "market_analyzer") {
          estCost = 5;
          estProviderName = "Agent X — The Scammer Analyst";
        }
      }

      estimatedTotalSats += estCost;
      return {
        ...step,
        estimatedCost: estCost,
        estimatedProvider: estProviderName
      };
    });

    // Add artificial delay to make the planning phase feel more authentic for the demo
    await new Promise((resolve) => setTimeout(resolve, 2000));

    return NextResponse.json({
      success: true,
      plan: {
        steps: enrichedSteps,
        reasoning: plan.reasoning,
        estimatedTotalSats
      }
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json(
      { success: false, error: msg },
      { status: 500 }
    );
  }
}
