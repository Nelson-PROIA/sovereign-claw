#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
RESULTS_DIR="$PROJECT_DIR/test-results"
TOTAL_RUNS="${1:-10}"

REPO_URL="https://github.com/Nelson-PROIA/pulse-dashboard"
EXPLORE_MSG="$REPO_URL I'd like to work on this repo, can you help me understand it?"
BUILD_MSG="Add a search bar to the task board page that filters tasks by title in real time"
APPROVE_MSG="approve"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m'

info()  { echo -e "${CYAN}[harness]${NC} $*"; }
ok()    { echo -e "${GREEN}[  OK  ]${NC} $*"; }
fail()  { echo -e "${RED}[ FAIL ]${NC} $*"; }
warn()  { echo -e "${YELLOW}[ WARN ]${NC} $*"; }

# Portable millisecond timestamp (macOS date doesn't support %N)
now_ms() {
  python3 -c 'import time; print(int(time.time() * 1000))'
}

# Escape a string for safe embedding in JSON
json_escape() {
  python3 -c "
import sys, json
text = sys.stdin.buffer.read().decode('utf-8', errors='replace')
print(json.dumps(text), end='')
"
}

# --- Preflight checks ---
info "Preflight checks..."

if ! command -v npx &>/dev/null; then
  fail "npx not found. Install Node.js first."
  exit 1
fi

if ! command -v python3 &>/dev/null; then
  fail "python3 not found. Required for timestamps and JSON encoding."
  exit 1
fi

if ! command -v gh &>/dev/null; then
  warn "gh CLI not found. GitHub checks will be skipped."
  GH_AVAILABLE=false
else
  GH_AVAILABLE=true
fi

# Check Docker
if docker info &>/dev/null 2>&1; then
  ok "Docker daemon is running"
else
  warn "Docker daemon is NOT running. Implementer will use local fallback."
  warn "For best results, start Docker Desktop before the demo."
fi

# Clear previous results to avoid stale data in the summary
rm -rf "$RESULTS_DIR"
mkdir -p "$RESULTS_DIR"

# --- Helper: run a single orchestrator step ---
run_step() {
  local step_name="$1"
  local message="$2"
  local chat_id="$3"
  local start_ms end_ms duration_ms
  local output exit_code

  start_ms=$(now_ms)

  set +e
  output=$(cd "$PROJECT_DIR" && npx tsx src/orchestrator.ts --message "$message" --chat-id "$chat_id" 2>&1)
  exit_code=$?
  set -e

  end_ms=$(now_ms)
  duration_ms=$((end_ms - start_ms))

  local status="pass"
  if [[ $exit_code -ne 0 ]]; then
    status="fail"
  fi

  # Detect failure signals in output even when exit code is 0
  if echo "$output" | grep -qiE 'Implementation failed|Cannot approve in phase|Fatal error|no such image|Planning failed|Build failed after retry'; then
    status="fail"
  fi

  # Truncate output (last 500 chars) and JSON-escape it
  local escaped_response
  escaped_response=$(echo "$output" | tail -c 500 | json_escape)

  # Output valid JSON for this step
  printf '{"name":"%s","status":"%s","exit_code":%d,"duration_ms":%d,"response":%s}' \
    "$step_name" "$status" "$exit_code" "$duration_ms" "$escaped_response"

  if [[ "$status" == "pass" ]]; then
    ok "$step_name (${duration_ms}ms)" >&2
  else
    fail "$step_name (exit=$exit_code, ${duration_ms}ms)" >&2
  fi
}

# --- Helper: check GitHub state ---
check_github() {
  if [[ "$GH_AVAILABLE" != true ]]; then
    echo '{"issue_created":null,"pr_created":null,"branch_pushed":null}'
    return
  fi

  local issues prs branches

  # Capture pipeline output separately from || fallback to avoid double-output
  # under pipefail (grep -c outputs "0" AND exits 1 when no matches).
  issues=$(gh issue list --repo Nelson-PROIA/pulse-dashboard --state all --limit 1 --json number 2>/dev/null | grep -c '"number"') || issues="0"
  prs=$(gh pr list --repo Nelson-PROIA/pulse-dashboard --state all --limit 1 --json number 2>/dev/null | grep -c '"number"') || prs="0"
  branches=$(gh api repos/Nelson-PROIA/pulse-dashboard/branches --jq 'length' 2>/dev/null) || branches="1"

  local has_issue="false" has_pr="false" has_branch="false"
  [[ "$issues" -gt 0 ]] && has_issue="true"
  [[ "$prs" -gt 0 ]] && has_pr="true"
  [[ "$branches" -gt 1 ]] && has_branch="true"

  echo "{\"issue_created\":$has_issue,\"pr_created\":$has_pr,\"branch_pushed\":$has_branch}"
}

# --- Helper: check artifacts ---
check_artifacts() {
  local has_diagram="false" has_screenshots="false"

  if [[ -d "$PROJECT_DIR/artifacts/diagrams" ]] && [[ -n "$(ls -A "$PROJECT_DIR/artifacts/diagrams" 2>/dev/null)" ]]; then
    has_diagram="true"
  fi
  if [[ -d "$PROJECT_DIR/artifacts/screenshots" ]] && [[ -n "$(ls -A "$PROJECT_DIR/artifacts/screenshots" 2>/dev/null)" ]]; then
    has_screenshots="true"
  fi

  echo "{\"diagram\":$has_diagram,\"screenshots\":$has_screenshots}"
}

# --- Run a single test ---
run_single() {
  local run_num="$1"
  local chat_id="demo-harness-$run_num"
  local timestamp
  timestamp=$(date -u +"%Y-%m-%dT%H:%M:%SZ")

  info "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  info "Run $run_num / $TOTAL_RUNS — $timestamp"
  info "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

  # Reset
  info "Resetting state..."
  bash "$SCRIPT_DIR/reset.sh" 2>&1 | sed 's/^/  /'

  # Wait for GitHub to be ready
  if [[ "$GH_AVAILABLE" == true ]]; then
    info "Waiting for GitHub repo..."
    local retries=0
    while ! gh repo view Nelson-PROIA/pulse-dashboard &>/dev/null && [[ $retries -lt 15 ]]; do
      sleep 2
      retries=$((retries + 1))
    done
    if [[ $retries -ge 15 ]]; then
      warn "GitHub repo not ready after 30s — continuing anyway"
    else
      ok "GitHub repo ready"
    fi
  fi

  # Temp dir for step results (auto-cleaned on exit)
  local tmpdir
  tmpdir=$(mktemp -d)

  # Step 1: Explore
  info "Step 1: Explore repo..."
  run_step "explore" "$EXPLORE_MSG" "$chat_id" > "$tmpdir/step_explore.json"

  # Step 2: Build request
  info "Step 2: Build request (plan)..."
  run_step "build_plan" "$BUILD_MSG" "$chat_id" > "$tmpdir/step_build_plan.json"

  # Step 3: Approve plan
  info "Step 3: Approve plan..."
  run_step "approve_plan" "$APPROVE_MSG" "$chat_id" > "$tmpdir/step_approve_plan.json"

  # Step 4: Approve implementation
  info "Step 4: Approve implementation..."
  run_step "approve_impl" "$APPROVE_MSG" "$chat_id" > "$tmpdir/step_approve_impl.json"

  # Collect results
  local github_state artifacts_state
  github_state=$(check_github)
  artifacts_state=$(check_artifacts)

  # Assemble run report from temp files (safe — no shell interpolation of JSON)
  python3 - "$run_num" "$timestamp" "$tmpdir" "$github_state" "$artifacts_state" "$RESULTS_DIR/run-$run_num.json" <<'PYEOF'
import json, sys, os

run_num = int(sys.argv[1])
timestamp = sys.argv[2]
tmpdir = sys.argv[3]
github_json = sys.argv[4]
artifacts_json = sys.argv[5]
out_path = sys.argv[6]

steps = []
for name in ["step_explore", "step_build_plan", "step_approve_plan", "step_approve_impl"]:
    path = os.path.join(tmpdir, f"{name}.json")
    with open(path) as f:
        steps.append(json.load(f))

report = {
    "run": run_num,
    "timestamp": timestamp,
    "steps": steps,
    "github": json.loads(github_json),
    "artifacts": json.loads(artifacts_json),
}

with open(out_path, "w") as f:
    json.dump(report, f, indent=2)
PYEOF

  rm -rf "$tmpdir"

  ok "Run $run_num report saved to test-results/run-$run_num.json"
  echo ""
}

# --- Generate summary ---
generate_summary() {
  info "Generating summary..."

  python3 - "$RESULTS_DIR" <<'PYEOF'
import json, glob, os, sys

results_dir = sys.argv[1]
files = sorted(glob.glob(os.path.join(results_dir, 'run-*.json')))

step_names = ['explore', 'build_plan', 'approve_plan', 'approve_impl']
step_pass = {s: 0 for s in step_names}
total_steps = 0
passed_steps = 0

for f in files:
    with open(f) as fh:
        report = json.load(fh)
    for step in report.get('steps', []):
        total_steps += 1
        if step.get('status') == 'pass':
            passed_steps += 1
            name = step.get('name', '')
            if name in step_pass:
                step_pass[name] += 1

actual_runs = len(files)
summary = {
    'total_runs': actual_runs,
    'total_steps': total_steps,
    'passed_steps': passed_steps,
    'overall_pass_rate': f'{passed_steps}/{total_steps}',
    'per_step': {s: f'{step_pass[s]}/{actual_runs}' for s in step_names}
}

with open(os.path.join(results_dir, 'summary.json'), 'w') as f:
    json.dump(summary, f, indent=2)

print()
print(f'  Runs:          {actual_runs}')
print(f'  Steps passed:  {passed_steps} / {total_steps}')
print()
print('  Per step:')
for s in step_names:
    print(f'    {s:20s} {step_pass[s]} / {actual_runs}')
print()
PYEOF

  echo ""
  info "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  info "Full results: $RESULTS_DIR/"
  info "Summary:      $RESULTS_DIR/summary.json"
  info "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo ""
}

# --- Main ---
echo ""
echo "🦞 Sovereign-Claw Test Harness"
echo "================================"
echo "  Runs: $TOTAL_RUNS"
echo "  Repo: $REPO_URL"
echo ""

for i in $(seq 1 "$TOTAL_RUNS"); do
  run_single "$i"
done

generate_summary
