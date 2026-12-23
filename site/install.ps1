$ErrorActionPreference = "Stop"

$Repo = "neves/boci"
$ReleasesUrl = "https://github.com/$Repo/releases/latest"
$InstallDir = if ($env:BOCI_INSTALL_DIR) { $env:BOCI_INSTALL_DIR } else { "$HOME\.local\bin" }
$BaseUrl = if ($env:BOCI_RELEASE_BASE_URL) { $env:BOCI_RELEASE_BASE_URL } else { "https://github.com/$Repo/releases/latest/download" }

function Stop-InstallWithGuidance {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Message,
        [Parameter(Mandatory = $true)]
        [string[]]$Recovery
    )

    $lines = @(
        "Error: $Message",
        "Recovery:"
    )
    foreach ($step in $Recovery) {
        $lines += "  - $step"
    }
    $lines += @(
        "",
        "Alternative installation methods:",
        "  - Scoop:    scoop bucket add neves https://github.com/neves/scoop-bucket && scoop install boci",
        "  - npm:      npm install -g boci-cli",
        "  - mise:     mise use -g github:$Repo",
        "  - Releases: $ReleasesUrl"
    )
    throw ($lines -join "`n")
}

function Get-NormalizedPath {
    param([string]$PathValue)

    if ([string]::IsNullOrWhiteSpace($PathValue)) {
        return ""
    }
    $trimmed = $PathValue.Trim()
    try {
        $trimmed = [System.IO.Path]::GetFullPath($trimmed)
    } catch {
        $trimmed = $trimmed.Replace('/', '\')
    }
    return $trimmed.TrimEnd('\')
}

function Test-InstallDirInPath {
    param([string]$Directory)

    if ([string]::IsNullOrWhiteSpace($env:PATH)) {
        return $false
    }
    $target = Get-NormalizedPath $Directory
    foreach ($entry in ($env:PATH -split ';')) {
        if ([string]::IsNullOrWhiteSpace($entry)) {
            continue
        }
        $normalizedEntry = Get-NormalizedPath $entry
        if ($normalizedEntry.Equals($target, [System.StringComparison]::OrdinalIgnoreCase)) {
            return $true
        }
    }
    return $false
}

function Invoke-DownloadWithRetry {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Uri,
        [Parameter(Mandatory = $true)]
        [string]$OutFile,
        [int]$MaxAttempts = 3,
        [int]$RetryDelaySeconds = 2
    )

    $webRequestParams = @{
        Uri     = $Uri
        OutFile = $OutFile
    }
    if ((Get-Command Invoke-WebRequest).Parameters.ContainsKey("UseBasicParsing")) {
        $webRequestParams["UseBasicParsing"] = $true
    }

    $lastError = $null
    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        try {
            Invoke-WebRequest @webRequestParams
            return
        } catch {
            $lastError = $_.Exception.Message
            if ($attempt -lt $MaxAttempts) {
                Start-Sleep -Seconds $RetryDelaySeconds
            }
        }
    }

    Stop-InstallWithGuidance -Message "Failed to download $Uri after $MaxAttempts attempts ($lastError)." -Recovery @(
        "Check your internet connection, proxy settings, or BOCI_RELEASE_BASE_URL and re-run this installer.",
        "If GitHub Releases is temporarily unavailable, wait a moment and try again."
    )
}

$RawArch = if ($env:PROCESSOR_ARCHITEW6432) {
    $env:PROCESSOR_ARCHITEW6432
} elseif ($env:PROCESSOR_ARCHITECTURE) {
    $env:PROCESSOR_ARCHITECTURE
} else {
    try {
        [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
    } catch {
        ""
    }
}

$NormalizedArch = if ($RawArch) { $RawArch.ToUpperInvariant() } else { "UNKNOWN" }
switch ($NormalizedArch) {
    { $_ -in @("AMD64", "X64", "X86_64") } {
        $Asset = "boci-windows-x64.exe"
    }
    default {
        Stop-InstallWithGuidance -Message "Unsupported Windows architecture: $NormalizedArch. Supported targets are Windows x64, Linux x64/arm64 (glibc/musl), and macOS x64/arm64." -Recovery @(
            "Use a supported x64 Windows environment or install boci via one of the alternative methods below."
        )
    }
}

if ($PSVersionTable.PSVersion.Major -lt 6) {
    [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor [System.Net.SecurityProtocolType]::Tls12
}

$Url = "$BaseUrl/$Asset"
$SumsUrl = "$BaseUrl/SHA256SUMS"

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("boci-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

$PreviousProgressPreference = $ProgressPreference
try {
    $ProgressPreference = "SilentlyContinue"
    $TmpBin = Join-Path $TmpDir $Asset
    $TmpSums = Join-Path $TmpDir "SHA256SUMS"

    Invoke-DownloadWithRetry -Uri $Url -OutFile $TmpBin
    Invoke-DownloadWithRetry -Uri $SumsUrl -OutFile $TmpSums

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
        Stop-InstallWithGuidance -Message "Checksum for $Asset was not found in SHA256SUMS." -Recovery @(
            "Verify that the release finished publishing or download the binary directly from GitHub Releases."
        )
    }

    $Actual = (Get-FileHash -Path $TmpBin -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Actual -ne $Expected) {
        Stop-InstallWithGuidance -Message "Checksum verification failed for ${Asset}: expected $Expected, got $Actual." -Recovery @(
            "The download may be corrupted or incomplete. Re-run the installer or download directly from GitHub Releases."
        )
    }

    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    $OutFile = Join-Path $InstallDir "boci.exe"
    try {
        Move-Item -Path $TmpBin -Destination $OutFile -Force
    } catch [System.IO.IOException], [System.UnauthorizedAccessException] {
        Stop-InstallWithGuidance -Message "Could not replace $OutFile because the file is currently in use or locked ($($_.Exception.Message))." -Recovery @(
            "Stop any running boci processes (for example: Stop-Process -Name boci -Force) and re-run this installer.",
            "If antivirus or another process is locking boci.exe, wait a moment and try again."
        )
    } catch {
        Stop-InstallWithGuidance -Message "Could not install $OutFile ($($_.Exception.Message))." -Recovery @(
            "Verify that you have write permission to $InstallDir and that boci.exe is not currently running, then retry."
        )
    }

    Write-Output "Installed boci to $OutFile"
    if (Test-InstallDirInPath -Directory $InstallDir) {
        Write-Output "Run 'boci --version' to verify your installation."
    } else {
        Write-Output ""
        Write-Output "Note: $InstallDir is not in your PATH."
        Write-Output "To use boci in this session, run:"
        Write-Output ('  $env:PATH = "' + $InstallDir + ';$env:PATH"')
        Write-Output "To add it permanently to your User PATH, run:"
        Write-Output ('  [Environment]::SetEnvironmentVariable("Path", "' + $InstallDir + ';" + [Environment]::GetEnvironmentVariable("Path", "User"), "User")')
        Write-Output "Then open a new terminal and run 'boci --version' to verify your installation."
    }
} finally {
    $ProgressPreference = $PreviousProgressPreference
    Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
