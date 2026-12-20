import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Config, PROVIDER_DEFAULTS, ProviderName } from "./config";
import { RunCommand, runCommand } from "./exec";
import { OpenCodeAuthError, readOpenCodeAuth, resolveOpenCodeToken } from "./opencode-auth";

export class ProviderAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderAuthError";
  }
}

export function isLocalApiBaseUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export type ProviderProtocol = "openai-compatible" | "anthropic";

export interface ProviderPreset {
  protocol: ProviderProtocol;
  apiBaseUrl: string;
  apiKeyEnv: string;
  envVars: string[];
  keyring: boolean;
  opencodeIds: string[];
  keyOptional: boolean;
}

function preset(
  provider: ProviderName,
  fields: Partial<ProviderPreset> & { protocol?: ProviderProtocol },
): ProviderPreset {
  const defaults = PROVIDER_DEFAULTS[provider];
  return {
    protocol: fields.protocol ?? "openai-compatible",
    apiBaseUrl: defaults.apiBaseUrl,
    apiKeyEnv: defaults.apiKeyEnv,
    envVars: fields.envVars ?? (defaults.apiKeyEnv ? [defaults.apiKeyEnv] : []),
    keyring: fields.keyring ?? false,
    opencodeIds: fields.opencodeIds ?? [provider],
    keyOptional: fields.keyOptional ?? false,
  };
}

export const PROVIDER_PRESETS: Record<ProviderName, ProviderPreset> = {
  opencode: preset("opencode", {}),
  openai: preset("openai", { keyring: true }),
  anthropic: preset("anthropic", { protocol: "anthropic", keyring: true }),
  google: preset("google", { envVars: ["GEMINI_API_KEY", "GOOGLE_API_KEY"], keyring: true, opencodeIds: ["google", "google-ai"] }),
  openrouter: preset("openrouter", { keyring: true }),
  deepseek: preset("deepseek", {}),
  fireworks: preset("fireworks", {}),
  minimax: preset("minimax", {}),
  synthetic: preset("synthetic", {}),
  zai: preset("zai", { envVars: ["ZAI_API_KEY", "ZHIPU_API_KEY"], opencodeIds: ["zai", "zhipuai"] }),
  mistral: preset("mistral", {}),
  xai: preset("xai", {}),
  groq: preset("groq", {}),
  ollama: preset("ollama", { envVars: ["OLLAMA_API_KEY"], keyOptional: true }),
  "openai-compatible": preset("openai-compatible", {}),
};

export interface ProviderAuthOptions {
  env?: NodeJS.ProcessEnv;
  run?: RunCommand;
  readFile?: (path: string) => string;
}

export type CredentialSource = "config-env" | "env" | "keyring" | "omarchy-agent" | "opencode-auth" | "none";

export interface CredentialInspection {
  token: string | null;
  source: CredentialSource;
  sourceDetail: string;
  required: boolean;
}

export interface ProviderCheckResult {
  ok: boolean;
  detail: string;
}

const DEFAULT_READ_FILE = (path: string): string => readFileSync(path, "utf8");

function isRequired(config: Config, currentPreset: ProviderPreset): boolean {
  if (currentPreset.keyOptional) return false;
  if (config.provider === "openai-compatible" && config.apiKeyEnv === "") return false;
  return true;
}

function envLookup(env: NodeJS.ProcessEnv, name: string): string {
  return (env[name] ?? "").trim();
}

function omarchyAgentsPath(env: NodeJS.ProcessEnv, provider: ProviderName): string {
  const home = env.HOME || homedir();
  const configRoot = env.XDG_CONFIG_HOME || join(home, ".config");
  return join(configRoot, "omarchy", "agents", provider + ".json");
}

function readAgentFileApiKey(
  env: NodeJS.ProcessEnv,
  provider: ProviderName,
  readFile: (path: string) => string,
): string {
  try {
    const parsed = JSON.parse(readFile(omarchyAgentsPath(env, provider))) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
    const apiKey = (parsed as { apiKey?: unknown }).apiKey;
    return typeof apiKey === "string" ? apiKey.trim() : "";
  } catch {
    return "";
  }
}

async function keyringToken(
  provider: ProviderName,
  run: RunCommand,
): Promise<string> {
  try {
    const result = await run("secret-tool", ["lookup", "service", "omarchy-voice", "provider", provider], {
      timeoutMs: 3000,
    });
    if (result.code !== 0 || result.timedOut) return "";
    return result.stdout.trim();
  } catch {
    return "";
  }
}

function usableOpenCodeEntry(entry: { value?: { access?: string; expires?: number } }): string {
  const token = entry.value?.access?.trim() ?? "";
  if (!token) return "";
  const expires = entry.value?.expires;
  if (typeof expires === "number" && expires > 0 && expires <= Date.now()) return "";
  return token;
}

async function openCodeTokenFor(
  provider: ProviderName,
  currentPreset: ProviderPreset,
  env: NodeJS.ProcessEnv,
  run: RunCommand,
): Promise<string> {
  if (provider === "opencode") {
    try {
      return (await resolveOpenCodeToken({ env, run })).trim();
    } catch (error) {
      if (error instanceof OpenCodeAuthError) return "";
      throw error;
    }
  }
  try {
    const entries = await readOpenCodeAuth({ env, run });
    const matching = entries.filter(
      (entry) => typeof entry.integrationID === "string" && currentPreset.opencodeIds.includes(entry.integrationID),
    );
    const ordered = [...matching.filter((entry) => entry.active === true), ...matching.filter((entry) => entry.active !== true)];
    for (const entry of ordered) {
      const token = usableOpenCodeEntry(entry);
      if (token) return token;
    }
    return "";
  } catch (error) {
    if (error instanceof OpenCodeAuthError) return "";
    throw error;
  }
}

export async function inspectProviderCredentials(
  config: Config,
  options: ProviderAuthOptions = {},
): Promise<CredentialInspection> {
  const env = options.env ?? process.env;
  const run = options.run ?? runCommand;
  const readFile = options.readFile ?? DEFAULT_READ_FILE;
  const currentPreset = PROVIDER_PRESETS[config.provider];
  const required = isRequired(config, currentPreset);

  if (config.apiKeyEnv) {
    const value = envLookup(env, config.apiKeyEnv);
    if (value) return { token: value, source: "config-env", sourceDetail: "env:" + config.apiKeyEnv, required };
  }
  if (config.provider !== "openai-compatible") {
    for (const name of currentPreset.envVars) {
      if (name === config.apiKeyEnv) continue;
      const value = envLookup(env, name);
      if (value) return { token: value, source: "env", sourceDetail: "env:" + name, required };
    }
  }

  if (currentPreset.keyring) {
    const token = await keyringToken(config.provider, run);
    if (token) {
      return {
        token,
        source: "keyring",
        sourceDetail: "keyring:omarchy-voice/" + config.provider,
        required,
      };
    }
  }

  const apiKey = readAgentFileApiKey(env, config.provider, readFile);
  if (apiKey) {
    return {
      token: apiKey,
      source: "omarchy-agent",
      sourceDetail: "omarchy/agents/" + config.provider + ".json",
      required,
    };
  }

  if (config.provider !== "openai-compatible" && config.provider !== "ollama") {
    const token = await openCodeTokenFor(config.provider, currentPreset, env, run);
    if (token) {
      return {
        token,
        source: "opencode-auth",
        sourceDetail: config.provider === "opencode" ? "opencode" : "opencode:" + config.provider,
        required,
      };
    }
  }

  return { token: null, source: "none", sourceDetail: "none", required };
}

function authHint(config: Config, currentPreset: ProviderPreset): string {
  const hints: string[] = [];
  if (config.apiKeyEnv) hints.push("set " + config.apiKeyEnv);
  for (const name of currentPreset.envVars) {
    if (name !== config.apiKeyEnv) hints.push("set " + name);
  }
  if (currentPreset.keyring) hints.push("store a key with Omarchy Voice (" + config.provider + ")");
  if (config.provider !== "openai-compatible" && config.provider !== "ollama") {
    hints.push("sign in with: " + config.provider + " via opencode auth login");
  }
  const tried = hints.length > 0 ? hints.join(", or ") : "configure an API key";
  return (
    "No API key for provider " +
    config.provider +
    ". Tried: " +
    tried +
    ", or ~/.config/omarchy/agents/" +
    config.provider +
    ".json. Use: omarchy-dive provider use " +
    config.provider +
    " <model>"
  );
}

export async function resolveProviderToken(
  config: Config,
  options: ProviderAuthOptions = {},
): Promise<string | null> {
  const inspection = await inspectProviderCredentials(config, options);
  if (inspection.token) return inspection.token;
  if (inspection.required) throw new ProviderAuthError(authHint(config, PROVIDER_PRESETS[config.provider]));
  return null;
}

export async function checkProvider(
  config: Config,
  options: ProviderAuthOptions & { fetchImpl?: typeof fetch } = {},
): Promise<ProviderCheckResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const currentPreset = PROVIDER_PRESETS[config.provider];
  let token: string | null;
  try {
    token = await resolveProviderToken(config, options);
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof OpenCodeAuthError || error instanceof ProviderAuthError
        ? error.message
        : "Provider check failed: " + (error instanceof Error ? error.message : String(error)),
    };
  }
  const headers: Record<string, string> = {};
  if (currentPreset.protocol === "anthropic") {
    if (token) headers["x-api-key"] = token;
    headers["anthropic-version"] = "2023-06-01";
  } else if (token) {
    headers.Authorization = "Bearer " + token;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetchImpl(config.apiBaseUrl + "/models", {
      headers,
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      return { ok: false, detail: "provider " + config.provider + " models request failed: HTTP " + response.status };
    }
    let parsed: {
      data?: Array<{ id?: string; name?: string; display_name?: string }>;
      models?: Array<{ id?: string; name?: string; model?: string; display_name?: string }>;
    };
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      return { ok: false, detail: "provider " + config.provider + " models response was not valid JSON" };
    }
    const list: Array<{ id?: string; name?: string; display_name?: string }> =
      parsed.data ??
      parsed.models?.map((m) => ({
        id: m.id ?? m.name ?? m.model,
        name: m.name ?? m.display_name ?? m.id ?? m.model,
        display_name: m.display_name,
      })) ??
      [];
    const model = list.find((m) => m.id === config.model);
    return model
      ? {
          ok: true,
          detail: "provider=" + config.provider + ", model=" + model.id + " (" + (model.display_name ?? model.name ?? "unknown name") + ")",
        }
      : { ok: false, detail: "provider=" + config.provider + ", model=" + config.model + " not listed" };
  } catch (error) {
    return { ok: false, detail: "Provider check failed: " + (error instanceof Error ? error.message : String(error)) };
  } finally {
    clearTimeout(timer);
  }
}
