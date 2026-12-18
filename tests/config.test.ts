import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError, defaultConfig, getPaths, loadConfig } from "../src/config";

function withConfigFile(raw: string, fn: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "opendive-test-"));
  try {
    const path = join(dir, "config.json");
    writeFileSync(path, raw);
    fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("config", () => {
  test("defaults are sensible", () => {
    const cfg = defaultConfig();
    expect(cfg.provider).toBe("opencode");
    expect(cfg.model).toBe("deepseek-v4.1-flash");
    expect(cfg.apiBaseUrl).toBe("https://opencode.ai/inference/go/openai/v1");
    expect(cfg.apiKeyEnv).toBe("OPENCODE_API_KEY");
    expect(cfg.maxSteps).toBe(30);
    expect(cfg.capture).toEqual({ format: "jpeg", quality: 80, mode: "monitor" });
    expect(cfg.safety.requireConfirmation).toBe(true);
    expect(cfg.safety.riskyKeywords).toContain("send");
    expect(cfg.safety.riskyKeywords).toContain("delete");
    expect(cfg.safety.riskyKeywords).toContain("password");
    expect(cfg.voice).toEqual({
      autoStopOnSilence: true,
      bargeIn: true,
      silenceMs: 1400,
      speechRmsThreshold: 700,
      silenceRmsThreshold: 450,
      startTimeoutMs: 10000,
      stopTimeoutMs: 65000,
    });
    expect("hexStartTimeoutMs" in cfg).toBe(false);
    expect("hexStopTimeoutMs" in cfg).toBe(false);
  });

  test("legacy hex timeout config falls back to voice timeouts", () => {
    withConfigFile(JSON.stringify({ hexStartTimeoutMs: 5, hexStopTimeoutMs: 9 }), (path) => {
      const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
      expect(cfg.voice.startTimeoutMs).toBe(5);
      expect(cfg.voice.stopTimeoutMs).toBe(9);
    });
    withConfigFile(
      JSON.stringify({ hexStartTimeoutMs: 5, hexStopTimeoutMs: 9, voice: { startTimeoutMs: 7, stopTimeoutMs: 11 } }),
      (path) => {
        const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
        expect(cfg.voice.startTimeoutMs).toBe(7);
        expect(cfg.voice.stopTimeoutMs).toBe(11);
      },
    );
  });

  test("voice barge-in defaults on", () => {
    expect(defaultConfig().voice.bargeIn).toBe(true);
  });

  test("loadConfig reads voice.bargeIn false", () => {
    withConfigFile(JSON.stringify({ voice: { bargeIn: false } }), (path) => {
      const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
      expect(cfg.voice.bargeIn).toBe(false);
    });
  });

  test("explicit requireConfirmation false opts into full access", () => {
    withConfigFile(JSON.stringify({ safety: { requireConfirmation: false } }), (path) => {
      const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
      expect(cfg.safety.requireConfirmation).toBe(false);
    });
  });

  test("loadConfig rejects non-boolean voice.bargeIn", () => {
    withConfigFile(JSON.stringify({ voice: { bargeIn: "yes" } }), (path) => {
      expect(() => loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path })).toThrow("config.voice.bargeIn must be a boolean");
    });
  });

  test("quick cleanup defaults on", () => {
    expect(defaultConfig().quick.cleanup).toBe(true);
  });

  test("loadConfig reads quick.cleanup false", () => {
    withConfigFile(JSON.stringify({ quick: { cleanup: false } }), (path) => {
      const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
      expect(cfg.quick.cleanup).toBe(false);
    });
  });

  test("blockedApps defaults include keepassxc and parse overrides", () => {
    expect(defaultConfig().safety.blockedApps).toContain("keepassxc");
    withConfigFile(JSON.stringify({ safety: { blockedApps: ["myvault"] } }), (path) => {
      const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
      expect(cfg.safety.blockedApps).toEqual(["myvault"]);
    });
    withConfigFile(JSON.stringify({ safety: { blockedApps: ["ok", ""] } }), (path) => {
      expect(() => loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path })).toThrow(
        "config.safety.blockedApps must be an array of non-empty strings",
      );
    });
  });

  test("loadConfig rejects non-boolean quick.cleanup", () => {
    withConfigFile(JSON.stringify({ quick: { cleanup: "yes" } }), (path) => {
      expect(() => loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path })).toThrow("config.quick.cleanup must be a boolean");
    });
  });

  test("paths use Omarchy Dive config and runtime names", () => {
    const paths = getPaths({ HOME: "/home/u", XDG_CONFIG_HOME: "/cfg", XDG_RUNTIME_DIR: "/run/u", XDG_STATE_HOME: "/state" });
    expect(paths.configDir).toBe("/cfg/omarchy");
    expect(paths.configPath).toBe("/cfg/omarchy/dive.json");
    expect(paths.voiceConfigPath).toBe("/cfg/omarchy/dive-voice.json");
    expect(paths.transformsDir).toBe("/cfg/omarchy/dive");
    expect(paths.dataDir).toBe("/home/u/.local/share/omarchy-dive");
    expect(paths.modelsDir).toBe("/home/u/.local/share/omarchy-dive/models");
    expect(paths.historyPath).toBe("/home/u/.local/share/omarchy-dive/history.json");
    expect(paths.statePath).toBe("/run/u/omarchy-dive/state.json");
    expect(paths.controlSocket).toBe("/run/u/omarchy-dive/control.sock");
    expect(paths.voiceDiscovery).toBe("/run/u/omarchy-dive/voice.json");
    expect(paths.rewriteDiscovery).toBe("/run/u/omarchy-dive/rewrite.json");
    expect(paths.stateDir).toBe("/state/omarchy-dive");
    expect(paths.auditPath).toBe("/state/omarchy-dive/audit.jsonl");
    const overridden = getPaths({ HOME: "/home/u", OMARCHY_DIVE_AUDIT_PATH: "/tmp/a.jsonl" });
    expect(overridden.auditPath).toBe("/tmp/a.jsonl");
    const dataOverridden = getPaths({ HOME: "/home/u", XDG_DATA_HOME: "/data" });
    expect(dataOverridden.dataDir).toBe("/data/omarchy-dive");
    expect(dataOverridden.modelsDir).toBe("/data/omarchy-dive/models");
    expect(dataOverridden.historyPath).toBe("/data/omarchy-dive/history.json");
  });

  test("paths honor OMARCHY_DIVE overrides", () => {
    const paths = getPaths({
      HOME: "/home/u",
      OMARCHY_DIVE_CONFIG: "/x/dive.json",
      OMARCHY_DIVE_RUNTIME_DIR: "/tmp/dive",
    });
    expect(paths.configPath).toBe("/x/dive.json");
    expect(paths.runtimeDir).toBe("/tmp/dive");
    expect(paths.statePath).toBe("/tmp/dive/state.json");
    expect(paths.voiceDiscovery).toBe("/tmp/dive/voice.json");
    expect(paths.rewriteDiscovery).toBe("/tmp/dive/rewrite.json");
    const voiceOverridden = getPaths({
      HOME: "/home/u",
      OMARCHY_DIVE_VOICE_CONFIG: "/v/dive-voice.json",
      OMARCHY_DIVE_DATA_DIR: "/d/data",
      OMARCHY_DIVE_VOICE_DISCOVERY: "/r/voice.json",
      OMARCHY_DIVE_RUNTIME_DIR: "/tmp/dive",
    });
    expect(voiceOverridden.voiceConfigPath).toBe("/v/dive-voice.json");
    expect(voiceOverridden.dataDir).toBe("/d/data");
    expect(voiceOverridden.modelsDir).toBe("/d/data/models");
    expect(voiceOverridden.historyPath).toBe("/d/data/history.json");
    expect(voiceOverridden.voiceDiscovery).toBe("/r/voice.json");
    expect(voiceOverridden.rewriteDiscovery).toBe("/tmp/dive/rewrite.json");
  });

  test("loads file overrides and merges capture/safety/voice", () => {
    withConfigFile(
      JSON.stringify({
        maxSteps: 7,
        capture: { quality: 60, mode: "window", monitor: "HDMI-A-1" },
        safety: { riskyKeywords: ["send"] },
        voice: { silenceMs: 900, autoStopOnSilence: false },
      }),
      (path) => {
        const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
        expect(cfg.maxSteps).toBe(7);
        expect(cfg.capture).toEqual({ format: "jpeg", quality: 60, mode: "window", monitor: "HDMI-A-1" });
        expect(cfg.model).toBe("deepseek-v4.1-flash");
        expect(cfg.safety.requireConfirmation).toBe(true);
        expect(cfg.safety.riskyKeywords).toEqual(["send"]);
        expect(cfg.voice).toEqual({
          autoStopOnSilence: false,
          bargeIn: true,
          silenceMs: 900,
          speechRmsThreshold: 700,
          silenceRmsThreshold: 450,
          startTimeoutMs: 10000,
          stopTimeoutMs: 65000,
        });
      },
    );
  });

  test("provider switch applies sensible defaults and allows overrides", () => {
    withConfigFile(JSON.stringify({ provider: "ollama", model: "qwen2.5vl:7b" }), (path) => {
      const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
      expect(cfg.provider).toBe("ollama");
      expect(cfg.apiBaseUrl).toBe("http://127.0.0.1:11434/v1");
      expect(cfg.apiKeyEnv).toBe("");
      expect(cfg.model).toBe("qwen2.5vl:7b");
    });
    withConfigFile(
      JSON.stringify({ provider: "openai-compatible", apiBaseUrl: "http://127.0.0.1:1234/v1/", model: "local-vlm", apiKeyEnv: "LOCAL_KEY" }),
      (path) => {
        const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
        expect(cfg.provider).toBe("openai-compatible");
        expect(cfg.apiBaseUrl).toBe("http://127.0.0.1:1234/v1");
        expect(cfg.apiKeyEnv).toBe("LOCAL_KEY");
      },
    );
    withConfigFile(JSON.stringify({ provider: "openai-compatible" }), (path) => {
      const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
      expect(cfg.apiBaseUrl).toBe("https://api.openai.com/v1");
      expect(cfg.apiKeyEnv).toBe("OPENAI_API_KEY");
    });
    withConfigFile(JSON.stringify({ provider: "anthropic", model: "claude-test" }), (path) => {
      const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
      expect(cfg.apiBaseUrl).toBe("https://api.anthropic.com/v1");
      expect(cfg.apiKeyEnv).toBe("ANTHROPIC_API_KEY");
    });
    withConfigFile(JSON.stringify({ provider: "google" }), (path) => {
      const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
      expect(cfg.apiBaseUrl).toBe("https://generativelanguage.googleapis.com/v1beta/openai");
      expect(cfg.apiKeyEnv).toBe("GEMINI_API_KEY");
    });
    withConfigFile(JSON.stringify({ safety: { requireConfirmation: true } }), (path) => {
      const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
      expect(cfg.safety.requireConfirmation).toBe(true);
    });
  });

  test("rejects malformed config", () => {
    withConfigFile("{not json", (path) => {
      expect(() => loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path })).toThrow(ConfigError);
    });
    const invalid = [
      { maxSteps: -1 },
      { provider: "unknown" },
      { apiBaseUrl: "ftp://x" },
      { apiKeyEnv: 5 },
      { capture: { mode: "all" } },
      { capture: { monitor: "" } },
      { safety: { requireConfirmation: "yes" } },
      { safety: { riskyKeywords: [""] } },
      { voice: { autoStopOnSilence: "yes" } },
      { voice: { silenceMs: 0 } },
      { voice: { speechRmsThreshold: -1 } },
      { voice: { startTimeoutMs: 0 } },
      { voice: { startTimeoutMs: "10" } },
      { voice: { stopTimeoutMs: -5 } },
      { hexStartTimeoutMs: 0 },
      { hexStopTimeoutMs: "9" },
    ];
    for (const value of invalid) {
      withConfigFile(JSON.stringify(value), (path) => {
        expect(() => loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path })).toThrow(ConfigError);
      });
    }
  });
});
