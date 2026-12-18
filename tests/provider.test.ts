import { describe, expect, test } from "bun:test";
import { defaultConfig, PROVIDER_DEFAULTS } from "../src/config";
import type { ProviderName } from "../src/config";
import type { RunCommand } from "../src/exec";
import { ProviderAuthError, checkProvider, inspectProviderCredentials, isLocalApiBaseUrl, resolveProviderToken } from "../src/provider";

function failRun(): RunCommand {
  return async () => ({ code: 1, stdout: "", stderr: "", timedOut: false });
}

function cfgFor(provider: ProviderName, model = "test-model") {
  return {
    ...defaultConfig(),
    provider,
    apiBaseUrl: PROVIDER_DEFAULTS[provider].apiBaseUrl,
    apiKeyEnv: PROVIDER_DEFAULTS[provider].apiKeyEnv,
    model,
  };
}

describe("provider tokens", () => {
  test("opencode uses OPENCODE_API_KEY environment variable", async () => {
    const token = await resolveProviderToken(defaultConfig(), { env: { OPENCODE_API_KEY: "  oc-key  " } });
    expect(token).toBe("oc-key");
  });

  test("openai-compatible reads configured env var and fails clearly when missing", async () => {
    const cfg = { ...defaultConfig(), provider: "openai-compatible" as const, apiBaseUrl: "http://127.0.0.1:1234/v1", model: "local", apiKeyEnv: "LOCAL_KEY" };
    expect(await resolveProviderToken(cfg, { env: { LOCAL_KEY: "k" } })).toBe("k");
    await expect(resolveProviderToken(cfg, { env: {} })).rejects.toBeInstanceOf(ProviderAuthError);
  });

  test("ollama defaults to no key and supports optional key env", async () => {
    const cfg = { ...defaultConfig(), provider: "ollama" as const, apiBaseUrl: "http://127.0.0.1:11434/v1", model: "qwen", apiKeyEnv: "" };
    expect(await resolveProviderToken(cfg, { env: {} })).toBeNull();
    const keyed = { ...cfg, apiKeyEnv: "OLLAMA_API_KEY" };
    expect(await resolveProviderToken(keyed, { env: { OLLAMA_API_KEY: "secret" } })).toBe("secret");
  });

  test("anthropic resolves from config env var first", async () => {
    const cfg = cfgFor("anthropic", "claude-test");
    expect(
      await resolveProviderToken(cfg, { env: { ANTHROPIC_API_KEY: "  ak  " }, run: failRun() }),
    ).toBe("ak");
  });

  test("openrouter falls back to Omarchy keyring then agents file", async () => {
    const cfg = cfgFor("openrouter", "x");
    const seen: string[][] = [];
    const run: RunCommand = async (cmd, args) => {
      seen.push([cmd, ...args]);
      if (cmd === "secret-tool") return { code: 0, stdout: "or-key\n", stderr: "", timedOut: false };
      return { code: 1, stdout: "", stderr: "", timedOut: false };
    };
    expect(await resolveProviderToken(cfg, { env: {}, run })).toBe("or-key");
    expect(seen[0]).toEqual(["secret-tool", "lookup", "service", "omarchy-voice", "provider", "openrouter"]);

    const fromFile = await resolveProviderToken(cfg, {
      env: { HOME: "/home/u" },
      run: failRun(),
      readFile: (path) => {
        if (path === "/home/u/.config/omarchy/agents/openrouter.json") return JSON.stringify({ apiKey: "file-key" });
        throw new Error("ENOENT " + path);
      },
    });
    expect(fromFile).toBe("file-key");
  });

  test("google reads GEMINI_API_KEY alias and OpenCode auth integration", async () => {
    const cfg = cfgFor("google", "gemini-2.5-pro");
    expect(await resolveProviderToken(cfg, { env: { GOOGLE_API_KEY: "gk" }, run: failRun() })).toBe("gk");
    const run: RunCommand = async (cmd, args) => {
      if (cmd === "opencode" && args[0] === "auth" && args[1] === "export") {
        return {
          code: 0,
          stdout: JSON.stringify([
            { integrationID: "google", active: true, value: { access: "oc-google", expires: 0 } },
          ]),
          stderr: "",
          timedOut: false,
        };
      }
      return { code: 1, stdout: "", stderr: "", timedOut: false };
    };
    const inspection = await inspectProviderCredentials(cfg, {
      env: {},
      run,
      readFile: () => {
        throw new Error("no");
      },
    });
    expect(inspection).toMatchObject({ token: "oc-google", source: "opencode-auth", required: true });
  });

  test("missing required key throws ProviderAuthError without leaking other secrets", async () => {
    const cfg = cfgFor("anthropic", "claude-test");
    let message = "";
    try {
      await resolveProviderToken(cfg, {
        env: { UNRELATED: "supersecret" },
        run: async () => ({ code: 1, stdout: "", stderr: "secret-in-stderr", timedOut: false }),
        readFile: () => {
          throw new Error("nope");
        },
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("anthropic");
    expect(message).not.toContain("supersecret");
    expect(message).not.toContain("secret-in-stderr");
  });
});

describe("checkProvider", () => {
  test("openai-compatible sends bearer token and reports listed model", async () => {
    let seenHeaders: Record<string, string> = {};
    let seenUrl = "";
    const cfg = cfgFor("openai", "gpt-test");
    const result = await checkProvider(cfg, {
      env: { OPENAI_API_KEY: "ok-key" },
      run: failRun(),
      readFile: () => {
        throw new Error("no");
      },
      fetchImpl: (async (url: string, init: RequestInit) => {
        seenUrl = String(url);
        seenHeaders = init.headers as Record<string, string>;
        return new Response(JSON.stringify({ data: [{ id: "gpt-test", name: "GPT Test" }] }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(seenUrl).toBe("https://api.openai.com/v1/models");
    expect(seenHeaders.Authorization).toBe("Bearer ok-key");
    expect(result).toEqual({ ok: true, detail: "provider=openai, model=gpt-test (GPT Test)" });
  });

  test("anthropic sends x-api-key and anthropic-version and accepts display_name", async () => {
    let seenHeaders: Record<string, string> = {};
    const cfg = cfgFor("anthropic", "claude-test");
    const result = await checkProvider(cfg, {
      env: { ANTHROPIC_API_KEY: "ak" },
      run: failRun(),
      readFile: () => {
        throw new Error("no");
      },
      fetchImpl: (async (_url: string, init: RequestInit) => {
        seenHeaders = init.headers as Record<string, string>;
        return new Response(JSON.stringify({ data: [{ id: "claude-test", display_name: "Claude Test" }] }), {
          status: 200,
        });
      }) as unknown as typeof fetch,
    });
    expect(seenHeaders["x-api-key"]).toBe("ak");
    expect(seenHeaders["anthropic-version"]).toBe("2023-06-01");
    expect(seenHeaders.Authorization).toBeUndefined();
    expect(result).toEqual({ ok: true, detail: "provider=anthropic, model=claude-test (Claude Test)" });
  });

  test("HTTP errors do not leak the token", async () => {
    const cfg = cfgFor("anthropic", "claude-test");
    const result = await checkProvider(cfg, {
      env: { ANTHROPIC_API_KEY: "very-secret-key" },
      run: failRun(),
      readFile: () => {
        throw new Error("no");
      },
      fetchImpl: (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("HTTP 401");
    expect(result.detail).not.toContain("very-secret-key");
  });
});

describe("review fixes", () => {
  test("ollama reads OLLAMA_API_KEY and Omarchy agents file even with empty apiKeyEnv", async () => {
    const cfg = cfgFor("ollama", "cloud-model");
    expect(await resolveProviderToken(cfg, { env: { OLLAMA_API_KEY: "ok" }, run: failRun() })).toBe("ok");
    const fromFile = await resolveProviderToken(cfg, {
      env: { HOME: "/home/u" },
      run: failRun(),
      readFile: (path) => {
        if (path === "/home/u/.config/omarchy/agents/ollama.json") return JSON.stringify({ apiKey: "file-oll" });
        throw new Error("ENOENT");
      },
    });
    expect(fromFile).toBe("file-oll");
    expect(
      await resolveProviderToken(cfg, { env: {}, run: failRun(), readFile: () => { throw new Error("ENOENT"); } }),
    ).toBeNull();
  });

  test("openai-compatible custom apiKeyEnv does not fall back to OPENAI_API_KEY", async () => {
    const cfg = {
      ...defaultConfig(),
      provider: "openai-compatible" as const,
      apiBaseUrl: "http://127.0.0.1:1234/v1",
      model: "local",
      apiKeyEnv: "LOCAL_KEY",
    };
    await expect(
      resolveProviderToken(cfg, {
        env: { OPENAI_API_KEY: "openai-secret" },
        run: failRun(),
        readFile: () => { throw new Error("ENOENT"); },
      }),
    ).rejects.toBeInstanceOf(ProviderAuthError);
  });
});

test("isLocalApiBaseUrl detects local hosts only", () => {
  expect(isLocalApiBaseUrl("http://127.0.0.1:1234/v1")).toBe(true);
  expect(isLocalApiBaseUrl("http://localhost:11434/v1")).toBe(true);
  expect(isLocalApiBaseUrl("http://[::1]:8080/v1")).toBe(true);
  expect(isLocalApiBaseUrl("https://api.openai.com/v1")).toBe(false);
  expect(isLocalApiBaseUrl("not a url")).toBe(false);
});
