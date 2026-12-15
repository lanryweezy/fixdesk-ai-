#!/usr/bin/env bash
# FixDesk AI 1-Command Production VPS Deployment Script (Ubuntu / Debian)
# Usage: curl -fsSL https://raw.githubusercontent.com/lanryweezy/fixdesk-ai-/main/deploy/deploy-vps.sh | bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/fixdesk-ai}"
DOMAIN="${FIXDESK_DOMAIN:-}"
EMAIL="${CADDY_EMAIL:-}"

echo "[FixDesk Deploy] Starting production setup in ${APP_DIR}..."

if ! command -v docker >/dev/null 2>&1; then
  echo "[FixDesk Deploy] Installing Docker Engine..."
  curl -fsSL https://get.docker.com | sh
fi

mkdir -p "${APP_DIR}"
cd "${APP_DIR}"

if [ ! -d ".git" ]; then
  git clone https://github.com/lanryweezy/fixdesk-ai-.git .
else
  git pull origin main
fi

if [ ! -f ".env" ]; then
  cp .env.example .env
  JWT_SECRET=$(openssl rand -hex 32)
  ENC_KEY=$(openssl rand -hex 32)
  LIC_SECRET=$(openssl rand -hex 32)
  TURN_PASS=$(openssl rand -hex 16)

  sed -i "s|FIXDESK_JWT_SECRET=.*|FIXDESK_JWT_SECRET=${JWT_SECRET}|" .env
  sed -i "s|FIXDESK_ENCRYPTION_KEY=.*|FIXDESK_ENCRYPTION_KEY=${ENC_KEY}|" .env
  sed -i "s|FIXDESK_LICENSE_SIGNING_SECRET=.*|FIXDESK_LICENSE_SIGNING_SECRET=${LIC_SECRET}|" .env
  sed -i "s|TURN_CREDENTIAL=.*|TURN_CREDENTIAL=${TURN_PASS}|" .env

  if [ -n "${DOMAIN}" ]; then
    sed -i "s|FIXDESK_DOMAIN=.*|FIXDESK_DOMAIN=${DOMAIN}|" .env
    sed -i "s|PUBLIC_BASE_URL=.*|PUBLIC_BASE_URL=https://${DOMAIN}|" .env
    sed -i "s|TURN_REALM=.*|TURN_REALM=${DOMAIN}|" .env
  fi
  if [ -n "${EMAIL}" ]; then
    sed -i "s|CADDY_EMAIL=.*|CADDY_EMAIL=${EMAIL}|" .env
  fi
  echo "[FixDesk Deploy] Generated .env with cryptographically random secrets."
fi

PROFILES="--profile https"
if grep -q "^TURN_URL=turn:" .env; then
  PROFILES="${PROFILES} --profile turn"
fi
if grep -q "^R2_ENDPOINT=https://" .env; then
  PROFILES="${PROFILES} --profile backup"
fi

echo "[FixDesk Deploy] Building and starting FixDesk AI stack (${PROFILES})..."
docker compose ${PROFILES} up -d --build

echo "[FixDesk Deploy] Complete. Health check:"
sleep 4
docker compose ps
