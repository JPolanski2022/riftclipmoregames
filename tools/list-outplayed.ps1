# Lists Outplayed's video folder (names, dates, sizes only; changes nothing),
# so an importer can be written for its layout.
#
#   powershell -ExecutionPolicy Bypass -File tools\list-outplayed.ps1
#   powershell -ExecutionPolicy Bypass -File tools\list-outplayed.ps1 -Folder "D:\Videos\Outplayed"

param([string]$Folder = "")

if (-not $Folder) {
    $Folder = Join-Path $env:USERPROFILE "Videos\Overwolf\Outplayed"
    if (-not (Test-Path $Folder)) {
        $found = Get-ChildItem (Join-Path $env:USERPROFILE "Videos") -Directory -Recurse -Filter "Outplayed" -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($found) { $Folder = $found.FullName }
    }
}
if (-not (Test-Path $Folder)) {
    Write-Host "No Outplayed folder found. Run again with -Folder ""<the folder Outplayed saves to>""."
    exit 1
}

Write-Host "Folder: $Folder"
$files = Get-ChildItem $Folder -Recurse -File
$gb = ($files | Measure-Object Length -Sum).Sum / 1GB
Write-Host ("{0} files, {1:N1} GB in total; by type:" -f $files.Count, $gb)
$files | Group-Object Extension | Sort-Object Count -Descending | ForEach-Object { Write-Host ("  {0}: {1}" -f $_.Name, $_.Count) }
Write-Host ""
$files | Sort-Object FullName | Select-Object -First 150 | ForEach-Object {
    "{0}   {1:yyyy-MM-dd HH:mm}   {2:N1} MB" -f $_.FullName.Substring($Folder.Length), $_.LastWriteTime, ($_.Length / 1MB)
}
# Any small metadata files: show the start of one of each kind.
foreach ($ext in ".json", ".txt", ".xml") {
    $meta = $files | Where-Object { $_.Extension -eq $ext } | Select-Object -First 1
    if ($meta) {
        Write-Host ""
        Write-Host "--- start of $($meta.FullName.Substring($Folder.Length)) ---"
        Get-Content $meta.FullName -TotalCount 40
    }
}
