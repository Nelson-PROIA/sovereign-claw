#!/usr/bin/env bash
set -euo pipefail

echo "Pulling node:20-slim for Docker sandboxing..."
docker pull node:20-slim
echo "Done. Docker sandbox image is ready."
