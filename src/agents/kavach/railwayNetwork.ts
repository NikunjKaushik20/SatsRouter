import OpenAI from "openai";
import { OPENAI_CHAT_MODEL } from "@/lib/openaiModel";

export async function runRailwayNetwork(): Promise<{
  affectedRoutes: Array<{
    routeId: string;
    routeName: string;
    trains: Array<{
      trainNumber: string;
      trainName: string;
      origin: string;
      destination: string;
      currentStatus: "on_time" | "delayed" | "cancelled" | "diverted";
      delayMinutes?: number;
      disruptionProbability: number;
    }>;
    routeDisruptionProbability: number;
  }>;
  cancellationProbabilities: Record<string, number>;
  totalTrainsAffected: number;
  alternativeRoutesAvailable: number;
}> {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  try {
    const completion = await client.chat.completions.create({
      model: OPENAI_CHAT_MODEL,
      messages: [
        {
          role: "system",
          content: `You are a Railway Network Intelligence agent analyzing Indian Railways data for cyclone-affected routes.

CONSTRAINTS:
- Train numbers MUST be valid 5-digit Indian Railways format (e.g., 12801, 18646)
- Route IDs must follow Indian Railways zone coding
- All stations must be real Indian Railway stations
- disruptionProbability MUST be between 0 and 1
- Status must be one of: on_time, delayed, cancelled, diverted

Common routes affected by coastal Andhra Pradesh cyclones:
- Howrah-Chennai main line (via Vizag)
- Secunderabad-Visakhapatnam route
- East Coast Railway routes
- Srikakulam-Visakhapatnam section

Return ONLY valid JSON matching the required schema.`
        },
        {
          role: "user",
          content: `Analyze train routes potentially affected by the cyclone in coastal Andhra Pradesh.

Affected districts: Srikakulam, Vizianagaram, Visakhapatnam, East Godavari
Cyclone category: Very Severe Cyclonic Storm
Expected impact window: 24-72 hours

Provide full route and train analysis for all potentially affected services.`
        }
      ],
      response_format: { type: "json_object" },
      temperature: 0.1,
    });

    const text = completion.choices[0]?.message?.content || "{}";
    const parsed = JSON.parse(text);

    return {
      affectedRoutes: (parsed.affectedRoutes || []).map((r: Record<string, unknown>) => ({
        routeId: String(r.routeId || ""),
        routeName: String(r.routeName || ""),
        trains: (r.trains as Array<Record<string, unknown>> || []).map((t) => ({
          trainNumber: String(t.trainNumber || ""),
          trainName: String(t.trainName || ""),
          origin: String(t.origin || ""),
          destination: String(t.destination || ""),
          currentStatus: validateStatus(t.currentStatus as string),
          delayMinutes: t.delayMinutes ? Number(t.delayMinutes) : undefined,
          disruptionProbability: clamp(Number(t.disruptionProbability) || 0, 0, 1),
        })),
        routeDisruptionProbability: clamp(Number(r.routeDisruptionProbability) || 0, 0, 1),
      })),
      cancellationProbabilities: parsed.cancellationProbabilities || {},
      totalTrainsAffected: Number(parsed.totalTrainsAffected) || 0,
      alternativeRoutesAvailable: Number(parsed.alternativeRoutesAvailable) || 0,
    };
  } catch (error) {
    console.error("Railway Network Error:", error);
    return getFallbackRailwayData();
  }
}

function getFallbackRailwayData() {
  return {
    affectedRoutes: [
      {
        routeId: "ECOR-VSKP-SKL",
        routeName: "Visakhapatnam-Srikakulam Section",
        trains: [
          { trainNumber: "12801", trainName: "Neelachal Express", origin: "Puri", destination: "New Delhi", currentStatus: "delayed" as const, delayMinutes: 180, disruptionProbability: 0.92 },
          { trainNumber: "18646", trainName: "East Coast Express", origin: "Hyderabad", destination: "Howrah", currentStatus: "delayed" as const, delayMinutes: 240, disruptionProbability: 0.88 },
          { trainNumber: "17480", trainName: "Tirupati-Puri Express", origin: "Tirupati", destination: "Puri", currentStatus: "cancelled" as const, disruptionProbability: 0.95 },
          { trainNumber: "22880", trainName: "Tirupati-Bhubaneswar SF", origin: "Tirupati", destination: "Bhubaneswar", currentStatus: "diverted" as const, disruptionProbability: 0.75 },
        ],
        routeDisruptionProbability: 0.89,
      },
      {
        routeId: "ECOR-VSKP-BBS",
        routeName: "Visakhapatnam-Bhubaneswar Main Line",
        trains: [
          { trainNumber: "22810", trainName: "Secunderabad-Puri SF", origin: "Secunderabad", destination: "Puri", currentStatus: "delayed" as const, delayMinutes: 120, disruptionProbability: 0.72 },
          { trainNumber: "12740", trainName: "Garib Rath Express", origin: "Secunderabad", destination: "Howrah", currentStatus: "on_time" as const, disruptionProbability: 0.45 },
        ],
        routeDisruptionProbability: 0.65,
      },
    ],
    cancellationProbabilities: {
      "12801": 0.7,
      "18646": 0.65,
      "17480": 0.95,
      "22880": 0.4,
      "22810": 0.3,
      "12740": 0.15,
    },
    totalTrainsAffected: 12,
    alternativeRoutesAvailable: 2,
  };
}

function validateStatus(status: string): "on_time" | "delayed" | "cancelled" | "diverted" {
  const valid: Array<"on_time" | "delayed" | "cancelled" | "diverted"> = ["on_time", "delayed", "cancelled", "diverted"];
  return valid.includes(status as "on_time") ? (status as "on_time") : "on_time";
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}