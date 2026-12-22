import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ConfigError, defaultConfig, getPaths, loadConfig } from "../src/config";
import {
  SETTING_KEYS,
  formatSettingsList,
  getSetting,
  listSettings,
  runSettingsInteractive,
  setSetting,
  settingsFromConfig,
} from "../src/settings";

function withEnvFile(raw: Record<string, unknown> | string | null, fn: (env: NodeJS.ProcessEnv, path: string, dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-settings-"));
  try {
    const path = join(dir, "config", "dive.json");
    if (raw !== null) {
      const content = typeof raw === "string" ? raw : JSON.stringify(raw);
      mkdirSync(join(dir, "config"), { recursive: true });
      writeFileSync(path, content);
    }
    fn({ HOME: join(dir, "home"), OMARCHY_DIVE_CONFIG: path }, path, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("settings", () => {
  test("lists all documented settings from defaults", () => {
    const settings = settingsFromConfig(defaultConfig());
    expect(Object.keys(settings)).toEqual([...SETTING_KEYS]);
    expect(settings.provider).toBe("opencode");
    expect(settings.model).toBe("deepseek-v4.1-flash");
    expect(settings["capture.mode"]).toBe("monitor");
    expect(settings["capture.monitor"]).toBeNull();
    expect(settings["safety.requireConfirmation"]).toBe(true);
    expect(settings["voice.bargeIn"]).toBe(true);
    expect(settings["voice.autoStopOnSilence"]).toBe(true);
    expect(settings["voice.silenceMs"]).toBe(1400);
    expect(settings["voice.speakReplies"]).toBe("off");
    expect(settings["voice.language"]).toBe("en");
    const text = formatSettingsList(settings);
    expect(text).toContain("capture.monitor=null");
    expect(text).toContain("voice.speakReplies=off");
    expect(() => getSetting(defaultConfig(), "nope")).toThrow(ConfigError);
  });

  test("setSetting writes atomically mode 0600 and preserves unknown fields", () => {
    withEnvFile(
      {
        provider: "opencode",
        customTop: { keep: true },
        voice: { unknownVoice: 7, bargeIn: true },
        safety: { requireConfirmation: true, extra: "x" },
      },
      (env, path) => {
        const config = setSetting("voice.bargeIn", "false", env);
        expect(config.voice.bargeIn).toBe(false);
        expect(statSync(path).mode & 0o777).toBe(0o600);
        const raw = JSON.parse(readFileSync(path, "utf8"));
        expect(raw.customTop).toEqual({ keep: true });
        expect(raw.voice.unknownVoice).toBe(7);
        expect(raw.voice.bargeIn).toBe(false);
        expect(raw.safety.extra).toBe("x");
        expect(loadConfig(env).voice.bargeIn).toBe(false);
      },
    );
  });

  test("creates config file and parent directory when absent", () => {
    withEnvFile(null, (env, path) => {
      const config = setSetting("voice.speakReplies", "final", env);
      expect(config.voice.speakReplies).toBe("final");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(listSettings(env)["voice.speakReplies"]).toBe("final");
    });
  });

  test("validates and sets every setting type", () => {
    withEnvFile(null, (env) => {
      setSetting("model", "new-model", env);
      setSetting("capture.mode", "window", env);
      setSetting("capture.monitor", "HDMI-A-1", env);
      setSetting("safety.requireConfirmation", "false", env);
      setSetting("voice.autoStopOnSilence", "off", env);
      setSetting("voice.silenceMs", "900", env);
      setSetting("voice.speakReplies", "all", env);
      setSetting("voice.language", "fr", env);
      setSetting("provider", "anthropic", env);
      const config = loadConfig(env);
      expect(config.model).toBe("new-model");
      expect(config.provider).toBe("anthropic");
      expect(config.apiBaseUrl).toBe("https://api.anthropic.com/v1");
      expect(config.apiKeyEnv).toBe("ANTHROPIC_API_KEY");
      expect(config.capture).toEqual({ format: "jpeg", quality: 80, mode: "window", monitor: "HDMI-A-1" });
      expect(config.safety.requireConfirmation).toBe(false);
      expect(config.voice.autoStopOnSilence).toBe(false);
      expect(config.voice.silenceMs).toBe(900);
      expect(config.voice.speakReplies).toBe("all");
      expect(config.voice.language).toBe("fr");
      expect(getSetting(config, "capture.monitor")).toBe("HDMI-A-1");
      setSetting("capture.monitor", "null", env);
      expect(loadConfig(env).capture.monitor).toBeUndefined();
    });
  });

  test("nativeTools setting toggles and validates booleans", () => {
    withEnvFile(null, (env) => {
      setSetting("nativeTools", "false", env);
      expect(loadConfig(env).nativeTools).toBe(false);
      expect(listSettings(env).nativeTools).toBe(false);
      setSetting("nativeTools", "on", env);
      expect(loadConfig(env).nativeTools).toBe(true);
      expect(() => setSetting("nativeTools", "maybe", env)).toThrow(ConfigError);
    });
  });

  test("provider switch resets provider defaults while preserving unrelated keys", () => {
    withEnvFile(
      { provider: "opencode", model: "old-model", apiBaseUrl: "https://old", apiKeyEnv: "OLD", keep: 1 },
      (env, path) => {
        setSetting("provider", "ollama", env);
        const raw = JSON.parse(readFileSync(path, "utf8"));
        expect(raw.provider).toBe("ollama");
        expect(raw.model).toBe("old-model");
        expect(raw.apiBaseUrl).toBeUndefined();
        expect(raw.apiKeyEnv).toBeUndefined();
        expect(raw.keep).toBe(1);
      },
    );
  });

  test("rejects unknown keys and invalid values without modifying the file", () => {
    withEnvFile({ voice: { bargeIn: true } }, (env, path) => {
      const before = readFileSync(path, "utf8");
      const invalid: Array<[string, string]> = [
        ["unknown", "x"],
        ["provider", "nope"],
        ["model", ""],
        ["capture.mode", "all"],
        ["safety.requireConfirmation", "maybe"],
        ["voice.silenceMs", "0"],
        ["voice.silenceMs", "abc"],
        ["voice.speakReplies", "sometimes"],
        ["voice.language", "invalid language"],
      ];
      for (const [key, value] of invalid) {
        expect(() => setSetting(key, value, env)).toThrow(ConfigError);
      }
      expect(readFileSync(path, "utf8")).toBe(before);
    });
  });

  test("interactive settings loop updates values and quits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-settings-interactive-"));
    try {
      const env: NodeJS.ProcessEnv = {
        HOME: join(dir, "home"),
        OMARCHY_DIVE_CONFIG: join(dir, "config", "dive.json"),
      };
      const answers = ["9", "final", "9", "all", "q"];
      const lines: string[] = [];
      const code = await runSettingsInteractive({
        env,
        io: {
          ask: async () => answers.shift() ?? "q",
          write: (line) => lines.push(line),
        },
      });
      expect(code).toBe(0);
      expect(loadConfig(env).voice.speakReplies).toBe("all");
      expect(lines.some((line) => line.includes("voice.speakReplies = all"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CLI non-interactive settings get/set/list and exit codes", () => {
    withEnvFile(null, (env, path) => {
      const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
      const runCli = (args: string[]) =>
        Bun.spawnSync(["bun", "run", cli, ...args], {
          env: { ...process.env, ...env },
          stdout: "pipe",
          stderr: "pipe",
        });
      const set = runCli(["settings", "set", "voice.speakReplies", "final"]);
      expect(set.exitCode, set.stderr.toString()).toBe(0);
      expect(set.stdout.toString()).toContain("voice.speakReplies = final");
      expect(JSON.parse(readFileSync(path, "utf8")).voice.speakReplies).toBe("final");

      const get = runCli(["settings", "get", "voice.speakReplies"]);
      expect(get.exitCode).toBe(0);
      expect(get.stdout.toString().trim()).toBe("final");

      const list = runCli(["settings", "list", "--json"]);
      expect(list.exitCode).toBe(0);
      expect(JSON.parse(list.stdout.toString())["voice.language"]).toBe("en");

      const bad = runCli(["settings", "set", "voice.speakReplies", "bogus"]);
      expect(bad.exitCode).toBe(2);
      expect(bad.stderr.toString()).toContain("Config error");

      const unknown = runCli(["settings", "get", "nope"]);
      expect(unknown.exitCode).toBe(2);
      const missing = runCli(["settings", "get"]);
      expect(missing.exitCode).toBe(2);
      expect(missing.stderr.toString()).toContain("Usage: omarchy-dive settings get");
      const missingSet = runCli(["settings", "set", "model"]);
      expect(missingSet.exitCode).toBe(2);
      const badSub = runCli(["settings", "bogus"]);
      expect(badSub.exitCode).toBe(2);
    });
  });

  test("getPaths honors OMARCHY_DIVE_CONFIG for settings", () => {
    const env = { HOME: "/home/u", OMARCHY_DIVE_CONFIG: "/x/dive.json" };
    expect(getPaths(env).configPath).toBe("/x/dive.json");
  });
});
