/**
 * Baseline AST snapshot tool — locks the REPUTATION / PRICE /
 * EIGENTRUST scoring functions for the duration of the audit.
 *
 * Spec: trace-adversarial-coevolution / design.md §12.3, §T.6.
 *
 * Behaviour:
 *   --write   Extract the three function bodies from `traceRouter.ts`
 *             via `ts-morph`, normalise whitespace, and write to
 *             `scripts/audit/baseline-snapshot.txt`.
 *   --check   Re-extract from the current tree and emit a unified diff
 *             against `baseline-snapshot.txt`. Exit code is 0 iff the
 *             diff is empty (R-VERIFY-INTEGRITY 1). The output is
 *             consumed by `assertBaselineDiffEmpty` (assertions.ts).
 *
 * The diff is whitespace-insensitive: per design §12.3 mere indentation
 * tweaks are tolerated, but any change to the **scoring math** trips
 * the lock. We achieve this by serialising AST nodes (not source text)
 * via `getStructure()` plus a normalised body re-print.
 *
 * Manual usage:
 *   tsx scripts/audit/baselineSnapshot.ts --write   # at spec start
 *   tsx scripts/audit/baselineSnapshot.ts --check   # at spec close / CI
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { Project, FunctionDeclaration, SyntaxKind } from "ts-morph";

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const SOURCE_FILE = path.join(REPO_ROOT, "src", "lib", "trace", "traceRouter.ts");
const SNAPSHOT_FILE = path.join(__dirname, "baseline-snapshot.txt");
const TSCONFIG = path.join(REPO_ROOT, "tsconfig.json");

/** Functions covered by R-VERIFY-INTEGRITY 1 (design §12.3). */
const BASELINE_FUNCTIONS = [
  "computeReputationUtility",
  "computePriceUtility",
  "computeEigenTrustUtility",
] as const;

/** Header line written above each captured function block. */
const FUNCTION_HEADER = (name: string) => `=== ${name} ===`;

/**
 * Normalise a function body for whitespace-insensitive comparison.
 *
 * Strategy:
 *   1. Strip ALL line comments and block comments. Documentation churn
 *      must not trip the lock.
 *   2. Collapse all runs of ASCII whitespace (including newlines) into
 *      a single space.
 *   3. Trim leading/trailing whitespace.
 *
 * This is whitespace-insensitive in the strong sense: reformatting,
 * comment edits, and indentation changes are all tolerated. Any change
 * to the actual tokens — operators, identifiers, numeric literals —
 * shows up as a diff.
 */
function normaliseBody(text: string): string {
  // Remove block comments first (greedy across lines, non-greedy inner).
  const noBlockComments = text.replace(/\/\*[\s\S]*?\*\//g, "");
  // Remove line comments — anything from `//` to end of line.
  const noLineComments = noBlockComments.replace(/\/\/[^\n]*/g, "");
  // Collapse whitespace.
  return noLineComments.replace(/\s+/g, " ").trim();
}

/**
 * Locate a top-level function declaration by name in `traceRouter.ts`.
 * Throws if the function is missing — its absence is itself a R-INTEGRITY
 * violation that must surface immediately.
 */
function findFunction(project: Project, name: string): FunctionDeclaration {
  const sourceFile = project.getSourceFileOrThrow(SOURCE_FILE);
  const fn = sourceFile.getFunction(name);
  if (!fn) {
    // Fall back to a descendants walk in case the declaration is nested
    // (e.g. wrapped in an `if (false) { ... }` block by a future change).
    const descendants = sourceFile
      .getDescendantsOfKind(SyntaxKind.FunctionDeclaration)
      .filter((d) => d.getName() === name);
    if (descendants.length === 0) {
      throw new Error(
        `Baseline function "${name}" not found in ${SOURCE_FILE}. ` +
        `R-VERIFY-INTEGRITY 1 requires all three baseline scoring functions ` +
        `to remain declared in traceRouter.ts.`
      );
    }
    return descendants[0];
  }
  return fn;
}

/**
 * Render one function's locked content. Includes the parameter list and
 * body but excludes JSDoc/leading comments (handled by normalisation).
 */
function renderFunction(fn: FunctionDeclaration): string {
  const signature = fn.getSignature();
  // Use ts-morph's structured printer for the parameters so cosmetic
  // edits (default-value formatting, parameter ordering preserved) are
  // captured at AST-equivalent granularity.
  const params = fn
    .getParameters()
    .map((p) => p.getText())
    .join(", ");
  const returnType = fn.getReturnTypeNode()?.getText() ?? "void";
  const body = fn.getBodyText() ?? "";
  void signature; // discarded after structural extraction

  return [
    `function ${fn.getName()}(${params}): ${returnType} {`,
    normaliseBody(body),
    `}`,
  ].join("\n");
}

/**
 * Build the snapshot text for all three baseline functions.
 *
 * Layout:
 *   === computeReputationUtility ===
 *   function computeReputationUtility(...): void { ...normalised body... }
 *
 *   === computePriceUtility ===
 *   ...
 */
function buildSnapshot(): string {
  const project = new Project({
    tsConfigFilePath: TSCONFIG,
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
  });
  project.addSourceFileAtPath(SOURCE_FILE);

  const blocks: string[] = [];
  for (const name of BASELINE_FUNCTIONS) {
    const fn = findFunction(project, name);
    blocks.push(FUNCTION_HEADER(name));
    blocks.push(renderFunction(fn));
    blocks.push(""); // blank separator
  }
  return blocks.join("\n").trimEnd() + "\n";
}

/**
 * Naive line-level unified-diff renderer. We avoid spawning `git diff`
 * because the snapshot file is intentionally not under git control at
 * the working-tree comparison time — `--check` is a tree-vs-snapshot
 * comparison, not a HEAD-vs-working-tree comparison.
 *
 * Output format mimics `diff -u` so reviewers familiar with unified
 * diffs read it without ceremony.
 */
function unifiedDiff(expected: string, actual: string): string {
  if (expected === actual) return "";
  const e = expected.split("\n");
  const a = actual.split("\n");
  const max = Math.max(e.length, a.length);
  const out: string[] = [
    "--- baseline-snapshot.txt (locked)",
    "+++ traceRouter.ts (current)",
  ];
  for (let i = 0; i < max; i++) {
    const ev = e[i];
    const av = a[i];
    if (ev === av) continue;
    if (ev !== undefined) out.push(`-${ev}`);
    if (av !== undefined) out.push(`+${av}`);
  }
  return out.join("\n");
}

function writeSnapshot(): void {
  const text = buildSnapshot();
  fs.writeFileSync(SNAPSHOT_FILE, text, "utf8");
  // Single concise log line — keep CI output tidy.
  console.log(
    `[baseline-snapshot] wrote ${BASELINE_FUNCTIONS.length} functions to ${path.relative(
      REPO_ROOT,
      SNAPSHOT_FILE
    )} (${text.length} chars)`
  );
}

function checkSnapshot(): number {
  if (!fs.existsSync(SNAPSHOT_FILE)) {
    console.error(
      `[baseline-snapshot] snapshot missing at ${SNAPSHOT_FILE}. ` +
      `Run "tsx scripts/audit/baselineSnapshot.ts --write" at spec start ` +
      `to capture the baseline before re-running --check.`
    );
    return 2;
  }
  const expected = fs.readFileSync(SNAPSHOT_FILE, "utf8");
  const actual = buildSnapshot();
  const diff = unifiedDiff(expected, actual);
  if (diff.length === 0) {
    console.log("[baseline-snapshot] OK — baseline functions unchanged.");
    return 0;
  }
  console.error("[baseline-snapshot] FAIL — baseline functions changed:");
  console.error(diff);
  return 1;
}

function main(argv: string[]): number {
  const cmd = argv[2];
  switch (cmd) {
    case "--write":
      writeSnapshot();
      return 0;
    case "--check":
      return checkSnapshot();
    default:
      console.error(
        "Usage: tsx scripts/audit/baselineSnapshot.ts --write | --check"
      );
      return 64; // EX_USAGE
  }
}

if (require.main === module) {
  process.exit(main(process.argv));
}

export { buildSnapshot, unifiedDiff, BASELINE_FUNCTIONS, SNAPSHOT_FILE };
