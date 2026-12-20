import { mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CaptureConfig } from "./config";
import { RunBinaryCommand, RunCommand, runBinaryCommand, runCommand } from "./exec";
import { frameDiffRatio, parsePpm, PpmFrame, SCREEN_CHANGED_RATIO } from "./motion";

export interface Monitor {
  name: string;
  width: number;
  height: number;
  scale: number;
  x: number;
  y: number;
  focused: boolean;
}

export interface Screenshot {
  dataUrl: string;
  mime: "image/jpeg";
  width: number;
  height: number;
  bytes: number;
  monitor: Monitor;
}

export interface ActiveWindowGeometry {
  at: [number, number];
  size: [number, number];
}

export interface ActiveWindowInfo {
  class: string;
  initialClass: string;
  title: string;
}

export interface CaptureOptions {
  config: CaptureConfig;
  maxBytes?: number;
  run?: RunCommand;
  runBinary?: RunBinaryCommand;
  readFile?: (path: string) => Buffer;
  unlink?: (path: string) => void;
  tmpDir?: string;
  monitor?: Monitor;
  timeoutMs?: number;
  filePrefix?: string;
  blockedApps?: string[];
  signal?: AbortSignal;
}

export const SETTLE_QUIET_MS = 120;
export const SETTLE_TIMEOUT_MS = 500;
export const SETTLE_POLL_MS = 60;
const DEFAULT_MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;

export interface ScreenProbeOptions {
  config: CaptureConfig;
  blockedApps?: string[];
  run?: RunCommand;
  runBinary?: RunBinaryCommand;
  monitor?: Monitor;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SettleOptions extends CaptureOptions {
  quietMs?: number;
  settleTimeoutMs?: number;
  pollMs?: number;
  probe?: (options: ScreenProbeOptions) => Promise<Buffer>;
  capture?: (options: CaptureOptions) => Promise<Screenshot>;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface SettledCapture {
  screenshot: Screenshot;
  stillChanging: boolean;
  settleMs: number;
}

let shotCounter = 0;

export async function getMonitors(run: RunCommand = runCommand): Promise<Monitor[]> {
  const result = await run("hyprctl", ["monitors", "-j"], { timeoutMs: 5000 });
  if (result.timedOut) throw new Error("hyprctl monitors timed out");
  if (result.code !== 0) throw new Error("hyprctl monitors failed: " + (result.stderr.trim() || result.error || String(result.code)));
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error("Could not parse hyprctl monitors JSON");
  }
  if (!Array.isArray(parsed)) throw new Error("hyprctl monitors returned no array");
  const monitors: Monitor[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const width = Number(m.width);
    const height = Number(m.height);
    const scale = Number(m.scale);
    if (typeof m.name !== "string" || !Number.isFinite(width) || !Number.isFinite(height) || !Number.isFinite(scale) || scale <= 0) continue;
    monitors.push({
      name: m.name,
      width,
      height,
      scale,
      x: Number(m.x) || 0,
      y: Number(m.y) || 0,
      focused: m.focused === true,
    });
  }
  if (monitors.length === 0) throw new Error("No monitors reported by Hyprland");
  return monitors;
}

export function pickMonitor(monitors: Monitor[], preferredName?: string): Monitor {
  if (preferredName) {
    const named = monitors.find((m) => m.name === preferredName);
    if (named) return named;
  }
  return monitors.find((m) => m.focused) ?? monitors[0];
}

export async function getActiveWindow(run: RunCommand = runCommand): Promise<ActiveWindowGeometry> {
  const result = await run("hyprctl", ["activewindow", "-j"], { timeoutMs: 5000 });
  if (result.timedOut) throw new Error("hyprctl activewindow timed out");
  if (result.code !== 0) throw new Error("hyprctl activewindow failed: " + (result.stderr.trim() || result.error || String(result.code)));
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error("Could not parse hyprctl activewindow JSON");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("No focused window for private capture");
  const raw = parsed as { at?: unknown; size?: unknown };
  if (
    !Array.isArray(raw.at) ||
    !Array.isArray(raw.size) ||
    raw.at.length < 2 ||
    raw.size.length < 2 ||
    !Number.isFinite(Number(raw.at[0])) ||
    !Number.isFinite(Number(raw.at[1])) ||
    !Number.isFinite(Number(raw.size[0])) ||
    !Number.isFinite(Number(raw.size[1])) ||
    Number(raw.size[0]) <= 0 ||
    Number(raw.size[1]) <= 0
  ) {
    throw new Error("No focused window for private capture");
  }
  return {
    at: [Math.round(Number(raw.at[0])), Math.round(Number(raw.at[1]))],
    size: [Math.round(Number(raw.size[0])), Math.round(Number(raw.size[1]))],
  };
}

export async function getActiveWindowInfo(run: RunCommand = runCommand): Promise<ActiveWindowInfo> {
  const result = await run("hyprctl", ["activewindow", "-j"], { timeoutMs: 5000 });
  if (result.timedOut) throw new Error("hyprctl activewindow timed out");
  if (result.code !== 0) throw new Error("hyprctl activewindow failed: " + (result.stderr.trim() || result.error || String(result.code)));
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error("Could not parse hyprctl activewindow JSON");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("No active window");
  const raw = parsed as { class?: unknown; initialClass?: unknown; title?: unknown };
  return {
    class: typeof raw.class === "string" ? raw.class : "",
    initialClass: typeof raw.initialClass === "string" ? raw.initialClass : "",
    title: typeof raw.title === "string" ? raw.title : "",
  };
}

export function findBlockedApp(info: ActiveWindowInfo, blockedApps: string[]): string | null {
  const haystacks = [info.class.toLowerCase(), info.initialClass.toLowerCase()];
  for (const pattern of blockedApps) {
    const needle = pattern.trim().toLowerCase();
    if (!needle) continue;
    if (haystacks.some((value) => value.includes(needle))) return pattern;
  }
  return null;
}

export function jpegDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 1 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = bytes[i + 1];
    i += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xda) break;
    if (i + 2 > bytes.length) break;
    const length = (bytes[i] << 8) | bytes[i + 1];
    if (length < 2) break;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (i + 6 >= bytes.length) break;
      const height = (bytes[i + 3] << 8) | bytes[i + 4];
      const width = (bytes[i + 5] << 8) | bytes[i + 6];
      if (width > 0 && height > 0) return { width, height };
      break;
    }
    i += length;
  }
  return null;
}

export function pixelToLayout(monitor: Monitor, pixelX: number, pixelY: number): { x: number; y: number } {
  if (!Number.isFinite(pixelX) || !Number.isFinite(pixelY)) throw new Error("Coordinates must be finite numbers");
  const logicalWidth = Math.max(1, Math.round(monitor.width / monitor.scale));
  const logicalHeight = Math.max(1, Math.round(monitor.height / monitor.scale));
  const localX = Math.max(0, Math.min(logicalWidth - 1, Math.round(pixelX / monitor.scale)));
  const localY = Math.max(0, Math.min(logicalHeight - 1, Math.round(pixelY / monitor.scale)));
  return { x: monitor.x + localX, y: monitor.y + localY };
}

async function assertNotBlocked(run: RunCommand, blockedApps?: string[]): Promise<void> {
  if (!blockedApps || blockedApps.length === 0) return;
  const info = await getActiveWindowInfo(run);
  const hit = findBlockedApp(info, blockedApps);
  if (hit) throw new Error("Capture blocked: active app is a blocked app (" + hit + ")");
}

interface CaptureTarget {
  baseMonitor: Monitor;
  targetMonitor: Monitor;
  privateWindow: boolean;
  targetArgs: string[];
}

async function resolveCaptureTarget(
  config: CaptureConfig,
  run: RunCommand,
  monitorOverride?: Monitor,
): Promise<CaptureTarget> {
  const baseMonitor = monitorOverride ?? pickMonitor(await getMonitors(run), config.monitor);
  const privateWindow = config.mode === "window";
  let targetMonitor: Monitor = baseMonitor;
  const targetArgs: string[] = [];
  if (privateWindow) {
    const geometry = await getActiveWindow(run);
    targetArgs.push(
      "-g",
      String(geometry.at[0]) + "," + String(geometry.at[1]) + " " + String(geometry.size[0]) + "x" + String(geometry.size[1]),
    );
    targetMonitor = {
      ...baseMonitor,
      name: "window",
      x: geometry.at[0],
      y: geometry.at[1],
      width: Math.max(1, Math.floor(geometry.size[0] * baseMonitor.scale)),
      height: Math.max(1, Math.floor(geometry.size[1] * baseMonitor.scale)),
      focused: true,
    };
  } else if (baseMonitor.name) {
    targetArgs.push("-o", baseMonitor.name);
  }
  return { baseMonitor, targetMonitor, privateWindow, targetArgs };
}

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function probeScreen(options: ScreenProbeOptions): Promise<Buffer> {
  const run = options.run ?? runCommand;
  const runBinary = options.runBinary ?? runBinaryCommand;
  throwIfAborted(options.signal);
  await assertNotBlocked(run, options.blockedApps);
  throwIfAborted(options.signal);
  const target = await resolveCaptureTarget(options.config, run, options.monitor);
  throwIfAborted(options.signal);
  const args = ["-t", "ppm", ...target.targetArgs, "-"];
  const result = await runBinary("grim", args, { timeoutMs: options.timeoutMs ?? 5000, signal: options.signal });
  throwIfAborted(options.signal);
  if (result.timedOut) throw new Error("grim probe timed out");
  if (result.code !== 0) {
    throw new Error("grim probe failed: " + (result.stderr.trim() || result.error || String(result.code)));
  }
  if (result.stdout.length === 0) throw new Error("grim probe produced empty output");
  return result.stdout;
}

export async function captureSettledScreen(options: SettleOptions): Promise<SettledCapture> {
  const quietMs = options.quietMs ?? SETTLE_QUIET_MS;
  const settleTimeoutMs = options.settleTimeoutMs ?? SETTLE_TIMEOUT_MS;
  const pollMs = options.pollMs ?? SETTLE_POLL_MS;
  const probeFn = options.probe ?? probeScreen;
  const captureFn = options.capture ?? ((captureOptions: CaptureOptions) => captureScreen(captureOptions));
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const started = now();
  let lastChangeAt = started;
  let previous: PpmFrame | null = null;
  let quiet = false;

  throwIfAborted(options.signal);
  for (;;) {
    throwIfAborted(options.signal);
    const elapsed = Math.max(0, now() - started);
    if (elapsed >= settleTimeoutMs) break;
    const remaining = Math.max(1, settleTimeoutMs - elapsed);
    const probeTimeoutMs = Math.max(1, Math.min(options.timeoutMs ?? 5000, remaining));
    let raw: Buffer;
    try {
      raw = await probeFn({
        config: options.config,
        blockedApps: options.blockedApps,
        run: options.run,
        runBinary: options.runBinary,
        monitor: options.monitor,
        timeoutMs: probeTimeoutMs,
        signal: options.signal,
      });
    } catch (error) {
      throwIfAborted(options.signal);
      if (error instanceof Error && error.message === "grim probe timed out") break;
      throw error;
    }
    throwIfAborted(options.signal);
    const frame = parsePpm(raw);
    if (!frame) break;
    const t = now();
    if (!previous) {
      previous = frame;
      lastChangeAt = t;
      if (t - started >= settleTimeoutMs) break;
      const remainingAfterFirst = Math.max(1, settleTimeoutMs - (t - started));
      await sleep(Math.max(1, Math.min(pollMs, remainingAfterFirst)), options.signal);
      throwIfAborted(options.signal);
      continue;
    }
    if (frameDiffRatio(previous, frame) > SCREEN_CHANGED_RATIO) lastChangeAt = t;
    previous = frame;
    if (t - lastChangeAt >= quietMs) {
      quiet = true;
      break;
    }
    if (t - started >= settleTimeoutMs) break;
    const remainingAfter = Math.max(1, settleTimeoutMs - (t - started));
    await sleep(Math.max(1, Math.min(pollMs, remainingAfter)), options.signal);
    throwIfAborted(options.signal);
  }

  const settleMs = Math.max(0, now() - started);
  throwIfAborted(options.signal);
  const screenshot = await captureFn(options);
  throwIfAborted(options.signal);
  return { screenshot, stillChanging: !quiet, settleMs };
}

export async function captureScreen(options: CaptureOptions): Promise<Screenshot> {
  const run = options.run ?? runCommand;
  throwIfAborted(options.signal);
  await assertNotBlocked(run, options.blockedApps);
  throwIfAborted(options.signal);
  const readFile = options.readFile ?? ((path: string) => readFileSync(path));
  const unlink = options.unlink ?? ((path: string) => unlinkSync(path));
  const target = await resolveCaptureTarget(options.config, run, options.monitor);
  throwIfAborted(options.signal);
  const baseMonitor = target.baseMonitor;
  const privateWindow = target.privateWindow;
  let targetMonitor = target.targetMonitor;
  const grimArgs: string[] = ["-t", "jpeg", "-q", String(options.config.quality), ...target.targetArgs];
  const dir = options.tmpDir ?? tmpdir();
  mkdirSync(dir, { recursive: true });
  shotCounter += 1;
  const path = join(dir, (options.filePrefix ?? "omarchy-dive-shot-") + String(process.pid) + "-" + String(Date.now()) + "-" + String(shotCounter) + ".jpg");
  grimArgs.push(path);
  try {
    const result = await run("grim", grimArgs, { timeoutMs: options.timeoutMs ?? 5000, signal: options.signal });
    throwIfAborted(options.signal);
    if (result.timedOut) throw new Error("grim screenshot timed out");
    if (result.code !== 0) throw new Error("grim screenshot failed: " + (result.stderr.trim() || result.error || String(result.code)));
    let bytes: Buffer;
    try {
      bytes = readFile(path);
    } catch (error) {
      throw new Error("Could not read screenshot: " + (error instanceof Error ? error.message : String(error)));
    }
    if (bytes.length === 0) throw new Error("grim produced an empty screenshot");
    if (bytes.length > (options.maxBytes ?? DEFAULT_MAX_SCREENSHOT_BYTES)) throw new Error("Screenshot too large: " + String(bytes.length) + " bytes");
    if (privateWindow) {
      const dims = jpegDimensions(bytes);
      if (dims) {
        targetMonitor = { ...targetMonitor, width: dims.width, height: dims.height };
      }
    }
    return {
      dataUrl: "data:image/jpeg;base64," + bytes.toString("base64"),
      mime: "image/jpeg",
      width: privateWindow ? targetMonitor.width : baseMonitor.width,
      height: privateWindow ? targetMonitor.height : baseMonitor.height,
      bytes: bytes.length,
      monitor: targetMonitor,
    };
  } finally {
    try {
      unlink(path);
    } catch {
      // ignore cleanup failure
    }
  }
}
