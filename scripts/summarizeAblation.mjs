import fs from "node:fs";

const lines = fs.readFileSync("trace_ablation_N1000_5seeds.jsonl", "utf-8")
  .split("\n").filter(l => l.trim());

console.log(`Total lines: ${lines.length}`);

const records = lines.map(l => JSON.parse(l)).filter(r => !r.error);
const errors = lines.map(l => JSON.parse(l)).filter(r => r.error);
console.log(`Error rows : ${errors.length}`);
console.log(`Valid rows : ${records.length}`);

const presets = ["full","no-ppr","no-bayes","no-entropy","no-cusum","no-bandit","no-graph","lite"];
const attacks = ["strategic-default","collusion-ring","sybil-cluster","game-theoretic-adversary"];
const SEEDS = [42,43,44,45,46];

function mean(arr) { return arr.reduce((a,b)=>a+b,0) / arr.length; }
function stdev(arr) {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  const v = arr.reduce((a,b)=>a + (b-m)**2, 0) / (arr.length - 1);
  return Math.sqrt(v);
}

const fmt = (n,w=8) => (Number.isFinite(n) ? n.toFixed(1) : String(n)).padStart(w);

console.log("\n=== Fraud means by ablation x attack ===");
console.log("preset       " + attacks.map(a => a.padEnd(28)).join(""));
for (const p of presets) {
  let row = p.padEnd(13);
  for (const a of attacks) {
    const cells = records.filter(r => r.ablationPreset === p && r.attack === a);
    if (cells.length > 0) {
      const fr = cells.map(c => c.fraudExposure);
      row += `${fmt(mean(fr))}+/-${fmt(stdev(fr),4)} (n=${cells.length})`.padEnd(28);
    } else {
      row += "PENDING".padEnd(28);
    }
  }
  console.log(row);
}

console.log("\n=== MR means by ablation x attack ===");
console.log("preset       " + attacks.map(a => a.padEnd(28)).join(""));
for (const p of presets) {
  let row = p.padEnd(13);
  for (const a of attacks) {
    const cells = records.filter(r => r.ablationPreset === p && r.attack === a);
    if (cells.length > 0) {
      const mr = cells.map(c => c.maliciousRoutingRate);
      row += `${fmt(mean(mr))}+/-${fmt(stdev(mr),4)} (n=${cells.length})`.padEnd(28);
    } else {
      row += "PENDING".padEnd(28);
    }
  }
  console.log(row);
}

console.log("\n=== Cells missing (out of 160 total) ===");
let missing = 0;
for (const p of presets) {
  for (const a of attacks) {
    for (const s of SEEDS) {
      const found = records.find(r => r.ablationPreset === p && r.attack === a && r.seed === s);
      if (!found) { missing++; console.log(`  ${p.padEnd(13)} | ${a.padEnd(28)} | seed=${s}`); }
    }
  }
}
console.log(`\nTotal missing: ${missing} of 160 (completed: ${160 - missing})`);

console.log("\n=== Per-seed fraud (for completed cells) ===");
for (const p of presets) {
  for (const a of attacks) {
    const cells = records.filter(r => r.ablationPreset === p && r.attack === a)
      .sort((x,y) => x.seed - y.seed);
    if (cells.length === 0) continue;
    const seeds = cells.map(c => `${c.seed}=${c.fraudExposure}`).join(", ");
    console.log(`  ${p.padEnd(13)} ${a.padEnd(28)} [${seeds}]`);
  }
}
