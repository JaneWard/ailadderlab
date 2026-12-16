#!/bin/bash
# Make a free licence key:  bash newkey.sh someone@email.com
cd "$(dirname "$0")"
docker compose exec app node admin.js create "$1" "free key"
