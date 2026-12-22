import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_RISKY_KEYWORDS } from "./safety";

export type ReasoningEffort = "low" | "high" | "max";
export type SpeakReplies = "off" | "final" | "all";
export type ProviderName =
  | "opencode"
  | "openai"
  | "anthropic"
  | "google"
  | "openrouter"
  | "deepseek"
  | "fireworks"
  | "minimax"
  | "synthetic"
  | "zai"
  | "mistral"
  | "xai"
  | "groq"
  | "ollama"
  | "openai-compatible";

export interface CaptureConfig {
  format: "jpeg";
  quality: number;
  mode: "monitor" | "window";
  monitor?: string;
}

export interface SafetyConfig {
  requireConfirmation: boolean;
  riskyKeywords: string[];
  blockedApps: string[];
}

export interface VoiceConfig {
  autoStopOnSilence: boolean;
  bargeIn: boolean;
  silenceMs: number;
  speechRmsThreshold: number;
  silenceRmsThreshold: number;
  speakReplies: SpeakReplies;
  language: string;
}

export interface QuickConfig {
  cleanup: boolean;
}

export interface Config {
  provider: ProviderName;
  model: string;
  apiBaseUrl: string;
  apiKeyEnv: string;
  reasoningEffort: ReasoningEffort;
  maxSteps: number;
  modelTimeoutMs: number;
  hexStartTimeoutMs: number;
  hexStopTimeoutMs: number;
  capture: CaptureConfig;
  safety: SafetyConfig;
  voice: VoiceConfig;
  quick: QuickConfig;
  maxScreenshotBytes: number;
  nativeTools: boolean;
}

export interface DivePaths {
  configDir: string;
  configPath: string;
  runtimeDir: string;
  statePath: string;
  controlSocket: string;
  stateDir: string;
  auditPath: string;
  usagePath: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export const PROVIDER_DEFAULTS: Record<ProviderName, { apiBaseUrl: string; apiKeyEnv: string }> = {
  opencode: {
    apiBaseUrl: "https://opencode.ai/inference/go/openai/v1",
    apiKeyEnv: "OPENCODE_API_KEY",
  },
  openai: {
    apiBaseUrl: "https://api.openai.com/v1",
    apiKeyEnv: "OPENAI_API_KEY",
  },
  anthropic: {
    apiBaseUrl: "https://api.anthropic.com/v1",
    apiKeyEnv: "ANTHROPIC_API_KEY",
  },
  google: {
    apiBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKeyEnv: "GEMINI_API_KEY",
  },
  openrouter: {
    apiBaseUrl: "https://openrouter.ai/api/v1",
    apiKeyEnv: "OPENROUTER_API_KEY",
  },
  deepseek: {
    apiBaseUrl: "https://api.deepseek.com/v1",
    apiKeyEnv: "DEEPSEEK_API_KEY",
  },
  fireworks: {
    apiBaseUrl: "https://api.fireworks.ai/inference/v1",
    apiKeyEnv: "FIREWORKS_API_KEY",
  },
  minimax: {
    apiBaseUrl: "https://api.minimax.io/v1",
    apiKeyEnv: "MINIMAX_API_KEY",
  },
  synthetic: {
    apiBaseUrl: "https://api.synthetic.new/openai/v1",
    apiKeyEnv: "SYNTHETIC_API_KEY",
  },
  zai: {
    apiBaseUrl: "https://api.z.ai/api/paas/v4",
    apiKeyEnv: "ZAI_API_KEY",
  },
  mistral: {
    apiBaseUrl: "https://api.mistral.ai/v1",
    apiKeyEnv: "MISTRAL_API_KEY",
  },
  xai: {
    apiBaseUrl: "https://api.x.ai/v1",
    apiKeyEnv: "XAI_API_KEY",
  },
  groq: {
    apiBaseUrl: "https://api.groq.com/openai/v1",
    apiKeyEnv: "GROQ_API_KEY",
  },
  ollama: {
    apiBaseUrl: "http://127.0.0.1:11434/v1",
    apiKeyEnv: "",
  },
  "openai-compatible": {
    apiBaseUrl: "https://api.openai.com/v1",
    apiKeyEnv: "OPENAI_API_KEY",
  },
};

export function defaultConfig(): Config {
  return {
    provider: "opencode",
    model: "deepseek-v4.1-flash",
    apiBaseUrl: PROVIDER_DEFAULTS.opencode.apiBaseUrl,
    apiKeyEnv: PROVIDER_DEFAULTS.opencode.apiKeyEnv,
    reasoningEffort: "low",
    maxSteps: 30,
    modelTimeoutMs: 60000,
    hexStartTimeoutMs: 10000,
    hexStopTimeoutMs: 65000,
    capture: { format: "jpeg", quality: 80, mode: "monitor" },
    safety: {
      requireConfirmation: true,
      riskyKeywords: [...DEFAULT_RISKY_KEYWORDS],
      blockedApps: [
        "keepassxc", "bitwarden", "1password", "lastpass", "protonpass",
        "seahorse", "kwallet", "enpass", "dashlane",
      ],
    },
    voice: {
      autoStopOnSilence: true,
      bargeIn: true,
      silenceMs: 1400,
      speechRmsThreshold: 700,
      silenceRmsThreshold: 450,
      speakReplies: "off",
      language: "en",
    },
    quick: { cleanup: true },
    maxScreenshotBytes: 8 * 1024 * 1024,
    nativeTools: true,
  };
}

export function getPaths(env: NodeJS.ProcessEnv = process.env): DivePaths {
  const home = env.HOME || homedir();
  const configRoot = env.XDG_CONFIG_HOME || join(home, ".config");
  const configDir = join(configRoot, "omarchy");
  const runtimeRoot =
    env.OMARCHY_DIVE_RUNTIME_DIR ||
    join(env.XDG_RUNTIME_DIR || join(tmpdir(), "omarchy-dive-" + String(process.getuid?.() ?? 0)), "omarchy-dive");
  const stateRoot = env.XDG_STATE_HOME || join(home, ".local", "state");
  const stateDir = join(stateRoot, "omarchy-dive");
  return {
    configDir,
    configPath: env.OMARCHY_DIVE_CONFIG || join(configDir, "dive.json"),
    runtimeDir: runtimeRoot,
    statePath: join(runtimeRoot, "state.json"),
    controlSocket: join(runtimeRoot, "control.sock"),
    stateDir,
    auditPath: env.OMARCHY_DIVE_AUDIT_PATH || join(stateDir, "audit.jsonl"),
    usagePath: env.OMARCHY_DIVE_USAGE_PATH || join(stateDir, "usage.json"),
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
  const next: Config = {
    ...base,
    capture: { ...base.capture },
    safety: { ...base.safety, riskyKeywords: [...base.safety.riskyKeywords], blockedApps: [...base.safety.blockedApps] },
    voice: { ...base.voice },
    quick: { ...base.quick },
  };

  if (raw.provider !== undefined) {
    if (
      typeof raw.provider !== "string" ||
      !Object.prototype.hasOwnProperty.call(PROVIDER_DEFAULTS, raw.provider)
    ) {
      fail("config.provider must be one of: " + Object.keys(PROVIDER_DEFAULTS).join(", "));
    }
    next.provider = raw.provider as ProviderName;
    if (raw.apiBaseUrl === undefined) next.apiBaseUrl = PROVIDER_DEFAULTS[next.provider].apiBaseUrl;
    if (raw.apiKeyEnv === undefined) next.apiKeyEnv = PROVIDER_DEFAULTS[next.provider].apiKeyEnv;
  }
  if (raw.model !== undefined) {
    if (typeof raw.model !== "string" || !raw.model.trim()) fail("config.model must be a non-empty string");
    next.model = raw.model.trim();
  }
  if (raw.apiBaseUrl !== undefined) {
    if (typeof raw.apiBaseUrl !== "string" || !/^https?:\/\//.test(raw.apiBaseUrl)) fail("config.apiBaseUrl must be an http(s) URL");
    next.apiBaseUrl = raw.apiBaseUrl.replace(/\/+$/, "");
  }
  if (raw.apiKeyEnv !== undefined) {
    if (typeof raw.apiKeyEnv !== "string") fail("config.apiKeyEnv must be a string");
    next.apiKeyEnv = raw.apiKeyEnv.trim();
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
    if (raw.capture.mode !== undefined) {
      if (raw.capture.mode !== "monitor" && raw.capture.mode !== "window") fail("config.capture.mode must be monitor or window");
      next.capture.mode = raw.capture.mode;
    }
    if (raw.capture.monitor !== undefined) {
      if (raw.capture.monitor === null) {
        delete next.capture.monitor;
      } else if (typeof raw.capture.monitor !== "string" || !raw.capture.monitor.trim()) {
        fail("config.capture.monitor must be a monitor name or null");
      } else {
        next.capture.monitor = raw.capture.monitor.trim();
      }
    }
  }
  if (raw.safety !== undefined) {
    if (!isRecord(raw.safety)) fail("config.safety must be an object");
    if (raw.safety.requireConfirmation !== undefined) {
      if (typeof raw.safety.requireConfirmation !== "boolean") fail("config.safety.requireConfirmation must be a boolean");
      next.safety.requireConfirmation = raw.safety.requireConfirmation;
    }
    if (raw.safety.riskyKeywords !== undefined) {
      if (!Array.isArray(raw.safety.riskyKeywords) || raw.safety.riskyKeywords.some((k) => typeof k !== "string" || !k.trim())) {
        fail("config.safety.riskyKeywords must be an array of non-empty strings");
      }
      next.safety.riskyKeywords = raw.safety.riskyKeywords.map((k) => k.trim());
    }
    if (raw.safety.blockedApps !== undefined) {
      if (!Array.isArray(raw.safety.blockedApps) || raw.safety.blockedApps.some((k) => typeof k !== "string" || !k.trim())) {
        fail("config.safety.blockedApps must be an array of non-empty strings");
      }
      next.safety.blockedApps = raw.safety.blockedApps.map((k) => k.trim());
    }
  }
  if (raw.voice !== undefined) {
    if (!isRecord(raw.voice)) fail("config.voice must be an object");
    if (raw.voice.autoStopOnSilence !== undefined) {
      if (typeof raw.voice.autoStopOnSilence !== "boolean") fail("config.voice.autoStopOnSilence must be a boolean");
      next.voice.autoStopOnSilence = raw.voice.autoStopOnSilence;
    }
    if (raw.voice.bargeIn !== undefined) {
      if (typeof raw.voice.bargeIn !== "boolean") fail("config.voice.bargeIn must be a boolean");
      next.voice.bargeIn = raw.voice.bargeIn;
    }
    const voiceNumbers = ["silenceMs", "speechRmsThreshold", "silenceRmsThreshold"] as const;
    for (const key of voiceNumbers) {
      if (raw.voice[key] !== undefined) {
        const value = raw.voice[key];
        if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) fail("config.voice." + key + " must be a positive number");
        next.voice[key] = Math.floor(value);
      }
    }
    if (raw.voice.speakReplies !== undefined) {
      if (raw.voice.speakReplies !== "off" && raw.voice.speakReplies !== "final" && raw.voice.speakReplies !== "all") {
        fail("config.voice.speakReplies must be off, final or all");
      }
      next.voice.speakReplies = raw.voice.speakReplies;
    }
    if (raw.voice.language !== undefined) {
      if (typeof raw.voice.language !== "string" || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(raw.voice.language.trim())) {
        fail("config.voice.language must be a language code such as en, fr, ar or es");
      }
      next.voice.language = raw.voice.language.trim();
    }
  }
  if (raw.quick !== undefined) {
    if (!isRecord(raw.quick)) fail("config.quick must be an object");
    if (raw.quick.cleanup !== undefined) {
      if (typeof raw.quick.cleanup !== "boolean") fail("config.quick.cleanup must be a boolean");
      next.quick.cleanup = raw.quick.cleanup;
    }
  }
  if (raw.nativeTools !== undefined) {
    if (typeof raw.nativeTools !== "boolean") fail("config.nativeTools must be a boolean");
    next.nativeTools = raw.nativeTools;
  }
  return next;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const base = defaultConfig();
  const path = env.OMARCHY_DIVE_CONFIG || getPaths(env).configPath;
  if (!existsSync(path)) return base;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail("Failed to parse " + path + ": " + (error instanceof Error ? error.message : String(error)));
  }
  return applyConfigFile(base, parsed);
}

/** Read a raw config JSON object without applying defaults or validation. */
export function readConfigObject(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new ConfigError("Failed to parse " + path + ": " + (error instanceof Error ? error.message : String(error)));
  }
  if (!isRecord(parsed)) throw new ConfigError(path + " must contain a JSON object");
  return parsed;
}

/** Validate a raw config object against defaults, returning the effective Config. */
export function validateConfig(raw: unknown): Config {
  return applyConfigFile(defaultConfig(), raw);
}

/** Write a raw config object atomically with mode 0600, preserving unknown fields. */
export function writeConfigObject(path: string, raw: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + ".tmp-" + String(process.pid) + "-" + String(Date.now());
  writeFileSync(tmp, JSON.stringify(raw, null, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // best effort mode enforcement
  }
  renameSync(tmp, path);
}
