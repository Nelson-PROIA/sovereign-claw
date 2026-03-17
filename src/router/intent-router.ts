import { RouterResult, ROUTER_SYSTEM_PROMPT } from "./router-types.js";
import { chat, MODELS } from "../llm.js";

export async function classifyIntent(
  message: string,
  sessionContext: {
    selectedRepo?: string;
    buildPhase?: string;
  }
): Promise<RouterResult> {
  const contextLines: string[] = [];
  if (sessionContext.selectedRepo) {
    contextLines.push(`Active repo: ${sessionContext.selectedRepo}`);
  }
  if (sessionContext.buildPhase) {
    contextLines.push(`Build pipeline phase: ${sessionContext.buildPhase}`);
  }

  const userContent = contextLines.length > 0
    ? `Session context:\n${contextLines.join("\n")}\n\nUser message: ${message}`
    : `User message: ${message}`;

  const response = await chat(
    MODELS.router,
    ROUTER_SYSTEM_PROMPT,
    [{ role: "user", content: userContent }],
    200
  );

  try {
    let jsonText = response.trim();
    const jsonMatch = jsonText.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
    if (jsonMatch) jsonText = jsonMatch[1].trim();

    const parsed = JSON.parse(jsonText);
    return {
      intent: parsed.intent || "unknown",
      repoUrl: parsed.repoUrl || undefined,
      query: parsed.query || undefined,
      confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0.5,
      reasoning: parsed.reasoning || "",
    };
  } catch {
    // Fallback: simple heuristic if LLM parse fails
    return fallbackClassify(message);
  }
}

function fallbackClassify(message: string): RouterResult {
  const lower = message.toLowerCase().trim();
  const githubUrlMatch = message.match(/https?:\/\/github\.com\/[\w.-]+\/[\w.-]+/);

  if (/^(yes|go ahead|approve|looks good|lgtm|continue|ship it|do it)\b/i.test(lower)) {
    return { intent: "approve", confidence: 0.8, reasoning: "approval keyword" };
  }
  if (/^(no|stop|cancel|abort|don't|reject)\b/i.test(lower)) {
    return { intent: "reject", confidence: 0.8, reasoning: "rejection keyword" };
  }
  if (/^(change|instead|actually|but|revise|modify the plan)\b/i.test(lower)) {
    return { intent: "revise", confidence: 0.7, reasoning: "revision keyword" };
  }
  if (/\b(list|show)\b.*\brepos?\b/i.test(lower)) {
    return { intent: "list_repos", confidence: 0.8, reasoning: "list repos keyword" };
  }

  const isQuestion = /^(what|how|why|where|who|when|does|is|can|show|explain|describe|tell|which)\b/i.test(lower);
  const isBuild = /\b(add|create|build|implement|modify|change|toggle|remove|update|fix|refactor)\b/i.test(lower);

  if (githubUrlMatch) {
    const repoUrl = githubUrlMatch[0];
    if (isBuild) return { intent: "build", repoUrl, query: message, confidence: 0.7, reasoning: "URL + build keyword" };
    if (isQuestion) return { intent: "query", repoUrl, query: message, confidence: 0.7, reasoning: "URL + question" };
    return { intent: "explore", repoUrl, confidence: 0.7, reasoning: "URL only" };
  }

  if (isBuild) return { intent: "build", query: message, confidence: 0.6, reasoning: "build keyword" };
  if (isQuestion) return { intent: "query", query: message, confidence: 0.6, reasoning: "question keyword" };

  return { intent: "unknown", confidence: 0.3, reasoning: "no match" };
}
