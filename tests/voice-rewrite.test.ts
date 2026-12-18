import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type ChatCallOptions, type ChatResult, type chatCompletion } from "../src/chat";
import { type Config, defaultConfig, PROVIDER_DEFAULTS } from "../src/config";
import { startRewriteCallback } from "../src/voice-rewrite";
import type { RewriteCallback, StartRewriteCallbackOptions } from "../src/voice-rewrite";

const tempDirs: string[] = [];
const openCallbacks: RewriteCallback[] = [];

afterEach(async () => {
  for (const callback of openCallbacks.splice(0)) {
    try {
      await callback.close();
    } catch {
      // ignore cleanup errors
    }
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-rewrite-"));
  tempDirs.push(dir);
  return dir;
}

function stubChat(content: string, onCall?: (opts: ChatCallOptions) => void): typeof chatCompletion {
  return (async (opts: ChatCallOptions): Promise<ChatResult> => {
    onCall?.(opts);
    return {
      content,
      toolCalls: [],
      finishReason: "stop",
      assistantMessage: { role: "assistant", content },
    };
  }) as unknown as typeof chatCompletion;
}

async function startCallback(
  overrides: Partial<StartRewriteCallbackOptions> = {},
): Promise<{ callback: RewriteCallback; discoveryPath: string }> {
  const discoveryPath = overrides.discoveryPath ?? join(tempDir(), "run", "rewrite.json");
  const callback = await startRewriteCallback({
    config: () => defaultConfig(),
    env: { HOME: "/home/test" } as NodeJS.ProcessEnv,
    discoveryPath,
    resolveToken: async () => "resolved-token",
    chat: stubChat("Rewritten."),
    ...overrides,
  });
  openCallbacks.push(callback);
  return { callback, discoveryPath };
}

function rewriteRequest(
  callback: RewriteCallback,
  body: unknown,
  options: { auth?: string | null; rawBody?: string } = {},
): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.auth !== null) {
    headers.authorization = options.auth ?? "Bearer " + callback.token;
  }
  return new Request("http://127.0.0.1/rewrite", {
    method: "POST",
    headers,
    body: options.rawBody ?? JSON.stringify(body),
  });
}

describe("rewrite callback", () => {
  test("handle rejects missing or wrong bearer token with 401", async () => {
    let chats = 0;
    const { callback } = await startCallback({
      chat: stubChat("unexpected", () => {
        chats += 1;
      }),
    });
    const missing = await callback.handle(
      rewriteRequest(callback, { prompt: "hi", deadlineMs: 1000 }, { auth: null }),
    );
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({ error: expect.any(String) });
    const wrong = await callback.handle(
      rewriteRequest(callback, { prompt: "hi", deadlineMs: 1000 }, { auth: "Bearer wrong" }),
    );
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toMatchObject({ error: expect.any(String) });
    expect(chats).toBe(0);
  });

  test("handle rejects malformed, invalid and oversize bodies with 400", async () => {
    let chats = 0;
    const { callback } = await startCallback({
      chat: stubChat("unexpected", () => {
        chats += 1;
      }),
    });
    const malformed = await callback.handle(rewriteRequest(callback, null, { rawBody: "{not json" }));
    expect(malformed.status).toBe(400);
    const missing = await callback.handle(rewriteRequest(callback, {}));
    expect(missing.status).toBe(400);
    const badDeadline = await callback.handle(rewriteRequest(callback, { prompt: "hi", deadlineMs: 0 }));
    expect(badDeadline.status).toBe(400);
    const oversizeBody = JSON.stringify({ prompt: "x".repeat(70 * 1024), deadlineMs: 1000 });
    const oversize = await callback.handle(rewriteRequest(callback, null, { rawBody: oversizeBody }));
    expect(oversize.status).toBe(400);
    expect(chats).toBe(0);
  });

  test("handle calls chat with prompt, resolved token and configured provider", async () => {
    let seenChat: ChatCallOptions | null = null;
    let seenTokenConfig: Config | null = null;
    let seenTokenEnv: NodeJS.ProcessEnv | undefined;
    const env = { HOME: "/home/test", OPENCODE_API_KEY: "test-key" } as NodeJS.ProcessEnv;
    const { callback } = await startCallback({
      config: () => defaultConfig(),
      env,
      resolveToken: async (config, options) => {
        seenTokenConfig = config;
        seenTokenEnv = options?.env;
        return "resolved-token";
      },
      chat: stubChat("  Rewritten text.  ", (opts) => {
        seenChat = opts;
      }),
    });
    const response = await callback.handle(
      rewriteRequest(callback, { prompt: "make it short", deadlineMs: 5000 }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "Rewritten text." });
    expect(seenTokenConfig?.provider).toBe("opencode");
    expect(seenTokenConfig?.model).toBe(defaultConfig().model);
    expect(seenTokenEnv).toBe(env);
    expect(seenChat).not.toBeNull();
    expect(seenChat!.config.provider).toBe("opencode");
    expect(seenChat!.config.model).toBe(defaultConfig().model);
    expect(seenChat!.token).toBe("resolved-token");
    expect(seenChat!.messages).toEqual([{ role: "user", content: "make it short" }]);
    expect(seenChat!.tools).toEqual([]);
    expect(seenChat!.maxTokens).toBe(2048);
    expect(seenChat!.sessionId.startsWith("omarchy-dive-rewrite-")).toBe(true);
    expect(seenChat!.signal).toBeInstanceOf(AbortSignal);
    expect(seenChat!.signal!.aborted).toBe(false);
  });

  test("handle maps provider/model override to provider defaults and falls back for unknown prefixes", async () => {
    let seenChat: ChatCallOptions | null = null;
    let seenResolve: Config | null = null;
    const { callback } = await startCallback({
      config: () => defaultConfig(),
      resolveToken: async (config) => {
        seenResolve = config;
        return "override-token";
      },
      chat: stubChat("ok", (opts) => {
        seenChat = opts;
      }),
    });
    const overridden = await callback.handle(
      rewriteRequest(callback, { prompt: "hi", model: "openai/gpt-4o-mini", deadlineMs: 5000 }),
    );
    expect(overridden.status).toBe(200);
    expect(seenChat!.config.provider).toBe("openai");
    expect(seenChat!.config.model).toBe("gpt-4o-mini");
    expect(seenChat!.config.apiBaseUrl).toBe(PROVIDER_DEFAULTS.openai.apiBaseUrl);
    expect(seenChat!.config.apiKeyEnv).toBe(PROVIDER_DEFAULTS.openai.apiKeyEnv);
    expect(seenResolve!.provider).toBe("openai");
    expect(seenResolve!.model).toBe("gpt-4o-mini");

    const unknownPrefix = await callback.handle(
      rewriteRequest(callback, { prompt: "hi", model: "custom/not-a-provider", deadlineMs: 5000 }),
    );
    expect(unknownPrefix.status).toBe(200);
    expect(seenChat!.config.provider).toBe("opencode");
    expect(seenChat!.config.model).toBe(defaultConfig().model);
  });

  test("handle returns 500 error for empty chat output", async () => {
    const { callback } = await startCallback({ chat: stubChat("   \n") });
    const response = await callback.handle(
      rewriteRequest(callback, { prompt: "hi", deadlineMs: 1000 }),
    );
    expect(response.status).toBe(500);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toBeTruthy();
    expect(body.error?.toLowerCase()).toContain("empty");
  });

  test("handle returns 500 error on token or chat failures", async () => {
    const failingToken = await startCallback({
      resolveToken: async () => {
        throw new Error("no token available");
      },
    });
    const tokenResponse = await failingToken.callback.handle(
      rewriteRequest(failingToken.callback, { prompt: "hi", deadlineMs: 1000 }),
    );
    expect(tokenResponse.status).toBe(500);
    expect(((await tokenResponse.json()) as { error?: string }).error).toContain("no token available");

    const failingChat = await startCallback({
      chat: (async () => {
        throw new Error("model down");
      }) as unknown as typeof chatCompletion,
    });
    const chatResponse = await failingChat.callback.handle(
      rewriteRequest(failingChat.callback, { prompt: "hi", deadlineMs: 1000 }),
    );
    expect(chatResponse.status).toBe(500);
    expect(((await chatResponse.json()) as { error?: string }).error).toContain("model down");
  });

  test("handle aborts chat by deadline and returns 500 error", async () => {
    const abortedBySignal = await startCallback({
      chat: ((options: ChatCallOptions) =>
        new Promise<ChatResult>((_resolve, reject) => {
          options.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        })) as unknown as typeof chatCompletion,
    });
    const signalResponse = await abortedBySignal.callback.handle(
      rewriteRequest(abortedBySignal.callback, { prompt: "hi", deadlineMs: 20 }),
    );
    expect(signalResponse.status).toBe(500);
    expect(((await signalResponse.json()) as { error?: string }).error).toBeTruthy();

    const hungChat = await startCallback({
      chat: (() => new Promise<ChatResult>(() => {})) as unknown as typeof chatCompletion,
    });
    const started = Date.now();
    const hungResponse = await hungChat.callback.handle(
      rewriteRequest(hungChat.callback, { prompt: "hi", deadlineMs: 15 }),
    );
    expect(hungResponse.status).toBe(500);
    const body = (await hungResponse.json()) as { error?: string };
    expect(body.error?.toLowerCase()).toContain("timed out");
    expect(Date.now() - started).toBeLessThan(500);
  });

  test("startRewriteCallback writes discovery 0600, serves requests and removes discovery on close", async () => {
    const dir = tempDir();
    const discoveryPath = join(dir, "run", "rewrite.json");
    mkdirSync(dirname(discoveryPath), { recursive: true });
    writeFileSync(discoveryPath, "stale");
    chmodSync(discoveryPath, 0o644);
    const { callback } = await startCallback({
      discoveryPath,
      chat: stubChat("  Live text.  "),
    });
    expect(existsSync(discoveryPath)).toBe(true);
    expect(statSync(discoveryPath).mode & 0o777).toBe(0o600);
    const parsed = JSON.parse(readFileSync(discoveryPath, "utf8")) as { url?: string; token?: string };
    expect(parsed).toEqual({ url: callback.url, token: callback.token });
    expect(callback.url.startsWith("http://127.0.0.1:")).toBe(true);

    const live = await fetch(callback.url + "/rewrite", {
      method: "POST",
      headers: {
        authorization: "Bearer " + callback.token,
        "content-type": "application/json",
      },
      body: JSON.stringify({ prompt: "hey", deadlineMs: 2000 }),
    });
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ text: "Live text." });
    const unauthorized = await fetch(callback.url + "/rewrite", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "hey", deadlineMs: 2000 }),
    });
    expect(unauthorized.status).toBe(401);
    await unauthorized.text();

    await callback.close();
    expect(existsSync(discoveryPath)).toBe(false);
    await callback.close();
  });
});
