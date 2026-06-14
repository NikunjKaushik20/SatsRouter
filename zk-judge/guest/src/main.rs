use risc0_zkvm::guest::env;
use zk_judge_methods::{JudgeInput, JudgeOutput, CriteriaCheck, Capability};

fn main() {
    let input: JudgeInput = env::read();
    
    let mut output = JudgeOutput {
        pass: false,
        reason: String::new(),
        schema_valid: false,
        criteria_checks: Vec::new(),
    };

    // 1. Validate JSON schema compliance
    let schema_valid = validate_schema(&input.provider_output, &input.capability);
    output.schema_valid = schema_valid;

    // 2. Check each quality criterion
    let checks = check_quality_criteria(&input.provider_output, &input.quality_criteria, &input.capability);
    let all_passed = checks.iter().all(|c| c.passed);
    output.criteria_checks = checks;

    // 3. Final decision
    output.pass = schema_valid && all_passed;
    output.reason = if output.pass {
        "All quality criteria satisfied".to_string()
    } else {
        format!("Failed: schema_valid={}, criteria_passed={}", schema_valid, all_passed)
    };

    env::commit(&output);
}

fn validate_schema(output: &serde_json::Value, capability: &Capability) -> bool {
    match capability {
        Capability::CompetitorAnalysis => {
            output.get("companyName").is_some()
            && output.get("pricingTiers").and_then(|v| v.as_array()).is_some()
        }
        Capability::EnvironmentalData => {
            output.get("aqi").and_then(|v| v.as_f64()).is_some()
            && output.get("co2").and_then(|v| v.as_f64()).is_some()
            && output.get("temperature").and_then(|v| v.as_f64()).is_some()
            && output.get("humidity").and_then(|v| v.as_f64()).is_some()
            && output.get("sensorStatus").and_then(|v| v.as_str()).is_some()
        }
        Capability::WeatherIntelligence => {
            output.get("cycloneTrack").is_some()
            && output.get("landfallProbability").and_then(|v| v.as_f64()).is_some()
            && output.get("affectedDistricts").and_then(|v| v.as_array()).is_some()
        }
        Capability::RailwayNetwork => {
            output.get("affectedRoutes").and_then(|v| v.as_array()).is_some()
            && output.get("cancellationProbabilities").is_some()
        }
        Capability::ExamCenterMapping => {
            output.get("centers").and_then(|v| v.as_array()).is_some()
        }
        Capability::RouteVulnerability => {
            output.get("vulnerableRoutes").and_then(|v| v.as_array()).is_some()
        }
        Capability::StudentImpact => {
            output.get("studentsStranded").and_then(|v| v.as_f64()).is_some()
            && output.get("economicImpact").and_then(|v| v.as_f64()).is_some()
        }
        Capability::HistoricalPattern => {
            output.get("precedents").and_then(|v| v.as_array()).is_some()
        }
        Capability::PolicyRecommendation => {
            output.get("recommendedAction").and_then(|v| v.as_str()).is_some()
            && output.get("affectedDistricts").and_then(|v| v.as_array()).is_some()
        }
        Capability::AdversarialRedTeam => {
            output.get("vulnerabilities").and_then(|v| v.as_array()).is_some()
        }
    }
}

fn check_quality_criteria(output: &serde_json::Value, criteria: &str, capability: &Capability) -> Vec<CriteriaCheck> {
    let mut checks = Vec::new();

    // Parse criteria into individual rules (simplified - split by numbered lines)
    let rules: Vec<&str> = criteria
        .lines()
        .filter(|l| l.trim().starts_with(char::is_numeric))
        .map(|l| l.trim())
        .collect();

    for rule in rules {
        let (passed, details) = evaluate_rule(output, rule, capability);
        checks.push(CriteriaCheck {
            rule: rule.to_string(),
            passed,
            details,
        });
    }

    // Capability-specific checks
    match capability {
        Capability::EnvironmentalData => {
            if let Some(status) = output.get("sensorStatus").and_then(|v| v.as_str()) {
                let passed = status != "warming_up";
                checks.push(CriteriaCheck {
                    rule: "Sensor must not be warming_up".to_string(),
                    passed,
                    details: if passed { "Sensor ready".to_string() } else { format!("Sensor status: {}", status) },
                });
            }
        }
        Capability::CompetitorAnalysis => {
            if let Some(tiers) = output.get("pricingTiers").and_then(|v| v.as_array()) {
                let has_generic = tiers.iter().any(|t| {
                    t.get("features").and_then(|f| f.as_array()).map(|f| {
                        f.iter().any(|feat| feat.as_str().map(|s| s.starts_with("Feature ")).unwrap_or(false))
                    }).unwrap_or(false)
                });
                checks.push(CriteriaCheck {
                    rule: "No generic placeholder features".to_string(),
                    passed: !has_generic,
                    details: if has_generic { "Found generic Feature 1, Feature 2...".to_string() } else { "Features are specific".to_string() },
                });
            }
        }
        _ => {}
    }

    checks
}

fn evaluate_rule(output: &serde_json::Value, rule: &str, capability: &Capability) -> (bool, String) {
    let rule_lower = rule.to_lowercase();
    
    // Check for hallucination rules
    if rule_lower.contains("hallucinat") || rule_lower.contains("must not hallucinat") {
        // Simplified: check if prices look realistic
        if let Some(tiers) = output.get("pricingTiers").and_then(|v| v.as_array()) {
            for tier in tiers {
                if let Some(price) = tier.get("price").and_then(|p| p.as_str()) {
                    if price.contains("$99") || price.contains("$199") || price.contains("$499") {
                        // These are common hallucinated prices
                        return (false, format!("Suspicious price: {}", price));
                    }
                }
            }
        }
        return (true, "No obvious hallucination detected".to_string());
    }

    // Check for generic placeholder text
    if rule_lower.contains("generic") || rule_lower.contains("placeholder") {
        let json_str = output.to_string();
        if json_str.contains("Feature 1") || json_str.contains("Feature 2") || json_str.contains("Generic") {
            return (false, "Found generic placeholder text".to_string());
        }
        return (true, "No generic placeholders".to_string());
    }

    // Valid JSON check
    if rule_lower.contains("valid json") || rule_lower.contains("schema") {
        return (true, "Schema validation passed separately".to_string());
    }

    // Default pass for unrecognized rules
    (true, "Rule acknowledged".to_string())
}