#!/usr/bin/env bun
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";

const KIND_ENTRY_POINTS: Array<[string, string]> = [
  ["bar", "bar"],
  ["bar-widget", "barWidget"],
  ["menu", "menu"],
  ["overlay", "overlay"],
  ["panel", "panel"],
  ["service", "service"],
];
const DEFAULT_SECTIONS = new Set(["left", "centerBegin", "center", "centerEnd", "tray", "right"]);

const errors: string[] = [];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addError(message: string): void {
  errors.push(message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function inspectDirectory(path: string, label: string): boolean {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT") addError(label + " directory not found: " + path);
    else addError("could not inspect " + label + " (" + path + "): " + errorMessage(error));
    return false;
  }
  if (stat.isSymbolicLink()) {
    addError("symlinks are not allowed inside plugin files: " + label);
    return false;
  }
  if (!stat.isDirectory()) {
    addError(label + " is not a directory: " + path);
    return false;
  }
  return true;
}

function checkFile(path: string, label: string): boolean {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT") addError(label + " not found: " + path);
    else addError("could not inspect " + label + " (" + path + "): " + errorMessage(error));
    return false;
  }
  if (stat.isSymbolicLink()) {
    addError("symlinks are not allowed inside plugin files: " + label);
    return false;
  }
  if (!stat.isFile()) {
    addError(label + " is not a file: " + path);
    return false;
  }
  return true;
}

function validateEntryPoint(root: string, key: string, value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) {
    addError("entryPoints." + key + " must be a non-empty relative path");
    return null;
  }
  if (value.includes("\n") || value.includes("\r")) {
    addError("entryPoints." + key + " may not contain a newline");
    return null;
  }
  if (value.startsWith("/")) {
    addError("entryPoints." + key + " must be a relative path: " + value);
    return null;
  }
  if (value.includes("..")) {
    addError("entryPoints." + key + " may not contain '..': " + value);
    return null;
  }
  const fullPath = resolve(root, value);
  const rootPrefix = root.endsWith(sep) ? root : root + sep;
  if (fullPath !== root && !fullPath.startsWith(rootPrefix)) {
    addError("entryPoints." + key + " escapes the plugin folder: " + value);
    return null;
  }
  if (!checkFile(fullPath, "entry point '" + value + "'")) return null;
  if (!fullPath.toLowerCase().endsWith(".qml")) {
    addError("entry point '" + value + "' must be a .qml file");
    return null;
  }
  return fullPath;
}

function validatePluginFiles(root: string, entryPoint: string, seen: Set<string>): void {
  const pluginDir = join(root, "plugin");
  if (!inspectDirectory(pluginDir, "plugin/")) return;
  const stack = [pluginDir];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch (error) {
      addError("could not read " + dir.slice(root.length + 1) + ": " + errorMessage(error));
      continue;
    }
    for (const entry of entries) {
      if (entry === ".git" || entry === "node_modules") continue;
      const fullPath = join(dir, entry);
      let stat: ReturnType<typeof lstatSync>;
      try {
        stat = lstatSync(fullPath);
      } catch (error) {
        addError("could not inspect " + fullPath.slice(root.length + 1) + ": " + errorMessage(error));
        continue;
      }
      if (stat.isSymbolicLink()) {
        addError("symlinks are not allowed inside plugin files: " + fullPath.slice(root.length + 1));
        continue;
      }
      if (stat.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (stat.isFile()) seen.add(fullPath);
    }
  }
  if (!seen.has(entryPoint)) addError("entry point is not inside plugin/: " + entryPoint.slice(root.length + 1));
}

function validateI18n(root: string): number {
  const i18nDir = join(root, "plugin", "i18n");
  if (!inspectDirectory(i18nDir, "plugin/i18n")) return 0;
  let entries: string[];
  try {
    entries = readdirSync(i18nDir);
  } catch (error) {
    addError("could not read plugin/i18n: " + errorMessage(error));
    return 0;
  }
  const files = entries.filter((name) => name.endsWith(".json")).sort();
  if (!files.includes("en.json")) addError("plugin/i18n/en.json is missing");
  if (files.length === 0) {
    addError("plugin/i18n contains no JSON locale files");
    return 0;
  }
  for (const name of files) {
    const path = join(i18nDir, name);
    if (!checkFile(path, "i18n file '" + name + "'")) continue;
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      addError("could not read plugin/i18n/" + name + ": " + errorMessage(error));
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      addError("plugin/i18n/" + name + " is not valid JSON: " + errorMessage(error));
      continue;
    }
    if (!isRecord(parsed)) {
      addError("plugin/i18n/" + name + " must contain a JSON object");
      continue;
    }
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== "string" || value.trim() === "") {
        addError("plugin/i18n/" + name + " key '" + key + "' must be a non-empty string");
      }
    }
  }
  return files.length;
}

function validateAssets(root: string): number {
  const assetsDir = join(root, "plugin", "assets");
  if (!inspectDirectory(assetsDir, "plugin/assets")) return 0;
  let entries: string[];
  try {
    entries = readdirSync(assetsDir).sort();
  } catch (error) {
    addError("could not read plugin/assets: " + errorMessage(error));
    return 0;
  }
  if (entries.length === 0) {
    addError("plugin/assets is empty");
    return 0;
  }
  for (const name of entries) {
    const path = join(assetsDir, name);
    if (!checkFile(path, "asset '" + name + "'")) continue;
    let content: Buffer;
    try {
      content = readFileSync(path);
    } catch (error) {
      addError("could not read asset '" + name + "': " + errorMessage(error));
      continue;
    }
    if (content.length === 0) {
      addError("asset '" + name + "' is empty");
      continue;
    }
    if (name.endsWith(".svg") || name.endsWith(".svg.tpl")) {
      const text = content.toString("utf8").trim();
      if (!text.startsWith("<svg") || !text.endsWith("</svg>")) {
        addError("asset '" + name + "' does not look like a complete SVG document");
      }
    }
  }
  return entries.length;
}

function validatePlugin(folder: string): void {
  const root = resolve(folder);
  let rootStat: ReturnType<typeof lstatSync>;
  try {
    rootStat = lstatSync(root);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT") addError("plugin folder not found: " + folder);
    else addError("could not inspect plugin folder (" + folder + "): " + errorMessage(error));
    return;
  }
  if (!rootStat.isDirectory()) {
    addError("plugin folder is not a directory: " + folder);
    return;
  }

  const manifestPath = join(root, "manifest.json");
  if (!checkFile(manifestPath, "manifest.json")) return;

  let manifestText: string;
  try {
    manifestText = readFileSync(manifestPath, "utf8");
  } catch (error) {
    addError("could not read manifest.json: " + errorMessage(error));
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestText);
  } catch (error) {
    addError("manifest.json is not valid JSON: " + errorMessage(error));
    return;
  }
  if (!isRecord(parsed)) {
    addError("manifest.json must contain a JSON object");
    return;
  }

  if (parsed.schemaVersion !== 1) addError("unsupported or missing schemaVersion (expected 1)");

  for (const field of ["id", "name", "version", "kinds", "entryPoints"]) {
    if (!Object.prototype.hasOwnProperty.call(parsed, field)) addError("manifest missing required field '" + field + "'");
  }

  const id = parsed.id;
  if (typeof id !== "string" || id.length === 0) {
    addError("manifest 'id' must be a non-empty string");
  } else {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) addError("invalid plugin id '" + id + "'");
    if (id.includes("..")) addError("invalid plugin id '" + id + "'");
    if (id.startsWith("omarchy.")) addError("plugin id '" + id + "' uses the reserved omarchy.* namespace");
  }
  for (const field of ["name", "version"] as const) {
    if (typeof parsed[field] !== "string" || (parsed[field] as string).trim() === "") {
      addError("manifest '" + field + "' must be a non-empty string");
    }
  }

  const kinds = parsed.kinds;
  let kindList: string[] = [];
  if (!Array.isArray(kinds) || kinds.length === 0) {
    addError("'kinds' must be a non-empty array");
  } else {
    kindList = kinds.filter((kind): kind is string => typeof kind === "string" && kind.trim() !== "");
    if (kindList.length !== kinds.length) addError("all 'kinds' entries must be non-empty strings");
  }

  const entryPoints = parsed.entryPoints;
  const resolvedEntryPoints = new Map<string, string>();
  if (!isRecord(entryPoints)) {
    addError("'entryPoints' must be an object");
  } else {
    for (const [key, value] of Object.entries(entryPoints)) {
      const resolved = validateEntryPoint(root, key, value);
      if (resolved) resolvedEntryPoints.set(key, resolved);
    }
  }

  if (isRecord(entryPoints)) {
    for (const [kind, entryKey] of KIND_ENTRY_POINTS) {
      if (!kindList.includes(kind)) continue;
      if (!Object.prototype.hasOwnProperty.call(entryPoints, entryKey)) {
        addError("kind '" + kind + "' requires an 'entryPoints." + entryKey + "' to load");
      }
    }
  }

  const barWidget = parsed.barWidget;
  if (isRecord(barWidget) && Object.prototype.hasOwnProperty.call(barWidget, "defaultSection")) {
    const section = barWidget.defaultSection;
    if (typeof section !== "string" || !DEFAULT_SECTIONS.has(section)) {
      addError("'barWidget.defaultSection' must be left, centerBegin, center, centerEnd, tray, or right");
    }
  }

  const seenFiles = new Set<string>();
  const primaryEntryPoint = resolvedEntryPoints.values().next().value;
  if (primaryEntryPoint) validatePluginFiles(root, primaryEntryPoint, seenFiles);
  else validatePluginFiles(root, join(root, "plugin"), seenFiles);

  if (primaryEntryPoint) {
    try {
      const content = readFileSync(primaryEntryPoint, "utf8");
      if (content.trim().length === 0) addError("entry point '" + primaryEntryPoint.slice(root.length + 1) + "' is empty");
    } catch (error) {
      addError("could not read entry point '" + primaryEntryPoint.slice(root.length + 1) + "': " + errorMessage(error));
    }
  }

  const localeCount = validateI18n(root);
  const assetCount = validateAssets(root);

  if (errors.length > 0) {
    for (const error of errors) console.error("validate-plugin: " + error);
    process.exit(1);
  }
  const label = typeof id === "string" ? id : "plugin";
  const version = typeof parsed.version === "string" ? parsed.version : "?";
  const entryList = Array.from(resolvedEntryPoints.keys())
    .map((key) => key + " -> " + (entryPoints as Record<string, string>)[key])
    .join(", ");
  console.log("validate-plugin: OK — " + label + " v" + version + " (" + entryList + "; " + assetCount + " assets, " + localeCount + " locale file(s))");
}

const folder = process.argv[2] ?? ".";
validatePlugin(folder);
