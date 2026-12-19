# Cryo-floods 启动器（PowerShell 薄壳，全部逻辑在 scripts\start.py）
# 用法：powershell -ExecutionPolicy Bypass -File .\run.ps1 [-Port 5001] [-NoBrowser] [-Debug]
param([int]$Port = 0, [switch]$NoBrowser, [switch]$Debug)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
try { $Host.UI.RawUI.WindowTitle = '青藏高原冰冻圈灾害数字孪生系统' } catch { }

$py = Join-Path $PSScriptRoot '.runtime\python\python.exe'
if (-not (Test-Path $py)) {
    Write-Host ''
    Write-Host '  [x] 未找到内嵌运行时 .runtime\python\python.exe' -ForegroundColor Red
    Write-Host '      请先构建：powershell -ExecutionPolicy Bypass -File .\scripts\setup_runtime.ps1' -ForegroundColor Yellow
    Write-Host ''
    Read-Host '按回车键退出'
    exit 1
}

$argsList = @((Join-Path $PSScriptRoot 'scripts\start.py'))
if ($Port -gt 0) { $argsList += @('--port', $Port) }
if ($NoBrowser)  { $argsList += '--no-browser' }
if ($Debug)      { $argsList += '--debug' }

& $py $argsList
$code = $LASTEXITCODE
# 双击快捷方式直接跑 run.ps1 时，失败后窗口会立刻关掉、什么都看不到；
# 由 run.bat 拉起时（它自己会 pause）不重复暂停。
if ($code -ne 0 -and -not $env:QTP_LAUNCHER_CHILD -and -not $env:QTP_NO_PAUSE) {
    Write-Host ''
    Write-Host '  启动失败：请把上面的报错信息发给维护者。' -ForegroundColor Yellow
    Read-Host '按回车键关闭窗口'
}
exit $code
