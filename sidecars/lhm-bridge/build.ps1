param([string] $AuditManifest)

$ErrorActionPreference = 'Stop'

function Assert-DriverFree([string[]] $Files) {
    $legacyDriverName = 'WinRing0'
    $utf16Name = $legacyDriverName.ToCharArray() -join "`0"
    foreach ($file in $Files) {
        $contents = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($file))
        if ($contents.IndexOf($legacyDriverName, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
            $contents.IndexOf($utf16Name, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
            throw "The sidecar artifact contains a prohibited driver reference: $file"
        }
    }
    Write-Host "Audited $($Files.Count) sidecar artifact(s)."
}

if ($AuditManifest) {
    $files = @(Get-Content -LiteralPath $AuditManifest -Encoding UTF8)
    if ($files.Count -eq 0) {
        throw 'The sidecar bundle audit has no input files.'
    }
    Assert-DriverFree $files
    return
}

$ramSpdCommit = '3b47b960e0830fef344624ad5e389675d5f0a1ce'
$ramSpdSha256 = 'A1A0B3C3E94FEA2D88A70ABB74A08776A7602866B1E2D6EA6C3AB262DDA925BA'
$patch = Join-Path $PSScriptRoot 'dependencies/ramspd-pawnio.patch'
$intermediate = Join-Path $PSScriptRoot 'obj'
$source = Join-Path $intermediate 'ramspdtoolkit'
$stamp = Join-Path $intermediate 'ramspdtoolkit.stamp'
$sourceRevision = "$ramSpdCommit $((Get-FileHash -LiteralPath $patch -Algorithm SHA256).Hash)"

if (!(Test-Path -LiteralPath $stamp) -or (Get-Content -LiteralPath $stamp) -ne $sourceRevision) {
    $archiveFile = New-TemporaryFile
    try {
        Invoke-WebRequest -UseBasicParsing `
            -Uri "https://codeload.github.com/Blacktempel/RAMSPDToolkit/zip/$ramSpdCommit" `
            -OutFile $archiveFile.FullName
        if ((Get-FileHash -LiteralPath $archiveFile.FullName -Algorithm SHA256).Hash -ne $ramSpdSha256) {
            throw 'The upstream RAMSPDToolkit archive has an unexpected SHA-256 digest.'
        }

        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $archive = [IO.Compression.ZipFile]::OpenRead($archiveFile.FullName)
        try {
            $root = "RAMSPDToolkit-$ramSpdCommit/"
            $prefix = "${root}RAMSPDToolkit/"
            foreach ($entry in $archive.Entries) {
                if ($entry.FullName -eq "${root}LICENSE") {
                    $destination = Join-Path $intermediate 'ramspdtoolkit-LICENSE'
                } elseif ($entry.FullName.StartsWith($prefix) -and $entry.FullName.EndsWith('.cs')) {
                    $relative = $entry.FullName.Substring($prefix.Length)
                    # LibreHardwareMonitor supplies the PawnIO implementation and its modules.
                    if ($relative -match '^Windows/Driver/Implementations/[^/]+/' -or
                        ($relative -match '^Windows/Driver/Interfaces/' -and
                         $relative -notmatch '/(IDriver|IGenericDriver|IPawnIODriver|IPawnIOModule)\.cs$')) {
                        continue
                    }
                    $destination = Join-Path $source $relative
                } else {
                    continue
                }
                New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destination, $true)
            }
        } finally {
            $archive.Dispose()
        }

        $repo = Join-Path $PSScriptRoot '../..'
        git -C $repo apply --directory=sidecars/lhm-bridge/obj $patch
        if ($LASTEXITCODE -ne 0) {
            throw 'Could not apply the PawnIO source patch to RAMSPDToolkit.'
        }
        Set-Content -LiteralPath $stamp -Value $sourceRevision
    } finally {
        Remove-Item -LiteralPath $archiveFile.FullName -Force
    }
}

$project = Join-Path $PSScriptRoot 'lhm-bridge.csproj'
$publish = Join-Path $PSScriptRoot 'bin/publish'
dotnet publish $project --configuration Release --output $publish
if ($LASTEXITCODE -ne 0) {
    throw "lhm-bridge publish failed with exit code $LASTEXITCODE."
}

$exe = Join-Path $publish 'lhm-bridge.exe'
# MSBuild audits the uncompressed inputs before generating the executable.
Assert-DriverFree $exe

$binaries = Join-Path $PSScriptRoot '../../src-tauri/binaries'
New-Item -ItemType Directory -Force -Path $binaries | Out-Null
Copy-Item -LiteralPath $exe `
    -Destination (Join-Path $binaries 'lhm-bridge-x86_64-pc-windows-msvc.exe') -Force
