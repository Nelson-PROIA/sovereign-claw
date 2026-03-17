import fs from "fs";
import path from "path";
import { ChildProcess, spawn, execSync } from "child_process";
import chalk from "chalk";
import { chat, chatVision, MODELS } from "../llm.js";
import { testFeature, generateTestSteps } from "../tools/functional-tester.js";
import { takeScreenshotWithRetry } from "../tools/screenshot.js";
import { captureInteraction, isMultiStepFeature } from "../tools/video-capture.js";
import { isGhAvailable, addPRReviewComment } from "../tools/github-ops.js";
import { isVercelAvailable, deployToVercel } from "../tools/vercel-deploy.js";
import { Transcript } from "../transcript.js";
import { eventBus } from "../event-bus.js";

function log(msg: string) {
  console.log(chalk.gray(`  [validator] ${msg}`));
  eventBus.emit("transcript", { timestamp: new Date().toISOString(), agent: "validator", event: "progress", message: msg });
}

export interface ValidatorResult {
  confidence: number;
  verdict: "merge" | "hold" | "reject";
  reasoning: string;
  issues: string[];
  summary: string;
  screenshotPaths: string[];
  beforeScreenshot?: string;
  afterScreenshot?: string;
  interactionGif?: string;
  deployUrl?: string;
}

function startDevServer(repoPath: string): { process: ChildProcess; port: number } {
  const port = 5173 + Math.floor(Math.random() * 100);
  const proc = spawn("npx", ["vite", "--port", String(port), "--host", "localhost"], {
    cwd: repoPath,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, BROWSER: "none" },
  });
  return { process: proc, port };
}

async function waitForServer(port: number, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      await fetch(`http://localhost:${port}`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`Dev server did not start within ${timeoutMs}ms`);
}

export async function runValidator(
  repoPath: string,
  repoUrl: string,
  request: string,
  planMarkdown: string,
  prUrl: string | undefined,
  prNumber: number | undefined,
  attemptId: string,
  artifactsDir: string,
  branchName?: string
): Promise<ValidatorResult> {
  log(`Validating: ${request} (attempt: ${attemptId})`);
  const transcript = new Transcript(artifactsDir);

  // Each validation run gets a dedicated directory based on attempt ID
  const screenshotsDir = path.join(artifactsDir, attemptId, "screenshots");
  fs.mkdirSync(screenshotsDir, { recursive: true });

  // Step 0: Take "before" screenshot on main branch BEFORE switching to feature branch
  let beforeScreenshot: string | undefined;
  let beforeServer: ChildProcess | null = null;
  try {
    log("Taking 'before' screenshot on main branch...");
    // Ensure dependencies are installed so the dev server can start
    if (!fs.existsSync(path.join(repoPath, "node_modules"))) {
      execSync("npm install", { cwd: repoPath, encoding: "utf-8", timeout: 60000, stdio: "pipe" });
    }
    const { process: bs, port: bPort } = startDevServer(repoPath);
    beforeServer = bs;
    await waitForServer(bPort);
    const beforePath = path.join(screenshotsDir, "before.png");
    await takeScreenshotWithRetry(`http://localhost:${bPort}`, screenshotsDir, "before.png");
    if (fs.existsSync(beforePath)) beforeScreenshot = beforePath;
    beforeServer.kill();
    beforeServer = null;
    await new Promise((r) => setTimeout(r, 500));
  } catch (err: any) {
    log(`Before screenshot failed: ${err.message}`);
    if (beforeServer) { beforeServer.kill(); beforeServer = null; }
  }

  // Checkout the implementation branch so the dev server runs the actual changes.
  // The local clone may use a single-branch refspec (from --depth clone), so we
  // explicitly fetch the feature branch by name.
  if (branchName) {
    try {
      log(`Fetching and checking out branch: ${branchName}`);
      execSync(`git fetch origin ${branchName}:${branchName}`, { cwd: repoPath, encoding: "utf-8", timeout: 30000, stdio: "pipe" });
      // Use -f to discard any local changes (e.g. package-lock.json from npm install on main)
      execSync(`git checkout -f ${branchName}`, { cwd: repoPath, encoding: "utf-8", timeout: 10000, stdio: "pipe" });
      execSync("npm install", { cwd: repoPath, encoding: "utf-8", timeout: 60000, stdio: "pipe" });
      execSync("npm run build", { cwd: repoPath, encoding: "utf-8", timeout: 60000, stdio: "pipe" });
      log("Branch checked out, dependencies installed, build complete");
    } catch (err: any) {
      log(`Branch checkout failed: ${err.message}`);
    }
  }

  let server: ChildProcess | null = null;
  let interactionGif: string | undefined;
  const testResults: string[] = [];
  const issues: string[] = [];

  try {
    // Step 1: Functional testing
    log("Running functional tests...");
    let functionalPassed = false;

    try {
      const { process: devServer, port } = startDevServer(repoPath);
      server = devServer;
      await waitForServer(port);

      // Read context for test generation
      const contextPath = path.join(artifactsDir, "CONTEXT.md");
      let context = fs.existsSync(contextPath) ? fs.readFileSync(contextPath, "utf-8") : "";

      // Include changed files + routing/navigation context for the test generator
      try {
        const changedFiles = execSync("git diff --name-only HEAD~1", { cwd: repoPath, encoding: "utf-8" })
          .trim().split("\n").filter((f) => /\.(tsx?|jsx?|css)$/.test(f));

        // Include all routing/navigation/page files so the test generator understands app structure
        // This enables smart navigation without hardcoding page names
        const routingPatterns = [
          "src/App.tsx", "src/App.jsx", "src/app.tsx",
          "src/routes.tsx", "src/router.tsx",
        ];
        const componentDirs = ["src/components", "src/pages", "src/layouts"];
        const routingFiles: string[] = [];

        for (const pattern of routingPatterns) {
          const fullPath = path.join(repoPath, pattern);
          if (fs.existsSync(fullPath)) routingFiles.push(pattern);
        }

        // Scan component/page directories for navigation and page components
        for (const dir of componentDirs) {
          const fullDir = path.join(repoPath, dir);
          if (fs.existsSync(fullDir) && fs.statSync(fullDir).isDirectory()) {
            for (const entry of fs.readdirSync(fullDir)) {
              if (/\.(tsx?|jsx?)$/.test(entry)) {
                const relPath = `${dir}/${entry}`;
                // Include navbar/sidebar/header components (navigation) and all page components
                if (dir.includes("pages") || /nav|sidebar|header|layout|menu/i.test(entry)) {
                  routingFiles.push(relPath);
                }
              }
            }
          }
        }

        const allFiles = [...new Set([...changedFiles, ...routingFiles])];

        for (const file of allFiles) {
          const fullPath = path.join(repoPath, file);
          if (fs.existsSync(fullPath)) {
            const content = fs.readFileSync(fullPath, "utf-8");
            const label = changedFiles.includes(file) ? "Changed File" : "App Structure";
            context += `\n\n## ${label}: ${file}\n\`\`\`\n${content}\n\`\`\``;
          }
        }
      } catch { /* ignore */ }

      const testSteps = await generateTestSteps(request, context);
      if (testSteps.length > 1) {
        const result = await testFeature(`http://localhost:${port}`, testSteps, screenshotsDir);
        functionalPassed = result.passed;
        testResults.push(
          `Functional test: ${result.passed ? "PASSED" : "FAILED"} (${result.steps.filter((s) => s.passed).length}/${result.steps.length} steps)`
        );
        for (const step of result.steps) {
          if (!step.passed) {
            issues.push(`Test step failed: ${step.step.action} ${step.step.selector || ""} — ${step.error}`);
          }
        }
      }

      // Step 2: Take screenshot for visual analysis
      // The functional tester already captures an "after.png" on the correct page.
      // Only take a fallback screenshot if the functional test didn't produce one.
      log("Taking screenshots...");
      const afterPath = path.join(screenshotsDir, "after.png");
      if (!fs.existsSync(afterPath)) {
        await takeScreenshotWithRetry(`http://localhost:${port}`, screenshotsDir, "after.png");
      }

      // Step 2b: Always capture interaction GIF for visual features
      // Even a single-click feature (e.g. dark mode toggle) benefits from a GIF
      // showing the state change. The captureInteraction function has fallback
      // logic to try common interactive selectors if the test steps don't click.
      log("Capturing interaction GIF...");
      try {
        const gifPath = await captureInteraction(
          `http://localhost:${port}`,
          testSteps,
          screenshotsDir,
          "interaction"
        );
        if (gifPath) interactionGif = gifPath;
        else log("GIF capture returned no frames");
      } catch (err: any) {
        log(`GIF capture failed: ${err.message}`);
      }

      server.kill();
      server = null;
      await new Promise((r) => setTimeout(r, 1000));

      // Step 3: Visual analysis
      if (fs.existsSync(afterPath)) {
        log("Running visual analysis...");
        const afterImg = fs.readFileSync(afterPath);

        const visualAnalysis = await chatVision(
          MODELS.vision,
          "You are a Visual Auditor for web applications.",
          `Analyze this screenshot of a web app after implementing: "${request}"

Does the implementation look correct? Check for:
1. Visual correctness — does it look like the feature was implemented?
2. Layout issues — broken styling, overlapping elements
3. Quality — polished, matching existing design language

Respond concisely with observations.`,
          [{ base64: afterImg.toString("base64"), mediaType: "image/png" }],
          1000
        );
        testResults.push(`Visual analysis: ${visualAnalysis}`);
      }
    } catch (err: any) {
      log(`Testing failed: ${err.message}`);
      testResults.push(`Testing error: ${err.message}`);
      issues.push(`Testing infrastructure error: ${err.message}`);
    } finally {
      if (server) { server.kill(); server = null; }
    }

    // Step 4: LLM synthesis — combine all results
    log("Synthesizing validation result...");
    const synthesisPrompt = `You are validating a feature implementation.

## Feature Request
${request}

## Implementation Plan
${planMarkdown}

## Test Results
${testResults.join("\n\n")}

## Issues Found
${issues.length > 0 ? issues.join("\n") : "None"}

Based on all evidence, provide your assessment.

IMPORTANT CONTEXT:
- The functional tests use automated Puppeteer with LLM-generated selectors. Test step failures often indicate SELECTOR issues in the test (not bugs in the code). A failed assert step does NOT necessarily mean the feature is broken.
- The visual analysis (screenshot) is MORE reliable than functional test assertions for determining if the feature was actually implemented.
- If the visual analysis confirms the feature looks correct but a functional test step failed, the feature is likely working — weight visual evidence heavily.

Respond in JSON:
{
  "confidence": <0-100>,
  "verdict": "merge" | "hold" | "reject",
  "reasoning": "<2-3 sentences>",
  "issues": ["<issue 1>", ...]
}

Confidence levels:
- 90-100: High confidence, recommend merge
- 70-89: Moderate confidence, manual review suggested
- 50-69: Low confidence, issues found
- <50: Not ready, major issues

Respond with ONLY JSON.`;

    const synthesisResponse = await chat(
      MODELS.coder,
      "You are a senior code reviewer providing validation verdicts.",
      [{ role: "user", content: synthesisPrompt }],
      500
    );

    let result: ValidatorResult;
    try {
      let jsonText = synthesisResponse.trim();
      const jsonMatch = jsonText.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
      if (jsonMatch) jsonText = jsonMatch[1].trim();
      const parsed = JSON.parse(jsonText);

      result = {
        confidence: parsed.confidence || 50,
        verdict: parsed.verdict || "hold",
        reasoning: parsed.reasoning || "Unable to determine",
        issues: parsed.issues || issues,
        summary: "",
        screenshotPaths: [],
      };
    } catch {
      result = {
        confidence: functionalPassed ? 70 : 30,
        verdict: functionalPassed ? "hold" : "reject",
        reasoning: "Automated analysis completed but synthesis failed.",
        issues,
        summary: "",
        screenshotPaths: [],
      };
    }

    // Generate human-friendly summary
    const confidenceLabel = result.confidence >= 90 ? "High confidence. Recommend merge."
      : result.confidence >= 70 ? "Moderate confidence. Manual review suggested."
      : result.confidence >= 50 ? "Low confidence. Issues found."
      : "Not ready. Major issues.";

    result.summary = `${confidenceLabel}\n${result.reasoning}`;
    result.beforeScreenshot = beforeScreenshot;
    result.afterScreenshot = fs.existsSync(path.join(screenshotsDir, "after.png")) ? path.join(screenshotsDir, "after.png") : undefined;
    result.interactionGif = interactionGif;

    // Collect all screenshot paths from the screenshots directory
    if (fs.existsSync(screenshotsDir)) {
      result.screenshotPaths = fs.readdirSync(screenshotsDir)
        .filter((f) => f.endsWith(".png"))
        .map((f) => path.join(screenshotsDir, f));
    }

    // Step 5: Deploy to Vercel (while still on feature branch with dist/)
    if (isVercelAvailable()) {
      try {
        // Build if dist/ doesn't exist (feature branch should already be built)
        const distPath = path.join(repoPath, "dist");
        if (!fs.existsSync(distPath)) {
          execSync("npm run build", { cwd: repoPath, encoding: "utf-8", timeout: 60000, stdio: "pipe" });
        }
        log("Deploying to Vercel...");
        result.deployUrl = deployToVercel(repoPath);
        log(`Deployed: ${result.deployUrl}`);
      } catch (err: any) {
        log(`Vercel deploy failed: ${err.message}`);
      }
    }

    // Step 6: Push screenshots to branch and add PR review comment with embedded images
    if (prNumber && isGhAvailable() && branchName) {
      try {
        // Commit screenshots + GIF to the feature branch so we can reference them in the PR
        const validationDir = path.join(repoPath, ".validation");
        fs.mkdirSync(validationDir, { recursive: true });

        const mediaFiles: string[] = [];
        const afterPath = path.join(screenshotsDir, "after.png");
        const beforePath = path.join(screenshotsDir, "before.png");

        if (fs.existsSync(beforePath)) {
          fs.copyFileSync(beforePath, path.join(validationDir, "before.png"));
          mediaFiles.push(".validation/before.png");
        }
        if (fs.existsSync(afterPath)) {
          fs.copyFileSync(afterPath, path.join(validationDir, "after.png"));
          mediaFiles.push(".validation/after.png");
        }
        if (interactionGif && fs.existsSync(interactionGif)) {
          fs.copyFileSync(interactionGif, path.join(validationDir, "interaction.gif"));
          mediaFiles.push(".validation/interaction.gif");
        }

        if (mediaFiles.length > 0) {
          execSync(`git add ${mediaFiles.join(" ")}`, { cwd: repoPath, encoding: "utf-8", timeout: 10000, stdio: "pipe" });
          execSync(`git commit -m "chore: add validation screenshots"`, { cwd: repoPath, encoding: "utf-8", timeout: 10000, stdio: "pipe" });
          execSync(`git push origin ${branchName}`, { cwd: repoPath, encoding: "utf-8", timeout: 30000, stdio: "pipe" });
          log("Pushed validation screenshots to branch");
        }

        // Build raw.githubusercontent.com URLs for PR comment
        const slugMatch = repoUrl.match(/github\.com\/(.+?)(?:\.git)?$/);
        const slug = slugMatch ? slugMatch[1] : "";
        const rawBase = slug ? `https://raw.githubusercontent.com/${slug}/${branchName}` : "";

        const deployLine = result.deployUrl ? `\n\n🚀 **Live Preview:** ${result.deployUrl}` : "";

        let screenshotSection = "";
        if (rawBase) {
          const parts: string[] = [];
          if (mediaFiles.includes(".validation/before.png")) {
            parts.push(`### Before\n![Before](${rawBase}/.validation/before.png)`);
          }
          if (mediaFiles.includes(".validation/after.png")) {
            parts.push(`### After\n![After](${rawBase}/.validation/after.png)`);
          }
          if (mediaFiles.includes(".validation/interaction.gif")) {
            parts.push(`### Interaction\n![Interaction](${rawBase}/.validation/interaction.gif)`);
          }
          if (parts.length > 0) {
            screenshotSection = `\n\n${parts.join("\n\n")}`;
          }
        }

        const reviewBody = `## Sovereign-Claw Validation (${attemptId})

**Confidence:** ${result.confidence}%
**Verdict:** ${result.verdict.toUpperCase()}

${result.reasoning}${deployLine}${screenshotSection}

${result.issues.length > 0 ? `### Issues\n${result.issues.map((i) => `- ${i}`).join("\n")}` : "No issues found."}

---
*Automated validation by Sovereign-Claw*`;

        addPRReviewComment(repoPath, prNumber, reviewBody);
        log(`Added PR review comment with screenshots`);
      } catch (err: any) {
        log(`Failed to add PR review: ${err.message}`);
      }
    }

    return result;
  } catch (err: any) {
    return {
      confidence: 0,
      verdict: "reject",
      reasoning: `Validation error: ${err.message}`,
      issues: [err.message],
      summary: `Validation failed: ${err.message}`,
      screenshotPaths: [],
    };
  } finally {
    // Switch back to main so the repo is left clean for future runs
    if (branchName) {
      try {
        execSync("git checkout -f main", { cwd: repoPath, encoding: "utf-8", timeout: 10000, stdio: "pipe" });
      } catch { /* ignore */ }
    }
  }
}
