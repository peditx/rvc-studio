[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ProjectDir = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $ProjectDir "backend"
$RuntimeDir = Join-Path $BackendDir "runtime"
$RequirementsSource = Join-Path $BackendDir "rvc/requirments_cpu_py312.txt"
$AdapterRequirements = Join-Path $BackendDir "requirements-adapter.txt"
$WorkDir = Join-Path ([System.IO.Path]::GetTempPath()) ("peditx-rvc-runtime-" + [guid]::NewGuid())

foreach ($Requirements in @($RequirementsSource, $AdapterRequirements)) {
    if (-not (Test-Path -LiteralPath $Requirements -PathType Leaf)) {
        throw "Requirements file not found: $Requirements"
    }
}

New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null

try {
    $Headers = @{
        "User-Agent" = "PeDitX-RVC-Studio-CI"
        "Accept" = "application/vnd.github+json"
    }
    if ($env:GITHUB_TOKEN) {
        $Headers["Authorization"] = "Bearer $($env:GITHUB_TOKEN)"
    }

    $Release = Invoke-RestMethod `
        -Uri "https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest" `
        -Headers $Headers
    $Asset = $Release.assets |
        Where-Object { $_.name -match '^cpython-3\.12\.[0-9]+\+[0-9]+-x86_64-pc-windows-msvc-install_only\.tar\.gz$' } |
        Sort-Object -Property name -Descending |
        Select-Object -First 1

    if ($null -eq $Asset) {
        throw "The latest python-build-standalone release has no CPython 3.12 x86_64-pc-windows-msvc install_only archive."
    }

    $Archive = Join-Path $WorkDir $Asset.name
    Write-Host "Downloading $($Asset.name)"
    Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $Archive -Headers $Headers

    if (Test-Path -LiteralPath $RuntimeDir) {
        Remove-Item -LiteralPath $RuntimeDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null

    & tar -xzf $Archive -C $RuntimeDir
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to extract the Python runtime (tar exit code $LASTEXITCODE)."
    }

    $Python = Join-Path $RuntimeDir "python/python.exe"
    if (-not (Test-Path -LiteralPath $Python -PathType Leaf)) {
        throw "Bundled Python executable not found: $Python"
    }

    & $Python -m ensurepip --upgrade
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to initialize pip in the bundled Python runtime."
    }

    # Index directives in the source file are replaced only in this temporary copy.
    # Also filter out packages only used by upstream Gradio UI / Realtime, not by FastAPI adapter:
    # torchaudio, torchvision, onnxruntime (ONNX is 501), transformers, opencv, scikit-learn,
    # matplotlib, tensorboard, altair, FreeSimpleGUI, gradio.
    $RequirementsFile = Join-Path $WorkDir "requirements.txt"
    Get-Content -LiteralPath $RequirementsSource |
        Where-Object { $_ -notmatch '^\s*(-i|--index-url|--extra-index-url|-f|--find-links)(\s|=)' } |
        Where-Object { $_ -notmatch '^\s*torchaudio' } |
        Where-Object { $_ -notmatch '^\s*torchvision' } |
        Where-Object { $_ -notmatch '^\s*onnxruntime' } |
        Where-Object { $_ -notmatch '^\s*transformers' } |
        Where-Object { $_ -notmatch '^\s*opencv' } |
        Where-Object { $_ -notmatch '^\s*scikit-learn' } |
        Where-Object { $_ -notmatch '^\s*matplotlib' } |
        Where-Object { $_ -notmatch '^\s*tensorboard' } |
        Where-Object { $_ -notmatch '^\s*altair' } |
        Where-Object { $_ -notmatch '^\s*FreeSimpleGUI' } |
        Where-Object { $_ -notmatch '^\s*gradio' } |
        Set-Content -LiteralPath $RequirementsFile -Encoding utf8

    $PipArgs = @(
        "-m", "pip", "--isolated", "install",
        "--no-cache-dir",
        "--index-url", "https://pypi.org/simple",
        "--extra-index-url", "https://download.pytorch.org/whl/cpu"
    )

    & $Python @PipArgs -r $RequirementsFile -r $AdapterRequirements
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to install the RVC dependencies into the bundled runtime."
    }

    function Install-OptionalPackages {
        param([Parameter(Mandatory = $true)][string[]]$Packages)

        try {
            $Arguments = $PipArgs + $Packages
            & $Python @Arguments
            if ($LASTEXITCODE -ne 0) {
                Write-Warning "Optional package(s) $($Packages -join ', ') are not compatible with this runtime; continuing."
            }
            else {
                Write-Host "Installed optional package(s): $($Packages -join ', ')"
            }
        }
        catch {
            Write-Warning "Optional package(s) $($Packages -join ', ') could not be installed; continuing. $($_.Exception.Message)"
        }
    }

    Install-OptionalPackages -Packages @("pymss", "pymss-core")
    $global:LASTEXITCODE = 0

    & $Python -I -c "import fastapi, uvicorn"
    if ($LASTEXITCODE -ne 0) {
        throw "FastAPI or Uvicorn is missing from the bundled Python runtime."
    }

    Write-Host "Windows runtime ready at $RuntimeDir"
}
finally {
    if (Test-Path -LiteralPath $WorkDir) {
        Remove-Item -LiteralPath $WorkDir -Recurse -Force
    }
}
