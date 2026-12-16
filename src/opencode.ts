import { Config } from "./config";

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export class OpenCodeApiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "OpenCodeApiError";
    this.status = status;
  }
}

export function createAbortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

export interface ChatCallOptions {
  config: Config;
  token: string | null;
  messages: ChatMessage[];
  tools: ToolSchema[];
  sessionId: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface ChatResult {
  content: string;
  toolCalls: ToolCall[];
  finishReason: string | null;
  assistantMessage: ChatMessage;
  usage?: unknown;
}

function sanitizeToolCalls(raw: unknown): ToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: ToolCall[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as { id?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const name = entry.function?.name;
    if (typeof name !== "string" || !name) continue;
    const argsValue = entry.function?.arguments;
    const args = typeof argsValue === "string" ? argsValue : JSON.stringify(argsValue ?? {});
    calls.push({
      id: typeof entry.id === "string" && entry.id ? entry.id : "call_" + calls.length,
      type: "function",
      function: { name, arguments: args },
    });
  }
  return calls;
}

export async function chatCompletion(options: ChatCallOptions): Promise<ChatResult> {
  const { config, token, messages, tools, sessionId, signal } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, config.modelTimeoutMs);

  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    if (signal?.aborted) throw createAbortError();
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    if (config.provider === "opencode") headers["x-opencode-session"] = sessionId;
    const body: Record<string, unknown> = {
      model: config.model,
      messages,
      tools,
      tool_choice: "auto",
      max_tokens: 1024,
    };
    if (config.provider === "opencode") body.reasoning_effort = config.reasoningEffort;
    let response: Response;
    try {
      response = await fetchImpl(config.apiBaseUrl + "/chat/completions", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (signal?.aborted) throw createAbortError();
      if (timedOut) throw new OpenCodeApiError("OpenCode API request timed out");
      throw new OpenCodeApiError(
        "OpenCode API request failed: " + (error instanceof Error ? error.message : String(error)),
      );
    }

    const text = await response.text();
    if (!response.ok) {
      let detail = text.slice(0, 300);
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string }; message?: string };
        detail = parsed.error?.message ?? parsed.message ?? detail;
      } catch {
        // keep text snippet
      }
      throw new OpenCodeApiError("OpenCode API HTTP " + response.status + ": " + detail, response.status);
    }

    let parsed: {
      choices?: Array<{ finish_reason?: string; message?: { role?: string; content?: unknown; tool_calls?: unknown } }>;
      usage?: unknown;
    };
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new OpenCodeApiError("OpenCode API returned invalid JSON");
    }
    const choice = parsed.choices?.[0];
    const message = choice?.message;
    if (!message) throw new OpenCodeApiError("OpenCode API response had no message");
    const content = typeof message.content === "string" ? message.content : "";
    const toolCalls = sanitizeToolCalls(message.tool_calls);
    const assistantMessage: ChatMessage = {
      role: "assistant",
      content: typeof message.content === "string" ? message.content : null,
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    };
    return {
      content,
      toolCalls,
      finishReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : null,
      assistantMessage,
      usage: parsed.usage,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
