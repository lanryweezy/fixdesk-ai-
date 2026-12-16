#!/usr/bin/env bash
# Builds Debian (.deb) and RedHat (.rpm if fpm is installed) packages for FixDesk AI Endpoint Agent
# Usage: bash deploy/build-linux-packages.sh [version]
set -euo pipefail

VERSION="${1:-0.2.0}"
ARCH="${2:-amd64}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${ROOT}/dist-installer"
DEB_ROOT="${OUT_DIR}/deb-staging"

rm -rf "${DEB_ROOT}"
mkdir -p "${DEB_ROOT}/DEBIAN" "${DEB_ROOT}/usr/local/bin" "${DEB_ROOT}/etc/systemd/system"

cp "${ROOT}/sidecars/fixdesk-agent/target/release/fixdesk-agent" "${DEB_ROOT}/usr/local/bin/fixdesk-agent"
cp "${ROOT}/sidecars/fixdesk-input/target/release/fixdesk-input" "${DEB_ROOT}/usr/local/bin/fixdesk-input"
chmod 755 "${DEB_ROOT}/usr/local/bin/fixdesk-agent" "${DEB_ROOT}/usr/local/bin/fixdesk-input"
cp "${ROOT}/deploy/fixdesk-agent.service" "${DEB_ROOT}/etc/systemd/system/fixdesk-agent.service"

cat > "${DEB_ROOT}/DEBIAN/control" <<EOF
Package: fixdesk-agent
Version: ${VERSION}
Section: admin
Priority: optional
Architecture: ${ARCH}
Maintainer: FixDesk AI <support@fixdesk.ai>
Description: FixDesk AI Native Rust Endpoint Agent & Remote Input Sidecar
 Lightweight (<10 MB RAM) IT operations agent providing heartbeats, patch auditing,
 allowlisted remote remediation playbooks, and unattended remote control support.
EOF

cat > "${DEB_ROOT}/DEBIAN/postinst" <<'EOF'
#!/usr/bin/env bash
set -e
systemctl daemon-reload || true
systemctl enable fixdesk-agent.service || true
if [ -f /etc/fixdesk-ai/agent.json ]; then
  systemctl restart fixdesk-agent.service || true
fi
EOF
chmod 755 "${DEB_ROOT}/DEBIAN/postinst"

DEB_OUT="${OUT_DIR}/fixdesk-agent_${VERSION}_${ARCH}.deb"
dpkg-deb --build --root-owner-group "${DEB_ROOT}" "${DEB_OUT}"
echo "[build-linux-packages] Built ${DEB_OUT}"

if command -v fpm >/dev/null 2>&1; then
  RPM_OUT="${OUT_DIR}/fixdesk-agent-${VERSION}-1.x86_64.rpm"
  fpm -s deb -t rpm -p "${RPM_OUT}" "${DEB_OUT}"
  echo "[build-linux-packages] Built ${RPM_OUT}"
else
  echo "[build-linux-packages] fpm not found; skipped .rpm conversion (install ruby-fpm to build .rpm)."
fi
