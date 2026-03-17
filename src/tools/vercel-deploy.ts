import { execSync } from "child_process";
import fs from "fs";
import path from "path";

export function isVercelAvailable(): boolean {
  try {
    execSync("vercel whoami", { encoding: "utf-8", stdio: "pipe", timeout: 10000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Deploy the built app to Vercel and return the production URL.
 * Requires: vercel CLI authenticated, project has a build output (dist/).
 */
export function deployToVercel(repoPath: string): string {
  // Ensure dist/ exists (build output)
  const distPath = path.join(repoPath, "dist");
  if (!fs.existsSync(distPath)) {
    throw new Error("No dist/ directory found — run build first");
  }

  // Derive project name from repo directory
  const repoName = path.basename(repoPath).toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const projectName = `sovereign-claw-${repoName}`;

  // Deploy the dist directory directly (static site)
  const result = execSync(
    `vercel deploy --yes --prod --name ${projectName} ${distPath}`,
    {
      cwd: repoPath,
      encoding: "utf-8",
      timeout: 120000,
      stdio: ["pipe", "pipe", "pipe"],
    }
  );

  // Extract URL from output (last line is usually the URL)
  const lines = result.trim().split("\n");
  const url = lines[lines.length - 1].trim();

  if (url.startsWith("http")) {
    return url;
  }

  // Try to find URL in output
  const urlMatch = result.match(/https:\/\/[^\s]+\.vercel\.app[^\s]*/);
  if (urlMatch) {
    return urlMatch[0];
  }

  throw new Error(`Could not parse Vercel URL from output: ${result}`);
}
