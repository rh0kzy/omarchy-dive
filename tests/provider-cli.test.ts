import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../src/config";
import { listProviders, useProvider } from "../src/provider-cli";

describe("provider-cli", () => {
  test("useProvider preserves unrelated keys and resets provider defaults", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-provider-"));
    try {
      const file = join(dir, "dive.json");
      const before = {
        provider: "opencode",
        model: "old",
        apiBaseUrl: "https://old",
        maxSteps: 12,
        safety: { requireConfirmation: false },
      };
      writeFileSync(file, JSON.stringify(before));
      const cfg = await useProvider(file, "anthropic", "claude-test");
      expect(cfg.provider).toBe("anthropic");
      expect(cfg.model).toBe("claude-test");
      expect(cfg.apiBaseUrl).toBe("https://api.anthropic.com/v1");
      expect(cfg.maxSteps).toBe(12);
      const raw = JSON.parse(readFileSync(file, "utf8"));
      expect(raw.apiBaseUrl).toBeUndefined();
      expect(raw.apiKeyEnv).toBeUndefined();
      expect(raw.safety).toEqual({ requireConfirmation: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("useProvider creates parent directories and rejects unknown provider", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-provider-"));
    try {
      const file = join(dir, "omarchy", "dive.json");
      const cfg = await useProvider(file, "openai");
      expect(cfg.provider).toBe("openai");
      await expect(useProvider(file, "nope" as never)).rejects.toThrow("provider");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("listProviders reports availability and current provider", async () => {
    const statuses = await listProviders(
      {
        ...defaultConfig(),
        provider: "anthropic",
        apiBaseUrl: "https://api.anthropic.com/v1",
        apiKeyEnv: "ANTHROPIC_API_KEY",
        model: "claude-test",
      },
      {
        env: { ANTHROPIC_API_KEY: "ak" },
        run: async () => ({ code: 1, stdout: "", stderr: "", timedOut: false }),
        readFile: () => {
          throw new Error("ENOENT");
        },
      },
    );
    const anthropic = statuses.find((s) => s.provider === "anthropic")!;
    expect(anthropic).toMatchObject({ current: true, available: true, credentialSource: "config-env" });
    const openrouter = statuses.find((s) => s.provider === "openrouter")!;
    expect(openrouter).toMatchObject({ current: false, available: false });
    const ollama = statuses.find((s) => s.provider === "ollama")!;
    expect(ollama.available).toBe(true);
    const opencode = statuses.find((s) => s.provider === "opencode")!;
    expect(opencode.available).toBe(false);
  });
});
