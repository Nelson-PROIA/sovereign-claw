export interface PatternEntry {
  request: string;
  fileOps: Array<{ file: string; action: string }>;
  timestamp: string;
}

export interface ErrorFixEntry {
  error: string;
  fix: string;
  timestamp: string;
}

export interface ArchitectureInfo {
  summary: string;
  components: Array<{ name: string; description: string; path: string }>;
  dependencies: string[];
  diagram?: string; // Mermaid source
}

export interface GitInsights {
  keyCommits: Array<{ hash: string; subject: string; author: string; filesChanged: number }>;
  contributors: Array<{ name: string; commits: number; topFiles: string[] }>;
  recentActivity: { totalCommits: number; activeDays: number; topAuthors: string[] };
}

export interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}

export interface ConversationHistory {
  messages: ConversationMessage[];
  lastTopic: string;
}

export interface RepoMemory {
  repoPath: string;
  lastCommitHash: string;
  lastAnalyzedAt: string;
  context: string;
  patterns: PatternEntry[];
  errorFixes: ErrorFixEntry[];
  // Explorer mode additions
  architecture?: ArchitectureInfo;
  gitInsights?: GitInsights;
  conversationHistory?: ConversationHistory;
  onboardedAt?: string;
  lastAnalyzedCommit?: string;
  stack?: string[];
  fileCount?: number;
}

export interface FeatureAttempt {
  id: string;
  repoId: string;
  request: string;
  status: "planning" | "implementing" | "validating" | "complete" | "cancelled";
  planIssueUrl?: string;
  prUrl?: string;
  branchName?: string;
  validationConfidence?: number;
  createdAt: string;
  completedAt?: string;
}

export interface MemoryStore {
  version: number;
  repos: Record<string, RepoMemory>;
}
