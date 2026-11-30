# Looks for where Outplayed keeps its clip details (champion, K/D/A), so an
# importer can read them. Reads only; changes nothing.
#
#   powershell -ExecutionPolicy Bypass -File tools\find-outplayed-metadata.ps1 > outplayed-meta.txt

$ErrorActionPreference = "SilentlyContinue"

# A clip's time as Outplayed writes it in names, e.g. "01-06-2026 21-35-33".
$videos = @(
    (Join-Path $env:USERPROFILE "Videos\Overwolf\Outplayed\League of Legends"),
    (Join-Path $env:USERPROFILE "Videos\Riftclip\clips")
)
$clip = $videos | ForEach-Object { Get-ChildItem $_ -Recurse -Filter "League of Legends *.mp4" } | Select-Object -First 1
if (-not $clip) { Write-Host "No Outplayed League clip found to search for."; exit 1 }
if ($clip.Name -notmatch '(\d\d-\d\d-\d{4}) (\d\d-\d\d-\d\d)') { Write-Host "Unexpected clip name: $($clip.Name)"; exit 1 }
$token = "$($Matches[1]) $($Matches[2])"          # 01-06-2026 21-35-33
$tokenU = "$($Matches[1])_$($Matches[2])"         # folder style
Write-Host "Searching for: $token  (from $($clip.Name))"

$roots = @(
    (Join-Path $env:LOCALAPPDATA "Overwolf"),
    (Join-Path $env:APPDATA "Overwolf"),
    (Join-Path $env:LOCALAPPDATA "Outplayed"),
    (Join-Path $env:APPDATA "Outplayed"),
    (Join-Path $env:USERPROFILE "Videos\Overwolf")
) | Where-Object { Test-Path $_ }
Write-Host "Folders searched:"; $roots | ForEach-Object { Write-Host "  $_" }

# Overwolf apps' storage folders, for reference.
Write-Host "`nOverwolf storage folders that look like app data:"
foreach ($r in $roots) {
    Get-ChildItem $r -Recurse -Directory | Where-Object { $_.Name -match 'indexeddb|Local Storage|leveldb|IndexedDB|databases' } |
        Select-Object -First 30 | ForEach-Object { Write-Host ("  {0}" -f $_.FullName) }
}

$needles = @(
    [System.Text.Encoding]::UTF8.GetBytes($token),
    [System.Text.Encoding]::Unicode.GetBytes($token),
    [System.Text.Encoding]::UTF8.GetBytes($tokenU)
)

function Find-Bytes([byte[]]$hay, [byte[]]$needle) {
    $first = $needle[0]
    for ($i = [Array]::IndexOf($hay, $first); $i -ge 0 -and $i -le $hay.Length - $needle.Length; $i = [Array]::IndexOf($hay, $first, $i + 1)) {
        $ok = $true
        for ($j = 1; $j -lt $needle.Length; $j++) { if ($hay[$i + $j] -ne $needle[$j]) { $ok = $false; break } }
        if ($ok) { return $i }
    }
    return -1
}

Write-Host "`nFiles that mention that clip:"
$hits = 0
foreach ($r in $roots) {
    Get-ChildItem $r -Recurse -File | Where-Object { $_.Length -lt 300MB -and $_.Extension -notin '.mp4', '.webm', '.mkv', '.png', '.jpg', '.dll', '.exe' } | ForEach-Object {
        $bytes = [System.IO.File]::ReadAllBytes($_.FullName)
        foreach ($n in $needles) {
            $at = Find-Bytes $bytes $n
            if ($at -ge 0) {
                $hits++
                $from = [Math]::Max(0, $at - 600); $len = [Math]::Min($bytes.Length - $from, 1600)
                $text = -join ($bytes[$from..($from + $len - 1)] | ForEach-Object { if ($_ -ge 32 -and $_ -lt 127) { [char]$_ } else { '.' } })
                Write-Host ("`n=== {0}  ({1:N0} bytes, found at {2})" -f $_.FullName, $_.Length, $at)
                Write-Host $text
                break
            }
        }
        if ($hits -ge 12) { return }
    }
}
if ($hits -eq 0) { Write-Host "  none found" }
