param([string]$EnvFile)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$backupDirectory = Join-Path $env:LOCALAPPDATA 'Elevate\PrivateBackups'
New-Item -ItemType Directory -Path $backupDirectory -Force | Out-Null
$stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')
$backupPath = Join-Path $backupDirectory "frontliner-before-revocation-$stamp.dpapi"
$oldCapture = $env:ELEVATE_FRONTLINER_CAPTURE
$options = @('scripts/cloud_database.mjs', 'preview-frontliner-correction')
if ($EnvFile) { $options += "--env-file=$EnvFile" }

Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    $env:ELEVATE_FRONTLINER_CAPTURE = '1'
    $captured = & node @options
    if ($LASTEXITCODE -ne 0) { throw 'The read-only production review did not complete.' }
    $snapshot = $captured -join "`n"
    $review = ($snapshot | ConvertFrom-Json).review
    if (!$review) { throw 'The review returned an invalid backup payload.' }
    $plain = [Text.Encoding]::UTF8.GetBytes($snapshot)
    $protected = [Security.Cryptography.ProtectedData]::Protect(
        $plain, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    [IO.File]::WriteAllBytes($backupPath, $protected)
    $verified = [Security.Cryptography.ProtectedData]::Unprotect(
        [IO.File]::ReadAllBytes($backupPath), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    if ([Text.Encoding]::UTF8.GetString($verified) -cne $snapshot) { throw 'The backup failed read-back verification.' }
    $review | ConvertTo-Json -Depth 6
    Write-Output "Verified encrypted backup: $backupPath"
} finally {
    $env:ELEVATE_FRONTLINER_CAPTURE = $oldCapture
    Pop-Location
}
