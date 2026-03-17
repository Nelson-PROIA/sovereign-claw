import { execSync } from "child_process";

function git(cmd: string, cwd: string): string {
  try {
    return execSync(`git ${cmd}`, { cwd, encoding: "utf-8", timeout: 30000, stdio: "pipe" }).trim();
  } catch {
    return "";
  }
}

export interface KeyCommit {
  hash: string;
  subject: string;
  author: string;
  date: string;
  filesChanged: number;
}

export interface ContributorInfo {
  name: string;
  commits: number;
  topFiles: string[];
}

export interface RecentActivitySummary {
  totalCommits: number;
  activeDays: number;
  topAuthors: string[];
  recentMessages: string[];
}

export function getKeyCommits(repoPath: string, limit = 20): KeyCommit[] {
  const log = git(
    `log --pretty=format:"%H|%s|%an|%aI" --no-merges -${limit * 2}`,
    repoPath
  );
  if (!log) return [];

  const commits: KeyCommit[] = [];
  for (const line of log.split("\n")) {
    const [hash, subject, author, date] = line.split("|");
    if (!hash) continue;

    // Get files changed count
    const stat = git(`diff --shortstat ${hash}^..${hash}`, repoPath);
    const filesMatch = stat.match(/(\d+) files? changed/);
    const filesChanged = filesMatch ? parseInt(filesMatch[1]) : 0;

    commits.push({ hash: hash.slice(0, 8), subject, author, date, filesChanged });
  }

  // Sort by impact (files changed) and take top N
  return commits
    .sort((a, b) => b.filesChanged - a.filesChanged)
    .slice(0, limit);
}

export function getContributorMap(repoPath: string): ContributorInfo[] {
  const shortlog = git("shortlog -sn --no-merges HEAD", repoPath);
  if (!shortlog) return [];

  const contributors: ContributorInfo[] = [];
  for (const line of shortlog.split("\n").slice(0, 10)) {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!match) continue;

    const name = match[2];
    const commits = parseInt(match[1]);

    // Get top files for this contributor
    const files = git(`log --author="${name}" --pretty=format: --name-only --no-merges -20`, repoPath);
    const fileCounts: Record<string, number> = {};
    for (const f of files.split("\n").filter(Boolean)) {
      fileCounts[f] = (fileCounts[f] || 0) + 1;
    }
    const topFiles = Object.entries(fileCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([f]) => f);

    contributors.push({ name, commits, topFiles });
  }

  return contributors;
}

export function getFileHistory(repoPath: string, filePath: string): string[] {
  const log = git(`log --pretty=format:"%s" --no-merges -10 -- "${filePath}"`, repoPath);
  return log ? log.split("\n").filter(Boolean) : [];
}

export function getRecentActivity(repoPath: string, days = 30): RecentActivitySummary {
  const since = new Date(Date.now() - days * 86400000).toISOString().split("T")[0];

  const log = git(`log --since="${since}" --pretty=format:"%an|%s|%aI" --no-merges`, repoPath);
  if (!log) return { totalCommits: 0, activeDays: 0, topAuthors: [], recentMessages: [] };

  const lines = log.split("\n").filter(Boolean);
  const authors: Record<string, number> = {};
  const dates = new Set<string>();
  const messages: string[] = [];

  for (const line of lines) {
    const [author, subject, date] = line.split("|");
    authors[author] = (authors[author] || 0) + 1;
    if (date) dates.add(date.split("T")[0]);
    if (messages.length < 10) messages.push(subject);
  }

  const topAuthors = Object.entries(authors)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name]) => name);

  return {
    totalCommits: lines.length,
    activeDays: dates.size,
    topAuthors,
    recentMessages: messages,
  };
}

export function detectStack(repoPath: string): string[] {
  const stack: string[] = [];

  const files = git("ls-files", repoPath);
  if (!files) return stack;

  const fileList = files.split("\n");
  const hasFile = (pattern: RegExp) => fileList.some((f) => pattern.test(f));

  if (hasFile(/package\.json/)) stack.push("Node.js");
  if (hasFile(/tsconfig/)) stack.push("TypeScript");
  if (hasFile(/\.tsx$/)) stack.push("React");
  if (hasFile(/\.vue$/)) stack.push("Vue");
  if (hasFile(/angular\.json/)) stack.push("Angular");
  if (hasFile(/next\.config/)) stack.push("Next.js");
  if (hasFile(/vite\.config/)) stack.push("Vite");
  if (hasFile(/webpack\.config/)) stack.push("Webpack");
  if (hasFile(/\.py$/)) stack.push("Python");
  if (hasFile(/go\.mod/)) stack.push("Go");
  if (hasFile(/Cargo\.toml/)) stack.push("Rust");
  if (hasFile(/Dockerfile/)) stack.push("Docker");
  if (hasFile(/\.prisma$/)) stack.push("Prisma");
  if (hasFile(/\.sql$/)) stack.push("SQL");

  return stack;
}
