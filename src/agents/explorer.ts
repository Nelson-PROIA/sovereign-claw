import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { AgentResult } from "../types.js";
import { Transcript } from "../transcript.js";
import {
  getRepoMemory,
  addConversationMessage,
  getConversationHistory,
} from "../memory/store.js";
import { renderDiagram } from "../tools/mermaid-render.js";
import { eventBus } from "../event-bus.js";
import { chatWithTools, MODELS } from "../llm.js";
import OpenAI from "openai";

export interface ExplorerQueryResult extends AgentResult {
  answer: string;
  diagramPath?: string;
}

const MAX_TOOL_CALLS = 5;

const TOOLS: OpenAI.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read the contents of a source file from the repository",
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
      description: "Search the repository for a code pattern using grep",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Search pattern (regex supported)" },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_directory",
      description: "List files in a directory within the repository",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative directory path (use '.' for root)" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_diagram",
      description: "Generate a Mermaid architecture/flow diagram. Call this when the user asks for a visual diagram or when a diagram would help explain the answer.",
      parameters: {
        type: "object",
        properties: {
          description: {
            type: "string",
            description: "What the diagram should show (e.g., 'data flow from API to UI', 'component hierarchy')",
          },
          mermaid_code: {
            type: "string",
            description: "The Mermaid diagram source code",
          },
        },
        required: ["description", "mermaid_code"],
      },
    },
  },
];

function executeToolCall(
  repoPath: string,
  name: string,
  args: Record<string, string>,
  artifactsDir: string
): { result: string; diagramPath?: string } {
  switch (name) {
    case "read_file": {
      const filePath = path.join(repoPath, args.path);
      if (!fs.existsSync(filePath)) {
        return { result: `File not found: ${args.path}` };
      }
      const content = fs.readFileSync(filePath, "utf-8");
      if (content.length > 8000) {
        return { result: content.slice(0, 8000) + "\n\n... (truncated)" };
      }
      return { result: content };
    }

    case "search_code": {
      try {
        const output = execSync(
          `grep -rn --include='*.ts' --include='*.tsx' --include='*.js' --include='*.jsx' --include='*.css' --include='*.py' --include='*.go' --include='*.rs' '${args.pattern.replace(/'/g, "'\\''")}'`,
          { cwd: repoPath, encoding: "utf-8", timeout: 10000, maxBuffer: 50000 }
        );
        const lines = output.trim().split("\n");
        if (lines.length > 30) {
          return { result: lines.slice(0, 30).join("\n") + `\n\n... (${lines.length - 30} more matches)` };
        }
        return { result: output.trim() || "No matches found." };
      } catch {
        return { result: "No matches found." };
      }
    }

    case "list_directory": {
      const dirPath = path.join(repoPath, args.path || ".");
      if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
        return { result: `Directory not found: ${args.path}` };
      }
      try {
        const entries = fs.readdirSync(dirPath).filter((e) => !e.startsWith(".") && e !== "node_modules");
        const result = entries.map((e) => {
          const full = path.join(dirPath, e);
          const isDir = fs.statSync(full).isDirectory();
          return `${isDir ? "d " : "f "} ${e}`;
        }).join("\n");
        return { result: result || "Empty directory." };
      } catch {
        return { result: `Cannot read directory: ${args.path}` };
      }
    }

    case "generate_diagram": {
      // The diagram will be rendered after the agent loop completes
      return {
        result: `Diagram queued for rendering: ${args.description}`,
        diagramPath: args.mermaid_code, // Pass mermaid code through diagramPath temporarily
      };
    }

    default:
      return { result: `Unknown tool: ${name}` };
  }
}

export async function queryRepo(
  repoPath: string,
  question: string,
  artifactsDir: string,
  transcript: Transcript
): Promise<ExplorerQueryResult> {
  const start = Date.now();
  const agent = "explorer-qa";

  transcript.log({ agent, event: "start", message: `Q: ${question.slice(0, 80)}...` });

  try {
    const memory = getRepoMemory(repoPath);
    if (!memory?.architecture) {
      throw new Error("Repo not onboarded yet. Send the GitHub URL first.");
    }

    // Build base context from memory
    const contextParts: string[] = [];
    contextParts.push(`## Architecture\n${memory.architecture.summary}`);
    if (memory.architecture.components.length > 0) {
      contextParts.push(
        `## Components\n${memory.architecture.components
          .map((c) => `- **${c.name}** (${c.path}): ${c.description}`)
          .join("\n")}`
      );
    }
    if (memory.gitInsights) {
      const gi = memory.gitInsights;
      if (gi.contributors.length > 0) {
        contextParts.push(
          `## Contributors\n${gi.contributors
            .map((c) => `- ${c.name} (${c.commits} commits, works on: ${c.topFiles.slice(0, 3).join(", ")})`)
            .join("\n")}`
        );
      }
    }

    const systemPrompt = `You are an expert code explainer for the repository at ${repoPath}.
You have tools to read files, search code, and list directories in the repo.

Context about this repo:
${contextParts.join("\n\n")}

Rules:
- Use your tools to look up specific code when needed — don't guess
- Keep answers concise (under 300 words unless complexity demands more)
- Reference specific files and line numbers when relevant
- Call generate_diagram when a visual would help explain your answer
- End with 1-2 suggested follow-up exploration directions`;

    // Build messages with conversation history
    const history = getConversationHistory(repoPath).slice(-10);
    const messages: OpenAI.ChatCompletionMessageParam[] = [];
    for (const msg of history) {
      messages.push({ role: msg.role, content: msg.content });
    }
    messages.push({ role: "user", content: question });

    // Agent loop with tool calls
    let diagramPath: string | undefined;
    let pendingMermaidCode: string | undefined;
    let toolCallCount = 0;

    while (toolCallCount < MAX_TOOL_CALLS) {
      const response = await chatWithTools(MODELS.fast, systemPrompt, messages, TOOLS, 2000);
      const choice = response.choices[0];

      if (!choice?.message) break;

      // If no tool calls, we have the final answer
      if (!choice.message.tool_calls || choice.message.tool_calls.length === 0) {
        const answer = choice.message.content || "";

        // Render pending diagram if any
        if (pendingMermaidCode) {
          try {
            const diagDir = path.join(artifactsDir, "diagrams");
            fs.mkdirSync(diagDir, { recursive: true });
            diagramPath = path.join(diagDir, `diagram-${Date.now()}.png`);
            await renderDiagram(pendingMermaidCode, diagramPath);
            transcript.log({ agent, event: "artifact", message: "Generated diagram" });
          } catch {
            diagramPath = undefined;
          }
        }

        // Save to conversation history
        addConversationMessage(repoPath, {
          role: "user", content: question, timestamp: new Date().toISOString(),
        });
        addConversationMessage(repoPath, {
          role: "assistant", content: answer, timestamp: new Date().toISOString(),
        });

        eventBus.emit("explorer:response", {
          repoId: path.basename(path.dirname(repoPath)) + "/" + path.basename(repoPath),
          answer,
        });

        transcript.log({ agent, event: "complete", message: `Answered query (${toolCallCount} tool calls)` });

        return { agent, status: "success", durationMs: Date.now() - start, answer, diagramPath };
      }

      // Process tool calls
      messages.push(choice.message);

      for (const toolCall of choice.message.tool_calls) {
        if (toolCall.type !== "function") continue;
        toolCallCount++;
        const fn = toolCall.function;
        const args = JSON.parse(fn.arguments);
        transcript.log({ agent, event: "progress", message: `Tool: ${fn.name}(${JSON.stringify(args).slice(0, 60)})` });

        const toolResult = executeToolCall(repoPath, fn.name, args, artifactsDir);

        // Track diagram mermaid code
        if (fn.name === "generate_diagram" && toolResult.diagramPath) {
          pendingMermaidCode = toolResult.diagramPath;
        }

        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: toolResult.result,
        });
      }
    }

    // If we exhausted tool calls, provide what we have
    const finalAnswer = "I explored the code but couldn't form a complete answer. Try asking a more specific question.";
    return { agent, status: "success", durationMs: Date.now() - start, answer: finalAnswer };
  } catch (err: any) {
    transcript.log({ agent, event: "error", message: err.message });
    return {
      agent, status: "failure", durationMs: Date.now() - start,
      error: err.message, answer: `Error: ${err.message}`,
    };
  }
}
