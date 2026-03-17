const socket = io();

const form = document.getElementById("chat-form");
const input = document.getElementById("chat-input");
const sendBtn = document.getElementById("send-btn");
const messagesEl = document.getElementById("messages");
const transcriptLog = document.getElementById("transcript-log");
const repoBadge = document.getElementById("repo-badge");
const phaseBadge = document.getElementById("phase-badge");
const approvalBar = document.getElementById("approval-bar");
const approvalLabel = document.getElementById("approval-label");
const btnApprove = document.getElementById("btn-approve");
const btnReject = document.getElementById("btn-reject");
const lightbox = document.getElementById("lightbox");
const lightboxImg = document.getElementById("lightbox-img");

let waiting = false;
let typingEl = null;

// --- Send message ---
form.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || waiting) return;
  sendMessage(text);
});

function sendMessage(text) {
  addMessage("user", text);
  input.value = "";
  waiting = true;
  sendBtn.disabled = true;
  showTyping();
  socket.emit("message", { message: text });
}

// --- Approval buttons ---
btnApprove.addEventListener("click", () => {
  hideApproval();
  sendMessage("approve");
});

btnReject.addEventListener("click", () => {
  hideApproval();
  sendMessage("reject");
});

// --- Lightbox ---
function openLightbox(src) {
  lightboxImg.src = src;
  lightbox.classList.remove("hidden");
}

lightbox.addEventListener("click", () => {
  lightbox.classList.add("hidden");
  lightboxImg.src = "";
});

// --- Message rendering ---
function addMessage(role, text, opts = {}) {
  removeTyping();
  const div = document.createElement("div");
  div.className = "message " + role;

  const content = document.createElement("div");
  content.className = "message-content";
  content.innerHTML = formatMessage(text);

  // Make images clickable for lightbox
  content.querySelectorAll("img").forEach((img) => {
    img.style.cursor = "pointer";
    img.addEventListener("click", (e) => {
      e.stopPropagation();
      openLightbox(img.src);
    });
  });

  // Inline diagram image
  if (opts.diagramPath) {
    const img = document.createElement("img");
    img.src = opts.diagramPath;
    img.alt = "Architecture diagram";
    img.style.cursor = "pointer";
    img.addEventListener("click", () => openLightbox(img.src));
    content.appendChild(img);
  }

  // Before/after screenshots
  if (opts.beforeScreenshot || opts.afterScreenshot) {
    const mediaSection = document.createElement("div");
    mediaSection.className = "media-section";

    if (opts.beforeScreenshot && opts.afterScreenshot) {
      const label = document.createElement("div");
      label.className = "media-label";
      label.textContent = "Before / After";
      mediaSection.appendChild(label);

      const grid = document.createElement("div");
      grid.className = "screenshot-grid";

      const beforeImg = document.createElement("img");
      beforeImg.src = opts.beforeScreenshot;
      beforeImg.alt = "Before";
      beforeImg.style.cursor = "pointer";
      beforeImg.addEventListener("click", () => openLightbox(beforeImg.src));
      grid.appendChild(beforeImg);

      const afterImg = document.createElement("img");
      afterImg.src = opts.afterScreenshot;
      afterImg.alt = "After";
      afterImg.style.cursor = "pointer";
      afterImg.addEventListener("click", () => openLightbox(afterImg.src));
      grid.appendChild(afterImg);

      mediaSection.appendChild(grid);
    } else if (opts.afterScreenshot) {
      const label = document.createElement("div");
      label.className = "media-label";
      label.textContent = "After Implementation";
      mediaSection.appendChild(label);

      const afterImg = document.createElement("img");
      afterImg.src = opts.afterScreenshot;
      afterImg.alt = "After";
      afterImg.style.cursor = "pointer";
      afterImg.addEventListener("click", () => openLightbox(afterImg.src));
      mediaSection.appendChild(afterImg);
    }

    content.appendChild(mediaSection);
  }

  // Interaction GIF
  if (opts.interactionGif) {
    const gifSection = document.createElement("div");
    gifSection.className = "media-section";

    const label = document.createElement("div");
    label.className = "media-label";
    label.textContent = "Feature Interaction";
    gifSection.appendChild(label);

    const gifImg = document.createElement("img");
    gifImg.src = opts.interactionGif;
    gifImg.alt = "Feature interaction";
    gifImg.style.cursor = "pointer";
    gifImg.addEventListener("click", () => openLightbox(gifImg.src));
    gifSection.appendChild(gifImg);

    content.appendChild(gifSection);
  }

  // Confidence badge
  if (opts.confidence !== undefined) {
    const badge = document.createElement("div");
    const level = opts.confidence >= 80 ? "high" : opts.confidence >= 50 ? "medium" : "low";
    badge.className = "confidence-badge confidence-" + level;
    badge.textContent = "Confidence: " + opts.confidence + "%";
    content.appendChild(badge);
  }

  div.appendChild(content);
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function formatMessage(text) {
  // Split into lines for block-level processing
  const escaped = escapeHtml(text);
  const lines = escaped.split("\n");
  const result = [];
  let inCodeBlock = false;
  let codeLines = [];

  for (const line of lines) {
    // Code block toggle
    if (line.startsWith("```")) {
      if (inCodeBlock) {
        result.push("<pre><code>" + codeLines.join("\n") + "</code></pre>");
        codeLines = [];
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }

    // Headers
    if (line.startsWith("### ")) {
      result.push("<h4>" + inlineFormat(line.slice(4)) + "</h4>");
      continue;
    }
    if (line.startsWith("## ")) {
      result.push("<h3>" + inlineFormat(line.slice(3)) + "</h3>");
      continue;
    }
    if (line.startsWith("# ")) {
      result.push("<h2>" + inlineFormat(line.slice(2)) + "</h2>");
      continue;
    }

    // Bullet list items
    if (/^[-*] /.test(line)) {
      result.push("<li>" + inlineFormat(line.slice(2)) + "</li>");
      continue;
    }

    // Numbered list items
    if (/^\d+\. /.test(line)) {
      result.push("<li>" + inlineFormat(line.replace(/^\d+\.\s/, "")) + "</li>");
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(line.trim())) {
      result.push("<hr>");
      continue;
    }

    // Empty line = paragraph break
    if (line.trim() === "") {
      result.push("<br>");
      continue;
    }

    // Regular text
    result.push("<p>" + inlineFormat(line) + "</p>");
  }

  // Close unclosed code block
  if (inCodeBlock && codeLines.length > 0) {
    result.push("<pre><code>" + codeLines.join("\n") + "</code></pre>");
  }

  return result.join("");
}

function inlineFormat(text) {
  return text
    // Bold
    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
    // Inline code
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    // Links: [text](url)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    // Bare URLs
    .replace(/(^|[\s(])(https?:\/\/[^\s)<]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
}

function showTyping() {
  if (typingEl) return;
  typingEl = document.createElement("div");
  typingEl.className = "typing-indicator";
  typingEl.innerHTML = "<span></span><span></span><span></span>";
  messagesEl.appendChild(typingEl);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function removeTyping() {
  if (typingEl) {
    typingEl.remove();
    typingEl = null;
  }
}

// --- Approval bar ---
function showApproval(label) {
  approvalLabel.textContent = label;
  approvalBar.classList.remove("hidden");
}

function hideApproval() {
  approvalBar.classList.add("hidden");
}

// --- Phase badge ---
function setPhase(label, className) {
  phaseBadge.textContent = label;
  phaseBadge.className = "badge phase " + className;
  phaseBadge.classList.remove("hidden");
}

function clearPhase() {
  phaseBadge.classList.add("hidden");
}

// --- Socket events ---

// Bot response
socket.on("response", (data) => {
  waiting = false;
  sendBtn.disabled = false;
  removeTyping();
  addMessage("bot", data.message, {
    diagramPath: data.diagramPath || null,
    beforeScreenshot: data.beforeScreenshot || null,
    afterScreenshot: data.afterScreenshot || null,
    interactionGif: data.interactionGif || null,
  });
});

// Build pipeline phases
socket.on("build:planning", () => {
  setPhase("Planning", "phase-planning");
});

socket.on("build:plan_ready", () => {
  setPhase("Plan Ready", "phase-planning");
  showApproval("Plan ready for review — approve to proceed");
});

socket.on("build:awaiting_approval", () => {
  if (approvalBar.classList.contains("hidden")) {
    showApproval("Awaiting your approval");
  }
});

socket.on("build:implementing", () => {
  hideApproval();
  setPhase("Implementing", "phase-implementing");
});

socket.on("build:impl_ready", () => {
  setPhase("Implementation Ready", "phase-implementing");
  showApproval("Implementation ready for review — approve to deploy");
});

socket.on("build:validating", () => {
  hideApproval();
  setPhase("Validating", "phase-validating");
});

socket.on("build:complete", (data) => {
  hideApproval();
  setPhase("Complete", "phase-complete");
  if (data && data.confidence !== undefined) {
    addMessage("bot", "Build complete.", { confidence: data.confidence });
  }
  setTimeout(clearPhase, 8000);
});

socket.on("build:cancelled", () => {
  hideApproval();
  clearPhase();
});

// Repo selection
socket.on("session:repo_selected", (data) => {
  const label = data.repoId || data.repoUrl || "repo";
  repoBadge.textContent = label;
  repoBadge.className = "badge repo";
  repoBadge.classList.remove("hidden");
});

// Transcript (side panel)
socket.on("transcript", (entry) => {
  const div = document.createElement("div");
  div.className = "log-entry";
  const time = new Date(entry.timestamp).toLocaleTimeString();
  const agentClass = "log-agent agent-" + (entry.agent || "system").replace(/[^a-z]/g, "");
  div.innerHTML =
    '<span class="log-time">' + time + "</span>" +
    '<span class="' + agentClass + '">[' + escapeHtml(entry.agent || "system") + "]</span> " +
    '<span class="log-message">' + escapeHtml(entry.message) + "</span>";
  transcriptLog.appendChild(div);
  transcriptLog.scrollTop = transcriptLog.scrollHeight;
});

// Connection recovery
socket.on("connect", () => {
  if (waiting) {
    waiting = false;
    sendBtn.disabled = false;
    removeTyping();
  }
});

// --- Utilities ---
function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}
