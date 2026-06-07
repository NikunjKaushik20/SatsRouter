import fs from "node:fs";

const lines = fs.readFileSync("abstract_results_N1000_10seeds.jsonl", "utf-8")
  .split("\n").filter(l => l.trim());

const records = lines.map(l => JSON.parse(l)).filter(r => !r.error);
const attacks = ["strategic-default","collusion-ring","sybil-cluster","game-theoretic-adversary"];
const policies = ["TRACE","REPUTATION","PRICE","EIGENTRUST"];

function mean(arr){ return arr.reduce((a,b)=>a+b,0)/arr.length; }

console.log("policy        " + attacks.map(a => a.padEnd(28)).join(""));
for (const p of policies) {
  let row = p.padEnd(14);
  for (const a of attacks) {
    const cells = records.filter(r => r.policy === p && r.attack === a);
    if (cells.length === 0) { row += "—".padEnd(28); continue; }
    const f = mean(cells.map(c => c.fraudExposure));
    const m = mean(cells.map(c => c.maliciousRoutingRate));
    row += `f=${f.toFixed(1).padStart(5)} MR=${m.toFixed(1).padStart(4)}% (n=${cells.length})`.padEnd(28);
  }
  console.log(row);
}
