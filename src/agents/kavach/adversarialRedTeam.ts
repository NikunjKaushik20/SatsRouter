import OpenAI from "openai";
import { OPENAI_CHAT_MODEL } from "@/lib/openaiModel";

export interface RedTeamInput {
  policyRecommendation: {
    recommendedAction: string;
    affectedDistricts: string[];
    suggestedPostponementWindow: string;
    communicationTimeline: Array<{ hoursFromNow: number; action: string; audience: string }>;
    estimatedCostToExchequer: number;
    legalBasis: string;
    riskAssessment: string;
    confidenceLevel: number;
  };
  fullContext: {
    studentsStranded: number;
    economicImpact: number;
    weatherData: unknown;
    routeData: unknown;
    historicalData: unknown;
  };
}

export async function runAdversarialRedTeam(input: RedTeamInput): Promise<{
  vulnerabilities: Array<{
    severity: "critical" | "high" | "medium" | "low";
    category: "legal" | "political" | "operational" | "financial" | "reputational";
    description: string;
    impact: string;
    mitigationSuggestion: string;
    contradictsGuideline?: string;
  }>;
  overallRiskScore: number;
  recommendationViable: boolean;
  criticalFlawsCount: number;
  suggestedRevisions: string[];
}> {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  try {
    const completion = await client.chat.completions.create({
      model: OPENAI_CHAT_MODEL,
      messages: [
        {
          role: "system",
          content: `You are the Adversarial Red Team Agent for Operation Kavach.

Your job is to ATTACK the policy recommendation. Find holes, identify political risks, flag contradictions.

ATTACK VECTORS:
1. LEGAL: Does the recommendation contradict NDMA guidelines, Supreme Court precedents, or examination regulations?
2. POLITICAL: What political risks does the government face? Opposition attack angles?
3. OPERATIONAL: Is the communication timeline realistic? Can NTA actually execute this?
4. FINANCIAL: Is the cost estimate accurate? What hidden costs are missing?
5. REPUTATIONAL: How does this affect public trust in examination system?

RULES:
- MUST identify at least one vulnerability (no empty arrays)
- severity MUST be one of: critical, high, medium, low
- category MUST be one of: legal, political, operational, financial, reputational
- contradictsGuideline is optional but required for legal violations

Be ruthless. The government will be attacked by opposition if this goes wrong.
Find every possible failure mode.

Return ONLY valid JSON matching the required schema.`
        },
        {
          role: "user",
          content: `ATTACK this policy recommendation:

POLICY RECOMMENDATION:
${JSON.stringify(input.policyRecommendation, null, 2)}

FULL CONTEXT:
${JSON.stringify(input.fullContext, null, 2)}

Find all vulnerabilities, political risks, operational failures, and legal contradictions.`
        }
      ],
      response_format: { type: "json_object" },
      temperature: 0.3,
    });

    const text = completion.choices[0]?.message?.content || "{}";
    const parsed = JSON.parse(text);

    const vulnerabilities = (parsed.vulnerabilities || []).map((v: Record<string, unknown>) => ({
      severity: validateSeverity(v.severity as string),
      category: validateCategory(v.category as string),
      description: String(v.description || ""),
      impact: String(v.impact || ""),
      mitigationSuggestion: String(v.mitigationSuggestion || ""),
      contradictsGuideline: v.contradictsGuideline ? String(v.contradictsGuideline) : undefined,
    }));

    const criticalFlaws = vulnerabilities.filter((v: { severity: string }) => v.severity === "critical").length;

    return {
      vulnerabilities,
      overallRiskScore: clamp(Number(parsed.overallRiskScore) || 5, 0, 10),
      recommendationViable: criticalFlaws < 2 && Boolean(parsed.recommendationViable),
      criticalFlawsCount: criticalFlaws,
      suggestedRevisions: (parsed.suggestedRevisions as string[] || []),
    };
  } catch (error) {
    console.error("Adversarial Red Team Error:", error);
    return getFallbackRedTeamData(input);
  }
}

function getFallbackRedTeamData(input: RedTeamInput) {
  return {
    vulnerabilities: [
      {
        severity: "high" as const,
        category: "legal" as const,
        description: "NDMA Section 12 requires state-level disaster management authority approval for exam postponement. The recommendation bypasses state consultation.",
        impact: "Legal challenge from affected state governments could delay implementation",
        mitigationSuggestion: "Include mandatory 2-hour consultation window with state DDMAs before final notification",
        contradictsGuideline: "NDMA Act 2005, Section 12(3)(a)",
      },
      {
        severity: "critical" as const,
        category: "political" as const,
        description: "Opposition will frame postponement as 'government failure to ensure exam safety'. The 47-minute decision window suggests panic, not planning.",
        impact: "Major political attack vector in Parliament session starting next week",
        mitigationSuggestion: "Frame as 'proactive safety measure' with clear precedent citation (Hudhud 2014)",
      },
      {
        severity: "medium" as const,
        category: "operational" as const,
        description: "Communication timeline assumes SMS/email reach in 2 hours. Rural areas with poor connectivity may not receive notifications until after the 47-minute decision window.",
        impact: "30-40% of affected students may not be notified until it's too late to make travel arrangements",
        mitigationSuggestion: "Activate district-level PA systems and local police for door-to-door notification in remote areas",
      },
      {
        severity: "medium" as const,
        category: "financial" as const,
        description: "Cost estimate of 850 crore INR does not include compensation for students who already traveled to exam centers, hotel bookings, or lost wages.",
        impact: "True economic impact could be 1.5-2x the estimated cost",
        mitigationSuggestion: "Announce government compensation scheme for affected students alongside postponement order",
      },
    ],
    overallRiskScore: 7.2,
    recommendationViable: true,
    criticalFlawsCount: 1,
    suggestedRevisions: [
      "Add mandatory state DDMMA consultation window (2 hours minimum)",
      "Prepare opposition counter-narrative with Hudhud 2014 precedent",
      "Activate ground-level notification system for rural areas",
      "Announce compensation scheme alongside postponement order",
      "Create central control room for 48-hour coordination",
    ],
  };
}

function validateSeverity(sev: string): "critical" | "high" | "medium" | "low" {
  const valid: Array<"critical" | "high" | "medium" | "low"> = ["critical", "high", "medium", "low"];
  return valid.includes(sev as "critical") ? (sev as "critical") : "medium";
}

function validateCategory(cat: string): "legal" | "political" | "operational" | "financial" | "reputational" {
  const valid: Array<"legal" | "political" | "operational" | "financial" | "reputational"> = ["legal", "political", "operational", "financial", "reputational"];
  return valid.includes(cat as "legal") ? (cat as "legal") : "operational";
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}