import OpenAI from "openai";
import { OPENAI_CHAT_MODEL } from "@/lib/openaiModel";

export interface PolicyInput {
  weatherData: {
    cycloneTrack: { name: string; windSpeedKmph: number };
    landfallProbability: number;
    affectedDistricts: Array<{ name: string; riskLevel: string }>;
  };
  routeVulnerability: {
    vulnerableRoutes: Array<{
      routeId: string;
      routeName: string;
      combinedDisruptionProbability: number;
      recommendation: string;
    }>;
    routesAboveThreshold: number;
  };
  studentImpact: {
    studentsStranded: number;
    studentsAccessible: number;
    economicImpact: number;
    scenarios: Array<{
      name: string;
      studentsAffected: number;
      costToExchequer: number;
    }>;
  };
  historicalData: {
    precedents: Array<{
      year: number;
      event: string;
      actionTaken: string;
      studentSatisfactionScore: number;
    }>;
    recommendedPrecedent: string;
  };
  hardwareData?: {
    aqi: number;
    temperature: number;
    humidity: number;
    sensorStatus: string;
  };
  timeRemainingMinutes: number;
}

export async function runPolicyRecommendation(input: PolicyInput): Promise<{
  recommendedAction: "postpone" | "proceed" | "partial_postpone" | "emergency_contingency";
  affectedDistricts: string[];
  suggestedPostponementWindow: string;
  communicationTimeline: Array<{
    hoursFromNow: number;
    action: string;
    audience: string;
  }>;
  estimatedCostToExchequer: number;
  legalBasis: string;
  riskAssessment: "low" | "medium" | "high" | "critical";
  confidenceLevel: number;
  dissentingOpinions?: string[];
}> {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  try {
    const completion = await client.chat.completions.create({
      model: OPENAI_CHAT_MODEL,
      messages: [
        {
          role: "system",
          content: `You are the Policy Recommendation Agent for Operation Kavach.

You are synthesizing data from multiple intelligence sources to recommend a course of action for a major national exam threatened by a cyclone.

DECISION FRAMEWORK:
1. Life safety is paramount - no exam justifies student casualties
2. Economic impact must be weighed against safety risk
3. Historical precedents provide guidance but not binding rules
4. Ground truth from hardware sensors can override weather models
5. Legal basis: National Disaster Management Act 2005, Examination Safety Guidelines

ACTION TYPES:
- "postpone": Full postponement, all affected centers
- "proceed": Proceed as scheduled with enhanced safety
- "partial_postpone": Postpone only in critically affected areas
- "emergency_contingency": Proceed but with emergency evacuation plans

LEGAL BASIS: Must cite specific sections of NDMA or MHA guidelines.

Return ONLY valid JSON matching the required schema.`
        },
        {
          role: "user",
          content: `Synthesize all intelligence and provide policy recommendation.

TIME REMAINING: ${input.timeRemainingMinutes} minutes

WEATHER DATA:
${JSON.stringify(input.weatherData, null, 2)}

ROUTE VULNERABILITY:
${JSON.stringify(input.routeVulnerability, null, 2)}

STUDENT IMPACT:
${JSON.stringify(input.studentImpact, null, 2)}

HISTORICAL PRECEDENTS:
${JSON.stringify(input.historicalData, null, 2)}

${input.hardwareData ? `HARDWARE GROUND TRUTH:\n${JSON.stringify(input.hardwareData, null, 2)}` : ""}

Provide your recommendation with full legal basis and communication timeline.`
        }
      ],
      response_format: { type: "json_object" },
      temperature: 0.1,
    });

    const text = completion.choices[0]?.message?.content || "{}";
    const parsed = JSON.parse(text);

    return {
      recommendedAction: validateAction(parsed.recommendedAction as string),
      affectedDistricts: (parsed.affectedDistricts as string[] || []),
      suggestedPostponementWindow: String(parsed.suggestedPostponementWindow || "72 hours"),
      communicationTimeline: (parsed.communicationTimeline || []).map((c: Record<string, unknown>) => ({
        hoursFromNow: Math.max(0, Number(c.hoursFromNow) || 0),
        action: String(c.action || ""),
        audience: String(c.audience || ""),
      })),
      estimatedCostToExchequer: Math.max(0, Number(parsed.estimatedCostToExchequer) || 0),
      legalBasis: String(parsed.legalBasis || "National Disaster Management Act 2005"),
      riskAssessment: validateRisk(parsed.riskAssessment as string),
      confidenceLevel: clamp(Number(parsed.confidenceLevel) || 0.8, 0, 1),
      dissentingOpinions: (parsed.dissentingOpinions as string[] || []),
    };
  } catch (error) {
    console.error("Policy Recommendation Error:", error);
    return getFallbackPolicyData(input);
  }
}

function getFallbackPolicyData(input: PolicyInput) {
  return {
    recommendedAction: "partial_postpone" as const,
    affectedDistricts: ["Srikakulam", "Vizianagaram", "Visakhapatnam", "East Godavari", "Ganjam"],
    suggestedPostponementWindow: "72 hours",
    communicationTimeline: [
      { hoursFromNow: 0, action: "Emergency press conference by Education Minister", audience: "National media, state governments" },
      { hoursFromNow: 1, action: "NTA official notification posted on website", audience: "All exam candidates" },
      { hoursFromNow: 2, action: "SMS/email alerts to affected candidates", audience: "Students in affected districts" },
      { hoursFromNow: 3, action: "State education department coordination call", audience: "State officials in 5 affected states" },
      { hoursFromNow: 6, action: "Alternative center allocation begins", audience: "NTA regional coordinators" },
      { hoursFromNow: 24, action: "Updated admit cards released", audience: "Affected candidates" },
      { hoursFromNow: 48, action: "Confirmation of revised exam date", audience: "All stakeholders" },
    ],
    estimatedCostToExchequer: 850,
    legalBasis: "National Disaster Management Act 2005, Section 12; MHA Guidelines on Examination Safety during Natural Disasters; NTA Examination Regulations Chapter 8, Clause 8.3",
    riskAssessment: "high" as const,
    confidenceLevel: 0.82,
    dissentingOpinions: [
      "Partial postponement may cause confusion among candidates about which centers are affected",
      "Logistical complexity of re-allocating 52,000 students to alternative centers within 72 hours is significant",
      "Political risk: proceeding with casualties would be catastrophic for the government",
    ],
  };
}

function validateAction(action: string): "postpone" | "proceed" | "partial_postpone" | "emergency_contingency" {
  const valid: Array<"postpone" | "proceed" | "partial_postpone" | "emergency_contingency"> = [
    "postpone", "proceed", "partial_postpone", "emergency_contingency"
  ];
  return valid.includes(action as "postpone") ? (action as "postpone") : "partial_postpone";
}

function validateRisk(risk: string): "low" | "medium" | "high" | "critical" {
  const valid: Array<"low" | "medium" | "high" | "critical"> = ["low", "medium", "high", "critical"];
  return valid.includes(risk as "high") ? (risk as "high") : "high";
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}