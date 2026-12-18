import { RunCommand, runCommand } from "./exec";

export class OpenCodeAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenCodeAuthError";
  }
}

export interface OpenCodeAuthEntry {
  integrationID?: string;
  active?: boolean;
  label?: string;
  value?: { access?: string; expires?: number; type?: string; metadata?: Record<string, unknown> };
}

export async function readOpenCodeAuth(
  options: { env?: NodeJS.ProcessEnv; run?: RunCommand } = {},
): Promise<OpenCodeAuthEntry[]> {
  const run = options.run ?? runCommand;
  const exported = await run("opencode", ["auth", "export"], { timeoutMs: 8000 });
  if (exported.code !== 0 || exported.timedOut) {
    throw new OpenCodeAuthError(
      "Could not read OpenCode credentials (run: opencode auth login): " + (exported.stderr.trim() || exported.error || "command failed"),
    );
  }
  let entries: unknown;
  try {
    entries = JSON.parse(exported.stdout);
  } catch {
    throw new OpenCodeAuthError("Could not parse OpenCode credentials export; run: opencode auth login");
  }
  if (Array.isArray(entries)) return entries as OpenCodeAuthEntry[];
  if (entries && typeof entries === "object") return Object.values(entries as Record<string, OpenCodeAuthEntry>);
  return [];
}

export async function resolveOpenCodeToken(options: { env?: NodeJS.ProcessEnv; run?: RunCommand } = {}): Promise<string> {
  const env = options.env ?? process.env;
  const envKey = env.OPENCODE_API_KEY?.trim();
  if (envKey) return envKey;

  const entries = await readOpenCodeAuth(options);
  const opencode = entries.filter((entry) => entry?.integrationID === "opencode");
  const active = opencode.find((entry) => entry.active === true) ?? opencode[0];
  const token = active?.value?.access?.trim();
  const expires = active?.value?.expires;
  if (expires && typeof expires === "number" && expires > 0 && expires <= Date.now()) {
    throw new OpenCodeAuthError("OpenCode account token is expired; run opencode auth login or set OPENCODE_API_KEY");
  }
  if (!token) throw new OpenCodeAuthError("No active OpenCode account token found; set OPENCODE_API_KEY or run: opencode auth login");
  return token;
}
