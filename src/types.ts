export interface AgentResult {
  agent: string;
  status: "success" | "failure";
  durationMs: number;
  artifact?: string;
  error?: string;
}

export interface TranscriptEntry {
  timestamp: string;
  agent: string;
  event: "start" | "progress" | "artifact" | "error" | "complete";
  message: string;
  data?: Record<string, unknown>;
}

export interface ContextReport {
  fileTree: string;
  keyComponents: string[];
  dependencies: Record<string, string>;
  entryPoints: string[];
  summary: string;
}

export interface BuildLogEntry {
  timestamp: string;
  step: string;
  command?: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}

export interface AuditReport {
  screenshotBefore?: string;
  screenshotAfter?: string;
  analysis: string;
  verdict: "pass" | "fail" | "warning";
  details: string;
}

export interface Verdict {
  request: string;
  contextAgent: AgentResult;
  buildAgent: AgentResult;
  visualAgent: AgentResult;
  overallVerdict: "PASS" | "FAIL";
  summary: string;
  deployUrl?: string;
}
