param(
    [string]$Bundles = "nsis,msi"
)

$ErrorActionPreference = "Stop"

if (-not $env:CARGO_BUILD_JOBS) {
    $env:CARGO_BUILD_JOBS = "4"
}
if (-not $env:CARGO_BUILD_PIPELINING) {
    $env:CARGO_BUILD_PIPELINING = "false"
}

$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$TauriDir = Join-Path $RootDir "src-tauri"
$HookSrc = Join-Path $TauriDir "target\release\dario-hook.exe"

Write-Host "==> [1/3] 编译原生上报 CLI (dario-hook.exe) ..." -ForegroundColor Cyan
Push-Location $TauriDir
try {
    cargo build --release --bin dario-hook
    if ($LASTEXITCODE -ne 0) { throw "cargo build --release --bin dario-hook 失败 ($LASTEXITCODE)" }
} finally {
    Pop-Location
}

if (-not (Test-Path $HookSrc)) {
    throw "未找到编译产物: $HookSrc"
}

Write-Host "==> [2/3] 编译前端并打包 Windows 安装程序 ($Bundles) ..." -ForegroundColor Cyan
Push-Location $RootDir
try {
    # Cargo.toml 声明了 [[bin]] dario-hook，Tauri v2 Windows 打包会自动将其与主程序一并打入 NSIS / MSI
    npx.cmd tauri build --bundles $Bundles
    if ($LASTEXITCODE -ne 0) { throw "tauri build 失败 ($LASTEXITCODE)" }
} finally {
    Pop-Location
}

Write-Host "==> [3/3] 校验 Windows 安装包产物 ..." -ForegroundColor Cyan
$NsisDir = Join-Path $TauriDir "target\release\bundle\nsis"
$MsiDir = Join-Path $TauriDir "target\release\bundle\msi"
$Found = @()
if (Test-Path $NsisDir) { $Found += Get-ChildItem $NsisDir -Filter "*.exe" }
if (Test-Path $MsiDir) { $Found += Get-ChildItem $MsiDir -Filter "*.msi" }

if ($Found.Count -eq 0) {
    throw "未找到任何生成的 .exe 或 .msi 安装包！"
}

foreach ($f in $Found) {
    $mb = [math]::Round($f.Length / 1MB, 2)
    Write-Host ("  OK  {0} ({1} MB)" -f $f.FullName, $mb) -ForegroundColor Green
}
Write-Host "Windows 打包完成！" -ForegroundColor Green
