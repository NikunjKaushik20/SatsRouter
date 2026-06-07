/**
 * scripts/recoveryBaseline.ts
 *
 * R-RECOVERY: Recovery-time metric and per-seed honest-only baseline window.
 *
 * Spec: trace-adversarial-coevolution
 *   - requirements.md R-RECOVERY (1–6), R-STABILITY
 *   - design.md §D.2 "RecoveryBaseline"
 *   - design.md §8.1 "Per-cell baseline mini-window"
 *   - design.md §8.2 "Recovery definition"
 *
 * The legacy `recoveryTime` metric is undefined when `attackStartRound = 0`
 * because there is no pre-attack window from which to derive a baseline.
 * The fix specified by R-RECOVERY is to maintain a parallel honest-only
 * mini-window of K rounds with RNG state isolated from the main run, and
 * define recovery as the first round at which the running metric returns
 * to within `baseline_mean ± RECOVERY_TOL × baseline_std`.
 *
 * This module is a pure library:
 *   1. `capture(honestSamples, K)` — establishes the baseline window
 *      (mean, std, lower/upper band edges).
 *   2. `recoveryRound(liveSeries, roundOffset?)` — returns the first round
 *      at which the live (attacked) metric re-enters the tolerance band,
 *      or `null` if it never does within the supplied series.
 *
 * Caller responsibilities:
 *   - Run the honest-only mini-window with an RNG forked from the cell seed
 *     (e.g. `cellSeed ^ 0xBA5E_BA5E`, design §8.1) so the main run's RNG
 *     is not perturbed.
 *   - Pass the per-round metric series (e.g. `Malicious_Routing_Rate` or
 *     `Fraud_Exposure`) into `recoveryRound`. The metric is caller-selected;
 *     this module is metric-agnostic.
 *
 * Stability invariants (R-RECOVERY 5, R-STABILITY 1–3):
 *   - Non-finite samples (NaN, Infinity) are skipped on capture and treated
 *     as out-of-band on lookup; they cannot signal recovery.
 *   - Zero-sample / single-sample inputs do not throw; capture returns null
 *     for the zero case and a degenerate band for the single case.
 *   - Standard deviation is clamped to ≥ 1e-6 to avoid a zero-width band
 *     when all baseline samples are equal (the "all rounds had identical
 *     malicious-routing rate" case is realistic for very small N).
 *   - All methods return null / false rather than throwing.
 *
 * Constants — justifications recorded for R-RECOVERY 6 / Audit_Report §11:
 *
 *   RECOVERY_K = 30
 *     Rationale: the smoke run horizon is 60 rounds and the full-matrix
 *     horizon is also 60 rounds (see scripts/runComprehensiveComparisonBatched.ts).
 *     K = 30 is the smallest baseline that produces a stable σ estimate
 *     while leaving at least 30 rounds of attack-phase samples for the
 *     recovery search. Smaller K (e.g. 10) gives noisy σ and inflates the
 *     false-recovery rate; larger K (e.g. 50) consumes too much horizon.
 *
 *   RECOVERY_TOL = 2
 *     Rationale: under approximate normality, ~95 % of honest-only samples
 *     lie within µ ± 2σ (empirical rule). Using 2 rather than 1.96 keeps
 *     the band conservative and rounds cleanly. 1σ would yield false
 *     negatives (recovered runs reported as unrecovered); 3σ would yield
 *     false positives (transient noise mistaken for recovery).
 */

/** Default baseline window length (R-RECOVERY 6). */
export const RECOVERY_K = 30;

/** Default tolerance multiplier on the baseline standard deviation (R-RECOVERY 6). */
export const RECOVERY_TOL = 2;

/** Lower bound applied to baseline std-dev to avoid a zero-width tolerance band. */
const STD_FLOOR = 1e-6;

/** Snapshot of the captured baseline window, suitable for telemetry / audit serialisation. */
export interface RecoveryBaselineWindow {
  /** Sample mean of the metric over the K-round honest-only window. */
  mean: number;
  /** Sample standard deviation; clamped to ≥ STD_FLOOR to avoid a degenerate band. */
  std: number;
  /** Actual sample count consumed (≤ K; smaller if input was short or contained non-finite values). */
  samples: number;
  /** Lower edge of the tolerance band: mean − RECOVERY_TOL × std. */
  lower: number;
  /** Upper edge of the tolerance band: mean + RECOVERY_TOL × std. */
  upper: number;
}

/**
 * Honest-only baseline accumulator + tolerance-band check for the recovery metric.
 *
 * Two-step usage:
 *   const rb = new RecoveryBaseline();
 *   rb.capture(honestSamples);                          // establishes the band
 *   const r = rb.recoveryRound(liveSeries, attackStartRound);
 *
 * The library is metric-agnostic: callers pass arrays of finite numbers and
 * choose the metric (e.g. `Malicious_Routing_Rate` or `Fraud_Exposure`).
 */
export class RecoveryBaseline {
  private window: RecoveryBaselineWindow | null = null;

  /**
   * Establish the baseline window from a sequence of honest-only samples.
   *
   * Behaviour:
   *   - Filters non-finite values (NaN, Infinity) from the input.
   *   - Uses up to the first `k` finite samples (default `RECOVERY_K`).
   *   - Returns `null` if no finite samples remain (e.g. empty input or all
   *     non-finite); the baseline stays unestablished and subsequent
   *     `recoveryRound` calls will return `null`.
   *   - Uses sample variance (divisor `n - 1`) for `n > 1`; with `n = 1`
   *     the variance is taken as 0 and the std is clamped to STD_FLOOR.
   *
   * @returns the captured window, or `null` if the input contained no
   *          finite samples.
   */
  capture(honestSamples: readonly number[], k: number = RECOVERY_K): RecoveryBaselineWindow | null {
    if (k <= 0) return null;
    const clean: number[] = [];
    for (const v of honestSamples) {
      if (Number.isFinite(v)) clean.push(v);
      if (clean.length >= k) break;
    }
    if (clean.length === 0) {
      this.window = null;
      return null;
    }

    const n = clean.length;
    let sum = 0;
    for (const v of clean) sum += v;
    const mean = sum / n;

    let sqDiff = 0;
    for (const v of clean) {
      const d = v - mean;
      sqDiff += d * d;
    }
    // Sample variance (n - 1); for n === 1 we fall through to STD_FLOOR.
    const variance = n > 1 ? sqDiff / (n - 1) : 0;
    const std = Math.max(Math.sqrt(variance), STD_FLOOR);
    const lower = mean - RECOVERY_TOL * std;
    const upper = mean + RECOVERY_TOL * std;

    this.window = { mean, std, samples: n, lower, upper };
    return this.window;
  }

  /** Return the captured baseline window, or `null` if `capture` failed or was never called. */
  getWindow(): RecoveryBaselineWindow | null {
    return this.window;
  }

  /**
   * Returns the first round at which `liveSeries` re-enters the tolerance
   * band `[lower, upper]`, or `null` if no such round exists or no baseline
   * has been captured (R-RECOVERY 5).
   *
   * Behaviour:
   *   - Non-finite live samples are treated as out-of-band (do NOT signal
   *     recovery; the search continues).
   *   - The returned round is `roundOffset + i` where `i` is the 0-based
   *     index into `liveSeries` of the first in-band sample. This lets the
   *     caller align with the global round-numbering of the run (e.g. pass
   *     `attackStartRound` as the offset so the result is in absolute round
   *     coordinates).
   *
   * Note on smoothing: design §8.2 describes recovery as the first round
   * where a 5-round rolling average enters the band. This module operates
   * on whichever series the caller supplies, so callers that want the
   * rolling-average semantics should pre-smooth `liveSeries` before calling.
   * Operating on the raw series (the simplest case) is also supported and
   * is what the smoke runner uses.
   */
  recoveryRound(liveSeries: readonly number[], roundOffset: number = 0): number | null {
    if (!this.window) return null;
    const { lower, upper } = this.window;
    for (let i = 0; i < liveSeries.length; i++) {
      const v = liveSeries[i];
      if (!Number.isFinite(v)) continue;
      if (v >= lower && v <= upper) return roundOffset + i;
    }
    return null;
  }

  /** Reset all captured state so the same instance can be reused for a new cell. */
  reset(): void {
    this.window = null;
  }
}

// ---------------------------------------------------------------------------
// Canonical recovery-metric definition (R-RECOVERY 1–5, design §8.2).
//
// The class above is a low-level primitive (capture + band-test). The runner
// needs a slightly richer, opinionated wrapper that bakes in the conventions
// design §8.2 specifies — chiefly the 5-round trailing rolling-average
// smoothing applied to the live series before band testing — and returns a
// single record bundling everything telemetry needs to log per cell.
// `computeRecoveryMetric` is that wrapper.
// ---------------------------------------------------------------------------

/** Default smoothing-window size per design §8.2: "rolling_avg(m over last 5 rounds)". */
export const RECOVERY_SMOOTHING_WINDOW = 5;

/**
 * Trailing-window arithmetic mean (left-aligned).
 *
 * For each index `i`, the smoothed value is the mean of
 * `series[max(0, i - windowSize + 1) .. i]`, skipping non-finite entries.
 * If a sample's trailing window contains no finite values, the smoothed value
 * at that position is `NaN` — `recoveryRound` then treats it as out-of-band
 * and the search continues, preserving the null-safety guarantee in P10.
 *
 * Used by `computeRecoveryMetric` to implement the 5-round rolling-average
 * semantics design §8.2 specifies. Exposed as an internal helper rather than
 * exported because the relevant behaviour is provided through the wrapper.
 */
function smoothTrailingMean(series: readonly number[], windowSize: number): number[] {
  if (windowSize <= 1) {
    // Defensive copy; preserves caller's series immutability.
    return series.map((v) => (Number.isFinite(v) ? v : NaN));
  }
  const out: number[] = new Array(series.length);
  for (let i = 0; i < series.length; i++) {
    const lo = Math.max(0, i - windowSize + 1);
    let sum = 0;
    let count = 0;
    for (let j = lo; j <= i; j++) {
      const v = series[j];
      if (Number.isFinite(v)) {
        sum += v;
        count++;
      }
    }
    out[i] = count > 0 ? sum / count : NaN;
  }
  return out;
}

/**
 * Per-cell recovery telemetry record produced by `computeRecoveryMetric`.
 * The runner logs every field as part of `SmokeCellRecord.recoveryRound`
 * (design D.3) so all four signals are auditable.
 */
export interface RecoveryMetric {
  /** Caller-chosen metric label, e.g. `"maliciousRoutingRate"` (default) or `"fraudExposure"`. */
  metricKey: string;
  /** The captured honest-only baseline window, or `null` if no finite samples were available. */
  baselineWindow: RecoveryBaselineWindow | null;
  /** `liveSeries` after the design §8.2 trailing 5-round rolling-average smoothing. */
  smoothedLiveSeries: number[];
  /**
   * First absolute round at which the smoothed live metric re-enters the
   * baseline band, or `null` if it never does within the supplied series.
   * The search starts at `attackStartRound` (recovery before the attack
   * engages is meaningless).
   */
  recoveryRound: number | null;
}

/**
 * Canonical recovery-metric definition per design §8.2 (R-RECOVERY 1–5).
 *
 * This is the function the harness calls per cell. It composes
 * `RecoveryBaseline` with three §8.2 conventions:
 *
 *   1. The live series is pre-smoothed with a trailing
 *      `RECOVERY_SMOOTHING_WINDOW = 5` rolling mean. This matches design
 *      §8.2's "rolling_avg(m over last 5 rounds)" definition and damps the
 *      transient noise that would otherwise produce false-positive recoveries
 *      from a single in-band sample.
 *   2. The baseline window is captured from a parallel honest-only mini-run.
 *      The caller (the runner) is responsible for forking the RNG from
 *      `cellSeed ^ 0xBA5E_BA5E` per design §8.1 and producing `honestSeries`;
 *      this function takes the resulting series as an argument and is
 *      therefore RNG-pure.
 *   3. The default metric key is `"maliciousRoutingRate"` because it is the
 *      most attack-agnostic of the candidate metrics (every attack ought to
 *      shift it). Callers can override.
 *
 * Null-safety (R-RECOVERY 5, P10):
 *   - Empty / all-non-finite `honestSeries` ⇒ `baselineWindow = null` and
 *     `recoveryRound = null`. No exception is raised.
 *   - Empty `liveSeries` ⇒ `recoveryRound = null`.
 *   - `attackStartRound` past the end of `liveSeries` ⇒ `recoveryRound = null`.
 *
 * @param honestSeries        Per-round metric series from the parallel
 *                            honest-only mini-window (RNG forked from
 *                            `cellSeed ^ 0xBA5E_BA5E` per design §8.1).
 * @param liveSeries          Per-round metric series from the live attacked run.
 * @param attackStartRound    Round at which the attack engages. The recovery
 *                            search starts at this index (default 0).
 * @param metricKey           Descriptive label for telemetry / logging
 *                            (default `"maliciousRoutingRate"` per design §8.2).
 * @param smoothingWindow     Rolling-mean window size (default
 *                            `RECOVERY_SMOOTHING_WINDOW = 5` per design §8.2).
 * @param k                   Baseline window length passed to
 *                            `RecoveryBaseline.capture` (default `RECOVERY_K`).
 * @returns The full {@link RecoveryMetric} record. All four fields are
 *          always present; `baselineWindow` and `recoveryRound` may be `null`.
 */
export function computeRecoveryMetric(
  honestSeries: readonly number[],
  liveSeries: readonly number[],
  attackStartRound: number = 0,
  metricKey: string = "maliciousRoutingRate",
  smoothingWindow: number = RECOVERY_SMOOTHING_WINDOW,
  k: number = RECOVERY_K,
): RecoveryMetric {
  const rb = new RecoveryBaseline();
  const baselineWindow = rb.capture(honestSeries, k);
  const smoothedLiveSeries = smoothTrailingMean(liveSeries, smoothingWindow);

  // Search starts at attackStartRound — recovery before the attack engages
  // is meaningless. We slice the smoothed series and pass the offset so the
  // returned round is in absolute (run-global) coordinates.
  const startIdx = Math.max(0, Math.floor(attackStartRound));
  let recoveryRound: number | null;
  if (!baselineWindow || startIdx >= smoothedLiveSeries.length) {
    recoveryRound = null;
  } else {
    const tail = smoothedLiveSeries.slice(startIdx);
    recoveryRound = rb.recoveryRound(tail, startIdx);
  }

  return { metricKey, baselineWindow, smoothedLiveSeries, recoveryRound };
}

/**
 * CLI entry — diagnostic invocation.
 *
 * Usage:
 *   npx tsx scripts/recoveryBaseline.ts <honestJSON> <liveJSON>
 *
 * Where each path is a JSON file containing an array of numeric samples.
 * Prints `{ window, recoveryRound }` as JSON to stdout. Exits with code 64
 * on usage error and 1 on read / parse failure.
 */
async function main(argv: string[]): Promise<number> {
  const [honestPath, livePath] = argv.slice(2);
  if (!honestPath || !livePath) {
    console.error("Usage: tsx scripts/recoveryBaseline.ts <honestJSON> <liveJSON>");
    return 64;
  }
  try {
    const fs = await import("node:fs");
    const honest = JSON.parse(fs.readFileSync(honestPath, "utf8")) as unknown;
    const live = JSON.parse(fs.readFileSync(livePath, "utf8")) as unknown;
    if (!Array.isArray(honest) || !Array.isArray(live)) {
      console.error("Both files must contain JSON arrays of numbers.");
      return 1;
    }
    const rb = new RecoveryBaseline();
    const window = rb.capture(honest as number[]);
    const recoveryRound = rb.recoveryRound(live as number[]);
    console.log(JSON.stringify({ window, recoveryRound, RECOVERY_K, RECOVERY_TOL }, null, 2));
    return 0;
  } catch (err) {
    console.error(`recoveryBaseline failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv).then((code) => process.exit(code));
}
