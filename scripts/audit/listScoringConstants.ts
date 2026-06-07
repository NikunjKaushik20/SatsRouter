/**
 * scripts/audit/listScoringConstants.ts
 *
 * R-SCALE constants discovery (Task 2.1, design §2.1, D.1).
 *
 * Walks the eight files that participate in the TRACE scoring/routing
 * pipeline and emits every numeric literal as a `ConstantFinding`:
 *
 *     interface ConstantFinding {
 *       file: string;
 *       line: number;
 *       identifier: string;
 *       literal: number;
 *       classification:
 *         | "dynamic-via-adaptiveConfig"
 *         | "needs-dynamic"
 *         | "scale-invariant";
 *       formulaOrJustification: string;
 *     }
 *
 * Classification rules (design §2.1 (a), (b), (c)):
 *   (a) "dynamic-via-adaptiveConfig" — the literal sits inside one of the
 *       dynamic-formula functions in `adaptiveConfig.ts`
 *       (`computeScaleFactor`, `computeRequiredEntropy`,
 *       `effectiveCliquePenalty`, `effectiveSybilPenalty`,
 *       `computeEntropyConfidence`, `computeMaturityFactor`,
 *       `effectiveDecayConstant`, `minEntropyForFullTrust`,
 *       `trustPropagationDepth`, `cliquePenaltyCap`,
 *       `edgeTTLWindowRounds`, `pprMaxIter`, `edgeWeightCap`,
 *       `computeEntropyConfidenceFloor`, …). These literals are
 *       parameters of a closed-form formula in N and are therefore
 *       reported but not flagged.
 *   (c) "scale-invariant" — the literal expresses one of:
 *         · a Beta-prior parameter or Wilson z-score (1.96, 0.95);
 *         · a probability or rate (clamped to [0, 1]) documented as
 *           independent of N;
 *         · a structural constant of an enumeration or a small fixed
 *           dimensional cap (e.g. 3-hop cascade horizon in
 *           `causalGraph.ts`, the four-tier RISK_TIERS table);
 *         · a loop initialiser / index / Math identity literal
 *           (0, 1, 2, 0.5, 1.0, 100 for percentage scaling, etc.).
 *       Each scale-invariant literal carries a one-line justification.
 *   (b) "needs-dynamic" — every literal that is neither (a) nor (c).
 *       These are the "finding-to-fix" rows the Audit_Report renders
 *       and the modification step in Task 2.3 rewires.
 *
 * Property 1 (design §2.5, P1) — no-duplication guard. The script
 * additionally records, as a synthetic finding with classification
 * "needs-dynamic", any identifier that appears as a top-level constant
 * in BOTH `config.ts` and `adaptiveConfig.ts`. R-SCALE 6 requires this
 * duplication to be flagged.
 *
 * Output: `audit-constants.json` at the repository root.
 *
 * Invocation: `npx tsx scripts/audit/listScoringConstants.ts`.
 */

import * as fs from "fs";
import * as path from "path";
import {
  Project,
  SyntaxKind,
  type Node,
  type NumericLiteral,
  type SourceFile,
} from "ts-morph";

// ─── Types (mirror design D.1) ───────────────────────────────────────────────

type Classification =
  | "dynamic-via-adaptiveConfig"
  | "needs-dynamic"
  | "scale-invariant";

interface ConstantFinding {
  file: string;
  line: number;
  identifier: string;
  literal: number;
  classification: Classification;
  formulaOrJustification: string;
}

// ─── Configuration ───────────────────────────────────────────────────────────

const REPO_ROOT = path.resolve(__dirname, "..", "..");

/** Files walked per design §2.1. */
const TARGET_FILES = [
  "src/lib/trace/config.ts",
  "src/lib/trace/adaptiveConfig.ts",
  "src/lib/trace/traceScore.ts",
  "src/lib/trace/traceRouter.ts",
  "src/lib/trace/trustGraph.ts",
  "src/lib/trace/causalGraph.ts",
  "src/lib/trace/temporalTrust.ts",
  "src/lib/trace/interactionWindow.ts",
];

const OUTPUT_FILE = path.join(REPO_ROOT, "audit-constants.json");

/**
 * Functions in `adaptiveConfig.ts` that already implement the
 * dynamic-formula registry. A numeric literal inside one of these
 * function bodies is classified as "dynamic-via-adaptiveConfig".
 *
 * Adding a new dynamic helper to `adaptiveConfig.ts` only requires
 * appending its name here.
 */
const ADAPTIVE_DYNAMIC_FUNCTIONS = new Set<string>([
  "computeScaleFactor",
  "computeRequiredEntropy",
  "effectiveCliquePenalty",
  "effectiveSybilPenalty",
  "computeEntropyConfidence",
  "confidenceWeightedEntropyPenalty",
  "computeMaturityFactor",
  "effectiveDecayConstant",
  // Task 2.2 additions (may not exist yet at the time this script runs;
  // included so the classifier remains correct after they land).
  "minEntropyForFullTrust",
  "trustPropagationDepth",
  "cliquePenaltyCap",
  "edgeTTLWindowRounds",
  "pprMaxIter",
  "edgeWeightCap",
  "computeEntropyConfidenceFloor",
  "targetScaleFactor",
]);

// ─── Scale-invariant heuristics ──────────────────────────────────────────────

/**
 * Justified scale-invariant literals keyed by the surrounding identifier.
 * The key is the `identifier` field reported in the finding (a property
 * name, exported const name, or function-local variable name). The value
 * is the one-line justification carried into the Audit_Report row.
 *
 * Adding an entry here moves a literal from "needs-dynamic" to
 * "scale-invariant". The justification MUST cite the reason the value is
 * independent of N (probability, Beta prior, Wilson z, structural cap).
 */
const SCALE_INVARIANT_BY_IDENTIFIER: Record<string, string> = {
  // ── Wilson / Beta-prior / Bayesian (R-CONFIDENCE 1) ──────────────────────
  z: "Wilson z-score for 95% LCB; q=0.95 ⇒ z=1.96 (Brown, Cai, DasGupta 2001).",
  alpha_prior: "Beta(α=1, β=3) prior — fixed by R-CONFIDENCE 1; not N-scaled.",
  beta_prior: "Beta(α=1, β=3) prior — fixed by R-CONFIDENCE 1; not N-scaled.",
  CUSUM_K: "CUSUM reference value k ≈ midpoint of honest/adversarial means (Page 1954).",
  CUSUM_H: "CUSUM alarm threshold h ≈ log(1/α) / KL(μ_a‖μ_h) at α=0.05 (Lorden 1971).",

  // ── TRACE score range constants (R-CONFIDENCE clamp) ─────────────────────
  TRACE_MAX_SCORE: "Score range upper bound; structural enum value, not N-scaled.",
  TRACE_MIN_SCORE: "Score range lower bound; structural enum value, not N-scaled.",

  // ── DEFAULT_PROB baseline (R-CONFIDENCE) ─────────────────────────────────
  defaultProbability: "Documented baseline P(default) for new providers; calibrated to history-penalty cap.",

  // ── PPR honest-seed thresholds (R-SCALE Task 2.3 — design §2.3) ──────────
  PPR_SEED_MIN_TOTAL_JOBS:
    "Per-agent sample-size threshold for Beta-Binomial posterior maturity (Beta(1,3) prior; effective n ≥ 34 needed to leave the prior-dominated regime). Per-agent-history threshold, NOT N-scaled (R-SCALE 5: scale-invariant).",
  PPR_SEED_MAX_FAILURE_RATE:
    "Per-agent failure-rate cutoff calibrated against the Beta(1,3) prior LCB: an honest agent with population p_fail ≈ 0.05 has 95% credible upper bound ≤ ~0.12 at n=30. Per-agent-history threshold, NOT N-scaled (R-SCALE 5: scale-invariant).",

  // ── Causal cascade horizon (R-GRAPH / R-VOLATILITY) ──────────────────────
  d: "Cascade-hop horizon; structural constant (3 hops) chosen to bound DAG traversal independent of N.",

  // ── Common math identities used in formulas ──────────────────────────────
  HISTORY_WINDOW_DEFAULT:
    "Default sliding-window length when adaptive registry is unavailable; bounded by edgeTTLWindowRounds(N) at runtime.",
};

/**
 * Property names whose owner objects are documented as scale-invariant
 * (probabilities, weight tables, half-life ms, percentages).
 *
 * Listed object names map to a justification template applied to every
 * numeric literal whose enclosing property-assignment lives inside the
 * named object.
 */
const SCALE_INVARIANT_BY_OBJECT: Record<string, string> = {
  TRACE_WEIGHTS: "Linear-combination weight; sums with peers to a fixed total independent of N.",
  DEFAULT_PROB_WEIGHTS: "Default-probability weight; calibrated against unit-interval signals, not N.",
  RECENT_FAILURE: "Recent-failure decay parameter expressed in rounds; per-event semantics, not N.",
  RISK_TIERS: "Risk-tier band boundary on the 0–1000 score axis; structural, not N-scaled.",
  SCORE_DELTAS: "Per-event score delta on the 0–1000 axis; structural, not N-scaled.",
  ROUTING_UTILITY: "Per-edge utility weight; effective value re-scaled by computeScaleFactor(N) at consumption.",
  REPEATED_PAIR: "Decay constant (rounds); effective value re-scaled by effectiveDecayConstant(N, …) at consumption.",
  ECONOMIC_VOLUME_WEIGHTING: "Volume-weight share; calibrated against unit-interval signals.",
  TRUST_DECAY: "Half-life in milliseconds; per-edge time semantics, not N.",
  TRUST_GRAPH_VALIDATION: "Graph-validation cap; floor-only after Task 2.3 demotion (consumers call edgeWeightCap(N)).",
  COUNTERPARTY_DIVERSITY: "Diversity floor; floor-only after Task 2.3 demotion (consumers call minEntropyForFullTrust(N)).",
  ADAPTIVE_SCALING: "Adaptive-scaling tuning constant (probability/maturity ratio), independent of N by construction.",
  TEMPORAL_CONFIG: "Temporal-trust threshold; ghost-module-gated by R-GHOST. Per-event, not N.",
  CAUSAL_CONFIG: "Causal-graph threshold; ghost-module-gated by R-GHOST. Per-event, not N.",
};

/**
 * Targeted "needs-dynamic" overrides: identifiers explicitly named in
 * design §2.1 (b) as findings-to-fix. These take precedence over the
 * object-level whitelist below so that broad object grants do not hide
 * the specific properties Task 2.3 is required to rewire.
 *
 * Each entry is an `<identifier>` keyed by source file. The script
 * matches on the surrounding identifier text reported in the finding
 * (a property name or a function-local variable name).
 */
const NEEDS_DYNAMIC_OVERRIDES: Record<string, Record<string, string>> = {
  "src/lib/trace/config.ts": {
    minEntropyForFullTrust:
      "design §2.1 (b): COUNTERPARTY_DIVERSITY.minEntropyForFullTrust = 1.5 — replace with minEntropyForFullTrust(N) (Task 2.3).",
    edgeWeightCap:
      "design §2.1 (b): TRUST_GRAPH_VALIDATION.edgeWeightCap = 5.0 — replace with edgeWeightCap(N) (Task 2.3).",
  },
  "src/lib/trace/adaptiveConfig.ts": {
    entropyConfidenceK:
      "design §2.1 (b): ADAPTIVE_SCALING.entropyConfidenceK = 15 — needs to be expressed as a function of N (Task 2.3).",
    decayMaturityK:
      "ADAPTIVE_SCALING.decayMaturityK = 10 has no closed-form scale justification; rewire to a function of N (Task 2.3).",
  },
  "src/lib/trace/trustGraph.ts": {
    // detectCircularPatternsFromGraph default depth and PPR iteration cap.
    MAX_DEPTH:
      "design §2.1 (b): hardcoded MAX_DEPTH inside detectCircularPatternsFromGraph — replace with trustPropagationDepth(N) (Task 2.3, R-GRAPH 4).",
    MAX_ITER:
      "PPR / propagation iteration caps — replace with pprMaxIter(N) (Task 6.2, R-GRAPH 6).",
    maxDepth:
      "Default-parameter literal for detectCircularPatternsFromGraph — call sites must pass trustPropagationDepth(N) (Task 2.3).",
  },
};

/**
 * Literal values that are universally treated as scale-invariant
 * regardless of context. The key is the JS-toString of the literal.
 * Used as a last-resort fallback so that index/loop/identity literals
 * are not flagged as findings-to-fix.
 */
const UNIVERSAL_INVARIANT_LITERALS: Record<string, string> = {
  "0": "Zero / loop initialiser / additive identity.",
  "1": "Unit / loop step / multiplicative identity.",
  "-1": "Sentinel for missing index / cache-miss flag.",
  "2": "Binary base for log2 / pair / squared exponent.",
  "0.5": "Symmetric midpoint or 50% probability — independent of N.",
  "1.0": "Unit upper bound used for clamping to [0, 1].",
  "0.0": "Lower bound used for clamping to [0, 1].",
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** True if `node` is on the body chain of any function in `names`. */
function isInsideFunctionWithName(node: Node, names: Set<string>): boolean {
  let cursor: Node | undefined = node.getParent();
  while (cursor) {
    if (
      cursor.isKind(SyntaxKind.FunctionDeclaration) ||
      cursor.isKind(SyntaxKind.MethodDeclaration) ||
      cursor.isKind(SyntaxKind.FunctionExpression) ||
      cursor.isKind(SyntaxKind.ArrowFunction)
    ) {
      const name = getEnclosingDeclName(cursor);
      if (name && names.has(name)) return true;
    }
    cursor = cursor.getParent();
  }
  return false;
}

/**
 * Best-effort name for the surrounding declaration / property /
 * variable. Walks ancestors until something nameable is found and
 * returns its identifier text. Falls back to `<anonymous>`.
 */
function findSurroundingIdentifier(node: Node): string {
  let cursor: Node | undefined = node.getParent();
  while (cursor) {
    // Property assignment in an object literal: `{ alphaPrior: 1 }`.
    if (cursor.isKind(SyntaxKind.PropertyAssignment)) {
      const nameNode = cursor.asKindOrThrow(SyntaxKind.PropertyAssignment).getNameNode();
      return nameNode.getText();
    }
    // Shorthand property in an object literal.
    if (cursor.isKind(SyntaxKind.ShorthandPropertyAssignment)) {
      return cursor.asKindOrThrow(SyntaxKind.ShorthandPropertyAssignment).getName();
    }
    // Variable declarator (handles `const X = 5` and `let i = 0`).
    if (cursor.isKind(SyntaxKind.VariableDeclaration)) {
      return cursor.asKindOrThrow(SyntaxKind.VariableDeclaration).getName();
    }
    // Property declaration on a class.
    if (cursor.isKind(SyntaxKind.PropertyDeclaration)) {
      return cursor.asKindOrThrow(SyntaxKind.PropertyDeclaration).getName();
    }
    // Function or method.
    if (
      cursor.isKind(SyntaxKind.FunctionDeclaration) ||
      cursor.isKind(SyntaxKind.MethodDeclaration)
    ) {
      const name = getEnclosingDeclName(cursor);
      if (name) return name;
    }
    // Binary expression with an identifier on the left side.
    if (cursor.isKind(SyntaxKind.BinaryExpression)) {
      const lhs = cursor.asKindOrThrow(SyntaxKind.BinaryExpression).getLeft();
      if (lhs.isKind(SyntaxKind.Identifier)) {
        return lhs.getText();
      }
      if (lhs.isKind(SyntaxKind.PropertyAccessExpression)) {
        return lhs.getText();
      }
    }
    // Default parameter: `function f(x = 1.5)`.
    if (cursor.isKind(SyntaxKind.Parameter)) {
      return cursor.asKindOrThrow(SyntaxKind.Parameter).getName();
    }
    cursor = cursor.getParent();
  }
  return "<anonymous>";
}

function getEnclosingDeclName(node: Node): string | undefined {
  if (node.isKind(SyntaxKind.FunctionDeclaration)) {
    return node.asKindOrThrow(SyntaxKind.FunctionDeclaration).getName();
  }
  if (node.isKind(SyntaxKind.MethodDeclaration)) {
    return node.asKindOrThrow(SyntaxKind.MethodDeclaration).getName();
  }
  // Arrow / function-expression assigned to a variable: walk up one level.
  const parent = node.getParent();
  if (parent && parent.isKind(SyntaxKind.VariableDeclaration)) {
    return parent.asKindOrThrow(SyntaxKind.VariableDeclaration).getName();
  }
  if (parent && parent.isKind(SyntaxKind.PropertyAssignment)) {
    return parent.asKindOrThrow(SyntaxKind.PropertyAssignment).getNameNode().getText();
  }
  return undefined;
}

/**
 * Walk ancestors and report the name of the nearest enclosing
 * `as const` object literal that is bound to a top-level variable.
 * Used to detect placement inside `TRACE_WEIGHTS = { … } as const`.
 */
function findEnclosingObjectName(node: Node): string | undefined {
  let cursor: Node | undefined = node.getParent();
  while (cursor) {
    if (cursor.isKind(SyntaxKind.ObjectLiteralExpression)) {
      const objParent = cursor.getParent();
      if (!objParent) {
        cursor = cursor.getParent();
        continue;
      }
      // const FOO = { … } as const  ─► VariableDeclaration → ObjectLiteralExpression
      if (objParent.isKind(SyntaxKind.VariableDeclaration)) {
        return objParent.asKindOrThrow(SyntaxKind.VariableDeclaration).getName();
      }
      // const FOO = { … } as const  with the `as` wrapper
      if (objParent.isKind(SyntaxKind.AsExpression)) {
        const asParent = objParent.getParent();
        if (asParent && asParent.isKind(SyntaxKind.VariableDeclaration)) {
          return asParent.asKindOrThrow(SyntaxKind.VariableDeclaration).getName();
        }
      }
    }
    cursor = cursor.getParent();
  }
  return undefined;
}

function literalValue(lit: NumericLiteral): number {
  // ts-morph's getLiteralValue already returns the numeric value; fall
  // back to parseFloat in case the helper is not available for the
  // particular ts-morph version.
  const direct = (lit as unknown as { getLiteralValue?: () => number }).getLiteralValue?.();
  if (typeof direct === "number" && Number.isFinite(direct)) return direct;
  return parseFloat(lit.getText());
}

function isUnaryNegated(lit: NumericLiteral): boolean {
  const parent = lit.getParent();
  if (!parent) return false;
  if (!parent.isKind(SyntaxKind.PrefixUnaryExpression)) return false;
  return parent.getText().startsWith("-");
}

// ─── Classification ──────────────────────────────────────────────────────────

interface ClassificationResult {
  classification: Classification;
  formulaOrJustification: string;
}

function classify(
  fileRel: string,
  identifier: string,
  enclosingObject: string | undefined,
  literal: number,
  literalText: string,
  node: NumericLiteral,
): ClassificationResult {
  // Targeted needs-dynamic override (design §2.1 (b) examples) — runs
  // before the broader scale-invariant whitelists so that specific
  // properties named as findings-to-fix surface even when their owner
  // object is otherwise scale-invariant.
  const fileOverrides = NEEDS_DYNAMIC_OVERRIDES[fileRel];
  if (fileOverrides && fileOverrides[identifier]) {
    return {
      classification: "needs-dynamic",
      formulaOrJustification: fileOverrides[identifier],
    };
  }

  // (a) — inside a dynamic-formula function in adaptiveConfig.ts.
  if (
    fileRel.endsWith("adaptiveConfig.ts") &&
    isInsideFunctionWithName(node, ADAPTIVE_DYNAMIC_FUNCTIONS)
  ) {
    return {
      classification: "dynamic-via-adaptiveConfig",
      formulaOrJustification:
        `Parameter of a dynamic-formula function in adaptiveConfig.ts; consumed via runtime call with N (R-SCALE 2).`,
    };
  }

  // (c.1) — identifier-keyed scale-invariant table.
  if (SCALE_INVARIANT_BY_IDENTIFIER[identifier]) {
    return {
      classification: "scale-invariant",
      formulaOrJustification: SCALE_INVARIANT_BY_IDENTIFIER[identifier],
    };
  }

  // (c.2) — enclosing object is documented as scale-invariant.
  if (enclosingObject && SCALE_INVARIANT_BY_OBJECT[enclosingObject]) {
    return {
      classification: "scale-invariant",
      formulaOrJustification: `${enclosingObject}: ${SCALE_INVARIANT_BY_OBJECT[enclosingObject]}`,
    };
  }

  // (c.3) — universal-identity literals (0, 1, 0.5, …).
  const key = isUnaryNegated(node) ? `-${literalText}` : literalText;
  if (UNIVERSAL_INVARIANT_LITERALS[key]) {
    return {
      classification: "scale-invariant",
      formulaOrJustification: UNIVERSAL_INVARIANT_LITERALS[key],
    };
  }
  // Non-literal-text canonical form (e.g. 1.0 vs 1).
  const numKey = String(isUnaryNegated(node) ? -literal : literal);
  if (UNIVERSAL_INVARIANT_LITERALS[numKey]) {
    return {
      classification: "scale-invariant",
      formulaOrJustification: UNIVERSAL_INVARIANT_LITERALS[numKey],
    };
  }

  // (b) — falls through. Finding-to-fix.
  return {
    classification: "needs-dynamic",
    formulaOrJustification:
      `No closed-form scale justification. Either rewire to adaptiveConfig.ts (Task 2.3) or add a justification entry to listScoringConstants.ts.`,
  };
}

// ─── No-duplication guard (Property P1) ──────────────────────────────────────

function topLevelObjectKeys(sf: SourceFile): Set<string> {
  const out = new Set<string>();
  // Top-level `export const X = { … } as const` only — these are the keys
  // R-SCALE 6 forbids from being shadowed across files.
  for (const v of sf.getVariableDeclarations()) {
    const init = v.getInitializer();
    if (!init) continue;
    let obj: Node | undefined = init;
    if (obj.isKind(SyntaxKind.AsExpression)) {
      obj = obj.asKindOrThrow(SyntaxKind.AsExpression).getExpression();
    }
    if (!obj || !obj.isKind(SyntaxKind.ObjectLiteralExpression)) continue;
    out.add(v.getName());
  }
  return out;
}

function checkDuplicateKeys(project: Project): ConstantFinding[] {
  const findings: ConstantFinding[] = [];
  const configFile = project.getSourceFile(
    path.join(REPO_ROOT, "src/lib/trace/config.ts"),
  );
  const adaptiveFile = project.getSourceFile(
    path.join(REPO_ROOT, "src/lib/trace/adaptiveConfig.ts"),
  );
  if (!configFile || !adaptiveFile) return findings;
  const configKeys = topLevelObjectKeys(configFile);
  const adaptiveKeys = topLevelObjectKeys(adaptiveFile);
  for (const key of configKeys) {
    if (adaptiveKeys.has(key)) {
      findings.push({
        file: "src/lib/trace/{config,adaptiveConfig}.ts",
        line: 0,
        identifier: key,
        literal: NaN,
        classification: "needs-dynamic",
        formulaOrJustification:
          `Property 1 (P1) violation: '${key}' is exported as a top-level constant from both config.ts and adaptiveConfig.ts. R-SCALE 6 requires the older static copy to be deleted.`,
      });
    }
  }
  return findings;
}

// ─── Main walk ───────────────────────────────────────────────────────────────

function collectFindings(): ConstantFinding[] {
  const project = new Project({
    tsConfigFilePath: path.join(REPO_ROOT, "tsconfig.json"),
    skipAddingFilesFromTsConfig: true,
  });
  for (const rel of TARGET_FILES) {
    project.addSourceFileAtPath(path.join(REPO_ROOT, rel));
  }

  const findings: ConstantFinding[] = [];

  for (const rel of TARGET_FILES) {
    const sf = project.getSourceFile(path.join(REPO_ROOT, rel));
    if (!sf) {
      throw new Error(`Source file not loaded by ts-morph: ${rel}`);
    }
    const literals = sf.getDescendantsOfKind(SyntaxKind.NumericLiteral);
    for (const lit of literals) {
      // Skip the discriminant literals inside imported ranges; ts-morph
      // already excludes `BigIntLiteral` so every NumericLiteral here is
      // a finite number.
      const value = literalValue(lit);
      const text = lit.getText();
      const line = lit.getStartLineNumber();
      const identifier = findSurroundingIdentifier(lit);
      const enclosingObject = findEnclosingObjectName(lit);
      const cls = classify(rel, identifier, enclosingObject, value, text, lit);
      findings.push({
        file: rel.replace(/\\/g, "/"),
        line,
        identifier,
        literal: isUnaryNegated(lit) ? -value : value,
        classification: cls.classification,
        formulaOrJustification: cls.formulaOrJustification,
      });
    }
  }

  // Property P1: dedup-key guard appended at the end so the rendering
  // step can group "needs-dynamic" findings together.
  findings.push(...checkDuplicateKeys(project));

  // Stable order: file → line → literal text. Aids `git diff` readability
  // when the script is re-run.
  findings.sort((a, b) => {
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    if (a.line !== b.line) return a.line - b.line;
    return a.identifier.localeCompare(b.identifier);
  });

  return findings;
}

function summarise(findings: ConstantFinding[]): {
  total: number;
  byClassification: Record<Classification, number>;
} {
  const byClassification: Record<Classification, number> = {
    "dynamic-via-adaptiveConfig": 0,
    "needs-dynamic": 0,
    "scale-invariant": 0,
  };
  for (const f of findings) byClassification[f.classification]++;
  return { total: findings.length, byClassification };
}

function main(): void {
  const findings = collectFindings();
  const summary = summarise(findings);

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(findings, null, 2) + "\n", "utf-8");

  // Console summary so the script can be invoked from CI.
  // eslint-disable-next-line no-console
  console.log(
    `audit-constants.json written: ${summary.total} literals total — ` +
      `dynamic=${summary.byClassification["dynamic-via-adaptiveConfig"]}, ` +
      `scale-invariant=${summary.byClassification["scale-invariant"]}, ` +
      `needs-dynamic=${summary.byClassification["needs-dynamic"]} ` +
      `(file: ${path.relative(REPO_ROOT, OUTPUT_FILE)})`,
  );
}

main();
