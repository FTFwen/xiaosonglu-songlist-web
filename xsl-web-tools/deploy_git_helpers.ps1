function Assert-DeploymentGitCurrent {
    param(
        [Parameter(Mandatory = $true)][string]$Root,
        [string]$ExpectedCommit
    )

    $git = (Get-Command git -CommandType Application -ErrorAction Stop).Source
    $remoteRef = 'refs/heads/main'
    # Windows PowerShell 5.1 can throw on native stderr under Stop, even when redirected.
    $ErrorActionPreference = 'Continue'
    $previousPrompt = $env:GIT_TERMINAL_PROMPT
    try {
        $env:GIT_TERMINAL_PROMPT = '0'
        $remote = @(& $git -C $Root ls-remote --exit-code origin $remoteRef 2>$null)
        $remoteExit = $LASTEXITCODE
    } finally {
        $env:GIT_TERMINAL_PROMPT = $previousPrompt
    }
    if ($remoteExit -ne 0 -or $remote.Count -ne 1 -or $remote[0] -notmatch '^([0-9a-f]{40}|[0-9a-f]{64})\trefs/heads/main$') {
        throw "Deployment blocked: cannot verify origin/$remoteRef (Git exit $remoteExit)."
    }
    $remoteCommit = $Matches[1]
    $head = & $git -C $Root rev-parse --verify HEAD 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $head) { throw 'Deployment blocked: cannot resolve local Git HEAD.' }
    if ($head -ne $remoteCommit) {
        throw "Deployment blocked: local HEAD $head differs from origin/main $remoteCommit. Synchronize with Git before deploying."
    }
    if ($ExpectedCommit -and $head -ne $ExpectedCommit) {
        throw "Deployment blocked: prepared commit $ExpectedCommit differs from current HEAD $head. Rebuild the deployment stage."
    }
    return $head
}

function Get-EcsStageCommit {
    param([Parameter(Mandatory = $true)][string]$Root)

    $commitPath = Join-Path $Root '.wrangler\deploy-stage.commit'
    if (-not (Test-Path -LiteralPath $commitPath -PathType Leaf)) {
        throw 'Deployment blocked: ECS stage has no Git revision. Rebuild it with deploy_web.ps1.'
    }
    $commit = (Get-Content -LiteralPath $commitPath -Raw -Encoding ASCII).Trim()
    if ($commit -notmatch '^(?:[0-9a-f]{40}|[0-9a-f]{64})$') {
        throw 'Deployment blocked: ECS stage has an invalid Git revision. Rebuild it with deploy_web.ps1.'
    }
    return $commit
}
