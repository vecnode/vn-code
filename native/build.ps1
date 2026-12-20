#Requires -Version 5.1
<#
.SYNOPSIS
    Builds vn-code and puts the executable outside the workspace.

.DESCRIPTION
    On Windows, DSH's sandbox gives a workspace the Low mandatory integrity
    label. An executable built inside that workspace inherits the label, and
    Windows starts it at Low integrity: its child npm and DSH processes can no
    longer write to %APPDATA%, %LOCALAPPDATA%, %TEMP% or ~/.dsh. npm then fails
    with EPERM writing its cache and the web harness never starts.

    This script builds the native app into a target directory under
    %LOCALAPPDATA% (outside the labeled workspace) and copies the result to
    %LOCALAPPDATA%\vn-code\bin\vn-code.exe. That copy has the normal Medium
    integrity and is the one to launch.

.PARAMETER DebugBuild
    Build the debug profile instead of release. (Not `-Debug`: that is a common
    PowerShell parameter and cannot be redeclared.)

.PARAMETER Help
    Print the accepted flags and exit.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File native\build.ps1
.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File native\build.ps1 -DebugBuild
#>
[CmdletBinding()]
param(
    [switch]$DebugBuild,
    [switch]$Help
)

$ErrorActionPreference = 'Stop'

if ($Help) {
    Write-Host ''
    Write-Host 'Usage: powershell -ExecutionPolicy Bypass -File native\build.ps1 [-DebugBuild]'
    Write-Host ''
    Write-Host '  -DebugBuild   build the debug profile instead of release'
    Write-Host '  -Help         print this help and exit'
    Write-Host ''
    Write-Host 'Builds into %LOCALAPPDATA%\vn-code\build and copies the executable to'
    Write-Host '%LOCALAPPDATA%\vn-code\bin\vn-code.exe, outside a DSH-sandboxed workspace.'
    Write-Host ''
    exit 0
}

$manifest = Join-Path $PSScriptRoot 'Cargo.toml'
$profile = if ($DebugBuild) { 'debug' } else { 'release' }
$localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE 'AppData\Local' }
$buildRoot = Join-Path (Join-Path $localAppData 'vn-code') 'build'
$binDir = Join-Path (Join-Path $localAppData 'vn-code') 'bin'
$built = Join-Path (Join-Path $buildRoot $profile) 'vn-code.exe'
$dest = Join-Path $binDir 'vn-code.exe'

Write-Host "Building vn-code ($profile) with target directory $buildRoot ..."
$cargoArgs = @('build', '--manifest-path', $manifest, '--target-dir', $buildRoot)
if (-not $DebugBuild) { $cargoArgs += '--release' }

# Cargo writes progress to stderr; under Windows PowerShell 5.1 and
# ErrorActionPreference Stop that is a terminating NativeCommandError even
# while cargo is succeeding, so the exit code is the only verdict.
$previous = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
    & cargo @cargoArgs
    $exitCode = $LASTEXITCODE
}
finally {
    $ErrorActionPreference = $previous
}
if ($exitCode -ne 0) {
    throw "cargo build failed with exit code $exitCode"
}
if (-not (Test-Path -LiteralPath $built)) {
    throw "the build did not produce $built"
}

New-Item -ItemType Directory -Force -Path $binDir | Out-Null
Copy-Item -LiteralPath $built -Destination $dest -Force

Write-Host ''
Write-Host "Built: $dest"
Write-Host 'Launch that copy, not native\target\release\vn-code.exe: the workspace copy may carry the Low integrity label.'
