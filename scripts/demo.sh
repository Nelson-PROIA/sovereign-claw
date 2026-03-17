#!/usr/bin/env bash
# Sovereign-Claw: Run a single message through the CLI orchestrator.
# Usage: bash scripts/demo.sh [MESSAGE] [CHAT_ID]
#   MESSAGE   The message to send (default: "Add a dark mode toggle to the navbar")
#   CHAT_ID   Session identifier (default: "demo-cli")
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

CHAT_ID="${2:-demo-cli}"
REQUEST="${1:-Add a dark mode toggle to the navbar}"

echo ""
echo "🦞 Sovereign-Claw Demo"
echo "========================"
echo "  Chat ID: $CHAT_ID"
echo "  Message: $REQUEST"
echo ""

cd "$PROJECT_DIR"
npx tsx src/orchestrator.ts --message "$REQUEST" --chat-id "$CHAT_ID"
