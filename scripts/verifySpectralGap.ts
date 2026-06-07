/**
 * scripts/verifySpectralGap.ts
 *
 * Quick verification that the spectral gap detection correctly identifies
 * ring topologies (|λ₂| ≈ 1) vs legitimate clusters (|λ₂| < 0.6).
 *
 * Usage: npx tsx scripts/verifySpectralGap.ts
 */

import { computeSpectralGap } from "../src/lib/trace/trustGraph";
import { SPECTRAL_GAP_CONFIG } from "../src/lib/trace/config";

function buildEdgeWeightMap(edges: Array<[string, string, number]>): Map<string, number> {
  const map = new Map<string, number>();
  for (const [src, tgt, w] of edges) {
    map.set(`${src}→${tgt}`, w);
  }
  return map;
}

// ─── Test 1: Pure directed cycle (ring) of size 10 ───────────────────────────
// Expected: |λ₂| ≈ 1.0 (k-th roots of unity all have magnitude 1)
function testPureRing(k: number): number {
  const scc = Array.from({ length: k }, (_, i) => `ring_${i}`);
  const edges: Array<[string, string, number]> = [];
  for (let i = 0; i < k; i++) {
    edges.push([scc[i], scc[(i + 1) % k], 1.0]);
  }
  const edgeWeightMap = buildEdgeWeightMap(edges);
  return computeSpectralGap(scc, edgeWeightMap);
}

// ─── Test 2: Ring with honest-interleaving (30% edges to random nodes) ────────
// Expected: |λ₂| > 0.85 (still ring-like despite perturbation)
function testRingWithInterleaving(k: number, interleaveFraction: number): number {
  const scc = Array.from({ length: k }, (_, i) => `ring_${i}`);
  const edges: Array<[string, string, number]> = [];

  // Ring edges
  for (let i = 0; i < k; i++) {
    edges.push([scc[i], scc[(i + 1) % k], 1.0]);
  }

  // Interleaving: add random edges within the SCC (simulating honest-interleaving
  // edges that pull honest agents into the SCC — from the SCC's perspective,
  // these are additional internal edges)
  const numInterleave = Math.floor(k * interleaveFraction);
  for (let i = 0; i < numInterleave; i++) {
    const src = scc[i % k];
    const tgt = scc[(i + Math.floor(k / 3) + 2) % k]; // non-adjacent target
    if (!edges.some(([s, t]) => s === src && t === tgt)) {
      edges.push([src, tgt, 0.5]); // weaker weight for interleaved edges
    }
  }

  const edgeWeightMap = buildEdgeWeightMap(edges);
  return computeSpectralGap(scc, edgeWeightMap);
}

// ─── Test 3: Legitimate star/hub cluster ──────────────────────────────────────
// Expected: |λ₂| < 0.6 (hierarchical structure with eigenvalue decay)
function testStarCluster(k: number): number {
  const scc = Array.from({ length: k }, (_, i) => `star_${i}`);
  const edges: Array<[string, string, number]> = [];

  // Hub (node 0) connects to all others with high weight
  for (let i = 1; i < k; i++) {
    edges.push([scc[0], scc[i], 3.0]); // hub → leaf
    edges.push([scc[i], scc[0], 1.0]); // leaf → hub (weaker)
  }

  // Some leaf-to-leaf edges (asymmetric, varying weights)
  for (let i = 1; i < k - 1; i++) {
    edges.push([scc[i], scc[i + 1], 0.5 + (i % 3) * 0.3]);
  }

  const edgeWeightMap = buildEdgeWeightMap(edges);
  return computeSpectralGap(scc, edgeWeightMap);
}

// ─── Test 4: Complete graph (all-to-all) ──────────────────────────────────────
// Expected: |λ₂| ≈ 0 (uniform transition matrix → all eigenvalues except λ₁ are 0)
function testCompleteGraph(k: number): number {
  const scc = Array.from({ length: k }, (_, i) => `complete_${i}`);
  const edges: Array<[string, string, number]> = [];

  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      if (i !== j) {
        edges.push([scc[i], scc[j], 1.0]);
      }
    }
  }

  const edgeWeightMap = buildEdgeWeightMap(edges);
  return computeSpectralGap(scc, edgeWeightMap);
}

// ─── Test 5: Realistic collusion ring (size 100, hop schedule [1]) ────────────
// Expected: |λ₂| > 0.9 (large sparse ring)
function testLargeRing(k: number): number {
  const scc = Array.from({ length: k }, (_, i) => `large_ring_${i}`);
  const edges: Array<[string, string, number]> = [];

  // Sparse ring: each node → next node
  for (let i = 0; i < k; i++) {
    edges.push([scc[i], scc[(i + 1) % k], 1.0]);
  }

  // Add some honest-interleaving (30% of nodes get an extra edge)
  const numInterleave = Math.floor(k * 0.3);
  for (let i = 0; i < numInterleave; i++) {
    const src = scc[(i * 7) % k]; // spread out
    const tgt = scc[(i * 7 + Math.floor(k / 4)) % k]; // non-adjacent
    if (!edges.some(([s, t]) => s === src && t === tgt)) {
      edges.push([src, tgt, 0.3]);
    }
  }

  const edgeWeightMap = buildEdgeWeightMap(edges);
  return computeSpectralGap(scc, edgeWeightMap);
}

// ─── Test 6: Hierarchical business cluster ────────────────────────────────────
// Expected: |λ₂| < 0.7 (realistic legitimate trust pattern)
function testHierarchicalCluster(k: number): number {
  const scc = Array.from({ length: k }, (_, i) => `biz_${i}`);
  const edges: Array<[string, string, number]> = [];

  // 3 hubs (nodes 0, 1, 2) with strong inter-hub connections
  edges.push([scc[0], scc[1], 5.0]);
  edges.push([scc[1], scc[0], 4.0]);
  edges.push([scc[1], scc[2], 3.0]);
  edges.push([scc[2], scc[1], 2.5]);
  edges.push([scc[0], scc[2], 2.0]);
  edges.push([scc[2], scc[0], 1.5]);

  // Each hub has leaf nodes with varying weights
  for (let i = 3; i < k; i++) {
    const hub = i % 3; // assign to hub 0, 1, or 2
    edges.push([scc[hub], scc[i], 2.0 + Math.sin(i) * 0.5]);
    edges.push([scc[i], scc[hub], 0.5 + Math.cos(i) * 0.3]);

    // Some cross-hub leaf connections (sparse, asymmetric)
    if (i % 5 === 0 && i + 3 < k) {
      edges.push([scc[i], scc[i + 3], 0.3]);
    }
  }

  const edgeWeightMap = buildEdgeWeightMap(edges);
  return computeSpectralGap(scc, edgeWeightMap);
}

// ─── Run All Tests ────────────────────────────────────────────────────────────

console.log("═".repeat(70));
console.log("  SPECTRAL GAP VERIFICATION");
console.log("═".repeat(70));
console.log(`  Config: threshold=${SPECTRAL_GAP_CONFIG.threshold}, gamma=${SPECTRAL_GAP_CONFIG.gamma}`);
console.log(`  Attenuation formula: (1 - |λ₂|)^${SPECTRAL_GAP_CONFIG.gamma}`);
console.log("═".repeat(70));
console.log("");

const results: Array<{ name: string; lambda2: number; wouldTrigger: boolean; expected: string }> = [];

// Ring tests (should trigger)
const ring10 = testPureRing(10);
results.push({ name: "Pure ring k=10", lambda2: ring10, wouldTrigger: ring10 > SPECTRAL_GAP_CONFIG.threshold, expected: "TRIGGER" });

const ring50 = testPureRing(50);
results.push({ name: "Pure ring k=50", lambda2: ring50, wouldTrigger: ring50 > SPECTRAL_GAP_CONFIG.threshold, expected: "TRIGGER" });

const ring100 = testPureRing(100);
results.push({ name: "Pure ring k=100", lambda2: ring100, wouldTrigger: ring100 > SPECTRAL_GAP_CONFIG.threshold, expected: "TRIGGER" });

const ringInterleave10 = testRingWithInterleaving(10, 0.3);
results.push({ name: "Ring k=10 + 30% interleave", lambda2: ringInterleave10, wouldTrigger: ringInterleave10 > SPECTRAL_GAP_CONFIG.threshold, expected: "TRIGGER" });

const ringInterleave50 = testRingWithInterleaving(50, 0.3);
results.push({ name: "Ring k=50 + 30% interleave", lambda2: ringInterleave50, wouldTrigger: ringInterleave50 > SPECTRAL_GAP_CONFIG.threshold, expected: "TRIGGER" });

const largeRing = testLargeRing(100);
results.push({ name: "Large ring k=100 + 30% interleave", lambda2: largeRing, wouldTrigger: largeRing > SPECTRAL_GAP_CONFIG.threshold, expected: "TRIGGER" });

// Legitimate cluster tests (should NOT trigger)
const star10 = testStarCluster(10);
results.push({ name: "Star cluster k=10", lambda2: star10, wouldTrigger: star10 > SPECTRAL_GAP_CONFIG.threshold, expected: "SAFE" });

const star30 = testStarCluster(30);
results.push({ name: "Star cluster k=30", lambda2: star30, wouldTrigger: star30 > SPECTRAL_GAP_CONFIG.threshold, expected: "SAFE" });

const complete10 = testCompleteGraph(10);
results.push({ name: "Complete graph k=10", lambda2: complete10, wouldTrigger: complete10 > SPECTRAL_GAP_CONFIG.threshold, expected: "SAFE" });

const biz20 = testHierarchicalCluster(20);
results.push({ name: "Hierarchical business k=20", lambda2: biz20, wouldTrigger: biz20 > SPECTRAL_GAP_CONFIG.threshold, expected: "SAFE" });

const biz50 = testHierarchicalCluster(50);
results.push({ name: "Hierarchical business k=50", lambda2: biz50, wouldTrigger: biz50 > SPECTRAL_GAP_CONFIG.threshold, expected: "SAFE" });

// ─── Print Results ────────────────────────────────────────────────────────────

console.log("  RING TOPOLOGIES (should trigger spectral attenuation):");
console.log("  " + "─".repeat(66));
for (const r of results.filter(r => r.expected === "TRIGGER")) {
  const attenuation = Math.pow(1 - r.lambda2, SPECTRAL_GAP_CONFIG.gamma);
  const status = r.wouldTrigger ? "✓ TRIGGER" : "✗ MISSED";
  const riskContrib = r.wouldTrigger ? (1 - attenuation).toFixed(4) : "N/A";
  console.log(`  ${status} | |λ₂|=${r.lambda2.toFixed(4)} | attenuation=${attenuation.toFixed(6)} | risk=${riskContrib} | ${r.name}`);
}

console.log("");
console.log("  LEGITIMATE CLUSTERS (should NOT trigger):");
console.log("  " + "─".repeat(66));
for (const r of results.filter(r => r.expected === "SAFE")) {
  const status = !r.wouldTrigger ? "✓ SAFE" : "✗ FALSE POSITIVE";
  console.log(`  ${status}    | |λ₂|=${r.lambda2.toFixed(4)} | ${r.name}`);
}

// ─── Summary ──────────────────────────────────────────────────────────────────

const ringResults = results.filter(r => r.expected === "TRIGGER");
const safeResults = results.filter(r => r.expected === "SAFE");
const ringCorrect = ringResults.filter(r => r.wouldTrigger).length;
const safeCorrect = safeResults.filter(r => !r.wouldTrigger).length;

console.log("");
console.log("═".repeat(70));
console.log(`  RESULTS: Rings detected: ${ringCorrect}/${ringResults.length} | False positives: ${safeResults.length - safeCorrect}/${safeResults.length}`);

if (ringCorrect === ringResults.length && safeCorrect === safeResults.length) {
  console.log("  ✅ ALL TESTS PASSED — Spectral gap detection is correctly calibrated");
} else {
  console.log("  ⚠ SOME TESTS FAILED — Review threshold or gamma parameters");
}
console.log("═".repeat(70));

// ─── Fraud Reduction Estimate ─────────────────────────────────────────────────

console.log("");
console.log("  FRAUD REDUCTION ESTIMATE (collusion-ring at N=1000):");
console.log("  " + "─".repeat(66));
const avgRingLambda2 = ringResults.reduce((s, r) => s + r.lambda2, 0) / ringResults.length;
const avgAttenuation = Math.pow(1 - avgRingLambda2, SPECTRAL_GAP_CONFIG.gamma);
const avgRisk = 1 - avgAttenuation;
const currentFraud = 79; // avg from experimental results
const currentRouting = 17; // avg malicious routing %
// With sybilRisk ≈ avgRisk, suppression = (1 - avgRisk)^2
const newSuppression = Math.pow(1 - avgRisk, 2);
const estimatedNewRouting = currentRouting * newSuppression;
const estimatedNewFraud = currentFraud * (estimatedNewRouting / currentRouting);

console.log(`  Current avg fraud: ${currentFraud} sats (malicious routing: ${currentRouting}%)`);
console.log(`  Avg ring |λ₂|: ${avgRingLambda2.toFixed(4)}`);
console.log(`  Spectral risk contribution: ${avgRisk.toFixed(4)} → sybilRisk ≈ ${avgRisk.toFixed(2)}`);
console.log(`  Sybil suppression: (1 - ${avgRisk.toFixed(2)})² = ${newSuppression.toFixed(6)}`);
console.log(`  Estimated new routing: ${currentRouting}% × ${newSuppression.toFixed(6)} = ${estimatedNewRouting.toFixed(4)}%`);
console.log(`  Estimated new fraud: ${estimatedNewFraud.toFixed(1)} sats`);
console.log(`  Reduction: ${((1 - estimatedNewFraud / currentFraud) * 100).toFixed(1)}%`);
console.log("");
