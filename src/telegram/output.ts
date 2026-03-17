import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import { Verdict } from "../types.js";

function getBotToken(): string {
  // Check env first
  if (process.env.TELEGRAM_BOT_TOKEN) return process.env.TELEGRAM_BOT_TOKEN;

  // Check openclaw config (actual config path)
  const configPath = path.join(os.homedir(), ".openclaw", "openclaw.json");
  if (fs.existsSync(configPath)) {
    try {
      const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      // Token lives at channels.telegram.botToken
      if (config.channels?.telegram?.botToken) return config.channels.telegram.botToken;
      // Legacy path
      if (config.telegram_bot_token) return config.telegram_bot_token;
    } catch { /* ignore */ }
  }

  throw new Error("No Telegram bot token found (set TELEGRAM_BOT_TOKEN or configure OpenClaw)");
}

/**
 * Read chat ID from OpenClaw's allow-list credential file.
 * The first entry in allowFrom is the user's chat ID.
 */
function getChatIdFromAllowList(): string | null {
  const allowPath = path.join(os.homedir(), ".openclaw", "credentials", "telegram-default-allowFrom.json");
  if (!fs.existsSync(allowPath)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(allowPath, "utf-8"));
    if (Array.isArray(data.allowFrom) && data.allowFrom.length > 0) {
      return String(data.allowFrom[0]);
    }
  } catch { /* ignore */ }
  return null;
}

/**
 * Auto-detect the chat ID for sending messages.
 * Checks sources in order:
 *   1. TELEGRAM_CHAT_ID env var
 *   2. OpenClaw allow-list credential file
 *   3. getUpdates API call (last resort — unreliable when OpenClaw consumes updates)
 */
export async function getLatestChatId(): Promise<string | null> {
  // 1. Explicit env var
  if (process.env.TELEGRAM_CHAT_ID) return process.env.TELEGRAM_CHAT_ID;

  // 2. OpenClaw credential store
  const fromAllowList = getChatIdFromAllowList();
  if (fromAllowList) return fromAllowList;

  // 3. getUpdates API (last resort)
  try {
    const token = getBotToken();
    const response = await fetch(
      `https://api.telegram.org/bot${token}/getUpdates?offset=-1&limit=1`,
      { signal: AbortSignal.timeout(5000) }
    );
    const data = await response.json() as any;
    if (data.ok && data.result?.length > 0) {
      const update = data.result[0];
      const chatId = update.message?.chat?.id || update.channel_post?.chat?.id;
      if (chatId) return String(chatId);
    }
  } catch { /* ignore */ }

  return null;
}

async function telegramApi(
  method: string,
  params: Record<string, string | number>,
  filePath?: string,
  fileField = "photo"
): Promise<any> {
  const token = getBotToken();
  const url = `https://api.telegram.org/bot${token}/${method}`;

  if (filePath && fs.existsSync(filePath)) {
    // Use curl for file upload — shell-escape values
    const args = Object.entries(params)
      .map(([k, v]) => `-F ${k}=${String(v).replace(/'/g, "'\\''")}`)
      .join(" ");
    const result = execSync(
      `curl -s -X POST '${url}' ${args} -F '${fileField}=@${filePath}'`,
      { encoding: "utf-8", timeout: 30000 }
    );
    try { return JSON.parse(result); } catch { return {}; }
  }

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  return response.json();
}

export async function sendMessage(chatId: string | number, text: string, parseMode = "Markdown"): Promise<void> {
  await telegramApi("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: parseMode,
  });
}

export async function sendPhoto(chatId: string | number, photoPath: string, caption?: string): Promise<void> {
  const params: Record<string, string | number> = { chat_id: chatId };
  if (caption) params.caption = caption;
  await telegramApi("sendPhoto", params, photoPath, "photo");
}

export async function sendAnimation(chatId: string | number, gifPath: string, caption?: string): Promise<void> {
  const params: Record<string, string | number> = { chat_id: chatId };
  if (caption) params.caption = caption;
  await telegramApi("sendAnimation", params, gifPath, "animation");
}

export async function sendScreenshots(chatId: string | number, beforePath: string, afterPath: string): Promise<void> {
  if (fs.existsSync(beforePath)) {
    await sendPhoto(chatId, beforePath, "Before");
  }
  if (fs.existsSync(afterPath)) {
    await sendPhoto(chatId, afterPath, "After");
  }
}

export async function sendDiagram(chatId: string | number, pngPath: string): Promise<void> {
  if (fs.existsSync(pngPath)) {
    await sendPhoto(chatId, pngPath, "Architecture");
  }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(0)}s`;
}

export function formatVerdict(verdict: Verdict): string {
  const icon = verdict.overallVerdict === "PASS" ? "\u2705" : "\u274c";
  const mapTime = formatDuration(verdict.contextAgent.durationMs);
  const buildTime = formatDuration(verdict.buildAgent.durationMs);
  const testTime = formatDuration(verdict.visualAgent.durationMs);
  const totalMs = verdict.contextAgent.durationMs + verdict.buildAgent.durationMs + verdict.visualAgent.durationMs;

  const lines = [
    `${icon} ${verdict.overallVerdict} \u2014 ${verdict.request}`,
    ``,
    `\ud83d\uddfa Mapped codebase \u2014 ${mapTime}`,
    `\ud83d\udd28 Built & compiled \u2014 ${verdict.buildAgent.status === "success" ? "passed" : "failed"} (${buildTime})`,
    `\ud83d\udc41 Visual audit \u2014 ${verdict.visualAgent.status === "success" ? "passed" : "failed"} (${testTime})`,
    `\u23f1 Total: ${formatDuration(totalMs)}`,
  ];

  if (verdict.deployUrl) {
    lines.push(``);
    lines.push(`\ud83d\ude80 Try it live: ${verdict.deployUrl}`);
  }

  return lines.join("\n");
}

export async function sendBuildResult(
  chatId: string | number,
  verdict: Verdict,
  screenshotBefore?: string,
  screenshotAfter?: string,
  gifPath?: string
): Promise<void> {
  // Send concise verdict text
  await sendMessage(chatId, formatVerdict(verdict));

  // Send screenshots
  if (screenshotBefore && screenshotAfter) {
    await sendScreenshots(chatId, screenshotBefore, screenshotAfter);
  }

  // Send interaction GIF for multi-step features
  if (gifPath && fs.existsSync(gifPath)) {
    await sendAnimation(chatId, gifPath, "Interaction");
  }
}

export async function sendExplorerResult(
  chatId: string | number,
  repoId: string,
  stack: string[],
  fileCount: number,
  contributorCount: number,
  isActive: boolean,
  diagramPath?: string
): Promise<void> {
  const lines = [
    `\ud83d\udd0d Onboarded: ${repoId}`,
    `\ud83d\udcca Stack: ${stack.join(" + ") || "Unknown"}`,
    `\ud83d\udcc1 ${fileCount} files, ${contributorCount} contributors, ${isActive ? "active" : "inactive"}`,
    ``,
    `Ask me anything about this repo!`,
  ];

  await sendMessage(chatId, lines.join("\n"));

  if (diagramPath && fs.existsSync(diagramPath)) {
    await sendDiagram(chatId, diagramPath);
  }
}

export async function sendExplorerAnswer(
  chatId: string | number,
  answer: string,
  diagramPath?: string
): Promise<void> {
  await sendMessage(chatId, answer);

  if (diagramPath && fs.existsSync(diagramPath)) {
    await sendPhoto(chatId, diagramPath, "Diagram");
  }
}

export async function sendPlanSummary(
  chatId: string | number,
  summary: string,
  issueUrl?: string
): Promise<void> {
  const lines = [
    "\ud83d\udccb Plan ready",
    "",
    summary,
  ];
  if (issueUrl) {
    lines.push("", `Issue: ${issueUrl}`);
  }
  lines.push("", "Reply: approve / reject / revise");
  await sendMessage(chatId, lines.join("\n"));
}

export async function sendImplementationSummary(
  chatId: string | number,
  summary: string,
  prUrl?: string
): Promise<void> {
  const lines = [
    "\ud83d\udd28 Implementation ready",
    "",
    summary,
  ];
  if (prUrl) {
    lines.push("", `PR: ${prUrl}`);
  }
  lines.push("", "Reply: approve / reject / revise");
  await sendMessage(chatId, lines.join("\n"));
}

export async function sendValidationResult(
  chatId: string | number,
  confidence: number,
  verdict: string,
  summary: string
): Promise<void> {
  const icon = confidence >= 70 ? "\u2705" : confidence >= 50 ? "\u26a0\ufe0f" : "\u274c";
  const lines = [
    `${icon} Validation: ${confidence}% — ${verdict.toUpperCase()}`,
    "",
    summary,
  ];
  await sendMessage(chatId, lines.join("\n"));
}

export async function sendRepoList(
  chatId: string | number,
  repos: Array<{ url: string; id: string; onboardedAt: string }>
): Promise<void> {
  if (repos.length === 0) {
    await sendMessage(chatId, "No repos onboarded yet. Send a GitHub URL to get started.");
    return;
  }
  const lines = [
    "\ud83d\udcda Onboarded repos:",
    "",
    ...repos.map((r, i) => `${i + 1}. ${r.id}`),
    "",
    "Send a GitHub URL or name to select one.",
  ];
  await sendMessage(chatId, lines.join("\n"));
}
