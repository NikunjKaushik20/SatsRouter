#!/usr/bin/env bash
# Static analysis — scoring code free of attack identifiers.
#
# Spec: trace-adversarial-coevolution / design.md §12.1, Property P16.
# Wraps under: assertScoringCodeAttackIdentityClean (assertions.ts).
#
# Contract: every file under src/lib/trace/ EXCEPT src/lib/trace/attacks/
# and any __tests__/ subtree must contain ZERO mentions of the attack
# identifiers below. Any match means TRACE has acquired knowledge of the
# attack identity, violating R-INTEGRITY 1 and R-INTEGRITY 4.
#
# Exit codes:
#   0  no matches  (PASS — scoring/routing code is integrity-clean)
#   1  matches found  (FAIL — listed lines printed to stdout)
#   2  ripgrep missing or invocation error
#
# Invoked from CI hook (every commit) and from spec-close gate.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if ! command -v rg >/dev/null 2>&1; then
  echo "[grepIntegrity] ripgrep (rg) is required but not installed." >&2
  echo "  Install via: choco install ripgrep    (Windows)" >&2
  echo "               brew install ripgrep     (macOS)" >&2
  echo "               apt install ripgrep      (Debian/Ubuntu)" >&2
  exit 2
fi

PATTERN='\b(strategicDefault|sybilCluster|collusionRing|economicWhitewashing|strategic-default|sybil-cluster|collusion-ring|economic-whitewashing|adaptive-collusion-market|game-theoretic-adversary|adaptive-sybil-swarm)\b'

# Run rg against the trace tree, excluding attacks/ and any test files.
# `rg --glob` accepts gitignore-style negative patterns.
# Exit code mapping:
#   rg → 0 (matches found)   we want → 1 (FAIL)
#   rg → 1 (no matches)      we want → 0 (PASS)
#   rg → 2 (error)           we want → 2 (ERROR)
set +e
matches=$(rg \
  --glob 'src/lib/trace/**/*.ts' \
  --glob '!src/lib/trace/attacks/**' \
  --glob '!**/__tests__/**' \
  --glob '!**/*.test.ts' \
  --glob '!**/*.spec.ts' \
  --line-number \
  --no-heading \
  -e "$PATTERN" \
  "$ROOT" 2>/dev/null)
rg_status=$?
set -e

case "$rg_status" in
  0)
    # Matches found — print and fail.
    echo "[grepIntegrity] FAIL — attack-identifier literals in scoring/routing:"
    echo "$matches"
    exit 1
    ;;
  1)
    # No matches — pass.
    echo "[grepIntegrity] OK — scoring/routing code is integrity-clean."
    exit 0
    ;;
  *)
    echo "[grepIntegrity] ripgrep error (status=$rg_status)" >&2
    exit 2
    ;;
esac
