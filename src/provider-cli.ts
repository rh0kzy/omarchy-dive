import {
  Config,
  ConfigError,
  PROVIDER_DEFAULTS,
  ProviderName,
  loadConfig,
  readConfigObject,
  writeConfigObject,
} from "./config";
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

export function applyProviderToRaw(
  raw: Record<string, unknown>,
  provider: ProviderName,
  model?: string,
): Record<string, unknown> {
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
  const next: Record<string, unknown> = { ...raw, provider };
  if (nextModel !== undefined) next.model = nextModel;
  delete next.apiBaseUrl;
  delete next.apiKeyEnv;
  return next;
}

export async function useProvider(path: string, provider: ProviderName, model?: string): Promise<Config> {
  const raw = readConfigObject(path);
  const next = applyProviderToRaw(raw, provider, model);
  writeConfigObject(path, next);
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
