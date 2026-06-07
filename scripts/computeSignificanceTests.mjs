/**
 * Fix weakness #5: Compute Mann-Whitney U tests with Cliff's delta
 * for the main TRACE-full vs TRACE-no-bandit comparison.
 *
 * Reads: trace_no_bandit_N1000_10seeds.jsonl (no-bandit)
 *        abstract_results_N1000_10seeds.jsonl (full TRACE)
 *
 * Outputs: significance_tests.txt (paste into paper appendix)
 *
 * Usage: node scripts/computeSignificanceTests.mjs
 */
import fs from "node:fs";

// ─── Mann-Whitney U test ──────────────────────────────────────────────────────
function mannWhitneyU(x, y) {
  const nx = x.length, ny = y.length;
  let U = 0;
  for (const xi of x) for (const yi of y) {
    if (xi < yi) U++;
    else if (xi === yi) U += 0.5;
  }
  const U2 = nx * ny - U;
  const minU = Math.min(U, U2);
  // Normal approximation for p-value (valid for n >= 8)
  const mu = (nx * ny) / 2;
  const sigma = Math.sqrt((nx * ny * (nx + ny + 1)) / 12);
  const z = (minU - mu) / sigma;
  const p = 2 * (1 - normalCDF(Math.abs(z))); // two-tailed
  return { U: minU, z, p, nx, ny };
}

function normalCDF(x) {
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741;
  const a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x) / Math.sqrt(2);
  const t = 1.0 / (1.0 + p * x);
  const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return 0.5 * (1.0 + sign * y);
}

// ─── Cliff's delta ────────────────────────────────────────────────────────────
function cliffsDelta(x, y) {
  let more = 0, less = 0;
  for (const xi of x) for (const yi of y) {
    if (xi > yi) more++;
    else if (xi < yi) less++;
  }
  const d = (more - less) / (x.length * y.length);
  // Interpretation: |d| < 0.147 negligible, < 0.33 small, < 0.474 medium, else large
  let size = "large";
  if (Math.abs(d) < 0.147) size = "negligible";
  else if (Math.abs(d) < 0.33) size = "small";
  else if (Math.abs(d) < 0.474) size = "medium";
  return { delta: d, size };
}

// ─── Load data ────────────────────────────────────────────────────────────────
const noBanditLines = fs.readFileSync("trace_no_bandit_N1000_10seeds.jsonl", "utf-8")
  .split("\n").filter(l => l.trim()).map(l => JSON.parse(l)).filter(r => !r.error);

const fullLines = fs.readFileSync("abstract_results_N1000_10seeds.jsonl", "utf-8")
  .split("\n").filter(l => l.trim()).map(l => JSON.parse(l)).filter(r => !r.error && r.policy === "TRACE");

const attacks = ["strategic-default", "collusion-ring", "sybil-cluster", "game-theoretic-adversary"];

let output = "Mann-Whitney U Tests: TRACE-full vs TRACE-no-bandit (fraud exposure)\n";
output += "=" .repeat(70) + "\n\n";

for (const attack of attacks) {
  const fullFraud = fullLines.filter(r => r.attack === attack).map(r => r.fraudExposure);
  const nbFraud = noBanditLines.filter(r => r.attack === attack).map(r => r.fraudExposure);

  if (fullFraud.length === 0 || nbFraud.length === 0) {
    output += `${attack}: INSUFFICIENT DATA\n\n`;
    continue;
  }

  const mw = mannWhitneyU(nbFraud, fullFraud);
  const cd = cliffsDelta(nbFraud, fullFraud);
  const fullMean = fullFraud.reduce((a, b) => a + b, 0) / fullFraud.length;
  const nbMean = nbFraud.reduce((a, b) => a + b, 0) / nbFraud.length;

  output += `${attack}\n`;
  output += `  TRACE-full:      mean=${fullMean.toFixed(1)} (n=${fullFraud.length})\n`;
  output += `  TRACE-no-bandit: mean=${nbMean.toFixed(1)} (n=${nbFraud.length})\n`;
  output += `  Mann-Whitney U=${mw.U.toFixed(0)}, z=${mw.z.toFixed(3)}, p=${mw.p < 0.001 ? "<0.001" : mw.p.toFixed(4)}\n`;
  output += `  Cliff's delta=${cd.delta.toFixed(3)} (${cd.size})\n`;
  output += `  Interpretation: ${mw.p < 0.05 ? "SIGNIFICANT (p<0.05)" : "NOT SIGNIFICANT"}\n\n`;
}

// Also test behavioral
output += "\nBehavioral GT: TRACE-full vs TRACE-no-bandit\n";
output += "-".repeat(50) + "\n";
const behFile = "trace_no_bandit_behavioral_N1000_5seeds.jsonl";
if (fs.existsSync(behFile)) {
  const behNB = fs.readFileSync(behFile, "utf-8").split("\n").filter(l => l.trim()).map(l => JSON.parse(l)).filter(r => !r.error);
  const behFullFile = "behavioral_gt_synthetic_N1000_10seeds.jsonl";
  if (fs.existsSync(behFullFile)) {
    const behFull = fs.readFileSync(behFullFile, "utf-8").split("\n").filter(l => l.trim()).map(l => JSON.parse(l)).filter(r => !r.error && r.policy === "TRACE");
    const nbF = behNB.map(r => r.fraudExposure);
    const fullF = behFull.map(r => r.fraudExposure);
    const mw = mannWhitneyU(nbF, fullF);
    const cd = cliffsDelta(nbF, fullF);
    output += `  TRACE-full: mean=${(fullF.reduce((a,b)=>a+b,0)/fullF.length).toFixed(1)} (n=${fullF.length})\n`;
    output += `  No-bandit:  mean=${(nbF.reduce((a,b)=>a+b,0)/nbF.length).toFixed(1)} (n=${nbF.length})\n`;
    output += `  U=${mw.U.toFixed(0)}, z=${mw.z.toFixed(3)}, p=${mw.p < 0.001 ? "<0.001" : mw.p.toFixed(4)}\n`;
    output += `  Cliff's delta=${cd.delta.toFixed(3)} (${cd.size})\n\n`;
  }
}

fs.writeFileSync("significance_tests.txt", output);
console.log(output);
console.log("Written to significance_tests.txt");
