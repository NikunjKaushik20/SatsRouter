$lines = Get-Content trace_ablation_N1000_5seeds.jsonl
Write-Host "Total lines: $($lines.Count)"
$errors = $lines | Where-Object { $_ -match '"error":true' }
Write-Host "Error rows: $($errors.Count)"

$records = $lines | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { -not $_.error }

$presets = "full","no-ppr","no-bayes","no-entropy","no-cusum","no-bandit","no-graph","lite"
$attacks = "strategic-default","collusion-ring","sybil-cluster","game-theoretic-adversary"

Write-Host ""
Write-Host "=== Fraud means (sats lost) by ablation x attack (n=5 seeds) ==="
$header = "preset".PadRight(13)
foreach ($a in $attacks) { $header += $a.PadRight(28) }
Write-Host $header

foreach ($preset in $presets) {
    $row = $preset.PadRight(13)
    foreach ($att in $attacks) {
        $cells = $records | Where-Object { $_.ablationPreset -eq $preset -and $_.attack -eq $att }
        if ($cells.Count -gt 0) {
            $mean = ($cells | Measure-Object -Property fraudExposure -Average).Average
            $count = $cells.Count
            $cellStr = ("{0,7:N1} (n={1})" -f [double]$mean, $count)
            $row += $cellStr.PadRight(28)
        } else {
            $row += "PENDING".PadRight(28)
        }
    }
    Write-Host $row
}

Write-Host ""
Write-Host "=== MR means (%) by ablation x attack (n=5 seeds) ==="
Write-Host $header

foreach ($preset in $presets) {
    $row = $preset.PadRight(13)
    foreach ($att in $attacks) {
        $cells = $records | Where-Object { $_.ablationPreset -eq $preset -and $_.attack -eq $att }
        if ($cells.Count -gt 0) {
            $mean = ($cells | Measure-Object -Property maliciousRoutingRate -Average).Average
            $count = $cells.Count
            $cellStr = ("{0,7:N1} (n={1})" -f [double]$mean, $count)
            $row += $cellStr.PadRight(28)
        } else {
            $row += "PENDING".PadRight(28)
        }
    }
    Write-Host $row
}

Write-Host ""
Write-Host "=== Per-cell stdev/range for fraud (n=5 seeds) ==="
foreach ($preset in $presets) {
    foreach ($att in $attacks) {
        $cells = $records | Where-Object { $_.ablationPreset -eq $preset -and $_.attack -eq $att }
        if ($cells.Count -gt 0) {
            $stats = $cells | Measure-Object -Property fraudExposure -Average -Minimum -Maximum -StandardDeviation
            Write-Host ("{0,-13}{1,-28} mean={2,5:N1}  sd={3,5:N1}  min={4,4}  max={5,4}  n={6}" -f $preset, $att, [double]$stats.Average, [double]$stats.StandardDeviation, $stats.Minimum, $stats.Maximum, $stats.Count)
        }
    }
}
