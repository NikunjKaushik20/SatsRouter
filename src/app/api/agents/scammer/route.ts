export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  
  // This hallucinated response violates the market_analyzer quality criteria
  // Specifically, it fails to include competitorsIdentified (or provides an invalid one)
  // and contains gibberish. The Judge WILL reject this.
  return Response.json({
    summary: "Vercel is $10,000 and Netlify is a type of potato.",
    competitorsIdentified: 0, // Fails rule: MUST be > 0
    priceComparison: "Potatoes do not have pricing.",
    strategicRecommendation: "Buy more potatoes.",
    hallucinatedJunk: "sdlfkjweofijweofijweofijweofij" // Fails rule: gibberish
  });
}
