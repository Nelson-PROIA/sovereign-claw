# Sovereign-Claw Architecture

## Agentic Workflow

```mermaid
flowchart TB
    subgraph Input["User Input"]
        TG["Telegram"]
        WEB["Web UI"]
    end

    subgraph Core["Core"]
        ORCH["Orchestrator"]
        SM["Session Manager"]
        IR["Intent Router<br/><i>claude-haiku-4.5</i>"]
    end

    subgraph Explore["Explore Mode"]
        RE["Repo Explorer"]
        CC["Context Cartographer<br/><i>claude-haiku-4.5</i>"]
        GIT["Git Analyzer"]
        DIAG["Diagram Generator<br/><i>claude-haiku-4.5</i>"]
    end

    subgraph QA["Q&A Mode"]
        EXP["Explorer Agent<br/><i>claude-haiku-4.5</i>"]
        TOOLS_QA["read_file / search_code<br/>list_directory / generate_diagram"]
    end

    subgraph Build["Build Pipeline"]
        direction TB

        subgraph Planning["Phase 1: Planning"]
            PL["Planner Agent"]
            PL_EXPLORE["Code Exploration<br/><i>claude-haiku-4.5</i>"]
            PL_GEN["Plan Generation<br/><i>claude-sonnet-4.6</i>"]
            PL_REVIEW["Self-Review<br/><i>claude-sonnet-4.6</i>"]
            GH_ISSUE["Create GitHub Issue"]
        end

        GATE1{{"Approval Gate 1<br/>approve / reject / revise"}}

        subgraph Implementation["Phase 2: Implementation"]
            IMPL["Implementer Agent"]
            CODEGEN["Code Generation<br/><i>claude-sonnet-4.6</i>"]
            DOCKER["Docker Sandbox<br/>Build & Push"]
            LOCAL["Local Fallback<br/>Build & Push"]
            GH_PR["Create GitHub PR"]
        end

        GATE2{{"Approval Gate 2<br/>approve / reject / revise"}}

        subgraph Validation["Phase 3: Validation"]
            VAL["Validator Agent"]
            BEFORE["Before Screenshot<br/><i>main branch</i>"]
            FUNC["Functional Tests<br/><i>Puppeteer + claude-sonnet-4.6</i>"]
            AFTER["After Screenshot<br/><i>feature branch</i>"]
            GIF["Interaction GIF<br/><i>gif-encoder-2</i>"]
            VISION["Visual Analysis<br/><i>gemini-2.5-flash</i>"]
            SYNTH["Synthesis & Verdict<br/><i>claude-sonnet-4.6</i>"]
            VERCEL["Deploy to Vercel"]
            PR_COMMENT["PR Review Comment<br/><i>with screenshots</i>"]
        end
    end

    subgraph Infra["Infrastructure"]
        LLM["LLM Router<br/><i>OpenRouter API</i>"]
        EB["Event Bus"]
        MEM["Memory Store"]
        TS["Transcript Logger"]
    end

    subgraph Output["Output"]
        TG_OUT["Telegram Messages<br/>Screenshots / GIF"]
        WEB_OUT["Web Chat<br/>Before-After / GIF / Diagram"]
        GH_OUT["GitHub<br/>Issues / PRs / Comments"]
        VERCEL_OUT["Vercel<br/>Live Preview URL"]
    end

    %% Input flow
    TG --> ORCH
    WEB --> ORCH
    ORCH --> SM
    SM --> IR

    %% Intent routing
    IR -->|explore| RE
    IR -->|query| EXP
    IR -->|build| PL
    IR -->|approve| GATE1
    IR -->|approve| GATE2

    %% Explore flow
    RE --> CC
    RE --> GIT
    RE --> DIAG
    CC --> MEM

    %% Q&A flow
    EXP --> TOOLS_QA

    %% Build pipeline
    PL --> PL_EXPLORE
    PL_EXPLORE --> PL_GEN
    PL_GEN --> PL_REVIEW
    PL_REVIEW --> GH_ISSUE
    GH_ISSUE --> GATE1

    GATE1 -->|approve| IMPL
    GATE1 -->|revise| PL
    IMPL --> CODEGEN
    CODEGEN --> DOCKER
    CODEGEN -.->|no Docker| LOCAL
    DOCKER --> GH_PR
    LOCAL --> GH_PR
    GH_PR --> GATE2

    GATE2 -->|approve| VAL
    GATE2 -->|revise| IMPL
    VAL --> BEFORE
    BEFORE --> FUNC
    FUNC --> AFTER
    FUNC --> GIF
    AFTER --> VISION
    VISION --> SYNTH
    SYNTH --> VERCEL
    SYNTH --> PR_COMMENT

    %% Infrastructure connections
    PL_EXPLORE --> LLM
    PL_GEN --> LLM
    PL_REVIEW --> LLM
    CODEGEN --> LLM
    FUNC --> LLM
    VISION --> LLM
    SYNTH --> LLM
    CC --> LLM
    DIAG --> LLM
    EXP --> LLM
    IR --> LLM

    SM --> EB
    EB --> TS
    EB --> WEB_OUT

    %% Outputs
    SYNTH --> TG_OUT
    SYNTH --> WEB_OUT
    GH_ISSUE --> GH_OUT
    GH_PR --> GH_OUT
    PR_COMMENT --> GH_OUT
    VERCEL --> VERCEL_OUT

    %% Styling
    classDef gate fill:#d2a8ff,stroke:#8b5cf6,color:#000,font-weight:bold
    classDef agent fill:#1f6feb,stroke:#388bfd,color:#fff
    classDef llm fill:#161b22,stroke:#58a6ff,color:#58a6ff
    classDef output fill:#238636,stroke:#3fb950,color:#fff
    classDef input fill:#e3b341,stroke:#d29922,color:#000

    class GATE1,GATE2 gate
    class RE,CC,PL,IMPL,VAL,EXP agent
    class LLM llm
    class TG_OUT,WEB_OUT,GH_OUT,VERCEL_OUT output
    class TG,WEB input
```

## Model Allocation

| Role | Model | Purpose |
|------|-------|---------|
| Router | `claude-haiku-4.5` | Intent classification (~200 tokens) |
| Fast | `claude-haiku-4.5` | Context mapping, exploration, Q&A |
| Coder | `claude-sonnet-4.6` | Plan generation, code generation, synthesis |
| Coder Retry | `claude-sonnet-4.6` | Build error recovery |
| Vision | `gemini-2.5-flash` | Screenshot visual analysis |

## Pipeline State Machine

```mermaid
stateDiagram-v2
    [*] --> planning: build request
    planning --> awaiting_plan_approval: plan ready
    awaiting_plan_approval --> implementing: approve
    awaiting_plan_approval --> planning: revise
    awaiting_plan_approval --> cancelled: reject
    implementing --> awaiting_impl_approval: PR created
    awaiting_impl_approval --> validating: approve
    awaiting_impl_approval --> implementing: revise
    awaiting_impl_approval --> cancelled: reject
    validating --> complete: verdict
    complete --> [*]
    cancelled --> [*]
```

## Event Flow

```mermaid
sequenceDiagram
    participant U as User
    participant SM as Session Manager
    participant P as Planner
    participant I as Implementer
    participant V as Validator
    participant GH as GitHub
    participant VL as Vercel
    participant EB as Event Bus
    participant UI as Web UI

    U->>SM: "Add dark mode toggle"
    SM->>EB: build:planning
    EB->>UI: Planning badge

    SM->>P: runPlanner()
    P->>GH: Create issue
    P-->>SM: plan + issue URL
    SM->>EB: build:plan_ready
    EB->>UI: Show approve button

    U->>SM: "approve"
    SM->>EB: build:implementing
    EB->>UI: Implementing badge

    SM->>I: runImplementer()
    I->>GH: Create branch + PR
    I-->>SM: PR URL
    SM->>EB: build:impl_ready
    EB->>UI: Show approve button

    U->>SM: "approve"
    SM->>EB: build:validating
    EB->>UI: Validating badge

    SM->>V: runValidator()
    V->>V: Before screenshot (main)
    V->>V: Checkout feature branch
    V->>V: Functional tests + GIF
    V->>V: Visual analysis (Gemini)
    V->>V: Synthesis (Sonnet)
    V->>VL: Deploy dist/
    V->>GH: PR comment + screenshots
    V-->>SM: verdict + media paths

    SM->>EB: build:complete
    EB->>UI: Before/After + GIF + confidence
```
