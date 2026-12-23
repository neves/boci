$ErrorActionPreference = "Stop"

$InstallDir = if ($env:BOCI_INSTALL_DIR) { $env:BOCI_INSTALL_DIR } else { "$HOME\.local\bin" }
$BaseUrl = if ($env:BOCI_RELEASE_BASE_URL) { $env:BOCI_RELEASE_BASE_URL } else { "https://github.com/neves/boci/releases/latest/download" }
$Asset = "boci-windows-x64.exe"
$Url = "$BaseUrl/$Asset"
$SumsUrl = "$BaseUrl/SHA256SUMS"

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("boci-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

try {
    $TmpBin = Join-Path $TmpDir $Asset
    $TmpSums = Join-Path $TmpDir "SHA256SUMS"

    Invoke-WebRequest -Uri $Url -OutFile $TmpBin
    Invoke-WebRequest -Uri $SumsUrl -OutFile $TmpSums

    $Expected = $null
    foreach ($line in Get-Content -Path $TmpSums) {
        if ($line -match '^\s*([0-9a-fA-F]{64})\s+\*?(.+?)\s*$') {
            if ($Matches[2] -eq $Asset) {
                $Expected = $Matches[1].ToLowerInvariant()
                break
            }
        }
    }
    if (-not $Expected) {
        throw "Checksum for $Asset not found in SHA256SUMS"
    }

    $Actual = (Get-FileHash -Path $TmpBin -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Actual -ne $Expected) {
        throw "Checksum verification failed for ${Asset}: expected $Expected, got $Actual"
    }

    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    $OutFile = Join-Path $InstallDir "boci.exe"
    Move-Item -Path $TmpBin -Destination $OutFile -Force

    Write-Host "Installed boci to $OutFile"

    $NormalizedInstallDir = $InstallDir.TrimEnd('\', '/')
    if (-not $NormalizedInstallDir) {
        $NormalizedInstallDir = $InstallDir
    }

    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $UserPathEntries = @()
    if ($UserPath) {
        $UserPathEntries = $UserPath -split ';' | Where-Object { $_ -ne '' }
    }

    $InUserPath = $false
    foreach ($Entry in $UserPathEntries) {
        if ($Entry.TrimEnd('\', '/').Equals($NormalizedInstallDir, [System.StringComparison]::OrdinalIgnoreCase)) {
            $InUserPath = $true
            break
        }
    }

    if (-not $InUserPath) {
        if ($env:BOCI_NO_MODIFY_PATH) {
            Write-Host ""
            Write-Host "Note: $NormalizedInstallDir is not in your User PATH (skipped modifying PATH because BOCI_NO_MODIFY_PATH is set)."
            Write-Host "Add it to your User PATH manually:"
            Write-Host "  [Environment]::SetEnvironmentVariable('Path', `"`$([Environment]::GetEnvironmentVariable('Path', 'User'));$NormalizedInstallDir`", 'User')"
        } else {
            try {
                $NewUserPath = if ([string]::IsNullOrWhiteSpace($UserPath)) {
                    $NormalizedInstallDir
                } else {
                    "$($UserPath.TrimEnd(';'));$NormalizedInstallDir"
                }
                [Environment]::SetEnvironmentVariable("Path", $NewUserPath, "User")

                $SessionPathEntries = @()
                if ($env:Path) {
                    $SessionPathEntries = $env:Path -split ';' | Where-Object { $_ -ne '' }
                }
                $InSessionPath = $false
                foreach ($Entry in $SessionPathEntries) {
                    if ($Entry.TrimEnd('\', '/').Equals($NormalizedInstallDir, [System.StringComparison]::OrdinalIgnoreCase)) {
                        $InSessionPath = $true
                        break
                    }
                }
                if (-not $InSessionPath) {
                    $env:Path = if ([string]::IsNullOrWhiteSpace($env:Path)) {
                        $NormalizedInstallDir
                    } else {
                        "$($env:Path.TrimEnd(';'));$NormalizedInstallDir"
                    }
                }

                Write-Host "Added $NormalizedInstallDir to your User PATH. Restart your terminal for new sessions to pick it up."
            } catch {
                Write-Host ""
                Write-Host "Warning: Could not automatically update your User PATH: $_"
                Write-Host "Add $NormalizedInstallDir to your User PATH manually:"
                Write-Host "  [Environment]::SetEnvironmentVariable('Path', `"`$([Environment]::GetEnvironmentVariable('Path', 'User'));$NormalizedInstallDir`", 'User')"
            }
        }
    }

    Write-Host ""
    Write-Host "Next steps:"
    Write-Host "  boci --version"
    Write-Host "  boci setup config"
} finally {
    Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
