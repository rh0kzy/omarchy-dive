import { Config } from "./config";
import { RunCommand } from "./exec";
import { resolveOpenCodeToken } from "./opencode-auth";

export class ProviderAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderAuthError";
  }
}

export interface ProviderAuthOptions {
  env?: NodeJS.ProcessEnv;
  run?: RunCommand;
}

export async function resolveProviderToken(config: Config, options: ProviderAuthOptions = {}): Promise<string | null> {
  if (config.provider === "opencode") {
    return resolveOpenCodeToken(options);
  }
  if (!config.apiKeyEnv) return null;
  const env = options.env ?? process.env;
  const key = env[config.apiKeyEnv]?.trim();
  if (!key) {
    throw new ProviderAuthError(
      "No API key in " + config.apiKeyEnv + " for provider " + config.provider + " (set " + config.apiKeyEnv + " or config.apiKeyEnv)",
    );
  }
  return key;
}
