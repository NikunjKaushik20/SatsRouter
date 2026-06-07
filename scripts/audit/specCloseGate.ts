/**
 * Spec-close integrity gate.
 *
 * Spec: trace-adversarial-coevolution / design.md §10.7, §12.3, §T.6.
 *
 * Single entry-point that wires the three R-VERIFY-INTEGRITY contracts
 * together so the Smoke runner (Task 14), the Full-matrix runner (Task
 * 15), and any CI hook all use identical pass/fail semantics.
 *
 * Three checks, run in order:
 *
 *   1. Baseline AST diff (`assertBaselineDiffEmpty`) — REPUTATION /
 *      PRICE / EIGENTRUST scoring functions must be byte-equal
 *      to `baseline-snapshot.txt` after whitespace/comment normalisation.
 *      (R-VERIFY-INTEGRITY 1, design §12.3.)
 *
 *   2. Scoring-code attack-identity grep
 *      (`assertScoringCodeAttackIdentityClean`) — zero matches of
 *      attack identifiers in `src/lib/trace/` outside `attacks/` and
 *      `__tests__/`. (Property P16, R-INTEGRITY 1/4, design §12.1.)
 *
 *   3. Attack-import grep (`assertAttackImportIntegrity`) — zero
 *      TRACE-internal imports under `src/lib/trace/attacks/`.
 *      (Property P15, R-ATTACK-ADAPT 4, design §12.2.)
 *
 * Manual usage:
 *   tsx scripts/audit/specCloseGate.ts          # all three checks
 *   tsx scripts/audit/specCloseGate.ts --ast    # AST diff only
 *   tsx scripts/audit/specCloseGate.ts --grep   # both grep checks only
 *
 * Library usage (from Task 14 / Task 15 runners):
 *   import { runSpecCloseGate } from "./scripts/audit/specCloseGate";
 *   const result = runSpecCloseGate({ ctx: "smoke seed=42" });
 *   if (!result.ok) throw new Error(result.summary);
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import {
  assertBaselineDiffEmpty,
  assertScoringCodeAttackIdentityClean,
  assertAttackImportIntegrity,
} from "./assertions";
import { buildSnapshot, unifiedDiff, SNAPSHOT_FILE } from "./baselineSnapshot";

const REPO_ROOT = path.resolve(__dirname, "..", "..");
// Pass scripts to bash by repo-relative POSIX path. On Windows, WSL
// bash mangles backslashed absolute paths but happily resolves
// repo-relative paths under `cwd`. POSIX shells handle either form.
const GREP_INTEGRITY = "scripts/audit/grepIntegrity.sh";
const GREP_ATTACK_IMPORTS = "scripts/audit/grepAttackImports.sh";

export interface GateOptions {
  /** Free-text label included in any thrown assertion message. */
  ctx?: string;
  /** When true, only the AST diff runs (used by `--ast`). */
  astOnly?: boolean;
  /** When true, only the two grep checks run (used by `--grep`). */
  grepOnly?: boolean;
}

export interface GateResult {
  ok: boolean;
  ast: { ran: boolean; passed: boolean; message?: string };
  grepIntegrity: { ran: boolean; passed: boolean; message?: string };
  grepAttackImports: { ran: boolean; passed: boolean; message?: string };
  summary: string;
}

/**
 * Run a shell script via bash. Returns its stdout/stderr and exit code.
 * The grep scripts use exit code 1 for "match found" and exit code 2
 * for "ripgrep missing" — the runner distinguishes these so a missing
 * `rg` is surfaced as a setup error rather than a contract violation.
 */
function runShell(script: string): { code: number; stdout: string; stderr: string } {
  const proc = spawnSync("bash", [script], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    // Buffer up to ~2 MiB; grep output should never approach this.
    maxBuffer: 2 * 1024 * 1024,
  });
  if (proc.error) {
    return {
      code: 127,
      stdout: "",
      stderr: `failed to spawn bash: ${proc.error.message}`,
    };
  }
  return {
    code: proc.status ?? -1,
    stdout: proc.stdout ?? "",
    stderr: proc.stderr ?? "",
  };
}

/**
 * Convert grep-script stdout into the line list expected by the
 * assertion helpers. The shell scripts prefix output with a status
 * banner (e.g. `[grepIntegrity] FAIL — ...`) when matches are found;
 * we strip those banner lines so the assertion sees only file:line
 * matches.
 */
function parseGrepLines(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .filter((l) => !l.startsWith("[grep"));
}

function checkAstDiff(ctx: string): GateResult["ast"] {
  if (!fs.existsSync(SNAPSHOT_FILE)) {
    return {
      ran: true,
      passed: false,
      message:
        `${ctx}: baseline snapshot missing at ${SNAPSHOT_FILE}. Run ` +
        `"tsx scripts/audit/baselineSnapshot.ts --write" at spec start.`,
    };
  }
  const expected = fs.readFileSync(SNAPSHOT_FILE, "utf8");
  const actual = buildSnapshot();
  const diff = unifiedDiff(expected, actual);
  try {
    assertBaselineDiffEmpty(diff, `${ctx}/baseline-ast`);
    return { ran: true, passed: true };
  } catch (err) {
    return {
      ran: true,
      passed: false,
      message: (err as Error).message,
    };
  }
}

function checkGrepIntegrity(ctx: string): GateResult["grepIntegrity"] {
  const r = runShell(GREP_INTEGRITY);
  if (r.code === 2 || r.code === 127) {
    // Setup error (missing rg / missing bash) — bubble up unchanged.
    return {
      ran: false,
      passed: false,
      message: `${ctx}: grepIntegrity.sh setup error (code=${r.code}): ${r.stderr.trim() || r.stdout.trim()}`,
    };
  }
  const matches = parseGrepLines(r.stdout);
  try {
    assertScoringCodeAttackIdentityClean(matches, `${ctx}/grep-integrity`);
    return { ran: true, passed: true };
  } catch (err) {
    return { ran: true, passed: false, message: (err as Error).message };
  }
}

function checkGrepAttackImports(ctx: string): GateResult["grepAttackImports"] {
  const r = runShell(GREP_ATTACK_IMPORTS);
  if (r.code === 2 || r.code === 127) {
    return {
      ran: false,
      passed: false,
      message: `${ctx}: grepAttackImports.sh setup error (code=${r.code}): ${r.stderr.trim() || r.stdout.trim()}`,
    };
  }
  const matches = parseGrepLines(r.stdout);
  try {
    assertAttackImportIntegrity(matches, `${ctx}/grep-attack-imports`);
    return { ran: true, passed: true };
  } catch (err) {
    return { ran: true, passed: false, message: (err as Error).message };
  }
}

export function runSpecCloseGate(opts: GateOptions = {}): GateResult {
  const ctx = opts.ctx ?? "spec-close";
  const astOnly = opts.astOnly === true;
  const grepOnly = opts.grepOnly === true;

  const ast: GateResult["ast"] = grepOnly
    ? { ran: false, passed: true }
    : checkAstDiff(ctx);
  const grepIntegrity: GateResult["grepIntegrity"] = astOnly
    ? { ran: false, passed: true }
    : checkGrepIntegrity(ctx);
  const grepAttackImports: GateResult["grepAttackImports"] = astOnly
    ? { ran: false, passed: true }
    : checkGrepAttackImports(ctx);

  const checksRan = [ast, grepIntegrity, grepAttackImports].filter((c) => c.ran);
  const failed = checksRan.filter((c) => !c.passed);
  const ok = failed.length === 0 && checksRan.length > 0;

  const lines: string[] = [];
  lines.push(`spec-close-gate (${ctx}):`);
  lines.push(`  AST diff:           ${ast.ran ? (ast.passed ? "OK" : "FAIL") : "skipped"}`);
  if (ast.message) lines.push(`    ${ast.message}`);
  lines.push(`  grepIntegrity:      ${grepIntegrity.ran ? (grepIntegrity.passed ? "OK" : "FAIL") : "skipped"}`);
  if (grepIntegrity.message) lines.push(`    ${grepIntegrity.message}`);
  lines.push(`  grepAttackImports:  ${grepAttackImports.ran ? (grepAttackImports.passed ? "OK" : "FAIL") : "skipped"}`);
  if (grepAttackImports.message) lines.push(`    ${grepAttackImports.message}`);

  return { ok, ast, grepIntegrity, grepAttackImports, summary: lines.join("\n") };
}

function main(argv: string[]): number {
  const flag = argv[2];
  const opts: GateOptions = { ctx: "cli" };
  if (flag === "--ast") opts.astOnly = true;
  else if (flag === "--grep") opts.grepOnly = true;
  else if (flag !== undefined && flag !== "--all") {
    console.error("Usage: tsx scripts/audit/specCloseGate.ts [--ast | --grep | --all]");
    return 64;
  }
  const result = runSpecCloseGate(opts);
  console.log(result.summary);
  return result.ok ? 0 : 1;
}

if (require.main === module) {
  process.exit(main(process.argv));
}
