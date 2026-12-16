#!/usr/bin/env bash
# Builds a signed (optional) macOS .pkg installer for FixDesk AI Endpoint Agent + Input Sidecar
# Usage: bash deploy/build-macos-pkg.sh [version]
set -euo pipefail

VERSION="${1:-0.2.0}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE="${ROOT}/dist-installer/macos-pkg-root"
SCRIPTS="${ROOT}/dist-installer/macos-pkg-scripts"
OUT_PKG="${ROOT}/dist-installer/FixDesk-Agent-${VERSION}-macos.pkg"

rm -rf "${STAGE}" "${SCRIPTS}"
mkdir -p "${STAGE}/usr/local/bin" "${STAGE}/Library/LaunchDaemons" "${SCRIPTS}"

cp "${ROOT}/sidecars/fixdesk-agent/target/release/fixdesk-agent" "${STAGE}/usr/local/bin/fixdesk-agent"
cp "${ROOT}/sidecars/fixdesk-input/target/release/fixdesk-input" "${STAGE}/usr/local/bin/fixdesk-input"
chmod 755 "${STAGE}/usr/local/bin/fixdesk-agent" "${STAGE}/usr/local/bin/fixdesk-input"

cat > "${STAGE}/Library/LaunchDaemons/com.fixdesk.agent.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.fixdesk.agent</string>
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

cat > "${SCRIPTS}/postinstall" <<'EOF'
#!/usr/bin/env bash
set -e
if [ -n "${FIXDESK_SERVER_URL:-}" ] && [ -n "${FIXDESK_ENROLLMENT_TOKEN:-}" ]; then
  /usr/local/bin/fixdesk-agent enroll --server "${FIXDESK_SERVER_URL}" --token "${FIXDESK_ENROLLMENT_TOKEN}" || true
fi
launchctl bootstrap system /Library/LaunchDaemons/com.fixdesk.agent.plist 2>/dev/null || launchctl load -w /Library/LaunchDaemons/com.fixdesk.agent.plist || true
EOF
chmod 755 "${SCRIPTS}/postinstall"

if [ -n "${APPLE_CODESIGN_IDENTITY:-}" ]; then
  codesign --force --options runtime --timestamp --sign "${APPLE_CODESIGN_IDENTITY}" "${STAGE}/usr/local/bin/fixdesk-agent"
  codesign --force --options runtime --timestamp --sign "${APPLE_CODESIGN_IDENTITY}" "${STAGE}/usr/local/bin/fixdesk-input"
fi

PKG_ARGS=(
  --root "${STAGE}"
  --scripts "${SCRIPTS}"
  --identifier "com.fixdesk.agent"
  --version "${VERSION}"
  --install-location "/"
)
if [ -n "${APPLE_INSTALLER_IDENTITY:-}" ]; then
  PKG_ARGS+=(--sign "${APPLE_INSTALLER_IDENTITY}")
fi

pkgbuild "${PKG_ARGS[@]}" "${OUT_PKG}"

if [ -n "${APPLE_NOTARY_PROFILE:-}" ]; then
  xcrun notarytool submit "${OUT_PKG}" --keychain-profile "${APPLE_NOTARY_PROFILE}" --wait
  xcrun stapler staple "${OUT_PKG}"
fi

echo "[build-macos-pkg] Built ${OUT_PKG}"
