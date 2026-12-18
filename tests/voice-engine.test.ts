import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPaths } from "../src/config";
import {
  VoiceEngineClient,
  VoiceEngineError,
  VoiceUnavailableError,
} from "../src/voice-engine";
import type { DictationContext, StartOptions, VoiceEvent, VoiceHealth, VoiceStopResult } from "../src/voice-engine";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    try {
      cleanup();
    } catch {
      // ignore cleanup errors
    }
  }
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await sleep(10);
  }
  throw new Error("timed out waiting for condition");
}

interface RecordedRequest {
  method: string;
  url: string;
  pathname: string;
  headers: Record<string, string>;
  body: string;
}

interface HarnessOptions {
  config?: unknown;
  getContext?: () => Promise<DictationContext>;
  discovery?: unknown;
  writeDiscovery?: boolean;
}

function createHarness(
  handler: (request: Request, recorded: RecordedRequest) => Response | Promise<Response>,
  options: HarnessOptions = {},
) {
  const requests: RecordedRequest[] = [];
  let port = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const body = await request.clone().text();
      const headers: Record<string, string> = {};
      request.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      const recorded: RecordedRequest = {
        method: request.method,
        url: request.url,
        pathname: url.pathname,
        headers,
        body,
      };
      requests.push(recorded);
      return handler(request, recorded);
    },
  });
  port = server.port;
  cleanups.push(() => server.stop(true));

  const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-voice-engine-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const runtimeDir = join(dir, "run");
  mkdirSync(runtimeDir, { recursive: true });
  const discoveryPath = join(runtimeDir, "voice.json");
  if (options.writeDiscovery !== false) {
    writeFileSync(discoveryPath, JSON.stringify(options.discovery ?? { port, token: "secret-token", apiVersion: "1" }), {
      mode: 0o600,
    });
  }
  const configPath = join(dir, "dive.json");
  if (options.config !== undefined) {
    writeFileSync(configPath, JSON.stringify(options.config));
  }
  const env: NodeJS.ProcessEnv = {
    HOME: "/home/test",
    OMARCHY_DIVE_CONFIG: configPath,
    OMARCHY_DIVE_RUNTIME_DIR: runtimeDir,
  };
  const paths = getPaths(env);
  const client = new VoiceEngineClient({
    env,
    paths,
    getContext: options.getContext ?? (async () => ({})),
  });
  return { client, requests, dir, runtimeDir, discoveryPath, configPath, env, paths, port };
}

describe("VoiceEngineClient", () => {
  test("start posts expected path, headers and body", async () => {
    const harness = createHarness(() => jsonResponse({ id: "d1", state: "listening" }));
    const options: StartOptions = {
      raw: false,
      print: true,
      autoStop: { enabled: true, silenceMs: 1400, speechRmsThreshold: 700, silenceRmsThreshold: 450 },
      context: { application: "kitty", windowTitle: "zsh", source: "dictation" },
    };
    await harness.client.start(options);
    expect(harness.requests.length).toBe(1);
    const request = harness.requests[0];
    expect(request.method).toBe("POST");
    expect(request.pathname).toBe("/dictation/start");
    expect(request.headers.authorization).toBe("Bearer secret-token");
    expect(request.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(request.body)).toEqual(options);
  });

  test("start resolves default context from getContext when options omit it", async () => {
    const harness = createHarness(() => jsonResponse({ id: "d1", state: "listening" }), {
      getContext: async () => ({ application: "firefox", windowTitle: "docs" }),
    });
    await harness.client.start({ raw: true, print: false });
    expect(JSON.parse(harness.requests[0].body)).toEqual({
      raw: true,
      print: false,
      context: { application: "firefox", windowTitle: "docs" },
    });
  });

  test("stopAndTranscribe maps ok, no-speech, error and HTTP failure results", async () => {
    let mode: "ok" | "no-speech" | "error" | "http-error" = "ok";
    const harness = createHarness((_request, recorded) => {
      if (recorded.pathname !== "/dictation/stop") return jsonResponse({}, 404);
      if (mode === "ok") {
        return jsonResponse({
          status: "ok",
          transcript: "Hello.",
          rawTranscript: "hello",
          durationMs: 1234,
          entryId: 7,
          processing: { cleanup: "ok" },
        });
      }
      if (mode === "no-speech") return jsonResponse({ status: "no-speech" });
      if (mode === "error") return jsonResponse({ status: "error", message: "microphone failed" });
      return jsonResponse({ error: { code: "dictation-error", message: "boom" } }, 500);
    });
    const expected: VoiceStopResult = {
      status: "ok",
      transcript: "Hello.",
      rawTranscript: "hello",
      durationMs: 1234,
      entryId: 7,
      processing: { cleanup: "ok" },
    };
    expect(await harness.client.stopAndTranscribe()).toEqual(expected);
    const stopRequest = harness.requests[0];
    expect(stopRequest.method).toBe("POST");
    expect(stopRequest.pathname).toBe("/dictation/stop");
    expect(stopRequest.headers.authorization).toBe("Bearer secret-token");
    expect(JSON.parse(stopRequest.body)).toEqual({ timeoutMs: 65000 });

    mode = "no-speech";
    expect(await harness.client.stopAndTranscribe()).toEqual({ status: "no-speech" });
    mode = "error";
    expect(await harness.client.stopAndTranscribe()).toEqual({ status: "error", message: "microphone failed" });
    mode = "http-error";
    const httpError = await harness.client.stopAndTranscribe();
    expect(httpError.status).toBe("error");
    if (httpError.status === "error") expect(httpError.message).toContain("boom");
  });

  test("stopAndTranscribe maps timeout to an error result", async () => {
    const harness = createHarness(
      async () => {
        await sleep(150);
        return jsonResponse({ status: "error", message: "late" });
      },
      { config: { voice: { stopTimeoutMs: 30 } } },
    );
    const result = await harness.client.stopAndTranscribe();
    expect(result.status).toBe("error");
    if (result.status === "error") expect(result.message.toLowerCase()).toContain("timed out");
  });

  test("timeout covers stalled response bodies after headers for stop and request", async () => {
    const harness = createHarness(
      () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("{\"status\":\"ok\""));
          },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "application/json" } });
      },
      { config: { voice: { stopTimeoutMs: 30 } } },
    );
    const stopResult = await harness.client.stopAndTranscribe();
    expect(stopResult.status).toBe("error");
    if (stopResult.status === "error") expect(stopResult.message.toLowerCase()).toContain("timed out");

    let requestError: unknown = null;
    try {
      await harness.client.request("GET", "/stalled", undefined, { timeoutMs: 30 });
    } catch (error) {
      requestError = error;
    }
    expect(requestError).toBeInstanceOf(VoiceEngineError);
    expect((requestError as VoiceEngineError).code).toBe("timeout");
    if (requestError instanceof Error) expect(requestError.message.toLowerCase()).toContain("timed out");
  }, 1000);

  test("cancel posts /dictation/cancel and is best-effort", async () => {
    const harness = createHarness((_request, recorded) => {
      if (recorded.pathname === "/dictation/cancel") return jsonResponse({ ok: true });
      return jsonResponse({}, 404);
    });
    await harness.client.cancel();
    expect(harness.requests.length).toBe(1);
    expect(harness.requests[0].method).toBe("POST");
    expect(harness.requests[0].pathname).toBe("/dictation/cancel");
    expect(harness.requests[0].headers.authorization).toBe("Bearer secret-token");

    const closed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => jsonResponse({}) });
    const closedPort = closed.port;
    closed.stop(true);
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-voice-closed-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const runtimeDir = join(dir, "run");
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(join(runtimeDir, "voice.json"), JSON.stringify({ port: closedPort, token: "t", apiVersion: "1" }), {
      mode: 0o600,
    });
    const env: NodeJS.ProcessEnv = { HOME: "/home/test", OMARCHY_DIVE_RUNTIME_DIR: runtimeDir };
    const client = new VoiceEngineClient({ env, paths: getPaths(env), getContext: async () => ({}) });
    await expect(client.cancel()).resolves.toBeUndefined();
  });

  test("maps HTTP 401 errors to VoiceEngineError with status and code", async () => {
    const harness = createHarness(() =>
      jsonResponse({ error: { code: "unauthorized", message: "invalid token" } }, 401),
    );
    let error: unknown = null;
    try {
      await harness.client.start();
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(VoiceEngineError);
    const engineError = error as VoiceEngineError;
    expect(engineError.status).toBe(401);
    expect(engineError.code).toBe("unauthorized");
    expect(engineError.message).toContain("invalid token");
  });

  test("maps missing discovery and connection failures to VoiceUnavailableError with systemctl hint", async () => {
    const missing = createHarness(() => jsonResponse({}), { writeDiscovery: false });
    let missingError: unknown = null;
    try {
      await missing.client.start();
    } catch (caught) {
      missingError = caught;
    }
    expect(missingError).toBeInstanceOf(VoiceUnavailableError);
    expect((missingError as Error).message).toContain("omarchy-dive-voice.service");

    const closed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => jsonResponse({}) });
    const closedPort = closed.port;
    closed.stop(true);
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-voice-unreachable-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const runtimeDir = join(dir, "run");
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(join(runtimeDir, "voice.json"), JSON.stringify({ port: closedPort, token: "t", apiVersion: "1" }), {
      mode: 0o600,
    });
    const env: NodeJS.ProcessEnv = { HOME: "/home/test", OMARCHY_DIVE_RUNTIME_DIR: runtimeDir };
    const client = new VoiceEngineClient({ env, paths: getPaths(env), getContext: async () => ({}) });
    let connectionError: unknown = null;
    try {
      await client.start();
    } catch (caught) {
      connectionError = caught;
    }
    expect(connectionError).toBeInstanceOf(VoiceUnavailableError);
    expect((connectionError as Error).message).toContain("omarchy-dive-voice.service");
  });

  test("SSE subscribe parses multiple events, sends auth header and stops on unsubscribe", async () => {
    let requests = 0;
    let seenAuth = "";
    const harness = createHarness((request) => {
      requests += 1;
      seenAuth = request.headers.get("authorization") ?? "";
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode(": keep-alive\n\n"));
          controller.enqueue(
            encoder.encode("data: " + JSON.stringify({ type: "speech-start", id: "d1" }) + "\n\n"),
          );
          controller.enqueue(encoder.encode("data: " + JSON.stringify({ type: "partial", stable: "hi", tentative: "" }) + "\n\n"));
          controller.enqueue(
            encoder.encode(
              "data: " + JSON.stringify({ type: "silence", id: "d1" }) + "\n\n" +
                "data: " + JSON.stringify({ type: "level", rmsDb: -20, peakDb: -10 }) + "\n\n",
            ),
          );
          controller.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    });
    const events: VoiceEvent[] = [];
    const unsubscribe = harness.client.subscribe((event) => {
      events.push(event);
    });
    await waitFor(() => events.length === 4);
    expect(seenAuth).toBe("Bearer secret-token");
    expect(events).toEqual([
      { type: "speech-start", id: "d1" },
      { type: "partial", stable: "hi", tentative: "" },
      { type: "silence", id: "d1" },
      { type: "level", rmsDb: -20, peakDb: -10 },
    ]);
    unsubscribe();
    await sleep(300);
    expect(requests).toBe(1);
  });

  test("SSE unsubscribe aborts a never-closing stream and stops reading", async () => {
    let requests = 0;
    let requestAborted = false;
    let streamCancelled = false;
    const harness = createHarness((request) => {
      requests += 1;
      request.signal.addEventListener("abort", () => {
        requestAborted = true;
      });
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(
            encoder.encode("data: " + JSON.stringify({ type: "state", state: "listening" }) + "\n\n"),
          );
        },
        cancel() {
          streamCancelled = true;
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    });
    const events: VoiceEvent[] = [];
    const unsubscribe = harness.client.subscribe((event) => {
      events.push(event);
    });
    await waitFor(() => events.length === 1);
    unsubscribe();
    await waitFor(() => requestAborted && streamCancelled, 1000);
    expect(requestAborted).toBe(true);
    expect(streamCancelled).toBe(true);
    await sleep(250);
    expect(requests).toBe(1);
    expect(events.length).toBe(1);
  }, 2000);

  test("SSE subscribe reconnects until unsubscribed", async () => {
    let requests = 0;
    const harness = createHarness(() => {
      requests += 1;
      const call = requests;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(
            encoder.encode(
              "data: " +
                JSON.stringify(call === 1 ? { type: "state", state: "listening" } : { type: "silence", id: "d2" }) +
                "\n\n",
            ),
          );
          controller.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    });
    const events: VoiceEvent[] = [];
    const unsubscribe = harness.client.subscribe((event) => {
      events.push(event);
    });
    await waitFor(() => events.length >= 2);
    expect(requests).toBeGreaterThanOrEqual(2);
    expect(events[0]).toEqual({ type: "state", state: "listening" });
    expect(events[1]).toEqual({ type: "silence", id: "d2" });
    unsubscribe();
  });

  test("processText and transcribeWav pass query and body", async () => {
    const wav = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
    let transcriptionBody: Uint8Array | null = null;
    const harness = createHarness(async (request, recorded) => {
      const url = new URL(request.url);
      if (recorded.pathname === "/processing") {
        return jsonResponse({ text: "Hello.", processed: "Hello." });
      }
      if (recorded.pathname === "/transcriptions") {
        transcriptionBody = new Uint8Array(await request.arrayBuffer());
        return jsonResponse({ transcript: "hello", processed: "Hello.", durationMs: 42 });
      }
      return jsonResponse({}, 404);
    });
    const processed = await harness.client.processText("hi", { language: "en" });
    expect(processed).toBe("Hello.");
    const processing = harness.requests[0];
    expect(processing.method).toBe("POST");
    expect(processing.pathname).toBe("/processing");
    expect(new URL(processing.url).searchParams.get("process")).toBe("global");
    expect(processing.headers.authorization).toBe("Bearer secret-token");
    expect(JSON.parse(processing.body)).toEqual({ text: "hi", language: "en" });

    const wavBody = wav.slice();
    const result = await harness.client.transcribeWav(wavBody, {
      model: "parakeet_unified_en",
      language: "en",
      timestamps: "word",
      process: "global",
    });
    expect(result).toEqual({ transcript: "hello", processed: "Hello.", durationMs: 42 });
    const transcription = harness.requests[1];
    expect(transcription.method).toBe("POST");
    expect(transcription.pathname).toBe("/transcriptions");
    const query = new URL(transcription.url).searchParams;
    expect(query.get("model")).toBe("parakeet_unified_en");
    expect(query.get("language")).toBe("en");
    expect(query.get("timestamps")).toBe("word");
    expect(query.get("process")).toBe("global");
    expect(transcription.headers["content-type"]).toBe("audio/wav");
    expect(transcription.headers.authorization).toBe("Bearer secret-token");
    expect(Array.from(transcriptionBody ?? [])).toEqual(Array.from(wav));
  });

  test("health GETs /health with auth", async () => {
    const health: VoiceHealth = {
      status: "ok",
      version: "0.1.0",
      model: { id: "parakeet_unified_en", name: "Parakeet Unified English", ready: true },
      audio: { available: true, microphone: "default" },
      dictation: { state: "idle" },
      cleanup: { installed: true, ready: true, downloading: false },
    };
    const harness = createHarness(() => jsonResponse(health));
    expect(await harness.client.health()).toEqual(health);
    expect(harness.requests[0].method).toBe("GET");
    expect(harness.requests[0].pathname).toBe("/health");
    expect(harness.requests[0].headers.authorization).toBe("Bearer secret-token");
  });
});
