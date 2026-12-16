#!/bin/bash
# Pull the latest version of AI Ladder Lab and restart it.
set -e
cd "$(dirname "$0")"
git pull
docker compose up -d --build
echo ""
echo "== DONE. AI Ladder Lab is updated. =="
