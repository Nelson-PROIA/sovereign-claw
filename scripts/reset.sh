#!/bin/bash
# Sovereign-Claw: Full reset to clean state
# Usage: bash scripts/reset.sh [--github]
#   --github  Also nuke and recreate the GitHub demo repo (requires gh CLI).

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

CLEAR_GITHUB=false
for arg in "$@"; do
  [[ "$arg" == "--github" ]] && CLEAR_GITHUB=true
done

echo "🧹 Sovereign-Claw — Full Reset"
echo ""

# 1. Wipe persistent memory (architecture, conversations, git insights)
echo "  Clearing memory store..."
rm -f ~/.sovereign-claw/memory.json

# 2. Wipe cloned repos
echo "  Removing cloned repos..."
rm -rf ~/.sovereign-claw/repos/

# 3. Wipe session state
echo "  Clearing sessions..."
rm -rf ~/.sovereign-claw/sessions/

# 4. Wipe build attempts
echo "  Clearing build attempts..."
rm -rf ~/.sovereign-claw/attempts/

# 5. Wipe pipeline artifacts (screenshots, transcripts, verdicts)
echo "  Clearing artifacts..."
rm -rf "$PROJECT_DIR/artifacts/"

# 6. Reset demo repo to clean main
echo "  Resetting demo repo..."
cd "$PROJECT_DIR/demo/target-repo"
git stash 2>/dev/null || true
git checkout main 2>/dev/null || true
git branch | grep -v '* main' | grep -v 'main' | xargs -I {} git branch -D {} 2>/dev/null || true
rm -rf dist/
cd "$PROJECT_DIR"

# 7. Optionally nuke and recreate GitHub repo
if [[ "$CLEAR_GITHUB" == true ]]; then
  echo "  Nuking and recreating GitHub repo (demo repo)..."
  bash "$SCRIPT_DIR/nuke-github.sh" --confirm
  echo ""
fi

echo ""
echo "✅ Clean state. Ready for demo."
echo ""
echo "  Test scenarios:"
echo "    1. Explorer: Send https://github.com/Nelson-PROIA/pulse-dashboard to the bot"
echo "    2. Q&A:      Ask 'how does the task board work?'"
echo "    3. Builder:   Say 'add a search bar to the task board'"
echo ""
if [[ "$CLEAR_GITHUB" != true ]]; then
  echo "  To also nuke/recreate the GitHub repo: bash scripts/reset.sh --github"
  echo "  Or standalone: bash scripts/nuke-github.sh --confirm"
  echo ""
fi
