import { createInterface } from "node:readline/promises";
import {
  Config,
  ConfigError,
  ProviderName,
  getPaths,
  loadConfig,
  readConfigObject,
  validateConfig,
  writeConfigObject,
} from "./config";
import { applyProviderToRaw } from "./provider-cli";

export const SETTING_KEYS = [
  "provider",
  "model",
  "capture.mode",
  "capture.monitor",
  "safety.requireConfirmation",
  "voice.autoStopOnSilence",
  "voice.bargeIn",
  "voice.silenceMs",
  "voice.speakReplies",
  "voice.language",
  "nativeTools",
] as const;

export type SettingKey = (typeof SETTING_KEYS)[number];
export type SettingValue = string | number | boolean | null;

export type SettingsMap = Record<SettingKey, SettingValue>;

export function isSettingKey(key: string): key is SettingKey {
  return (SETTING_KEYS as readonly string[]).includes(key);
}

export function settingsFromConfig(config: Config): SettingsMap {
  return {
    provider: config.provider,
    model: config.model,
    "capture.mode": config.capture.mode,
    "capture.monitor": config.capture.monitor ?? null,
    "safety.requireConfirmation": config.safety.requireConfirmation,
    "voice.autoStopOnSilence": config.voice.autoStopOnSilence,
    "voice.bargeIn": config.voice.bargeIn,
    "voice.silenceMs": config.voice.silenceMs,
    "voice.speakReplies": config.voice.speakReplies,
    "voice.language": config.voice.language,
    nativeTools: config.nativeTools,
  };
}

export function formatSettingValue(value: SettingValue): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

export function formatSettingsList(settings: SettingsMap): string {
  return SETTING_KEYS.map((key) => key + "=" + formatSettingValue(settings[key])).join("\n");
}

function requireString(key: string, value: SettingValue): string {
  if (typeof value !== "string") throw new ConfigError("setting " + key + " requires a string value");
  return value;
}

function parseBoolean(key: string, value: SettingValue): boolean {
  const text = requireString(key, value).trim().toLowerCase();
  if (text === "true" || text === "on" || text === "yes" || text === "1") return true;
  if (text === "false" || text === "off" || text === "no" || text === "0") return false;
  throw new ConfigError("setting " + key + " must be true or false");
}

function parsePositiveInt(key: string, value: SettingValue): number {
  const text = requireString(key, value).trim();
  const parsed = Number(text);
  if (!/^\d+$/.test(text) || !Number.isInteger(parsed) || parsed <= 0) {
    throw new ConfigError("setting " + key + " must be a positive integer");
  }
  return parsed;
}

function childObject(raw: Record<string, unknown>, key: string): Record<string, unknown> {
  const existing = raw[key];
  if (existing === undefined) return {};
  if (typeof existing !== "object" || existing === null || Array.isArray(existing)) {
    throw new ConfigError("config." + key + " must be an object");
  }
  return { ...(existing as Record<string, unknown>) };
}

function cloneRaw(raw: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      copy[key] = cloneRaw(value as Record<string, unknown>);
    } else if (Array.isArray(value)) {
      copy[key] = value.map((item) =>
        typeof item === "object" && item !== null && !Array.isArray(item)
          ? cloneRaw(item as Record<string, unknown>)
          : item,
      );
    } else {
      copy[key] = value;
    }
  }
  return copy;
}

/**
 * Apply one setting to a raw config object (preserving unknown fields), validate
 * the result, and return the updated raw object.
 */
export function applySetting(
  raw: Record<string, unknown>,
  key: string,
  value: SettingValue,
): Record<string, unknown> {
  if (!isSettingKey(key)) {
    throw new ConfigError("Unknown setting: " + key + ". Known settings: " + SETTING_KEYS.join(", "));
  }
  if (key === "provider") {
    const next = applyProviderToRaw(cloneRaw(raw), requireString(key, value).trim() as ProviderName);
    validateConfig(next);
    return next;
  }

  const next = cloneRaw(raw);
  if (key === "model") {
    const model = requireString(key, value).trim();
    if (!model) throw new ConfigError("setting model must be a non-empty string");
    next.model = model;
  } else if (key === "capture.mode") {
    const mode = requireString(key, value).trim();
    if (mode !== "monitor" && mode !== "window") {
      throw new ConfigError("setting capture.mode must be monitor or window");
    }
    next.capture = { ...childObject(next, "capture"), mode };
  } else if (key === "capture.monitor") {
    const capture = childObject(next, "capture");
    const monitor = requireString(key, value).trim();
    if (monitor === "" || monitor === "null") delete capture.monitor;
    else capture.monitor = monitor;
    next.capture = capture;
  } else if (key === "safety.requireConfirmation") {
    next.safety = { ...childObject(next, "safety"), requireConfirmation: parseBoolean(key, value) };
  } else if (key === "nativeTools") {
    next.nativeTools = parseBoolean(key, value);
  } else if (key === "voice.autoStopOnSilence") {
    next.voice = { ...childObject(next, "voice"), autoStopOnSilence: parseBoolean(key, value) };
  } else if (key === "voice.bargeIn") {
    next.voice = { ...childObject(next, "voice"), bargeIn: parseBoolean(key, value) };
  } else if (key === "voice.silenceMs") {
    next.voice = { ...childObject(next, "voice"), silenceMs: parsePositiveInt(key, value) };
  } else if (key === "voice.speakReplies") {
    const mode = requireString(key, value).trim();
    if (mode !== "off" && mode !== "final" && mode !== "all") {
      throw new ConfigError("setting voice.speakReplies must be off, final or all");
    }
    next.voice = { ...childObject(next, "voice"), speakReplies: mode };
  } else if (key === "voice.language") {
    const language = requireString(key, value).trim();
    if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(language)) {
      throw new ConfigError("setting voice.language must be a language code such as en, fr, ar or es");
    }
    next.voice = { ...childObject(next, "voice"), language };
  }
  validateConfig(next);
  return next;
}

export function configPathFor(env: NodeJS.ProcessEnv = process.env): string {
  return env.OMARCHY_DIVE_CONFIG || getPaths(env).configPath;
}

export function getSetting(config: Config, key: string): SettingValue {
  if (!isSettingKey(key)) {
    throw new ConfigError("Unknown setting: " + key + ". Known settings: " + SETTING_KEYS.join(", "));
  }
  return settingsFromConfig(config)[key];
}

export function setSetting(
  key: string,
  value: SettingValue,
  env: NodeJS.ProcessEnv = process.env,
): Config {
  const path = configPathFor(env);
  const raw = readConfigObject(path);
  const next = applySetting(raw, key, value);
  writeConfigObject(path, next);
  return validateConfig(next);
}

export function listSettings(env: NodeJS.ProcessEnv = process.env): SettingsMap {
  return settingsFromConfig(loadConfig(env));
}

export interface SettingsIo {
  ask: (question: string) => Promise<string>;
  write: (line: string) => void;
  close?: () => void;
}

export function defaultSettingsIo(): SettingsIo {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return {
    ask: (question: string) => rl.question(question),
    write: (line: string) => console.log(line),
    close: () => rl.close(),
  };
}

export async function runSettingsInteractive(options: {
  env?: NodeJS.ProcessEnv;
  io?: SettingsIo;
  prompt?: (question: string) => Promise<string>;
  write?: (line: string) => void;
} = {}): Promise<number> {
  const env = options.env ?? process.env;
  const io = options.io ?? defaultSettingsIo();
  const ask = options.prompt ?? io.ask;
  const write = options.write ?? io.write;
  let config = loadConfig(env);
  try {
    for (;;) {
      const settings = settingsFromConfig(config);
      write("Omarchy Dive settings");
      SETTING_KEYS.forEach((key, index) => {
        write("  " + String(index + 1).padStart(2, " ") + ") " + key + " = " + formatSettingValue(settings[key]));
      });
      write("  q) quit");
      const answer = (await ask("Choose a number or setting key: ")).trim();
      if (answer === "" || answer.toLowerCase() === "q" || answer.toLowerCase() === "quit") return 0;
      let key: string | undefined;
      const numeric = Number(answer);
      if (Number.isInteger(numeric) && numeric >= 1 && numeric <= SETTING_KEYS.length) {
        key = SETTING_KEYS[numeric - 1];
      } else if (isSettingKey(answer)) {
        key = answer;
      }
      if (!key) {
        write("Unknown choice: " + answer);
        continue;
      }
      const current = settings[key as SettingKey];
      const value = (await ask(key + " [" + formatSettingValue(current) + "]: ")).trim();
      if (value === "") continue;
      try {
        config = setSetting(key, value, env);
        write(key + " = " + formatSettingValue(getSetting(config, key)));
      } catch (error) {
        write("Invalid value: " + (error instanceof Error ? error.message : String(error)));
      }
    }
  } finally {
    io.close?.();
  }
}
