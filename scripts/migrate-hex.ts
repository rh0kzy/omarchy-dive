#!/usr/bin/env bun
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { DivePaths } from "../src/config";
import { CLEANUP_V3_ARTIFACT, VOICE_CATALOG, type VoiceCatalogEntry } from "../src/voice-catalog";

export type { VoiceCatalogEntry } from "../src/voice-catalog";

export interface MigrateHexPaths extends Partial<DivePaths> {
  voiceConfigPath?: string;
  dataDir?: string;
  modelsDir?: string;
  historyPath?: string;
  transformsDir?: string;
}

export interface MigrateHexOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  paths?: MigrateHexPaths;
  dryRun?: boolean;
  now?: () => number;
  stdout?: (s: string) => void;
  catalog?: VoiceCatalogEntry[];
  verifyFile?: (path: string, entry: VoiceCatalogEntry) => Promise<boolean>;
}

export interface MigrateHexResult {
  modelsCopied: string[];
  modelsReused: string[];
  settingsMigrated: string[];
  settingsSkipped: string[];
  historyImported: number;
  historySkipped: number;
  transformsCopied: string[];
  backups: string[];
  warnings: string[];
}

interface ResolvedPaths {
  hexData: string;
  hexConfig: string;
  configDir: string;
  configPath: string;
  voiceConfigPath: string;
  dataDir: string;
  modelsDir: string;
  historyPath: string;
  transformsDir: string;
}

interface MigrateContext {
  paths: ResolvedPaths;
  options: MigrateHexOptions;
  result: MigrateHexResult;
  timestamp: string;
  dryRun: boolean;
  warn: (message: string) => void;
}

const MAX_SETTINGS_BYTES = 4 * 1024 * 1024;
const MAX_HISTORY_BYTES = 32 * 1024 * 1024;
const HISTORY_KINDS = new Set(["dictation", "send", "voice_action", "printed", "raw"]);
const HISTORY_RETENTION = new Set(["off", "day", "week", "month", "forever"]);
const VOCABULARY_BOOST = new Set(["off", "light", "normal", "strong"]);
const TRANSCRIPTION_DEVICES = new Set(["auto", "gpu", "cpu"]);
const DICTATION_STYLES = new Set(["polished", "casual", "notes", "verbatim"]);
const SUPPORTED_LABS_KEYS = new Set([
  "spoken_formatting",
  "spoken_symbols",
  "filler_words",
  "tech_words",
  "italian_cleanup",
  "dictation_style",
  "dictation_style_choice",
  "stop_phrase",
  "stop_phrase_text",
  "skip_short_rewrites",
  "voice_prompt",
  "voice_prompt_phrase",
  "unload_idle",
  "unload_idle_minutes",
  "keep_microphone_open",
  "keep_microphone_open_seconds",
  "parakeet_ultra",
  "vocabulary_spellings",
  "sound_alike_vocabulary",
]);
const LABS_BOOLEAN_KEYS = new Set([
  "spoken_formatting",
  "spoken_symbols",
  "filler_words",
  "tech_words",
  "italian_cleanup",
  "dictation_style",
  "stop_phrase",
  "skip_short_rewrites",
  "voice_prompt",
  "unload_idle",
  "keep_microphone_open",
  "parakeet_ultra",
  "vocabulary_spellings",
  "sound_alike_vocabulary",
]);
const SKIPPED_TRANSFORM_FILES = new Set(["personal-commands.json", "transform-trust.json"]);

let tempSequence = 0;

function nextTempPath(target: string): string {
  tempSequence += 1;
  return target + ".tmp." + String(process.pid) + "." + String(tempSequence);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isNotFound(error: unknown): boolean {
  return isRecord(error) && (error as { code?: unknown }).code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function pathKind(
  path: string,
  warn?: (message: string) => void,
): Promise<"missing" | "file" | "dir" | "other"> {
  try {
    const st = await stat(path);
    if (st.isFile()) return "file";
    if (st.isDirectory()) return "dir";
    return "other";
  } catch (error) {
    if (!isNotFound(error) && warn) {
      warn("could not inspect " + path + ": " + errorMessage(error));
    }
    return "missing";
  }
}

async function pathExists(path: string, warn?: (message: string) => void): Promise<boolean> {
  return (await pathKind(path, warn)) !== "missing";
}

function receiptPathFor(modelPath: string): string {
  // Mirrors Rust `Path::with_extension("gguf.verified.json")`.
  const separator = Math.max(modelPath.lastIndexOf("/"), modelPath.lastIndexOf("\\"));
  const directory = separator >= 0 ? modelPath.slice(0, separator + 1) : "";
  const base = separator >= 0 ? modelPath.slice(separator + 1) : modelPath;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return directory + stem + ".gguf.verified.json";
}

function replaceExtension(path: string, extension: string): string {
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const directory = separator >= 0 ? path.slice(0, separator + 1) : "";
  const base = separator >= 0 ? path.slice(separator + 1) : path;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return directory + stem + "." + extension;
}

interface ModelReceipt {
  bytes?: number;
  sha256?: string;
  modifiedNs?: string;
}

async function readModelReceipt(receiptPath: string): Promise<ModelReceipt | null> {
  try {
    const raw = await readFile(receiptPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return null;
    const modifiedMatch = raw.match(/"modified_ns"\s*:\s*(\d+)/);
    return {
      bytes: typeof parsed.bytes === "number" ? parsed.bytes : undefined,
      sha256: typeof parsed.sha256 === "string" ? parsed.sha256 : undefined,
      modifiedNs: modifiedMatch ? modifiedMatch[1] : undefined,
    };
  } catch {
    return null;
  }
}

async function modelReceiptMatches(filePath: string, entry: VoiceCatalogEntry): Promise<boolean> {
  try {
    const st = await stat(filePath, { bigint: true });
    if (!st.isFile() || st.size !== BigInt(entry.bytes)) return false;
    const receipt = await readModelReceipt(receiptPathFor(filePath));
    if (!receipt) return false;
    return (
      receipt.bytes === entry.bytes &&
      receipt.sha256 === entry.sha256.toLowerCase() &&
      receipt.modifiedNs === st.mtimeNs.toString()
    );
  } catch {
    return false;
  }
}

async function ensureModelReceipt(filePath: string, entry: VoiceCatalogEntry): Promise<void> {
  if (await modelReceiptMatches(filePath, entry)) return;
  const st = await stat(filePath, { bigint: true });
  if (!st.isFile() || st.size !== BigInt(entry.bytes)) {
    throw new Error("model size changed before writing the verification receipt");
  }
  // `modified_ns` exceeds JS safe integers; emit the BigInt digits directly so
  // Rust's u64 deserialization matches the file metadata exactly.
  const json =
    '{"bytes":' +
    String(entry.bytes) +
    ',"sha256":' +
    JSON.stringify(entry.sha256.toLowerCase()) +
    ',"modified_ns":' +
    st.mtimeNs.toString() +
    "}";
  await writeAtomic(receiptPathFor(filePath), json, 0o600);
}

async function writeReceiptWithWarning(
  ctx: MigrateContext,
  filePath: string,
  entry: VoiceCatalogEntry,
): Promise<void> {
  try {
    await ensureModelReceipt(filePath, entry);
  } catch (error) {
    ctx.warn(
      "model " + entry.id + ": could not write verification receipt: " + errorMessage(error),
    );
  }
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    while (true) {
      const read = await handle.read(buffer, 0, buffer.length, null);
      if (read.bytesRead === 0) break;
      hash.update(buffer.subarray(0, read.bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

async function defaultVerifyFile(path: string, entry: VoiceCatalogEntry): Promise<boolean> {
  try {
    const st = await stat(path);
    if (!st.isFile() || st.size !== entry.bytes) return false;
    const digest = await hashFile(path);
    return digest === entry.sha256.toLowerCase();
  } catch {
    return false;
  }
}

async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

async function writeAtomic(path: string, data: string | Buffer, fileMode: number): Promise<void> {
  await ensurePrivateDir(dirname(path));
  const temp = nextTempPath(path);
  try {
    await writeFile(temp, data, { mode: fileMode });
    await chmod(temp, fileMode);
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

async function copyAtomic(source: string, target: string, fileMode: number): Promise<void> {
  await ensurePrivateDir(dirname(target));
  const temp = nextTempPath(target);
  try {
    await copyFile(source, temp);
    await chmod(temp, fileMode);
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

async function uniqueBackupPath(base: string): Promise<string> {
  let candidate = base;
  let suffix = 1;
  while (await pathExists(candidate)) {
    candidate = base + "." + String(suffix);
    suffix += 1;
  }
  return candidate;
}

async function backupFile(target: string, timestamp: string, result: MigrateHexResult): Promise<string> {
  const backup = await uniqueBackupPath(target + ".bak." + timestamp);
  await copyFile(target, backup);
  await chmod(backup, 0o600);
  result.backups.push(backup);
  return backup;
}

function resolvePaths(options: MigrateHexOptions): ResolvedPaths {
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? homedir();
  const configRoot = env.XDG_CONFIG_HOME || join(home, ".config");
  const dataRoot = env.XDG_DATA_HOME || join(home, ".local", "share");
  const configDir = options.paths?.configDir ?? join(configRoot, "omarchy");
  const configPath = options.paths?.configPath ?? env.OMARCHY_DIVE_CONFIG ?? join(configDir, "dive.json");
  const dataDir = options.paths?.dataDir ?? env.OMARCHY_DIVE_DATA_DIR ?? join(dataRoot, "omarchy-dive");
  const modelsDir = options.paths?.modelsDir ?? join(dataDir, "models");
  const historyPath = options.paths?.historyPath ?? join(dataDir, "history.json");
  const voiceConfigPath =
    options.paths?.voiceConfigPath ?? env.OMARCHY_DIVE_VOICE_CONFIG ?? join(configDir, "dive-voice.json");
  const transformsDir = options.paths?.transformsDir ?? join(configDir, "dive");
  return {
    hexData: join(dataRoot, "hex"),
    hexConfig: join(configRoot, "hex"),
    configDir,
    configPath,
    voiceConfigPath,
    dataDir,
    modelsDir,
    historyPath,
    transformsDir,
  };
}

async function verifyCandidate(
  path: string,
  entry: VoiceCatalogEntry,
  verifyFile: (path: string, entry: VoiceCatalogEntry) => Promise<boolean>,
  warn?: (message: string) => void,
): Promise<boolean> {
  try {
    const st = await stat(path);
    if (!st.isFile() || st.size !== entry.bytes) return false;
    return await verifyFile(path, entry);
  } catch (error) {
    if (!isNotFound(error)) {
      warn?.("could not inspect " + path + ": " + errorMessage(error));
    }
    return false;
  }
}

async function migrateModels(ctx: MigrateContext): Promise<void> {
  const { paths, options, result, dryRun, warn, timestamp } = ctx;
  const catalog = options.catalog ?? VOICE_CATALOG;
  const verifyFile = options.verifyFile ?? defaultVerifyFile;
  const hexModels = join(paths.hexData, "models");

  for (const entry of catalog) {
    const localName = entry.storedAs ?? entry.filename;
    if (
      !localName ||
      localName.endsWith(".partial") ||
      localName.includes("/") ||
      localName.includes("\\") ||
      localName === "." ||
      localName === ".."
    ) {
      warn("model " + entry.id + ": unsafe or partial filename " + localName + "; skipped");
      continue;
    }
    const target = join(paths.modelsDir, localName);
    const source = join(hexModels, localName);

    if (
      (await pathKind(target, warn)) === "file" &&
      (await verifyCandidate(target, entry, verifyFile, warn))
    ) {
      if (!dryRun) await writeReceiptWithWarning(ctx, target, entry);
      result.modelsReused.push(entry.id);
      continue;
    }

    if ((await pathKind(source, warn)) !== "file") {
      const partialCandidates = new Set([
        localName + ".partial",
        replaceExtension(localName, "gguf.partial"),
      ]);
      for (const partialName of partialCandidates) {
        if ((await pathKind(join(hexModels, partialName), warn)) === "file") {
          warn("model " + entry.id + ": partial download " + partialName + " skipped");
        }
      }
      continue;
    }

    if (!(await verifyCandidate(source, entry, verifyFile, warn))) {
      warn("model " + entry.id + ": " + localName + " failed verification (size or sha256 mismatch); skipped");
      continue;
    }

    if (!dryRun) {
      try {
        await ensurePrivateDir(paths.modelsDir);
        if (await pathExists(target, warn)) {
          await backupFile(target, timestamp, result);
        }
        await copyAtomic(source, target, 0o600);
      } catch (error) {
        warn("model " + entry.id + ": could not copy " + localName + ": " + errorMessage(error) + "; skipped");
        continue;
      }
      await writeReceiptWithWarning(ctx, target, entry);
    }
    result.modelsCopied.push(entry.id);
  }

  await migrateCleanup(ctx);
}

async function cleanupFolderValid(
  folder: string,
  warn?: (message: string) => void,
): Promise<boolean> {
  if ((await pathKind(folder, warn)) !== "dir") return false;
  let pin: string;
  try {
    pin = (await readFile(join(folder, ".pin"), "utf8")).trim();
  } catch (error) {
    if (!isNotFound(error)) {
      warn?.("cleanup-v3: could not read .pin in " + folder + ": " + errorMessage(error));
    }
    return false;
  }
  if (pin !== CLEANUP_V3_ARTIFACT.sha256) return false;
  for (const name of CLEANUP_V3_ARTIFACT.requiredFiles) {
    if ((await pathKind(join(folder, name), warn)) !== "file") return false;
  }
  return true;
}

async function copyDirectory(
  source: string,
  target: string,
  warn: (message: string) => void,
  prefix = "",
): Promise<void> {
  await ensurePrivateDir(target);
  const entries = await readdir(source, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const rel = prefix ? prefix + "/" + entry.name : entry.name;
    const sourcePath = join(source, entry.name);
    const targetPath = join(target, entry.name);
    if (entry.isSymbolicLink()) {
      warn("cleanup-v3: skipped symbolic link " + rel);
      continue;
    }
    if (entry.isDirectory()) {
      await copyDirectory(sourcePath, targetPath, warn, rel);
    } else if (entry.isFile()) {
      await copyFile(sourcePath, targetPath);
      await chmod(targetPath, 0o600);
    }
  }
}

async function migrateCleanup(ctx: MigrateContext): Promise<void> {
  const { paths, result, dryRun, warn, timestamp } = ctx;
  const hexModels = join(paths.hexData, "models");
  const sourceDir = join(hexModels, CLEANUP_V3_ARTIFACT.root);
  const targetDir = join(paths.modelsDir, CLEANUP_V3_ARTIFACT.root);

  if (await cleanupFolderValid(targetDir, warn)) {
    result.modelsReused.push("cleanup-v3");
    return;
  }
  if ((await pathKind(sourceDir, warn)) !== "dir") return;

  if (!(await cleanupFolderValid(sourceDir, warn))) {
    warn("cleanup-v3: .pin or required files are missing/invalid; skipped");
    return;
  }

  if (!dryRun) {
    const staging = join(
      paths.modelsDir,
      "." + CLEANUP_V3_ARTIFACT.root + ".tmp." + String(process.pid) + "." + String(++tempSequence),
    );
    let backup: string | undefined;
    try {
      await ensurePrivateDir(paths.modelsDir);
      if (await pathExists(targetDir, warn)) {
        backup = await uniqueBackupPath(targetDir + ".bak." + timestamp);
        await rename(targetDir, backup);
        result.backups.push(backup);
      }
      await rm(staging, { recursive: true, force: true });
      await copyDirectory(sourceDir, staging, warn);
      await rename(staging, targetDir);
      await chmod(targetDir, 0o700);
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      if (backup !== undefined && !(await pathExists(targetDir, warn))) {
        try {
          await rename(backup, targetDir);
          const backupIndex = result.backups.indexOf(backup);
          if (backupIndex >= 0) result.backups.splice(backupIndex, 1);
          warn(
            "cleanup-v3: could not copy bundle: " +
              errorMessage(error) +
              "; restored the previous bundle and skipped",
          );
          return;
        } catch (restoreError) {
          warn(
            "cleanup-v3: could not copy bundle: " +
              errorMessage(error) +
              "; could not restore previous bundle from " +
              backup +
              ": " +
              errorMessage(restoreError),
          );
          return;
        }
      }
      warn("cleanup-v3: could not copy bundle: " + errorMessage(error) + "; skipped");
      return;
    }
  }
  result.modelsCopied.push("cleanup-v3");
}

function validateLabValue(key: string, value: unknown): { ok: true; value: unknown } | { ok: false; reason: string } {
  if (LABS_BOOLEAN_KEYS.has(key)) {
    if (typeof value !== "boolean") return { ok: false, reason: "must be a boolean" };
    return { ok: true, value };
  }
  if (key === "dictation_style_choice") {
    if (typeof value !== "string" || !DICTATION_STYLES.has(value)) {
      return { ok: false, reason: "must be polished, casual, notes or verbatim" };
    }
    return { ok: true, value };
  }
  if (key === "stop_phrase_text" || key === "voice_prompt_phrase") {
    if (typeof value !== "string" || !value.trim()) return { ok: false, reason: "must be a non-empty string" };
    return { ok: true, value };
  }
  if (key === "unload_idle_minutes" || key === "keep_microphone_open_seconds") {
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
      return { ok: false, reason: "must be a positive integer" };
    }
    return { ok: true, value };
  }
  return { ok: false, reason: "is not supported" };
}

function mapHexSettings(
  raw: Record<string, unknown>,
  warn: (message: string) => void,
): { mapped: Record<string, unknown>; skipped: string[] } {
  const mapped: Record<string, unknown> = {};
  const skipped: string[] = [];
  const invalid = (key: string, reason: string): void => {
    skipped.push(key);
    warn("settings: " + key + " " + reason + "; skipped");
  };
  const setAudio = (key: string, value: unknown): void => {
    if (!isRecord(mapped.audio)) mapped.audio = {};
    (mapped.audio as Record<string, unknown>)[key] = value;
  };

  for (const [key, value] of Object.entries(raw)) {
    switch (key) {
      case "transcription": {
        if (!isRecord(value)) {
          invalid(key, "must be an object");
          break;
        }
        const transcription: Record<string, unknown> = {};
        for (const [subKey, subValue] of Object.entries(value)) {
          if (subKey === "model" || subKey === "language") {
            if (typeof subValue !== "string" || !subValue.trim()) {
              invalid("transcription." + subKey, "must be a non-empty string");
            } else {
              transcription[subKey] = subValue;
            }
          } else {
            skipped.push("transcription." + subKey);
          }
        }
        if (Object.keys(transcription).length > 0) mapped.transcription = transcription;
        break;
      }
      case "transcription_device": {
        if (typeof value !== "string" || !TRANSCRIPTION_DEVICES.has(value)) {
          invalid(key, "must be auto, gpu or cpu");
        } else {
          mapped.transcription_device = value;
        }
        break;
      }
      case "clean_up_what_i_say": {
        if (typeof value !== "boolean") invalid(key, "must be a boolean");
        else mapped.clean_up_what_i_say = value;
        break;
      }
      case "vocabulary": {
        if (!Array.isArray(value)) {
          invalid(key, "must be an array");
          break;
        }
        const entries: unknown[] = [];
        let dropped = false;
        for (const item of value) {
          if (typeof item === "string" && item.trim()) {
            entries.push(item);
          } else if (
            isRecord(item) &&
            typeof item.term === "string" &&
            item.term.trim() &&
            (item.sounds_like === undefined ||
              (Array.isArray(item.sounds_like) && item.sounds_like.every((word) => typeof word === "string")))
          ) {
            entries.push(cloneJson(item));
          } else {
            dropped = true;
            warn("settings: vocabulary contains an invalid entry; skipped");
          }
        }
        if (dropped) skipped.push("vocabulary.invalid_entry");
        if (entries.length > 0) mapped.vocabulary = entries;
        break;
      }
      case "vocabulary_boost": {
        if (typeof value !== "string" || !VOCABULARY_BOOST.has(value)) {
          invalid(key, "must be off, light, normal or strong");
        } else {
          mapped.vocabulary_boost = value;
        }
        break;
      }
      case "dictation_processing": {
        if (!isRecord(value)) {
          invalid(key, "must be an object");
          break;
        }
        const processing: Record<string, unknown> = {};
        for (const [subKey, subValue] of Object.entries(value)) {
          if (subKey === "default_mode") {
            if (isRecord(subValue)) processing.default_mode = cloneJson(subValue);
            else invalid("dictation_processing.default_mode", "must be an object");
          } else if (subKey === "modes") {
            if (!Array.isArray(subValue)) {
              invalid("dictation_processing.modes", "must be an array");
            } else {
              const modes: Record<string, unknown>[] = [];
              let dropped = false;
              for (const mode of subValue) {
                if (isRecord(mode)) modes.push(cloneJson(mode));
                else dropped = true;
              }
              if (dropped) {
                skipped.push("dictation_processing.modes.invalid_entry");
                warn("settings: dictation_processing.modes contains an invalid entry; skipped");
              }
              processing.modes = modes;
            }
          } else {
            skipped.push("dictation_processing." + subKey);
          }
        }
        if (Object.keys(processing).length > 0) mapped.dictation_processing = processing;
        break;
      }
      case "history_retention": {
        if (typeof value !== "string" || !HISTORY_RETENTION.has(value)) {
          invalid(key, "must be off, day, week, month or forever");
        } else {
          mapped.history_retention = value;
        }
        break;
      }
      case "microphone": {
        if (value !== null && typeof value !== "string") invalid(key, "must be a string or null");
        else setAudio("microphone", value);
        break;
      }
      case "avoid_bluetooth_microphone": {
        if (typeof value !== "boolean") invalid(key, "must be a boolean");
        else setAudio("avoid_bluetooth_microphone", value);
        break;
      }
      case "release_microphone_while_idle": {
        if (typeof value !== "boolean") invalid(key, "must be a boolean");
        else setAudio("release_microphone_while_idle", value);
        break;
      }
      case "labs": {
        if (!isRecord(value)) {
          invalid(key, "must be an object");
          break;
        }
        const labs: Record<string, unknown> = {};
        for (const [labKey, labValue] of Object.entries(value)) {
          if (!SUPPORTED_LABS_KEYS.has(labKey)) {
            skipped.push("labs." + labKey);
            continue;
          }
          const checked = validateLabValue(labKey, labValue);
          if (!checked.ok) invalid("labs." + labKey, checked.reason);
          else labs[labKey] = cloneJson(checked.value);
        }
        if (Object.keys(labs).length > 0) mapped.labs = labs;
        break;
      }
      default: {
        skipped.push(key);
        break;
      }
    }
  }

  return { mapped, skipped };
}

function mergeMissing(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  prefix: string,
  added: string[],
): void {
  for (const [key, value] of Object.entries(source)) {
    const keyPath = prefix ? prefix + "." + key : key;
    if (!Object.prototype.hasOwnProperty.call(target, key)) {
      if (isRecord(value)) {
        if (Object.keys(value).length === 0) {
          target[key] = {};
          added.push(keyPath);
        } else {
          const child: Record<string, unknown> = {};
          mergeMissing(child, value, keyPath, added);
          target[key] = child;
        }
      } else {
        target[key] = cloneJson(value);
        added.push(keyPath);
      }
    } else if (isRecord(target[key]) && isRecord(value)) {
      mergeMissing(target[key] as Record<string, unknown>, value, keyPath, added);
    }
  }
}

async function migrateSettings(ctx: MigrateContext): Promise<void> {
  const { paths, result, dryRun, warn, timestamp } = ctx;
  const hexSettingsPath = join(paths.hexData, "settings.json");
  let parsed: unknown;
  try {
    const st = await stat(hexSettingsPath);
    if (!st.isFile()) return;
    if (st.size > MAX_SETTINGS_BYTES) {
      warn("settings: " + hexSettingsPath + " exceeds 4 MiB size limit; skipped");
      return;
    }
    const bytes = await readFile(hexSettingsPath);
    if (bytes.length > MAX_SETTINGS_BYTES) {
      warn("settings: " + hexSettingsPath + " exceeds 4 MiB size limit; skipped");
      return;
    }
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    if (isNotFound(error)) return;
    warn("settings: could not parse " + hexSettingsPath + ": " + errorMessage(error) + "; skipped");
    return;
  }
  if (!isRecord(parsed)) {
    warn("settings: " + hexSettingsPath + " is not a JSON object; skipped");
    return;
  }

  const { mapped, skipped } = mapHexSettings(parsed, warn);
  result.settingsSkipped.push(...skipped);
  if (Object.keys(mapped).length === 0) return;

  let target: Record<string, unknown> | null = null;
  try {
    const st = await stat(paths.voiceConfigPath);
    if (st.isDirectory()) {
      warn("settings: existing " + paths.voiceConfigPath + " is a directory; skipped");
      return;
    }
    if (st.isFile()) {
      const bytes = await readFile(paths.voiceConfigPath);
      if (bytes.length > MAX_SETTINGS_BYTES) {
        warn("settings: existing " + paths.voiceConfigPath + " exceeds 4 MiB size limit; skipped");
        return;
      }
      const existing = JSON.parse(bytes.toString("utf8"));
      if (!isRecord(existing)) {
        warn("settings: existing " + paths.voiceConfigPath + " is not a JSON object; skipped");
        return;
      }
      target = existing;
    }
  } catch (error) {
    if (!isNotFound(error)) {
      warn("settings: could not read existing " + paths.voiceConfigPath + ": " + errorMessage(error) + "; skipped");
      return;
    }
  }

  if (target === null) {
    const merged: Record<string, unknown> = { version: 1 };
    const added: string[] = [];
    mergeMissing(merged, mapped, "", added);
    if (added.length === 0) return;
    if (dryRun) {
      result.settingsMigrated.push(...added);
      return;
    }
    try {
      await writeAtomic(paths.voiceConfigPath, JSON.stringify(merged, null, 2) + "\n", 0o600);
      result.settingsMigrated.push(...added);
    } catch (error) {
      warn("settings: could not write " + paths.voiceConfigPath + ": " + errorMessage(error));
    }
    return;
  }

  const added: string[] = [];
  mergeMissing(target, mapped, "", added);
  if (added.length === 0) return;
  if (dryRun) {
    result.settingsMigrated.push(...added);
    return;
  }
  try {
    await backupFile(paths.voiceConfigPath, timestamp, result);
    await writeAtomic(paths.voiceConfigPath, JSON.stringify(target, null, 2) + "\n", 0o600);
    result.settingsMigrated.push(...added);
  } catch (error) {
    warn("settings: could not write " + paths.voiceConfigPath + ": " + errorMessage(error));
  }
}

function historyEntrySignature(entry: Record<string, unknown>): string {
  return (
    String(entry.timestamp_ms) +
    "\u0000" +
    String(entry.kind) +
    "\u0000" +
    String(entry.raw_text) +
    "\u0000" +
    String(entry.final_text)
  );
}

function validHistoryEntry(entry: unknown): entry is Record<string, unknown> {
  return (
    isRecord(entry) &&
    typeof entry.id === "number" &&
    Number.isInteger(entry.id) &&
    entry.id >= 0 &&
    typeof entry.timestamp_ms === "number" &&
    Number.isFinite(entry.timestamp_ms) &&
    typeof entry.kind === "string" &&
    HISTORY_KINDS.has(entry.kind) &&
    typeof entry.raw_text === "string" &&
    typeof entry.final_text === "string"
  );
}

async function migrateHistory(ctx: MigrateContext): Promise<void> {
  const { paths, result, dryRun, warn, timestamp } = ctx;
  const hexHistoryPath = join(paths.hexData, "history.json");
  let hexParsed: unknown;
  try {
    const st = await stat(hexHistoryPath);
    if (!st.isFile()) return;
    if (st.size > MAX_HISTORY_BYTES) {
      warn("history: " + hexHistoryPath + " exceeds 32 MiB size limit; skipped");
      return;
    }
    const bytes = await readFile(hexHistoryPath);
    if (bytes.length > MAX_HISTORY_BYTES) {
      warn("history: " + hexHistoryPath + " exceeds 32 MiB size limit; skipped");
      return;
    }
    hexParsed = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    if (isNotFound(error)) return;
    warn("history: could not parse " + hexHistoryPath + ": " + errorMessage(error) + "; skipped");
    return;
  }
  if (
    !isRecord(hexParsed) ||
    hexParsed.version !== 1 ||
    !Array.isArray(hexParsed.entries)
  ) {
    warn("history: " + hexHistoryPath + " is not a version 1 history file; skipped");
    return;
  }
  const hexEntries = hexParsed.entries;
  const hexNextId =
    typeof hexParsed.next_id === "number" && Number.isInteger(hexParsed.next_id) && hexParsed.next_id > 0
      ? hexParsed.next_id
      : 1;

  let existingEntries: Record<string, unknown>[] = [];
  let existingNextId = 1;
  let existingExists = false;
  try {
    const st = await stat(paths.historyPath);
    if (st.isDirectory()) {
      warn("history: existing " + paths.historyPath + " is a directory; skipped import");
      return;
    }
    if (st.isFile()) {
      existingExists = true;
      const bytes = await readFile(paths.historyPath);
      const parsed = JSON.parse(bytes.toString("utf8"));
      if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
        warn("history: existing " + paths.historyPath + " is not a version 1 history file; skipped import");
        return;
      }
      existingEntries = parsed.entries.filter(isRecord);
      if (
        typeof parsed.next_id === "number" &&
        Number.isInteger(parsed.next_id) &&
        parsed.next_id > 0
      ) {
        existingNextId = parsed.next_id;
      }
    }
  } catch (error) {
    if (!isNotFound(error)) {
      warn("history: could not read existing " + paths.historyPath + ": " + errorMessage(error) + "; skipped import");
      return;
    }
  }

  const signatures = new Set(existingEntries.map(historyEntrySignature));
  const usedIds = new Set<number>();
  let maxId = 0;
  for (const entry of existingEntries) {
    if (typeof entry.id === "number" && Number.isInteger(entry.id)) {
      usedIds.add(entry.id);
      if (entry.id > maxId) maxId = entry.id;
    }
  }
  let nextId = Math.max(existingNextId, hexNextId, maxId + 1);

  const mergedEntries: Record<string, unknown>[] = [...existingEntries];
  let imported = 0;
  const addSkipped = (): void => {
    result.historySkipped += 1;
  };
  for (const rawEntry of hexEntries) {
    if (!validHistoryEntry(rawEntry)) {
      addSkipped();
      warn("history: skipped invalid entry");
      continue;
    }
    const entry = cloneJson(rawEntry);
    const signature = historyEntrySignature(entry);
    if (signatures.has(signature)) {
      addSkipped();
      continue;
    }
    let id = entry.id as number;
    if (usedIds.has(id)) {
      id = nextId;
      nextId += 1;
    }
    usedIds.add(id);
    if (id >= nextId) nextId = id + 1;
    if (id > maxId) maxId = id;
    entry.id = id;
    signatures.add(signature);
    mergedEntries.push(entry);
    imported += 1;
  }

  if (imported === 0) return;
  result.historyImported += imported;

  const output = {
    version: 1,
    next_id: Math.max(nextId, maxId + 1),
    entries: mergedEntries,
  };
  if (dryRun) return;
  try {
    await ensurePrivateDir(dirname(paths.historyPath));
    if (existingExists) {
      await backupFile(paths.historyPath, timestamp, result);
    }
    await writeAtomic(paths.historyPath, JSON.stringify(output, null, 2) + "\n", 0o600);
  } catch (error) {
    warn("history: could not write " + paths.historyPath + ": " + errorMessage(error));
  }
}

async function walkTransformFiles(
  root: string,
  warn: (message: string) => void,
): Promise<string[]> {
  const files: string[] = [];
  const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
    if (depth > 32 || files.length >= 4096) return;
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= 4096) return;
      if (
        SKIPPED_TRANSFORM_FILES.has(entry.name) ||
        /^hex-trust-.*\.json$/.test(entry.name)
      ) {
        continue;
      }
      const rel = prefix ? prefix + "/" + entry.name : entry.name;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        if (depth === 0) {
          try {
            const target = await stat(full);
            if (target.isFile()) {
              files.push(rel);
              continue;
            }
          } catch (error) {
            warn(
              "transforms: skipped symbolic link " +
                rel +
                ": " +
                errorMessage(error),
            );
            continue;
          }
        }
        warn("transforms: skipped symbolic link " + rel);
        continue;
      }
      if (entry.isDirectory()) {
        await walk(full, rel, depth + 1);
      } else if (entry.isFile()) {
        files.push(rel);
      }
    }
  };
  await walk(root, "", 0);
  return files;
}

async function migrateTransforms(ctx: MigrateContext): Promise<void> {
  const { paths, result, dryRun, warn, timestamp } = ctx;
  const sourceTs = join(paths.hexConfig, "hex.config.ts");
  const sourceJs = join(paths.hexConfig, "hex.config.js");
  const hasTs = (await pathKind(sourceTs, warn)) === "file";
  const hasJs = (await pathKind(sourceJs, warn)) === "file";
  if (!hasTs && !hasJs) return;
  if (hasTs && hasJs) {
    warn("transforms: both hex.config.ts and hex.config.js exist; skipped");
    return;
  }
  const sourceConfigName = hasTs ? "hex.config.ts" : "hex.config.js";
  const targetConfigName = hasTs ? "dive.config.ts" : "dive.config.js";
  for (const name of ["dive.config.ts", "dive.config.js", "hex.config.ts", "hex.config.js"]) {
    if ((await pathKind(join(paths.transformsDir, name), warn)) === "file") {
      warn("transforms: target config already exists (" + name + "); skipped");
      return;
    }
  }

  let relativeFiles: string[];
  try {
    relativeFiles = await walkTransformFiles(paths.hexConfig, warn);
  } catch (error) {
    warn("transforms: could not list " + paths.hexConfig + ": " + errorMessage(error) + "; skipped");
    return;
  }

  for (const rel of relativeFiles) {
    const mappedRel = rel === sourceConfigName ? targetConfigName : rel;
    const sourcePath = join(paths.hexConfig, rel);
    const targetPath = join(paths.transformsDir, mappedRel);
    const targetKind = await pathKind(targetPath, warn);
    if (targetKind === "dir" || targetKind === "other") {
      warn("transforms: target " + mappedRel + " is not a regular file; skipped");
      continue;
    }
    if (targetKind === "file") {
      let identical = false;
      try {
        const [sourceBytes, targetBytes] = await Promise.all([readFile(sourcePath), readFile(targetPath)]);
        identical = sourceBytes.equals(targetBytes);
      } catch {
        identical = false;
      }
      if (identical) continue;
      if (dryRun) {
        result.transformsCopied.push(mappedRel);
        continue;
      }
      try {
        await backupFile(targetPath, timestamp, result);
        await copyAtomic(sourcePath, targetPath, 0o600);
        result.transformsCopied.push(mappedRel);
      } catch (error) {
        warn("transforms: could not copy " + mappedRel + ": " + errorMessage(error) + "; skipped");
      }
      continue;
    }
    if (dryRun) {
      result.transformsCopied.push(mappedRel);
      continue;
    }
    try {
      await copyAtomic(sourcePath, targetPath, 0o600);
      result.transformsCopied.push(mappedRel);
    } catch (error) {
      warn("transforms: could not copy " + mappedRel + ": " + errorMessage(error) + "; skipped");
    }
  }
}

export async function migrateHex(options: MigrateHexOptions = {}): Promise<MigrateHexResult> {
  const result: MigrateHexResult = {
    modelsCopied: [],
    modelsReused: [],
    settingsMigrated: [],
    settingsSkipped: [],
    historyImported: 0,
    historySkipped: 0,
    transformsCopied: [],
    backups: [],
    warnings: [],
  };
  const paths = resolvePaths(options);
  const timestamp = String((options.now ?? Date.now)());
  const warn = (message: string): void => {
    result.warnings.push(message);
    if (options.stdout) options.stdout("warning: " + message);
  };
  const ctx: MigrateContext = {
    paths,
    options,
    result,
    timestamp,
    dryRun: options.dryRun === true,
    warn,
  };

  await migrateModels(ctx);
  await migrateSettings(ctx);
  await migrateHistory(ctx);
  await migrateTransforms(ctx);
  return result;
}

function formatResult(result: MigrateHexResult): string {
  const lines = [
    "models copied: " + (result.modelsCopied.length > 0 ? result.modelsCopied.join(", ") : "none"),
    "models reused: " + (result.modelsReused.length > 0 ? result.modelsReused.join(", ") : "none"),
    "settings migrated: " + (result.settingsMigrated.length > 0 ? result.settingsMigrated.join(", ") : "none"),
    "settings skipped: " + (result.settingsSkipped.length > 0 ? result.settingsSkipped.join(", ") : "none"),
    "history imported: " + String(result.historyImported) + " (skipped " + String(result.historySkipped) + ")",
    "transforms copied: " + (result.transformsCopied.length > 0 ? result.transformsCopied.join(", ") : "none"),
    "backups: " + (result.backups.length > 0 ? result.backups.join(", ") : "none"),
  ];
  for (const warning of result.warnings) {
    lines.push("warning: " + warning);
  }
  return lines.join("\n");
}

async function runCli(argv: string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log("Usage: migrate-hex [--dry-run] [--json]");
    return 0;
  }
  const dryRun = argv.includes("--dry-run");
  const json = argv.includes("--json");
  const result = await migrateHex({ dryRun });
  if (json) console.log(JSON.stringify(result, null, 2));
  else console.log(formatResult(result));
  return 0;
}

if (import.meta.main) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
