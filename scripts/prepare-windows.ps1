$ErrorActionPreference = 'Stop'
# The progress bar makes Invoke-WebRequest very slow in Windows PowerShell.
$ProgressPreference = 'SilentlyContinue'

# Tries each URL in turn, for up to three rounds, so one bad mirror cannot fail a
# release. With a hash, a download only counts once its checksum matches.
function Get-RemoteFile([string[]]$Urls, [string]$OutFile, [string]$Sha256) {
    foreach ($round in 1..3) {
        foreach ($url in $Urls) {
            try {
                Invoke-WebRequest $url -OutFile $OutFile -UseBasicParsing -TimeoutSec 120
                if (!$Sha256) { return }
                $actual = (Get-FileHash $OutFile -Algorithm SHA256).Hash
                if ($actual -eq $Sha256) { return }
                $problem = "checksum mismatch ($actual)"
            } catch {
                # Only the short message: error pages can be megabytes long.
                $problem = $_.Exception.Message
            }
            Remove-Item -LiteralPath $OutFile -ErrorAction SilentlyContinue
            Write-Host "Download failed (round $round): $url - $problem"
        }
        if ($round -lt 3) { Start-Sleep -Seconds (5 * $round) }
    }
    throw "Could not download $(Split-Path $OutFile -Leaf) from any source."
}

$prismRoot = Split-Path $PSScriptRoot -Parent
$uvDir = Join-Path $prismRoot 'apps\desktop\src-tauri\resources\uv'
New-Item -ItemType Directory -Force $uvDir | Out-Null
if (!(Test-Path (Join-Path $uvDir 'uv.exe'))) {
    $uvArchive = Join-Path $uvDir 'uv.zip'
    Get-RemoteFile 'https://github.com/astral-sh/uv/releases/download/0.12.5/uv-x86_64-pc-windows-msvc.zip' $uvArchive '4c4d49d8738847d9b71ba319e49a5688c93eac0fe6204b1df24e98528dddf39a'
    Expand-Archive $uvArchive -DestinationPath $uvDir -Force
    Remove-Item -LiteralPath $uvArchive
    Remove-Item -LiteralPath (Join-Path $uvDir 'uvx.exe') -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $uvDir 'uvw.exe') -ErrorAction SilentlyContinue
}
Get-RemoteFile 'https://raw.githubusercontent.com/astral-sh/uv/0.12.5/LICENSE-MIT' (Join-Path $uvDir 'LICENSE-MIT')
Remove-Item -LiteralPath (Join-Path $uvDir 'uvw.exe') -ErrorAction SilentlyContinue
$resourceDir = Join-Path $prismRoot 'apps\desktop\src-tauri\resources\tectonic'
New-Item -ItemType Directory -Force $resourceDir | Out-Null
$archive = Join-Path $resourceDir 'tectonic.zip'
if (!(Test-Path (Join-Path $resourceDir 'tectonic.exe'))) {
    Write-Host 'Downloading the official Tectonic Windows binary...'
    Get-RemoteFile 'https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-pc-windows-msvc.zip' $archive 'f61ce51f0b0ade1015b7de7ef368541c5424e9756ecbd0d7af97d6d48030845f'
    Expand-Archive $archive -DestinationPath $resourceDir -Force
    Remove-Item -LiteralPath $archive
}
Write-Host 'Tectonic is ready.'

$fontDir = Join-Path $resourceDir 'fonts'
if (!(Test-Path (Join-Path $fontDir 'lmsans10-regular.otf'))) {
    Write-Host 'Preparing Latin Modern 2.005 fonts for bundled Tectonic...'
    $fontArchive = Join-Path $resourceDir 'latin-modern.zip'
    # mirrors.ctan.org redirects to a random mirror, so fall back to fixed ones.
    Get-RemoteFile @(
        'https://mirrors.ctan.org/fonts/lm.zip',
        'https://ctan.math.illinois.edu/fonts/lm.zip',
        'https://mirrors.mit.edu/CTAN/fonts/lm.zip',
        'https://ftp.fau.de/ctan/fonts/lm.zip'
    ) $fontArchive '71c48809cb50fbfe09c8eddaa251398957c7b243acdf69f7f807268f0d42c939'
    New-Item -ItemType Directory -Force $fontDir | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $fonts = [IO.Compression.ZipFile]::OpenRead($fontArchive)
    try {
        foreach ($entry in $fonts.Entries) {
            if ($entry.FullName -match '\.otf$|GUST-FONT-LICENSE.TXT$|README-Latin-Modern.TXT$|MANIFEST-Latin-Modern.TXT$') {
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $fontDir $entry.Name), $true)
            }
        }
    } finally { $fonts.Dispose() }
    Remove-Item -LiteralPath $fontArchive
}
Write-Host 'Bundled fonts are ready.'
