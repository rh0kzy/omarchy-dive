import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Config, ConfigError, PROVIDER_DEFAULTS, ProviderName, loadConfig } from "./config";
import { PROVIDER_PRESETS, ProviderAuthOptions, ProviderProtocol, inspectProviderCredentials } from "./provider";

export interface ProviderStatus {
  provider: ProviderName;
  current: boolean;
  protocol: ProviderProtocol;
  apiBaseUrl: string;
  model: string;
  available: boolean;
  credentialSource: string;
}

export async function listProviders(
  config: Config,
  options: ProviderAuthOptions = {},
): Promise<ProviderStatus[]> {
  const statuses: ProviderStatus[] = [];
  for (const provider of Object.keys(PROVIDER_DEFAULTS) as ProviderName[]) {
    const current = provider === config.provider;
    const defaults = PROVIDER_DEFAULTS[provider];
    const probeConfig: Config = {
      ...config,
      provider,
      apiBaseUrl: current ? config.apiBaseUrl : defaults.apiBaseUrl,
      apiKeyEnv: current ? config.apiKeyEnv : defaults.apiKeyEnv,
    };
    let available = false;
    let credentialSource = "error";
    try {
      const inspection = await inspectProviderCredentials(probeConfig, options);
      available = inspection.token !== null || !inspection.required;
      credentialSource = inspection.source;
    } catch {
      available = false;
      credentialSource = "error";
    }
    statuses.push({
      provider,
      current,
      protocol: PROVIDER_PRESETS[provider].protocol,
      apiBaseUrl: probeConfig.apiBaseUrl,
      model: current ? config.model : "",
      available,
      credentialSource,
    });
  }
  return statuses;
}

export async function useProvider(path: string, provider: ProviderName, model?: string): Promise<Config> {
  if (!Object.prototype.hasOwnProperty.call(PROVIDER_DEFAULTS, provider)) {
    throw new ConfigError(
      "Unknown provider: " +
        String(provider) +
        ". Choose one of: " +
        Object.keys(PROVIDER_DEFAULTS).join(", "),
    );
  }
  let nextModel: string | undefined;
  if (model !== undefined) {
    if (typeof model !== "string" || !model.trim()) throw new ConfigError("model must be a non-empty string");
    nextModel = model.trim();
  }
  let raw: Record<string, unknown> = {};
  if (existsSync(path)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      throw new ConfigError(
        "Failed to parse " + path + ": " + (error instanceof Error ? error.message : String(error)),
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ConfigError(path + " must contain a JSON object");
    }
    raw = { ...(parsed as Record<string, unknown>) };
  }
  raw.provider = provider;
  if (nextModel !== undefined) raw.model = nextModel;
  delete raw.apiBaseUrl;
  delete raw.apiKeyEnv;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + ".tmp-" + String(process.pid);
  writeFileSync(tmp, JSON.stringify(raw, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
  return loadConfig({ OMARCHY_DIVE_CONFIG: path } as NodeJS.ProcessEnv);
}

export function formatProviderList(statuses: ProviderStatus[]): string {
  return statuses
    .map((status) => {
      const marker = status.current ? "* " : "  ";
      const availability = status.available
        ? "available (" + status.credentialSource + ")"
        : "not configured";
      return (
        marker +
        status.provider.padEnd(18) +
        " " +
        status.protocol.padEnd(17) +
        " " +
        availability.padEnd(28) +
        " " +
        status.apiBaseUrl
      );
    })
    .join("\n");
}
