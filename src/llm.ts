import OpenAI from "openai";
import chalk from "chalk";
import { eventBus } from "./event-bus.js";

function emitTranscript(message: string) {
  eventBus.emit("transcript", { timestamp: new Date().toISOString(), agent: "llm", event: "progress", message });
}

// Model assignments via OpenRouter
export const MODELS = {
  router: "anthropic/claude-haiku-4.5",               // Intent classification — fast, ~200 tokens
  fast: "anthropic/claude-haiku-4.5",                 // Agent A: context mapping, test gen, Q&A
  coder: "anthropic/claude-sonnet-4.6",               // Agent B: code generation — critical path
  coderRetry: "anthropic/claude-sonnet-4.6",           // Agent B: fix retry — needs strong reasoning
  vision: "google/gemini-2.5-flash",                 // Agent C: screenshot analysis (multi-image vision)
};

let client: OpenAI | null = null;

function log(msg: string) {
  console.log(chalk.gray(`  [llm] ${msg}`));
}

export function getClient(): OpenAI {
  if (client) return client;
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY not set in .env");
  }
  client = new OpenAI({
    baseURL: "https://openrouter.ai/api/v1",
    apiKey,
    timeout: 120_000, // 2 minutes — Sonnet 4096-token plans can take 90s+
  });
  return client;
}

export async function chat(
  model: string,
  systemPrompt: string,
  messages: OpenAI.ChatCompletionMessageParam[],
  maxTokens = 2000
): Promise<string> {
  const c = getClient();
  const start = Date.now();
  log(`→ ${model} (max ${maxTokens} tokens)...`);
  emitTranscript(`Calling ${model.split("/").pop()} (max ${maxTokens} tokens)...`);

  try {
    const response = await c.chat.completions.create({
      model,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: systemPrompt },
        ...messages,
      ],
    });

    const text = response.choices[0]?.message?.content || "";
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    log(`← ${model} responded (${text.length} chars, ${elapsed}s)`);
    emitTranscript(`${model.split("/").pop()} responded (${text.length} chars, ${elapsed}s)`);
    return text;
  } catch (err: any) {
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    log(`✖ ${model} failed after ${elapsed}s: ${err.message}`);
    throw err;
  }
}

export async function chatWithTools(
  model: string,
  systemPrompt: string,
  messages: OpenAI.ChatCompletionMessageParam[],
  tools: OpenAI.ChatCompletionTool[],
  maxTokens = 2000
): Promise<OpenAI.ChatCompletion> {
  const c = getClient();
  const start = Date.now();
  log(`→ ${model} (tools: ${tools.length}, max ${maxTokens} tokens)...`);

  try {
    const response = await c.chat.completions.create({
      model,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: systemPrompt },
        ...messages,
      ],
      tools,
      tool_choice: "auto",
    });

    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    const msg = response.choices[0]?.message;
    const toolCalls = msg?.tool_calls?.length || 0;
    log(`← ${model} responded (${toolCalls} tool calls, ${elapsed}s)`);
    return response;
  } catch (err: any) {
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    log(`✖ ${model} failed after ${elapsed}s: ${err.message}`);
    throw err;
  }
}

export async function chatVision(
  model: string,
  systemPrompt: string,
  textContent: string,
  images: Array<{ base64: string; mediaType: string }>,
  maxTokens = 1500
): Promise<string> {
  const c = getClient();
  const start = Date.now();
  log(`→ ${model} (vision, ${images.length} images, max ${maxTokens} tokens)...`);

  const content: OpenAI.ChatCompletionContentPart[] = [
    { type: "text", text: textContent },
  ];

  for (const img of images) {
    content.push({
      type: "image_url",
      image_url: { url: `data:${img.mediaType};base64,${img.base64}` },
    });
  }

  try {
    const response = await c.chat.completions.create({
      model,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content },
      ],
    });

    const text = response.choices[0]?.message?.content || "";
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    log(`← ${model} responded (${text.length} chars, ${elapsed}s)`);
    return text;
  } catch (err: any) {
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    log(`✖ ${model} failed after ${elapsed}s: ${err.message}`);
    throw err;
  }
}
