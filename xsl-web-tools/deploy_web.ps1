[CmdletBinding()]
param(
    [switch]$Deploy,
    [switch]$Force,
    [switch]$AllowOAuth,
    [switch]$NoProcessExit,
    [ValidateRange(1, 8)]
    [int]$DeployAttempts = 5,
    [ValidateRange(1, 900)]
    [int]$RetryBaseSeconds = 30,
    [ValidateRange(1, 1800)]
    [int]$RetryMaxSeconds = 300,
    [string]$WranglerVersion = '4.130.0',
    [ValidateRange(1, 48)]
    [int]$VerifyAttempts = 20,
    [ValidateRange(1, 120)]
    [int]$VerifyDelaySeconds = 15,
    [string]$VerifyBaseUrl = 'https://viridis.love',
    [string]$HttpsProxy = '',
    [string]$ClashController = '',
    [string]$ClashProxyGroup = '',
    [string]$ClashProxyChoice = '',
    [string]$ProjectName = 'xsl-songlist',
    [string]$Branch = 'main',
    [string]$Root = '',
    # viridis.love is served by nginx on the Aliyun ECS from a local mirror, because
    # the ECS -> Cloudflare hop is far too slow for large files. Refresh that mirror
    # after every successful upload so the site never lags a deployment.
    [switch]$SkipEcsMirror,
    [switch]$CommittedOnly
)

$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1 resolves $PSScriptRoot to an empty string inside a param()
# default expression, so the root has to be resolved here in the script body.
if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }
$rootPath = (Resolve-Path $Root).Path
$verificationHelpersPath = Join-Path $PSScriptRoot 'deploy_verification_helpers.ps1'
if (-not (Test-Path -LiteralPath $verificationHelpersPath -PathType Leaf)) { throw 'Deployment verification helpers are missing.' }
. $verificationHelpersPath
. (Join-Path $PSScriptRoot 'deploy_git_helpers.ps1')
$releaseCommit = if ($Deploy) { Assert-DeploymentGitCurrent -Root $rootPath }
if ($CommittedOnly) {
    $committedGuardPaths = @(
        'wrangler.toml',
        'data/xiaosonglu/audio_index.json',
        'data/xiaosonglu/audio_asset_baseline.json',
        'data/xiaosonglu/song_catalog.json'
    )
    $guardDirty = @(& git -C $rootPath status --porcelain -- @committedGuardPaths)
    if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect committed deployment manifests.' }
    if ($guardDirty.Count -gt 0) {
        throw "CommittedOnly deployment blocked: release manifest/config has uncommitted local changes ($($guardDirty -join '; '))."
    }
}
$clashValuesPresent = @($ClashController, $ClashProxyGroup, $ClashProxyChoice) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
$manageClashRoute = $clashValuesPresent.Count -gt 0
if ($manageClashRoute -and $clashValuesPresent.Count -ne 3) {
    throw 'ClashController, ClashProxyGroup and ClashProxyChoice must be supplied together.'
}
if ($manageClashRoute -and [string]::IsNullOrWhiteSpace($HttpsProxy)) {
    throw 'Managed Clash routing requires HttpsProxy so Wrangler uses that local proxy explicitly.'
}

# Direct deployment is supported, so it must fail closed on stale song derivations or
# workshop mirrors just like the scheduled wrapper does.
$nodeCommand = (Get-Command node -ErrorAction Stop).Source
$powershellCommand = (Get-Command powershell.exe -ErrorAction Stop).Source
if (-not $CommittedOnly) {
    & $nodeCommand (Join-Path $rootPath 'scripts\build_xiaosonglu_song_data.mjs') '--root' $rootPath '--check' | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Song-data build check failed; rebuild before deployment.' }
    & $nodeCommand (Join-Path $rootPath 'scripts\validate_song_data.mjs') '--root' $rootPath | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Song-data validation failed; refusing deployment.' }
    & $powershellCommand '-NoProfile' '-ExecutionPolicy' 'Bypass' '-File' (Join-Path $rootPath 'xsl-web-tools\sync_workspace_data.ps1') '-Check' '-Root' $rootPath | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Workshop data mirror check failed; synchronize before deployment.' }
}

# Populated after a successful upload when the ECS mirror is refreshed.
$ecsMirror = $null

# viridis.love is served by nginx on the ECS from a local mirror, so the bytes the public
# gate sees only match the stage AFTER that mirror is refreshed. The refresh therefore has
# to run before the gate; otherwise the gate compares the new stage against the previous
# mirror generation and fails no matter how healthy the upload was.
function Invoke-EcsMirrorRefresh {
    param(
        [Parameter(Mandatory = $true)][string]$Root,
        [Parameter(Mandatory = $true)][string]$PowershellPath
    )
    $lines = New-Object System.Collections.Generic.List[string]
    $mirrorScript = Join-Path $PSScriptRoot 'sync_ecs_mirror.ps1'
    if (-not (Test-Path -LiteralPath $mirrorScript -PathType Leaf)) {
        $lines.Add('WARNING: ECS mirror helper missing; viridis.love may serve stale bytes.')
        return [ordered]@{ ok = $false; exitCode = $null; error = 'sync_ecs_mirror.ps1 is missing'; output = $lines.ToArray() }
    }
    try {
        $mirrorOutput = @(& $PowershellPath '-NoProfile' '-NonInteractive' '-ExecutionPolicy' 'Bypass' '-File' $mirrorScript '-Root' $Root 2>&1 | ForEach-Object { $_.ToString() })
        $mirrorExit = $LASTEXITCODE
        foreach ($line in $mirrorOutput) { $lines.Add($line) }
        if ($mirrorExit -ne 0) {
            $lines.Add('WARNING: ECS mirror refresh failed; viridis.love may serve stale bytes until it succeeds.')
        }
        return [ordered]@{ ok = $mirrorExit -eq 0; exitCode = $mirrorExit; output = $lines.ToArray() }
    } catch {
        $lines.Add("WARNING: ECS mirror refresh threw: $($_.Exception.Message)")
        return [ordered]@{ ok = $false; exitCode = $null; error = $_.Exception.Message; output = $lines.ToArray() }
    }
}
# True once wrangler has published a snapshot, even if the post-deploy gate then
# fails (that gate re-downloads from Cloudflare and can trip on a truncated body).
$uploadPublished = $false

# Serialize preparation and remote publication. The stage directory is intentionally reused
# across retries, so two invocations must never delete/rebuild it concurrently.
$deployLockPath = Join-Path $rootPath 'data\xiaosonglu\_pages_deploy.lock'
$script:deployLockStream = $null
function Release-DeployLock {
    if ($script:deployLockStream) {
        $script:deployLockStream.Dispose()
        $script:deployLockStream = $null
    }
}
trap {
    # Dispose inline: this trap can fire from a nested scope that cannot resolve
    # the script's functions, which would mask the real error with CommandNotFound.
    if ($script:deployLockStream) {
        try { $script:deployLockStream.Dispose() } catch { }
        $script:deployLockStream = $null
    }
    Write-Host ('DEPLOY FAILED: ' + $_.Exception.Message)
    throw $_
}
try {
    $script:deployLockStream = [System.IO.File]::Open(
        $deployLockPath,
        [System.IO.FileMode]::OpenOrCreate,
        [System.IO.FileAccess]::ReadWrite,
        [System.IO.FileShare]::None
    )
} catch [System.IO.IOException] {
    throw 'Another Pages deployment is already preparing or uploading this workspace.'
}

function Get-ValidatedLocalClashBaseUri {
    param([string]$Controller)
    $uri = $null
    if (-not [Uri]::TryCreate($Controller, [UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -ne 'http' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) {
        throw 'ClashController must be an absolute local HTTP URL without credentials, query or fragment.'
    }
    if ($uri.Host -notin @('127.0.0.1', 'localhost', '::1')) {
        throw 'ClashController is restricted to the loopback interface.'
    }
    return $uri.AbsoluteUri.TrimEnd('/')
}

function Set-LocalClashProxyChoice {
    param(
        [string]$Controller,
        [string]$Group,
        [string]$Choice,
        [switch]$ReturnPrevious
    )
    $base = Get-ValidatedLocalClashBaseUri -Controller $Controller
    if ([string]::IsNullOrWhiteSpace($Group) -or [string]::IsNullOrWhiteSpace($Choice)) {
        throw 'ClashProxyGroup and ClashProxyChoice are both required when ClashController is set.'
    }
    # Keep the Task Scheduler command line ASCII-safe. __AUTO__ resolves to the
    # four Unicode code points for Clash's standard automatic selector name.
    $resolvedChoice = if ($Choice -eq '__AUTO__') {
        -join @([char]0x81EA, [char]0x52A8, [char]0x9009, [char]0x62E9)
    } else { $Choice }
    $groupUri = "$base/proxies/$([Uri]::EscapeDataString($Group))"
    $client = New-Object System.Net.WebClient
    try {
        $raw = $client.DownloadData($groupUri)
        $proxy = ([Text.Encoding]::UTF8.GetString($raw) | ConvertFrom-Json)
        if (-not $proxy -or [string]::IsNullOrWhiteSpace([string]$proxy.now)) { throw 'The selected Clash proxy group is unavailable.' }
        $previous = [string]$proxy.now
        if (@($proxy.all) -notcontains $resolvedChoice) { throw 'The requested Clash proxy choice is not available in the selected group.' }
        if ($previous -ne $resolvedChoice) {
            $client.Headers[[System.Net.HttpRequestHeader]::ContentType] = 'application/json; charset=utf-8'
            $body = [Text.Encoding]::UTF8.GetBytes((@{ name = $resolvedChoice } | ConvertTo-Json -Compress))
            [void]$client.UploadData($groupUri, 'PUT', $body)
        }
        if ($ReturnPrevious) { return $previous }
    } finally {
        $client.Dispose()
    }
}

function Test-WranglerReportedFailure {
    param([string[]]$Lines)
    $text = ($Lines -join "`n")
    return $text -match '(?i)failed to upload files|a request to the cloudflare api.+failed|a file or directory could not be found|fatalerror|invalid access token|authentication error|invalid account id|permission denied|project.+not found|error:.*(?:ENOENT|EACCES|ECONN|ETIMEDOUT)'
}

function Test-RetryableWranglerFailure {
    param([string[]]$Lines)
    $text = ($Lines -join "`n")
    if ($text -match '(?i)invalid access token|authentication error|incorrect permissions|permission denied|invalid account|project.+not found') {
        return $false
    }
    return $text -match '(?i)failed to upload files|too many bulk operations|expired jwt|rate.?limit|\b408\b|\b429\b|\b5(?:00|02|03|04|22|24)\b|ENOENT|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR|fetch failed|network|socket|connection.*(?:closed|reset|timed out)'
}

function Invoke-PublicCurl {
    param(
        [string]$Uri,
        [string]$OutputPath,
        [int]$MaxTimeSeconds = 45,
        [string]$Range = '',
        [string]$HeaderPath = ''
    )
    $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if (-not $curl) { throw 'curl.exe is required for bounded online deployment verification.' }
    $curlArgs = @('--fail', '--silent', '--show-error', '--location', '--connect-timeout', '15', '--max-time', [string]$MaxTimeSeconds, '-H', 'Cache-Control: no-cache', '--output', $OutputPath, '--write-out', '%{http_code}')
    if (-not [string]::IsNullOrWhiteSpace($HeaderPath)) { $curlArgs += @('--dump-header', $HeaderPath) }
    if (-not [string]::IsNullOrWhiteSpace($Range)) { $curlArgs += @('--range', $Range) }
    $statusText = (& $curl.Source @curlArgs $Uri 2>$null | Out-String).Trim()
    $code = $LASTEXITCODE
    if ($code -ne 0 -or $statusText -notmatch '^2\d\d$') {
        throw "public request failed (curl=$code, http=$statusText)"
    }
    return [int]$statusText
}

function Test-PublicDeployment {
    param(
        [string]$BaseUrl,
        [hashtable]$ExpectedAudio,
        [int]$ExpectedSongCount,
        [hashtable]$ExpectedStaticHashes,
        [hashtable]$ExpectedVersionedAudio,
        [bool]$RequireByteRanges = $true
    )
    $base = $BaseUrl.TrimEnd('/')
    $stamp = [DateTime]::UtcNow.Ticks
    $audioTemp = [IO.Path]::GetTempFileName()
    $catalogTemp = [IO.Path]::GetTempFileName()
    $sampleTemp = [IO.Path]::GetTempFileName()
    $sampleHeaderTemp = [IO.Path]::GetTempFileName()
    $buttonsTemp = [IO.Path]::GetTempFileName()
    $staticTemps = @()
    $versionedAudioTemps = @()
    $normalizedAnalyticsHtmlCount = 0
    try {
        $audioStatus = Invoke-PublicCurl -Uri "$base/data/xiaosonglu/audio_index.json?xsl_verify=$stamp" -OutputPath $audioTemp
        $onlineAudio = Get-Content -LiteralPath $audioTemp -Raw -Encoding UTF8 | ConvertFrom-Json
        $onlineProperties = @($onlineAudio.audios.PSObject.Properties)
        if ([int]$onlineAudio.count -ne $ExpectedAudio.Count -or $onlineProperties.Count -ne $ExpectedAudio.Count) {
            throw "online audio count mismatch: expected $($ExpectedAudio.Count), got $($onlineProperties.Count)"
        }
        foreach ($property in $ExpectedAudio.GetEnumerator()) {
            $onlineProperty = $onlineAudio.audios.PSObject.Properties[$property.Key]
            if (-not $onlineProperty -or [string]$onlineProperty.Value -ne [string]$property.Value) {
                $actual = if ($onlineProperty) { [string]$onlineProperty.Value } else { '<missing>' }
                throw "online audio mapping mismatch for '$($property.Key)': expected '$($property.Value)', got '$actual'"
            }
        }

        $catalogStatus = Invoke-PublicCurl -Uri "$base/data/xiaosonglu/song_catalog.json?xsl_verify=$stamp" -OutputPath $catalogTemp
        $catalog = Get-Content -LiteralPath $catalogTemp -Raw -Encoding UTF8 | ConvertFrom-Json
        $onlineSongCount = @($catalog.songs).Count
        if ($onlineSongCount -ne $ExpectedSongCount) { throw "online song count mismatch: expected $ExpectedSongCount, got $onlineSongCount" }

        # Exercise Range on the largest fully specified audio; a 200/full-file response
        # must never satisfy this streaming check. A 206 that carries the exact requested
        # slice plus an exact Content-Range total is itself direct proof that byte ranges
        # are honoured, and it is stronger evidence than the advisory Accept-Ranges header:
        # the production domain answers a ranged GET with 206 + Content-Range while
        # advertising Accept-Ranges only on the full 200/HEAD response, so requiring that
        # header on the 206 response would reject a correctly ranged deployment.
        $sampleEntry = @($ExpectedVersionedAudio.GetEnumerator() | Sort-Object { [long]$_.Value.bytes } -Descending | Select-Object -First 1)[0]
        $samplePath = [string]$sampleEntry.Value.publicPath
        if ([string]::IsNullOrWhiteSpace($samplePath)) { throw 'local expected audio map has no sample path' }
        $sampleSeparator = if ($samplePath.Contains('?')) { '&' } else { '?' }
        $sampleStatus = Invoke-PublicCurl -Uri "${base}/${samplePath}${sampleSeparator}xsl_verify=$stamp" -OutputPath $sampleTemp -MaxTimeSeconds 90 -Range '0-31' -HeaderPath $sampleHeaderTemp
        $sampleBytes = [IO.File]::ReadAllBytes($sampleTemp)
        $sampleHeaders = Get-Content -LiteralPath $sampleHeaderTemp -Raw -Encoding ASCII
        $expectedSampleLength = [long]$sampleEntry.Value.bytes
        if ($RequireByteRanges) {
            if ($sampleStatus -ne 206 -or $sampleBytes.Length -ne 32) { throw "online sample audio range mismatch: expected HTTP 206 and 32 bytes, got HTTP $sampleStatus and $($sampleBytes.Length) bytes" }
            if ($sampleHeaders -notmatch "(?im)^Content-Range:\s*bytes\s+0-31/$expectedSampleLength\s*$") { throw 'online sample audio returned an invalid Content-Range header' }
        } elseif ($sampleStatus -eq 206 -and $sampleBytes.Length -ne 32) {
            throw "online sample audio returned an inconsistent partial response: $($sampleBytes.Length) bytes"
        }
        if ($sampleBytes.Length -lt 12 -or $sampleBytes[4] -ne 0x66 -or $sampleBytes[5] -ne 0x74 -or $sampleBytes[6] -ne 0x79 -or $sampleBytes[7] -ne 0x70) { throw 'online sample audio is not a valid M4A response' }

        foreach ($entry in $ExpectedStaticHashes.GetEnumerator()) {
            $temp = [IO.Path]::GetTempFileName()
            $staticTemps += $temp
            Invoke-PublicCurl -Uri "${base}/$($entry.Key)?xsl_verify=$stamp" -OutputPath $temp | Out-Null
            $actualHash = (Get-FileHash -LiteralPath $temp -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actualHash -ne [string]$entry.Value) {
                $isHtml = [string]$entry.Key -match '(?i)\.html$'
                if ($isHtml -and (Test-CloudflareAnalyticsHtmlEquivalent -Path $temp -ExpectedHash ([string]$entry.Value))) {
                    $normalizedAnalyticsHtmlCount++
                } else {
                    throw "online static payload hash mismatch: $($entry.Key)"
                }
            }
        }
        foreach ($entry in $ExpectedVersionedAudio.GetEnumerator()) {
            $spec = $entry.Value
            $temp = [IO.Path]::GetTempFileName()
            $versionedAudioTemps += $temp
            $publicPath = [string]$spec.publicPath
            $separator = if ($publicPath.Contains('?')) { '&' } else { '?' }
            Invoke-PublicCurl -Uri "${base}/${publicPath}${separator}xsl_verify=$stamp" -OutputPath $temp -MaxTimeSeconds 120 | Out-Null
            $actualFile = Get-Item -LiteralPath $temp
            if ($actualFile.Length -ne [long]$spec.bytes) { throw "online versioned audio size mismatch: $($entry.Key)" }
            $actualHash = (Get-FileHash -LiteralPath $temp -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actualHash -ne [string]$spec.sha256) { throw "online versioned audio hash mismatch: $($entry.Key)" }
        }

        $buttonsStatus = Invoke-PublicCurl -Uri "$base/buttons/?xsl_verify=$stamp" -OutputPath $buttonsTemp
        return [ordered]@{
            ok = $true
            baseUrl = $base
            audioCount = $onlineProperties.Count
            songCount = $onlineSongCount
            audioIndexStatus = $audioStatus
            catalogStatus = $catalogStatus
            sampleStatus = $sampleStatus
            staticPayloadsVerified = $ExpectedStaticHashes.Count
            cloudflareAnalyticsHtmlNormalized = $normalizedAnalyticsHtmlCount
            versionedAudioVerified = $ExpectedVersionedAudio.Count
            buttonsStatus = $buttonsStatus
        }
    } catch {
        $reason = ([string]$_.Exception.Message) -replace 'https?://[^\s"'']+', '[url]'
        return [ordered]@{ ok = $false; baseUrl = $base; reason = $reason }
    } finally {
        foreach ($temp in @($audioTemp, $catalogTemp, $sampleTemp, $sampleHeaderTemp, $buttonsTemp) + $staticTemps + $versionedAudioTemps) { Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue }
    }
}

function Wait-PublicDeployment {
    param(
        [string]$PrimaryBaseUrl,
        [string]$AdditionalBaseUrl,
        [hashtable]$ExpectedAudio,
        [int]$ExpectedSongCount,
        [hashtable]$ExpectedStaticHashes,
        [hashtable]$ExpectedVersionedAudio,
        [int]$Attempts,
        [int]$DelaySeconds
    )
    $bases = @($PrimaryBaseUrl.TrimEnd('/'))
    if (-not [string]::IsNullOrWhiteSpace($AdditionalBaseUrl)) {
        $additional = $AdditionalBaseUrl.TrimEnd('/')
        if ($bases -notcontains $additional) { $bases += $additional }
    }
    $lastChecks = @()
    for ($checkAttempt = 1; $checkAttempt -le $Attempts; $checkAttempt++) {
        $lastChecks = @($bases | ForEach-Object {
            # The custom production domain must support seeking. Cloudflare's pages.dev
            # alias currently ignores Range, so validate its content without making that
            # provider limitation block an otherwise healthy custom-domain deployment.
            $requireByteRanges = ([string]$_).TrimEnd('/') -eq $PrimaryBaseUrl.TrimEnd('/')
            Test-PublicDeployment -BaseUrl $_ -ExpectedAudio $ExpectedAudio -ExpectedSongCount $ExpectedSongCount -ExpectedStaticHashes $ExpectedStaticHashes -ExpectedVersionedAudio $ExpectedVersionedAudio -RequireByteRanges $requireByteRanges
        })
        $failing = @($lastChecks | Where-Object { -not $_.ok })
        # The pages.dev alias serves the same asset set as the custom domain, and the
        # alias sometimes times out on large files (curl 28 / http 200 truncated). A
        # transport failure there says nothing about content, so only a content
        # mismatch on the alias may block the deployment.
        $blocking = @($failing | Where-Object {
            $isAlias = ([string]$_.baseUrl).TrimEnd('/') -ne $PrimaryBaseUrl.TrimEnd('/')
            if (-not $isAlias) { return $true }
            return ([string]$_.reason) -notmatch 'public request failed'
        })
        if ($blocking.Count -eq 0) {
            return [ordered]@{ ok = $true; attempts = $checkAttempt; checks = $lastChecks; advisory = $failing }
        }
        if ($checkAttempt -lt $Attempts) { Start-Sleep -Seconds $DelaySeconds }
    }
    return [ordered]@{ ok = $false; attempts = $Attempts; checks = $lastChecks }
}
$configPath = Join-Path $rootPath 'wrangler.toml'
$functionsPath = Join-Path $rootPath 'functions'
if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { throw 'wrangler.toml is required; refusing static-only deployment.' }
if (-not (Test-Path -LiteralPath $functionsPath -PathType Container)) { throw 'functions/ is required; refusing static-only deployment.' }
$configText = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8
if ($configText -notmatch '(?m)^\s*pages_build_output_dir\s*=') { throw 'wrangler.toml has no pages_build_output_dir.' }
if ($configText -notmatch '(?m)^\s*\[\[r2_buckets\]\]') { throw 'wrangler.toml has no R2 binding; refusing deployment.' }

# Song audio is intentionally ignored by Git, but every Pages deployment must still carry it.
$audioIndexPath = Join-Path $rootPath 'data\xiaosonglu\audio_index.json'
$audioBaselinePath = Join-Path $rootPath 'data\xiaosonglu\audio_asset_baseline.json'
if (-not (Test-Path -LiteralPath $audioIndexPath -PathType Leaf)) { throw 'audio_index.json is required.' }
if (-not (Test-Path -LiteralPath $audioBaselinePath -PathType Leaf)) { throw 'The durable audio asset baseline is missing; refusing deployment.' }
$audioIndex = Get-Content -LiteralPath $audioIndexPath -Raw -Encoding UTF8 | ConvertFrom-Json
$audioProperties = @($audioIndex.audios.PSObject.Properties)
if ($audioProperties.Count -eq 0) { throw 'audio_index.json must contain a non-empty audios object.' }
if ([int]$audioIndex.count -ne $audioProperties.Count) { throw 'audio_index.json count does not match its audios entries.' }
$audioRelativePaths = @()
foreach ($property in $audioProperties) {
    $rawPath = [string]$property.Value
    if ($rawPath -notmatch '^assets/audio/[A-Za-z0-9][A-Za-z0-9._-]*\.m4a\?v=[0-9a-f]{12,64}$') { throw "Unsafe or non-hash-versioned audio path in audio_index.json: $rawPath" }
    $audioRelativePaths += $rawPath.Split('?')[0].Replace('/', '\')
}
$audioRelativePaths = @($audioRelativePaths | Sort-Object -Unique)
if ($audioRelativePaths.Count -ne $audioProperties.Count) { throw 'audio_index.json contains duplicate or colliding audio targets.' }
$expectedAudioMap = @{}
foreach ($property in $audioProperties) {
    $expectedAudioMap[$property.Name] = ([string]$property.Value).Replace('\', '/')
}
$catalogPath = Join-Path $rootPath 'data\xiaosonglu\song_catalog.json'
if (-not (Test-Path -LiteralPath $catalogPath -PathType Leaf)) { throw 'song_catalog.json is required.' }
$catalogForVerification = Get-Content -LiteralPath $catalogPath -Raw -Encoding UTF8 | ConvertFrom-Json
$expectedSongCount = @($catalogForVerification.songs).Count
if ($expectedSongCount -le 0) { throw 'song_catalog.json must contain songs.' }
$audioBaseline = Get-Content -LiteralPath $audioBaselinePath -Raw -Encoding UTF8 | ConvertFrom-Json
$baselineProperties = @($audioBaseline.files.PSObject.Properties)
if ($baselineProperties.Count -eq 0 -or [int]$audioBaseline.count -ne $baselineProperties.Count) { throw 'Durable audio baseline is empty or has an invalid count.' }
$baselineHashes = @{}
$baselineSizes = @{}
foreach ($property in $baselineProperties) {
    $rawPath = [string]$property.Name
    if ($rawPath -notmatch '^assets/audio/[A-Za-z0-9][A-Za-z0-9._-]*\.m4a$') { throw "Unsafe path in durable audio baseline: $rawPath" }
    $relative = $rawPath.Replace('/', '\')
    if ($baselineHashes.ContainsKey($relative)) { throw "Duplicate path in durable audio baseline: $rawPath" }
    $baselineHashes[$relative] = [string]$property.Value.sha256
    $baselineSizes[$relative] = [long]$property.Value.bytes
}
$baselineDifference = @(Compare-Object -ReferenceObject @($audioRelativePaths) -DifferenceObject @($baselineHashes.Keys))
if ($baselineDifference.Count -gt 0) { throw 'audio_index.json differs from the durable audio baseline; explicitly review and adopt the new set first.' }
foreach ($property in $audioProperties) {
    $rawPath = ([string]$property.Value).Replace('\', '/')
    if ($rawPath -match '\?v=([0-9a-f]{12,64})$') {
        $relative = $rawPath.Split('?')[0].Replace('/', '\')
        $version = $Matches[1]
        if (-not ([string]$baselineHashes[$relative]).StartsWith($version, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Audio cache version does not match the adopted SHA-256 for '$($property.Name)'."
        }
    }
}
$audioRootPath = Join-Path $rootPath 'assets\audio'
if (-not (Test-Path -LiteralPath $audioRootPath -PathType Container)) { throw 'assets/audio is missing; run tools/sync_song_audio_assets.py before deploying.' }
$audioRootItem = Get-Item -LiteralPath $audioRootPath
if (($audioRootItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'assets/audio must not be a link or reparse point.' }
$audioSourceHashes = @{}
foreach ($relative in $audioRelativePaths) {
    $source = Join-Path $rootPath $relative
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
        throw "Missing song audio asset $relative; run tools/sync_song_audio_assets.py against a known-good deployment before deploying."
    }
    $item = Get-Item -LiteralPath $source
    if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Song audio asset must not be a link or reparse point: $relative" }
    if ($item.Length -le 0 -or $item.Length -ne $baselineSizes[$relative]) { throw "Song audio asset size mismatch: $relative" }
    $header = @(Get-Content -LiteralPath $source -Encoding Byte -TotalCount 12)
    if ($header.Count -lt 12 -or $header[4] -ne 102 -or $header[5] -ne 116 -or $header[6] -ne 121 -or $header[7] -ne 112) {
        throw "Song audio asset is not an M4A container: $relative"
    }
    $expectedHash = $baselineHashes[$relative]
    if ([string]::IsNullOrWhiteSpace($expectedHash)) { throw "Durable audio baseline has no hash for $relative" }
    $actualHash = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $expectedHash.ToLowerInvariant()) { throw "Song audio hash mismatch: $relative" }
    $audioSourceHashes[$relative] = $actualHash
}

$git = Get-Command git -ErrorAction Stop
$head = (& $git.Source -C $rootPath rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or -not $head) { throw 'Cannot resolve Git HEAD.' }
if ($Deploy -and $head -ne $releaseCommit) { throw 'Deployment blocked: Git HEAD changed during preparation.' }
$workingTreeStatus = @(& $git.Source -C $rootPath status --porcelain --untracked-files=all)

$wranglerRoot = Join-Path $rootPath '.wrangler'
$stagePath = Join-Path $wranglerRoot 'deploy-stage'
$archivePath = Join-Path $wranglerRoot 'deploy-head.tar'
# Project policy: clear all Wrangler cache before every deployment preparation.
if (Test-Path -LiteralPath $wranglerRoot) { Remove-Item -LiteralPath $wranglerRoot -Recurse -Force }
New-Item -ItemType Directory -Path $stagePath -Force | Out-Null
& $git.Source -C $rootPath -c core.autocrlf=false archive --format=tar $head -o $archivePath
if ($LASTEXITCODE -ne 0) { throw 'git archive failed.' }
& tar -xf $archivePath -C $stagePath
if ($LASTEXITCODE -ne 0) { throw 'Extracting deployment baseline failed.' }
Remove-Item -LiteralPath $archivePath -Force

# Overlay only pipeline-owned current outputs. Other dirty/untracked working-tree files stay out of deployment.
# The song-data vocabulary and compatibility files are part of the pipeline
# contract so scheduled deployments carry reviewed tag policy and cache-safe
# canonicalization without requiring a Git commit.
$overlayRelativePaths = @(
    '_headers',
    'index.html',
    '24xsl\index.html',
    'buttons\index.html',
    'memes\index.html',
    'memes\meme-bank.js',
    'memes\meme-bank.css',
    'workshop\index.html',
    'workshop\_headers',
    'workshop\assets\xiaosonglu-kuaile-subset.woff2',
    'css\christmas-skin.css',
    'css\cross-page-player.css',
    'css\midautumn-skin.css',
    'css\motion.css',
    'css\lyrics-pip.css',
    'css\listen-together.css',
    'js\app.js',
    'js\live-status.js',
    'js\lyrics-pip.js',
    'js\midautumn-skin.js',
    'js\motion.js',
    'js\cross-page-player.js',
    'js\shared.js',
    'js\listen-together.js',
    'js\rating.js',
    'workshop\js\main.js',
    'data\xiaosonglu\audio_index.json',
    'data\xiaosonglu\history_index.json',
    'data\xiaosonglu\replay_song_segments.json',
    'data\xiaosonglu\song_catalog.json',
    'data\xiaosonglu\song_cut_index.json',
    'data\xiaosonglu\song_cut_info.json',
    'data\xiaosonglu\song_cut_table.csv',
    'data\xiaosonglu\song_details.json',
    'data\xiaosonglu\song_metadata_overrides.json',
    'data\xiaosonglu\type_tag_registry.json',
    'js\data.js',
    'workshop\data\xiaosonglu\audio_index.json',
    'workshop\data\xiaosonglu\history_index.json',
    'workshop\data\xiaosonglu\song_catalog.json',
    'workshop\data\xiaosonglu\song_cut_info.json',
    'workshop\data\xiaosonglu\song_details.json',
    'workshop\js\data.js',
    'functions\_auth.js',
    'functions\_rating.js',
    'functions\api\data.js',
    'functions\api\live-status.js',
    'functions\api\login.js',
    'functions\api\lyrics\offset.js',
    'functions\api\memes.js',
    'functions\api\audio\[id].js',
    'functions\api\fav\[name].js',
    'functions\api\djxsl\leaderboard.js',
    'functions\api\rating\song.js',
    'buttons\buttons.js'
)
$overlayedSet = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
$overlayed = @()
# Sync skin assets and workshop CSS/JS subtrees cleanly so new/renamed files are always staged
# and deleted legacy files do not survive from HEAD.
$overlaySubtrees = @(
    'assets\christmas',
    'workshop\assets\christmas',
    'workshop\css',
    'workshop\js',
    'djxsl'
)
if (-not $CommittedOnly) {
    foreach ($subtree in $overlaySubtrees) {
        $sourceDir = Join-Path $rootPath $subtree
        if (-not (Test-Path -LiteralPath $sourceDir -PathType Container)) { throw "Required deployment overlay directory is missing: $subtree" }
        $sourceDirItem = Get-Item -LiteralPath $sourceDir
        if (($sourceDirItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "Deployment overlay directory must not be a link or reparse point: $subtree"
        }
        $destDir = Join-Path $stagePath $subtree
        if (Test-Path -LiteralPath $destDir) { Remove-Item -LiteralPath $destDir -Recurse -Force }
        New-Item -ItemType Directory -Path $destDir -Force | Out-Null
        foreach ($file in @(Get-ChildItem -LiteralPath $sourceDir -Recurse -File)) {
            if (($file.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "Deployment overlay file must not be a link or reparse point: $($file.FullName)"
            }
            $relative = $file.FullName.Substring($rootPath.Length + 1)
            if ($relative -like 'djxsl\audio-vault\*' -or $relative -like 'djxsl\cache\*') { continue }
            $destination = Join-Path $stagePath $relative
            $parent = Split-Path -Parent $destination
            if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
            Copy-Item -LiteralPath $file.FullName -Destination $destination -Force
            $normalized = $relative.Replace('\', '/')
            if ($overlayedSet.Add($normalized)) { $overlayed += $normalized }
        }
    }
    foreach ($relative in $overlayRelativePaths) {
        $source = Join-Path $rootPath $relative
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Required deployment overlay is missing: $relative" }
        $destination = Join-Path $stagePath $relative
        $parent = Split-Path -Parent $destination
        if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        Copy-Item -LiteralPath $source -Destination $destination -Force
        $normalized = $relative.Replace('\', '/')
        if ($overlayedSet.Add($normalized)) { $overlayed += $normalized }
    }
}
foreach ($relative in $audioRelativePaths) {
    $source = Join-Path $rootPath $relative
    $destination = Join-Path $stagePath $relative
    $parent = Split-Path -Parent $destination
    if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    Copy-Item -LiteralPath $source -Destination $destination -Force
    $normalized = $relative.Replace('\', '/')
    if ($overlayedSet.Add($normalized)) { $overlayed += $normalized }
}

# Validate the assembled immutable stage, so a concurrent daily build cannot yield a
# mixed overlay even though direct and scheduled entry points use different outer locks.
if (-not $CommittedOnly) {
    foreach ($relative in @(
        'data\xiaosonglu\audio_asset_baseline.json',
        'data\xiaosonglu\ingestion_state.json',
        'data\xiaosonglu\remote_baseline_manifest.json'
    )) {
        Copy-Item -LiteralPath (Join-Path $rootPath $relative) -Destination (Join-Path $stagePath $relative) -Force
    }
}
& $nodeCommand (Join-Path $rootPath 'scripts\build_xiaosonglu_song_data.mjs') '--root' $stagePath '--check' | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Final staged song-data build check failed; refusing deployment.' }
& $nodeCommand (Join-Path $rootPath 'scripts\validate_song_data.mjs') '--root' $stagePath | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Final staged song-data validation failed; refusing deployment.' }
& $powershellCommand '-NoProfile' '-ExecutionPolicy' 'Bypass' '-File' (Join-Path $rootPath 'xsl-web-tools\sync_workspace_data.ps1') '-Check' '-Root' $stagePath | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Final staged workshop mirror check failed; refusing deployment.' }

# Replace the complete lyrics subtree: a HEAD-only track must never survive the
# current worktree snapshot. The helper rejects links/escapes and stages only the
# explicit JSON/LRC/document allowlist plus referenced transient ASR evidence.
$lyricsStageHelper = Join-Path $rootPath 'scripts\stage_lyrics_deploy.mjs'
if (-not $CommittedOnly) {
    $lyricsOverlayJson = & $nodeCommand $lyricsStageHelper "--root=$rootPath" "--stage=$stagePath"
    if ($LASTEXITCODE -ne 0) { throw 'Lyrics deployment overlay failed; refusing deployment.' }
    foreach ($lyricRelative in ($lyricsOverlayJson | ConvertFrom-Json)) { $overlayed += [string]$lyricRelative }
}
& $nodeCommand (Join-Path $rootPath 'scripts\validate_lyrics.mjs') "--root=$stagePath" | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Final staged lyrics validation failed; refusing deployment.' }
& $nodeCommand $lyricsStageHelper "--stage=$stagePath" '--prune-evidence' | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Removing transient staged lyrics evidence failed; refusing deployment.' }

# Defense in depth: downloaded videos, internal docs and transient review files can never enter the stage.
$blockedDirectories = @(
    'assets\video', 'assets\videos', 'data\xiaosonglu\videos',
    'docs', 'scripts', 'xsl-web-tools', 'tools', 'workers', 'djxsl\audio-vault', 'djxsl\cache'
)
foreach ($relative in $blockedDirectories) {
    $candidate = Join-Path $stagePath $relative
    if (Test-Path -LiteralPath $candidate) { Remove-Item -LiteralPath $candidate -Recurse -Force }
}
$blockedFiles = @(
    'GEMINI.md',
    'README.md',
    'data\xiaosonglu\audio_asset_baseline.json',
    'data\xiaosonglu\ingestion_state.json',
    'data\xiaosonglu\remote_baseline_manifest.json'
)
foreach ($relative in $blockedFiles) {
    $candidate = Join-Path $stagePath $relative
    if (Test-Path -LiteralPath $candidate) { Remove-Item -LiteralPath $candidate -Force }
}
Get-ChildItem -LiteralPath $stagePath -Recurse -File | Where-Object {
    $_.Name -like '_danmaku_*' -or $_.Name -like '_candidate_*' -or $_.Name -like '_video_*' -or
    $_.Extension -in @('.mp4', '.webm', '.mkv', '.mov', '.flv')
} | Remove-Item -Force

# Verify the final stage, not merely the working tree examined before archive/copy.
$stageConfigPath = Join-Path $stagePath 'wrangler.toml'
$stageFunctionsPath = Join-Path $stagePath 'functions'
if (-not (Test-Path -LiteralPath $stageConfigPath -PathType Leaf) -or -not (Test-Path -LiteralPath $stageFunctionsPath -PathType Container)) {
    throw 'Final stage lost wrangler.toml or functions/; refusing deployment.'
}
$stageFunctionFiles = @(Get-ChildItem -LiteralPath $stageFunctionsPath -Recurse -File)
if ($stageFunctionFiles.Count -eq 0) { throw 'Final stage has no Pages Function files; refusing static-only deployment.' }
$stageConfigText = Get-Content -LiteralPath $stageConfigPath -Raw -Encoding UTF8
if ($stageConfigText -notmatch '(?m)^\s*pages_build_output_dir\s*=' -or $stageConfigText -notmatch '(?m)^\s*\[\[r2_buckets\]\]') {
    throw 'Final stage lost its Pages output or R2 binding configuration.'
}
$stageAudioRoot = Join-Path $stagePath 'assets\audio'
$stageAudioFiles = @(Get-ChildItem -LiteralPath $stageAudioRoot -Recurse -File -ErrorAction Stop)
if ($stageAudioFiles.Count -ne $audioRelativePaths.Count) { throw "Final stage audio count mismatch: expected $($audioRelativePaths.Count), got $($stageAudioFiles.Count)." }
$stagedAudioCount = 0
foreach ($relative in $audioRelativePaths) {
    $staged = Join-Path $stagePath $relative
    if (-not (Test-Path -LiteralPath $staged -PathType Leaf)) { throw "Final stage is missing song audio: $relative" }
    $item = Get-Item -LiteralPath $staged
    if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0 -or $item.Length -ne $baselineSizes[$relative]) {
        throw "Final staged song audio is invalid: $relative"
    }
    $stagedHash = (Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($stagedHash -ne $audioSourceHashes[$relative]) { throw "Final staged song audio hash mismatch: $relative" }
    $stagedAudioCount++
}

# Preflight check: parse local CSS/JS references from staged HTML entry points and confirm
# every referenced asset exists in the stage and matches the current workspace bytes.
function Assert-StagedHtmlLocalAssets {
    param(
        [Parameter(Mandatory = $true)][string]$StageRoot,
        [Parameter(Mandatory = $true)][string]$WorkspaceRoot,
        [Parameter(Mandatory = $true)][string[]]$HtmlRelativePaths,
        [switch]$SkipWorkspaceHashCheck
    )
    $resolvedStageRoot = [System.IO.Path]::GetFullPath($StageRoot).TrimEnd('\') + '\'
    $assetPattern = '(?i)<(?:link|script)\b[^>]*?\b(?:href|src)\s*=\s*["'']([^"''<>]+\.(?:css|js)(?:\?[^"''<>]*)?)["'']'
    foreach ($htmlRel in $HtmlRelativePaths) {
        $htmlFile = Join-Path $StageRoot $htmlRel.Replace('/', '\')
        if (-not (Test-Path -LiteralPath $htmlFile -PathType Leaf)) {
            throw "Final stage is missing HTML entry point: $htmlRel"
        }
        $htmlContent = Get-Content -LiteralPath $htmlFile -Raw -Encoding UTF8
        $htmlDir = Split-Path -Parent $htmlFile
        $assetMatches = [regex]::Matches($htmlContent, $assetPattern)
        foreach ($m in $assetMatches) {
            $rawRef = $m.Groups[1].Value.Trim()
            if ($rawRef -match '^(?i)(?:https?:|//|data:|blob:)') { continue }
            $cleanRef = ($rawRef.Split('?')[0].Split('#')[0]).Trim()
            if ([string]::IsNullOrWhiteSpace($cleanRef)) { continue }
            $candidatePath = if ($cleanRef.StartsWith('/')) {
                Join-Path $StageRoot ($cleanRef.TrimStart('/').Replace('/', '\'))
            } else {
                Join-Path $htmlDir ($cleanRef.Replace('/', '\'))
            }
            $fullCandidate = [System.IO.Path]::GetFullPath($candidatePath)
            if (-not $fullCandidate.StartsWith($resolvedStageRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
                throw "HTML '$htmlRel' references local asset outside deployment stage: $rawRef"
            }
            $assetRel = $fullCandidate.Substring($resolvedStageRoot.Length).Replace('\', '/')
            if (-not (Test-Path -LiteralPath $fullCandidate -PathType Leaf)) {
                throw "Final stage is missing local CSS/JS asset referenced by '$htmlRel': $assetRel"
            }
            if (-not $SkipWorkspaceHashCheck) {
                $workspaceCandidate = Join-Path $WorkspaceRoot $assetRel.Replace('/', '\')
                if (Test-Path -LiteralPath $workspaceCandidate -PathType Leaf) {
                    $stagedHash = (Get-FileHash -LiteralPath $fullCandidate -Algorithm SHA256).Hash.ToLowerInvariant()
                    $workspaceHash = (Get-FileHash -LiteralPath $workspaceCandidate -Algorithm SHA256).Hash.ToLowerInvariant()
                    if ($stagedHash -ne $workspaceHash) {
                        # git archive uses core.autocrlf=false (LF) while Windows checkouts may have CRLF.
                        # Ignore pure CRLF/LF differences so real content edits are still rejected.
                        $stagedText = [System.IO.File]::ReadAllText($fullCandidate, [System.Text.Encoding]::UTF8).Replace("`r`n", "`n")
                        $workspaceText = [System.IO.File]::ReadAllText($workspaceCandidate, [System.Text.Encoding]::UTF8).Replace("`r`n", "`n")
                        if ($stagedText -ne $workspaceText) {
                            throw "Final stage has stale local CSS/JS asset referenced by '$htmlRel': $assetRel (working tree differs from staged copy)."
                        }
                    }
                }
            }
        }
    }
}
Assert-StagedHtmlLocalAssets -StageRoot $stagePath -WorkspaceRoot $rootPath -HtmlRelativePaths @('index.html', 'buttons/index.html', '24xsl/index.html', 'memes/index.html', 'workshop/index.html', 'djxsl/index.html') -SkipWorkspaceHashCheck:$CommittedOnly

$expectedStaticHashes = @{}
foreach ($relative in @(
    'index.html',
    '24xsl/index.html',
    'buttons/index.html',
    'buttons/buttons.js',
    'memes/index.html',
    'memes/meme-bank.js',
    'memes/meme-bank.css',
    'memes/seed.json',
    'memes/danmaku-stats.json',
    'css/christmas-skin.css',
    'css/cross-page-player.css',
    'css/midautumn-skin.css',
    'css/motion.css',
    'css/listen-together.css',
    'css/lyrics-pip.css',
    'js/app.js',
    'js/live-status.js',
    'js/midautumn-skin.js',
    'js/motion.js',
    'js/cross-page-player.js',
    'js/shared.js',
    'js/listen-together.js',
    'js/rating.js',
    'js/lyrics-pip.js',
    'js/data.js',
    'assets/christmas/avatar_hat.webp',
    'assets/christmas/bg.webp',
    'assets/christmas/hearth_ornament.webp',
    'assets/christmas/pine_bough.webp',
    'workshop/index.html',
    'workshop/css/00-layers.css',
    'workshop/css/01-tokens.css',
    'workshop/css/02-lighting.css',
    'workshop/css/03-grid.css',
    'workshop/css/04-components.css',
    'workshop/css/christmas-skin.css',
    'workshop/css/midautumn-skin.css',
    'workshop/js/midautumn-skin.js',
    'workshop/js/core/app.js',
    'workshop/js/main.js',
    'workshop/js/data.js',
    'data/lyrics/index.json',
    'data/lyrics/coverage.json',
    'data/xiaosonglu/audio_index.json',
    'data/xiaosonglu/history_index.json',
    'data/xiaosonglu/replay_song_segments.json',
    'data/xiaosonglu/song_catalog.json',
    'data/xiaosonglu/song_cut_index.json',
    'data/xiaosonglu/song_cut_info.json',
    'data/xiaosonglu/song_cut_table.csv',
    'data/xiaosonglu/song_details.json',
    'data/xiaosonglu/type_tag_registry.json',
    'workshop/data/xiaosonglu/audio_index.json',
    'workshop/data/xiaosonglu/history_index.json',
    'workshop/data/xiaosonglu/song_catalog.json',
    'workshop/data/xiaosonglu/song_cut_info.json',
    'workshop/data/xiaosonglu/song_details.json',
    'djxsl/index.html',
    'djxsl/css/00-layers.css',
    'djxsl/css/01-tokens.css',
    'djxsl/css/02-layout.css',
    'djxsl/css/03-select-hall.css',
    'djxsl/css/04-play-stage.css',
    'djxsl/css/05-editor.css',
    'djxsl/css/06-rank-dialogs.css',
    'djxsl/css/07-theme-studio.css',
    'djxsl/css/08-mobile-m8.css',
    'djxsl/css/09-trainer.css',
    'djxsl/js/main.js',
    'djxsl/js/core/utils.js',
    'djxsl/js/core/app-store.js',
    'djxsl/js/core/song-catalog-service.js',
    'djxsl/js/core/share-link.js',
    'djxsl/js/engine/judge-config.js',
    'djxsl/js/engine/perspective.js',
    'djxsl/js/engine/canvas-primitives.js',
    'djxsl/js/engine/note-renderer.js',
    'djxsl/js/engine/gear-renderer.js',
    'djxsl/js/engine/vfx-hud-renderer.js',
    'djxsl/js/ui/dom-refs.js',
    'djxsl/js/ui/select-hall-view.js',
    'djxsl/js/ui/play-view.js',
    'djxsl/js/ui/settings-dialog.js',
    'djxsl/js/ui/rank-view.js',
    'djxsl/js/ui/theme-studio-view.js',
    'djxsl/js/ui/editor-view.js',
    'djxsl/js/chart-schema.js',
    'djxsl/js/game-engine.js',
    'djxsl/js/chart-editor.js',
    'djxsl/js/audio-preloader.js',
    'djxsl/js/archive-store.js',
    'djxsl/js/dan-rating.js',
    'djxsl/js/play-themes.js',
    'djxsl/js/hitsound-packs.js',
    'djxsl/js/lyrics-sync.js',
    'djxsl/js/voice-easter.js',
    'djxsl/js/trainer-engine.js',
    'djxsl/js/trainer-view.js',
    'djxsl/charts/index.json',
    'djxsl/charts/index-pc.json',
    'djxsl/charts/index-mobile.json',
    'djxsl/data/song-snapshot.json',
    'djxsl/charts/sc-216-aishite-6b.json',
    'djxsl/charts/sc-437-yoru-ni-kakeru-4b.json',
    'djxsl/charts/sc-437-yoru-ni-kakeru-6b.json',
    'djxsl/charts/sc-460-seiza-ni-naretara-4b.json',
    'djxsl/charts/sc-63-shimo-gezhe-6b.json',
    'djxsl/charts/mob-sc-63-shimo-gezhe-m8.json',
    'djxsl/charts/packs/pc-00.json',
    'djxsl/charts/packs/mob-00.json',
    'djxsl/data/audio-metrics.json',
    'data/specimen/index.json'
)) {
    $staged = Join-Path $stagePath $relative.Replace('/', '\')
    if (-not (Test-Path -LiteralPath $staged -PathType Leaf)) { throw "Final stage is missing verification payload: $relative" }
    $expectedStaticHashes[$relative] = (Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash.ToLowerInvariant()
}
$djxslRootInStage = Join-Path $stagePath 'djxsl'
foreach ($idxCheck in @(
    @{ Name = 'index-pc.json'; MinCount = 800 },
    @{ Name = 'index-mobile.json'; MinCount = 800 }
)) {
    $idxPath = Join-Path (Join-Path $djxslRootInStage 'charts') $idxCheck.Name
    if (-not (Test-Path -LiteralPath $idxPath -PathType Leaf)) {
        throw "Final stage is missing DJ.xsl platform manifest: djxsl/charts/$($idxCheck.Name)"
    }
    $idxObj = Get-Content -LiteralPath $idxPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $idxCharts = @($idxObj.charts)
    if ($idxCharts.Count -lt $idxCheck.MinCount) {
        throw "DJ.xsl manifest $($idxCheck.Name) has too few charts: $($idxCharts.Count) (expected >= $($idxCheck.MinCount))."
    }
    $checkedRefs = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($chartEntry in $idxCharts) {
        $refRel = if (-not [string]::IsNullOrWhiteSpace([string]$chartEntry.pack)) {
            [string]$chartEntry.pack
        } else {
            [string]$chartEntry.path
        }
        $normRel = $refRel.Replace('/', '\').TrimStart('\')
        if ([string]::IsNullOrWhiteSpace($normRel)) {
            throw "DJ.xsl manifest $($idxCheck.Name) contains an entry with empty path/pack (id=$($chartEntry.id))."
        }
        if (-not $checkedRefs.Add($normRel)) { continue }
        $fullRefPath = Join-Path $djxslRootInStage $normRel
        if (-not (Test-Path -LiteralPath $fullRefPath -PathType Leaf) -or (Get-Item -LiteralPath $fullRefPath).Length -le 0) {
            throw "Final stage is missing or empty DJ.xsl chart payload referenced by $($idxCheck.Name): djxsl/$refRel"
        }
    }
}
$legacyDjxslCharts = @(Get-ChildItem -LiteralPath (Join-Path $stagePath 'djxsl\charts') -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'song-*.json' -or $_.Name -like 'gen-*.json' })
if ($legacyDjxslCharts.Count -gt 0) {
    throw "Final stage still contains legacy loose DJ.xsl chart(s): $(($legacyDjxslCharts | ForEach-Object { $_.Name }) -join ', ')"
}
# Verify a newest main-track and derivative lyric record/source on both release
# endpoints, in addition to the complete index hash. Avoid hundreds of requests.
$lyricsIndex = Get-Content -LiteralPath (Join-Path $stagePath 'data\lyrics\index.json') -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($family in @('song-', 'derivative-')) {
    $latest = @($lyricsIndex.tracks | Where-Object { ([string]$_.key).StartsWith($family) } | Sort-Object { [math]::Abs([long]$_.songId) } -Descending | Select-Object -First 1)
    foreach ($entry in $latest) {
        $lyricPaths = @('data/lyrics/' + [string]$entry.path)
        if ($null -ne $entry.sourceId) { $lyricPaths += 'data/lyrics/sources/' + [string]$entry.sourceId + '.json' }
        foreach ($relative in $lyricPaths) {
            $staged = Join-Path $stagePath $relative.Replace('/', '\')
            if (-not (Test-Path -LiteralPath $staged -PathType Leaf)) { throw "Final stage is missing lyric verification payload: $relative" }
            $expectedStaticHashes[$relative] = (Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash.ToLowerInvariant()
        }
    }
}
$expectedVersionedAudio = @{}
$verificationTargets = @($audioIndex.verificationTargets)
if ($verificationTargets.Count -eq 0 -or @($verificationTargets | Where-Object { [string]::IsNullOrWhiteSpace([string]$_) }).Count -gt 0) {
    throw 'audio_index.json must contain non-empty verificationTargets.'
}
foreach ($songName in @($verificationTargets | Sort-Object -Unique)) {
    $property = $audioIndex.audios.PSObject.Properties[[string]$songName]
    if (-not $property) { throw "Audio verification target is not mapped: $songName" }
    $rawPath = ([string]$property.Value).Replace('\', '/')
    if ($rawPath -notmatch '\?v=[0-9a-f]{12,64}$') { throw "Audio verification target lacks a hash version: $songName" }
    $relative = $rawPath.Split('?')[0].Replace('/', '\')
    $expectedVersionedAudio[[string]$songName] = [ordered]@{
        publicPath = $rawPath
        bytes = [long]$baselineSizes[$relative]
        sha256 = [string]$baselineHashes[$relative]
    }
}

$manifestLines = @()
$stageFiles = @(Get-ChildItem -LiteralPath $stagePath -Recurse -File | Sort-Object FullName)
foreach ($file in $stageFiles) {
    $relative = $file.FullName.Substring($stagePath.Length + 1).Replace('\', '/')
    $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $manifestLines += "$relative`t$hash"
}
$manifestPath = Join-Path $wranglerRoot 'deploy-manifest.txt'
[System.IO.File]::WriteAllLines($manifestPath, $manifestLines, (New-Object System.Text.UTF8Encoding($false)))
$contentHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath (Join-Path $wranglerRoot 'deploy-stage.commit') -Value $head -Encoding ASCII
$statePath = Join-Path $rootPath 'data\xiaosonglu\_deploy_state.json'
$rawAccountId = [string]$env:CLOUDFLARE_ACCOUNT_ID
$accountIdLooksValid = -not [string]::IsNullOrWhiteSpace($rawAccountId) -and $rawAccountId -match '^[A-Za-z0-9_-]+$' -and $rawAccountId.Length -ge 16
# -AllowOAuth is an explicit preference, not merely permission: remove any inherited
# token/account overrides so a stale CI token cannot silently win over wrangler login.
$useOAuthDefaultAccount = [bool]$AllowOAuth
$accountScope = if ($useOAuthDefaultAccount) { 'wrangler-oauth-default' } elseif ($accountIdLooksValid) { $rawAccountId } else { 'wrangler-oauth-default' }
$previousHash = $null
if (Test-Path -LiteralPath $statePath -PathType Leaf) {
    try {
        $previousState = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($previousState.accountScope -eq $accountScope -and $previousState.projectName -eq $ProjectName -and $previousState.branch -eq $Branch) { $previousHash = $previousState.contentHash }
    } catch { $previousHash = $null }
}
$contentChanged = $Force -or ($contentHash -ne $previousHash)
$hasToken = -not [string]::IsNullOrWhiteSpace($env:CLOUDFLARE_API_TOKEN)
$hasExplicitCredentials = $hasToken -and $accountIdLooksValid
$hasCredentials = $hasExplicitCredentials -or $AllowOAuth

$wranglerCommand = Get-Command wrangler.cmd -ErrorAction SilentlyContinue
$wranglerPrefix = @()
if (-not $wranglerCommand) { $wranglerCommand = Get-Command wrangler -ErrorAction SilentlyContinue }
if (-not $wranglerCommand) {
    $wranglerCommand = Get-Command npx.cmd -ErrorAction SilentlyContinue
    if (-not $wranglerCommand) { $wranglerCommand = Get-Command npx -ErrorAction SilentlyContinue }
    if ($wranglerCommand) { $wranglerPrefix = @('--yes', "wrangler@$WranglerVersion") }
}

$status = 'preflight-only'
$deploymentOutput = @()
$deploymentAttemptSummaries = @()
$onlineVerification = $null
if ($Deploy -and $hasCredentials -and $wranglerCommand -and -not $contentChanged) {
    # A local state file is only a deployment optimization, never proof that the custom
    # domain still serves these bytes. Verify it once and redeploy if it drifted/rolled back.
    $onlineVerification = Wait-PublicDeployment -PrimaryBaseUrl $VerifyBaseUrl -AdditionalBaseUrl '' -ExpectedAudio $expectedAudioMap -ExpectedSongCount $expectedSongCount -ExpectedStaticHashes $expectedStaticHashes -ExpectedVersionedAudio $expectedVersionedAudio -Attempts 1 -DelaySeconds 1
    if (-not $onlineVerification.ok) { $contentChanged = $true }
}
if ($Deploy) {
    if (-not $hasCredentials) { $status = 'skipped-missing-credentials' }
    elseif (-not $wranglerCommand) { $status = 'skipped-missing-wrangler' }
    elseif (-not $contentChanged) { $status = 'verified-no-content-change' }
    else {
        $commitDirtyFlag = if ($CommittedOnly) { '--commit-dirty=false' } else { '--commit-dirty=true' }
        $baseArguments = @() + $wranglerPrefix + @(
            'pages', 'deploy', '.',
            '--project-name', $ProjectName,
            '--branch', $Branch,
            '--commit-hash', $head,
            $commitDirtyFlag
        )
        $deploymentAttemptSummaries = @()
        Push-Location $stagePath
        $previousErrorActionPreference = $ErrorActionPreference
        $savedAccountId = $env:CLOUDFLARE_ACCOUNT_ID
        $savedApiToken = $env:CLOUDFLARE_API_TOKEN
        $savedHttpsProxy = $env:HTTPS_PROXY
        $savedHttpProxy = $env:HTTP_PROXY
        $accountOverrideWasPresent = Test-Path Env:CLOUDFLARE_ACCOUNT_ID
        $apiTokenWasPresent = Test-Path Env:CLOUDFLARE_API_TOKEN
        $httpsProxyWasPresent = Test-Path Env:HTTPS_PROXY
        $httpProxyWasPresent = Test-Path Env:HTTP_PROXY
        $clashPreviousChoice = $null
        $clashRouteChanged = $false
        $clashRestoreSucceeded = $null
        try {
            if ($useOAuthDefaultAccount) {
                # Stale environment placeholders/tokens must not override the account selected
                # by wrangler login when OAuth was explicitly requested.
                Remove-Item Env:CLOUDFLARE_ACCOUNT_ID -ErrorAction SilentlyContinue
                Remove-Item Env:CLOUDFLARE_API_TOKEN -ErrorAction SilentlyContinue
            }
            if (-not [string]::IsNullOrWhiteSpace($HttpsProxy)) {
                $proxyUri = $null
                if (-not [Uri]::TryCreate($HttpsProxy, [UriKind]::Absolute, [ref]$proxyUri) -or $proxyUri.Scheme -notin @('http', 'https') -or $proxyUri.UserInfo) {
                    throw 'HttpsProxy must be an absolute HTTP(S) proxy URL without embedded credentials.'
                }
                $env:HTTPS_PROXY = $proxyUri.AbsoluteUri
                $env:HTTP_PROXY = $proxyUri.AbsoluteUri
            }
            if ($manageClashRoute) {
                $clashPreviousChoice = Set-LocalClashProxyChoice -Controller $ClashController -Group $ClashProxyGroup -Choice $ClashProxyChoice -ReturnPrevious
                # Restoring an unchanged selection is harmless and also handles the
                # ASCII __AUTO__ alias without comparing it to the resolved name.
                $clashRouteChanged = $true
            }
            # A Pages deployment remains one complete snapshot. Retrying the same staging tree
            # is safe and lets Cloudflare reuse content-addressed assets already accepted by an
            # earlier attempt; splitting the tree across independent deployments is not safe.
            $ErrorActionPreference = 'Continue'
            for ($attempt = 1; $attempt -le $DeployAttempts; $attempt++) {
                $attemptStartedAt = [DateTime]::UtcNow
                # Try the efficient differential path first. If it fails, alternate a
                # clean cache-bypass attempt with another differential attempt. The
                # latter can reuse content-addressed assets accepted before a prior
                # command failed, while every command still submits the full snapshot.
                $cleanUpload = $attempt % 2 -eq 0
                $attemptArguments = @() + $baseArguments
                if ($cleanUpload) { $attemptArguments += '--skip-caching' }
                $null = Assert-DeploymentGitCurrent -Root $rootPath -ExpectedCommit $head
                $attemptOutput = @(& $wranglerCommand.Source @attemptArguments 2>&1 | ForEach-Object { $_.ToString() })
                $processExitCode = $LASTEXITCODE
                # Wrangler 4.130.0 can report an async upload rejection while leaving the
                # Node process exit code at zero (for example ENOENT in a bucket). Treat the
                # structured diagnostic as authoritative and never record a false deployment.
                $reportedFailure = Test-WranglerReportedFailure -Lines $attemptOutput
                $exitCode = if ($processExitCode -ne 0 -or $reportedFailure) { 1 } else { 0 }
                $retryable = $exitCode -ne 0 -and (Test-RetryableWranglerFailure -Lines $attemptOutput)
                if ($exitCode -eq 0) {
                    $uploadPublished = $true
                    $pagesMatches = [regex]::Matches(($attemptOutput -join "`n"), 'https://[a-z0-9-]+\.xsl-songlist\.pages\.dev')
                    $additionalPagesUrl = if ($pagesMatches.Count -gt 0) { $pagesMatches[$pagesMatches.Count - 1].Value } else { $null }
                    # Publish to the ECS mirror first: the custom domain is served from it,
                    # so verifying before the refresh would compare the stage against the
                    # previous mirror generation.
                    if (-not $SkipEcsMirror -and $ecsMirror -eq $null) {
                        $deploymentOutput += '--- ECS mirror refresh (before online verification) ---'
                        $ecsMirror = Invoke-EcsMirrorRefresh -Root $rootPath -PowershellPath $powershellCommand
                        $deploymentOutput += $ecsMirror.output
                    }
                    $onlineVerification = Wait-PublicDeployment -PrimaryBaseUrl $VerifyBaseUrl -AdditionalBaseUrl $additionalPagesUrl -ExpectedAudio $expectedAudioMap -ExpectedSongCount $expectedSongCount -ExpectedStaticHashes $expectedStaticHashes -ExpectedVersionedAudio $expectedVersionedAudio -Attempts $VerifyAttempts -DelaySeconds $VerifyDelaySeconds
                    if (-not $onlineVerification.ok) {
                        $attemptOutput += 'PUBLIC DEPLOYMENT VERIFICATION FAILED: the published snapshot did not match local data.'
                        $reportedFailure = $true
                        $exitCode = 1
                        $retryable = $attempt -lt $DeployAttempts
                    }
                }
                $delaySeconds = 0
                if ($retryable -and $attempt -lt $DeployAttempts) {
                    $delaySeconds = [int][Math]::Min($RetryMaxSeconds, $RetryBaseSeconds * [Math]::Pow(2, $attempt - 1))
                }
                $deploymentOutput += "--- Wrangler attempt $attempt/$DeployAttempts ---"
                $deploymentOutput += $attemptOutput
                $deploymentAttemptSummaries += [ordered]@{
                    attempt = $attempt
                    startedAt = $attemptStartedAt.ToString('o')
                    durationSeconds = [Math]::Round(([DateTime]::UtcNow - $attemptStartedAt).TotalSeconds, 3)
                    cleanUpload = [bool]$cleanUpload
                    processExitCode = $processExitCode
                    reportedFailure = [bool]$reportedFailure
                    exitCode = $exitCode
                    retryable = [bool]$retryable
                    delayBeforeNextSeconds = $delaySeconds
                }
                if ($exitCode -eq 0 -or -not $retryable -or $attempt -eq $DeployAttempts) { break }
                Start-Sleep -Seconds $delaySeconds
            }
        } finally {
            if ($manageClashRoute -and $clashRouteChanged) {
                try {
                    Set-LocalClashProxyChoice -Controller $ClashController -Group $ClashProxyGroup -Choice $clashPreviousChoice
                    $clashRestoreSucceeded = $true
                } catch {
                    $clashRestoreSucceeded = $false
                    $deploymentOutput += 'WARNING: failed to restore the previous local Clash proxy choice.'
                }
            } elseif ($manageClashRoute) {
                $clashRestoreSucceeded = $true
            }
            if ($accountOverrideWasPresent) {
                $env:CLOUDFLARE_ACCOUNT_ID = $savedAccountId
            } else {
                Remove-Item Env:CLOUDFLARE_ACCOUNT_ID -ErrorAction SilentlyContinue
            }
            if ($apiTokenWasPresent) {
                $env:CLOUDFLARE_API_TOKEN = $savedApiToken
            } else {
                Remove-Item Env:CLOUDFLARE_API_TOKEN -ErrorAction SilentlyContinue
            }
            if ($httpsProxyWasPresent) { $env:HTTPS_PROXY = $savedHttpsProxy } else { Remove-Item Env:HTTPS_PROXY -ErrorAction SilentlyContinue }
            if ($httpProxyWasPresent) { $env:HTTP_PROXY = $savedHttpProxy } else { Remove-Item Env:HTTP_PROXY -ErrorAction SilentlyContinue }
            $ErrorActionPreference = $previousErrorActionPreference
            Pop-Location
        }
        if ($exitCode -ne 0) {
            $status = 'deployment-failed'
        } else {
            $status = 'deployed'
            $state = [ordered]@{
                schemaVersion = 1
                deployedAt = [DateTime]::UtcNow.ToString('o')
                accountScope = $accountScope
                projectName = $ProjectName
                branch = $Branch
                commitHash = $head
                contentHash = $contentHash
                fileCount = $stageFiles.Count
            }
            $stateTempPath = "$statePath.$PID.tmp"
            [System.IO.File]::WriteAllText($stateTempPath, (($state | ConvertTo-Json -Depth 4) + "`n"), (New-Object System.Text.UTF8Encoding($false)))
            Move-Item -LiteralPath $stateTempPath -Destination $statePath -Force
        }
    }
}

$operationFailed = $status -in @('deployment-failed', 'skipped-missing-credentials', 'skipped-missing-wrangler')

# viridis.love is served by nginx on the Aliyun ECS from a local mirror, because the
# ECS -> Cloudflare hop measures about 3 KB/s and truncates large files. That mirror
# can drift independently of Pages, so reconcile it whenever a deployment ends in a
# state where Pages is known good -- including "verified-no-content-change", which is
# exactly what a manual mirror repair looks like.
# A failed gate does not always mean a failed publish: the gate re-downloads every
# payload from Cloudflare, and those reads occasionally truncate. When wrangler did
# publish the snapshot, still reconcile the mirror -- otherwise visitors keep the old
# data while Pages already holds the new one.
$mirrorWorthwhile = $status -in @('deployed', 'verified-no-content-change') -or ($uploadPublished -and $status -eq 'deployment-failed')
if (-not $SkipEcsMirror -and $mirrorWorthwhile -and $ecsMirror -eq $null) {
    if ($status -eq 'deployment-failed') {
        $deploymentOutput += 'NOTE: the post-deploy gate failed, but the upload itself published a snapshot; refreshing the ECS mirror anyway.'
    }
    $deploymentOutput += '--- ECS mirror refresh ---'
    $mirrorScript = Join-Path $PSScriptRoot 'sync_ecs_mirror.ps1'
    if (-not (Test-Path -LiteralPath $mirrorScript -PathType Leaf)) {
        $ecsMirror = [ordered]@{ ok = $false; error = 'sync_ecs_mirror.ps1 is missing' }
        $deploymentOutput += 'WARNING: ECS mirror helper missing; viridis.love may serve stale bytes.'
    } else {
        try {
            $mirrorOutput = @(& $powershellCommand '-NoProfile' '-NonInteractive' '-ExecutionPolicy' 'Bypass' '-File' $mirrorScript '-Root' $rootPath 2>&1 | ForEach-Object { $_.ToString() })
            $mirrorExit = $LASTEXITCODE
            $deploymentOutput += $mirrorOutput
            $ecsMirror = [ordered]@{
                ok = $mirrorExit -eq 0
                exitCode = $mirrorExit
                output = $mirrorOutput
            }
            if ($mirrorExit -ne 0) {
                $deploymentOutput += 'WARNING: ECS mirror refresh failed; viridis.love may serve stale bytes until it succeeds.'
            }
        } catch {
            $ecsMirror = [ordered]@{ ok = $false; exitCode = $null; error = $_.Exception.Message }
            $deploymentOutput += "WARNING: ECS mirror refresh threw: $($_.Exception.Message)"
        }
    }
}
if (-not $SkipEcsMirror -and $mirrorWorthwhile -and -not $ecsMirror.ok) {
    $status = 'deployment-failed'
    $operationFailed = $true
}

$result = [ordered]@{
    ok = -not $operationFailed
    status = $status
    projectName = $ProjectName
    branch = $Branch
    commitHash = $head
    committedOnly = [bool]$CommittedOnly
    contentHash = $contentHash
    previousContentHash = $previousHash
    contentChanged = [bool]$contentChanged
    hasCloudflareCredentials = [bool]($hasExplicitCredentials -or $AllowOAuth)
    cloudflareAuthMode = if ($AllowOAuth) { 'wrangler-oauth' } elseif ($hasExplicitCredentials) { 'environment' } else { 'none' }
    accountScope = $accountScope
    oauthDefaultAccountUsed = [bool]$useOAuthDefaultAccount
    proxyUsed = -not [string]::IsNullOrWhiteSpace($HttpsProxy)
    clashRouteManagementRequested = [bool]$manageClashRoute
    clashRouteRestoreSucceeded = if ($null -eq $clashRestoreSucceeded) { $null } else { [bool]$clashRestoreSucceeded }
    wranglerRoute = if ($wranglerCommand) { $wranglerCommand.Source } else { $null }
    stagePath = $stagePath
    stageFileCount = $stageFiles.Count
    functionsFileCount = $stageFunctionFiles.Count
    songAudioFileCount = $stagedAudioCount
    r2BindingPreserved = $true
    overlayedFiles = $overlayed
    excludedWorkingTreeChangeCount = $workingTreeStatus.Count
    wranglerVersion = $WranglerVersion
    configuredDeployAttempts = $DeployAttempts
    deploymentAttemptCount = $deploymentAttemptSummaries.Count
    deploymentAttempts = $deploymentAttemptSummaries
    onlineVerification = $onlineVerification
    ecsMirrorRequested = -not $SkipEcsMirror
    ecsMirror = $ecsMirror
    deploymentOutput = $deploymentOutput
}
$resultJson = $result | ConvertTo-Json -Depth 6
Release-DeployLock
$resultJson
if ($operationFailed) {
    if ($NoProcessExit) { throw "Pages deployment operation failed with status '$status'." }
    exit 1
}
