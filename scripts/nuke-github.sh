#!/usr/bin/env bash
# Sovereign-Claw: Delete and recreate a GitHub repo from clean local main.
# Usage: bash scripts/nuke-github.sh [--confirm]
#   Without --confirm, prints what will happen and exits.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
DEMO_REPO="$PROJECT_DIR/demo/target-repo"

CONFIRMED=false
for arg in "$@"; do
  [[ "$arg" == "--confirm" ]] && CONFIRMED=true
done

# Resolve remote URL from demo repo
cd "$DEMO_REPO"
REMOTE_URL="$(git remote get-url origin 2>/dev/null || true)"

if [[ -z "$REMOTE_URL" ]]; then
  echo "❌ No remote 'origin' found in $DEMO_REPO"
  exit 1
fi

# Extract owner/name from URL (handles both HTTPS and SSH)
REPO_SLUG="$(echo "$REMOTE_URL" | sed -E 's#.*github\.com[:/]##; s/\.git$//')"

if [[ -z "$REPO_SLUG" ]]; then
  echo "❌ Could not parse owner/name from: $REMOTE_URL"
  exit 1
fi

echo "💣 Nuke GitHub: $REPO_SLUG"
echo "  Remote: $REMOTE_URL"
echo "  Local:  $DEMO_REPO"
echo ""

if [[ "$CONFIRMED" != true ]]; then
  echo "⚠️  This will DELETE the GitHub repo '$REPO_SLUG' and recreate it."
  echo "  All PRs, issues, branches, and history on GitHub will be destroyed."
  echo ""
  echo "  To proceed: bash scripts/nuke-github.sh --confirm"
  exit 0
fi

# Check gh is available and authenticated
if ! gh auth status &>/dev/null; then
  echo "❌ gh CLI not authenticated. Run: gh auth login -h github.com"
  exit 1
fi

# Ensure we're on a clean main branch
git stash 2>/dev/null || true
git checkout main 2>/dev/null || git checkout master 2>/dev/null || true

echo "  Deleting GitHub repo: $REPO_SLUG ..."
gh repo delete "$REPO_SLUG" --yes

echo "  Recreating from local main ..."
gh repo create "$REPO_SLUG" --public --source=. --remote=origin --push

echo ""
echo "✅ GitHub repo recreated: https://github.com/$REPO_SLUG"
gh repo view "$REPO_SLUG" --json name,url --template '  Name: {{.name}}  URL: {{.url}}'
echo ""
