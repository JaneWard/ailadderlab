#!/bin/bash
# One-time server setup for AI Ladder Lab (test mode).
set -e
cd "$(dirname "$0")"

echo "== Opening the firewall for web traffic =="
ufw route allow proto tcp from any to any port 80 || true
ufw route allow proto tcp from any to any port 443 || true
ufw allow 80/tcp || true
ufw allow 443/tcp || true

if [ ! -f .env ]; then
  echo "== Creating settings file (.env) in test mode =="
  cat > .env <<'EOF'
BASE_URL=https://ailadderlab.com
DOMAIN=ailadderlab.com
PORT=3000
APP_NAME=AI Ladder Lab
MOCK_AI=1
EOF
fi

echo "== Building and starting the app (1-3 minutes) =="
docker compose up -d --build

echo ""
echo "=============================================="
echo " DONE. AI Ladder Lab is starting."
echo " Open https://ailadderlab.com in your browser."
echo "=============================================="
