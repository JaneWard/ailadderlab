#!/bin/bash
# Prints a one-time code for the /setup page.
cd "$(dirname "$0")"
docker compose exec app node admin.js setup-code
