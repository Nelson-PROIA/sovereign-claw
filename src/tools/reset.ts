import { execSync } from "child_process";
import fs from "fs";
import path from "path";

/**
 * Reset a repo to clean main/master state:
 * stash changes, checkout default branch, delete feature branches, rm dist.
 */
export function resetRepo(repoPath: string): void {
  const run = (cmd: string) =>
    execSync(cmd, { cwd: repoPath, encoding: "utf-8", stdio: "pipe" });

  // Stash any uncommitted changes
  try { run("git stash"); } catch { /* nothing to stash */ }

  // Checkout main (fallback master)
  try { run("git checkout main"); } catch {
    try { run("git checkout master"); } catch { /* already on default */ }
  }

  // Delete all non-main/master branches
  try {
    const branches = run("git branch")
      .split("\n")
      .map((b) => b.trim().replace(/^\* /, ""))
      .filter((b) => b && b !== "main" && b !== "master");
    for (const b of branches) {
      try { run(`git branch -D ${b}`); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }

  // Clean dist from previous runs
  const distPath = path.join(repoPath, "dist");
  if (fs.existsSync(distPath)) {
    fs.rmSync(distPath, { recursive: true, force: true });
  }
}
