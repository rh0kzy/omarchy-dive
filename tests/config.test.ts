import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError, defaultConfig, getPaths, loadConfig } from "../src/config";

describe("config", () => {
  test("defaults are sensible", () => {
    const cfg = defaultConfig();
    expect(cfg.model).toBe("deepseek-v4.1-flash");
    expect(cfg.apiBaseUrl).toBe("https://opencode.ai/inference/go/openai/v1");
    expect(cfg.maxSteps).toBe(30);
    expect(cfg.capture).toEqual({ format: "jpeg", quality: 80 });
  });

  test("paths honor env overrides", () => {
    const paths = getPaths({ HOME: "/home/u", XDG_CONFIG_HOME: "/cfg", XDG_RUNTIME_DIR: "/run/u" });
    expect(paths.configPath).toBe("/cfg/opendive/config.json");
    expect(paths.statePath).toBe("/run/u/opendive/state.json");
    expect(paths.controlSocket).toBe("/run/u/opendive/control.sock");
  });

  test("loads file overrides and merges capture", () => {
    const dir = mkdtempSync(join(tmpdir(), "opendive-test-"));
    try {
      const path = join(dir, "config.json");
      writeFileSync(path, JSON.stringify({ maxSteps: 7, capture: { quality: 60 } }));
      const cfg = loadConfig({ HOME: "/home/u", OPENDIVE_CONFIG: path });
      expect(cfg.maxSteps).toBe(7);
      expect(cfg.capture).toEqual({ format: "jpeg", quality: 60 });
      expect(cfg.model).toBe("deepseek-v4.1-flash");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects malformed config", () => {
    const dir = mkdtempSync(join(tmpdir(), "opendive-test-"));
    try {
      const path = join(dir, "config.json");
      writeFileSync(path, "{not json");
      expect(() => loadConfig({ HOME: "/home/u", OPENDIVE_CONFIG: path })).toThrow(ConfigError);
      writeFileSync(path, JSON.stringify({ maxSteps: -1 }));
      expect(() => loadConfig({ HOME: "/home/u", OPENDIVE_CONFIG: path })).toThrow(ConfigError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
