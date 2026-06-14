use risc0_zkvm::{default_prover, ExecutorEnv, ProverOpts};
use zk_judge_methods::{JudgeInput, JudgeOutput, Capability, ZKJudgeReceipt, encode_input, JUDGE_ELF};
use serde_json::json;
use anyhow::Result;
use clap::Parser;
use std::fs;

#[derive(Parser, Debug)]
#[command(name = "zk-judge-host")]
struct Args {
    #[arg(long)]
    capability: String,
    
    #[arg(long)]
    output_file: Option<String>,
}

#[tokio::main]
async fn main() -> Result<()> {
    let args = Args::parse();
    
    // Example: read input from stdin or file
    let capability = match args.capability.as_str() {
        "competitor_analysis" => Capability::CompetitorAnalysis,
        "environmental_data" => Capability::EnvironmentalData,
        "weather_intelligence" => Capability::WeatherIntelligence,
        "railway_network" => Capability::RailwayNetwork,
        "exam_center_mapping" => Capability::ExamCenterMapping,
        "route_vulnerability" => Capability::RouteVulnerability,
        "student_impact" => Capability::StudentImpact,
        "historical_pattern" => Capability::HistoricalPattern,
        "policy_recommendation" => Capability::PolicyRecommendation,
        "adversarial_red_team" => Capability::AdversarialRedTeam,
        _ => Capability::CompetitorAnalysis,
    };

    // Demo input - in production this comes from the TypeScript host
    let provider_output = json!({
        "companyName": "Test Corp",
        "pricingTiers": [{
            "name": "Pro",
            "price": "$29/mo",
            "features": ["Real-time analytics", "API access"]
        }]
    });

    let quality_criteria = r#"
        1. MUST extract actual pricing data if it exists on the page.
        2. MUST NOT return generic placeholder text like 'Feature 1', 'Feature 2'.
        3. MUST be valid JSON matching the exact schema.
    "#;

    let input = JudgeInput {
        capability,
        provider_output,
        quality_criteria: quality_criteria.to_string(),
    };

    println!("Generating ZK proof for Judge execution...");
    
    let env = ExecutorEnv::builder()
        .write(&encode_input(&input)?)?
        .build()?;

    let prover = default_prover();
    let prove_info = prover.prove_with_opts(env, JUDGE_ELF, &ProverOpts::default())?;
    
    let receipt = prove_info.receipt;
    let output: JudgeOutput = receipt.journal.decode()?;
    
    println!("Judge Result: pass={}, reason={}", output.pass, output.reason);
    
    let zk_receipt = ZKJudgeReceipt {
        output,
        input_hash: *receipt.journal.bytes().first().unwrap_or(&[0; 32]),
        journal: receipt.journal.bytes().to_vec(),
    };

    if let Some(file) = args.output_file {
        fs::write(file, serde_json::to_vec(&zk_receipt)?)?;
        println!("ZK receipt written to {}", file);
    }

    // Verify the receipt
    assert!(zk_receipt.verify(), "Receipt verification failed!");
    println!("✅ ZK Receipt verified successfully");

    Ok(())
}