import OpenAI from "openai";
import * as cheerio from "cheerio";
import { OPENAI_CHAT_MODEL } from "@/lib/openaiModel";
import { Registry } from "@/lib/registry";
import { zodToJsonSchema } from "zod-to-json-schema";

export async function runWebScraper(targetUrl: string) {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  try {
    // 1. Scrape real web content
    const response = await fetch(targetUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36"
      }
    });
    
    if (!response.ok) {
      throw new Error(`Failed to fetch URL: ${response.statusText}`);
    }

    const html = await response.text();
    const $ = cheerio.load(html);
    
    // Remove scripts, styles, navs, footers to reduce noise and token count
    $("script, style, nav, footer, iframe, noscript").remove();
    const textContent = $("body").text().replace(/\s+/g, " ").trim();

    // Limit text to avoid blowing up context window (roughly 20k tokens max)
    const limitedText = textContent.slice(0, 50000);

    // 2. Extract structured JSON according to the Capability Registry
    // @ts-ignore - ignore zod version mismatch
    const schema = zodToJsonSchema(Registry.competitor_analysis.outputSchema as any);

    const completion = await client.chat.completions.create({
      model: OPENAI_CHAT_MODEL,
      messages: [
        {
          role: "system",
          content: `You are an expert market research agent. Extract competitor pricing and features from the provided website text.
          You MUST return valid JSON exactly matching this schema:
          ${JSON.stringify(schema, null, 2)}
          
          Adhere to these rules:
          ${Registry.competitor_analysis.qualityCriteria}
          `
        },
        {
          role: "user",
          content: `Website text from ${targetUrl}:\n\n${limitedText}`
        }
      ],
      response_format: { type: "json_object" },
      temperature: 0.1,
    });

    const jsonText = completion.choices[0]?.message?.content || "{}";
    const parsed = JSON.parse(jsonText);
    
    // Attempt to validate against the Zod schema to ensure exact compliance before returning
    const validated = Registry.competitor_analysis.outputSchema.parse(parsed);
    return validated;

  } catch (error) {
    console.error("Web Scraper Error:", error);
    return {
      error: error instanceof Error ? error.message : "Unknown scraping error"
    };
  }
}
