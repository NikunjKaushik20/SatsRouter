import { runBadScraper } from "@/agents/badScraper";

/**
 * Bad Scraper endpoint.
 */
export async function POST(req: Request) {
  const body = await req.json();
  const targetUrl = body.targetUrl;

  if (!targetUrl) {
    return Response.json({ error: "targetUrl is required" }, { status: 400 });
  }

  const result = await runBadScraper(targetUrl);
  return Response.json(result);
}
