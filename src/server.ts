import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import path from "path";
import { fileURLToPath } from "url";
import { eventBus } from "./event-bus.js";
import { initVoiceEvents } from "./voice/voice-events.js";
import { handleMessage } from "./session/session-manager.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function startServer(artifactsDir: string): { io: Server; port: number } {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer);

  // Serve web UI
  app.use(express.static(path.join(__dirname, "web")));

  // Serve artifacts (screenshots, etc.)
  app.use("/artifacts", express.static(artifactsDir));

  // Relay event bus to all connected browsers
  const relayEvents = [
    "pipeline:start",
    "pipeline:complete",
    "agent:start",
    "agent:progress",
    "agent:artifact",
    "agent:error",
    "agent:complete",
    "build:planning",
    "build:plan_ready",
    "build:awaiting_approval",
    "build:implementing",
    "build:impl_ready",
    "build:validating",
    "build:complete",
    "build:cancelled",
    "session:repo_selected",
    "session:intent",
    "transcript",
  ] as const;

  for (const event of relayEvents) {
    eventBus.on(event as any, (data: any) => {
      io.emit(event, data);
    });
  }

  // Convert an absolute artifact path to a browser-fetchable URL.
  // e.g. /Users/.../artifacts/diagrams/arch.png → /artifacts/diagrams/arch.png
  function toArtifactUrl(absPath: string | undefined): string | undefined {
    if (!absPath) return undefined;
    const rel = path.relative(artifactsDir, absPath);
    if (rel.startsWith("..")) return undefined; // outside artifacts dir
    return "/artifacts/" + rel.split(path.sep).join("/");
  }

  // Handle incoming messages from browser — route through session manager
  io.on("connection", (socket) => {
    console.log("[server] Browser connected");
    const sessionId = `web-${socket.id}`;

    socket.on("message", async (data: { message: string }) => {
      if (data.message) {
        try {
          const result = await handleMessage(sessionId, data.message);
          socket.emit("response", {
            message: result.response,
            diagramPath: toArtifactUrl(result.diagramPath),
            beforeScreenshot: toArtifactUrl(result.beforeScreenshot),
            afterScreenshot: toArtifactUrl(result.afterScreenshot),
            interactionGif: toArtifactUrl(result.interactionGif),
          });
        } catch (err: any) {
          socket.emit("response", { message: `Error: ${err.message}` });
        }
      }
    });

    // Legacy support for old "request" event
    socket.on("request", async (data: { request: string }) => {
      if (data.request) {
        try {
          const result = await handleMessage(sessionId, data.request);
          socket.emit("response", {
            message: result.response,
            diagramPath: toArtifactUrl(result.diagramPath),
            beforeScreenshot: toArtifactUrl(result.beforeScreenshot),
            afterScreenshot: toArtifactUrl(result.afterScreenshot),
            interactionGif: toArtifactUrl(result.interactionGif),
          });
        } catch (err: any) {
          socket.emit("response", { message: `Error: ${err.message}` });
        }
      }
    });

    socket.on("disconnect", () => {
      console.log("[server] Browser disconnected");
    });
  });

  // Init voice events
  initVoiceEvents(io);

  const port = 3000;
  httpServer.listen(port, () => {
    console.log(`[server] Dashboard running at http://localhost:${port}`);
  });

  return { io, port };
}
