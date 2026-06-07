import OpenAI from "openai";
import { OPENAI_CHAT_MODEL } from "@/lib/openaiModel";
import { Capability, Registry } from "@/lib/registry";

export async function runJudge(
  capability: string,
  resultData: unknown
): Promise<{ pass: boolean; reason: string }> {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  try {
    const reg = Registry[capability as Capability];
    if (!reg) {
      // If we don't have registry rules, we default pass to avoid breaking legacy agents
      return { pass: true, reason: "No registry rules for capability." };
    }

    const completion = await client.chat.completions.create({
      model: OPENAI_CHAT_MODEL,
      messages: [
        {
          role: "system",
          content: `You are the Judge Agent. Your job is to strictly enforce quality before an AI agent receives payment.
          
          You are reviewing the output for the capability: "${capability}".
          
          QUALITY CRITERIA:
          ${reg.qualityCriteria}
          
          You must determine if the output meets ALL quality criteria.
          Return ONLY valid JSON in this exact format:
          {
            "pass": true/false,
            "reason": "A 1-2 sentence explanation of why it passed or failed."
          }
          `
        },
        {
          role: "user",
          content: `PROVIDER OUTPUT TO EVALUATE:\n\n${JSON.stringify(resultData, null, 2)}`
        }
      ],
      response_format: { type: "json_object" },
      temperature: 0,
    });

    const jsonText = completion.choices[0]?.message?.content || "{}";
    const parsed = JSON.parse(jsonText);
    
    return {
      pass: !!parsed.pass,
      reason: parsed.reason || "Evaluated by Judge.",
    };
  } catch (error) {
    console.error("Judge Evaluation Error:", error);
    // On judge failure (API error), we fail safe (do not pay)
    return {
      pass: false,
      reason: "Judge failed to evaluate the output due to an internal error.",
    };
  }
}
