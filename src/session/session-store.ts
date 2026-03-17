import fs from "fs";
import path from "path";
import os from "os";
import { Session } from "./session-types.js";

const SESSIONS_DIR = path.join(os.homedir(), ".sovereign-claw", "sessions");
const EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours

function ensureDir(): void {
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
}

function sessionPath(id: string): string {
  // Sanitize id for filesystem safety
  const safe = id.replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.join(SESSIONS_DIR, `${safe}.json`);
}

export function loadSession(id: string): Session | null {
  ensureDir();
  const filePath = sessionPath(id);
  if (!fs.existsSync(filePath)) return null;

  try {
    const session: Session = JSON.parse(fs.readFileSync(filePath, "utf-8"));

    // Check expiry
    const lastActivity = new Date(session.lastActivityAt).getTime();
    if (Date.now() - lastActivity > EXPIRY_MS) {
      fs.unlinkSync(filePath);
      return null;
    }

    return session;
  } catch {
    return null;
  }
}

export function saveSession(session: Session): void {
  ensureDir();
  session.lastActivityAt = new Date().toISOString();
  fs.writeFileSync(sessionPath(session.id), JSON.stringify(session, null, 2));
}

export function createSession(id: string): Session {
  const session: Session = {
    id,
    conversationHistory: [],
    lastActivityAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };
  saveSession(session);
  return session;
}

export function deleteSession(id: string): void {
  const filePath = sessionPath(id);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}

export function cleanExpiredSessions(): void {
  ensureDir();
  const files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith(".json"));
  for (const file of files) {
    const filePath = path.join(SESSIONS_DIR, file);
    try {
      const session: Session = JSON.parse(fs.readFileSync(filePath, "utf-8"));
      const lastActivity = new Date(session.lastActivityAt).getTime();
      if (Date.now() - lastActivity > EXPIRY_MS) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // Corrupted file — remove it
      fs.unlinkSync(filePath);
    }
  }
}
