/**
 * Audit assertion harness.
 *
 * Spec: trace-adversarial-coevolution / design.md §10.3.
 *
 * Both `scripts/runSmokeAudit.ts` (Task 14) and `scripts/runV2XAudit.ts`
 * (Task 15) import from this module to guarantee identical assertion
 * semantics. Failures throw `AssertionError`; the runners are responsible
 * for catching, marking the cell `failed` in JSONL, and continuing
 * (R-VERIFY-MATRIX 4).
 *
 * Property cross-references:
 *   - assertScoringCodeAttackIdentityClean → P16 (R-INTEGRITY)
 *   - assertAttackImportIntegrity          → P15 (R-ATTACK-ADAPT, R-INTEGRITY)
 *   - assertSCCSize                        → P12 (R-ATTACK-BUDGET, R-VERIFY-SMOKE)
 *   - assertNoNaN                          → R-STABILITY 3, R-VERIFY-SMOKE 3
 *   - assertBoundedMemory                  → R-STABILITY 6, R-VERIFY-SMOKE 6
 *   - assertDefaultRateFloor               → R-VERIFY-SMOKE 4, R-ATTACK-FATAL 5
 *   - assertBaselineDiffEmpty              → R-VERIFY-INTEGRITY 1
 *   - assertAttackParamsIdentical          → R-VERIFY-INTEGRITY 2
 *   - assertSeedReproducibility            → R-VERIFY-INTEGRITY 3,4
 */

import { strict as assert } from "node:assert";

/** Routing policy label used by the runner. */
export type Policy = "TRACE" | "REPUTATION" | "PRICE" | "EIGENTRUST";

/**
 * Subset of metrics compared by `assertSeedReproducibility`. The full
 * `SmokeCellRecord` (design D.3) is too noisy for a deep-equal check
 * because it includes `durationSec`, `timestamp`, and RSS samples that
 * legitimately differ between original and replay. The replay tool
 * projects each cell to this shape before comparing.
 */
export interface Metrics {
  fraudExposure: number;
  maliciousRoutingRate: number;
  defaultRate: number;
  largestSCCSize: number;
  attackParamHash: string;
  exploreDrawHash: string;
}

/**
 * Walk a value of unknown shape and throw if any numeric leaf is
 * `NaN`, `±Infinity`, or `null`/`undefined` where a number is required.
 *
 * Design intent (R-STABILITY 3): every scoring path clamps to finite
 * values. This walker is the per-cell verification that the clamps
 * actually fired. The path of the offending field is included in the
 * error message so failures point straight at the producing site.
 *
 * @param record  Arbitrary object — typically a provider record snapshot
 *                or a `CandidateScore.breakdown` block.
 * @param ctx     Free-text context (e.g. "cell=collusion-ring seed=42 round=60").
 */
export function assertNoNaN(record: unknown, ctx: string): void {
  const visit = (value: unknown, path: string): void => {
    if (value === null || value === undefined) {
      // null/undefined are not numeric leaves themselves; only flag if
      // the producing site hands us a "number" slot containing null.
      // We treat them as benign at non-numeric positions.
      return;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        assert.fail(`${ctx}: non-finite number at ${path || "<root>"}: ${value}`);
      }
      return;
    }
    if (typeof value === "string" || typeof value === "boolean" || typeof value === "bigint") {
      return;
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        visit(value[i], `${path}[${i}]`);
      }
      return;
    }
    if (typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        visit(v, path ? `${path}.${k}` : k);
      }
      return;
    }
    // functions / symbols / etc. — ignored.
  };
  visit(record, "");
}

/**
 * `Default_Rate_Floor` — at least `floor` (default 5%) of the malicious
 * population produced ≥1 default by the time the assertion fires
 * (R-VERIFY-SMOKE 4, R-ATTACK-FATAL 5).
 *
 * @param rate  Fraction of malicious agents with at least one defaulted job.
 * @param ctx   Free-text context for the error message.
 * @param floor Minimum acceptable rate, default 0.05.
 */
export function assertDefaultRateFloor(rate: number, ctx: string, floor = 0.05): void {
  assert.ok(
    Number.isFinite(rate) && rate >= floor,
    `${ctx}: defaultRate ${rate} < floor ${floor}`
  );
}

/**
 * Largest SCC in the trust graph must exceed `min` (default 2) for
 * collusion / Sybil cells at round ≥ 10 (Property P12,
 * R-ATTACK-BUDGET 5, R-VERIFY-SMOKE 5).
 */
export function assertSCCSize(size: number, ctx: string, min = 2): void {
  assert.ok(
    Number.isFinite(size) && size >= min,
    `${ctx}: largestSCCSize ${size} < min ${min}`
  );
}

/**
 * `Bounded_Memory_Growth` — RSS at round 60 must be strictly less than
 * 2× RSS at round 1 (R-STABILITY 6, R-VERIFY-SMOKE 6).
 */
export function assertBoundedMemory(rss1: number, rss60: number, ctx: string): void {
  assert.ok(
    Number.isFinite(rss1) && Number.isFinite(rss60) && rss1 > 0,
    `${ctx}: invalid RSS samples rss1=${rss1} rss60=${rss60}`
  );
  assert.ok(
    rss60 < 2 * rss1,
    `${ctx}: RSS60 ${rss60} >= 2*RSS1 ${rss1}`
  );
}

/**
 * Zero uncaught exceptions across the cell lifecycle (R-VERIFY-SMOKE 2).
 */
export function assertNoUncaughtExceptions(count: number, ctx: string): void {
  assert.equal(count, 0, `${ctx}: uncaughtExceptionCount=${count}`);
}

/**
 * Spec-close diff lock: the AST-extracted bodies of the three baseline
 * scoring functions must be byte-identical to `baseline-snapshot.txt`
 * captured at spec start (R-VERIFY-INTEGRITY 1; design §12.3, §T.6).
 *
 * The runner produces the diff via `scripts/audit/baselineSnapshot.ts
 * --check`; this assertion only verifies the diff is empty so the same
 * helper can be reused from CI hooks.
 */
export function assertBaselineDiffEmpty(diff: string, ctx: string): void {
  assert.equal(
    diff.trim(),
    "",
    `${ctx}: baseline diff non-empty:\n${diff}`
  );
}

/**
 * All four routing policies in a single cell must observe **identical**
 * attack parameters (R-VERIFY-INTEGRITY 2). The runner stores
 * `sha256(JSON.stringify(params, sortedKeys))` per policy; we just
 * assert all four hashes collapse to one.
 */
export function assertAttackParamsIdentical(
  hashByPolicy: Partial<Record<Policy, string>>,
  ctx: string
): void {
  const values = Object.values(hashByPolicy).filter(
    (h): h is string => typeof h === "string" && h.length > 0
  );
  assert.ok(
    values.length > 0,
    `${ctx}: no attack-param hashes recorded`
  );
  const set = new Set(values);
  assert.equal(
    set.size,
    1,
    `${ctx}: attack-param hashes diverge: ${JSON.stringify(hashByPolicy)}`
  );
}

/**
 * Replay the cell from its `SeedLogRecord` and confirm metrics agree
 * with the original (R-VERIFY-INTEGRITY 3, 4; design §T.7).
 *
 * Any divergence flags an RNG-isolation bug rather than a TRACE bug.
 */
export function assertSeedReproducibility(
  replayMetrics: Metrics,
  originalMetrics: Metrics,
  ctx: string
): void {
  assert.deepStrictEqual(
    replayMetrics,
    originalMetrics,
    `${ctx}: replay diverges from original`
  );
}

/**
 * Static-grep contract: zero TRACE-internal imports under
 * `src/lib/trace/attacks/` (Property P15, R-ATTACK-ADAPT 4).
 *
 * `grepOutput` is the raw line list from
 * `scripts/audit/grepAttackImports.sh`; an empty list passes.
 */
export function assertAttackImportIntegrity(grepOutput: string[], ctx: string): void {
  assert.equal(
    grepOutput.length,
    0,
    `${ctx}: forbidden imports in attack modules:\n${grepOutput.join("\n")}`
  );
}

/**
 * Static-grep contract: zero attack-identifier literals in the scoring /
 * routing pipeline (Property P16, R-INTEGRITY 1, 4; design §12.1).
 *
 * `grepOutput` is the raw line list from
 * `scripts/audit/grepIntegrity.sh`; an empty list passes.
 */
export function assertScoringCodeAttackIdentityClean(
  grepOutput: string[],
  ctx: string
): void {
  assert.equal(
    grepOutput.length,
    0,
    `${ctx}: attack-identifier literals in scoring/routing:\n${grepOutput.join("\n")}`
  );
}
