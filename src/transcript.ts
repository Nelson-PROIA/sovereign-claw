import fs from "fs";
import path from "path";
import chalk from "chalk";
import { TranscriptEntry } from "./types.js";
import { eventBus } from "./event-bus.js";

const AGENT_COLORS: Record<string, chalk.Chalk> = {
  orchestrator: chalk.white.bold,
  "context-cartographer": chalk.cyan,
  "sandbox-builder": chalk.yellow,
  "visual-auditor": chalk.magenta,
  "repo-explorer": chalk.blue,
  "explorer-qa": chalk.blueBright,
};

export class Transcript {
  private filePath: string;

  constructor(artifactsDir: string) {
    this.filePath = path.join(artifactsDir, "transcript.jsonl");
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    // Clear previous transcript
    fs.writeFileSync(this.filePath, "");
  }

  log(entry: Omit<TranscriptEntry, "timestamp">) {
    const full: TranscriptEntry = {
      timestamp: new Date().toISOString(),
      ...entry,
    };

    // Append to JSONL
    fs.appendFileSync(this.filePath, JSON.stringify(full) + "\n");

    // Emit to event bus
    eventBus.emit("transcript", full);

    // Emit typed agent events
    const agentEventMap: Record<string, keyof typeof eventBus extends never ? never : string> = {
      start: "agent:start",
      progress: "agent:progress",
      artifact: "agent:artifact",
      error: "agent:error",
      complete: "agent:complete",
    };
    const busEvent = agentEventMap[entry.event];
    if (busEvent && entry.agent !== "orchestrator") {
      (eventBus as any).emit(busEvent, { agent: entry.agent, message: entry.message, path: (entry.data as any)?.path });
    }

    // Colorized terminal output
    const colorFn = AGENT_COLORS[entry.agent] || chalk.gray;
    const icon = this.eventIcon(entry.event);
    const agentTag = colorFn(`[${entry.agent}]`);
    const msg = entry.event === "error" ? chalk.red(entry.message) : entry.message;

    console.log(`${icon} ${agentTag} ${msg}`);
  }

  private eventIcon(event: TranscriptEntry["event"]): string {
    switch (event) {
      case "start":
        return chalk.green("▶");
      case "progress":
        return chalk.blue("◆");
      case "artifact":
        return chalk.yellow("📄");
      case "error":
        return chalk.red("✖");
      case "complete":
        return chalk.green("✔");
    }
  }
}
