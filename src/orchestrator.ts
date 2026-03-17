import "dotenv/config";
import fs from "fs";
import path from "path";
import chalk from "chalk";
import { handleMessage } from "./session/session-manager.js";
import { startServer } from "./server.js";
import { cleanExpiredSessions } from "./session/session-store.js";

interface ParsedArgs {
  message: string;
  chatId: string;
  mode: "cli" | "web";
}

function parseArgs(): ParsedArgs {
  const args = process.argv.slice(2);
  let message = "";
  let chatId = "";
  let mode: ParsedArgs["mode"] = "cli";

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--message" && args[i + 1]) {
      message = args[++i];
    } else if (args[i] === "--chat-id" && args[i + 1]) {
      chatId = args[++i];
    } else if (args[i] === "--mode" && args[i + 1]) {
      mode = args[++i] as ParsedArgs["mode"];
    }
  }

  if (mode === "cli" && !message) {
    console.log(chalk.red('Usage: npx tsx src/orchestrator.ts --message "your message" --chat-id "CHAT_ID"'));
    console.log(chalk.red('   or: npx tsx src/orchestrator.ts --mode web'));
    process.exit(1);
  }

  return { message, chatId, mode };
}

async function main() {
  // Clean up expired sessions on startup
  cleanExpiredSessions();

  const { message, chatId, mode } = parseArgs();
  const artifactsDir = path.resolve("artifacts");
  fs.mkdirSync(artifactsDir, { recursive: true });

  if (mode === "web") {
    startServer(artifactsDir);
    console.log(chalk.bold.cyan("\n  Sovereign-Claw Web Mode"));
    console.log(chalk.gray("  Open http://localhost:3000 to start\n"));
    return;
  }

  // CLI mode — use chatId as session ID (one session per Telegram chat)
  const sessionId = chatId || "cli-default";

  console.log("");
  console.log(chalk.bold.white("\u2554\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2557"));
  console.log(chalk.bold.white("\u2551") + chalk.bold.cyan("              SOVEREIGN-CLAW v2                       ") + chalk.bold.white("\u2551"));
  console.log(chalk.bold.white("\u255a\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u255d"));
  console.log("");

  const result = await handleMessage(sessionId, message, chatId || undefined);

  console.log("");
  console.log(chalk.white(result.response));
  console.log("");
}

main().catch((err) => {
  console.error(chalk.red(`\nFatal error: ${err.message}`));
  process.exit(1);
});
