use serde::{Deserialize, Serialize};
use risc0_zkvm::serde::to_vec;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub enum Capability {
    CompetitorAnalysis,
    EnvironmentalData,
    WeatherIntelligence,
    RailwayNetwork,
    ExamCenterMapping,
    RouteVulnerability,
    StudentImpact,
    HistoricalPattern,
    PolicyRecommendation,
    AdversarialRedTeam,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct JudgeInput {
    pub capability: Capability,
    pub provider_output: serde_json::Value,
    pub quality_criteria: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct JudgeOutput {
    pub pass: bool,
    pub reason: String,
    pub schema_valid: bool,
    pub criteria_checks: Vec<CriteriaCheck>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CriteriaCheck {
    pub rule: String,
    pub passed: bool,
    pub details: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ZKJudgeReceipt {
    pub output: JudgeOutput,
    pub input_hash: [u8; 32],
    pub journal: Vec<u8>,
}

impl ZKJudgeReceipt {
    pub fn verify(&self) -> bool {
        use sha2::{Digest, Sha256};
        let mut hasher = Sha256::new();
        hasher.update(&self.journal);
        let computed_hash: [u8; 32] = hasher.finalize().into();
        computed_hash == self.input_hash
    }
}

pub const JUDGE_ELF: &[u8] = include_bytes!("../../guest/target/riscv32im-risc0-zkvm-elf/release/guest");

pub fn encode_input(input: &JudgeInput) -> Vec<u8> {
    to_vec(input).expect("Failed to encode input")
}

pub fn decode_output(journal: &[u8]) -> JudgeOutput {
    serde_json::from_slice(journal).expect("Failed to decode output")
}