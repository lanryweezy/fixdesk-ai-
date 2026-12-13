<#
.SYNOPSIS
  Silent Intune / GPO deployment script for the FixDesk AI Windows Endpoint Agent.
.EXAMPLE
  powershell.exe -ExecutionPolicy Bypass -File install-windows.ps1 `
    -InstallerUrl "https://downloads.fixdesk.example/FixDesk-AI-Setup.exe" `
    -ServerUrl "https://support.company.com" `
    -EnrollmentToken "fxenroll_..."
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$ServerUrl,

  [Parameter(Mandatory = $true)]
  [string]$EnrollmentToken,

  [string]$InstallerUrl = "",
  [string]$InstallerPath = ""
)

$ErrorActionPreference = "Stop"

# Persist machine-wide MDM provisioning variables for zero-touch enrollment on first launch
[System.Environment]::SetEnvironmentVariable("FIXDESK_SERVER_URL", $ServerUrl, "Machine")
[System.Environment]::SetEnvironmentVariable("FIXDESK_ENROLLMENT_TOKEN", $EnrollmentToken, "Machine")

if ($InstallerUrl -and -not $InstallerPath) {
  $InstallerPath = Join-Path $env:TEMP "FixDesk-AI-Setup.exe"
  Write-Output "[FixDesk MDM] Downloading installer from $InstallerUrl..."
  Invoke-WebRequest -Uri $InstallerUrl -OutFile $InstallerPath -UseBasicParsing
}

if ($InstallerPath -and (Test-Path $InstallerPath)) {
  Write-Output "[FixDesk MDM] Running silent NSIS installation..."
  Start-Process -FilePath $InstallerPath -ArgumentList "/S" -Wait
  Write-Output "[FixDesk MDM] Installation completed successfully."
} else {
  Write-Output "[FixDesk MDM] Provisioning environment variables set. Install FixDesk AI package to complete enrollment."
}
