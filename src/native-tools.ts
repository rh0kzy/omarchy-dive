import { displayText, displayToken } from "./approval-text";
import { runCommand, type ExecResult, type RunCommand } from "./exec";
import { findBlockedApp } from "./screen";

export const NATIVE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "computer_controls",
  "computer_read",
  "computer_press",
  "browser_open",
  "browser_controls",
  "browser_read",
  "browser_press",
]);

export interface NativeApprovalOutcome {
  approved: boolean;
  failure?: "unavailable" | "denied" | "error";
  errorMessage?: string;
}

export interface NativeToolResult {
  output: string;
  blocked?: boolean;
  approvalDenied?: boolean;
  cancelMessage?: string;
}

export interface NativeToolDeps {
  run?: RunCommand;
  blockedApps?: string[];
  /**
   * Required before mutating native tools run. When omitted, mutating native tools fail closed
   * unless `allowUnapproved: true` explicitly opts into full access.
   */
  approve?: (action: string, detail: string) => Promise<NativeApprovalOutcome>;
  /** Explicit full-access opt-in; only supplied when the safety gate is disabled. */
  allowUnapproved?: boolean;
}

const TIMEOUT_MS = 20000;
const MAX_APPROVAL_DETAIL = 2000;
const MAX_OUTPUT = 20000;
const MAX_ERROR_DETAIL = 4000;
const COMPUTER_FALLBACK =
  "Fall back to screenshot + click/click_and_type/type_text/press_key/scroll/drag tools.";
const BROWSER_FALLBACK =
  "Fall back to open_app google-chrome-stable + screenshot/click/type_text tools.";

function clipAt(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + "\n[output truncated at " + String(max) + " characters]";
}

function clip(text: string): string {
  return clipAt(text, MAX_OUTPUT);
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

function optionValue(args: Record<string, unknown>, key: string, maxLength: number): string | undefined {
  const value = stringArg(args, key, maxLength)?.trim();
  if (!value) return undefined;
  if (value.startsWith("-")) throw new Error(key + " must not start with '-'");
  return value;
}

function windowArg(args: Record<string, unknown>): string | undefined {
  return optionValue(args, "window", 300);
}

function textArg(args: Record<string, unknown>): string | undefined {
  const value = stringArg(args, "text", 5000);
  if (value === undefined) return undefined;
  if (value === "-") throw new Error("text must not be '-' (stdin is not available)");
  if (value.startsWith("-")) throw new Error("text must not start with '-'");
  return value;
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

interface NativeWindow {
  address: string;
  class: string;
  initialClass: string;
  title: string;
}

function windowFromJson(value: unknown): NativeWindow | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.address !== "string" || !raw.address.trim()) return null;
  return {
    address: raw.address.trim(),
    class: typeof raw.class === "string" ? raw.class : "",
    initialClass: typeof raw.initialClass === "string" ? raw.initialClass : "",
    title: typeof raw.title === "string" ? raw.title : "",
  };
}

function blockedWindowMessage(hit: string): string {
  return "Blocked app (" + hit + "): native accessibility access is refused for password-manager windows.";
}

interface ComputerTarget {
  address?: string;
  error?: string;
}

/**
 * Resolve the exact window address for a computer tool when the blocked-app guard is active.
 * The resolved address is passed back with `--window` so focus cannot move to a password manager
 * between the guard check and the CLI acting (TOCTOU).
 */
async function resolveComputerTarget(deps: NativeToolDeps, windowQuery?: string): Promise<ComputerTarget> {
  const blockedApps = deps.blockedApps ?? [];
  if (blockedApps.length === 0) return {};
  const run = deps.run ?? runCommand;
  if (windowQuery) {
    const lower = windowQuery.toLowerCase();
    const quickHit = blockedApps.find((pattern) => {
      const normalized = pattern.toLowerCase();
      return lower.includes(normalized) || (lower.length >= 4 && normalized.includes(lower));
    });
    if (quickHit) return { error: blockedWindowMessage(quickHit) };
    const result = await run("hyprctl", ["clients", "-j"], { timeoutMs: 5000 });
    if (result.timedOut) {
      return {
        error: "Blocked-app guard could not verify the window (hyprctl clients timed out); native accessibility access is refused.",
      };
    }
    if (result.code !== 0) {
      return {
        error:
          "Blocked-app guard could not verify the window (" +
          (result.stderr.trim() || result.error || "hyprctl clients failed") +
          "); native accessibility access is refused.",
      };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch {
      return {
        error: "Blocked-app guard could not verify the window (invalid hyprctl clients JSON); native accessibility access is refused.",
      };
    }
    if (!Array.isArray(parsed)) {
      return {
        error: "Blocked-app guard could not verify the window (invalid hyprctl clients JSON); native accessibility access is refused.",
      };
    }
    const clients = parsed.map(windowFromJson).filter((client): client is NativeWindow => client !== null);
    const wanted = windowQuery.replace(/^address:/i, "").trim();
    let matches: NativeWindow[];
    if (wanted.toLowerCase().startsWith("0x")) {
      matches = clients.filter((client) => client.address.toLowerCase() === wanted.toLowerCase());
    } else {
      const needle = wanted.toLowerCase();
      const exact = clients.filter((client) =>
        [client.class, client.initialClass, client.title].some((value) => value.toLowerCase() === needle),
      );
      const partial = clients.filter((client) =>
        [client.class, client.initialClass, client.title].some((value) => value.toLowerCase().includes(needle)),
      );
      matches = exact.length > 0 ? exact : partial;
    }
    if (matches.length === 0) {
      return {
        error:
          "Blocked-app guard could not verify window \"" +
          windowQuery +
          "\" (no matching window); native accessibility access is refused.",
      };
    }
    if (matches.length > 1) {
      return {
        error:
          "Blocked-app guard found " +
          String(matches.length) +
          " windows for \"" +
          windowQuery +
          "\" (" +
          matches.map((client) => client.address + " " + client.class).join(", ") +
          "); pass one window address to --window.",
      };
    }
    const target = matches[0];
    const hit = findBlockedApp(
      { class: target.class, initialClass: target.initialClass, title: target.title },
      blockedApps,
    );
    if (hit) return { error: blockedWindowMessage(hit) };
    return { address: target.address };
  }

  const result = await run("hyprctl", ["activewindow", "-j"], { timeoutMs: 5000 });
  if (result.timedOut) {
    return {
      error: "Blocked-app guard could not verify the active window (hyprctl activewindow timed out); native accessibility access is refused.",
    };
  }
  if (result.code !== 0) {
    return {
      error:
        "Blocked-app guard could not verify the active window (" +
        (result.stderr.trim() || result.error || "hyprctl activewindow failed") +
        "); native accessibility access is refused.",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return {
      error: "Blocked-app guard could not verify the active window (invalid JSON); native accessibility access is refused.",
    };
  }
  const windowInfo = windowFromJson(parsed);
  if (!windowInfo) {
    return {
      error: "Blocked-app guard could not verify the active window (no active window address); native accessibility access is refused.",
    };
  }
  const hit = findBlockedApp(
    { class: windowInfo.class, initialClass: windowInfo.initialClass, title: windowInfo.title },
    blockedApps,
  );
  if (hit) return { error: blockedWindowMessage(hit) };
  return { address: windowInfo.address };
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
  const detail = clipAt([stdout, stderr].filter(Boolean).join("\n"), MAX_ERROR_DETAIL);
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


function approvalToken(value: string, max = 180): string {
  return displayToken(value.length > max ? value.slice(0, max) + "..." : value);
}

interface NativeApprovalRequest {
  action: string;
  detail: string;
  subject: string;
}

async function approveNative(deps: NativeToolDeps, request: NativeApprovalRequest): Promise<NativeToolResult | null> {
  if (request.detail.length > MAX_APPROVAL_DETAIL) {
    throw new Error("approval details too long to show (max 2000 characters)");
  }
  let outcome: NativeApprovalOutcome;
  if (!deps.approve) {
    if (deps.allowUnapproved === true) return null;
    outcome = { approved: false, failure: "unavailable" };
  } else {
    try {
      outcome = await deps.approve(request.action, request.detail);
    } catch (error) {
      outcome = {
        approved: false,
        failure: "error",
        errorMessage: error instanceof Error ? error.message : String(error),
      };
    }
  }
  if (outcome.approved === true) return null;
  if (outcome.failure === "unavailable") {
    return {
      output: "DENIED: approval is unavailable; " + request.subject + " was not performed. The task was cancelled.",
      blocked: true,
      approvalDenied: true,
      cancelMessage: "Cancelled — approval is unavailable; " + request.subject + " was not performed.",
    };
  }
  if (outcome.failure === "error") {
    return {
      output:
        "DENIED: approval failed (" +
        displayText(outcome.errorMessage ?? "") +
        "); " +
        request.subject +
        " was not performed. The task was cancelled.",
      blocked: true,
      approvalDenied: true,
      cancelMessage: "Cancelled — approval failed; " + request.subject + " was not performed.",
    };
  }
  return {
    output: "DENIED: the user denied " + request.subject + "; it was not performed. The task was cancelled.",
    blocked: true,
    approvalDenied: true,
    cancelMessage: "Cancelled — the user denied " + request.subject + ".",
  };
}

export async function executeNativeTool(
  name: string,
  args: Record<string, unknown>,
  deps: NativeToolDeps = {},
): Promise<NativeToolResult | null> {
  if (!NATIVE_TOOL_NAMES.has(name)) return null;

  if (name === "computer_controls") {
    const windowQuery = windowArg(args);
    const find = optionValue(args, "find", 200);
    const role = optionValue(args, "role", 100);
    const limit = optionalInt(args, "limit", 1, 6000);
    const scroll = boolArg(args, "scroll");
    const target = await resolveComputerTarget(deps, windowQuery);
    if (target.error) return { output: "Error: " + target.error };
    const targetWindow = target.address ?? windowQuery;
    const cmd = ["agent", "computer", "controls", "--foreground"];
    if (targetWindow) cmd.push("--window", targetWindow);
    if (find) cmd.push("--find", find);
    if (role) cmd.push("--role", role);
    if (limit !== undefined) cmd.push("--limit", String(limit));
    if (scroll) cmd.push("--scroll");
    return { output: await runNative(deps, cmd, "computer controls", COMPUTER_FALLBACK) };
  }

  if (name === "computer_read") {
    const windowQuery = windowArg(args);
    const limit = optionalInt(args, "limit", 1, 100000);
    const target = await resolveComputerTarget(deps, windowQuery);
    if (target.error) return { output: "Error: " + target.error };
    const targetWindow = target.address ?? windowQuery;
    const cmd = ["agent", "computer", "read", "--foreground"];
    if (targetWindow) cmd.push("--window", targetWindow);
    if (limit !== undefined) cmd.push("--limit", String(limit));
    return { output: await runNative(deps, cmd, "computer read", COMPUTER_FALLBACK) };
  }

  if (name === "computer_press") {
    const control = requiredTarget(args);
    const windowQuery = windowArg(args);
    const role = optionValue(args, "role", 100);
    const text = textArg(args);
    const enter = boolArg(args, "enter");
    const confirm = boolArg(args, "confirm");
    if (enter && (text === undefined || text.trim() === "")) throw new Error("enter requires text");
    const target = await resolveComputerTarget(deps, windowQuery);
    if (target.error) return { output: "Error: " + target.error };
    const targetWindow = target.address ?? windowQuery;
    const details = ["control " + displayToken(control)];
    if (windowQuery) details.push("window " + displayToken(windowQuery));
    if (role) details.push("role " + displayToken(role));
    if (text !== undefined) details.push("text " + displayToken(text));
    if (enter) details.push("press Enter");
    if (confirm) details.push("confirm");
    const denied = await approveNative(deps, {
      action: "Press desktop control " + approvalToken(control),
      detail: details.join("; "),
      subject: "pressing desktop control " + approvalToken(control),
    });
    if (denied) return denied;
    const cmd = ["agent", "computer", "press", control, "--foreground"];
    if (targetWindow) cmd.push("--window", targetWindow);
    if (role) cmd.push("--role", role);
    if (text !== undefined) cmd.push("--text", text);
    if (enter) cmd.push("--enter");
    if (confirm) cmd.push("--confirm");
    return { output: await runNative(deps, cmd, "computer press", COMPUTER_FALLBACK) };
  }

  if (name === "browser_open") {
    const rawUrl = stringArg(args, "url", 2000)?.trim();
    if (!rawUrl) throw new Error("url is required");
    if (rawUrl.startsWith("-") || /[\s\r\n\0]/.test(rawUrl)) throw new Error("url is invalid");
    const isHttp = /^https?:\/\//i.test(rawUrl);
    const isDomain =
      /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)+|localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#].*)?$/i.test(rawUrl);
    if (!isHttp && !isDomain) {
      throw new Error("url must use http:// or https:// (or a bare domain name)");
    }
    const newTab = boolArg(args, "new_tab");
    const denied = await approveNative(deps, {
      action: "Open URL in Omarchy browser",
      detail: "URL " + displayToken(rawUrl) + (newTab ? "; open in a new tab" : ""),
      subject: "opening URL " + approvalToken(rawUrl),
    });
    if (denied) return denied;
    const cmd = ["agent", "browser", "open", rawUrl];
    if (newTab) cmd.push("--new-tab");
    return { output: await runNative(deps, cmd, "browser open", BROWSER_FALLBACK) };
  }

  if (name === "browser_controls") {
    const find = optionValue(args, "find", 200);
    const role = optionValue(args, "role", 100);
    const limit = optionalInt(args, "limit", 1, 5000);
    const cmd = ["agent", "browser", "controls"];
    if (boolArg(args, "all")) cmd.push("--all");
    if (find) cmd.push("--find", find);
    if (role) cmd.push("--role", role);
    if (limit !== undefined) cmd.push("--limit", String(limit));
    return { output: await runNative(deps, cmd, "browser controls", BROWSER_FALLBACK) };
  }

  if (name === "browser_read") {
    const limit = optionalInt(args, "limit", 1, 100000);
    const cmd = ["agent", "browser", "read"];
    if (limit !== undefined) cmd.push("--limit", String(limit));
    return { output: await runNative(deps, cmd, "browser read", BROWSER_FALLBACK) };
  }

  // browser_press
  const target = requiredTarget(args);
  const role = optionValue(args, "role", 100);
  const text = textArg(args);
  const enter = boolArg(args, "enter");
  const confirm = boolArg(args, "confirm");
  if (enter && (text === undefined || text.trim() === "")) throw new Error("enter requires text");
  const details = ["control " + displayToken(target)];
  if (role) details.push("role " + displayToken(role));
  if (text !== undefined) details.push("text " + displayToken(text));
  if (enter) details.push("press Enter");
  if (confirm) details.push("confirm");
  const denied = await approveNative(deps, {
    action: "Press browser control " + approvalToken(target),
    detail: details.join("; "),
    subject: "pressing browser control " + approvalToken(target),
  });
  if (denied) return denied;
  const cmd = ["agent", "browser", "press", target];
  if (role) cmd.push("--role", role);
  if (text !== undefined) cmd.push("--text", text);
  if (enter) cmd.push("--enter");
  if (confirm) cmd.push("--confirm");
  return { output: await runNative(deps, cmd, "browser press", BROWSER_FALLBACK) };
}
