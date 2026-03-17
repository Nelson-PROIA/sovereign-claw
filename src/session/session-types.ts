export type BuildPhase =
  | "planning"
  | "awaiting_plan_approval"
  | "implementing"
  | "awaiting_impl_approval"
  | "validating"
  | "complete"
  | "cancelled";

export interface SelectedRepo {
  url: string;
  localPath: string;
  repoId: string;
  isOnboarded: boolean;
}

export interface BuildPipelineState {
  phase: BuildPhase;
  attemptId: string;
  request: string;
  repoUrl: string;
  repoId: string;
  branchName?: string;
  planMarkdown?: string;
  planIssueUrl?: string;
  planIssueNumber?: number;
  prUrl?: string;
  prNumber?: number;
  validationResult?: {
    confidence: number;
    verdict: "merge" | "hold" | "reject";
    reasoning: string;
    issues: string[];
  };
  revisionFeedback?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationTurn {
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}

export interface Session {
  id: string;
  selectedRepo?: SelectedRepo;
  buildPipeline?: BuildPipelineState;
  conversationHistory: ConversationTurn[];
  lastActivityAt: string;
  createdAt: string;
}
