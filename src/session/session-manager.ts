import fs from "fs";
import path from "path";
import chalk from "chalk";
import { Session } from "./session-types.js";
import { loadSession, saveSession, createSession } from "./session-store.js";
import { classifyIntent } from "../router/intent-router.js";
import { validatePublicRepo, getRepoLocalPath, getRepoId } from "../repo/repo-manager.js";
import { getOnboardedRepos, isRepoOnboarded, findRepoByUrl, saveFeatureAttempt } from "../memory/store.js";
import { onboardRepo } from "../agents/repo-explorer.js";
import { queryRepo } from "../agents/explorer.js";
import { runPlanner } from "../agents/planner.js";
import { runImplementer } from "../agents/implementer.js";
import { runValidator } from "../agents/validator.js";
// Vercel deploy is now handled inside the validator (needs feature branch dist/)
import { Transcript } from "../transcript.js";
import { eventBus } from "../event-bus.js";
import {
  getLatestChatId,
  sendMessage,
  sendPhoto,
  sendScreenshots,
  sendAnimation,
  sendExplorerResult,
  sendExplorerAnswer,
  sendPlanSummary,
  sendImplementationSummary,
  sendValidationResult,
  sendRepoList,
} from "../telegram/output.js";
import { isGhAvailable, getPRStatus, closePR, closeIssue } from "../tools/github-ops.js";

function log(msg: string) {
  console.log(chalk.gray(`  [session] ${msg}`));
  eventBus.emit("transcript", { timestamp: new Date().toISOString(), agent: "session", event: "progress", message: msg });
}

function generateAttemptId(): string {
  const hex = Math.random().toString(16).slice(2, 6).padEnd(4, "0");
  return `feat-${hex}`;
}

export interface HandleResult {
  response: string;
  diagramPath?: string;
  beforeScreenshot?: string;
  afterScreenshot?: string;
  interactionGif?: string;
}

export async function handleMessage(
  sessionId: string,
  message: string,
  chatId?: string
): Promise<HandleResult> {
  // Load or create session
  let session = loadSession(sessionId) || createSession(sessionId);

  // Add user message to conversation history
  session.conversationHistory.push({
    role: "user",
    content: message,
    timestamp: new Date().toISOString(),
  });

  // Classify intent
  const routerResult = await classifyIntent(message, {
    selectedRepo: session.selectedRepo?.repoId,
    buildPhase: session.buildPipeline?.phase,
  });

  log(`Intent: ${routerResult.intent} (${routerResult.confidence.toFixed(2)}) — ${routerResult.reasoning}`);
  eventBus.emit("session:intent", { sessionId, intent: routerResult.intent, confidence: routerResult.confidence });

  // If router found a URL and no repo selected, auto-select
  if (routerResult.repoUrl && !session.selectedRepo) {
    session = await selectRepo(session, routerResult.repoUrl);
  } else if (routerResult.repoUrl && session.selectedRepo?.url !== routerResult.repoUrl) {
    // Different repo URL — switch
    session = await selectRepo(session, routerResult.repoUrl);
  }

  // Resolve Telegram chat ID
  const telegramChatId = chatId || (await getLatestChatId());

  // Dispatch based on intent
  let result: HandleResult;

  try {
    switch (routerResult.intent) {
      case "list_repos":
        result = await handleListRepos(session, telegramChatId);
        break;

      case "select_repo":
        if (routerResult.repoUrl) {
          session = await selectRepo(session, routerResult.repoUrl);
          result = { response: `Selected repo: ${session.selectedRepo!.repoId}` };
        } else {
          result = await handleListRepos(session, telegramChatId);
        }
        break;

      case "explore":
        result = await handleExplore(session, routerResult.repoUrl, telegramChatId);
        break;

      case "query":
        if (!session.selectedRepo) {
          result = await handleNoRepo(session, telegramChatId);
          break;
        }
        if (!session.selectedRepo.isOnboarded) {
          // Repo not onboarded yet — run explore instead of Q&A
          // (the user likely wants to understand the repo, not ask a specific question about it)
          result = await handleExplore(session, session.selectedRepo.url, telegramChatId);
          break;
        }
        result = await handleQuery(session, message, telegramChatId);
        break;

      case "build":
        if (!session.selectedRepo) {
          result = await handleNoRepo(session, telegramChatId);
          break;
        }
        if (!session.selectedRepo.isOnboarded) {
          await handleExplore(session, session.selectedRepo.url, telegramChatId);
        }
        result = await handleBuild(session, message, telegramChatId);
        break;

      case "approve":
        result = await handleApprove(session, telegramChatId);
        break;

      case "reject":
        result = await handleReject(session, telegramChatId);
        break;

      case "revise":
        result = await handleRevise(session, message, telegramChatId);
        break;

      default:
        result = {
          response: "I can help you with:\n- Send a GitHub URL to explore a repo\n- Ask questions about an onboarded repo\n- Request a feature to build\n- Approve/reject/revise a pending plan or implementation",
        };
    }
  } catch (err: any) {
    log(`Error: ${err.message}`);
    result = { response: `Error: ${err.message}` };
  }

  // Save assistant response to conversation history
  session.conversationHistory.push({
    role: "assistant",
    content: result.response,
    timestamp: new Date().toISOString(),
  });

  // Keep conversation history bounded
  if (session.conversationHistory.length > 50) {
    session.conversationHistory = session.conversationHistory.slice(-50);
  }

  saveSession(session);
  return result;
}

async function selectRepo(session: Session, repoUrl: string): Promise<Session> {
  if (!validatePublicRepo(repoUrl)) {
    throw new Error(`Invalid GitHub URL: ${repoUrl}`);
  }

  const repoId = getRepoId(repoUrl);
  const localPath = getRepoLocalPath(repoUrl);
  const onboarded = isRepoOnboarded(localPath) || !!findRepoByUrl(repoUrl);

  session.selectedRepo = { url: repoUrl, localPath, repoId, isOnboarded: onboarded };
  eventBus.emit("session:repo_selected", { sessionId: session.id, repoId, repoUrl });
  log(`Selected repo: ${repoId} (onboarded: ${onboarded})`);

  saveSession(session);
  return session;
}

async function handleListRepos(session: Session, chatId: string | null): Promise<HandleResult> {
  const repos = getOnboardedRepos();
  if (repos.length === 0) {
    return { response: "No repos onboarded yet. Send me a GitHub URL to get started." };
  }

  const lines = repos.map((r, i) => `${i + 1}. ${r.id} — onboarded ${r.onboardedAt.split("T")[0]}`);
  const response = `Onboarded repos:\n${lines.join("\n")}\n\nSend a GitHub URL or say a repo name to select one.`;

  if (chatId) {
    try { await sendRepoList(chatId, repos); } catch { /* ignore */ }
  }

  return { response };
}

async function handleNoRepo(session: Session, chatId: string | null): Promise<HandleResult> {
  const repos = getOnboardedRepos();
  if (repos.length > 0) {
    const lines = repos.map((r, i) => `${i + 1}. ${r.id}`);
    return { response: `No repo selected. Pick one:\n${lines.join("\n")}\n\nOr send a GitHub URL.` };
  }
  return { response: "No repo selected. Send me a GitHub URL first." };
}

async function handleExplore(
  session: Session,
  repoUrl: string | undefined,
  chatId: string | null
): Promise<HandleResult> {
  const url = repoUrl || session.selectedRepo?.url;
  if (!url) {
    return { response: "Send me a GitHub URL to explore." };
  }

  // Ensure repo is selected
  if (!session.selectedRepo || session.selectedRepo.url !== url) {
    session = await selectRepo(session, url);
  }

  const artifactsDir = path.resolve("artifacts");
  fs.mkdirSync(artifactsDir, { recursive: true });
  const transcript = new Transcript(artifactsDir);

  if (chatId) {
    try { await sendMessage(chatId, `Exploring ${session.selectedRepo!.repoId}...`); } catch { /* ignore */ }
  }

  const result = await onboardRepo(url, artifactsDir, transcript);

  if (result.status === "success") {
    session.selectedRepo!.isOnboarded = true;
    saveSession(session);

    if (chatId) {
      try {
        await sendExplorerResult(
          chatId, result.repoId, result.stack, result.fileCount,
          result.contributorCount, result.isActive, result.diagramPath
        );
      } catch { /* ignore */ }
    }

    return {
      response: `Onboarded: ${result.repoId}\nStack: ${result.stack.join(" + ") || "Unknown"}\n${result.fileCount} files, ${result.contributorCount} contributors\n\nAsk me anything about this repo!`,
      diagramPath: result.diagramPath,
    };
  }

  return { response: `Failed to onboard: ${result.error}` };
}

async function handleQuery(
  session: Session,
  question: string,
  chatId: string | null
): Promise<HandleResult> {
  const repo = session.selectedRepo!;
  const artifactsDir = path.resolve("artifacts");
  fs.mkdirSync(artifactsDir, { recursive: true });
  const transcript = new Transcript(artifactsDir);

  const result = await queryRepo(repo.localPath, question, artifactsDir, transcript);

  if (result.status === "success") {
    if (chatId) {
      try { await sendExplorerAnswer(chatId, result.answer, result.diagramPath); } catch { /* ignore */ }
    }
    return { response: result.answer, diagramPath: result.diagramPath };
  }

  return { response: `Error: ${result.error}` };
}

async function handleBuild(
  session: Session,
  request: string,
  chatId: string | null
): Promise<HandleResult> {
  // Prevent starting a new build while one is active
  if (session.buildPipeline && session.buildPipeline.phase !== "complete" && session.buildPipeline.phase !== "cancelled") {
    return {
      response: `A build is already in progress (${session.buildPipeline.phase}). Reply "reject" to cancel it first, or "approve"/"revise" to continue.`,
    };
  }

  const repo = session.selectedRepo!;
  const attemptId = generateAttemptId();
  const branchSlug = request.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "task";
  const branchName = `feature/${branchSlug}-${attemptId}`;

  // Initialize build pipeline state
  session.buildPipeline = {
    phase: "planning",
    attemptId,
    request,
    repoUrl: repo.url,
    repoId: repo.repoId,
    branchName,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  saveSession(session);

  eventBus.emit("build:planning", { attemptId, request, repoId: repo.repoId });

  if (chatId) {
    try { await sendMessage(chatId, `Planning feature: ${request}\nAttempt: ${attemptId}`); } catch { /* ignore */ }
  }

  // Run planner
  const artifactsDir = path.resolve("artifacts");
  fs.mkdirSync(artifactsDir, { recursive: true });

  try {
    const planResult = await runPlanner(repo.localPath, repo.url, request, attemptId, artifactsDir);

    session.buildPipeline.planMarkdown = planResult.planMarkdown;
    session.buildPipeline.planIssueUrl = planResult.issueUrl;
    session.buildPipeline.planIssueNumber = planResult.issueNumber;
    session.buildPipeline.phase = "awaiting_plan_approval";
    session.buildPipeline.updatedAt = new Date().toISOString();
    saveSession(session);

    eventBus.emit("build:plan_ready", { attemptId, issueUrl: planResult.issueUrl });
    eventBus.emit("build:awaiting_approval", { attemptId, phase: "plan" });

    // Save attempt tracking
    saveFeatureAttempt({
      id: attemptId,
      repoId: repo.repoId,
      request,
      status: "planning",
      planIssueUrl: planResult.issueUrl,
      branchName,
      createdAt: session.buildPipeline.createdAt,
    });

    if (chatId) {
      try {
        await sendPlanSummary(chatId, planResult.summary, planResult.issueUrl);
      } catch { /* ignore */ }
    }

    return {
      response: `${planResult.summary}\n\nIssue: ${planResult.issueUrl}\n\nReply "approve" to start implementation, "reject" to cancel, or describe revisions.`,
    };
  } catch (err: any) {
    session.buildPipeline.phase = "cancelled";
    saveSession(session);
    saveFeatureAttempt({
      id: attemptId,
      repoId: repo.repoId,
      request,
      status: "cancelled",
      branchName,
      createdAt: session.buildPipeline.createdAt,
      completedAt: new Date().toISOString(),
    });
    return { response: `Planning failed: ${err.message}` };
  }
}

async function handleApprove(session: Session, chatId: string | null): Promise<HandleResult> {
  const pipeline = session.buildPipeline;
  if (!pipeline) {
    return { response: "Nothing to approve. Request a feature first." };
  }

  if (pipeline.phase === "awaiting_plan_approval") {
    return await executeImplementation(session, chatId);
  }

  if (pipeline.phase === "awaiting_impl_approval") {
    return await executeValidation(session, chatId);
  }

  return { response: `Cannot approve in phase: ${pipeline.phase}` };
}

async function handleReject(session: Session, chatId: string | null): Promise<HandleResult> {
  const pipeline = session.buildPipeline;
  if (!pipeline) {
    return { response: "Nothing to reject." };
  }

  const repo = session.selectedRepo!;

  if (pipeline.phase === "awaiting_plan_approval") {
    // Close the issue
    if (pipeline.planIssueNumber) {
      try { closeIssue(repo.localPath, pipeline.planIssueNumber); } catch { /* ignore */ }
    }
    pipeline.phase = "cancelled";
    saveSession(session);
    eventBus.emit("build:cancelled", { attemptId: pipeline.attemptId, phase: "plan" });

    saveFeatureAttempt({
      id: pipeline.attemptId,
      repoId: repo.repoId,
      request: pipeline.request,
      status: "cancelled",
      planIssueUrl: pipeline.planIssueUrl,
      branchName: pipeline.branchName,
      createdAt: pipeline.createdAt,
      completedAt: new Date().toISOString(),
    });

    if (chatId) {
      try { await sendMessage(chatId, `Cancelled plan for: ${pipeline.request}`); } catch { /* ignore */ }
    }
    return { response: `Plan cancelled. Issue closed.` };
  }

  if (pipeline.phase === "awaiting_impl_approval") {
    // Close PR and issue
    if (pipeline.prNumber) {
      try { closePR(repo.localPath, pipeline.prNumber); } catch { /* ignore */ }
    }
    if (pipeline.planIssueNumber) {
      try { closeIssue(repo.localPath, pipeline.planIssueNumber); } catch { /* ignore */ }
    }
    pipeline.phase = "cancelled";
    saveSession(session);
    eventBus.emit("build:cancelled", { attemptId: pipeline.attemptId, phase: "implementation" });

    saveFeatureAttempt({
      id: pipeline.attemptId,
      repoId: repo.repoId,
      request: pipeline.request,
      status: "cancelled",
      planIssueUrl: pipeline.planIssueUrl,
      prUrl: pipeline.prUrl,
      branchName: pipeline.branchName,
      createdAt: pipeline.createdAt,
      completedAt: new Date().toISOString(),
    });

    if (chatId) {
      try { await sendMessage(chatId, `Cancelled implementation for: ${pipeline.request}`); } catch { /* ignore */ }
    }
    return { response: `Implementation cancelled. PR and issue closed.` };
  }

  return { response: `Cannot reject in phase: ${pipeline.phase}` };
}

async function handleRevise(
  session: Session,
  feedback: string,
  chatId: string | null
): Promise<HandleResult> {
  const pipeline = session.buildPipeline;
  if (!pipeline) {
    return { response: "Nothing to revise. Request a feature first." };
  }

  if (pipeline.phase === "awaiting_plan_approval") {
    // Re-run planner with feedback
    pipeline.revisionFeedback = feedback;
    pipeline.phase = "planning";
    pipeline.updatedAt = new Date().toISOString();
    saveSession(session);

    if (chatId) {
      try { await sendMessage(chatId, `Revising plan with your feedback...`); } catch { /* ignore */ }
    }

    const artifactsDir = path.resolve("artifacts");
    try {
      const planResult = await runPlanner(
        session.selectedRepo!.localPath,
        session.selectedRepo!.url,
        pipeline.request,
        pipeline.attemptId,
        artifactsDir,
        feedback
      );

      pipeline.planMarkdown = planResult.planMarkdown;
      pipeline.planIssueUrl = planResult.issueUrl;
      pipeline.planIssueNumber = planResult.issueNumber;
      pipeline.phase = "awaiting_plan_approval";
      pipeline.updatedAt = new Date().toISOString();
      saveSession(session);

      if (chatId) {
        try { await sendPlanSummary(chatId, planResult.summary, planResult.issueUrl); } catch { /* ignore */ }
      }

      return {
        response: `Revised plan:\n${planResult.summary}\n\nIssue: ${planResult.issueUrl}\n\nReply "approve" to start implementation, or describe further revisions.`,
      };
    } catch (err: any) {
      pipeline.phase = "cancelled";
      saveSession(session);
      saveFeatureAttempt({
        id: pipeline.attemptId,
        repoId: session.selectedRepo!.repoId,
        request: pipeline.request,
        status: "cancelled",
        planIssueUrl: pipeline.planIssueUrl,
        branchName: pipeline.branchName,
        createdAt: pipeline.createdAt,
        completedAt: new Date().toISOString(),
      });
      return { response: `Revision failed: ${err.message}` };
    }
  }

  if (pipeline.phase === "awaiting_impl_approval") {
    // Re-run implementer with feedback on same branch
    pipeline.revisionFeedback = feedback;
    pipeline.phase = "implementing";
    pipeline.updatedAt = new Date().toISOString();
    saveSession(session);

    return await executeImplementation(session, chatId, feedback);
  }

  return { response: `Cannot revise in phase: ${pipeline.phase}` };
}

async function executeImplementation(
  session: Session,
  chatId: string | null,
  revisionFeedback?: string
): Promise<HandleResult> {
  const pipeline = session.buildPipeline!;
  const repo = session.selectedRepo!;

  pipeline.phase = "implementing";
  pipeline.updatedAt = new Date().toISOString();
  saveSession(session);

  eventBus.emit("build:implementing", { attemptId: pipeline.attemptId });

  if (chatId) {
    try { await sendMessage(chatId, `Implementing: ${pipeline.request}\nBranch: ${pipeline.branchName}`); } catch { /* ignore */ }
  }

  const artifactsDir = path.resolve("artifacts");

  try {
    const implResult = await runImplementer(
      repo.localPath,
      repo.url,
      pipeline.request,
      pipeline.attemptId,
      pipeline.branchName!,
      pipeline.planMarkdown || "",
      pipeline.planIssueNumber,
      artifactsDir,
      revisionFeedback || pipeline.revisionFeedback
    );

    pipeline.prUrl = implResult.prUrl;
    pipeline.prNumber = implResult.prNumber;
    pipeline.phase = "awaiting_impl_approval";
    pipeline.updatedAt = new Date().toISOString();
    saveSession(session);

    eventBus.emit("build:impl_ready", { attemptId: pipeline.attemptId, prUrl: implResult.prUrl });
    eventBus.emit("build:awaiting_approval", { attemptId: pipeline.attemptId, phase: "implementation" });

    // Update attempt tracking
    saveFeatureAttempt({
      id: pipeline.attemptId,
      repoId: repo.repoId,
      request: pipeline.request,
      status: "implementing",
      planIssueUrl: pipeline.planIssueUrl,
      prUrl: implResult.prUrl,
      branchName: pipeline.branchName,
      createdAt: pipeline.createdAt,
    });

    if (chatId) {
      try { await sendImplementationSummary(chatId, implResult.summary, implResult.prUrl); } catch { /* ignore */ }
    }

    return {
      response: `${implResult.summary}\n\nPR: ${implResult.prUrl}\n\nReply "approve" to run validation, "reject" to cancel, or describe revisions.`,
    };
  } catch (err: any) {
    pipeline.phase = "cancelled";
    saveSession(session);
    saveFeatureAttempt({
      id: pipeline.attemptId,
      repoId: repo.repoId,
      request: pipeline.request,
      status: "cancelled",
      planIssueUrl: pipeline.planIssueUrl,
      branchName: pipeline.branchName,
      createdAt: pipeline.createdAt,
      completedAt: new Date().toISOString(),
    });
    return { response: `Implementation failed: ${err.message}` };
  }
}

async function executeValidation(
  session: Session,
  chatId: string | null
): Promise<HandleResult> {
  const pipeline = session.buildPipeline!;
  const repo = session.selectedRepo!;

  pipeline.phase = "validating";
  pipeline.updatedAt = new Date().toISOString();
  saveSession(session);

  eventBus.emit("build:validating", { attemptId: pipeline.attemptId });

  if (chatId) {
    try { await sendMessage(chatId, `Validating implementation...`); } catch { /* ignore */ }
  }

  const artifactsDir = path.resolve("artifacts");

  try {
    const valResult = await runValidator(
      repo.localPath,
      repo.url,
      pipeline.request,
      pipeline.planMarkdown || "",
      pipeline.prUrl,
      pipeline.prNumber,
      pipeline.attemptId,
      artifactsDir,
      pipeline.branchName
    );

    pipeline.validationResult = {
      confidence: valResult.confidence,
      verdict: valResult.verdict,
      reasoning: valResult.reasoning,
      issues: valResult.issues,
    };
    pipeline.phase = "complete";
    pipeline.updatedAt = new Date().toISOString();
    saveSession(session);

    eventBus.emit("build:complete", {
      attemptId: pipeline.attemptId,
      confidence: valResult.confidence,
      verdict: valResult.verdict,
    });

    // Update attempt tracking
    saveFeatureAttempt({
      id: pipeline.attemptId,
      repoId: repo.repoId,
      request: pipeline.request,
      status: "complete",
      planIssueUrl: pipeline.planIssueUrl,
      prUrl: pipeline.prUrl,
      branchName: pipeline.branchName,
      validationConfidence: valResult.confidence,
      createdAt: pipeline.createdAt,
      completedAt: new Date().toISOString(),
    });

    if (chatId) {
      try {
        await sendValidationResult(chatId, valResult.confidence, valResult.verdict, valResult.summary);

        // Send before/after screenshots
        if (valResult.beforeScreenshot && valResult.afterScreenshot) {
          try { await sendScreenshots(chatId, valResult.beforeScreenshot, valResult.afterScreenshot); } catch { /* ignore */ }
        } else if (valResult.afterScreenshot) {
          try { await sendPhoto(chatId, valResult.afterScreenshot, "After implementation"); } catch { /* ignore */ }
        }

        // Send interaction GIF
        if (valResult.interactionGif && fs.existsSync(valResult.interactionGif)) {
          try { await sendAnimation(chatId, valResult.interactionGif, "Feature interaction"); } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
    }

    // Deploy URL comes from the validator (deployed while still on feature branch)
    const deployUrl = valResult.deployUrl;
    if (deployUrl && chatId) {
      try { await sendMessage(chatId, `🚀 Deployed: ${deployUrl}`); } catch { /* ignore */ }
    }

    // Start post-merge detection if we have a PR
    if (pipeline.prNumber && isGhAvailable()) {
      startPostMergeDetection(
        repo.localPath,
        repo.url,
        repo.repoId,
        pipeline.prNumber,
        pipeline.attemptId,
        chatId
      );
    }

    // Clear pipeline after completion
    session.buildPipeline = undefined;
    saveSession(session);

    const deployLine = deployUrl ? `\nDeploy: ${deployUrl}` : "";
    return {
      response: `Validation complete.\n\nConfidence: ${valResult.confidence}%\nVerdict: ${valResult.verdict}\n${valResult.reasoning}\n\nPR: ${pipeline.prUrl}${deployLine}`,
      beforeScreenshot: valResult.beforeScreenshot,
      afterScreenshot: valResult.afterScreenshot,
      interactionGif: valResult.interactionGif,
    };
  } catch (err: any) {
    pipeline.phase = "cancelled";
    saveSession(session);
    saveFeatureAttempt({
      id: pipeline.attemptId,
      repoId: repo.repoId,
      request: pipeline.request,
      status: "cancelled",
      planIssueUrl: pipeline.planIssueUrl,
      prUrl: pipeline.prUrl,
      branchName: pipeline.branchName,
      createdAt: pipeline.createdAt,
      completedAt: new Date().toISOString(),
    });
    return { response: `Validation failed: ${err.message}` };
  }
}

const POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const POLL_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function startPostMergeDetection(
  repoPath: string,
  repoUrl: string,
  repoId: string,
  prNumber: number,
  attemptId: string,
  chatId: string | null
): void {
  const startTime = Date.now();
  log(`Starting post-merge detection for PR #${prNumber} (attempt: ${attemptId})`);

  const timer = setInterval(async () => {
    try {
      if (Date.now() - startTime > POLL_TIMEOUT_MS) {
        log(`Post-merge detection timed out for PR #${prNumber}`);
        saveFeatureAttempt({
          id: attemptId,
          repoId,
          request: "",
          status: "complete",
          createdAt: new Date(startTime).toISOString(),
          completedAt: new Date().toISOString(),
        });
        clearInterval(timer);
        return;
      }

      const status = getPRStatus(repoPath, prNumber);

      if (status.merged) {
        log(`PR #${prNumber} merged — re-onboarding repo`);
        clearInterval(timer);

        // Re-onboard to update bot's understanding
        try {
          const artifactsDir = path.resolve("artifacts");
          const transcript = new Transcript(artifactsDir);
          await onboardRepo(repoUrl, artifactsDir, transcript);
          log(`Re-onboarded ${repoId} after merge`);
        } catch (err: any) {
          log(`Re-onboard failed: ${err.message}`);
        }

        saveFeatureAttempt({
          id: attemptId,
          repoId,
          request: "",
          status: "complete",
          createdAt: new Date(startTime).toISOString(),
          completedAt: new Date().toISOString(),
        });

        if (chatId) {
          try { await sendMessage(chatId, `PR #${prNumber} has been merged. Repo context updated.`); } catch { /* ignore */ }
        }
      } else if (status.state === "CLOSED") {
        log(`PR #${prNumber} closed without merge`);
        clearInterval(timer);

        saveFeatureAttempt({
          id: attemptId,
          repoId,
          request: "",
          status: "cancelled",
          createdAt: new Date(startTime).toISOString(),
          completedAt: new Date().toISOString(),
        });

        if (chatId) {
          try { await sendMessage(chatId, `PR #${prNumber} was closed without merge.`); } catch { /* ignore */ }
        }
      }
    } catch (err: any) {
      log(`Post-merge check error for PR #${prNumber}: ${err.message}`);
    }
  }, POLL_INTERVAL_MS);

  // Don't block process exit
  timer.unref();
}
