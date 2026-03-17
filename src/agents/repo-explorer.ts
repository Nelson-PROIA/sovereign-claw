import fs from "fs";
import path from "path";
import chalk from "chalk";
import { AgentResult } from "../types.js";
import { Transcript } from "../transcript.js";
import { cloneOrPull, getRepoId, getRepoLocalPath } from "../repo/repo-manager.js";
import { getKeyCommits, getContributorMap, getRecentActivity, detectStack } from "../repo/git-history.js";
import { updateRepoMemory, getCurrentCommitHash, isRepoOnboarded } from "../memory/store.js";
import { runContextCartographer } from "./context-cartographer.js";
import { renderDiagram, generateArchitectureDiagram } from "../tools/mermaid-render.js";
import { eventBus } from "../event-bus.js";
import { ArchitectureInfo, GitInsights } from "../memory/types.js";

export interface ExplorerOnboardResult extends AgentResult {
  repoId: string;
  repoPath: string;
  stack: string[];
  fileCount: number;
  contributorCount: number;
  isActive: boolean;
  diagramPath?: string;
}

export async function onboardRepo(
  repoUrl: string,
  artifactsDir: string,
  transcript: Transcript
): Promise<ExplorerOnboardResult> {
  const start = Date.now();
  const agent = "repo-explorer";
  const repoId = getRepoId(repoUrl);

  transcript.log({ agent, event: "start", message: `Onboarding ${repoId}...` });

  try {
    // Step 1: Clone or pull
    transcript.log({ agent, event: "progress", message: "Cloning repository..." });
    const repoPath = await cloneOrPull(repoUrl);
    transcript.log({ agent, event: "progress", message: `Cloned to ${repoPath}` });

    // Step 2: Run context cartographer
    transcript.log({ agent, event: "progress", message: "Running context analysis..." });
    const explorerArtifacts = path.join(artifactsDir, "explorer", repoId.replace("/", "_"));
    fs.mkdirSync(explorerArtifacts, { recursive: true });
    await runContextCartographer(repoPath, explorerArtifacts, transcript);

    // Step 3: Git history analysis
    transcript.log({ agent, event: "progress", message: "Analyzing git history..." });
    const keyCommits = getKeyCommits(repoPath);
    const contributors = getContributorMap(repoPath);
    const activity = getRecentActivity(repoPath);
    const stack = detectStack(repoPath);

    const gitInsights: GitInsights = {
      keyCommits: keyCommits.map((c) => ({
        hash: c.hash,
        subject: c.subject,
        author: c.author,
        filesChanged: c.filesChanged,
      })),
      contributors: contributors.map((c) => ({
        name: c.name,
        commits: c.commits,
        topFiles: c.topFiles,
      })),
      recentActivity: {
        totalCommits: activity.totalCommits,
        activeDays: activity.activeDays,
        topAuthors: activity.topAuthors,
      },
    };

    // Step 4: Generate architecture from context + LLM
    transcript.log({ agent, event: "progress", message: "Generating architecture diagram..." });
    const architecture = await generateArchitectureFromContext(repoPath, explorerArtifacts);

    // Step 5: Render diagram
    let diagramPath: string | undefined;
    if (architecture.diagram) {
      try {
        diagramPath = path.join(explorerArtifacts, "architecture.png");
        await renderDiagram(architecture.diagram, diagramPath);
        transcript.log({ agent, event: "artifact", message: "Generated architecture diagram" });
      } catch {
        transcript.log({ agent, event: "progress", message: "Diagram rendering failed (non-critical)" });
        diagramPath = undefined;
      }
    }

    // Count files
    const { execSync } = await import("child_process");
    let fileCount = 0;
    try {
      const files = execSync("git ls-files", { cwd: repoPath, encoding: "utf-8" }).trim();
      fileCount = files ? files.split("\n").length : 0;
    } catch { /* ignore */ }

    // Step 6: Save to memory
    updateRepoMemory(repoPath, {
      repoPath,
      lastCommitHash: getCurrentCommitHash(repoPath),
      lastAnalyzedAt: new Date().toISOString(),
      architecture,
      gitInsights,
      onboardedAt: new Date().toISOString(),
      lastAnalyzedCommit: getCurrentCommitHash(repoPath),
      stack,
      fileCount,
    });

    eventBus.emit("explorer:onboard", { repoId, repoPath });

    transcript.log({ agent, event: "complete", message: `Onboarded ${repoId}` });

    return {
      agent,
      status: "success",
      durationMs: Date.now() - start,
      artifact: explorerArtifacts,
      repoId,
      repoPath,
      stack,
      fileCount,
      contributorCount: contributors.length,
      isActive: activity.totalCommits > 0,
      diagramPath,
    };
  } catch (err: any) {
    transcript.log({ agent, event: "error", message: err.message });
    return {
      agent,
      status: "failure",
      durationMs: Date.now() - start,
      error: err.message,
      repoId,
      repoPath: "",
      stack: [],
      fileCount: 0,
      contributorCount: 0,
      isActive: false,
    };
  }
}

async function generateArchitectureFromContext(
  repoPath: string,
  artifactsDir: string
): Promise<ArchitectureInfo> {
  const contextPath = path.join(artifactsDir, "CONTEXT.md");
  const context = fs.existsSync(contextPath)
    ? fs.readFileSync(contextPath, "utf-8")
    : "";

  const { chat, MODELS } = await import("../llm.js");

  const response = await chat(
    MODELS.fast,
    `You are an architecture analyzer. Given a repository context, extract:
1. A one-paragraph architecture summary
2. A list of key components (name, description, file path)
3. Key dependencies

Respond in JSON format:
{
  "summary": "...",
  "components": [{"name": "...", "description": "...", "path": "..."}],
  "dependencies": ["..."]
}

Respond with ONLY the JSON, no markdown.`,
    [{ role: "user", content: context || "No context available. Analyze based on file structure." }],
    1500
  );

  let summary = "";
  let components: Array<{ name: string; description: string; path: string }> = [];
  let dependencies: string[] = [];

  try {
    let jsonText = response.trim();
    const jsonMatch = jsonText.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
    if (jsonMatch) jsonText = jsonMatch[1].trim();

    const parsed = JSON.parse(jsonText);
    summary = parsed.summary || "";
    components = parsed.components || [];
    dependencies = parsed.dependencies || [];
  } catch {
    console.log(chalk.gray("  [repo-explorer] JSON parse failed for architecture — using fallback"));
    summary = context.slice(0, 500);

    // Extract components from file tree as fallback
    try {
      const { execSync: exec } = await import("child_process");
      const files = exec("git ls-files", { cwd: repoPath, encoding: "utf-8" }).trim().split("\n");
      const srcFiles = files.filter((f: string) => /\.(tsx?|jsx?|py|go|rs)$/.test(f) && !f.includes("node_modules"));
      // Group by top-level directory
      const dirs = new Map<string, string[]>();
      for (const f of srcFiles.slice(0, 50)) {
        const dir = f.includes("/") ? f.split("/")[0] : ".";
        if (!dirs.has(dir)) dirs.set(dir, []);
        dirs.get(dir)!.push(f);
      }
      components = Array.from(dirs.entries()).map(([dir, files]) => ({
        name: dir,
        description: `${files.length} source files`,
        path: dir,
      }));
    } catch { /* ignore */ }
  }

  // Always attempt diagram generation — even from partial/fallback data
  let diagram: string | undefined;
  try {
    diagram = generateArchitectureDiagram(components, dependencies);
  } catch (err: any) {
    console.log(chalk.gray(`  [repo-explorer] Diagram generation skipped: ${err.message}`));
  }

  // If no components for diagram, generate a simple one from directories
  if (!diagram && components.length === 0) {
    try {
      const { execSync: exec } = await import("child_process");
      const files = exec("git ls-files", { cwd: repoPath, encoding: "utf-8" }).trim().split("\n");
      const topDirs = [...new Set(files.filter((f: string) => f.includes("/")).map((f: string) => f.split("/")[0]))].slice(0, 8);
      if (topDirs.length > 0) {
        const nodes = topDirs.map((d: string) => `    ${d}[${d}]`).join("\n");
        diagram = `graph TD\n${nodes}`;
      }
    } catch { /* ignore */ }
  }

  return { summary, components, dependencies, diagram };
}
