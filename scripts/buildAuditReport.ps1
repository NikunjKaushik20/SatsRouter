# Build TRACE_V2.NEXT_IMPROVEMENTS.md from audit-report-draft.md
$header = @"
# TRACE V2.NEXT: Adversarial Co-evolution Audit Report

**Spec:** ``trace-adversarial-coevolution``
**Audited TRACE version:** V2.NEXT (version label set at merge time per R-REPORT 4)
**Date:** TBD at merge time

---

> This is the audit report for the ``trace-adversarial-coevolution`` spec.
> It documents per-requirement inspection findings, modification deltas,
> generalisability claims, and verification cell citations produced by the
> audit-and-strengthening cycle defined in ``requirements.md`` and ``design.md``.
> Each section follows the per-change entry template in design section D.7.
>
> **Version policy (R-REPORT 4):** The version label is whatever the next
> minor increment is at merge time. This document uses "V2.NEXT" as a
> placeholder and MUST NOT hardcode a version number selected before audit
> completion.

---

## Table of Contents

- [R-CONFIDENCE — Evidence-weighted confidence calibration](#r-confidence--evidence-weighted-confidence-calibration)
  - [Cold-start bonus audit](#cold-start-bonus-audit)
- [R-GRAPH 5 — Edge accumulator decay rules](#r-graph-5--edge-accumulator-decay-rules)
- [R-ATTACK-STRATEGIC — Strategic-default realism](#r-attack-strategic--strategic-default-realism)
- [R-ATTACK-WHITEWASH 1, R-ATTACK-FATAL — Identity-reset payload lock](#r-attack-whitewash-1-r-attack-fatal--identity-reset-payload-lock)
- [R-ATTACK-BUDGET 1-3 — Graph-budget scaling and rotation (Task 10.4)](#r-attack-budget-13--graph-budget-scaling-and-rotation-task-104)
- [R-ATTACK-WHITEWASH 5 — Volume-target multiplier externalisation](#r-attack-whitewash-5--volume-target-multiplier-externalisation)

---

"@

# Read the draft content, skip the first 13 lines (the old header/preamble)
$draftPath = "d:\sats_router\.kiro\specs\trace-adversarial-coevolution\audit-report-draft.md"
$draftLines = Get-Content $draftPath
$body = ($draftLines | Select-Object -Skip 13) -join "`n"

$output = $header + "`n" + $body
$outputPath = "d:\sats_router\TRACE_V2.NEXT_IMPROVEMENTS.md"
[System.IO.File]::WriteAllText($outputPath, $output, [System.Text.Encoding]::UTF8)

Write-Host "Created $outputPath"
Write-Host "Total lines: $(($output -split "`n").Count)"
