import { chmodSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { type ChatMessage, type chatCompletion, chatCompletion as defaultChatCompletion } from "./chat";
import { Config, PROVIDER_DEFAULTS, ProviderName } from "./config";
import { resolveProviderToken } from "./provider";

const MAX_BODY_BYTES = 64 * 1024;
const REWRITE_MAX_TOKENS = 2048;

export interface RewriteCallback {
  url: string;
  token: string;
  close(): Promise<void>;
  handle(request: Request): Promise<Response>;
}

export interface StartRewriteCallbackOptions {
  config: () => Config;
  env?: NodeJS.ProcessEnv;
  discoveryPath: string;
  resolveToken?: typeof resolveProviderToken;
  chat?: typeof chatCompletion;
  sleep?: typeof defaultSleep;
}

export function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, status);
}

function resolveRewriteConfig(base: Config, modelOverride?: string): Config {
  if (!modelOverride) return base;
  const slash = modelOverride.indexOf("/");
  if (slash <= 0 || slash === modelOverride.length - 1) return base;
  const prefix = modelOverride.slice(0, slash);
  const model = modelOverride.slice(slash + 1).trim();
  if (!model || !Object.prototype.hasOwnProperty.call(PROVIDER_DEFAULTS, prefix)) return base;
  const provider = prefix as ProviderName;
  const defaults = PROVIDER_DEFAULTS[provider];
  return {
    ...base,
    provider,
    model,
    apiBaseUrl: defaults.apiBaseUrl,
    apiKeyEnv: defaults.apiKeyEnv,
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Rewrite timed out after " + String(timeoutMs) + "ms"));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export async function startRewriteCallback(options: StartRewriteCallbackOptions): Promise<RewriteCallback> {
  const env = options.env ?? process.env;
  const resolveToken = options.resolveToken ?? resolveProviderToken;
  const chat = options.chat ?? defaultChatCompletion;
  const token = randomBytes(32).toString("hex");

  const handle = async (request: Request): Promise<Response> => {
    let pathname = "";
    try {
      pathname = new URL(request.url).pathname;
    } catch {
      pathname = "";
    }
    if (pathname !== "/rewrite") return errorResponse("Not found", 404);
    if (request.method.toUpperCase() !== "POST") return errorResponse("Method not allowed", 405);
    const authorization = request.headers.get("authorization") ?? "";
    if (authorization !== "Bearer " + token) return errorResponse("Unauthorized", 401);

    const contentLength = request.headers.get("content-length");
    if (contentLength !== null) {
      const length = Number(contentLength);
      if (!Number.isFinite(length) || length < 0) return errorResponse("Invalid Content-Length", 400);
      if (length > MAX_BODY_BYTES) return errorResponse("Request body too large", 400);
    }
    let bodyText = "";
    try {
      const buffer = await request.arrayBuffer();
      if (buffer.byteLength > MAX_BODY_BYTES) return errorResponse("Request body too large", 400);
      bodyText = new TextDecoder().decode(buffer);
    } catch {
      return errorResponse("Could not read request body", 400);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(bodyText) as unknown;
    } catch {
      return errorResponse("Invalid JSON body", 400);
    }
    if (!isRecord(payload)) return errorResponse("Invalid request body", 400);
    const prompt = payload.prompt;
    if (typeof prompt !== "string" || !prompt.trim()) {
      return errorResponse("prompt must be a non-empty string", 400);
    }
    const deadlineMs = payload.deadlineMs;
    if (typeof deadlineMs !== "number" || !Number.isFinite(deadlineMs) || deadlineMs <= 0) {
      return errorResponse("deadlineMs must be a positive number", 400);
    }
    if (payload.model !== undefined && (typeof payload.model !== "string" || !payload.model.trim())) {
      return errorResponse("model must be a non-empty string", 400);
    }
    const modelOverride = typeof payload.model === "string" ? payload.model.trim() : undefined;

    try {
      const rewriteConfig = resolveRewriteConfig(options.config(), modelOverride);
      const resolvedToken = await resolveToken(rewriteConfig, { env });
      const timeoutMs = Math.max(1, Math.floor(deadlineMs));
      const signal = AbortSignal.timeout(timeoutMs);
      const messages: ChatMessage[] = [{ role: "user", content: prompt }];
      const chatPromise = chat({
        config: rewriteConfig,
        token: resolvedToken,
        messages,
        tools: [],
        sessionId: "omarchy-dive-rewrite-" + crypto.randomUUID(),
        signal,
        maxTokens: REWRITE_MAX_TOKENS,
      });
      const response = await withTimeout(chatPromise, timeoutMs);
      const text = response.content.trim();
      if (!text) return errorResponse("Rewrite model returned empty text", 500);
      return jsonResponse({ text });
    } catch (error) {
      let message = error instanceof Error ? error.message : String(error);
      if (!message) message = "Rewrite failed";
      return errorResponse(message, 500);
    }
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => handle(request),
  });
  const url = "http://127.0.0.1:" + String(server.port);
  try {
    mkdirSync(dirname(options.discoveryPath), { recursive: true, mode: 0o700 });
    writeFileSync(options.discoveryPath, JSON.stringify({ url, token }), { mode: 0o600 });
    try {
      chmodSync(options.discoveryPath, 0o600);
    } catch {
      // best effort
    }
  } catch (error) {
    try {
      await server.stop(true);
    } catch {
      // ignore stop errors
    }
    throw error;
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      await server.stop(true);
    } catch {
      // best effort
    }
    try {
      unlinkSync(options.discoveryPath);
    } catch {
      // best effort
    }
  };

  return { url, token, close, handle };
}
