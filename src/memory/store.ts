import fs from "fs";
import path from "path";
import os from "os";
import { execSync } from "child_process";
import {
  MemoryStore,
  RepoMemory,
  PatternEntry,
  ErrorFixEntry,
  ArchitectureInfo,
  GitInsights,
  ConversationMessage,
  FeatureAttempt,
} from "./types.js";

const MEMORY_DIR = path.join(os.homedir(), ".sovereign-claw");
const MEMORY_FILE = path.join(MEMORY_DIR, "memory.json");

function ensureDir() {
  fs.mkdirSync(MEMORY_DIR, { recursive: true });
}

export function loadMemory(): MemoryStore {
  ensureDir();
  if (!fs.existsSync(MEMORY_FILE)) {
    return { version: 1, repos: {} };
  }
  try {
    return JSON.parse(fs.readFileSync(MEMORY_FILE, "utf-8"));
  } catch {
    return { version: 1, repos: {} };
  }
}

export function saveMemory(store: MemoryStore): void {
  ensureDir();
  fs.writeFileSync(MEMORY_FILE, JSON.stringify(store, null, 2));
}

export function getRepoMemory(repoPath: string): RepoMemory | null {
  const store = loadMemory();
  const key = path.resolve(repoPath);
  return store.repos[key] || null;
}

export function updateRepoMemory(repoPath: string, update: Partial<RepoMemory>): void {
  const store = loadMemory();
  const key = path.resolve(repoPath);
  const existing = store.repos[key] || {
    repoPath: key,
    lastCommitHash: "",
    lastAnalyzedAt: "",
    context: "",
    patterns: [],
    errorFixes: [],
  };
  store.repos[key] = { ...existing, ...update };
  saveMemory(store);
}

export function hasRepoChanged(repoPath: string): boolean {
  const memory = getRepoMemory(repoPath);
  if (!memory || !memory.lastCommitHash) return true;
  try {
    const currentHash = execSync("git rev-parse HEAD", {
      cwd: repoPath,
      encoding: "utf-8",
    }).trim();
    return currentHash !== memory.lastCommitHash;
  } catch {
    return true;
  }
}

export function getCurrentCommitHash(repoPath: string): string {
  try {
    return execSync("git rev-parse HEAD", {
      cwd: repoPath,
      encoding: "utf-8",
    }).trim();
  } catch {
    return "";
  }
}

export function getChangedFiles(repoPath: string, sinceHash: string): string[] {
  try {
    const output = execSync(`git diff --name-only ${sinceHash}..HEAD`, {
      cwd: repoPath,
      encoding: "utf-8",
    }).trim();
    return output ? output.split("\n") : [];
  } catch {
    return [];
  }
}

export function addPattern(repoPath: string, pattern: PatternEntry): void {
  const store = loadMemory();
  const key = path.resolve(repoPath);
  if (!store.repos[key]) return;
  store.repos[key].patterns.push(pattern);
  // Keep last 50 patterns
  if (store.repos[key].patterns.length > 50) {
    store.repos[key].patterns = store.repos[key].patterns.slice(-50);
  }
  saveMemory(store);
}

export function addErrorFix(repoPath: string, entry: ErrorFixEntry): void {
  const store = loadMemory();
  const key = path.resolve(repoPath);
  if (!store.repos[key]) return;
  store.repos[key].errorFixes.push(entry);
  if (store.repos[key].errorFixes.length > 50) {
    store.repos[key].errorFixes = store.repos[key].errorFixes.slice(-50);
  }
  saveMemory(store);
}

export function getRelevantPatterns(repoPath: string, request: string): PatternEntry[] {
  const memory = getRepoMemory(repoPath);
  if (!memory) return [];
  const keywords = request.toLowerCase().split(/\s+/);
  return memory.patterns.filter((p) =>
    keywords.some((kw) => p.request.toLowerCase().includes(kw))
  );
}

// Explorer mode memory functions

export function updateArchitecture(repoPath: string, architecture: ArchitectureInfo): void {
  updateRepoMemory(repoPath, { architecture });
}

export function updateGitInsights(repoPath: string, gitInsights: GitInsights): void {
  updateRepoMemory(repoPath, { gitInsights });
}

export function addConversationMessage(repoPath: string, message: ConversationMessage, topic?: string): void {
  const store = loadMemory();
  const key = path.resolve(repoPath);
  if (!store.repos[key]) return;

  const history = store.repos[key].conversationHistory || { messages: [], lastTopic: "" };
  history.messages.push(message);
  // Keep last 50 messages
  if (history.messages.length > 50) {
    history.messages = history.messages.slice(-50);
  }
  if (topic) history.lastTopic = topic;

  store.repos[key].conversationHistory = history;
  saveMemory(store);
}

export function getConversationHistory(repoPath: string): ConversationMessage[] {
  const memory = getRepoMemory(repoPath);
  return memory?.conversationHistory?.messages || [];
}

export function isRepoOnboarded(repoPath: string): boolean {
  const memory = getRepoMemory(repoPath);
  return !!(memory?.onboardedAt && memory?.architecture);
}

export function findRepoByUrl(repoUrl: string): string | null {
  const store = loadMemory();
  // Check if any repo path contains the owner/name from the URL
  const match = repoUrl.match(/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?$/);
  if (!match) return null;

  const suffix = path.join(match[1], match[2]);
  for (const key of Object.keys(store.repos)) {
    if (key.includes(suffix) && store.repos[key].onboardedAt) {
      return key;
    }
  }
  return null;
}

// Feature attempt tracking — stored as markdown in ~/.sovereign-claw/attempts/

const ATTEMPTS_DIR = path.join(os.homedir(), ".sovereign-claw", "attempts");

export function saveFeatureAttempt(attempt: FeatureAttempt): void {
  const dir = path.join(ATTEMPTS_DIR, attempt.repoId.replace("/", "_"));
  fs.mkdirSync(dir, { recursive: true });

  const filePath = path.join(dir, `${attempt.id}.md`);
  const md = `# Feature Attempt: ${attempt.id}

## Request
${attempt.request}

## Status: ${attempt.status}

## Details
- Repo: ${attempt.repoId}
- Branch: ${attempt.branchName || "N/A"}
- Plan Issue: ${attempt.planIssueUrl || "N/A"}
- PR: ${attempt.prUrl || "N/A"}
- Validation Confidence: ${attempt.validationConfidence ?? "N/A"}
- Created: ${attempt.createdAt}
- Completed: ${attempt.completedAt || "In progress"}

---
*Sovereign-Claw attempt tracking*
`;
  fs.writeFileSync(filePath, md);
}

export function loadFeatureAttempt(repoId: string, attemptId: string): FeatureAttempt | null {
  const dir = path.join(ATTEMPTS_DIR, repoId.replace("/", "_"));
  const filePath = path.join(dir, `${attemptId}.md`);
  if (!fs.existsSync(filePath)) return null;
  // Parse from markdown — simplified
  const content = fs.readFileSync(filePath, "utf-8");
  const statusMatch = content.match(/## Status: (\w+)/);
  const requestMatch = content.match(/## Request\n(.+)/);
  return {
    id: attemptId,
    repoId,
    request: requestMatch?.[1] || "",
    status: (statusMatch?.[1] as FeatureAttempt["status"]) || "planning",
    createdAt: "",
  };
}

export function getOnboardedRepos(): Array<{ url: string; id: string; onboardedAt: string }> {
  const store = loadMemory();
  const repos: Array<{ url: string; id: string; onboardedAt: string }> = [];

  for (const [repoPath, memory] of Object.entries(store.repos)) {
    if (!memory.onboardedAt) continue;
    // Extract owner/name from the path
    const match = repoPath.match(/repos\/([\w.-]+)\/([\w.-]+)$/);
    if (match) {
      repos.push({
        url: `https://github.com/${match[1]}/${match[2]}`,
        id: `${match[1]}/${match[2]}`,
        onboardedAt: memory.onboardedAt,
      });
    }
  }

  return repos.sort((a, b) => b.onboardedAt.localeCompare(a.onboardedAt));
}
