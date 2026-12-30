# 本机便携工具链编译脚本（机器特定）
# 依赖 D:\dev\android\Reader\.build-tools 下的便携 Rust / MinGW clang / cargo-xwin / SDK 缓存 / NSIS 缓存
# 用法：powershell -File build.ps1 [-BundleOnly]
# 产物：src-tauri\target\x86_64-pc-windows-msvc\release\wreader.exe
#       及 src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\WReader_*_x64-setup.exe
param([switch]$BundleOnly)

$ErrorActionPreference = 'Stop'
$tools = 'D:\dev\android\Reader\.build-tools'

if (-not (Test-Path "$tools\cargo\bin\cargo-xwin.exe")) {
    Write-Error "未找到便携工具链 $tools —— 本脚本仅适用于本机环境；其他机器请按 README『从源码构建』的官方方式安装。"
}

$env:RUSTUP_HOME     = "$tools\rustup"
$env:CARGO_HOME      = "$tools\cargo"
$env:XWIN_CACHE_DIR  = "$tools\xwin-cache"
$env:XWIN_ARCH       = 'x86_64'
$env:PATH            = "$tools\mingw\mingw64\bin;$tools\cargo\bin;$env:PATH"

Set-Location (Join-Path $PSScriptRoot 'src-tauri')

if ($BundleOnly) {
    # 已编译过、只重打安装包
    cargo tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc
} else {
    cargo xwin build --release --target x86_64-pc-windows-msvc
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    cargo tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc
}

Write-Host "`n完成。产物见 src-tauri\target\x86_64-pc-windows-msvc\release\"
