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
        $dirty = git status --porcelain --untracked-files=no
        if ($LASTEXITCODE -or $dirty) { throw 'Use a clean release checkout.' }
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
    $null = Assert-DeploymentGitCurrent -Root $rootPath -ExpectedCommit $base
    git diff --quiet HEAD -- $payload
    if ($LASTEXITCODE -eq 1) {
        git commit --only -m 'Update specimen topic snapshot' -- $payload
        if ($LASTEXITCODE) { throw 'Snapshot commit failed.' }
        git push origin main
        if ($LASTEXITCODE) { throw 'Snapshot push failed. Reconcile main before retrying.' }
    } elseif ($LASTEXITCODE) { throw 'Cannot inspect snapshot changes.' }
    $release = Assert-DeploymentGitCurrent -Root $rootPath
    $output = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'deploy_web.ps1') -Root $rootPath -Deploy -Force -AllowOAuth -VerifyBaseUrl 'https://viridis.love'
    $output | Write-Output
    if ($LASTEXITCODE) { throw 'Website deployment failed.' }
    $start = [Array]::LastIndexOf([string[]]$output, '{')
    if ($start -lt 0) { throw 'No deployment summary.' }
    $summary = ($output[$start..($output.Count - 1)] -join [Environment]::NewLine) | ConvertFrom-Json
    if ($summary.commitHash -ne $release -or !$summary.onlineVerification.ok -or !$summary.ecsMirror.ok) {
        throw 'Deployment verification failed.'
    }
} finally {
    Pop-Location
    $lock.Dispose()
}
