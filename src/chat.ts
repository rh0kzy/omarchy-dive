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

export class ModelApiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "ModelApiError";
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
  maxTokens?: number;
}

export interface ChatResult {
  content: string;
  toolCalls: ToolCall[];
  finishReason: string | null;
  assistantMessage: ChatMessage;
  usage?: unknown;
}

export async function chatCompletion(options: ChatCallOptions): Promise<ChatResult> {
  if (options.config.provider === "anthropic") {
    const { chatCompletionAnthropic } = await import("./anthropic");
    return chatCompletionAnthropic(options);
  }
  const { chatCompletionOpenAI } = await import("./openai");
  return chatCompletionOpenAI(options);
}
