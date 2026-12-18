import { describe, expect, test } from "bun:test";
import { defaultConfig, PROVIDER_DEFAULTS } from "../src/config";
import type { ProviderName } from "../src/config";
import type { RunCommand } from "../src/exec";
import { ProviderAuthError, inspectProviderCredentials, resolveProviderToken } from "../src/provider";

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
