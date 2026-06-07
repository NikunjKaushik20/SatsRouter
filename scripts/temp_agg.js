import fs from "fs";
import path from "path";

const resultsDir = path.join(process.cwd(), "results");
const dirs = fs.readdirSync(resultsDir);

function getStats(policy, scale, threat, attack) {
  const matchingDirs = dirs.filter(d => d.startsWith(`exp_${policy}_${attack}_${scale}a_${threat}t_`));
  let totalFraud = 0;
  let maliciousRouting = 0;
  let recovery = 0;
  let duringSuccess = 0;
  let overallSuccess = 0;

  for (const d of matchingDirs) {
    const metrics = JSON.parse(fs.readFileSync(path.join(resultsDir, d, "metrics.json"), "utf8"));
    totalFraud += metrics.totalFraudExposureSats;
    maliciousRouting += metrics.maliciousRoutingRate;
    recovery += metrics.recoveryTimeRounds;
    duringSuccess += metrics.duringAttackSuccessRate;
    overallSuccess += metrics.overallSuccessRate;
  }

  const n = matchingDirs.length || 1;
  return {
    fraud: (totalFraud / n).toFixed(1),
    malicious: (maliciousRouting / n * 100).toFixed(1),
    recovery: (recovery / n).toFixed(1),
    during: (duringSuccess / n * 100).toFixed(1),
    overall: (overallSuccess / n * 100).toFixed(1),
  };
}

function printTable(scale, threat, attack) {
  const trace = getStats("TRACE", scale, threat, attack);
  const rep = getStats("REPUTATION", scale, threat, attack);
  const price = getStats("PRICE", scale, threat, attack);

  console.log(`\n### Attack: ${attack} (N=${scale}, Threat=${threat}%)`);
  console.log(`| Metric | TRACE (v2.3) | Reputation Baseline | Price Baseline |`);
  console.log(`| :--- | :--- | :--- | :--- |`);
  console.log(`| **Total Fraud Exposure** | ${trace.fraud} sats | ${rep.fraud} sats | ${price.fraud} sats |`);
  console.log(`| **Malicious Routing Rate** | ${trace.malicious}% | ${rep.malicious}% | ${price.malicious}% |`);
  console.log(`| **Recovery Time** | ${trace.recovery} rounds | ${rep.recovery} rounds | ${price.recovery} rounds |`);
  console.log(`| **During-Attack Success Rate** | ${trace.during}% | ${rep.during}% | ${price.during}% |`);
  console.log(`| **Overall Success Rate** | ${trace.overall}% | ${rep.overall}% | ${price.overall}% |`);
}

const ATTACKS = ["strategic-default", "sybil-cluster", "collusion-ring", "whitewashing"];
for (const attack of ATTACKS) {
  printTable(1000, 20, attack); // Changed to N=1000, Threat=20%
}
