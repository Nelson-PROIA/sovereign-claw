import { EventEmitter } from "events";
import { TranscriptEntry } from "./types.js";

export interface EventBusEvents {
  "pipeline:start": { repo: string; request: string };
  "pipeline:complete": { verdict: string; summary: string; deployUrl?: string };
  "agent:start": { agent: string; message: string };
  "agent:progress": { agent: string; message: string };
  "agent:artifact": { agent: string; message: string; path?: string };
  "agent:error": { agent: string; message: string };
  "agent:complete": { agent: string; message: string };
  "voice:audio": { buffer: Buffer; label: string };
  "explorer:onboard": { repoId: string; repoPath: string };
  "explorer:query": { repoId: string; question: string };
  "explorer:response": { repoId: string; answer: string };
  "explorer:diagram": { repoId: string; diagramPath: string };
  // Build pipeline events
  "build:planning": { attemptId: string; request: string; repoId: string };
  "build:plan_ready": { attemptId: string; issueUrl?: string };
  "build:awaiting_approval": { attemptId: string; phase: string };
  "build:implementing": { attemptId: string };
  "build:impl_ready": { attemptId: string; prUrl?: string };
  "build:validating": { attemptId: string };
  "build:complete": { attemptId: string; confidence: number; verdict: string };
  "build:cancelled": { attemptId: string; phase: string };
  // Session events
  "session:repo_selected": { sessionId: string; repoId: string; repoUrl: string };
  "session:intent": { sessionId: string; intent: string; confidence: number };
  transcript: TranscriptEntry;
}

class TypedEventBus extends EventEmitter {
  emit<K extends keyof EventBusEvents>(event: K, data: EventBusEvents[K]): boolean {
    return super.emit(event, data);
  }

  on<K extends keyof EventBusEvents>(event: K, listener: (data: EventBusEvents[K]) => void): this {
    return super.on(event, listener);
  }
}

export const eventBus = new TypedEventBus();
