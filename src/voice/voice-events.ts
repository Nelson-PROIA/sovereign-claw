import { eventBus } from "../event-bus.js";
import { speak } from "./elevenlabs.js";
import type { Server } from "socket.io";

export function initVoiceEvents(io: Server): void {
  eventBus.on("pipeline:start", async (data) => {
    const buffer = await speak(`Starting pipeline for: ${data.request}`);
    if (buffer) {
      io.emit("voice:audio", buffer);
    }
  });

  eventBus.on("agent:complete", async (data) => {
    if (data.agent === "context-cartographer") {
      const buffer = await speak("Repository mapped. Starting code generation.");
      if (buffer) io.emit("voice:audio", buffer);
    } else if (data.agent === "sandbox-builder") {
      const passed = !data.message.toLowerCase().includes("fail");
      const buffer = await speak(
        `Build ${passed ? "passed" : "failed"}. Running visual audit.`
      );
      if (buffer) io.emit("voice:audio", buffer);
    }
  });

  eventBus.on("pipeline:complete", async (data) => {
    const buffer = await speak(`Verdict: ${data.verdict}. ${data.summary}`);
    if (buffer) io.emit("voice:audio", buffer);
  });
}
