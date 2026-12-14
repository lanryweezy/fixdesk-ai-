<#
.SYNOPSIS
  Silent Intune / GPO deployment script for FixDesk AI (headless Rust fleet agent and/or desktop tray app).
.EXAMPLE
  powershell.exe -ExecutionPolicy Bypass -File install-windows.ps1 `
    -ServerUrl "https://support.company.com" `
    -EnrollmentToken "fxenroll_..." `
    -AgentBinaryPath ".\fixdesk-agent.exe"
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$ServerUrl,

  [Parameter(Mandatory = $true)]
  [string]$EnrollmentToken,

  [string]$AgentBinaryPath = "",
  [string]$InstallerUrl = "",
  [string]$InstallerPath = ""
)

$ErrorActionPreference = "Stop"

# Persist machine-wide MDM provisioning variables
[System.Environment]::SetEnvironmentVariable("FIXDESK_SERVER_URL", $ServerUrl, "Machine")
[System.Environment]::SetEnvironmentVariable("FIXDESK_ENROLLMENT_TOKEN", $EnrollmentToken, "Machine")

# 1. Install lightweight native Rust headless daemon if supplied (<10 MB RAM background service)
if ($AgentBinaryPath -and (Test-Path $AgentBinaryPath)) {
  $installDir = Join-Path $env:ProgramFiles "FixDeskAI"
  New-Item -ItemType Directory -Force -Path $installDir | Out-Null
  $targetExe = Join-Path $installDir "fixdesk-agent.exe"
  Copy-Item -Path $AgentBinaryPath -Destination $targetExe -Force

  Write-Output "[FixDesk MDM] Enrolling native Rust agent..."
  & $targetExe enroll --server $ServerUrl --token $EnrollmentToken

  $action = New-ScheduledTaskAction -Execute $targetExe -Argument "run --interval 30"
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

  Register-ScheduledTask -TaskName "FixDeskAIAgent" -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName "FixDeskAIAgent"
  Write-Output "[FixDesk MDM] Native Rust FixDeskAIAgent registered and started."
}

# 2. Optionally install interactive desktop UI
if ($InstallerUrl -and -not $InstallerPath) {
  $InstallerPath = Join-Path $env:TEMP "FixDesk-AI-Setup.exe"
  Write-Output "[FixDesk MDM] Downloading desktop installer from $InstallerUrl..."
  Invoke-WebRequest -Uri $InstallerUrl -OutFile $InstallerPath -UseBasicParsing
}

if ($InstallerPath -and (Test-Path $InstallerPath)) {
  Write-Output "[FixDesk MDM] Running silent NSIS installation..."
  Start-Process -FilePath $InstallerPath -ArgumentList "/S" -Wait
  Write-Output "[FixDesk MDM] Desktop installation completed."
}
