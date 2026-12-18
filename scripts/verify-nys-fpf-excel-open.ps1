# scripts/verify-nys-fpf-excel-open.ps1
#
# Excel receipt for NYS CLEP PR 4 (Michael 2026-12-18, Q78 = 1): opens a filled New York Facility Personnel Form, as the app
# downloads it (scripts/verify-nys-fpf-ui.mjs saves one to XLSX_OUT), in Microsoft Excel through COM, read-only, from a copy in a
# new temp folder (never a OneDrive path, never saved), and checks:
#   X1. it opens with no repair: the workbook isn't named "[Repaired]" and Excel wrote no new repair log (error*.xml) in TEMP
#   X2. NYS's 7 sheets are all there, FPF among them, the dropdown sheet still hidden
#   X3. the 8 dropdowns still work in Excel on the last filled row and past it: Degree, F/D, years experience, job title,
#       supervisory, hours and license type point at the dropdown sheet's lists, and Approved as (U) at the surveyor's list
#   X4. the header and the first row read as expected; the hire date shows through the form's own mm/dd/yy format
# and exports the FPF sheet to PDF (ExportAsFixedFormat) for a person to look at.
# Run: powershell -NoProfile -File scripts/verify-nys-fpf-excel-open.ps1 -Xlsx <filled form.xlsx> -OutDir <temp folder>
param(
  [Parameter(Mandatory = $true)][string]$Xlsx,
  [Parameter(Mandatory = $true)][string]$OutDir
)
$ErrorActionPreference = "Stop"
if ($OutDir -match "OneDrive") { throw "OutDir must be a temp folder, not a OneDrive path." }
$script:fails = 0
$script:passes = 0
function Check([string]$name, [bool]$ok, [string]$detail = "") {
  if ($ok) { $script:passes++; Write-Output "PASS  $name" } else { $script:fails++; Write-Output "FAIL  $name  :: $detail" }
}

$work = Join-Path $OutDir ("nys-fpf-excel-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $work | Out-Null
$copy = Join-Path $work (Split-Path $Xlsx -Leaf)
Copy-Item -LiteralPath $Xlsx -Destination $copy
$pdf = [System.IO.Path]::ChangeExtension($copy, ".pdf")
$logsBefore = @(Get-ChildItem -Path $env:TEMP -Filter "error*.xml" -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })

$xl = New-Object -ComObject Excel.Application
$xl.Visible = $false
$xl.DisplayAlerts = $false
$xl.AutomationSecurity = 3  # msoAutomationSecurityForceDisable
$wb = $null
try {
  $wb = $xl.Workbooks.Open($copy, 0, $true)  # UpdateLinks 0, ReadOnly
  $logsAfter = @(Get-ChildItem -Path $env:TEMP -Filter "error*.xml" -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
  $newLogs = @($logsAfter | Where-Object { $logsBefore -notcontains $_ })
  Check "X1. Excel opens it with no repair (name '$($wb.Name)', $($newLogs.Count) new repair logs)" (($wb.Name -notmatch "Repaired") -and ($newLogs.Count -eq 0)) ($newLogs -join ", ")

  $names = @(); foreach ($s in $wb.Worksheets) { $names += $s.Name }
  $dropdownVisible = $wb.Worksheets.Item("dropdown").Visible
  Check "X2. NYS's 7 sheets ($($names -join ', ')), the dropdown sheet still hidden" (($names.Count -eq 7) -and ($names -contains "FPF") -and ($dropdownVisible -eq 0)) "visible=$dropdownVisible"

  $ws = $wb.Worksheets.Item("FPF")
  $last = 15
  while ($ws.Range("A" + ($last + 1)).Text -ne "") { $last++ }
  $want = @{ C = '=dropdown!$A$2:$A$15'; F = '=dropdown!$B$2:$B$4'; G = '=dropdown!$G$2:$G$9'; H = '=dropdown!$C$2:$C$37';
             J = '=dropdown!$D$2:$D$4'; Q = '=dropdown!$D$8:$D$11'; T = '=dropdown!$E$2:$E$27'; U = '=dropdown!$F$2:$F$37' }
  $bad = @()
  foreach ($row in @($last, ($last + 5))) {
    foreach ($col in $want.Keys) {
      $v = $ws.Range("$col$row").Validation
      $t = $null; $f = $null
      try { $t = $v.Type; $f = $v.Formula1 } catch { $t = "none" }
      if (($t -ne 3) -or ($f -ne $want[$col])) { $bad += "$col$row type=$t f=$f" }
    }
  }
  Check "X3. the 8 dropdowns work on the last filled row ($last) and past it ($($last + 5))" ($bad.Count -eq 0) ($bad -join "; ")

  $a3 = $ws.Range("A3").Text; $a4 = $ws.Range("A4").Text
  $r16 = $ws.Range("R16").Text; $r16v = $ws.Range("R16").Value2
  $row16 = @("A", "B", "C", "E", "G", "H", "J", "K", "Q", "S", "T") | ForEach-Object { $ws.Range("$_" + "16").Text }
  Write-Output ("INFO  A3='{0}' A4='{1}' rows 16 to {2}; row 16: {3}; R16 text '{4}' value {5}" -f $a3, $a4, $last, ($row16 -join " | "), $r16, $r16v)
  Check "X4. the header and row 16 read through Excel; the hire date shows as mm/dd/yy" (($a3 -ne "") -and ($a4 -like "CLIA *") -and ($ws.Range("A16").Text -ne "") -and ($r16 -match '^\d{2}/\d{2}/\d{2}$')) "$a3 | $a4 | $r16"

  $ws.ExportAsFixedFormat(0, $pdf)  # xlTypePDF
  Check "X5. the FPF sheet exports to PDF ($pdf)" (Test-Path $pdf) ""
}
finally {
  if ($wb) { $wb.Close($false) }
  $xl.Quit()
  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl) | Out-Null
}
Write-Output ""
Write-Output "$($script:passes) passed, $($script:fails) failed"
if ($script:fails -gt 0) { exit 1 }
