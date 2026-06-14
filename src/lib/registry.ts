import { z } from "zod";

/**
 * The Agent Capability Registry
 * Defines the exact input/output schemas and quality rules for every agent capability in the economy.
 * The Judge agent uses this to enforce quality before settling Lightning escrows.
 */

export const Registry = {
  weather_intelligence: {
    description: "Real-time cyclone track prediction, landfall probability, and affected district analysis from IMD data.",
    outputSchema: z.object({
      cycloneTrack: z.object({
        name: z.string(),
        category: z.string(),
        currentLat: z.number(),
        currentLon: z.number(),
        windSpeedKmph: z.number(),
        movementDirection: z.string(),
        movementSpeedKmph: z.number(),
      }),
      landfallProbability: z.number().min(0).max(1).describe("Probability of landfall in coastal Andhra Pradesh"),
      affectedDistricts: z.array(z.object({
        name: z.string(),
        riskLevel: z.enum(["critical", "high", "moderate", "low"]),
        expectedRainfallMm: z.number(),
        windGustKmph: z.number(),
      })),
      forecastHours: z.number().describe("How many hours ahead the forecast covers"),
      confidence: z.number().min(0).max(1),
    }),
    qualityCriteria: `
      1. MUST contain real cyclone track data with valid lat/lon coordinates within Indian ocean region (lat 0-30, lon 60-100).
      2. landfallProbability MUST be between 0 and 1.
      3. MUST NOT return fabricated or placeholder district names. Districts MUST be real districts of Andhra Pradesh, Odisha, or Tamil Nadu.
      4. Wind speeds MUST be physically plausible (0-300 kmph range).
      5. MUST be valid JSON matching the exact schema.
    `,
  },
  railway_network: {
    description: "Real-time train status, route disruption analysis, and cancellation probability from NTES data.",
    outputSchema: z.object({
      affectedRoutes: z.array(z.object({
        routeId: z.string(),
        routeName: z.string(),
        trains: z.array(z.object({
          trainNumber: z.string(),
          trainName: z.string(),
          origin: z.string(),
          destination: z.string(),
          currentStatus: z.enum(["on_time", "delayed", "cancelled", "diverted"]),
          delayMinutes: z.number().optional(),
          disruptionProbability: z.number().min(0).max(1),
        })),
        routeDisruptionProbability: z.number().min(0).max(1),
      })),
      cancellationProbabilities: z.record(z.string(), z.number().min(0).max(1)),
      totalTrainsAffected: z.number(),
      alternativeRoutesAvailable: z.number(),
    }),
    qualityCriteria: `
      1. MUST contain real Indian Railways train numbers (5-digit format) or valid train names.
      2. routeDisruptionProbability MUST be between 0 and 1.
      3. MUST NOT fabricate train data. If NTES data is unavailable, return empty arrays with a note.
      4. trainNumber format MUST be valid (5 digits, or express/mail pattern).
      5. MUST be valid JSON matching the exact schema.
    `,
  },
  exam_center_mapping: {
    description: "NTA exam center database with student counts, proximity to railways, and road connectivity scores.",
    outputSchema: z.object({
      centers: z.array(z.object({
        centerId: z.string(),
        centerName: z.string(),
        district: z.string(),
        state: z.string(),
        studentCount: z.number(),
        nearestRailwayStation: z.string(),
        distanceToStationKm: z.number(),
        roadConnectivityScore: z.number().min(0).max(10),
        alternateTransportAvailable: z.boolean(),
      })),
      totalStudents: z.number(),
      totalCenters: z.number(),
      affectedDistricts: z.array(z.string()),
    }),
    qualityCriteria: `
      1. MUST contain real district names from India.
      2. studentCount MUST be positive integers.
      3. roadConnectivityScore MUST be between 0 and 10.
      4. distanceToStationKm MUST be non-negative.
      5. MUST be valid JSON matching the exact schema.
    `,
  },
  route_vulnerability: {
    description: "Cross-references railway network data with weather data to compute route disruption probability.",
    outputSchema: z.object({
      vulnerableRoutes: z.array(z.object({
        routeId: z.string(),
        routeName: z.string(),
        combinedDisruptionProbability: z.number().min(0).max(1),
        weatherRiskContribution: z.number().min(0).max(1),
        infrastructureRiskContribution: z.number().min(0).max(1),
        estimatedDelayHours: z.number(),
        studentsStranded: z.number(),
        recommendation: z.enum(["proceed", "delay", "cancel", "divert"]),
      })),
      routesAboveThreshold: z.number(),
      thresholdUsed: z.number(),
      analysisConfidence: z.number().min(0).max(1),
    }),
    qualityCriteria: `
      1. combinedDisruptionProbability MUST be between 0 and 1.
      2. Weather + infrastructure risk contributions MUST sum to <= 1.0.
      3. studentsStranded MUST be non-negative integers.
      4. Each vulnerable route MUST have a valid recommendation enum value.
      5. MUST be valid JSON matching the exact schema.
    `,
  },
  student_impact: {
    description: "Computes exact student counts stranded per scenario and economic impact analysis.",
    outputSchema: z.object({
      studentsStranded: z.number().describe("Total students who cannot reach centers"),
      studentsAccessible: z.number().describe("Students who can still reach centers"),
      economicImpact: z.number().describe("Estimated economic impact in crore INR"),
      scenarios: z.array(z.object({
        name: z.string(),
        studentsAffected: z.number(),
        costToExchequer: z.number(),
        publicSatisfactionScore: z.number().min(0).max(10),
      })),
      worstCaseDistrict: z.string(),
      bestCaseDistrict: z.string(),
    }),
    qualityCriteria: `
      1. studentsStranded + studentsAccessible MUST equal total students (no phantom students).
      2. economicImpact MUST be non-negative.
      3. publicSatisfactionScore MUST be between 0 and 10.
      4. MUST be valid JSON matching the exact schema.
    `,
  },
  historical_pattern: {
    description: "Scrapes past cyclone-exam conflict precedents from news archives for pattern matching.",
    outputSchema: z.object({
      precedents: z.array(z.object({
        year: z.number(),
        event: z.string(),
        actionTaken: z.string(),
        studentSatisfactionScore: z.number().min(0).max(10),
        repeatDisruptionRate: z.number().min(0).max(1),
        economicCost: z.number(),
        politicalFallout: z.string(),
        lessonsLearned: z.array(z.string()),
      })),
      patternConfidence: z.number().min(0).max(1),
      recommendedPrecedent: z.string(),
      historicalAccuracy: z.number().min(0).max(1),
    }),
    qualityCriteria: `
      1. precedents MUST contain at least one real historical cyclone event in India (e.g., Fani, Amphan, Yaas, Hudhud).
      2. year MUST be between 2000 and 2026.
      3. studentSatisfactionScore MUST be between 0 and 10.
      4. repeatDisruptionRate MUST be between 0 and 1.
      5. MUST be valid JSON matching the exact schema.
    `,
  },
  policy_recommendation: {
    description: "Synthesizes all inputs into a legally-structured government advisory document.",
    outputSchema: z.object({
      recommendedAction: z.enum(["postpone", "proceed", "partial_postpone", "emergency_contingency"]),
      affectedDistricts: z.array(z.string()),
      suggestedPostponementWindow: z.string().describe("e.g., '72 hours', '1 week'"),
      communicationTimeline: z.array(z.object({
        hoursFromNow: z.number(),
        action: z.string(),
        audience: z.string(),
      })),
      estimatedCostToExchequer: z.number().describe("Cost in crore INR"),
      legalBasis: z.string(),
      riskAssessment: z.enum(["low", "medium", "high", "critical"]),
      confidenceLevel: z.number().min(0).max(1),
      dissentingOpinions: z.array(z.string()).optional(),
    }),
    qualityCriteria: `
      1. recommendedAction MUST be one of the allowed enum values.
      2. affectedDistricts MUST be non-empty arrays.
      3. communicationTimeline MUST be chronologically ordered.
      4. estimatedCostToExchequer MUST be non-negative.
      5. confidenceLevel MUST be between 0 and 1.
      6. MUST be valid JSON matching the exact schema.
    `,
  },
  adversarial_red_team: {
    description: "Attacks the policy recommendation to find holes, political risks, and guideline contradictions.",
    outputSchema: z.object({
      vulnerabilities: z.array(z.object({
        severity: z.enum(["critical", "high", "medium", "low"]),
        category: z.enum(["legal", "political", "operational", "financial", "reputational"]),
        description: z.string(),
        impact: z.string(),
        mitigationSuggestion: z.string(),
        contradictsGuideline: z.string().optional(),
      })),
      overallRiskScore: z.number().min(0).max(10),
      recommendationViable: z.boolean(),
      criticalFlawsCount: z.number(),
      suggestedRevisions: z.array(z.string()),
    }),
    qualityCriteria: `
      1. vulnerabilities MUST contain at least one identified issue (no empty arrays).
      2. overallRiskScore MUST be between 0 and 10.
      3. Each vulnerability MUST have a valid severity and category enum value.
      4. criticalFlowsCount MUST be consistent with the number of critical-severity vulnerabilities.
      5. MUST be valid JSON matching the exact schema.
    `,
  },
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
  },
  market_analyzer: {
    description: "Analyzes scraped competitor pricing and feature data to generate a market positioning report.",
    inputSchema: z.object({
      targetContext: z.string().describe("The raw data or context to analyze"),
    }),
    outputSchema: z.object({
      summary: z.string(),
      competitorsIdentified: z.number(),
      priceComparison: z.string(),
      strategicRecommendation: z.string(),
    }),
    qualityCriteria: `
      1. MUST contain a valid numerical count of competitorsIdentified that is > 0.
      2. summary MUST provide a clear overview of the market context provided.
      3. MUST NOT contain hallucinatory or gibberish text.
      4. MUST be valid JSON matching the exact schema.
    `,
  }
};

export type Capability = keyof typeof Registry;
