[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$dailyPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'run_daily_song_pipeline.ps1'
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($dailyPath, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count -gt 0) { throw "Daily pipeline parse failed: $($parseErrors[0].Message)" }

# Extract only the orchestration functions; never dot-source the daily script,
# because doing so would run its real build, network and deployment operations.
$functionNames = @('Invoke-DailyDeployment', 'Invoke-NewSongLiveAlignmentCommand', 'Invoke-NewSongLiveAlignmentStage')
foreach ($name in $functionNames) {
    $definition = $ast.Find({
        param($node)
        $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
    }, $true)
    if ($null -eq $definition) { throw "Missing testable pipeline function $name" }
    Invoke-Expression $definition.Extent.Text
}

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw $Message }
}

function Assert-Calls {
    param([string]$CaseRoot, [string]$Expected)
    $callPath = Join-Path $CaseRoot 'calls.log'
    $actual = if (Test-Path -LiteralPath $callPath) { (@(Get-Content -LiteralPath $callPath) -join ',') } else { '' }
    Assert-True ($actual -eq $Expected) "Expected calls '$Expected', got '$actual'."
}

function New-MockCase {
    param([string]$SuiteRoot, [string]$Name, [hashtable]$Configuration)
    $caseRoot = Join-Path $SuiteRoot $Name
    New-Item -ItemType Directory -Path $caseRoot -Force | Out-Null
    $json = $Configuration | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText((Join-Path $caseRoot 'config.json'), $json, [Text.UTF8Encoding]::new($false))
    return $caseRoot
}

function Invoke-MockStage {
    param([string]$CaseRoot, [string]$Node, [string]$DeployScript, [string]$AlignmentScript)
    $config = Get-Content -LiteralPath (Join-Path $CaseRoot 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $deployParameters = @{ Root = $CaseRoot; NoProcessExit = $true }
    if (-not $config.noDeploy -and -not $config.pendingReview) { $deployParameters.Deploy = $true }
    return Invoke-NewSongLiveAlignmentStage `
        -DeployRequested (-not [bool]$config.noDeploy) `
        -PendingReview ([bool]$config.pendingReview) `
        -Node $Node `
        -RootPath $CaseRoot `
        -DeployParameters $deployParameters `
        -DeployScriptPath $DeployScript `
        -AlignmentScriptPath $AlignmentScript
}

$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ("new-song-live-ps-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
try {
    $deployScript = Join-Path $tempRoot 'mock_deploy.ps1'
    $deployContent = @'
param([string]$Root, [switch]$Deploy, [switch]$NoProcessExit)
$config = Get-Content -LiteralPath (Join-Path $Root 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$callPath = Join-Path $Root 'calls.log'
$calls = if (Test-Path -LiteralPath $callPath) { @(Get-Content -LiteralPath $callPath) } else { @() }
$deployCount = @($calls | Where-Object { $_ -eq 'deploy' }).Count + 1
Add-Content -LiteralPath $callPath -Value 'deploy' -Encoding UTF8
if ($deployCount -eq 2 -and $config.secondDeploymentFails) { throw 'mock second deploy failed' }
$status = if ($deployCount -eq 1) { [string]$config.firstStatus } else { [string]$config.secondStatus }
[ordered]@{ ok = $true; status = $status; deployNumber = $deployCount } | ConvertTo-Json
'@
    [IO.File]::WriteAllText($deployScript, $deployContent, [Text.UTF8Encoding]::new($true))

    $alignmentScript = Join-Path $tempRoot 'mock_alignment.mjs'
    $alignmentContent = @'
import fs from 'node:fs';
import path from 'node:path';
const root = process.cwd();
const config = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
const mode = process.argv[2];
fs.appendFileSync(path.join(root, 'calls.log'), mode + '\n');
if (mode === 'discover') {
  console.log(JSON.stringify({ ok: true, status: config.keys.length ? 'ready' : 'no-new-songs', keys: config.keys, newSongCount: config.keys.length }));
} else if (mode === 'run') {
  if (config.failRun) { process.exitCode = 1; }
  else {
    const changed = Boolean(config.localChanges);
    console.log(JSON.stringify({
      ok: true,
      status: changed ? 'aligned-awaiting-second-deploy' : 'no-local-changes',
      candidatesReadyCount: changed ? 1 : 0,
      reviewRequiredCount: changed ? 0 : 1,
      appliedCount: changed ? 1 : 0,
      localChanges: changed,
      changedFiles: changed ? ['data/lyrics/tracks/song-1.json'] : [],
      secondDeploymentRequired: changed,
      pythonInvokedForAlignment: true,
      whisperModelLoaded: true
    }));
  }
} else {
  process.exitCode = 2;
}
'@
    [IO.File]::WriteAllText($alignmentScript, $alignmentContent, [Text.UTF8Encoding]::new($false))
    $node = (Get-Command node -ErrorAction Stop).Source
    $base = @{
        keys = @('song-1')
        localChanges = $false
        failRun = $false
        secondDeploymentFails = $false
        firstStatus = 'deployed'
        secondStatus = 'deployed'
        noDeploy = $false
        pendingReview = $false
    }

    $config = @{} + $base; $config.keys = @()
    $case = New-MockCase $tempRoot 'no-new' $config
    $stage = Invoke-MockStage $case $node $deployScript $alignmentScript
    Assert-Calls $case 'discover,deploy'
    Assert-True ($stage.liveLyricAlignment.status -eq 'no-new-songs') 'No-new-songs status was not retained.'
    Assert-True (-not $stage.liveLyricAlignment.pythonInvokedForAlignment) 'No-new-songs unexpectedly invoked alignment Python.'
    Assert-True (-not $stage.liveLyricAlignment.secondDeploymentAttempted) 'No-new-songs attempted a second deploy.'

    $config = @{} + $base; $config.localChanges = $true
    $case = New-MockCase $tempRoot 'changed' $config
    $stage = Invoke-MockStage $case $node $deployScript $alignmentScript
    Assert-Calls $case 'discover,deploy,run,deploy'
    Assert-True ($stage.deployResult.deployNumber -eq 2) 'Local changes did not return the second deploy result.'
    Assert-True ($stage.liveLyricAlignment.status -eq 'aligned-deployed') 'Successful second deploy status was not reported.'
    Assert-True ($stage.liveLyricAlignment.secondDeploymentAttempted) 'Second deployment was not recorded.'

    $case = New-MockCase $tempRoot 'unchanged' $base
    $stage = Invoke-MockStage $case $node $deployScript $alignmentScript
    Assert-Calls $case 'discover,deploy,run'
    Assert-True ($stage.liveLyricAlignment.status -eq 'no-local-changes') 'No-change run returned an unexpected status.'
    Assert-True (-not $stage.liveLyricAlignment.secondDeploymentAttempted) 'No-change run attempted a second deploy.'

    $config = @{} + $base; $config.pendingReview = $true
    $case = New-MockCase $tempRoot 'pending-review' $config
    $stage = Invoke-MockStage $case $node $deployScript $alignmentScript
    Assert-Calls $case 'deploy'
    Assert-True ($stage.liveLyricAlignment.status -eq 'skipped-pending-review') 'Pending review did not skip alignment.'

    $config = @{} + $base; $config.noDeploy = $true
    $case = New-MockCase $tempRoot 'no-deploy' $config
    $stage = Invoke-MockStage $case $node $deployScript $alignmentScript
    Assert-Calls $case 'deploy'
    Assert-True ($stage.liveLyricAlignment.status -eq 'skipped-no-deploy') 'Preflight-only run did not skip alignment.'

    $config = @{} + $base; $config.failRun = $true
    $case = New-MockCase $tempRoot 'protection-failure' $config
    $failed = $false
    try { Invoke-MockStage $case $node $deployScript $alignmentScript | Out-Null } catch { $failed = $true }
    Assert-True $failed 'Protection/apply failure was swallowed.'
    Assert-Calls $case 'discover,deploy,run'

    $config = @{} + $base; $config.localChanges = $true; $config.secondDeploymentFails = $true
    $case = New-MockCase $tempRoot 'second-deploy-failure' $config
    $failed = $false
    try { Invoke-MockStage $case $node $deployScript $alignmentScript | Out-Null } catch { $failed = $_.Exception.Message -match 'Second deployment after live lyric alignment failed' }
    Assert-True $failed 'Second deployment failure was not propagated clearly.'
    Assert-Calls $case 'discover,deploy,run,deploy'

    $wrapperPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'run_scheduled_song_pipeline.ps1'
    $wrapper = Get-Content -LiteralPath $wrapperPath -Raw -Encoding UTF8
    Assert-True ($wrapper -match '\[switch\]\$LiveLyricAlignment\s*=\s*\$true') 'Scheduled live alignment must be enabled by default.'
    Assert-True ($wrapper -match '\$parameters\.LiveLyricAlignment = \[bool\]\$LiveLyricAlignment') 'Scheduled wrapper does not forward both enabled and explicit opt-out values.'

    [ordered]@{
        ok = $true
        tests = 7
        scenarios = @('no-new-songs', 'two-deploy-order', 'no-change-single-deploy', 'pending-review-skip', 'no-deploy-skip', 'protection-failure-no-second-deploy', 'second-deploy-failure-propagates')
        realAsrOrDeployment = $false
    } | ConvertTo-Json -Depth 4
} finally {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
}
