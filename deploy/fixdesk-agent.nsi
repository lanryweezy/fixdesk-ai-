; =============================================================================
; FixDesk AI Silent Windows Endpoint Agent Installer (NSIS)
;
; Produces a single FixDesk-Agent-Setup.exe bundling:
;   - fixdesk-agent.exe (Rust headless RMM & playbook daemon, <10 MB RAM)
;   - fixdesk-input.exe (Rust enigo native remote control input sidecar)
;
; Silent MDM / Intune / GPO Usage:
;   FixDesk-Agent-Setup.exe /S /SERVER=https://support.company.com /TOKEN=fxenroll_xxx /GROUP=Engineering
; =============================================================================

!include "MUI2.nsh"
!include "FileFunc.nsh"

!define APP_NAME "FixDesk AI Endpoint Agent"
!define APP_VERSION "0.2.0"
!define PUBLISHER "FixDesk AI"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\FixDeskAIAgent"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "..\dist-installer\FixDesk-Agent-Setup.exe"
InstallDir "$PROGRAMFILES64\FixDeskAI"
RequestExecutionLevel admin
Unicode True

!insertmacro GetParameters
!insertmacro GetOptions

Var ServerUrl
Var EnrollToken
Var DeviceGroup

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${GetParameters} $R0
  ${GetOptions} $R0 "/SERVER=" $ServerUrl
  ${GetOptions} $R0 "/TOKEN=" $EnrollToken
  ${GetOptions} $R0 "/GROUP=" $DeviceGroup
  StrCmp $DeviceGroup "" 0 +2
    StrCpy $DeviceGroup "General"
FunctionEnd

Section "Install FixDesk Agent" SecMain
  SetOutPath "$INSTDIR"

  ; Stop any existing agent task before replacing binaries
  nsExec::ExecToLog 'schtasks /End /TN "FixDeskAIAgent"'
  nsExec::ExecToLog 'taskkill /F /IM fixdesk-agent.exe'

  File "..\sidecars\fixdesk-agent\target\release\fixdesk-agent.exe"
  File "..\sidecars\fixdesk-input\target\release\fixdesk-input.exe"

  ; Persist machine-level configuration if passed via silent flags
  StrCmp $ServerUrl "" +3 0
    nsExec::ExecToLog 'setx /M FIXDESK_SERVER_URL "$ServerUrl"'
    WriteRegStr HKLM "Software\FixDeskAI" "ServerUrl" "$ServerUrl"

  StrCmp $EnrollToken "" +2 0
    nsExec::ExecToLog 'setx /M FIXDESK_ENROLLMENT_TOKEN "$EnrollToken"'

  WriteRegStr HKLM "Software\FixDeskAI" "DeviceGroup" "$DeviceGroup"

  ; Enroll endpoint automatically if server & token were supplied
  StrCmp $ServerUrl "" skip_enroll 0
  StrCmp $EnrollToken "" skip_enroll 0
    DetailPrint "Enrolling endpoint with $ServerUrl..."
    nsExec::ExecToLog '"$INSTDIR\fixdesk-agent.exe" enroll --server "$ServerUrl" --token "$EnrollToken" --group "$DeviceGroup"'
  skip_enroll:

  ; Register resilient SYSTEM background service task (auto-starts at boot, restarts on failure)
  nsExec::ExecToLog 'schtasks /Create /F /RU "SYSTEM" /RL HIGHEST /SC ONSTART /TN "FixDeskAIAgent" /TR "\"$INSTDIR\fixdesk-agent.exe\" run --interval 30"'
  nsExec::ExecToLog 'schtasks /Run /TN "FixDeskAIAgent"'

  ; Write Add/Remove Programs uninstaller metadata
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKLM "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKLM "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog 'schtasks /End /TN "FixDeskAIAgent"'
  nsExec::ExecToLog 'schtasks /Delete /F /TN "FixDeskAIAgent"'
  nsExec::ExecToLog 'taskkill /F /IM fixdesk-agent.exe'
  nsExec::ExecToLog 'taskkill /F /IM fixdesk-input.exe'

  Delete "$INSTDIR\fixdesk-agent.exe"
  Delete "$INSTDIR\fixdesk-input.exe"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  DeleteRegKey HKLM "${UNINSTALL_KEY}"
  DeleteRegKey HKLM "Software\FixDeskAI"
SectionEnd
