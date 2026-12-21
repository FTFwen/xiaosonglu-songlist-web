#Requires -Version 5.1
$ErrorActionPreference = 'Stop'
$tools = Split-Path -Parent $PSScriptRoot
. (Join-Path $tools 'deploy_git_helpers.ps1')

function Invoke-TestGit {
    & git @args
    if ($LASTEXITCODE -ne 0) { throw "Test Git command failed with exit $LASTEXITCODE." }
}

function Assert-Rejected {
    param([string]$Label, [string]$Pattern, [scriptblock]$Action)

    try {
        & $Action | Out-Null
    } catch {
        if ($_.Exception.Message -notmatch $Pattern) { throw }
        Write-Output "PASS $Label"
        return
    }
    throw "Expected deployment rejection: $Label"
}

$tempRoot = (Resolve-Path -LiteralPath $env:TEMP).Path
$testRoot = Join-Path $tempRoot ('xsl-deploy-git-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null
try {
    $remote = Join-Path $testRoot 'remote.git'
    $publisher = Join-Path $testRoot 'publisher'
    $checkout = Join-Path $testRoot 'checkout'
    Invoke-TestGit init -q --bare -b main $remote
    Invoke-TestGit init -q -b main $publisher
    Invoke-TestGit -C $publisher -c user.name=Test -c user.email=test@example.invalid commit -qm First --allow-empty
    Invoke-TestGit -C $publisher push -q $remote main
    Invoke-TestGit clone -q $remote $checkout
    $firstCommit = Invoke-TestGit -C $checkout rev-parse HEAD
    if ((Assert-DeploymentGitCurrent -Root $checkout) -ne $firstCommit) { throw 'Expected the current checkout to pass.' }
    Write-Output 'PASS current checkout'

    Invoke-TestGit -C $publisher -c user.name=Test -c user.email=test@example.invalid commit -qm Second --allow-empty
    Invoke-TestGit -C $publisher push -q $remote main
    if ((Invoke-TestGit -C $checkout rev-parse origin/main) -ne $firstCommit) { throw 'Expected the local tracking ref to remain stale.' }
    Assert-Rejected 'stale checkout with matching cached tracking ref' 'differs from origin/main' {
        Assert-DeploymentGitCurrent -Root $checkout
    }
    Assert-Rejected 'main deploy rejects stale checkout before build' 'differs from origin/main' {
        & (Join-Path $tools 'deploy_web.ps1') -Root $checkout -Deploy -NoProcessExit
    }

    Invoke-TestGit -C $checkout pull -q --ff-only
    Assert-Rejected 'missing ECS stage revision' 'no Git revision' {
        Get-EcsStageCommit -Root $checkout
    }
    New-Item -ItemType Directory -Path (Join-Path $checkout '.wrangler') | Out-Null
    Set-Content -LiteralPath (Join-Path $checkout '.wrangler\deploy-stage.commit') -Encoding ASCII -Value $firstCommit
    Assert-Rejected 'ECS rejects stale stage with current checkout' 'prepared commit .* differs' {
        & (Join-Path $tools 'sync_ecs_mirror.ps1') -Root $checkout
    }

    Invoke-TestGit -C $checkout -c user.name=Test -c user.email=test@example.invalid commit -qm Unpushed --allow-empty
    Assert-Rejected 'unpushed checkout' 'differs from origin/main' {
        Assert-DeploymentGitCurrent -Root $checkout
    }
    Invoke-TestGit -C $checkout remote set-url origin (Join-Path $testRoot 'unavailable.git')
    Assert-Rejected 'unreachable remote' 'cannot verify origin' {
        Assert-DeploymentGitCurrent -Root $checkout
    }
    Invoke-TestGit -C $remote update-ref -d refs/heads/main
    Invoke-TestGit -C $checkout remote set-url origin $remote
    Assert-Rejected 'missing remote main' 'cannot verify origin' {
        Assert-DeploymentGitCurrent -Root $checkout
    }
} finally {
    $resolved = (Resolve-Path -LiteralPath $testRoot).Path
    if ((Split-Path -Parent $resolved) -eq $tempRoot -and (Split-Path -Leaf $resolved) -match '^xsl-deploy-git-test-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
