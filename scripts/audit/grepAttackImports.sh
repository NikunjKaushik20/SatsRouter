#!/usr/bin/env bash
# Static analysis — attack code free of TRACE-internal imports.
#
# Spec: trace-adversarial-coevolution / design.md §12.2, Property P15.
# Wraps under: assertAttackImportIntegrity (assertions.ts).
#
# Contract: no file under src/lib/trace/attacks/ may import from
#   - traceScore
#   - traceRouter
#   - trustGraph
#   - causalGraph
#   - temporalTrust
#
# Allowed imports (per design §12.2): prisma, experiments/,
# attacks/_adversaryBase.ts, and config types defined OUTSIDE the
# scoring pipeline. The grep targets only the five forbidden module
# basenames so allowed paths pass through silently.
#
# A match means an attack module is reading TRACE-internal state — a
# direct violation of R-ATTACK-ADAPT 4 and R-INTEGRITY 1.
#
# Exit codes:
#   0  no matches  (PASS)
#   1  matches found  (FAIL — listed lines printed)
#   2  ripgrep missing or invocation error

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if ! command -v rg >/dev/null 2>&1; then
  echo "[grepAttackImports] ripgrep (rg) is required but not installed." >&2
  exit 2
fi

# Match `import ... from "[any-prefix/]traceScore"` and four others.
# Quote-style is either single or double; basename match anchors at a
# path boundary so an attack file named `traceScoreShim.ts` still
# triggers when imported.
PATTERN='^import .*\bfrom ["'\''](.*\/(traceScore|traceRouter|trustGraph|causalGraph|temporalTrust))["'\'']'

set +e
matches=$(rg \
  --glob 'src/lib/trace/attacks/**/*.ts' \
  --line-number \
  --no-heading \
  -e "$PATTERN" \
  "$ROOT" 2>/dev/null)
rg_status=$?
set -e

case "$rg_status" in
  0)
    echo "[grepAttackImports] FAIL — forbidden TRACE imports in attack modules:"
    echo "$matches"
    exit 1
    ;;
  1)
    echo "[grepAttackImports] OK — attack modules have no TRACE-internal imports."
    exit 0
    ;;
  *)
    echo "[grepAttackImports] ripgrep error (status=$rg_status)" >&2
    exit 2
    ;;
esac
