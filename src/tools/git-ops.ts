import { execSync } from "child_process";
import path from "path";

function run(cmd: string, cwd: string): string {
  return execSync(cmd, { cwd, encoding: "utf-8", timeout: 30000 }).trim();
}

export function createBranch(repoPath: string, branchName: string): void {
  run(`git checkout -b ${branchName}`, repoPath);
}

export function checkoutBranch(repoPath: string, branchName: string): void {
  run(`git checkout ${branchName}`, repoPath);
}

export function commitAll(repoPath: string, message: string): void {
  run("git add -A", repoPath);
  try {
    run(`git commit -m "${message.replace(/"/g, '\\"')}"`, repoPath);
  } catch {
    // Nothing to commit
  }
}

export function getDiff(repoPath: string, baseBranch: string): string {
  try {
    return run(`git diff ${baseBranch}...HEAD`, repoPath);
  } catch {
    return run("git diff HEAD~1", repoPath);
  }
}

export function getCurrentBranch(repoPath: string): string {
  return run("git rev-parse --abbrev-ref HEAD", repoPath);
}

export function stashAndCheckout(repoPath: string, branch: string): void {
  try {
    run("git stash", repoPath);
  } catch { /* nothing to stash */ }
  run(`git checkout ${branch}`, repoPath);
}

export function getFileTree(repoPath: string): string {
  try {
    return run("git ls-files", repoPath);
  } catch {
    // Not a git repo or no commits — use find
    return run("find . -not -path '*/node_modules/*' -not -path '*/.git/*' -type f | sort", repoPath);
  }
}

export function initRepo(repoPath: string): void {
  const gitDir = path.join(repoPath, ".git");
  try {
    execSync(`test -d "${gitDir}"`, { encoding: "utf-8" });
  } catch {
    run("git init", repoPath);
    run("git add -A", repoPath);
    run('git commit -m "Initial commit"', repoPath);
  }
}
