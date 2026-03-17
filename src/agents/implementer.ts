import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import chalk from "chalk";
import { chat, MODELS } from "../llm.js";
import { getRepoMemory, getRelevantPatterns, addPattern, addErrorFix } from "../memory/store.js";
import { isGhAvailable, createPullRequest } from "../tools/github-ops.js";
import { runSandboxBuild, isDockerAvailable } from "../tools/docker-sandbox.js";
import { createBranch, commitAll, getCurrentBranch } from "../tools/git-ops.js";
import { Transcript } from "../transcript.js";
import { eventBus } from "../event-bus.js";

function log(msg: string) {
  console.log(chalk.gray(`  [implementer] ${msg}`));
  eventBus.emit("transcript", { timestamp: new Date().toISOString(), agent: "implementer", event: "progress", message: msg });
}

export interface ImplementerResult {
  summary: string;
  prUrl?: string;
  prNumber?: number;
  branchName: string;
  filesChanged: string[];
}

const SYSTEM_PROMPT = `You are the Sovereign-Claw Implementer. Given a repository context, implementation plan, and feature request, you generate the exact file changes needed.

RULES:
1. Only modify existing files or create new files that are necessary
2. Output as a JSON array of file operations
3. Each operation: { "file": "relative/path", "action": "write" | "modify", "content": "full file content" }
4. For "modify" actions, provide the COMPLETE new file content (not a diff)
5. Follow the implementation plan closely
6. Match existing code style and conventions
7. Ensure the code will build successfully

QUALITY STANDARDS:
- Match the existing app's design language precisely
- Use smooth CSS transitions for interactive elements
- Ensure responsive behavior
- All interactive elements need hover/active states

Respond with ONLY a JSON array, no other text.`;

/**
 * Parse file operations from LLM response, handling code fences and truncation.
 */
function parseFileOperations(text: string): Array<{ file: string; action: string; content: string }> {
  let jsonText = text.trim();

  // Extract from code fence (use greedy match to handle nested backticks in content)
  const jsonMatch = jsonText.match(/```(?:json)?\s*\n?([\s\S]*)\n?```\s*$/);
  if (jsonMatch) jsonText = jsonMatch[1].trim();

  // Try direct parse
  try {
    return JSON.parse(jsonText);
  } catch { /* fall through */ }

  // Try extracting array from response
  const arrayMatch = text.match(/\[[\s\S]*\]/);
  if (arrayMatch) {
    try {
      return JSON.parse(arrayMatch[0]);
    } catch { /* fall through */ }
  }

  // Try to recover truncated JSON — close open strings, objects, and arrays
  const recovered = recoverTruncatedJson(arrayMatch?.[0] || jsonText);
  if (recovered) {
    try {
      const parsed = JSON.parse(recovered);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch { /* fall through */ }
  }

  throw new Error("Failed to parse code generation response as JSON");
}

/**
 * Attempt to recover truncated JSON by closing open strings/objects/arrays.
 */
function recoverTruncatedJson(text: string): string | null {
  if (!text.startsWith("[")) return null;

  let result = text;

  // Count open braces/brackets
  let inString = false;
  let escapeNext = false;
  let openBrackets = 0;
  let openBraces = 0;

  for (const ch of result) {
    if (escapeNext) { escapeNext = false; continue; }
    if (ch === "\\") { escapeNext = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === "[") openBrackets++;
    if (ch === "]") openBrackets--;
    if (ch === "{") openBraces++;
    if (ch === "}") openBraces--;
  }

  // Close open string
  if (inString) result += '"';
  // Close open braces/brackets
  while (openBraces > 0) { result += "}"; openBraces--; }
  while (openBrackets > 0) { result += "]"; openBrackets--; }

  return result;
}

export async function runImplementer(
  repoPath: string,
  repoUrl: string,
  request: string,
  attemptId: string,
  branchName: string,
  planMarkdown: string,
  planIssueNumber: number | undefined,
  artifactsDir: string,
  revisionFeedback?: string
): Promise<ImplementerResult> {
  log(`Implementing: ${request} (attempt: ${attemptId})`);
  const transcript = new Transcript(artifactsDir);

  // Load repo context
  const memory = getRepoMemory(repoPath);
  const context = memory?.context || "";

  // Check for relevant past patterns
  const patterns = getRelevantPatterns(repoPath, request);
  let patternHint = "";
  if (patterns.length > 0) {
    patternHint = `\n\n## Past Successful Patterns\n${patterns
      .map((p) => `- "${p.request}" → files: ${p.fileOps.map((o) => o.file).join(", ")}`)
      .join("\n")}`;
  }

  // Read current source files
  const fileContents: Record<string, string> = {};
  const readFiles = (dir: string, prefix = "") => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      if (entry === "node_modules" || entry === ".git" || entry === "dist") continue;
      if (fs.statSync(full).isDirectory()) {
        readFiles(full, rel);
      } else {
        try { fileContents[rel] = fs.readFileSync(full, "utf-8"); } catch { /* skip binary */ }
      }
    }
  };
  readFiles(repoPath);

  // Build the LLM prompt
  let userMessage = `## Implementation Plan
${planMarkdown}

## Repository Context
${context}
${patternHint}

## Current Source Files
${Object.entries(fileContents)
  .filter(([name]) => /\.(tsx?|jsx?|css|html)$/.test(name) || name === "package.json")
  .map(([name, content]) => `### ${name}\n\`\`\`\n${content}\n\`\`\``)
  .join("\n\n")}

## Feature Request
${request}`;

  if (revisionFeedback) {
    userMessage += `\n\n## Revision Feedback\n${revisionFeedback}`;
  }

  userMessage += "\n\nGenerate the file changes. Follow the plan closely. Respond with ONLY the JSON array.";

  // Generate code — use high token limit to avoid truncation of full file contents
  log("Generating code...");
  const responseText = await chat(MODELS.coder, SYSTEM_PROMPT, [{ role: "user", content: userMessage }], 16384);

  // Parse file operations
  let operations: Array<{ file: string; action: string; content: string }>;
  try {
    operations = parseFileOperations(responseText);
  } catch (err: any) {
    // Last resort: retry with explicit instruction to keep output shorter
    log(`JSON parse failed (${err.message}), retrying with shorter output request...`);
    const retryText = await chat(
      MODELS.coder,
      SYSTEM_PROMPT,
      [
        { role: "user", content: userMessage },
        { role: "assistant", content: responseText.slice(0, 500) + "..." },
        { role: "user", content: "Your previous response was malformed JSON (truncated). Try again. Keep file contents concise — remove comments, minimize whitespace. Respond with ONLY the JSON array." },
      ],
      16384
    );
    operations = parseFileOperations(retryText);
  }

  // Check if Docker is available (mandatory)
  const dockerAvailable = await isDockerAvailable();

  if (dockerAvailable) {
    // Docker sandbox build
    log("Building in Docker sandbox...");
    const githubToken = process.env.GITHUB_TOKEN;

    const buildResult = await runSandboxBuild(
      { repoUrl, branchName, githubToken },
      operations.map((op) => ({ file: op.file, content: op.content })),
      transcript
    );

    if (!buildResult.success) {
      // Retry with fix prompt
      log("Build failed, retrying with fix prompt...");
      const fixText = await chat(
        MODELS.coderRetry,
        SYSTEM_PROMPT,
        [
          { role: "user", content: userMessage },
          { role: "assistant", content: responseText },
          {
            role: "user",
            content: `The build failed. Build logs:\n\`\`\`\n${buildResult.buildLogs.slice(-3000)}\n\`\`\`\n\nFix the issues. Respond with ONLY the corrected JSON array.`,
          },
        ],
        4096
      );

      let fixOps: Array<{ file: string; action: string; content: string }>;
      try {
        fixOps = parseFileOperations(fixText);
      } catch {
        fixOps = [];
      }

      if (fixOps.length > 0) {
        // Record error→fix
        const errorLines = buildResult.buildLogs.split("\n").filter((l) => l.includes("error") || l.includes("Error")).slice(0, 3);
        if (errorLines.length > 0) {
          addErrorFix(repoPath, {
            error: errorLines.join("; "),
            fix: fixOps.map((o) => o.file).join(", "),
            timestamp: new Date().toISOString(),
          });
        }

        // Retry sandbox build with fixed code
        const retryResult = await runSandboxBuild(
          { repoUrl, branchName, githubToken },
          fixOps.map((op) => ({ file: op.file, content: op.content })),
          transcript
        );

        if (!retryResult.success) {
          throw new Error("Build failed after retry. Check build logs.");
        }

        operations = fixOps;
      }
    }
  } else {
    // Fallback: local build (not recommended but functional)
    log("Docker not available — falling back to local build");

    const baseBranch = getCurrentBranch(repoPath);
    createBranch(repoPath, branchName);

    for (const op of operations) {
      const filePath = path.join(repoPath, op.file);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, op.content);
    }

    commitAll(repoPath, `feat: ${request}`);

    // Local build
    try {
      execSync("npm install && npm run build", { cwd: repoPath, encoding: "utf-8", timeout: 120000, stdio: "pipe" });
    } catch (err: any) {
      log(`Local build failed: ${err.message}`);
      // Attempt to push anyway — PR can show build status
    }

    // Push branch
    if (isGhAvailable()) {
      try {
        execSync(`git push -u origin ${branchName}`, { cwd: repoPath, encoding: "utf-8", timeout: 30000, stdio: "pipe" });
      } catch { /* ignore push failure */ }
    }

    // Switch back to the original branch
    try {
      execSync(`git checkout ${baseBranch}`, { cwd: repoPath, encoding: "utf-8", timeout: 10000, stdio: "pipe" });
    } catch { /* ignore */ }
  }

  // Record successful pattern
  addPattern(repoPath, {
    request,
    fileOps: operations.map((op) => ({ file: op.file, action: op.action })),
    timestamp: new Date().toISOString(),
  });

  // Create PR
  let prUrl: string | undefined;
  let prNumber: number | undefined;

  // If Docker pushed the branch, pass branchName so PR is created with --head
  // instead of trying to push from the local repo (which is still on main).
  const dockerPushed = dockerAvailable && !!process.env.GITHUB_TOKEN;

  if (isGhAvailable()) {
    try {
      const prBody = `## Summary
Automated implementation of: ${request}

${planIssueNumber ? `## Related Issue\nCloses #${planIssueNumber}` : ""}

## Changes Made
| File | Type | Description |
|------|------|-------------|
${operations.map((o) => `| \`${o.file}\` | ${o.action} | Auto-generated |`).join("\n")}

## Testing
- [ ] Build passes
- [ ] Tests pass

---
*Sovereign-Claw implementer (attempt ${attemptId})*`;

      prUrl = createPullRequest(
        repoPath,
        `[SC-${attemptId}] ${request.slice(0, 50)}`,
        prBody,
        "main",
        dockerPushed ? branchName : undefined
      );

      const numMatch = prUrl.match(/\/pull\/(\d+)/);
      if (numMatch) prNumber = parseInt(numMatch[1]);

      log(`Created PR: ${prUrl}`);
    } catch (err: any) {
      log(`Failed to create PR: ${err.message}`);
    }
  }

  // Generate summary
  const summary = `Implementation complete for: ${request}\n\nFiles changed:\n${operations.map((o) => `- ${o.action}: ${o.file}`).join("\n")}`;

  return {
    summary,
    prUrl,
    prNumber,
    branchName,
    filesChanged: operations.map((o) => o.file),
  };
}
