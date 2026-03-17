import { execSync } from "child_process";

export function isGhAvailable(): boolean {
  try {
    execSync("gh auth status", { encoding: "utf-8", stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

export function createPullRequest(
  repoPath: string,
  title: string,
  body: string,
  baseBranch: string,
  headBranch?: string
): string {
  const escapedTitle = title.replace(/'/g, "'\\''");
  const escapedBody = body.replace(/'/g, "'\\''");
  try {
    if (headBranch) {
      // Branch was already pushed (e.g. from Docker container) — create PR with explicit head
      const result = execSync(
        `gh pr create --title '${escapedTitle}' --body '${escapedBody}' --base '${baseBranch}' --head '${headBranch}'`,
        { cwd: repoPath, encoding: "utf-8", timeout: 30000 }
      );
      const urlMatch = result.match(/https:\/\/github\.com\/\S+/);
      return urlMatch ? urlMatch[0] : result.trim();
    } else {
      // Push the current branch first, then create PR
      execSync(`git push -u origin HEAD`, { cwd: repoPath, encoding: "utf-8", timeout: 30000, stdio: "pipe" });
      const result = execSync(
        `gh pr create --title '${escapedTitle}' --body '${escapedBody}' --base '${baseBranch}'`,
        { cwd: repoPath, encoding: "utf-8", timeout: 30000 }
      );
      const urlMatch = result.match(/https:\/\/github\.com\/\S+/);
      return urlMatch ? urlMatch[0] : result.trim();
    }
  } catch (err: any) {
    throw new Error(`Failed to create PR: ${err.stderr || err.message}`);
  }
}

export function createIssue(
  repoPath: string,
  title: string,
  body: string
): string {
  const escapedTitle = title.replace(/'/g, "'\\''");
  const escapedBody = body.replace(/'/g, "'\\''");
  try {
    const result = execSync(
      `gh issue create --title '${escapedTitle}' --body '${escapedBody}'`,
      { cwd: repoPath, encoding: "utf-8", timeout: 30000 }
    );
    const urlMatch = result.match(/https:\/\/github\.com\/\S+/);
    return urlMatch ? urlMatch[0] : result.trim();
  } catch (err: any) {
    throw new Error(`Failed to create issue: ${err.stderr || err.message}`);
  }
}

export function addPRReviewComment(repoPath: string, prNumber: number, body: string): void {
  const escapedBody = body.replace(/'/g, "'\\''");
  execSync(`gh pr review ${prNumber} --comment --body '${escapedBody}'`, {
    cwd: repoPath, encoding: "utf-8", timeout: 15000, stdio: "pipe",
  });
}

export function getPRStatus(repoPath: string, prNumber: number): { state: string; merged: boolean } {
  const result = execSync(`gh pr view ${prNumber} --json state,merged`, {
    cwd: repoPath, encoding: "utf-8", timeout: 15000, stdio: "pipe",
  });
  return JSON.parse(result);
}

export function closeIssue(repoPath: string, issueNumber: number): void {
  execSync(`gh issue close ${issueNumber}`, {
    cwd: repoPath, encoding: "utf-8", timeout: 15000, stdio: "pipe",
  });
}

export function closePR(repoPath: string, prNumber: number): void {
  execSync(`gh pr close ${prNumber}`, {
    cwd: repoPath, encoding: "utf-8", timeout: 15000, stdio: "pipe",
  });
}

/** Delete and recreate the GitHub repo from clean local main (uses gh CLI). */
export function nukeAndRecreateRepo(repoPath: string): string {
  // Get remote URL and extract owner/name
  const remoteUrl = execSync("git remote get-url origin", {
    cwd: repoPath, encoding: "utf-8", stdio: "pipe",
  }).trim();
  const match = remoteUrl.match(/github\.com[/:](.+?)(?:\.git)?$/);
  if (!match) throw new Error(`Cannot parse GitHub slug from: ${remoteUrl}`);
  const slug = match[1];

  // Delete the remote repo
  execSync(`gh repo delete ${slug} --yes`, {
    cwd: repoPath, encoding: "utf-8", timeout: 30000, stdio: "pipe",
  });

  // Recreate from local state
  const result = execSync(
    `gh repo create ${slug} --public --source=. --remote=origin --push`,
    { cwd: repoPath, encoding: "utf-8", timeout: 60000 }
  );

  return `https://github.com/${slug}`;
}
