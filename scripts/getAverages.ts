import fs from "fs";
import path from "path";

const resultsDir = path.join(process.cwd(), "results");
const dirs = fs.readdirSync(resultsDir).filter(d => d.includes("strategic-default_10a_"));

const tr: number[] = [];
const rep: number[] = [];

dirs.forEach(d => {
  try {
    const file = fs.readFileSync(path.join(resultsDir, d, "metrics.json"), "utf8");
    const m = JSON.parse(file);
    // Only count the runs from today, so we'll check the timestamp (which is roughly > 1778486000000)
    const timestamp = parseInt(d.split("_").pop() || "0");
    if (timestamp > 1778486000000) {
      if (d.includes("TRACE")) tr.push(m.successRatePct);
      if (d.includes("REPUTATION")) rep.push(m.successRatePct);
    }
  } catch (_e) {}
});

console.log("N=10 | Threat=10% | strategic-default");
console.log("TRACE Avg Success:", tr.length > 0 ? (tr.reduce((a, b) => a + b, 0) / tr.length).toFixed(1) + "%" : "N/A");
console.log("REP Avg Success:  ", rep.length > 0 ? (rep.reduce((a, b) => a + b, 0) / rep.length).toFixed(1) + "%" : "N/A");
