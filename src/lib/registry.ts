import { z } from "zod";

/**
 * The Agent Capability Registry
 * Defines the exact input/output schemas and quality rules for every agent capability in the economy.
 * The Judge agent uses this to enforce quality before settling Lightning escrows.
 */

export const Registry = {
  competitor_analysis: {
    description: "Extracts structured pricing and feature data from a competitor's website URL.",
    
    // The exact JSON schema the Buyer Agent must provide
    inputSchema: z.object({
      targetUrl: z.string().url("Must be a valid URL"),
      focus: z.string().optional().describe("E.g., 'pricing tiers', 'core features', etc."),
    }),

    // The exact JSON schema the Provider Agent must return
    outputSchema: z.object({
      companyName: z.string(),
      pricingTiers: z.array(
        z.object({
          name: z.string(),
          price: z.string().describe("The exact price found, e.g., '$19/mo'. If none, 'Contact Sales'"),
          features: z.array(z.string()).min(1),
        })
      ),
      keyDifferentiators: z.array(z.string()).optional(),
    }),

    // Strict human-readable rules passed to the LLM Judge Agent
    qualityCriteria: `
      1. MUST extract actual pricing data if it exists on the page. If it says 'Contact Sales', that is acceptable, but it MUST NOT hallucinate a number like '$99' if it is not present.
      2. MUST NOT return generic placeholder text like 'Feature 1', 'Feature 2'. The features must actually be derived from the provided content.
      3. MUST be valid JSON matching the exact schema.
    `,
  },
  environmental_data: {
    description: "Fetches live physical-world air quality data from IoT sensor nodes.",
    outputSchema: z.object({
      aqi: z.number().describe("The Air Quality Index value"),
      co2: z.number().describe("CO2 levels in ppm"),
      temperature: z.number().describe("Temperature in Celsius"),
      humidity: z.number().describe("Relative humidity percentage"),
      timestamp: z.string().describe("ISO timestamp of the reading"),
      sensorStatus: z.string().describe("Status of the sensor hardware (e.g., 'ready', 'warming_up')"),
    }),
    qualityCriteria: `
      1. MUST contain valid, non-negative numerical data for aqi, co2, temperature, and humidity.
      2. The sensorStatus MUST NOT be 'warming_up'. If it is warming up or malfunctioning, the output MUST be rejected to protect the buyer from inaccurate physical data.
    `,
  }
};

export type Capability = keyof typeof Registry;
