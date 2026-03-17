import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";

const REPOS_DIR = path.join(os.homedir(), ".sovereign-claw", "repos");

export function validatePublicRepo(url: string): boolean {
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(\.git)?$/.test(url);
}

export function getRepoId(repoUrl: string): string {
  const match = repoUrl.match(/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?$/);
  if (!match) throw new Error(`Invalid GitHub URL: ${repoUrl}`);
  return `${match[1]}/${match[2]}`;
}

export function getRepoLocalPath(repoUrl: string): string {
  const id = getRepoId(repoUrl);
  return path.join(REPOS_DIR, id);
}

export async function cloneOrPull(repoUrl: string): Promise<string> {
  if (!validatePublicRepo(repoUrl)) {
    throw new Error(`Invalid GitHub URL: ${repoUrl}`);
  }

  const localPath = getRepoLocalPath(repoUrl);

  if (fs.existsSync(path.join(localPath, ".git"))) {
    // Pull latest
    try {
      execSync("git fetch origin && git reset --hard origin/HEAD", {
        cwd: localPath,
        encoding: "utf-8",
        timeout: 60000,
        stdio: "pipe",
      });
    } catch {
      // If pull fails, reclone
      fs.rmSync(localPath, { recursive: true, force: true });
      return cloneFresh(repoUrl, localPath);
    }
    return localPath;
  }

  return cloneFresh(repoUrl, localPath);
}

function cloneFresh(repoUrl: string, localPath: string): string {
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  execSync(`git clone --depth 50 ${repoUrl} "${localPath}"`, {
    encoding: "utf-8",
    timeout: 120000,
    stdio: "pipe",
  });
  return localPath;
}

export function getClonedRepos(): string[] {
  if (!fs.existsSync(REPOS_DIR)) return [];
  const owners = fs.readdirSync(REPOS_DIR);
  const repos: string[] = [];
  for (const owner of owners) {
    const ownerPath = path.join(REPOS_DIR, owner);
    if (!fs.statSync(ownerPath).isDirectory()) continue;
    for (const name of fs.readdirSync(ownerPath)) {
      if (fs.existsSync(path.join(ownerPath, name, ".git"))) {
        repos.push(`${owner}/${name}`);
      }
    }
  }
  return repos;
}
