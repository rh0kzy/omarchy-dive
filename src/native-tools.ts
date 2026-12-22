import { runCommand, type ExecResult, type RunCommand } from "./exec";
import { findBlockedApp, getActiveWindowInfo } from "./screen";

export const NATIVE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "computer_controls",
  "computer_read",
  "computer_press",
  "browser_open",
  "browser_controls",
  "browser_read",
  "browser_press",
]);

export interface NativeToolDeps {
  run?: RunCommand;
  blockedApps?: string[];
}

const TIMEOUT_MS = 20000;
const MAX_OUTPUT = 20000;
const COMPUTER_FALLBACK =
  "Fall back to screenshot + click/click_and_type/type_text/press_key/scroll/drag tools.";
const BROWSER_FALLBACK =
  "Fall back to open_app google-chrome-stable + screenshot/click/type_text tools.";

function clip(text: string): string {
  if (text.length <= MAX_OUTPUT) return text;
  return text.slice(0, MAX_OUTPUT) + "\n[output truncated at " + String(MAX_OUTPUT) + " characters]";
}

function firstLine(text: string): string {
  return (text.split("\n").find((line) => line.trim()) ?? "").trim().slice(0, 300);
}

function stringArg(args: Record<string, unknown>, key: string, maxLength = 300): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(key + " must be a string");
  if (value.length > maxLength) throw new Error(key + " too long");
  return value;
}

function windowArg(args: Record<string, unknown>): string | undefined {
  const value = stringArg(args, "window", 300);
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function requiredTarget(args: Record<string, unknown>): string {
  const value = args.target;
  let text: string;
  if (typeof value === "string") text = value.trim();
  else if (typeof value === "number" && Number.isFinite(value)) text = String(value);
  else throw new Error("target is required");
  if (!text) throw new Error("target is required");
  if (text.length > 300) throw new Error("target too long");
  if (text.startsWith("-")) throw new Error("target must not start with '-'");
  return text;
}

function boolArg(args: Record<string, unknown>, key: string): boolean {
  const value = args[key];
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new Error(key + " must be a boolean");
  return value;
}

function optionalInt(args: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(key + " must be an integer");
  const rounded = Math.round(value);
  if (rounded < min || rounded > max) throw new Error(key + " out of range");
  return rounded;
}

async function blockedReason(deps: NativeToolDeps, windowQuery?: string): Promise<string | null> {
  const blockedApps = deps.blockedApps ?? [];
  if (blockedApps.length === 0) return null;
  if (windowQuery) {
    const lower = windowQuery.toLowerCase();
    const hit = blockedApps.find((pattern) => lower.includes(pattern.toLowerCase()));
    if (hit) {
      return "Blocked app (" + hit + "): native accessibility access is refused for password-manager windows.";
    }
    return null;
  }
  const run = deps.run ?? runCommand;
  try {
    const info = await getActiveWindowInfo(run);
    const hit = findBlockedApp(info, blockedApps);
    if (hit) {
      return "Blocked app (" + hit + "): native accessibility access is refused for password-manager windows.";
    }
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return (
      "Blocked-app guard could not verify the active window (" +
      message +
      "); native accessibility access is refused."
    );
  }
}

async function runNative(
  deps: NativeToolDeps,
  args: string[],
  label: string,
  fallback: string,
): Promise<string> {
  const run = deps.run ?? runCommand;
  let result: ExecResult;
  try {
    result = await run("omarchy", args, { timeoutMs: TIMEOUT_MS });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return "Error: " + label + " failed (" + message + "). " + fallback;
  }
  const stdout = result.stdout.trim();
  const stderr = result.stderr.trim();
  const detail = [stdout, stderr].filter(Boolean).join("\n");
  if (result.error && result.code === null) {
    return (
      "Error: " +
      label +
      " unavailable (" +
      result.error +
      "). Use the screenshot + coordinate tools instead. " +
      fallback
    );
  }
  if (result.timedOut) {
    return "Error: " + label + " timed out after " + String(TIMEOUT_MS / 1000) + "s. " + fallback;
  }
  if (result.code === 3) {
    return (
      "Error: " +
      label +
      " found no unique match" +
      (detail ? ": " + detail : "") +
      ". List controls or tabs again, or fall back. " +
      fallback
    );
  }
  if (result.code !== 0) {
    if (/accessibility library is missing|No module named 'gi'|at-spi2-core|at-spi/i.test(detail)) {
      return (
        "Error: desktop accessibility is not available (" +
        firstLine(stderr || stdout) +
        "). Fix: omarchy pkg add python-gobject at-spi2-core. " +
        fallback
      );
    }
    return "Error: " + label + " failed" + (detail ? ": " + detail : "") + ". " + fallback;
  }
  if (stdout) return clip(stdout);
  if (stderr) return clip(stderr);
  return "Done.";
}

export async function executeNativeTool(
  name: string,
  args: Record<string, unknown>,
  deps: NativeToolDeps = {},
): Promise<string | null> {
  if (!NATIVE_TOOL_NAMES.has(name)) return null;

  if (name === "computer_controls") {
    const windowQuery = windowArg(args);
    const blocked = await blockedReason(deps, windowQuery);
    if (blocked) return "Error: " + blocked;
    const find = stringArg(args, "find", 200)?.trim();
    const role = stringArg(args, "role", 100)?.trim();
    const limit = optionalInt(args, "limit", 1, 6000);
    const cmd = ["agent", "computer", "controls", "--foreground"];
    if (windowQuery) cmd.push("--window", windowQuery);
    if (find) cmd.push("--find", find);
    if (role) cmd.push("--role", role);
    if (limit !== undefined) cmd.push("--limit", String(limit));
    if (boolArg(args, "scroll")) cmd.push("--scroll");
    return runNative(deps, cmd, "computer controls", COMPUTER_FALLBACK);
  }

  if (name === "computer_read") {
    const windowQuery = windowArg(args);
    const blocked = await blockedReason(deps, windowQuery);
    if (blocked) return "Error: " + blocked;
    const limit = optionalInt(args, "limit", 1, 100000);
    const cmd = ["agent", "computer", "read", "--foreground"];
    if (windowQuery) cmd.push("--window", windowQuery);
    if (limit !== undefined) cmd.push("--limit", String(limit));
    return runNative(deps, cmd, "computer read", COMPUTER_FALLBACK);
  }

  if (name === "computer_press") {
    const target = requiredTarget(args);
    const windowQuery = windowArg(args);
    const blocked = await blockedReason(deps, windowQuery);
    if (blocked) return "Error: " + blocked;
    const role = stringArg(args, "role", 100)?.trim();
    const text = stringArg(args, "text", 5000);
    const enter = boolArg(args, "enter");
    if (enter && text === undefined) throw new Error("enter requires text");
    const cmd = ["agent", "computer", "press", target, "--foreground"];
    if (windowQuery) cmd.push("--window", windowQuery);
    if (role) cmd.push("--role", role);
    if (text !== undefined) cmd.push("--text", text);
    if (enter) cmd.push("--enter");
    if (boolArg(args, "confirm")) cmd.push("--confirm");
    return runNative(deps, cmd, "computer press", COMPUTER_FALLBACK);
  }

  if (name === "browser_open") {
    const url = stringArg(args, "url", 2000)?.trim();
    if (!url) throw new Error("url is required");
    if (url.startsWith("-") || /[\r\n\0]/.test(url)) throw new Error("url is invalid");
    const cmd = ["agent", "browser", "open", url];
    if (boolArg(args, "new_tab")) cmd.push("--new-tab");
    return runNative(deps, cmd, "browser open", BROWSER_FALLBACK);
  }

  if (name === "browser_controls") {
    const find = stringArg(args, "find", 200)?.trim();
    const role = stringArg(args, "role", 100)?.trim();
    const limit = optionalInt(args, "limit", 1, 6000);
    const cmd = ["agent", "browser", "controls"];
    if (boolArg(args, "all")) cmd.push("--all");
    if (find) cmd.push("--find", find);
    if (role) cmd.push("--role", role);
    if (limit !== undefined) cmd.push("--limit", String(limit));
    return runNative(deps, cmd, "browser controls", BROWSER_FALLBACK);
  }

  if (name === "browser_read") {
    const limit = optionalInt(args, "limit", 1, 100000);
    const cmd = ["agent", "browser", "read"];
    if (limit !== undefined) cmd.push("--limit", String(limit));
    return runNative(deps, cmd, "browser read", BROWSER_FALLBACK);
  }

  // browser_press
  const target = requiredTarget(args);
  const role = stringArg(args, "role", 100)?.trim();
  const text = stringArg(args, "text", 5000);
  const enter = boolArg(args, "enter");
  if (enter && text === undefined) throw new Error("enter requires text");
  const cmd = ["agent", "browser", "press", target];
  if (role) cmd.push("--role", role);
  if (text !== undefined) cmd.push("--text", text);
  if (enter) cmd.push("--enter");
  if (boolArg(args, "confirm")) cmd.push("--confirm");
  return runNative(deps, cmd, "browser press", BROWSER_FALLBACK);
}
