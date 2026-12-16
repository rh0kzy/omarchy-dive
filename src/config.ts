import { existsSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export type ReasoningEffort = "low" | "high" | "max";

export interface CaptureConfig {
  format: "jpeg";
  quality: number;
}

export interface Config {
  model: string;
  apiBaseUrl: string;
  reasoningEffort: ReasoningEffort;
  maxSteps: number;
  modelTimeoutMs: number;
  hexStartTimeoutMs: number;
  hexStopTimeoutMs: number;
  capture: CaptureConfig;
  maxScreenshotBytes: number;
}

export interface OpenDivePaths {
  configDir: string;
  configPath: string;
  runtimeDir: string;
  statePath: string;
  controlSocket: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function defaultConfig(): Config {
  return {
    model: "deepseek-v4.1-flash",
    apiBaseUrl: "https://opencode.ai/inference/go/openai/v1",
    reasoningEffort: "low",
    maxSteps: 20,
    modelTimeoutMs: 60000,
    hexStartTimeoutMs: 10000,
    hexStopTimeoutMs: 65000,
    capture: { format: "jpeg", quality: 80 },
    maxScreenshotBytes: 8 * 1024 * 1024,
  };
}

export function getPaths(env: NodeJS.ProcessEnv = process.env): OpenDivePaths {
  const home = env.HOME || homedir();
  const configRoot = env.XDG_CONFIG_HOME || join(home, ".config");
  const configDir = join(configRoot, "opendive");
  const runtimeRoot =
    env.OPENDIVE_RUNTIME_DIR ||
    join(env.XDG_RUNTIME_DIR || join(tmpdir(), "opendive-" + String(process.getuid?.() ?? 0)), "opendive");
  return {
    configDir,
    configPath: join(configDir, "config.json"),
    runtimeDir: runtimeRoot,
    statePath: join(runtimeRoot, "state.json"),
    controlSocket: join(runtimeRoot, "control.sock"),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new ConfigError(message);
}

function applyConfigFile(base: Config, raw: unknown): Config {
  if (!isRecord(raw)) fail("config must be a JSON object");
  const next: Config = { ...base, capture: { ...base.capture } };

  if (raw.model !== undefined) {
    if (typeof raw.model !== "string" || !raw.model.trim()) fail("config.model must be a non-empty string");
    next.model = raw.model.trim();
  }
  if (raw.apiBaseUrl !== undefined) {
    if (typeof raw.apiBaseUrl !== "string" || !/^https?:\/\//.test(raw.apiBaseUrl)) fail("config.apiBaseUrl must be an http(s) URL");
    next.apiBaseUrl = raw.apiBaseUrl.replace(/\/+$/, "");
  }
  if (raw.reasoningEffort !== undefined) {
    if (raw.reasoningEffort !== "low" && raw.reasoningEffort !== "high" && raw.reasoningEffort !== "max") {
      fail("config.reasoningEffort must be low, high or max");
    }
    next.reasoningEffort = raw.reasoningEffort;
  }
  const numericKeys = ["maxSteps", "modelTimeoutMs", "hexStartTimeoutMs", "hexStopTimeoutMs", "maxScreenshotBytes"] as const;
  for (const key of numericKeys) {
    if (raw[key] !== undefined) {
      const value = raw[key];
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) fail("config." + key + " must be a positive number");
      next[key] = Math.floor(value);
    }
  }
  if (raw.capture !== undefined) {
    if (!isRecord(raw.capture)) fail("config.capture must be an object");
    if (raw.capture.format !== undefined && raw.capture.format !== "jpeg") fail("config.capture.format must be jpeg");
    if (raw.capture.quality !== undefined) {
      const quality = raw.capture.quality;
      if (typeof quality !== "number" || !Number.isFinite(quality) || quality < 1 || quality > 100) {
        fail("config.capture.quality must be between 1 and 100");
      }
      next.capture.quality = Math.round(quality);
    }
  }
  return next;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const base = defaultConfig();
  const path = env.OPENDIVE_CONFIG || getPaths(env).configPath;
  if (!existsSync(path)) return base;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail("Failed to parse " + path + ": " + (error instanceof Error ? error.message : String(error)));
  }
  return applyConfigFile(base, parsed);
}
