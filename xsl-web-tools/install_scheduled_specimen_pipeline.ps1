# Daily trigger uses the Windows host's local time zone, including DST changes.
[CmdletBinding(SupportsShouldProcess)]
param([string]$At = '13:00', [switch]$Deploy)
$ErrorActionPreference = 'Stop'
$time = [datetime]::ParseExact($At, 'HH:mm', [cultureinfo]::InvariantCulture)
$name = 'XSL-Daily-Specimen'
$scriptPath = Join-Path $PSScriptRoot 'run_scheduled_specimen_pipeline.ps1'
$arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $scriptPath + '"'
if ($Deploy) { $arguments += ' -Deploy' }
if ($PSCmdlet.ShouldProcess($name, "Register daily at $At ($([TimeZoneInfo]::Local.Id)), deploy=$Deploy")) {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arguments
    $trigger = New-ScheduledTaskTrigger -Daily -At $time
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings
}
