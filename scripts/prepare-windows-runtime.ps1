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

    # Minimal explicit requirements for FastAPI adapter only (no Gradio, no Realtime).
    # This avoids transitive deps like torchaudio (torchfcpe), torchvision (torch), scikit-learn (librosa).
    $MinimalRequirements = @(
        "torch==2.4.1+cpu",
        "torch-directml==0.2.5.dev240914",
        "faiss-cpu>=1.13.0,<2",
        "librosa>=0.10.2,<0.11",
        "praat-parselmouth>=0.4.5,<1",
        "torchfcpe>=0.0.4,<0.1",
        "pymss>=2.6.0,<3",
        "pymss-core>=0.1.20,<1",
        "sounddevice>=0.5.0,<1",
        "soundfile>=0.13.0,<1",
        "numpy>=1.26.4,<2",
        "scipy>=1.13.1,<2",
        "PyYAML>=6.0",
        "tqdm>=4.67.0,<5",
        "fastapi>=0.88.0,<0.100",
        "uvicorn>=0.20.0,<0.23",
        "pydantic>=1.10.13,<2",
        "httpx>=0.23.0,<0.24",
        "anyio>=3.6.2,<4",
        "starlette>=0.22.0,<0.28",
        "websockets>=10.4,<11",
        "setuptools>=80.0.0,<82",
        "wheel>=0.45,<1",
        "packaging>=24.0",
        "coloredlogs>=15.0,<16",
        "av>=15.1.0,<16",
        "einops>=0.8.0,<1",
        "ffmpeg-python>=0.2.0,<1",
        "local-attention>=1.11.0,<2",
        "hyper-connections>=0.1.8,<0.4.3",
        "networkx>=3.2.0,<4",
        "mdit-py-plugins>=0.3.3,<0.4",
        "markdown-it-py>=2.2.0,<3",
        "pyparsing>=3.0.9,<3.1",
        "filelock>=4.6.0,<5",
        "typing-extensions>=4.16.0",
        "sympy>=1.14.0,<2",
        "numba>=0.51.0,<1",
        "triton>=3.0.0,<4"
    )

    $RequirementsFile = Join-Path $WorkDir "requirements.txt"
    $MinimalRequirements | Set-Content -LiteralPath $RequirementsFile -Encoding utf8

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
