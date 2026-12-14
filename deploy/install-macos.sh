#!/usr/bin/env bash
set -euo pipefail

# Silent Jamf / Kandji MDM deployment script for FixDesk AI macOS Native Rust Agent + Desktop App
# Usage: sudo ./install-macos.sh "https://support.company.com" "fxenroll_..." [./fixdesk-agent]

SERVER_URL="${1:?Usage: install-macos.sh <SERVER_URL> <ENROLLMENT_TOKEN> [AGENT_BIN_PATH]}"
ENROLLMENT_TOKEN="${2:?Usage: install-macos.sh <SERVER_URL> <ENROLLMENT_TOKEN> [AGENT_BIN_PATH]}"
AGENT_BIN_SRC="${3:-}"

if [ -n "$AGENT_BIN_SRC" ] && [ -f "$AGENT_BIN_SRC" ]; then
  install -m 0755 "$AGENT_BIN_SRC" /usr/local/bin/fixdesk-agent
  /usr/local/bin/fixdesk-agent enroll --server "$SERVER_URL" --token "$ENROLLMENT_TOKEN"

  DAEMON_PLIST="/Library/LaunchDaemons/com.fixdesk.ai.daemon.plist"
  cat <<EOF > "$DAEMON_PLIST"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.fixdesk.ai.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/fixdesk-agent</string>
    <string>run</string>
    <string>--interval</string>
    <string>30</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
</dict>
</plist>
EOF
  chmod 644 "$DAEMON_PLIST"
  launchctl bootstrap system "$DAEMON_PLIST" 2>/dev/null || launchctl load -w "$DAEMON_PLIST"
  echo "[FixDesk MDM] Installed and started native Rust LaunchDaemon at ${DAEMON_PLIST}"
fi

AGENT_PLIST="/Library/LaunchAgents/com.fixdesk.ai.agent.plist"
cat <<EOF > "$AGENT_PLIST"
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

chmod 644 "$AGENT_PLIST"
echo "[FixDesk MDM] Installed LaunchAgent configuration at ${AGENT_PLIST}"
