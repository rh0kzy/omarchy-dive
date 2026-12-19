import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Actuator } from "./actuator";
import { Config, getPaths, loadConfig } from "./config";
import { RunCommand, runCommand } from "./exec";
import {
  VoiceConfigError,
  VoiceEngineConfig,
  addVocabulary,
  applySettingsPatch,
  getSettingValue,
  loadVoiceConfig,
  removeVocabulary,
  saveVoiceConfig,
  settingsList,
  updateVoiceConfig,
  validateSettingsPatch,
  vocabularyEntries,
} from "./voice-config";

export interface DictationContextLike {
  application?: string;
  windowTitle?: string;
  browserHost?: string;
  browserUrl?: string;
  source?: "dictation" | "typed-text";
}

export interface VoiceAutoStopLike {
  enabled: boolean;
  silenceMs: number;
  speechRmsThreshold: number;
  silenceRmsThreshold: number;
}

export interface StartOptionsLike {
  raw?: boolean;
  print?: boolean;
  autoStop?: VoiceAutoStopLike;
  context?: DictationContextLike;
}

export interface VoiceStartResultLike {
  id?: string;
  state?: string;
  [key: string]: unknown;
}

export interface VoiceHealthLike {
  status?: string;
  version?: string;
  model?: { id?: string; name?: string; ready?: boolean };
  audio?: { available?: boolean; microphone?: string | null };
  dictation?: { state?: string; id?: string | null };
  cleanup?: { installed?: boolean; ready?: boolean; downloading?: boolean };
  [key: string]: unknown;
}

export type VoiceStopResultLike =
  | {
      status: "ok";
      transcript: string;
      rawTranscript?: string;
      durationMs?: number;
      entryId?: number;
      processing?: unknown;
    }
  | { status: "no-speech" }
  | { status: "error"; message: string };

export interface VoiceEventLike {
  type: string;
  [key: string]: unknown;
}

export interface ModelPrepareEventLike {
  status?: string;
  state?: string;
  type?: string;
  event?: string;
  percent?: number;
  progress?: number;
  message?: string;
  error?: unknown;
  [key: string]: unknown;
}

export interface VoiceCliClient {
  health(): Promise<VoiceHealthLike>;
  request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<T>;
  start(options?: StartOptionsLike): Promise<VoiceStartResultLike>;
  stopAndTranscribe(options?: { print?: boolean; timeoutMs?: number }): Promise<VoiceStopResultLike>;
  cancel(): Promise<unknown>;
  subscribe?(handler: (event: VoiceEventLike) => void): () => void;
  prepareModel?(
    id: string,
    language: string | undefined,
    onEvent: (event: ModelPrepareEventLike | unknown) => void,
  ): Promise<void>;
  streamSse?(method: string, path: string, onEvent: (event: unknown) => void): Promise<void>;
}

export interface VoiceCliPaths {
  voiceConfigPath: string;
  voiceDiscovery?: string;
  runtimeDir?: string;
  dataDir?: string;
  modelsDir?: string;
  historyPath?: string;
  rewriteDiscovery?: string;
  transformsDir?: string;
  configDir?: string;
  configPath?: string;
  statePath?: string;
  controlSocket?: string;
  stateDir?: string;
  auditPath?: string;
  [key: string]: unknown;
}

export interface VoiceMigrateOptions {
  paths?: VoiceCliPaths;
  env?: NodeJS.ProcessEnv;
  stdout?: (s: string) => void;
}

export interface VoiceCliDeps {
  client: VoiceCliClient;
  paths: VoiceCliPaths;
  config: Config;
  typeText: (text: string) => Promise<void>;
  run: RunCommand;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  spawnTranscribe?: (args: string[]) => Promise<number>;
  migrateHex?: (options?: VoiceMigrateOptions) => Promise<unknown>;
  getContext?: () => Promise<DictationContextLike>;
  waitForSignal?: () => Promise<void>;
  which?: (cmd: string) => string | null;
  env?: NodeJS.ProcessEnv;
  home?: string;
  readFile?: (path: string) => string;
  readStdin?: () => Promise<string>;
  ensureClient?: () => Promise<void>;
  dictationTimeoutMs?: number;
}

const VOICE_HELP = [
  "Usage: omarchy-dive voice <command> [args]",
  "",
  "Commands:",
  "  status [--json]                 Show voice engine and dictation status",
  "  dictate start [--raw] [--print] Start a dictation and wait for its result",
  "  dictate stop [--print]          Stop the active dictation",
  "  dictate toggle [--raw] [--print] Start or stop depending on state",
  "  dictate cancel                  Cancel the active dictation",
  "  paste-last [--print]            Type or print the latest history entry",
  "  transcribe <file> [--model id] [--language lang] [--timestamps none|segment|word] [--json]",
  "  model list [--json]             List speech models",
  "  model use <id> [--language L]   Select an installed model",
  "  model switch <id> [--language L] Prepare a model and select it",
  "  model install [id] [--language L] Prepare a model and select it",
  "  model cancel                    Cancel model preparation",
  "  model import <path> [--name N]  Import a custom GGUF model",
  "  model rename <id> <name>        Rename a model",
  "  model repair <id>               Repair a model",
  "  model remove <id>               Remove a model that is not selected",
  "  model status|devices [--json]   Show audio devices and current model",
  "  vocabulary list [--json]        List shared vocabulary entries",
  "  vocabulary add <term> [--sounds-like a,b]  Add a vocabulary term",
  "  vocabulary remove <term>        Remove a vocabulary term (case-insensitive)",
  "  history [search <query>] [--limit N] [--json]  Search dictation history",
  "  history clear --yes             Delete dictation history",
  "  settings list [--json]          Show supported voice settings",
  "  settings get <key|prefix> [--json]  Read a voice setting",
  "  settings set <key> <value> [--json] Update a voice setting",
  "  settings apply <file|-> [--json]    Apply a JSON settings patch atomically",
  "  commands init|check|trust [--json]  Manage transform commands",
  "  migrate-hex [--json]            Import Hex settings, models and history",
  "  service ensure|start|restart|stop    Control omarchy-dive-voice.service",
  "  help                            Show this help",
].join("\n");

const STATUS_USAGE = "omarchy-dive voice status [--json]";
const DICTATE_USAGE = "omarchy-dive voice dictate <start|stop|toggle|cancel> [args]";
const PASTE_LAST_USAGE = "omarchy-dive voice paste-last [--print]";
const TRANSCRIBE_USAGE =
  "omarchy-dive voice transcribe <file> [--model id] [--language lang] [--timestamps none|segment|word] [--json]";
const MODEL_USAGE =
  "omarchy-dive voice model <list|use|switch|install|cancel|import|rename|repair|remove|status|devices> [args]";
const VOCABULARY_USAGE = "omarchy-dive voice vocabulary <list|add|remove> [args]";
const HISTORY_USAGE = "omarchy-dive voice history [search <query>] [--limit N] [--json]";
const SETTINGS_USAGE = "omarchy-dive voice settings <list|get|set|apply> [args]";
const COMMANDS_USAGE = "omarchy-dive voice commands <init|check|trust> [--json]";
const MIGRATE_USAGE = "omarchy-dive voice migrate-hex [--json]";
const SERVICE_USAGE = "omarchy-dive voice service ensure|start|restart|stop";

export function voiceHelpText(): string {
  return VOICE_HELP;
}

const CLIENT_COMMANDS = new Set(["status", "dictate", "paste-last", "model", "history", "commands"]);

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

interface RawEngineClient {
  health(): Promise<VoiceHealthLike>;
  request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<T>;
  start(options?: StartOptionsLike): Promise<VoiceStartResultLike>;
  stopAndTranscribe(options?: { print?: boolean; timeoutMs?: number }): Promise<VoiceStopResultLike>;
  cancel(): Promise<unknown>;
  subscribe?(handler: (event: VoiceEventLike) => void): () => void;
  prepareModel?(
    id: string,
    language: string | undefined,
    onEvent: (event: ModelPrepareEventLike | unknown) => void,
  ): Promise<void>;
}

interface ParsedArgs {
  flags: Set<string>;
  values: Record<string, string>;
  positionals: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function resolveVoicePaths(
  env: NodeJS.ProcessEnv = process.env,
  base: Partial<{
    configDir: string;
    configPath: string;
    runtimeDir: string;
    statePath: string;
    controlSocket: string;
    stateDir: string;
    auditPath: string;
  }> = {},
): VoiceCliPaths {
  const paths = getPaths(env);
  const configDir = base.configDir ?? paths.configDir;
  const runtimeDir = base.runtimeDir ?? paths.runtimeDir;
  const home = env.HOME || homedir();
  const dataHome = env.XDG_DATA_HOME || join(home, ".local", "share");
  const dataDir = env.OMARCHY_DIVE_DATA_DIR || join(dataHome, "omarchy-dive");
  const stateDir = base.stateDir ?? paths.stateDir;
  return {
    configDir,
    configPath: base.configPath ?? env.OMARCHY_DIVE_CONFIG ?? join(configDir, "dive.json"),
    runtimeDir,
    statePath: base.statePath ?? join(runtimeDir, "state.json"),
    controlSocket: base.controlSocket ?? join(runtimeDir, "control.sock"),
    stateDir,
    auditPath: base.auditPath ?? env.OMARCHY_DIVE_AUDIT_PATH ?? join(stateDir, "audit.jsonl"),
    voiceConfigPath: env.OMARCHY_DIVE_VOICE_CONFIG || join(configDir, "dive-voice.json"),
    dataDir,
    modelsDir: join(dataDir, "models"),
    historyPath: join(dataDir, "history.json"),
    voiceDiscovery: env.OMARCHY_DIVE_VOICE_DISCOVERY || join(runtimeDir, "voice.json"),
    rewriteDiscovery: join(runtimeDir, "rewrite.json"),
    transformsDir: join(configDir, "dive"),
  };
}

async function createLazyEngineClient(
  env: NodeJS.ProcessEnv,
  paths: VoiceCliPaths,
): Promise<VoiceCliClient> {
  const enginePath = join(import.meta.dir, "voice-engine.ts");
  const engineModule = (await import(enginePath)) as {
    VoiceEngineClient?: new (options: { env?: NodeJS.ProcessEnv; paths?: unknown }) => RawEngineClient;
  };
  const EngineClient = engineModule.VoiceEngineClient;
  if (typeof EngineClient !== "function") {
    throw new Error("voice engine client is unavailable (src/voice-engine.ts)");
  }
  const raw = new EngineClient({ env, paths });
  return wrapEngineClient(raw, paths);
}

export async function createDefaultVoiceCliDeps(): Promise<VoiceCliDeps> {
  const env = process.env;
  const basePaths = getPaths(env);
  const paths = resolveVoicePaths(env, basePaths);
  const run = runCommand;
  const actuator = new Actuator({ run });
  let cachedConfig: Config | undefined;
  let cachedClient: VoiceCliClient | undefined;
  let clientPromise: Promise<VoiceCliClient> | undefined;

  const ensureClient = async (): Promise<void> => {
    if (cachedClient) return;
    if (!clientPromise) clientPromise = createLazyEngineClient(env, paths);
    cachedClient = await clientPromise;
  };

  const lazyClient = new Proxy({} as VoiceCliClient, {
    get(_target, property) {
      if (property === "then") return undefined;
      return (...args: unknown[]) => {
        return ensureClient().then(() => {
          const client = cachedClient as VoiceCliClient;
          const value = (client as unknown as Record<PropertyKey, unknown>)[property];
          if (typeof value !== "function") return value;
          return (value as (...callArgs: unknown[]) => unknown).apply(client, args);
        });
      };
    },
  });

  return {
    get client(): VoiceCliClient {
      return cachedClient ?? lazyClient;
    },
    paths,
    get config(): Config {
      if (!cachedConfig) cachedConfig = loadConfig(env);
      return cachedConfig;
    },
    typeText: async (text) => {
      await actuator.type(text);
    },
    run,
    stdout: (s) => {
      process.stdout.write(s);
    },
    stderr: (s) => {
      process.stderr.write(s);
    },
    getContext: () => defaultActiveWindowContext(run),
    env,
    home: env.HOME || homedir(),
    ensureClient,
    migrateHex: async (options) => {
      const migrationPath = join(import.meta.dir, "..", "scripts", "migrate-hex.ts");
      const migrationModule = (await import(migrationPath)) as {
        migrateHex?: (options?: unknown) => Promise<unknown>;
      };
      if (typeof migrationModule.migrateHex !== "function") {
        throw new Error("Hex migration is unavailable (scripts/migrate-hex.ts)");
      }
      return migrationModule.migrateHex({
        paths: options?.paths ?? paths,
        env: options?.env ?? env,
        stdout:
          options?.stdout ??
          ((s: string) => {
            process.stdout.write(s);
          }),
      });
    },
  };
}

function wrapEngineClient(raw: RawEngineClient, paths: VoiceCliPaths): VoiceCliClient {
  const client: VoiceCliClient = {
    health: () => raw.health(),
    request: (method, path, body, opts) => raw.request(method, path, body, opts),
    start: async (options) => {
      const result = await raw.start(options);
      if (!isPlainObject(result)) return {};
      const parsed: VoiceStartResultLike = { ...result };
      if (typeof result.id === "string") parsed.id = result.id;
      if (typeof result.state === "string") parsed.state = result.state;
      return parsed;
    },
    stopAndTranscribe: (options) => raw.stopAndTranscribe(options),
    cancel: () => raw.cancel(),
  };
  if (typeof raw.subscribe === "function") {
    client.subscribe = (handler) => raw.subscribe!(handler);
  }
  client.prepareModel = async (id, language, onEvent) => {
    if (typeof raw.prepareModel === "function") {
      await raw.prepareModel(id, language, onEvent);
      return;
    }
    await streamModelPrepareSse(paths, id, language, (event) => onEvent(event));
  };
  client.streamSse = async (method, path, onEvent) => {
    await streamSseRequest(paths, method, path, onEvent);
  };
  return client;
}

function sseBlockData(block: string): string | null {
  const dataLines: string[] = [];
  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("data:")) {
      let value = line.slice(5);
      if (value.startsWith(" ")) value = value.slice(1);
      dataLines.push(value);
    }
  }
  if (dataLines.length === 0) return null;
  return dataLines.join("\n");
}

function parseSseBlock(block: string): unknown | null {
  const data = sseBlockData(block);
  if (data === null) return null;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return data;
  }
}

async function consumeSseResponse(
  response: Response,
  onEvent: (event: unknown) => void,
): Promise<void> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!response.body || !contentType.includes("text/event-stream")) {
    const text = await response.text();
    if (!text.trim()) return;
    if (!contentType.includes("text/event-stream")) {
      try {
        handlePrepareEvent(JSON.parse(text) as unknown, onEvent);
        return;
      } catch (error) {
        if (error instanceof SyntaxError) {
          // fall through to SSE-ish line parsing below
        } else {
          throw error;
        }
      }
    }
    for (const block of text.replace(/\r\n/g, "\n").split("\n\n")) {
      const event = parseSseBlock(block);
      if (event !== null) handlePrepareEvent(event, onEvent);
    }
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const event = parseSseBlock(block);
        if (event !== null) handlePrepareEvent(event, onEvent);
        boundary = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const event = parseSseBlock(buffer);
      if (event !== null) handlePrepareEvent(event, onEvent);
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore cancel errors
    }
  }
}

async function streamSseRequest(
  paths: VoiceCliPaths,
  method: string,
  path: string,
  onEvent: (event: unknown) => void,
): Promise<void> {
  const discoveryPath = paths.voiceDiscovery;
  if (!discoveryPath) throw new Error("voice discovery path is not configured");
  let discovery: unknown;
  try {
    discovery = JSON.parse(readFileSync(discoveryPath, "utf8")) as unknown;
  } catch {
    throw new Error(
      "voice service is not running (missing discovery file; run: systemctl --user start omarchy-dive-voice.service)",
    );
  }
  if (!isPlainObject(discovery) || typeof discovery.port !== "number" || typeof discovery.token !== "string" || !discovery.token) {
    throw new Error("voice discovery file is invalid: " + discoveryPath);
  }
  const url = "http://127.0.0.1:" + String(discovery.port) + path;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { Authorization: "Bearer " + discovery.token, Accept: "text/event-stream" },
    });
  } catch (error) {
    throw new Error(
      "voice service is not running (run: systemctl --user start omarchy-dive-voice.service): " + errorMessage(error),
    );
  }
  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.text()).slice(0, 300).trim();
    } catch {
      // ignore body read failure
    }
    throw new Error("voice request failed: HTTP " + String(response.status) + (detail ? " " + detail : ""));
  }
  await consumeSseResponse(response, onEvent);
}

async function streamModelPrepareSse(
  paths: VoiceCliPaths,
  id: string,
  language: string | undefined,
  onEvent: (event: unknown) => void,
): Promise<void> {
  const query = language !== undefined ? "?language=" + encodeURIComponent(language) : "";
  const path = "/models/" + encodeURIComponent(id) + "/prepare" + query;
  await streamSseRequest(paths, "POST", path, onEvent);
}

function prepareEventFailure(event: unknown): string | undefined {
  if (typeof event === "string") {
    const lower = event.trim().toLowerCase();
    if (lower === "error" || lower === "failed") return "prepare failed";
    return undefined;
  }
  if (!isPlainObject(event)) return undefined;
  const rawStatus = event.status ?? event.state ?? event.type ?? event.event;
  const status = typeof rawStatus === "string" ? rawStatus.toLowerCase() : "";
  if (status === "error" || status === "failed") {
    if (typeof event.message === "string" && event.message) return event.message;
    if (typeof event.error === "string" && event.error) return event.error;
    return "prepare failed";
  }
  if (event.error !== undefined && event.error !== null && event.error !== false) {
    return typeof event.error === "string" ? event.error : errorMessage(event.error);
  }
  return undefined;
}

function describePrepareEvent(event: unknown): string {
  if (typeof event === "string") return event;
  if (isPlainObject(event)) {
    const parts: string[] = [];
    const rawStatus = event.status ?? event.state ?? event.type ?? event.event;
    if (typeof rawStatus === "string" && rawStatus) parts.push(rawStatus);
    const percent = event.percent ?? event.progress;
    if (typeof percent === "number" && Number.isFinite(percent)) parts.push(String(Math.round(percent)) + "%");
    if (typeof event.message === "string" && event.message) parts.push(event.message);
    if (parts.length > 0) return parts.join(" ");
  }
  try {
    const text = JSON.stringify(event);
    return text === undefined ? String(event) : text;
  } catch {
    return String(event);
  }
}

function prepareEventLabel(event: unknown): string {
  if (typeof event === "string") return event.trim().toLowerCase();
  if (!isPlainObject(event)) return "";
  const raw = event.status ?? event.state ?? event.type ?? event.event;
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

function prepareEventSucceeded(event: unknown): boolean {
  const label = prepareEventLabel(event);
  return (
    label === "ok" ||
    label === "success" ||
    label === "done" ||
    label === "complete" ||
    label === "completed" ||
    label === "ready"
  );
}

function handlePrepareEvent(event: unknown, onEvent: (event: unknown) => void): void {
  const failure = prepareEventFailure(event);
  onEvent(event);
  if (failure !== undefined) throw new Error("model prepare failed: " + failure);
}

function parseCommandArgs(
  args: string[],
  usage: string,
  allowedFlags: string[] = [],
  allowedValues: string[] = [],
): ParsedArgs {
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] as string;
    if (arg === "--") {
      for (let rest = index + 1; rest < args.length; rest++) positionals.push(args[rest] as string);
      break;
    }
    if (arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      const name = equals >= 0 ? arg.slice(0, equals) : arg;
      if (allowedValues.includes(name)) {
        let value: string;
        if (equals >= 0) {
          value = arg.slice(equals + 1);
        } else {
          const next = args[index + 1];
          if (next === undefined || next.startsWith("--")) {
            throw new UsageError("Missing value for " + name + "\nUsage: " + usage);
          }
          value = next;
          index++;
        }
        values[name] = value;
        continue;
      }
      if (allowedFlags.includes(name)) {
        if (equals >= 0) throw new UsageError("Option " + name + " does not take a value\nUsage: " + usage);
        flags.add(name);
        continue;
      }
      throw new UsageError("Unknown option: " + name + "\nUsage: " + usage);
    }
    positionals.push(arg);
  }
  return { flags, values, positionals };
}

function parseOptionalLanguage(raw: string | undefined, usage: string): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) throw new UsageError("Missing value for --language\nUsage: " + usage);
  return trimmed;
}

export async function runVoiceCli(argv: string[], deps: VoiceCliDeps): Promise<number> {
  try {
    if (argv.length === 0) {
      deps.stderr("Usage: omarchy-dive voice <command> [args]\nRun 'omarchy-dive voice help' for the command list.\n");
      return 2;
    }
    const [group, ...rest] = argv;
    if (group === "help" || group === "--help" || group === "-h") {
      deps.stdout(VOICE_HELP + "\n");
      return 0;
    }
    if (rest.includes("--help") || rest.includes("-h")) {
      deps.stdout(VOICE_HELP + "\n");
      return 0;
    }
    if (CLIENT_COMMANDS.has(String(group)) && typeof deps.ensureClient === "function") {
      await deps.ensureClient();
    }
    switch (group) {
      case "status":
        return await commandStatus(rest, deps);
      case "dictate":
        return await commandDictate(rest, deps);
      case "paste-last":
        return await commandPasteLast(rest, deps);
      case "transcribe":
        return await commandTranscribe(rest, deps);
      case "model":
        return await commandModel(rest, deps);
      case "vocabulary":
        return await commandVocabulary(rest, deps);
      case "history":
        return await commandHistory(rest, deps);
      case "settings":
        return await commandSettings(rest, deps);
      case "commands":
        return await commandCommands(rest, deps);
      case "migrate-hex":
        return await commandMigrateHex(rest, deps);
      case "service":
        return await commandService(rest, deps);
      default:
        deps.stderr("Unknown voice command: " + String(group) + "\nRun 'omarchy-dive voice help' for usage.\n");
        return 2;
    }
  } catch (error) {
    if (error instanceof UsageError) {
      deps.stderr(error.message + "\n");
      return 2;
    }
    if (error instanceof VoiceConfigError) {
      deps.stderr("voice config error: " + error.message + "\n");
      return 1;
    }
    deps.stderr(errorMessage(error) + "\n");
    return 1;
  }
}

async function commandStatus(args: string[], deps: VoiceCliDeps): Promise<number> {
  const parsed = parseCommandArgs(args, STATUS_USAGE, ["--json"]);
  if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + STATUS_USAGE);
  const health = await deps.client.health();
  if (parsed.flags.has("--json")) {
    deps.stdout(JSON.stringify(health, null, 2) + "\n");
    return 0;
  }
  const config = loadVoiceConfig(deps.paths.voiceConfigPath);
  const modelId =
    typeof health?.model?.id === "string" && health.model.id ? health.model.id : config.transcription.model;
  const modelName = typeof health?.model?.name === "string" ? health.model.name.trim() : "";
  const dictationState =
    typeof health?.dictation?.state === "string" && health.dictation.state ? health.dictation.state : "idle";
  const status = typeof health?.status === "string" && health.status ? health.status : "ok";
  deps.stdout(
    "voice=" +
      status +
      " model=" +
      modelId +
      (modelName ? " (" + modelName + ")" : "") +
      " language=" +
      config.transcription.language +
      " dictation=" +
      dictationState +
      "\n",
  );
  return 0;
}

async function commandDictate(args: string[], deps: VoiceCliDeps): Promise<number> {
  const [sub, ...rest] = args;
  if (!sub) throw new UsageError("Usage: " + DICTATE_USAGE);
  if (sub === "start") {
    const usage = "omarchy-dive voice dictate start [--raw] [--print]";
    const parsed = parseCommandArgs(rest, usage, ["--raw", "--print"]);
    if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + usage);
    return await runDictationStart(parsed.flags.has("--raw"), parsed.flags.has("--print"), deps);
  }
  if (sub === "stop") {
    const usage = "omarchy-dive voice dictate stop [--print]";
    const parsed = parseCommandArgs(rest, usage, ["--print"]);
    if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + usage);
    return await runDictationStop(parsed.flags.has("--print"), deps);
  }
  if (sub === "toggle") {
    const usage = "omarchy-dive voice dictate toggle [--raw] [--print]";
    const parsed = parseCommandArgs(rest, usage, ["--raw", "--print"]);
    if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + usage);
    const health = await deps.client.health();
    const state = health?.dictation?.state;
    if (state === "listening") return await runDictationStop(parsed.flags.has("--print"), deps);
    return await runDictationStart(parsed.flags.has("--raw"), parsed.flags.has("--print"), deps);
  }
  if (sub === "cancel") {
    const usage = "omarchy-dive voice dictate cancel";
    const parsed = parseCommandArgs(rest, usage);
    if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + usage);
    await deps.client.cancel();
    deps.stdout("dictation cancelled\n");
    return 0;
  }
  throw new UsageError("Unknown dictate command: " + sub + "\nUsage: " + DICTATE_USAGE);
}

function voiceAutoStop(config: Config): VoiceAutoStopLike {
  return {
    enabled: config.voice.autoStopOnSilence,
    silenceMs: config.voice.silenceMs,
    speechRmsThreshold: config.voice.speechRmsThreshold,
    silenceRmsThreshold: config.voice.silenceRmsThreshold,
  };
}

function extractId(value: unknown): string | undefined {
  if (!isPlainObject(value)) return undefined;
  if (typeof value.id === "string") return value.id;
  if (typeof value.dictationId === "string") return value.dictationId;
  if (isPlainObject(value.dictation) && typeof value.dictation.id === "string") return value.dictation.id;
  return undefined;
}

async function defaultActiveWindowContext(run: RunCommand): Promise<DictationContextLike> {
  const context: DictationContextLike = { source: "dictation" };
  try {
    const result = await run("hyprctl", ["activewindow", "-j"], { timeoutMs: 500 });
    if (result.timedOut || result.code !== 0 || !result.stdout.trim()) return context;
    const parsed = JSON.parse(result.stdout) as unknown;
    if (!isPlainObject(parsed)) return context;
    if (typeof parsed.class === "string" && parsed.class.trim()) context.application = parsed.class.trim();
    if (typeof parsed.title === "string" && parsed.title.trim()) context.windowTitle = parsed.title.trim();
  } catch {
    // context is best effort
  }
  return context;
}

function voiceEventErrorMessage(event: VoiceEventLike): string {
  if (typeof event.message === "string" && event.message.trim()) return event.message.trim();
  if (typeof event.error === "string" && event.error.trim()) return event.error.trim();
  if (isPlainObject(event.error)) {
    if (typeof event.error.message === "string" && event.error.message.trim()) return event.error.message.trim();
    try {
      const text = JSON.stringify(event.error);
      if (text && text !== "{}") return text;
    } catch {
      // ignore serialization failure
    }
  }
  return "voice engine error";
}

function dictationWaitTimeoutMs(deps: VoiceCliDeps): number {
  if (
    typeof deps.dictationTimeoutMs === "number" &&
    Number.isFinite(deps.dictationTimeoutMs) &&
    deps.dictationTimeoutMs > 0
  ) {
    return deps.dictationTimeoutMs;
  }
  const voiceConfig = deps.config.voice as unknown as { stopTimeoutMs?: unknown };
  if (
    typeof voiceConfig.stopTimeoutMs === "number" &&
    Number.isFinite(voiceConfig.stopTimeoutMs) &&
    voiceConfig.stopTimeoutMs > 0
  ) {
    return voiceConfig.stopTimeoutMs;
  }
  return 65000;
}

function createTerminationWatcher(): { promise: Promise<void>; dispose: () => void } {
  let resolvePromise: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  const handler = (): void => {
    if (resolvePromise) resolvePromise();
  };
  process.once("SIGINT", handler);
  process.once("SIGTERM", handler);
  const dispose = (): void => {
    process.off("SIGINT", handler);
    process.off("SIGTERM", handler);
  };
  return { promise, dispose };
}

async function cancelQuietly(deps: VoiceCliDeps): Promise<void> {
  try {
    await deps.client.cancel();
  } catch {
    // best effort
  }
}

async function runDictationStart(raw: boolean, print: boolean, deps: VoiceCliDeps): Promise<number> {
  const autoStop = voiceAutoStop(deps.config);
  const context = deps.getContext ? await deps.getContext() : await defaultActiveWindowContext(deps.run);
  let unsubscribe: (() => void) | undefined;
  let activeId: string | undefined;
  let activeIdReady = false;
  const pendingEvents: VoiceEventLike[] = [];
  let eventOutcome: "done" | "error" | undefined;
  let eventError: string | undefined;
  let resolveEvent: (() => void) | undefined;
  const eventPromise = new Promise<void>((resolve) => {
    resolveEvent = resolve;
  });
  const finishEvent = (outcome: "done" | "error", message?: string): void => {
    if (eventOutcome) return;
    eventOutcome = outcome;
    if (outcome === "error") eventError = message;
    if (resolveEvent) resolveEvent();
  };
  const evaluateEvent = (event: VoiceEventLike): void => {
    if (!event || typeof event !== "object") return;
    const eventId = typeof event.id === "string" ? event.id : undefined;
    if (activeId && eventId && eventId !== activeId) return;
    if (event.type === "error") {
      finishEvent("error", voiceEventErrorMessage(event));
      return;
    }
    if (event.type === "result") {
      finishEvent("done");
      return;
    }
    if (event.type === "state" && event.state === "idle") {
      finishEvent("done");
      return;
    }
    if (event.type === "silence" && autoStop.enabled) {
      finishEvent("done");
    }
  };
  const canSubscribe = typeof deps.client.subscribe === "function";
  if (autoStop.enabled && !canSubscribe) {
    throw new Error("voice engine does not support event subscriptions");
  }
  if (canSubscribe) {
    unsubscribe = deps.client.subscribe!((event) => {
      if (!activeIdReady) {
        pendingEvents.push(event);
        return;
      }
      evaluateEvent(event);
    });
  }
  let termination: { promise: Promise<void>; dispose: () => void } | undefined;
  let started = false;
  try {
    const startResult = await deps.client.start({ raw, print, autoStop, context });
    started = true;
    activeId = extractId(startResult);
    activeIdReady = true;
    for (const event of pendingEvents.splice(0)) evaluateEvent(event);
    if (eventOutcome === "error") throw new Error(eventError ?? "voice engine error");
    if (autoStop.enabled) {
      if (!eventOutcome) {
        termination = createTerminationWatcher();
        const timeoutMs = dictationWaitTimeoutMs(deps);
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<"timeout">((resolve) => {
          timeoutHandle = setTimeout(() => resolve("timeout"), timeoutMs);
        });
        try {
          const winner = await Promise.race([
            eventPromise.then(() => "event" as const),
            termination.promise.then(() => "signal" as const),
            timeoutPromise,
          ]);
          if (winner === "timeout") {
            throw new Error("dictation timed out waiting for silence after " + String(timeoutMs) + "ms");
          }
        } finally {
          if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
        }
        if (eventOutcome === "error") throw new Error(eventError ?? "voice engine error");
      }
    } else if (!eventOutcome) {
      if (deps.waitForSignal) {
        await Promise.race([eventPromise, deps.waitForSignal()]);
      } else {
        termination = createTerminationWatcher();
        await Promise.race([eventPromise, termination.promise]);
      }
      if (eventOutcome === "error") throw new Error(eventError ?? "voice engine error");
    }
    const result = await deps.client.stopAndTranscribe(print ? { print: true } : undefined);
    if (result && result.status === "error") await cancelQuietly(deps);
    return await outputStopResult(result, print, deps);
  } catch (error) {
    if (started) await cancelQuietly(deps);
    throw error;
  } finally {
    if (termination) termination.dispose();
    if (unsubscribe) unsubscribe();
  }
}

function waitForTerminationSignal(): Promise<void> {
  const watcher = createTerminationWatcher();
  return watcher.promise.finally(() => watcher.dispose());
}

async function runDictationStop(print: boolean, deps: VoiceCliDeps): Promise<number> {
  let result: VoiceStopResultLike;
  try {
    result = await deps.client.stopAndTranscribe(print ? { print: true } : undefined);
  } catch (error) {
    await cancelQuietly(deps);
    throw error;
  }
  if (result && result.status === "error") await cancelQuietly(deps);
  return await outputStopResult(result, print, deps);
}

async function outputStopResult(
  result: VoiceStopResultLike,
  print: boolean,
  deps: VoiceCliDeps,
): Promise<number> {
  if (!result || typeof result !== "object") {
    deps.stderr("voice error: invalid result\n");
    return 1;
  }
  if (result.status === "no-speech") {
    deps.stderr("no speech detected\n");
    return 4;
  }
  if (result.status === "error") {
    deps.stderr("voice error: " + (typeof result.message === "string" ? result.message : "unknown") + "\n");
    return 1;
  }
  if (result.status !== "ok") {
    deps.stderr("voice error: unexpected result status\n");
    return 1;
  }
  const transcript = typeof result.transcript === "string" ? result.transcript : "";
  if (print) deps.stdout(transcript + "\n");
  else await deps.typeText(transcript);
  return 0;
}

async function commandPasteLast(args: string[], deps: VoiceCliDeps): Promise<number> {
  const parsed = parseCommandArgs(args, PASTE_LAST_USAGE, ["--print"]);
  if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + PASTE_LAST_USAGE);
  const data = await deps.client.request<unknown>("GET", "/history/latest");
  const entry = extractLatestEntry(data);
  if (entry === null || entry === undefined) {
    deps.stderr("no history entry available\n");
    return 1;
  }
  if (!isPlainObject(entry)) {
    deps.stderr("no history entry available\n");
    return 1;
  }
  const finalText =
    typeof entry.final_text === "string"
      ? entry.final_text
      : typeof entry.finalText === "string"
        ? entry.finalText
        : typeof entry.text === "string"
          ? entry.text
          : undefined;
  if (finalText === undefined || finalText.length === 0) {
    deps.stderr("latest history entry has no final text\n");
    return 1;
  }
  if (parsed.flags.has("--print")) deps.stdout(finalText + "\n");
  else await deps.typeText(finalText);
  return 0;
}

function extractLatestEntry(data: unknown): unknown {
  if (data === null || data === undefined) return null;
  if (isPlainObject(data) && Object.prototype.hasOwnProperty.call(data, "entry")) return data.entry;
  return data;
}

function defaultWhich(cmd: string): string | null {
  try {
    const result = Bun.spawnSync(["sh", "-c", 'command -v "$1"', "sh", cmd]);
    const path = result.stdout.toString().trim();
    return result.exitCode === 0 && path ? path : null;
  } catch {
    return null;
  }
}

async function commandTranscribe(args: string[], deps: VoiceCliDeps): Promise<number> {
  const parsed = parseCommandArgs(args, TRANSCRIBE_USAGE, ["--json"], ["--model", "--language", "--timestamps"]);
  if (parsed.positionals.length !== 1) throw new UsageError("Usage: " + TRANSCRIBE_USAGE);
  const file = (parsed.positionals[0] as string).trim();
  if (!file) throw new UsageError("Usage: " + TRANSCRIBE_USAGE);
  const model = parsed.values["--model"];
  const language = parsed.values["--language"];
  const timestamps = parsed.values["--timestamps"];
  if (timestamps !== undefined && !["none", "segment", "word"].includes(timestamps)) {
    throw new UsageError("Invalid --timestamps value: " + timestamps + "\nUsage: " + TRANSCRIBE_USAGE);
  }
  const cliArgs = ["transcribe-embedded"];
  if (model !== undefined) {
    if (!model.trim()) throw new UsageError("Missing value for --model\nUsage: " + TRANSCRIBE_USAGE);
    cliArgs.push("--model", model.trim());
  }
  if (language !== undefined) {
    if (!language.trim()) throw new UsageError("Missing value for --language\nUsage: " + TRANSCRIBE_USAGE);
    cliArgs.push("--language", language.trim());
  }
  if (timestamps !== undefined) cliArgs.push("--timestamps", timestamps);
  if (parsed.flags.has("--json")) cliArgs.push("--json");
  cliArgs.push(file);
  if (deps.spawnTranscribe) {
    const code = await deps.spawnTranscribe(cliArgs);
    return Number.isFinite(code) ? Math.trunc(code) : 1;
  }
  return await runDefaultTranscribe(cliArgs, deps);
}

async function runDefaultTranscribe(cliArgs: string[], deps: VoiceCliDeps): Promise<number> {
  const env = deps.env ?? process.env;
  const home = deps.home ?? env.HOME ?? homedir();
  let binary = typeof env.OMARCHY_DIVE_VOICE_BIN === "string" ? env.OMARCHY_DIVE_VOICE_BIN.trim() : "";
  if (!binary) {
    const which = deps.which ?? defaultWhich;
    const found = which("omarchy-dive-voice");
    if (found) binary = found;
  }
  if (!binary) {
    const candidate = join(home, ".local", "bin", "omarchy-dive-voice");
    if (existsSync(candidate)) binary = candidate;
  }
  if (!binary) {
    deps.stderr("omarchy-dive-voice not found (install the engine or set OMARCHY_DIVE_VOICE_BIN)\n");
    return 1;
  }
  const result = await deps.run(binary, cliArgs, { timeoutMs: 30 * 60 * 1000 });
  if (result.stdout) deps.stdout(result.stdout);
  if (result.stderr) deps.stderr(result.stderr);
  if (result.timedOut) {
    if (!result.stdout && !result.stderr) deps.stderr("omarchy-dive-voice timed out\n");
    return 1;
  }
  if (result.code === null) {
    if (!result.stderr && result.error) deps.stderr(result.error + "\n");
    return 1;
  }
  return result.code;
}

function extractModels(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (isPlainObject(data) && Array.isArray(data.models)) return data.models;
  return [];
}

function selectedModelId(data: unknown): string | undefined {
  if (!isPlainObject(data)) return undefined;
  if (typeof data.selected === "string") return data.selected;
  if (isPlainObject(data.selected)) {
    if (typeof data.selected.model === "string") return data.selected.model;
    if (typeof data.selected.id === "string") return data.selected.id;
  }
  if (typeof data.model === "string") return data.model;
  return undefined;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "-";
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + " GB";
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + " MB";
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + " KB";
  return String(bytes) + " B";
}

function yesNo(value: unknown): string {
  return value === true ? "yes" : "no";
}

function formatModelList(data: unknown): string {
  const models = extractModels(data);
  if (models.length === 0) return "no models available";
  const selected = selectedModelId(data);
  const lines = models.map((raw) => {
    const model = isPlainObject(raw) ? raw : {};
    const id = typeof model.id === "string" ? model.id : "";
    const name = typeof model.name === "string" ? model.name : "";
    const languages = Array.isArray(model.languages)
      ? model.languages.map((item) => String(item)).join(",")
      : typeof model.languages === "string"
        ? model.languages
        : "";
    const sizeBytes =
      typeof model.sizeBytes === "number"
        ? model.sizeBytes
        : typeof model.bytes === "number"
          ? model.bytes
          : undefined;
    const size = sizeBytes === undefined ? "-" : formatBytes(sizeBytes);
    const isSelected = selected !== undefined ? id === selected : model.selected === true;
    return (
      (isSelected ? "* " : "  ") +
      id +
      " " +
      name +
      " languages=" +
      (languages || "-") +
      " size=" +
      size +
      " installed=" +
      yesNo(model.installed) +
      " ready=" +
      yesNo(model.ready) +
      " selected=" +
      yesNo(isSelected)
    );
  });
  return lines.join("\n");
}

const KNOWN_LANGUAGES = new Set([
  "auto",
  "en", "zh", "yue", "ja", "ko", "es", "fr", "de", "pt", "it", "ar", "hi", "bn", "vi", "ru",
  "uk", "nl", "pl", "tr", "sv", "da", "no", "fi", "cs", "el", "ro", "hu", "id", "ms", "th",
  "fa", "he", "bg", "hr", "et", "lv", "lt", "mt", "sk", "sl", "mk", "fil", "km", "az", "ca",
  "nb", "nn", "ta", "ur", "la", "mi", "ml", "cy", "te", "sr", "kn", "br", "eu", "is", "hy",
  "ne", "mn", "bs", "kk", "sq", "sw", "gl", "mr", "pa", "si", "sn", "yo", "so", "af", "oc",
  "ka", "be", "tg", "sd", "gu", "am", "yi", "lo", "uz", "fo", "ht", "ps", "tk", "sa", "lb",
  "my", "bo", "tl", "mg", "as", "tt", "haw", "ln", "ha", "ba", "jw", "su",
]);

function modelRowLanguages(model: Record<string, unknown>): string[] {
  if (!Array.isArray(model.languages)) return ["*"];
  const languages = model.languages.filter(
    (language): language is string => typeof language === "string" && language.length > 0,
  );
  return languages.length > 0 ? languages : ["*"];
}

function modelSupportsLanguage(languages: string[], language: string): boolean {
  if (!KNOWN_LANGUAGES.has(language)) return false;
  if (language === "auto") return languages.includes("auto");
  return languages.includes("*") || languages.includes(language);
}

function resolveModelLanguage(
  languages: string[],
  currentLanguage: string,
  explicit: string | undefined,
): { language?: string; issue?: "unknown" | "unsupported" } {
  if (explicit !== undefined) {
    if (!KNOWN_LANGUAGES.has(explicit)) return { issue: "unknown" };
    if (!modelSupportsLanguage(languages, explicit)) return { issue: "unsupported" };
    return { language: explicit };
  }
  if (modelSupportsLanguage(languages, currentLanguage)) return { language: currentLanguage };
  if (modelSupportsLanguage(languages, "en")) return { language: "en" };
  for (const language of languages) {
    if (language === "*") continue;
    if (modelSupportsLanguage(languages, language)) return { language };
  }
  return { language: "en" };
}

function reportLanguageIssue(
  deps: VoiceCliDeps,
  modelId: string,
  language: string | undefined,
  issue: "unknown" | "unsupported",
): number {
  if (issue === "unknown") {
    deps.stderr("unknown language " + String(language) + " (use a code such as en, es or auto)\n");
  } else {
    deps.stderr("model " + modelId + " does not support language " + String(language) + "\n");
  }
  return 1;
}

function updateVoiceSelection(deps: VoiceCliDeps, model: string, language: string): VoiceEngineConfig {
  return updateVoiceConfig(deps.paths.voiceConfigPath, (config) => ({
    ...config,
    transcription: {
      ...config.transcription,
      model,
      language,
    },
  }));
}

async function commandModel(args: string[], deps: VoiceCliDeps): Promise<number> {
  const [sub, ...rest] = args;
  if (!sub) throw new UsageError("Usage: " + MODEL_USAGE);
  if (sub === "list") {
    const usage = "omarchy-dive voice model list [--json]";
    const parsed = parseCommandArgs(rest, usage, ["--json"]);
    if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + usage);
    const data = await deps.client.request<unknown>("GET", "/models");
    if (parsed.flags.has("--json")) deps.stdout(JSON.stringify(data, null, 2) + "\n");
    else deps.stdout(formatModelList(data) + "\n");
    return 0;
  }
  if (sub === "use") {
    const usage = "omarchy-dive voice model use <id> [--language L]";
    const parsed = parseCommandArgs(rest, usage, [], ["--language"]);
    if (parsed.positionals.length !== 1) throw new UsageError("Usage: " + usage);
    const id = parsed.positionals[0] as string;
    const language = parseOptionalLanguage(parsed.values["--language"], usage);
    const data = await deps.client.request<unknown>("GET", "/models");
    const models = extractModels(data);
    const found = models.find((model) => isPlainObject(model) && model.id === id);
    if (!found || !isPlainObject(found) || found.ready !== true) {
      deps.stderr(
        "model " + id + " is not installed or ready (run: omarchy-dive voice model install " + id + ")\n",
      );
      return 1;
    }
    const currentLanguage = loadVoiceConfig(deps.paths.voiceConfigPath).transcription.language;
    const resolved = resolveModelLanguage(modelRowLanguages(found), currentLanguage, language);
    if (resolved.issue !== undefined || resolved.language === undefined) {
      return reportLanguageIssue(deps, id, language ?? currentLanguage, resolved.issue ?? "unsupported");
    }
    updateVoiceSelection(deps, id, resolved.language);
    deps.stdout("selected model " + id + " (language " + resolved.language + ")\n");
    return 0;
  }
  if (sub === "switch") {
    const usage = "omarchy-dive voice model switch <id> [--language L]";
    const parsed = parseCommandArgs(rest, usage, [], ["--language"]);
    if (parsed.positionals.length !== 1) throw new UsageError("Usage: " + usage);
    const id = parsed.positionals[0] as string;
    const language = parseOptionalLanguage(parsed.values["--language"], usage);
    return await prepareAndSelectModel("switch", id, language, deps);
  }
  if (sub === "install") {
    const usage = "omarchy-dive voice model install [id] [--language L]";
    const parsed = parseCommandArgs(rest, usage, [], ["--language"]);
    if (parsed.positionals.length > 1) throw new UsageError("Usage: " + usage);
    let id = parsed.positionals[0];
    if (!id) {
      const config = loadVoiceConfig(deps.paths.voiceConfigPath);
      id = config.transcription.model;
    }
    const language = parseOptionalLanguage(parsed.values["--language"], usage);
    return await prepareAndSelectModel("install", id as string, language, deps);
  }
  if (sub === "cancel") {
    const usage = "omarchy-dive voice model cancel [--json]";
    const parsed = parseCommandArgs(rest, usage, ["--json"]);
    if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + usage);
    const data = await deps.client.request<unknown>("POST", "/models/cancel");
    if (parsed.flags.has("--json")) deps.stdout(JSON.stringify(data ?? null, null, 2) + "\n");
    else deps.stdout("model preparation cancelled\n");
    return 0;
  }
  if (sub === "import") {
    const usage = "omarchy-dive voice model import <path> [--name N] [--json]";
    const parsed = parseCommandArgs(rest, usage, ["--json"], ["--name"]);
    if (parsed.positionals.length !== 1) throw new UsageError("Usage: " + usage);
    const importPath = parsed.positionals[0] as string;
    const body: Record<string, unknown> = { path: importPath };
    if (parsed.values["--name"] !== undefined) {
      const name = parsed.values["--name"].trim();
      if (!name) throw new UsageError("Missing value for --name\nUsage: " + usage);
      body.name = name;
    }
    const data = await deps.client.request<unknown>("POST", "/models/import", body);
    if (parsed.flags.has("--json")) {
      deps.stdout(JSON.stringify(data ?? null, null, 2) + "\n");
    } else {
      const label = importedModelLabel(data) ?? (typeof body.name === "string" ? body.name : importPath);
      deps.stdout("imported model " + label + "\n");
    }
    return 0;
  }
  if (sub === "rename") {
    const usage = "omarchy-dive voice model rename <id> <name> [--json]";
    const parsed = parseCommandArgs(rest, usage, ["--json"]);
    if (parsed.positionals.length !== 2) throw new UsageError("Usage: " + usage);
    const id = parsed.positionals[0] as string;
    const name = (parsed.positionals[1] as string).trim();
    if (!name) throw new UsageError("Usage: " + usage);
    const data = await deps.client.request<unknown>(
      "POST",
      "/models/" + encodeURIComponent(id) + "/rename",
      { name },
    );
    if (parsed.flags.has("--json")) deps.stdout(JSON.stringify(data ?? null, null, 2) + "\n");
    else deps.stdout("renamed model " + id + " to " + name + "\n");
    return 0;
  }
  if (sub === "repair") {
    const usage = "omarchy-dive voice model repair <id> [--json]";
    const parsed = parseCommandArgs(rest, usage, ["--json"]);
    if (parsed.positionals.length !== 1) throw new UsageError("Usage: " + usage);
    const id = parsed.positionals[0] as string;
    const data = await deps.client.request<unknown>(
      "POST",
      "/models/" + encodeURIComponent(id) + "/repair",
    );
    if (parsed.flags.has("--json")) deps.stdout(JSON.stringify(data ?? null, null, 2) + "\n");
    else deps.stdout("repair requested for model " + id + "\n");
    return 0;
  }
  if (sub === "remove") {
    const usage = "omarchy-dive voice model remove <id> [--json]";
    const parsed = parseCommandArgs(rest, usage, ["--json"]);
    if (parsed.positionals.length !== 1) throw new UsageError("Usage: " + usage);
    const id = parsed.positionals[0] as string;
    const config = loadVoiceConfig(deps.paths.voiceConfigPath);
    if (config.transcription.model === id) {
      deps.stderr("cannot remove selected model " + id + "; switch to another model first\n");
      return 1;
    }
    const data = await deps.client.request<unknown>("DELETE", "/models/" + encodeURIComponent(id));
    if (parsed.flags.has("--json")) deps.stdout(JSON.stringify(data ?? null, null, 2) + "\n");
    else deps.stdout("removed model " + id + "\n");
    return 0;
  }
  if (sub === "status" || sub === "devices") {
    const usage = "omarchy-dive voice model " + sub + " [--json]";
    const parsed = parseCommandArgs(rest, usage, ["--json"]);
    if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + usage);
    const data = await deps.client.request<unknown>("GET", "/models/devices");
    if (parsed.flags.has("--json")) deps.stdout(JSON.stringify(data ?? null, null, 2) + "\n");
    else deps.stdout(formatDevices(data) + "\n");
    return 0;
  }
  throw new UsageError("Unknown model command: " + sub + "\nUsage: " + MODEL_USAGE);
}

function importedModelLabel(data: unknown): string | undefined {
  if (!isPlainObject(data)) return undefined;
  const model = isPlainObject(data.model) ? data.model : data;
  if (typeof model.id === "string" && model.id) return model.id;
  if (typeof model.name === "string" && model.name) return model.name;
  return undefined;
}

async function prepareAndSelectModel(
  action: "switch" | "install",
  id: string,
  language: string | undefined,
  deps: VoiceCliDeps,
): Promise<number> {
  const data = await deps.client.request<unknown>("GET", "/models");
  const found = extractModels(data).find((model) => isPlainObject(model) && model.id === id);
  if (!found || !isPlainObject(found)) {
    deps.stderr("model " + id + " is not available in the model list\n");
    return 1;
  }
  const currentLanguage = loadVoiceConfig(deps.paths.voiceConfigPath).transcription.language;
  const resolved = resolveModelLanguage(modelRowLanguages(found), currentLanguage, language);
  if (resolved.issue !== undefined || resolved.language === undefined) {
    return reportLanguageIssue(deps, id, language ?? currentLanguage, resolved.issue ?? "unsupported");
  }
  const effectiveLanguage = resolved.language;
  let failure: string | undefined;
  let terminalOk = false;
  let usedEventStream = false;
  const onEvent = (event: unknown): void => {
    const failed = prepareEventFailure(event);
    if (failed !== undefined) {
      failure = failed;
      return;
    }
    if (prepareEventSucceeded(event)) terminalOk = true;
    deps.stderr("prepare " + id + ": " + describePrepareEvent(event) + "\n");
  };
  const path =
    "/models/" +
    encodeURIComponent(id) +
    "/prepare?language=" +
    encodeURIComponent(effectiveLanguage);
  try {
    if (typeof deps.client.prepareModel === "function") {
      usedEventStream = true;
      await deps.client.prepareModel(id, effectiveLanguage, onEvent);
    } else if (typeof deps.client.streamSse === "function") {
      usedEventStream = true;
      await deps.client.streamSse("POST", path, onEvent);
    } else {
      await deps.client.request("POST", path);
    }
  } catch (error) {
    if (failure !== undefined) throw new Error("model prepare failed: " + failure);
    throw error;
  }
  if (failure !== undefined) throw new Error("model prepare failed: " + failure);
  if (usedEventStream && !terminalOk) {
    throw new Error("model prepare ended without an ok event for " + id);
  }
  updateVoiceSelection(deps, id, effectiveLanguage);
  if (action === "install") {
    deps.stdout("installed model " + id + " (language " + effectiveLanguage + ")\n");
  } else {
    deps.stdout("switched to model " + id + " (language " + effectiveLanguage + ")\n");
  }
  return 0;
}

function formatDevices(data: unknown): string {
  const lines: string[] = [];
  const obj = isPlainObject(data) ? data : {};
  const current =
    typeof obj.current === "string" ? obj.current : typeof obj.device === "string" ? obj.device : undefined;
  if (current) lines.push("current device=" + current);
  if (isPlainObject(obj.selected)) {
    if (typeof obj.selected.model === "string") {
      lines.push(
        "selected model=" +
          obj.selected.model +
          (typeof obj.selected.language === "string" ? " language=" + obj.selected.language : ""),
      );
    }
  } else if (isPlainObject(obj.model) && typeof obj.model.id === "string") {
    lines.push("selected model=" + obj.model.id);
  }
  const devices = Array.isArray(data) ? data : Array.isArray(obj.devices) ? obj.devices : [];
  for (const raw of devices) {
    if (typeof raw === "string") {
      lines.push("  " + raw);
      continue;
    }
    if (!isPlainObject(raw)) continue;
    const name =
      typeof raw.name === "string"
        ? raw.name
        : typeof raw.id === "string"
          ? raw.id
          : typeof raw.device === "string"
            ? raw.device
            : "unknown";
    const active =
      raw.current === true ||
      raw.selected === true ||
      raw.active === true ||
      (current !== undefined && (name === current || raw.id === current));
    const details: string[] = [];
    if (typeof raw.id === "string" && raw.id !== name) details.push("id=" + raw.id);
    if (typeof raw.description === "string" && raw.description) details.push(raw.description);
    lines.push((active ? "* " : "  ") + name + (details.length > 0 ? " (" + details.join(", ") + ")" : ""));
  }
  if (lines.length === 0) {
    try {
      return JSON.stringify(data);
    } catch {
      return String(data);
    }
  }
  return lines.join("\n");
}

async function commandVocabulary(args: string[], deps: VoiceCliDeps): Promise<number> {
  const [sub, ...rest] = args;
  if (!sub) throw new UsageError("Usage: " + VOCABULARY_USAGE);
  if (sub === "list") {
    const usage = "omarchy-dive voice vocabulary list [--json]";
    const parsed = parseCommandArgs(rest, usage, ["--json"]);
    if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + usage);
    const config = loadVoiceConfig(deps.paths.voiceConfigPath);
    const entries = vocabularyEntries(config);
    if (parsed.flags.has("--json")) {
      deps.stdout(JSON.stringify(config.vocabulary, null, 2) + "\n");
      return 0;
    }
    if (entries.length === 0) {
      deps.stdout("no vocabulary entries\n");
      return 0;
    }
    const lines = entries.map(
      (entry) =>
        entry.term +
        (entry.sounds_like.length > 0 ? " (sounds like: " + entry.sounds_like.join(", ") + ")" : ""),
    );
    deps.stdout(lines.join("\n") + "\n");
    return 0;
  }
  if (sub === "add") {
    const usage = "omarchy-dive voice vocabulary add <term> [--sounds-like a,b]";
    const parsed = parseCommandArgs(rest, usage, [], ["--sounds-like"]);
    if (parsed.positionals.length === 0) throw new UsageError("Usage: " + usage);
    const term = parsed.positionals.join(" ").trim();
    if (!term) throw new UsageError("Usage: " + usage);
    let soundsLike: string[] = [];
    if (parsed.values["--sounds-like"] !== undefined) {
      const raw = parsed.values["--sounds-like"].trim();
      if (!raw) throw new UsageError("--sounds-like requires a comma-separated list\nUsage: " + usage);
      soundsLike = raw.split(",").map((part) => part.trim());
      if (soundsLike.some((part) => !part)) {
        throw new UsageError("Invalid --sounds-like list\nUsage: " + usage);
      }
    }
    const config = loadVoiceConfig(deps.paths.voiceConfigPath);
    const existed = vocabularyEntries(config).some(
      (entry) => entry.term.toLowerCase() === term.toLowerCase(),
    );
    const next = addVocabulary(config, term, soundsLike);
    saveVoiceConfig(deps.paths.voiceConfigPath, next);
    deps.stdout((existed ? "updated" : "added") + " vocabulary term: " + term + "\n");
    return 0;
  }
  if (sub === "remove") {
    const usage = "omarchy-dive voice vocabulary remove <term>";
    const parsed = parseCommandArgs(rest, usage);
    if (parsed.positionals.length === 0) throw new UsageError("Usage: " + usage);
    const term = parsed.positionals.join(" ").trim();
    if (!term) throw new UsageError("Usage: " + usage);
    const config = loadVoiceConfig(deps.paths.voiceConfigPath);
    const next = removeVocabulary(config, term);
    saveVoiceConfig(deps.paths.voiceConfigPath, next);
    deps.stdout("removed vocabulary term: " + term + "\n");
    return 0;
  }
  throw new UsageError("Unknown vocabulary command: " + sub + "\nUsage: " + VOCABULARY_USAGE);
}

function extractHistoryEntries(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (isPlainObject(data) && Array.isArray(data.entries)) return data.entries;
  return [];
}

function historyTimestamp(entry: Record<string, unknown>): unknown {
  return (
    entry.created_at ??
    entry.createdAt ??
    entry.timestamp_ms ??
    entry.timestampMs ??
    entry.time ??
    entry.timestamp
  );
}

function formatHistoryEntry(entry: unknown): string {
  if (!isPlainObject(entry)) return String(entry);
  const parts: string[] = [];
  if (entry.id !== undefined) parts.push("#" + String(entry.id));
  const time = historyTimestamp(entry);
  if (typeof time === "string" && time.trim()) parts.push(time.trim());
  else if (typeof time === "number" && Number.isFinite(time)) parts.push(new Date(time).toISOString());
  if (typeof entry.kind === "string" && entry.kind) parts.push(entry.kind);
  const text = entry.final_text ?? entry.finalText ?? entry.text ?? entry.raw_text;
  if (typeof text === "string") parts.push(text.replace(/\s+/g, " ").trim());
  return parts.join(" ");
}

async function commandHistory(args: string[], deps: VoiceCliDeps): Promise<number> {
  if (args[0] === "clear") {
    const usage = "omarchy-dive voice history clear --yes [--json]";
    const parsed = parseCommandArgs(args.slice(1), usage, ["--yes", "--json"]);
    if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + usage);
    if (!parsed.flags.has("--yes")) {
      deps.stderr("refusing to clear history without --yes\n");
      return 2;
    }
    const data = await deps.client.request<unknown>("DELETE", "/history");
    if (parsed.flags.has("--json")) {
      deps.stdout(JSON.stringify(data ?? null, null, 2) + "\n");
      return 0;
    }
    const deleted = isPlainObject(data) && typeof data.deleted === "number" ? data.deleted : undefined;
    deps.stdout(
      deleted !== undefined
        ? "cleared history (" + String(deleted) + " entries)\n"
        : "history cleared\n",
    );
    return 0;
  }
  const parsed = parseCommandArgs(args, HISTORY_USAGE, ["--json"], ["--limit"]);
  let search: string | undefined;
  if (parsed.positionals.length > 0) {
    if (parsed.positionals[0] !== "search" || parsed.positionals.length < 2) {
      throw new UsageError("Usage: " + HISTORY_USAGE);
    }
    search = parsed.positionals.slice(1).join(" ").trim();
    if (!search) throw new UsageError("Usage: " + HISTORY_USAGE);
  }
  let limit: number | undefined;
  if (parsed.values["--limit"] !== undefined) {
    const raw = parsed.values["--limit"].trim();
    if (!/^\d+$/.test(raw)) {
      throw new UsageError("--limit must be a positive integer\nUsage: " + HISTORY_USAGE);
    }
    limit = Number(raw);
    if (!Number.isInteger(limit) || limit < 1) {
      throw new UsageError("--limit must be a positive integer\nUsage: " + HISTORY_USAGE);
    }
  }
  const params = new URLSearchParams();
  if (search !== undefined) params.set("search", search);
  if (limit !== undefined) params.set("limit", String(limit));
  const query = params.toString();
  const path = "/history" + (query ? "?" + query : "");
  const data = await deps.client.request<unknown>("GET", path);
  if (parsed.flags.has("--json")) {
    deps.stdout(JSON.stringify(data ?? null, null, 2) + "\n");
    return 0;
  }
  const entries = extractHistoryEntries(data);
  if (entries.length === 0) {
    deps.stdout("no history entries\n");
    return 0;
  }
  deps.stdout(entries.map(formatHistoryEntry).join("\n") + "\n");
  return 0;
}

function parseCliSettingValue(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function formatSettingValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text;
}

async function commandSettings(args: string[], deps: VoiceCliDeps): Promise<number> {
  const [sub, ...rest] = args;
  if (!sub) throw new UsageError("Usage: " + SETTINGS_USAGE);
  if (sub === "list") {
    const usage = "omarchy-dive voice settings list [--json]";
    const parsed = parseCommandArgs(rest, usage, ["--json"]);
    if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + usage);
    const config = loadVoiceConfig(deps.paths.voiceConfigPath);
    const entries = settingsList(config);
    if (parsed.flags.has("--json")) {
      const output: Record<string, unknown> = {};
      for (const entry of entries) output[entry.key] = entry.value;
      deps.stdout(JSON.stringify(output, null, 2) + "\n");
    } else {
      deps.stdout(entries.map((entry) => entry.key + " = " + formatSettingValue(entry.value)).join("\n") + "\n");
    }
    return 0;
  }
  if (sub === "get") {
    const usage = "omarchy-dive voice settings get <key|prefix> [--json]";
    const parsed = parseCommandArgs(rest, usage, ["--json"]);
    if (parsed.positionals.length !== 1) throw new UsageError("Usage: " + usage);
    const key = parsed.positionals[0] as string;
    const config = loadVoiceConfig(deps.paths.voiceConfigPath);
    const value = getSettingValue(config, key);
    if (parsed.flags.has("--json")) deps.stdout(JSON.stringify(value, null, 2) + "\n");
    else if (typeof value === "string") deps.stdout(value + "\n");
    else deps.stdout(JSON.stringify(value, null, 2) + "\n");
    return 0;
  }
  if (sub === "set") {
    const usage = "omarchy-dive voice settings set <key> <value> [--json]";
    const parsed = parseCommandArgs(rest, usage, ["--json"]);
    if (parsed.positionals.length < 2) throw new UsageError("Usage: " + usage);
    const key = parsed.positionals[0] as string;
    const rawValue = parsed.positionals.slice(1).join(" ");
    const value = parseCliSettingValue(rawValue);
    const config = loadVoiceConfig(deps.paths.voiceConfigPath);
    const next = applySettingsPatch(config, { [key]: value });
    saveVoiceConfig(deps.paths.voiceConfigPath, next);
    const normalizedValue = getSettingValue(next, key);
    if (parsed.flags.has("--json")) {
      deps.stdout(JSON.stringify({ [key]: normalizedValue }, null, 2) + "\n");
    } else {
      deps.stdout("set " + key + " = " + formatSettingValue(normalizedValue) + "\n");
    }
    return 0;
  }
  if (sub === "apply") {
    const usage = "omarchy-dive voice settings apply <file|-> [--json]";
    const parsed = parseCommandArgs(rest, usage, ["--json"]);
    if (parsed.positionals.length !== 1) throw new UsageError("Usage: " + usage);
    const source = parsed.positionals[0] as string;
    let text: string;
    if (source === "-") {
      text = deps.readStdin ? await deps.readStdin() : await Bun.stdin.text();
    } else {
      try {
        text = deps.readFile ? deps.readFile(source) : readFileSync(source, "utf8");
      } catch (error) {
        throw new Error("Could not read settings file " + source + ": " + errorMessage(error));
      }
    }
    let patch: unknown;
    try {
      patch = JSON.parse(text) as unknown;
    } catch (error) {
      throw new Error("Invalid settings JSON: " + errorMessage(error));
    }
    if (!isPlainObject(patch)) throw new Error("Settings patch must be a JSON object");
    const normalized = validateSettingsPatch(patch);
    const config = loadVoiceConfig(deps.paths.voiceConfigPath);
    const next = applySettingsPatch(config, patch);
    saveVoiceConfig(deps.paths.voiceConfigPath, next);
    if (parsed.flags.has("--json")) {
      const output: Record<string, unknown> = {};
      for (const entry of normalized) output[entry.key] = entry.value;
      deps.stdout(JSON.stringify(output, null, 2) + "\n");
    } else {
      deps.stdout("applied " + String(normalized.length) + " setting(s)\n");
    }
    return 0;
  }
  throw new UsageError("Unknown settings command: " + sub + "\nUsage: " + SETTINGS_USAGE);
}

function transformsDirFor(deps: VoiceCliDeps): string {
  if (deps.paths.transformsDir) return deps.paths.transformsDir;
  if (deps.paths.configDir) return join(deps.paths.configDir, "dive");
  const env = deps.env ?? process.env;
  const home = deps.home ?? env.HOME ?? homedir();
  const configHome = env.XDG_CONFIG_HOME || join(home, ".config");
  return join(configHome, "omarchy", "dive");
}

async function commandCommands(args: string[], deps: VoiceCliDeps): Promise<number> {
  const [sub, ...rest] = args;
  if (!sub || !["init", "check", "trust"].includes(sub)) throw new UsageError("Usage: " + COMMANDS_USAGE);
  const usage = "omarchy-dive voice commands " + sub + " [--json]";
  const parsed = parseCommandArgs(rest, usage, ["--json"]);
  if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + usage);
  const body: Record<string, unknown> = sub === "init" ? { paths: [transformsDirFor(deps)] } : {};
  const data = await deps.client.request<unknown>("POST", "/commands/" + sub, body);
  if (parsed.flags.has("--json")) {
    deps.stdout(JSON.stringify(data ?? null, null, 2) + "\n");
    return 0;
  }
  if (isPlainObject(data) && data.ok === false) {
    const detail =
      typeof data.error === "string"
        ? data.error
        : typeof data.message === "string"
          ? data.message
          : "failed";
    deps.stderr("commands " + sub + " failed: " + detail + "\n");
    return 1;
  }
  if (typeof data === "string") {
    deps.stdout(data.endsWith("\n") ? data : data + "\n");
    return 0;
  }
  if (isPlainObject(data)) {
    const message =
      typeof data.message === "string" && data.message
        ? data.message
        : typeof data.status === "string" && data.status
          ? data.status
          : "ok";
    if (sub === "check") {
      const parts: string[] = [];
      parts.push("loaded=" + (typeof data.loaded === "boolean" ? String(data.loaded) : "unknown"));
      if (typeof data.error === "string" && data.error) parts.push("error=" + data.error);
      parts.push("trusted=" + (typeof data.trusted === "boolean" ? String(data.trusted) : "unknown"));
      const pending = Array.isArray(data.pendingPermissions)
        ? data.pendingPermissions.map((entry) => String(entry))
        : [];
      parts.push("pendingPermissions=" + (pending.length > 0 ? pending.join(", ") : "none"));
      deps.stdout("commands " + sub + ": " + message + " " + parts.join(" ") + "\n");
      return 0;
    }
    deps.stdout("commands " + sub + ": " + message + "\n");
    return 0;
  }
  deps.stdout("commands " + sub + ": ok\n");
  return 0;
}

function countOf(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return 0;
}

function formatMigrationSummary(result: unknown): string {
  if (result === null || result === undefined) return "migrate-hex: done\n";
  if (typeof result === "string") return result.endsWith("\n") ? result : result + "\n";
  if (!isPlainObject(result)) return String(result) + "\n";
  const lines: string[] = [];
  if ("modelsCopied" in result || "modelsReused" in result) {
    lines.push(
      "models: copied=" +
        String(countOf(result.modelsCopied)) +
        " reused=" +
        String(countOf(result.modelsReused)),
    );
  }
  if ("settingsMigrated" in result || "settingsSkipped" in result) {
    lines.push(
      "settings: migrated=" +
        String(countOf(result.settingsMigrated)) +
        " skipped=" +
        String(countOf(result.settingsSkipped)),
    );
  }
  if ("historyImported" in result || "historySkipped" in result) {
    lines.push(
      "history: imported=" +
        String(countOf(result.historyImported)) +
        " skipped=" +
        String(countOf(result.historySkipped)),
    );
  }
  if ("transformsCopied" in result) {
    lines.push("transforms: copied=" + String(countOf(result.transformsCopied)));
  }
  if ("backups" in result) {
    lines.push("backups: " + String(countOf(result.backups)));
  }
  if (Array.isArray(result.warnings)) {
    for (const warning of result.warnings) lines.push("warning: " + String(warning));
  }
  if (lines.length === 0) {
    const text = JSON.stringify(result);
    return (text === undefined ? String(result) : text) + "\n";
  }
  return lines.join("\n") + "\n";
}

async function commandMigrateHex(args: string[], deps: VoiceCliDeps): Promise<number> {
  const parsed = parseCommandArgs(args, MIGRATE_USAGE, ["--json"]);
  if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + MIGRATE_USAGE);
  let result: unknown;
  const migrateOptions: VoiceMigrateOptions = {
    paths: deps.paths,
    env: deps.env ?? process.env,
    stdout: deps.stdout,
  };
  if (deps.migrateHex) {
    result = await deps.migrateHex(migrateOptions);
  } else {
    const migrationPath = join(import.meta.dir, "..", "scripts", "migrate-hex.ts");
    const migrationModule = (await import(migrationPath)) as {
      migrateHex?: (options?: unknown) => Promise<unknown>;
    };
    if (typeof migrationModule.migrateHex !== "function") {
      throw new Error("Hex migration is unavailable (scripts/migrate-hex.ts)");
    }
    result = await migrationModule.migrateHex(migrateOptions);
  }
  if (parsed.flags.has("--json")) {
    deps.stdout(JSON.stringify(result ?? null, null, 2) + "\n");
    return 0;
  }
  deps.stdout(formatMigrationSummary(result));
  return 0;
}

async function commandService(args: string[], deps: VoiceCliDeps): Promise<number> {
  const [sub, ...rest] = args;
  if (!sub || !["ensure", "start", "restart", "stop"].includes(sub)) {
    throw new UsageError("Usage: " + SERVICE_USAGE);
  }
  const usage = "omarchy-dive voice service " + sub;
  const parsed = parseCommandArgs(rest, usage);
  if (parsed.positionals.length !== 0) throw new UsageError("Usage: " + usage);
  const action = sub === "ensure" || sub === "start" ? "start" : sub;
  const result = await deps.run(
    "systemctl",
    ["--user", action, "omarchy-dive-voice.service"],
    { timeoutMs: 15000 },
  );
  if (result.code === 0 && !result.timedOut) {
    const verb =
      sub === "ensure" ? "ensured" : sub === "start" ? "started" : sub === "restart" ? "restarted" : "stopped";
    deps.stdout("voice service " + verb + "\n");
    return 0;
  }
  const detail =
    result.stderr.trim() || result.error || (result.timedOut ? "timed out" : "exit " + String(result.code ?? "?"));
  deps.stderr("voice service " + sub + " failed: " + detail + "\n");
  if (result.timedOut) return 1;
  if (typeof result.code === "number" && result.code > 0) return result.code;
  return 1;
}
