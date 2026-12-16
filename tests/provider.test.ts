import { describe, expect, test } from "bun:test";
import { defaultConfig } from "../src/config";
import { ProviderAuthError, resolveProviderToken } from "../src/provider";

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
});
