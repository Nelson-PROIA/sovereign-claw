import Docker from "dockerode";
import tar from "tar-stream";
import chalk from "chalk";
import { Transcript } from "../transcript.js";

const docker = new Docker();

function log(msg: string) {
  console.log(chalk.gray(`  [docker-sandbox] ${msg}`));
}

export interface SandboxConfig {
  repoUrl: string;
  branchName: string;
  githubToken?: string;
}

export interface SandboxResult {
  success: boolean;
  stdout: string;
  stderr: string;
  buildLogs: string;
}

export async function isDockerAvailable(): Promise<boolean> {
  try {
    await docker.ping();
    return true;
  } catch {
    return false;
  }
}

/**
 * Create a tar archive from a map of file paths to contents.
 * Used with container.putArchive() to inject files.
 */
function createTarBuffer(files: Record<string, string>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pack = tar.pack();
    for (const [name, content] of Object.entries(files)) {
      pack.entry({ name }, content);
    }
    pack.finalize();

    const chunks: Buffer[] = [];
    pack.on("data", (chunk: Buffer) => chunks.push(chunk));
    pack.on("end", () => resolve(Buffer.concat(chunks)));
    pack.on("error", reject);
  });
}

/**
 * Run the build pipeline inside a Docker container.
 * Clones the repo inside the container (no bind mounts) for true isolation.
 *
 * Single-attempt: the implementer handles retry logic by re-generating code
 * and calling this function again with the fixed file operations.
 */
export async function runSandboxBuild(
  config: SandboxConfig,
  fileOps: Array<{ file: string; content: string }>,
  transcript: Transcript
): Promise<SandboxResult> {
  const agent = "implementer";

  if (!(await isDockerAvailable())) {
    throw new Error("Docker is not available. Docker is required for builds.");
  }

  // Build the clone URL with or without token
  const repoSlug = config.repoUrl.replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "");
  const cloneUrl = config.githubToken
    ? `https://${config.githubToken}@github.com/${repoSlug}.git`
    : config.repoUrl;

  // Combined build + commit + push script — runs as a single container command
  // so the container stays alive through the entire flow.
  const pushSection = config.githubToken
    ? `
echo "=== Committing changes ==="
git config user.email "sovereign-claw@bot"
git config user.name "Sovereign-Claw"
git add -A
git commit -m "feat: implementation by Sovereign-Claw" --allow-empty
echo "=== Pushing branch ==="
git push -u origin '${config.branchName}' 2>&1
echo "=== Push successful ==="
`
    : "";

  const script = `#!/bin/sh
set -e
echo "=== Cloning repo ==="
git clone --depth 50 '${cloneUrl}' /workspace
cd /workspace
echo "=== Creating branch ==="
git checkout -b '${config.branchName}'
echo "=== Applying file changes ==="
if [ -d /changes ]; then
  cp -r /changes/* /workspace/ 2>/dev/null || true
fi
echo "=== Installing dependencies ==="
npm install 2>&1
echo "=== Building ==="
npm run build 2>&1
echo "=== Build successful ==="
${pushSection}
`;

  transcript.log({ agent, event: "progress", message: "Starting Docker sandbox..." });
  log("Building in Docker sandbox...");

  const container = await docker.createContainer({
    Image: "node:20-slim",
    Cmd: ["sh", "-c", "apt-get update -qq && apt-get install -y -qq git > /dev/null 2>&1 && sh /scripts/build.sh"],
    WorkingDir: "/",
  });

  try {
    // Inject build script
    const scriptsTar = await createTarBuffer({ "scripts/build.sh": script });
    await container.putArchive(scriptsTar, { path: "/" });

    // Inject file changes
    if (fileOps.length > 0) {
      const filesMap: Record<string, string> = {};
      for (const op of fileOps) {
        filesMap[`changes/${op.file}`] = op.content;
      }
      const changesTar = await createTarBuffer(filesMap);
      await container.putArchive(changesTar, { path: "/" });
    }

    await container.start();
    const result = await container.wait({ condition: "not-running" });
    const logs = await container.logs({ stdout: true, stderr: true, follow: false });
    const output = logs.toString("utf-8");

    if (result.StatusCode === 0) {
      transcript.log({ agent, event: "progress", message: "Docker sandbox: build passed" });
      if (config.githubToken) {
        transcript.log({ agent, event: "progress", message: "Branch pushed from container" });
      }
      return { success: true, stdout: output, stderr: "", buildLogs: output };
    }

    const errorLines = output.split("\n").filter((l: string) => /error|ERR!|failed/i.test(l)).slice(-5).join("\n");
    transcript.log({ agent, event: "progress", message: `Docker sandbox: build failed\n${errorLines}` });
    return { success: false, stdout: "", stderr: output, buildLogs: output };
  } finally {
    try { await container.remove({ force: true }); } catch { /* ignore */ }
  }
}
