import fs from "fs";
import path from "path";
import { AgentResult } from "../types.js";
import { Transcript } from "../transcript.js";
import { getFileTree } from "../tools/git-ops.js";
import {
  hasRepoChanged,
  getRepoMemory,
  updateRepoMemory,
  getCurrentCommitHash,
  getChangedFiles,
} from "../memory/store.js";

const SYSTEM_PROMPT = `You are the Context Cartographer. Your job is to analyze a code repository and produce a structured context report in Markdown.

Given a file tree and the contents of key files, produce a report with these sections:

# Repository Context

## File Tree
(the full file tree)

## Key Components
- List each important component/module with a one-line description

## Dependencies
- List key dependencies from package.json with their purpose

## Entry Points
- List the main entry points (index.html, main.tsx, App.tsx, etc.)

## Architecture Summary
A 2-3 sentence summary of how the app is structured.

Be concise and factual. This report will be used by a code generation agent.`;

export async function runContextCartographer(
  repoPath: string,
  artifactsDir: string,
  transcript: Transcript
): Promise<AgentResult> {
  const start = Date.now();
  const agent = "context-cartographer";

  transcript.log({ agent, event: "start", message: "Mapping repository structure..." });

  try {
    // Check memory cache
    const repoChanged = hasRepoChanged(repoPath);
    const memory = getRepoMemory(repoPath);

    if (!repoChanged && memory?.context) {
      transcript.log({ agent, event: "progress", message: "Cache hit — repo unchanged, using cached context" });

      const outputPath = path.join(artifactsDir, "CONTEXT.md");
      fs.writeFileSync(outputPath, memory.context);

      transcript.log({
        agent,
        event: "artifact",
        message: `Wrote CONTEXT.md from cache (${memory.context.length} chars)`,
      });
      transcript.log({ agent, event: "complete", message: "Context mapping complete (cached)" });

      return {
        agent,
        status: "success",
        durationMs: Date.now() - start,
        artifact: outputPath,
      };
    }

    // Gather repo info
    const fileTree = getFileTree(repoPath);
    transcript.log({ agent, event: "progress", message: `Found ${fileTree.split("\n").length} files` });

    // If we have a cached context and only some files changed, note that
    let deltaNote = "";
    if (memory?.lastCommitHash) {
      const changed = getChangedFiles(repoPath, memory.lastCommitHash);
      if (changed.length > 0 && changed.length < 20) {
        deltaNote = `\n\nNote: Only these files changed since last analysis:\n${changed.map((f) => `- ${f}`).join("\n")}`;
        transcript.log({ agent, event: "progress", message: `Delta: ${changed.length} files changed since last analysis` });
      }
    }

    // Read key files
    const keyFiles: Record<string, string> = {};
    const filesToRead = [
      "package.json",
      "src/App.tsx",
      "src/App.jsx",
      "src/main.tsx",
      "src/main.jsx",
      "index.html",
      "vite.config.ts",
      "vite.config.js",
      "src/App.css",
      "src/index.css",
    ];

    for (const f of filesToRead) {
      const fullPath = path.join(repoPath, f);
      if (fs.existsSync(fullPath)) {
        keyFiles[f] = fs.readFileSync(fullPath, "utf-8");
      }
    }

    // Also read any component files
    const componentDir = path.join(repoPath, "src/components");
    if (fs.existsSync(componentDir)) {
      const components = fs.readdirSync(componentDir);
      for (const c of components) {
        const fullPath = path.join(componentDir, c);
        if (fs.statSync(fullPath).isFile()) {
          keyFiles[`src/components/${c}`] = fs.readFileSync(fullPath, "utf-8");
        }
      }
    }

    transcript.log({ agent, event: "progress", message: `Read ${Object.keys(keyFiles).length} key files` });

    // Call LLM via OpenRouter
    const { chat, MODELS } = await import("../llm.js");
    const userMessage = `Here is the repository to analyze:

## File Tree
\`\`\`
${fileTree}
\`\`\`

## File Contents
${Object.entries(keyFiles)
  .map(([name, content]) => `### ${name}\n\`\`\`\n${content}\n\`\`\``)
  .join("\n\n")}
${deltaNote}

Produce the context report now.`;

    const report = await chat(
      MODELS.fast,
      SYSTEM_PROMPT,
      [{ role: "user", content: userMessage }],
      2000
    );

    // Write artifact
    const outputPath = path.join(artifactsDir, "CONTEXT.md");
    fs.writeFileSync(outputPath, report);

    // Save to memory
    updateRepoMemory(repoPath, {
      repoPath: path.resolve(repoPath),
      lastCommitHash: getCurrentCommitHash(repoPath),
      lastAnalyzedAt: new Date().toISOString(),
      context: report,
    });

    transcript.log({
      agent,
      event: "artifact",
      message: `Wrote CONTEXT.md (${report.length} chars)`,
    });

    transcript.log({ agent, event: "complete", message: "Context mapping complete" });

    return {
      agent,
      status: "success",
      durationMs: Date.now() - start,
      artifact: outputPath,
    };
  } catch (err: any) {
    transcript.log({ agent, event: "error", message: err.message });
    return {
      agent,
      status: "failure",
      durationMs: Date.now() - start,
      error: err.message,
    };
  }
}
