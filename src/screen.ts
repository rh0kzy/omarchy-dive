import { mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CaptureConfig } from "./config";
import { RunCommand, runCommand } from "./exec";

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
  maxBytes: number;
  run?: RunCommand;
  readFile?: (path: string) => Buffer;
  unlink?: (path: string) => void;
  tmpDir?: string;
  monitor?: Monitor;
  timeoutMs?: number;
  filePrefix?: string;
  blockedApps?: string[];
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

export async function captureScreen(options: CaptureOptions): Promise<Screenshot> {
  const run = options.run ?? runCommand;
  if (options.blockedApps && options.blockedApps.length > 0) {
    const info = await getActiveWindowInfo(run);
    const hit = findBlockedApp(info, options.blockedApps);
    if (hit) throw new Error("Capture blocked: active app is a blocked app (" + hit + ")");
  }
  const readFile = options.readFile ?? ((path: string) => readFileSync(path));
  const unlink = options.unlink ?? ((path: string) => unlinkSync(path));
  const baseMonitor = options.monitor ?? pickMonitor(await getMonitors(run), options.config.monitor);
  const privateWindow = options.config.mode === "window";
  let targetMonitor: Monitor = baseMonitor;
  let grimArgs: string[] = ["-t", "jpeg", "-q", String(options.config.quality)];
  if (privateWindow) {
    const geometry = await getActiveWindow(run);
    grimArgs.push("-g", String(geometry.at[0]) + "," + String(geometry.at[1]) + " " + String(geometry.size[0]) + "x" + String(geometry.size[1]));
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
    grimArgs.push("-o", baseMonitor.name);
  }
  const dir = options.tmpDir ?? tmpdir();
  mkdirSync(dir, { recursive: true });
  shotCounter += 1;
  const path = join(dir, (options.filePrefix ?? "omarchy-dive-shot-") + String(process.pid) + "-" + String(Date.now()) + "-" + String(shotCounter) + ".jpg");
  grimArgs.push(path);
  try {
    const result = await run("grim", grimArgs, { timeoutMs: options.timeoutMs ?? 5000 });
    if (result.timedOut) throw new Error("grim screenshot timed out");
    if (result.code !== 0) throw new Error("grim screenshot failed: " + (result.stderr.trim() || result.error || String(result.code)));
    let bytes: Buffer;
    try {
      bytes = readFile(path);
    } catch (error) {
      throw new Error("Could not read screenshot: " + (error instanceof Error ? error.message : String(error)));
    }
    if (bytes.length === 0) throw new Error("grim produced an empty screenshot");
    if (bytes.length > options.maxBytes) throw new Error("Screenshot too large: " + String(bytes.length) + " bytes");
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
