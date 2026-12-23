[CmdletBinding()]
param([string]$Root, [switch]$CheckOnly, [switch]$Deploy)
$ErrorActionPreference = 'Stop'
if ($Deploy -and $CheckOnly) { throw 'Choose CheckOnly or Deploy.' }
if (!$Root) { $Root = Split-Path -Parent $PSScriptRoot }
$rootPath = (Resolve-Path -LiteralPath $Root).Path
$lockPath = Join-Path $rootPath 'data\xiaosonglu\_daily_pipeline.lock'
$deadline = (Get-Date).AddMinutes(25)
$lock = $null
while (!$lock) {
    try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] {
        if ((Get-Date) -ge $deadline) { throw }
        Start-Sleep -Seconds 15
    }
}
Push-Location -LiteralPath $rootPath
try {
    $payload = 'data/specimen/index.json'
    if ($Deploy) {
        . (Join-Path $PSScriptRoot 'deploy_git_helpers.ps1')
        $branch = git branch --show-current
        if ($LASTEXITCODE -or $branch -ne 'main') { throw 'Deployment requires main.' }
        $unmerged = git ls-files --unmerged
        if ($LASTEXITCODE -or $unmerged) { throw 'Resolve Git merge conflicts before deploying.' }
        $payloadDirty = git status --porcelain -- $payload functions/api/specimen.js
        if ($LASTEXITCODE -or $payloadDirty) { throw 'Specimen snapshot or API has uncommitted local changes.' }
        git ls-files --error-unmatch -- $payload functions/api/specimen.js
        if ($LASTEXITCODE) { throw 'Publish the initial snapshot and API first.' }
        $base = Assert-DeploymentGitCurrent -Root $rootPath
    }
    if (!$CheckOnly) {
        node scripts/sync_specimen_topic.mjs
        if ($LASTEXITCODE) { throw 'Sync failed.' }
    }
    node scripts/sync_specimen_topic.mjs --check
    if ($LASTEXITCODE) { throw 'Snapshot validation failed.' }
    if (!$Deploy) { return }
    $pendingRelease = git rev-parse --git-path xsl-specimen-pending-release
    if ($LASTEXITCODE -or !$pendingRelease) { throw 'Cannot locate pending specimen release marker.' }
    $null = Assert-DeploymentGitCurrent -Root $rootPath -ExpectedCommit $base
    git diff --quiet HEAD -- $payload
    $diffExit = $LASTEXITCODE
    if ($diffExit -eq 1) {
        git commit --only -m 'Update specimen topic snapshot' -- $payload
        if ($LASTEXITCODE) { throw 'Snapshot commit failed.' }
        Set-Content -LiteralPath $pendingRelease -Value 'pending' -Encoding ASCII
        git push origin main
        if ($LASTEXITCODE) { throw 'Snapshot push failed. Reconcile main before retrying.' }
    } elseif ($diffExit -ne 0) {
        throw 'Cannot inspect snapshot changes.'
    } elseif (!(Test-Path -LiteralPath $pendingRelease -PathType Leaf)) {
        Write-Output 'No specimen snapshot changes.'
        return
    }
    $release = Assert-DeploymentGitCurrent -Root $rootPath
    $output = & powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'deploy_web.ps1') -Root $rootPath -Deploy -CommittedOnly -Force -AllowOAuth -VerifyBaseUrl 'https://viridis.love'
    $output | Write-Output
    if ($LASTEXITCODE) { throw 'Website deployment failed.' }
    $start = [Array]::LastIndexOf([string[]]$output, '{')
    if ($start -lt 0) { throw 'No deployment summary.' }
    $summary = ($output[$start..($output.Count - 1)] -join [Environment]::NewLine) | ConvertFrom-Json
    if ($summary.commitHash -ne $release -or !$summary.committedOnly -or !$summary.onlineVerification.ok -or !$summary.ecsMirror.ok) {
        throw 'Deployment verification failed.'
    }
    if (Test-Path -LiteralPath $pendingRelease -PathType Leaf) {
        Remove-Item -LiteralPath $pendingRelease -Force
    }
} finally {
    Pop-Location
    $lock.Dispose()
}
