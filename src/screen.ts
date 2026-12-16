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
  const readFile = options.readFile ?? ((path: string) => readFileSync(path));
  const unlink = options.unlink ?? ((path: string) => unlinkSync(path));
  const monitor = options.monitor ?? pickMonitor(await getMonitors(run));
  const dir = options.tmpDir ?? tmpdir();
  mkdirSync(dir, { recursive: true });
  shotCounter += 1;
  const path = join(dir, (options.filePrefix ?? "opendive-shot-") + String(process.pid) + "-" + String(Date.now()) + "-" + String(shotCounter) + ".jpg");
  const args = ["-t", "jpeg", "-q", String(options.config.quality)];
  if (monitor.name) args.push("-o", monitor.name);
  args.push(path);
  try {
    const result = await run("grim", args, { timeoutMs: options.timeoutMs ?? 5000 });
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
    return {
      dataUrl: "data:image/jpeg;base64," + bytes.toString("base64"),
      mime: "image/jpeg",
      width: monitor.width,
      height: monitor.height,
      bytes: bytes.length,
      monitor,
    };
  } finally {
    try {
      unlink(path);
    } catch {
      // ignore cleanup failure
    }
  }
}
