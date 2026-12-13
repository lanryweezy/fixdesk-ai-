#!/usr/bin/env bash
set -euo pipefail

# Silent Jamf / Kandji MDM deployment script for FixDesk AI macOS Endpoint Agent
# Usage: sudo ./install-macos.sh "https://support.company.com" "fxenroll_..."

SERVER_URL="${1:?Usage: install-macos.sh <SERVER_URL> <ENROLLMENT_TOKEN>}"
ENROLLMENT_TOKEN="${2:?Usage: install-macos.sh <SERVER_URL> <ENROLLMENT_TOKEN>}"

PLIST_PATH="/Library/LaunchAgents/com.fixdesk.ai.agent.plist"

cat <<EOF > "$PLIST_PATH"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.fixdesk.ai.agent</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Applications/FixDesk AI.app/Contents/MacOS/FixDesk AI</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>FIXDESK_SERVER_URL</key>
    <string>${SERVER_URL}</string>
    <key>FIXDESK_ENROLLMENT_TOKEN</key>
    <string>${ENROLLMENT_TOKEN}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
</dict>
</plist>
EOF

chmod 644 "$PLIST_PATH"
echo "[FixDesk MDM] Installed LaunchAgent configuration at ${PLIST_PATH}"
