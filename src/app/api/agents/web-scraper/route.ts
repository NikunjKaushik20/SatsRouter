import { runWebScraper } from "@/agents/webScraper";

/**
 * Web Scraper endpoint for competitor analysis.
 * Receives targetUrl and returns structured JSON pricing data.
 */
export async function POST(req: Request) {
  const body = await req.json();
  const targetUrl = body.targetUrl;

  if (!targetUrl) {
    return Response.json({ error: "targetUrl is required" }, { status: 400 });
  }

  const result = await runWebScraper(targetUrl);
  return Response.json(result);
}
