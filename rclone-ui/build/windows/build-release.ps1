param(
    [string]$Version,
    [string]$Notes = "",
    [switch]$BuildFrontend,
    [string]$Repo = "dincenzo2-wq/Rclone-Sync"
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$OpenCfDriveProj = (Resolve-Path (Join-Path $RepoRoot "..\OpenCfDrive\OpenCfDrive.Service\OpenCfDrive.Service.csproj")).Path
Set-Location $RepoRoot

$pkg = Get-Content "package.json" -Raw | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace($Version)) {
    $Version = $pkg.version
}
$Version = $Version.TrimStart("v")
$FileVersion = ($Version -split '[-+]')[0] + ".0"

$goos = "windows"
$goarch = "amd64"
$arch = "x64"
$binDir = Join-Path $RepoRoot "build\bin\$goos-$goarch"
$distDir = Join-Path $RepoRoot "build\dist"
New-Item -ItemType Directory -Force -Path $binDir, $distDir | Out-Null

if ($BuildFrontend) {
    Write-Host "Building frontend..."
    & npm run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }
    & go -C tools run ./zstdassets -src ../dist -dst ../app/assets/dist
    if ($LASTEXITCODE -ne 0) { throw "zstdassets failed" }
}

$rcloneVersion = (& go list -m -f '{{.Version}}' github.com/rclone/rclone).Trim()
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($rcloneVersion)) {
    throw "Failed to resolve rclone module version"
}

$tags = "production,noselfupdate,cmount"
$ldflags = "-s -w -H windowsgui -X github.com/rclone/rclone-ui/core/version.App=$Version -X github.com/rclone/rclone/fs.Version=$rcloneVersion"

$work = Join-Path $env:TEMP ("rcui-rel-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$sysoPath = Join-Path $RepoRoot "rcui_windows_$goarch.syso"
New-Item -ItemType Directory -Force -Path $work | Out-Null

try {
    # 1. Generate Windows .syso and build rcui.exe + rclone.exe shim
    $manifest = (Get-Content "build\windows\rcui.exe.manifest" -Raw).Replace("@VERSION@", $Version).Replace("@FILEVERSION@", $FileVersion)
    $infoJson = (Get-Content "build\windows\info.json" -Raw).Replace("@VERSION@", $Version).Replace("@FILEVERSION@", $FileVersion)
    $manifestPath = Join-Path $work "rcui.exe.manifest"
    $infoPath = Join-Path $work "info.json"
    [System.IO.File]::WriteAllText($manifestPath, $manifest, [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText($infoPath, $infoJson, [System.Text.UTF8Encoding]::new($false))

    Write-Host "Generating .syso..."
    & go tool '-modfile=tools/go.mod' wails3 generate syso -arch $goarch -icon build\windows\icon.ico -manifest $manifestPath -info $infoPath -out $sysoPath
    if ($LASTEXITCODE -ne 0) { throw "wails3 generate syso failed" }

    Write-Host "Building rcui.exe ($Version)..."
    $env:CGO_ENABLED = "0"
    $env:GOOS = $goos
    $env:GOARCH = $goarch
    & go build -trimpath -tags $tags -ldflags $ldflags -o (Join-Path $binDir "rcui.exe") .
    if ($LASTEXITCODE -ne 0) { throw "go build rcui.exe failed" }

    Write-Host "Building rclone.exe shim..."
    New-Item -ItemType Directory -Force -Path (Join-Path $binDir "bin") | Out-Null
    & go build -trimpath -ldflags "-s -w" -o (Join-Path $binDir "bin\rclone.exe") ./build/windows/rclone-shim
    if ($LASTEXITCODE -ne 0) { throw "go build rclone-shim failed" }

    # 2. Publish self-contained OpenCfDrive.Service
    Write-Host "Publishing OpenCfDrive.Service (win-x64, self-contained)..."
    $ocfDir = Join-Path $binDir "bin\opencfdrive"
    & dotnet publish $OpenCfDriveProj -c Release -r win-x64 --self-contained true -o $ocfDir -v q
    if ($LASTEXITCODE -ne 0) { throw "dotnet publish OpenCfDrive.Service failed" }

    # 3. WebView2 bootstrapper + WinFsp MSI
    Write-Host "Generating WebView2 bootstrapper..."
    & go tool '-modfile=tools/go.mod' wails3 generate webview2bootstrapper -dir $work
    if ($LASTEXITCODE -ne 0) { throw "wails3 generate webview2bootstrapper failed" }

    $winfspMsi = Join-Path $work "winfsp.msi"
    Write-Host "Downloading WinFsp 2.2B5 MSI..."
    Invoke-WebRequest -Uri "https://github.com/winfsp/winfsp/releases/download/v2.2B5/winfsp-2.2.26286.msi" -OutFile $winfspMsi -UseBasicParsing
    $hash = (Get-FileHash $winfspMsi -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hash -ne "293ffb9bcc0b625c85079fe85fa77f8fe98170aba51a02ac9c83d58f6c3b0e2f") {
        throw "WinFsp MSI hash mismatch: $hash"
    }

    # 4. Build NSIS setup.exe
    $setupName = "Z-Cloud-$Version-windows-$arch-setup.exe"
    $outFile = Join-Path $distDir $setupName
    $makensis = "C:\Program Files (x86)\NSIS\makensis.exe"
    if (-not (Test-Path $makensis)) {
        $makensis = (Get-Command makensis -ErrorAction Stop).Source
    }

    Write-Host "Packaging $outFile..."
    & $makensis -V3 `
        "-DVERSION=$Version" `
        "-DFILEVERSION=$FileVersion" `
        "-DARCH=$arch" `
        "-DBINDIR=$binDir" `
        "-DOUTFILE=$outFile" `
        "-DWEBVIEW2BOOTSTRAPPER=$(Join-Path $work 'MicrosoftEdgeWebview2Setup.exe')" `
        "-DWINFSPMSI=$winfspMsi" `
        "build\windows\nsis\project.nsi"
    if ($LASTEXITCODE -ne 0) { throw "makensis failed with $LASTEXITCODE" }

    # 5. Generate rclone-ui-update.json feed for GitHub Releases.
    # No policy.recommended: older builds showed a separate "Update Available" dialog at startup
    # when the running version was below it. Updates are offered inside the app window instead.
    $feedPath = Join-Path $distDir "rclone-ui-update.json"
    $feedObj = [ordered]@{
        format = 1
        release = [ordered]@{
            version = $Version
            date = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
        }
        files = [ordered]@{
            "windows-amd64-nsis" = [ordered]@{
                url = "https://github.com/$Repo/releases/download/v$Version/$setupName"
            }
        }
        rclone = $rcloneVersion
    }
    if (-not [string]::IsNullOrWhiteSpace($Notes)) {
        $feedObj.release.notes = $Notes
    }

    $json = $feedObj | ConvertTo-Json -Depth 5
    [System.IO.File]::WriteAllText($feedPath, $json + "`n", [System.Text.UTF8Encoding]::new($false))

    Write-Host ""
    Write-Host "Release artifacts ready in ${distDir}:"
    Get-Item $outFile, $feedPath | Select-Object Name, Length, LastWriteTime
}
finally {
    Remove-Item $sysoPath -Force -ErrorAction SilentlyContinue
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}
