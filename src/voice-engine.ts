import { readFileSync } from "node:fs";
import { DivePaths, getPaths, loadConfig } from "./config";
import { activeWindowContext } from "./context";

export type VoiceStopResult =
  | { status: "ok"; transcript: string; rawTranscript?: string; durationMs?: number; entryId?: number; processing?: unknown }
  | { status: "no-speech" }
  | { status: "error"; message: string };

export type VoiceEvent =
  | { type: "state"; state: "idle" | "listening" | "transcribing"; id?: string | number }
  | { type: "partial"; stable: string; tentative: string; id?: string | number }
  | { type: "level"; rmsDb: number; peakDb: number; id?: string | number }
  | { type: "speech-start"; id?: string | number }
  | { type: "silence"; id?: string | number }
  | {
      type: "result";
      transcript: string;
      rawTranscript?: string;
      durationMs?: number;
      entryId?: number;
      processing?: unknown;
      id?: string | number;
    }
  | { type: "error"; message: string; code?: string; id?: string | number };

export interface DictationContext {
  application?: string;
  windowTitle?: string;
  browserHost?: string;
  browserUrl?: string;
  source?: "dictation" | "typed-text";
}

export interface StartOptions {
  raw?: boolean;
  print?: boolean;
  autoStop?: {
    enabled: boolean;
    silenceMs: number;
    speechRmsThreshold: number;
    silenceRmsThreshold: number;
  };
  context?: DictationContext;
}

export interface VoiceModelHealth {
  id: string;
  name: string;
  ready: boolean;
  installed?: boolean;
}

export interface VoiceHealth {
  status?: string;
  version?: string;
  model: VoiceModelHealth;
  audio?: { available: boolean; microphone?: string | null };
  dictation?: { state: string; id?: string };
  cleanup?: { installed: boolean; ready: boolean; downloading: boolean };
}

export interface VoiceStartResult {
  id: string;
  state: string;
}

export interface VoiceStopOptions {
  print?: boolean;
  timeoutMs?: number;
}

export interface VoiceLike {
  start: (options?: StartOptions) => Promise<VoiceStartResult>;
  stopAndTranscribe: (options?: VoiceStopOptions) => Promise<VoiceStopResult>;
  cancel: () => Promise<void>;
  subscribe?: (handler: (event: VoiceEvent) => void) => () => void;
}

export class VoiceEngineError extends Error {
  status?: number;
  code?: string;
  constructor(message: string, options: { status?: number; code?: string } = {}) {
    super(message);
    this.name = "VoiceEngineError";
    this.status = options.status;
    this.code = options.code;
  }
}

export class VoiceUnavailableError extends VoiceEngineError {
  constructor(message: string) {
    super(message);
    this.name = "VoiceUnavailableError";
  }
}

export interface VoiceEngineClientOptions {
  env?: NodeJS.ProcessEnv;
  paths?: DivePaths;
  fetch?: typeof fetch;
  getContext?: () => Promise<DictationContext>;
}

interface DiscoveryInfo {
  url: string;
  token: string;
}

const SYSTEMCTL_HINT = "Start it with: systemctl --user start omarchy-dive-voice.service";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractError(payload: unknown, status: number): { code?: string; message: string } {
  if (isRecord(payload)) {
    const nested = payload.error;
    if (isRecord(nested)) {
      const code = typeof nested.code === "string" ? nested.code : undefined;
      const message = typeof nested.message === "string" && nested.message.trim() ? nested.message.trim() : code;
      if (message) return { code, message };
    } else if (typeof nested === "string" && nested.trim()) {
      return { message: nested.trim() };
    }
    const code = typeof payload.code === "string" ? payload.code : undefined;
    const message = typeof payload.message === "string" && payload.message.trim() ? payload.message.trim() : code;
    if (message) return { code, message };
  }
  if (typeof payload === "string" && payload.trim()) return { message: payload.trim() };
  return { message: "Voice engine request failed: HTTP " + String(status) };
}

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

export class VoiceEngineClient implements VoiceLike {
  private env: NodeJS.ProcessEnv;
  private paths: DivePaths;
  private fetchFn: typeof fetch;
  private getContext: () => Promise<DictationContext>;
  private unsubscribers = new Set<() => void>();

  constructor(options: VoiceEngineClientOptions = {}) {
    this.env = options.env ?? process.env;
    this.paths = options.paths ?? getPaths(this.env);
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
    this.getContext = options.getContext ?? (() => activeWindowContext());
  }

  async start(options: StartOptions = {}): Promise<VoiceStartResult> {
    const body: Record<string, unknown> = {};
    if (options.raw !== undefined) body.raw = options.raw;
    if (options.print !== undefined) body.print = options.print;
    if (options.autoStop !== undefined) body.autoStop = options.autoStop;
    let context = options.context;
    if (context === undefined) {
      try {
        context = await this.getContext();
      } catch {
        context = {};
      }
    }
    body.context = context;
    const { startTimeoutMs } = this.voiceTimeouts();
    const result = await this.request<unknown>("POST", "/dictation/start", body, { timeoutMs: startTimeoutMs });
    if (!isRecord(result)) {
      throw new VoiceEngineError("Voice engine start response was invalid");
    }
    if (typeof result.id !== "string" || !result.id) {
      throw new VoiceEngineError("Voice engine start response had no id");
    }
    if (typeof result.state !== "string" || !result.state) {
      throw new VoiceEngineError("Voice engine start response had no state");
    }
    return { id: result.id, state: result.state };
  }

  async stopAndTranscribe(options: VoiceStopOptions = {}): Promise<VoiceStopResult> {
    const configured = this.voiceTimeouts();
    const stopTimeoutMs = options.timeoutMs ?? configured.stopTimeoutMs;
    const body: Record<string, unknown> = { timeoutMs: stopTimeoutMs };
    if (options.print !== undefined) body.print = options.print;
    try {
      return await this.withResponse(
        "/dictation/stop",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        { timeoutMs: stopTimeoutMs },
        async (response) => {
          const text = await response.text();
          let parsed: unknown = undefined;
          if (text) {
            try {
              parsed = JSON.parse(text) as unknown;
            } catch {
              return {
                status: "error",
                message: !response.ok
                  ? "Voice engine stop failed: HTTP " + String(response.status)
                  : "Voice engine returned an invalid stop response",
              };
            }
          }
          if (!response.ok) {
            return { status: "error", message: extractError(parsed, response.status).message };
          }
          if (!isRecord(parsed)) {
            return { status: "error", message: "Voice engine returned an invalid stop response" };
          }
          if (parsed.status === "no-speech") return { status: "no-speech" };
          if (parsed.status === "ok") {
            if (typeof parsed.transcript !== "string") {
              return { status: "error", message: "Voice engine stop response had no transcript" };
            }
            const result: {
              status: "ok";
              transcript: string;
              rawTranscript?: string;
              durationMs?: number;
              entryId?: number;
              processing?: unknown;
            } = { status: "ok", transcript: parsed.transcript };
            if (typeof parsed.rawTranscript === "string") result.rawTranscript = parsed.rawTranscript;
            if (typeof parsed.durationMs === "number") result.durationMs = parsed.durationMs;
            if (typeof parsed.entryId === "number") result.entryId = parsed.entryId;
            if (parsed.processing !== undefined) result.processing = parsed.processing;
            return result;
          }
          if (parsed.status === "error") {
            const message =
              typeof parsed.message === "string" && parsed.message.trim()
                ? parsed.message
                : extractError(parsed, response.status).message;
            return { status: "error", message };
          }
          return { status: "error", message: extractError(parsed, response.status).message };
        },
      );
    } catch (error) {
      return { status: "error", message: error instanceof Error ? error.message : String(error) };
    }
  }

  async cancel(): Promise<void> {
    try {
      await this.request<unknown>("POST", "/dictation/cancel", undefined, { timeoutMs: 5000 });
    } catch {
      // best effort
    }
  }

  subscribe(handler: (event: VoiceEvent) => void): () => void {
    const controller = new AbortController();
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      controller.abort();
    };
    this.unsubscribers.add(stop);
    const loop = async () => {
      let backoffMs = 200;
      while (!stopped) {
        try {
          await this.withResponse(
            "/events",
            { method: "GET", headers: { Accept: "text/event-stream" } },
            { signal: controller.signal },
            async (response) => {
              if (!response.ok) {
                try {
                  await response.text();
                } catch {
                  // ignore body read failure
                }
                throw new VoiceEngineError(
                  "Voice engine events request failed: HTTP " + String(response.status),
                  { status: response.status },
                );
              }
              backoffMs = 200;
              if (response.body) {
                await this.consumeEventStream(response.body, handler, () => stopped, controller.signal);
              }
            },
          );
        } catch {
          if (stopped) break;
        }
        if (stopped) break;
        await this.sleepUntilAborted(backoffMs, controller.signal);
        if (stopped) break;
        backoffMs = Math.min(backoffMs * 2, 5000);
      }
    };
    void loop();
    return () => {
      this.unsubscribers.delete(stop);
      stop();
    };
  }

  close(): void {
    const stops = Array.from(this.unsubscribers);
    this.unsubscribers.clear();
    for (const stop of stops) stop();
  }

  async health(): Promise<VoiceHealth> {
    return this.request<VoiceHealth>("GET", "/health", undefined, { timeoutMs: 5000 });
  }

  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    return this.withResponse(
      path,
      {
        method: method.toUpperCase(),
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      { timeoutMs: opts.timeoutMs ?? 30000, signal: opts.signal },
      (response) => this.parseJsonResponse<T>(response),
    );
  }

  async transcribeWav(
    wav: Uint8Array,
    opts: { model?: string; language?: string; timestamps?: string; process?: "global" } = {},
  ): Promise<{ transcript: string; processed?: string; durationMs?: number }> {
    const params = new URLSearchParams();
    if (opts.model !== undefined) params.set("model", opts.model);
    if (opts.language !== undefined) params.set("language", opts.language);
    if (opts.timestamps !== undefined) params.set("timestamps", opts.timestamps);
    if (opts.process !== undefined) params.set("process", opts.process);
    const query = params.toString();
    const path = "/transcriptions" + (query ? "?" + query : "");
    return this.withResponse(
      path,
      {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: wav as unknown as BodyInit,
      },
      { timeoutMs: 120000 },
      (response) =>
        this.parseJsonResponse<{ transcript: string; processed?: string; durationMs?: number }>(response),
    );
  }

  async processText(text: string, opts: { language?: string } = {}): Promise<string> {
    const body: Record<string, unknown> = { text };
    if (opts.language !== undefined) body.language = opts.language;
    const result = await this.request<unknown>("POST", "/processing?process=global", body, {
      timeoutMs: 30000,
    });
    if (!isRecord(result)) {
      throw new VoiceEngineError("Voice engine processing response was invalid");
    }
    if (result.error !== undefined) {
      const info = extractError(result, 200);
      throw new VoiceEngineError(info.message, { code: info.code });
    }
    if (typeof result.processed !== "string") {
      throw new VoiceEngineError("Voice engine processing response had no processed text");
    }
    return result.processed;
  }

  private voiceTimeouts(): { startTimeoutMs: number; stopTimeoutMs: number } {
    try {
      const configEnv: NodeJS.ProcessEnv = {
        ...this.env,
        OMARCHY_DIVE_CONFIG: this.env.OMARCHY_DIVE_CONFIG || this.paths.configPath,
      };
      const config = loadConfig(configEnv);
      return {
        startTimeoutMs: config.voice.startTimeoutMs,
        stopTimeoutMs: config.voice.stopTimeoutMs,
      };
    } catch {
      return { startTimeoutMs: 10000, stopTimeoutMs: 65000 };
    }
  }

  private readDiscovery(): DiscoveryInfo {
    const discoveryPath = this.paths.voiceDiscovery;
    let raw: string;
    try {
      raw = readFileSync(discoveryPath, "utf8");
    } catch {
      throw new VoiceUnavailableError(
        "Omarchy Dive voice service is not running (could not read " + discoveryPath + "). " + SYSTEMCTL_HINT,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      throw new VoiceUnavailableError(
        "Omarchy Dive voice service discovery file " + discoveryPath + " is invalid. " + SYSTEMCTL_HINT,
      );
    }
    if (!isRecord(parsed)) {
      throw new VoiceUnavailableError(
        "Omarchy Dive voice service discovery file " + discoveryPath + " is invalid. " + SYSTEMCTL_HINT,
      );
    }
    const port = parsed.port;
    const token = parsed.token;
    if (
      typeof port !== "number" ||
      !Number.isInteger(port) ||
      port <= 0 ||
      port > 65535 ||
      typeof token !== "string" ||
      !token
    ) {
      throw new VoiceUnavailableError(
        "Omarchy Dive voice service discovery file " + discoveryPath + " is invalid. " + SYSTEMCTL_HINT,
      );
    }
    return { url: "http://127.0.0.1:" + String(port), token };
  }

  private async withResponse<T>(
    path: string,
    init: RequestInit,
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
    consume: (response: Response) => Promise<T>,
  ): Promise<T> {
    const discovery = this.readDiscovery();
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + discovery.token);
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (opts.timeoutMs !== undefined && opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, opts.timeoutMs);
    }
    const external = opts.signal;
    const onAbort = () => controller.abort();
    if (external) {
      if (external.aborted) controller.abort();
      else external.addEventListener("abort", onAbort, { once: true });
    }
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (external) external.removeEventListener("abort", onAbort);
    };
    const mapError = (error: unknown): Error => {
      if (timedOut) return new VoiceEngineError("Voice engine request timed out", { code: "timeout" });
      if (external?.aborted) return abortError();
      if (error instanceof VoiceEngineError) return error;
      if (error instanceof Error) return error;
      return new Error(String(error));
    };
    let response: Response;
    try {
      response = await this.fetchFn(discovery.url + path, {
        ...init,
        headers,
        signal: controller.signal,
      });
    } catch (error) {
      cleanup();
      if (timedOut) throw new VoiceEngineError("Voice engine request timed out", { code: "timeout" });
      if (external?.aborted) throw abortError();
      if (error instanceof VoiceEngineError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new VoiceUnavailableError(
        "Omarchy Dive voice service is not reachable (" + message + "). " + SYSTEMCTL_HINT,
      );
    }
    try {
      return await consume(response);
    } catch (error) {
      throw mapError(error);
    } finally {
      cleanup();
    }
  }

  private async parseJsonResponse<T>(response: Response): Promise<T> {
    const text = await response.text();
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        // parsed stays undefined; handled below
      }
    }
    if (!response.ok) {
      const info = extractError(parsed !== undefined ? parsed : text, response.status);
      throw new VoiceEngineError(info.message, { status: response.status, code: info.code });
    }
    if (!text) return undefined as T;
    if (parsed === undefined) throw new VoiceEngineError("Voice engine returned invalid JSON");
    return parsed as T;
  }

  private async consumeEventStream(
    body: ReadableStream<Uint8Array>,
    handler: (event: VoiceEvent) => void,
    isStopped: () => boolean,
    signal?: AbortSignal,
  ): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let dataLines: string[] = [];
    let cancelRequested = false;
    const cancelReader = () => {
      if (cancelRequested) return;
      cancelRequested = true;
      void reader.cancel().catch(() => {});
    };
    const onAbort = () => cancelReader();
    if (signal) {
      if (signal.aborted) cancelReader();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    const dispatch = () => {
      if (dataLines.length === 0) return;
      const data = dataLines.join("\n");
      dataLines = [];
      const trimmed = data.trim();
      if (!trimmed || trimmed === "[DONE]") return;
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (isRecord(parsed) && typeof parsed.type === "string") {
          handler(parsed as VoiceEvent);
        }
      } catch {
        // ignore malformed event data
      }
    };
    const processLine = (rawLine: string) => {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line === "") {
        dispatch();
      } else if (line.startsWith(":")) {
        // keep-alive comment
      } else if (line.startsWith("data:")) {
        let value = line.slice(5);
        if (value.startsWith(" ")) value = value.slice(1);
        dataLines.push(value);
      }
    };
    try {
      while (!isStopped()) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        let newlineIndex = buffer.indexOf("\n");
        while (newlineIndex !== -1) {
          const line = buffer.slice(0, newlineIndex);
          buffer = buffer.slice(newlineIndex + 1);
          processLine(line);
          newlineIndex = buffer.indexOf("\n");
        }
      }
      if (buffer) {
        processLine(buffer);
        buffer = "";
      }
      dispatch();
    } catch (error) {
      if (!isStopped() && !signal?.aborted) throw error;
    } finally {
      if (signal) signal.removeEventListener("abort", onAbort);
      if (isStopped()) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors
        }
      }
      try {
        reader.releaseLock();
      } catch {
        // ignore release errors
      }
    }
  }

  private sleepUntilAborted(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      let timer: ReturnType<typeof setTimeout> | null = null;
      const onAbort = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        resolve();
      };
      timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
}
