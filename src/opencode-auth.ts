import { RunCommand, runCommand } from "./exec";

export class OpenCodeAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenCodeAuthError";
  }
}

interface AuthExportEntry {
  integrationID?: string;
  active?: boolean;
  value?: { access?: string; expires?: number; metadata?: Record<string, unknown> };
}

export async function resolveOpenCodeToken(options: { env?: NodeJS.ProcessEnv; run?: RunCommand } = {}): Promise<string> {
  const env = options.env ?? process.env;
  const run = options.run ?? runCommand;
  const envKey = env.OPENCODE_API_KEY?.trim();
  if (envKey) return envKey;

  const exported = await run("opencode", ["auth", "export"], { timeoutMs: 8000 });
  if (exported.code !== 0 || exported.timedOut) {
    throw new OpenCodeAuthError("No OPENCODE_API_KEY set and could not read OpenCode credentials (run: opencode auth login)");
  }
  let entries: unknown;
  try {
    entries = JSON.parse(exported.stdout);
  } catch {
    throw new OpenCodeAuthError("Could not parse OpenCode credentials export; set OPENCODE_API_KEY or run: opencode auth login");
  }
  const list: AuthExportEntry[] = Array.isArray(entries)
    ? entries
    : entries && typeof entries === "object"
      ? Object.values(entries as Record<string, AuthExportEntry>)
      : [];
  const opencode = list.filter((entry) => entry?.integrationID === "opencode");
  const active = opencode.find((entry) => entry.active === true) ?? opencode[0];
  const token = active?.value?.access?.trim();
  const expires = active?.value?.expires;
  if (expires && typeof expires === "number" && expires > 0 && expires <= Date.now()) {
    throw new OpenCodeAuthError("OpenCode account token is expired; run opencode auth login or set OPENCODE_API_KEY");
  }
  if (!token) throw new OpenCodeAuthError("No active OpenCode account token found; set OPENCODE_API_KEY or run: opencode auth login");
  return token;
}
