# Sovereign-Claw

Multi-agent git pipeline that explores repositories, plans features, generates code, validates with visual testing, and deploys — all through a chat interface.

![Workflow](docs/workflow.png)

## What it does

Send a GitHub repo URL → the system onboards it (clones, analyzes architecture, generates diagram). Then ask for a feature → it plans, implements, creates a PR, runs Puppeteer tests, captures before/after screenshots + interaction GIF, deploys to Vercel, and posts a review comment on the PR with embedded media.

Two approval gates let you review the plan and implementation before proceeding.

## Stack

| Layer | Tech |
|-------|------|
| Runtime | Node.js + TypeScript (tsx) |
| LLM routing | [OpenRouter](https://openrouter.ai) — Claude Sonnet 4.6, Claude Haiku 4.5, Gemini 2.5 Flash |
| Code generation | Claude Sonnet 4.6 (16K token output) |
| Visual analysis | Gemini 2.5 Flash (multi-image vision) |
| Sandboxed builds | Docker (dockerode) — clone, apply changes, build, push from inside a container |
| Functional testing | Puppeteer — LLM-generated test steps with real CSS selectors from source code |
| GIF capture | Puppeteer + gif-encoder-2 + sharp |
| Deployment | Vercel CLI |
| Web UI | Express + Socket.IO — dark theme chat with real-time agent transcript |
| GitHub integration | gh CLI — issues, PRs, review comments with embedded screenshots |
| Telegram | OpenClaw skill (optional) |

## Agentic architecture

The system is built on plain TypeScript with no agent framework. Each agent is a function that takes context and returns a result. The orchestrator routes messages through a stateful session manager.

**Intent Router** — Claude Haiku classifies each message into an intent (explore, query, build, approve, reject, revise). ~200 tokens, ~2s.

**Repo Explorer** — Clones the repo, runs the Context Cartographer (reads key files, generates a structured CONTEXT.md via Haiku), analyzes git history, generates a Mermaid architecture diagram.

**Planner** — Explores the codebase with tool calls (read_file, search_code), generates a detailed plan with Sonnet, self-reviews against actual code, creates a GitHub issue.

**Implementer** — Reads all source files, sends them with the plan to Sonnet, gets back a JSON array of file operations. Builds in a Docker container (or local fallback), pushes the branch, creates a PR.

**Validator** — Takes a "before" screenshot on main, checks out the feature branch, generates Puppeteer test steps (Sonnet reads the actual source to extract CSS selectors and understand routing), runs the tests, captures an interaction GIF, sends screenshots to Gemini Flash for visual analysis, synthesizes a confidence score with Sonnet, deploys to Vercel, pushes screenshots to the branch, adds a PR review comment.

**Session Manager** — Maintains conversation state and the build pipeline state machine (planning → approval → implementing → approval → validating → complete). Each phase has approve/reject/revise gates.

**Event Bus** — All agents emit transcript events. The web UI receives them in real-time via Socket.IO for the activity panel.

![Pipeline States](docs/state-machine.png)

![Sequence](docs/sequence.png)

## Setup

```bash
git clone https://github.com/Nelson-PROIA/sovereign-claw.git
cd sovereign-claw
npm install
cp .env.example .env
# Fill in OPENROUTER_API_KEY and GITHUB_TOKEN
```

Requirements:
- Node.js 20+
- Docker Desktop (for sandboxed builds — falls back to local if unavailable)
- `gh` CLI (authenticated — for issues/PRs)
- Vercel CLI (optional — for deployment)

## Usage

```bash
# Start web UI
npm start
# Open http://localhost:3000

# CLI mode
npx tsx src/orchestrator.ts --message "https://github.com/user/repo help me understand this" --chat-id "cli"
```

In the web chat:
1. Send a GitHub URL to explore the repo
2. Ask for a feature (e.g. "Add a dark mode toggle to the navbar")
3. Approve the plan
4. Approve the implementation
5. Watch validation run — before/after screenshots, GIF, deploy URL

## Project structure

```
src/
  orchestrator.ts          Entry point (CLI + web mode)
  server.ts                Express + Socket.IO server
  llm.ts                   OpenRouter client (chat, tools, vision)
  event-bus.ts             Typed event emitter
  transcript.ts            Execution logging (JSONL + console + events)
  session/
    session-manager.ts     Message routing + pipeline state machine
    session-store.ts       Persistent session storage
  router/
    intent-router.ts       LLM intent classification
  agents/
    repo-explorer.ts       Repo onboarding (clone, analyze, diagram)
    context-cartographer.ts  Generate CONTEXT.md from source
    explorer.ts            Q&A with tool-based code navigation
    planner.ts             Feature planning with code exploration
    implementer.ts         Code generation + Docker build + PR
    validator.ts           Screenshots + tests + vision + deploy
  tools/
    docker-sandbox.ts      Containerized build environment
    functional-tester.ts   LLM-generated Puppeteer tests
    video-capture.ts       Interaction GIF recording
    screenshot.ts          Puppeteer screenshots
    vercel-deploy.ts       Vercel CLI wrapper
    github-ops.ts          gh CLI wrapper (issues, PRs, comments)
    git-ops.ts             Local git operations
    mermaid-render.ts      Architecture diagram generation
  web/
    index.html             Chat UI
    app.js                 Socket.IO client + markdown rendering
    style.css              Dark theme
  telegram/
    output.ts              Telegram message formatting
  memory/
    store.ts               Persistent repo memory (context, patterns, errors)
scripts/
  reset.sh                 Clean state for demo
  nuke-github.sh           Delete + recreate demo repo
  demo.sh                  CLI demo runner
  test-harness.sh          Automated test harness
docs/
  architecture.md          Mermaid diagram sources
  workflow.png             Full agentic workflow diagram
  state-machine.png        Pipeline state machine
  sequence.png             Event sequence diagram
```

## License

MIT
