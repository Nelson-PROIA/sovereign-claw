import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import chalk from "chalk";
import { getRepoMemory } from "../memory/store.js";
import { chat, chatWithTools, MODELS } from "../llm.js";
import { isGhAvailable, createIssue } from "../tools/github-ops.js";
import { eventBus } from "../event-bus.js";
import OpenAI from "openai";

function log(msg: string) {
  console.log(chalk.gray(`  [planner] ${msg}`));
  eventBus.emit("transcript", { timestamp: new Date().toISOString(), agent: "planner", event: "progress", message: msg });
}

export interface PlanResult {
  planMarkdown: string;
  summary: string;
  issueUrl?: string;
  issueNumber?: number;
}

const EXPLORE_TOOLS: OpenAI.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a source file from the repository to understand existing patterns and conventions",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative file path within the repo" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_code",
      description: "Search the repository for a code pattern",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Search pattern (regex supported)" },
        },
        required: ["pattern"],
      },
    },
  },
];

function executeExploreToolCall(
  repoPath: string,
  name: string,
  args: Record<string, string>
): string {
  switch (name) {
    case "read_file": {
      const filePath = path.join(repoPath, args.path);
      if (!fs.existsSync(filePath)) return `File not found: ${args.path}`;
      const content = fs.readFileSync(filePath, "utf-8");
      return content.length > 6000 ? content.slice(0, 6000) + "\n... (truncated)" : content;
    }
    case "search_code": {
      try {
        const output = execSync(
          `grep -rn --include='*.ts' --include='*.tsx' --include='*.js' --include='*.jsx' --include='*.css' --include='*.py' --include='*.go' '${args.pattern.replace(/'/g, "'\\''")}'`,
          { cwd: repoPath, encoding: "utf-8", timeout: 10000, maxBuffer: 30000 }
        );
        const lines = output.trim().split("\n");
        return lines.length > 20 ? lines.slice(0, 20).join("\n") + `\n... (${lines.length - 20} more)` : output.trim();
      } catch {
        return "No matches found.";
      }
    }
    default:
      return `Unknown tool: ${name}`;
  }
}

export async function runPlanner(
  repoPath: string,
  repoUrl: string,
  request: string,
  attemptId: string,
  artifactsDir: string,
  revisionFeedback?: string
): Promise<PlanResult> {
  log(`Planning: ${request} (attempt: ${attemptId})`);

  const memory = getRepoMemory(repoPath);
  const contextParts: string[] = [];

  // Load repo context from memory
  if (memory?.architecture) {
    contextParts.push(`## Architecture\n${memory.architecture.summary}`);
    if (memory.architecture.components.length > 0) {
      contextParts.push(
        `## Components\n${memory.architecture.components
          .map((c) => `- **${c.name}** (${c.path}): ${c.description}`)
          .join("\n")}`
      );
    }
  }
  if (memory?.context) {
    contextParts.push(`## Full Context\n${memory.context}`);
  }
  if (memory?.gitInsights) {
    contextParts.push(
      `## Recent Activity\n${memory.gitInsights.recentActivity.totalCommits} commits, top authors: ${memory.gitInsights.recentActivity.topAuthors.join(", ")}`
    );
  }

  const repoContext = contextParts.join("\n\n");

  // Step 1: Explore the repo with tools to understand relevant code
  log("Exploring repo for relevant code...");
  const exploreMessages: OpenAI.ChatCompletionMessageParam[] = [
    {
      role: "user",
      content: `I need to plan the implementation of this feature: "${request}"

Repo context:
${repoContext}

Please explore the codebase to understand:
1. Existing patterns, imports, and conventions relevant to this feature
2. Which files would need to change
3. Any potential conflicts or constraints

Use the tools to read files and search code. After exploring, summarize what you found.`,
    },
  ];

  let explorationSummary = "";
  let toolCallCount = 0;

  while (toolCallCount < 5) {
    const response = await chatWithTools(
      MODELS.fast,
      "You are a code planner exploring a repository. Use the tools to read files and search for patterns relevant to the feature request.",
      exploreMessages,
      EXPLORE_TOOLS,
      1500
    );

    const choice = response.choices[0];
    if (!choice?.message) break;

    if (!choice.message.tool_calls || choice.message.tool_calls.length === 0) {
      explorationSummary = choice.message.content || "";
      break;
    }

    exploreMessages.push(choice.message);
    for (const toolCall of choice.message.tool_calls) {
      if (toolCall.type !== "function") continue;
      toolCallCount++;
      const fn = toolCall.function;
      const args = JSON.parse(fn.arguments);
      log(`Explore: ${fn.name}(${Object.values(args)[0]})`);
      const result = executeExploreToolCall(repoPath, fn.name, args);
      exploreMessages.push({ role: "tool", tool_call_id: toolCall.id, content: result });
    }
  }

  // If exploration used all tool calls but never produced a summary, ask for one
  if (!explorationSummary && toolCallCount > 0) {
    log("Requesting exploration summary...");
    exploreMessages.push({
      role: "user",
      content: "Summarize what you found from exploring the codebase. List the key files, patterns, and conventions relevant to the feature request.",
    });
    const summaryResponse = await chat(
      MODELS.fast,
      "You are a code planner. Summarize your exploration findings concisely.",
      exploreMessages,
      1500
    );
    explorationSummary = summaryResponse;
  }

  // Step 2: Generate the plan
  log("Generating implementation plan...");
  let planPrompt = `You are a senior software architect planning a feature implementation.

## Repo Context
${repoContext}

## Code Exploration Results
${explorationSummary}

## Feature Request
${request}`;

  if (revisionFeedback) {
    planPrompt += `\n\n## Revision Feedback\nThe previous plan was rejected with this feedback:\n${revisionFeedback}\n\nIncorporate this feedback into the revised plan.`;
  }

  planPrompt += `

Create a detailed implementation plan. Include:
1. Overview (1-2 sentences)
2. Files to modify/create — for each file: what changes and why
3. Step-by-step implementation instructions
4. Testing strategy
5. Risk assessment

Format as clean markdown. Be specific about code changes — reference actual patterns from the exploration.`;

  const planMarkdown = await chat(
    MODELS.coder,
    "You are a senior software architect. Create detailed, actionable implementation plans.",
    [{ role: "user", content: planPrompt }],
    4096
  );

  // Step 3: Self-review
  log("Self-reviewing plan...");
  const reviewPrompt = `Review this implementation plan for the feature "${request}":

${planMarkdown}

## Actual Code Context
${explorationSummary}

Does this plan make sense given the repo? Are there:
- Conflicts with existing code?
- Missing pieces?
- Wrong assumptions about the codebase?
- Better approaches?

If the plan is good, respond with "PLAN_OK" followed by a 3-5 line summary.
If the plan needs changes, respond with "PLAN_REVISED" followed by the corrected **complete** plan in clean markdown. Do NOT include your review reasoning or issue analysis — output ONLY the final corrected plan.`;

  const reviewResponse = await chat(
    MODELS.coder,
    "You are a code reviewer. Validate implementation plans against actual codebases.",
    [{ role: "user", content: reviewPrompt }],
    4096
  );

  let finalPlan = planMarkdown;
  if (reviewResponse.includes("PLAN_REVISED")) {
    finalPlan = reviewResponse.replace(/^PLAN_REVISED\s*/i, "");
    log("Plan was revised after self-review");
  }

  // Step 4: Create GitHub issue
  let issueUrl: string | undefined;
  let issueNumber: number | undefined;

  if (isGhAvailable()) {
    try {
      const issueBody = `## Feature Request
> ${request}

${finalPlan}

---
*Sovereign-Claw planner (attempt ${attemptId})*`;

      issueUrl = createIssue(
        repoPath,
        `[SC-${attemptId}] ${request.slice(0, 60)}`,
        issueBody
      );

      // Extract issue number from URL
      const numMatch = issueUrl.match(/\/issues\/(\d+)/);
      if (numMatch) issueNumber = parseInt(numMatch[1]);

      log(`Created issue: ${issueUrl}`);
    } catch (err: any) {
      log(`Failed to create issue: ${err.message}`);
    }
  }

  // Generate summary (3-5 lines for the user)
  const summaryMatch = reviewResponse.match(/PLAN_OK\s*([\s\S]*)/);
  let summary: string;
  if (summaryMatch) {
    summary = summaryMatch[1].trim().split("\n").slice(0, 5).join("\n");
  } else {
    // Generate a quick summary
    const summaryResponse = await chat(
      MODELS.fast,
      "Summarize this implementation plan in 3-5 lines. Be concise.",
      [{ role: "user", content: finalPlan }],
      200
    );
    summary = summaryResponse.trim();
  }

  return { planMarkdown: finalPlan, summary, issueUrl, issueNumber };
}
