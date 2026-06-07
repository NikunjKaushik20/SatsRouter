$path = Join-Path $PSScriptRoot '..\abstract_results_N5000_1seed.jsonl'
Get-Content $path | ForEach-Object {
    $j = $_ | ConvertFrom-Json
    Write-Output ("  " + $j.policy + " x " + $j.attack + " | fraud=" + $j.fraudExposure + " MR=" + ([math]::Round($j.maliciousRoutingRate, 1)) + "%")
}
