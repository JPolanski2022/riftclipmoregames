# Builds Riftclip and installs it for this Windows user, then starts it.
#
#   powershell -ExecutionPolicy Bypass -File install.ps1
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Pull   (get the latest code first)
#
# Run it from the repository after `git pull` to update. The programs go to
# %LOCALAPPDATA%\Programs\Riftclip (recordings and settings stay in
# Videos\Riftclip), a Start menu shortcut is made, and Riftclip registers
# itself to start when you sign in (switchable in its Settings).

param(
    # Pull the latest code first (used by "Update now" in Riftclip).
    [switch]$Pull
)

$ErrorActionPreference = "Stop"
$repo = $PSScriptRoot
$dest = Join-Path $env:LOCALAPPDATA "Programs\Riftclip"
$programs = "riftclip-app.exe", "riftclip-overlay.exe"

if (Get-Process "League of Legends" -ErrorAction SilentlyContinue) {
    Write-Host "A League of Legends game is running. Install after the game, so its recording is not cut short." -ForegroundColor Yellow
    exit 1
}

# Quit any running Riftclip first: Windows cannot replace a running program,
# and the build would fail on the copy in target\release.
$running = Get-Process "riftclip-app" -ErrorAction SilentlyContinue
if ($running) {
    Write-Host "Quitting the running Riftclip (it finishes any recording first) ..."
    $exe = ($running | Where-Object { $_.Path } | Select-Object -First 1).Path
    if ($exe) { & $exe --quit }
    $running | Wait-Process -Timeout 20 -ErrorAction SilentlyContinue
    if (Get-Process "riftclip-app" -ErrorAction SilentlyContinue) {
        # Older versions do not know --quit.
        Read-Host "Riftclip is still running. Quit it from its tray icon (right-click > Quit), then press Enter"
        Get-Process "riftclip-app" -ErrorAction SilentlyContinue | Wait-Process -Timeout 600 -ErrorAction SilentlyContinue
    }
}
Get-Process "riftclip-overlay" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

if ($Pull) {
    Write-Host "Getting the latest version ..."
    $ErrorActionPreference = "Continue"
    git -C $repo pull --ff-only
    $pulled = $LASTEXITCODE -eq 0
    $ErrorActionPreference = "Stop"
    if (-not $pulled) {
        Write-Host "Could not pull the latest code (see above). If you changed files in $repo, commit or undo those changes and try again." -ForegroundColor Yellow
        Start-Process (Join-Path $dest "riftclip-app.exe") -ErrorAction SilentlyContinue
        exit 1
    }
}

Write-Host "Building (this takes a while the first time) ..."
Push-Location $repo
try {
    # cargo reports progress on stderr, which Windows PowerShell would
    # otherwise treat as a failure here.
    $ErrorActionPreference = "Continue"
    cargo build --release
    $built = $LASTEXITCODE -eq 0
    $ErrorActionPreference = "Stop"
    if (-not $built) { throw "The build failed; see the messages above." }
} finally {
    Pop-Location
}

Write-Host "Installing to $dest ..."
New-Item -ItemType Directory -Force -Path $dest | Out-Null
foreach ($p in $programs) {
    Copy-Item (Join-Path $repo "target\release\$p") $dest -Force
}

# ffmpeg finishes recordings and cuts clips. Riftclip finds it next to itself
# or on PATH.
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue) -and -not (Test-Path (Join-Path $dest "ffmpeg.exe"))) {
    Write-Warning "ffmpeg was not found. Install it with: winget install Gyan.FFmpeg (then run this script again)."
}

$shortcut = Join-Path ([Environment]::GetFolderPath("Programs")) "Riftclip.lnk"
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($shortcut)
$link.TargetPath = Join-Path $dest "riftclip-app.exe"
$link.WorkingDirectory = $dest
$link.Description = "Records League of Legends matches"
$link.Save()

Start-Process (Join-Path $dest "riftclip-app.exe")
Write-Host "Riftclip is installed and running (tray icon). Start menu: Riftclip." -ForegroundColor Green
