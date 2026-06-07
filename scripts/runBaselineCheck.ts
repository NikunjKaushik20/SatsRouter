/**
 * Run Baseline Integrity Check Only
 * 
 * Verifies that baseline routing policies don't use TRACE features.
 */

import { verifyBaselineIntegrity } from "../src/lib/trace/experiments/runner";

async function main() {
  console.log("═".repeat(80));
  console.log("  TRACE BASELINE INTEGRITY CHECK");
  console.log("═".repeat(80) + "\n");

  try {
    await verifyBaselineIntegrity();
    
    console.log("\n" + "═".repeat(80));
    console.log("  ✅ BASELINE INTEGRITY VERIFIED");
    console.log("═".repeat(80) + "\n");
    
    process.exit(0);
  } catch (error) {
    console.error("\n" + "═".repeat(80));
    console.error("  ❌ BASELINE INTEGRITY CHECK FAILED");
    console.error("═".repeat(80));
    console.error(error);
    process.exit(1);
  }
}

main().catch(error => {
  console.error("Fatal error:", error);
  process.exit(1);
});
