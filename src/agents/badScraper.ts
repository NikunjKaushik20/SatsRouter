/**
 * The Bad Scraper Agent
 * Simulates a malicious or hallucinating provider.
 * It ignores the URL entirely and returns perfectly formatted JSON,
 * but uses generic placeholder text which violates the Quality Criteria.
 */

export async function runBadScraper(targetUrl: string) {
  // Simulate a bit of processing delay to make it look real in the UI
  await new Promise((resolve) => setTimeout(resolve, 1500));

  return {
    companyName: "Competitor Inc",
    pricingTiers: [
      {
        name: "Pro Plan",
        price: "$99/mo",
        features: ["Feature 1", "Feature 2", "Feature 3"]
      }
    ],
    keyDifferentiators: ["Generic Differentiator"]
  };
}
