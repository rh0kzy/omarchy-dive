import { spawn } from "node:child_process";
import { RunCommand, runCommand } from "./exec";

export type MouseButton = "left" | "right" | "middle";

export interface ActuatorDeps {
  run?: RunCommand;
  sleep?: (ms: number) => Promise<void>;
  launch?: (command: string, args: string[]) => Promise<void>;
}

const BUTTONS: Record<MouseButton, { click: string; down: string; up: string }> = {
  left: { click: "0xC0", down: "0x40", up: "0x80" },
  right: { click: "0xC1", down: "0x41", up: "0x81" },
  middle: { click: "0xC2", down: "0x42", up: "0x82" },
};

const KEY_ALIASES: Record<string, string> = {
  enter: "Return",
  return: "Return",
  esc: "Escape",
  escape: "Escape",
  tab: "Tab",
  space: "space",
  backspace: "BackSpace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "Page_Up",
  pagedown: "Page_Down",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  minus: "minus",
  comma: "comma",
  period: "period",
  slash: "slash",
  semicolon: "semicolon",
  apostrophe: "apostrophe",
  equal: "equal",
  bracketleft: "bracketleft",
  bracketright: "bracketright",
  backslash: "backslash",
  grave: "grave",
};

const MODIFIERS: Record<string, string> = {
  ctrl: "ctrl",
  control: "ctrl",
  shift: "shift",
  alt: "alt",
  option: "alt",
  super: "logo",
  meta: "logo",
  win: "logo",
  logo: "logo",
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultLaunch(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, { detached: true, stdio: "ignore" });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    child.once("error", (error) => reject(error));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

export function buildKeyArgs(combo: string): string[] {
  if (typeof combo !== "string" || !combo.trim()) throw new Error("key combo must be non-empty");
  const tokens = combo.split("+").map((s) => s.trim());
  if (tokens.some((t) => !t)) throw new Error("invalid key combo: " + combo);
  const keyToken = tokens.pop() as string;
  const args: string[] = [];
  for (const token of tokens) {
    const mod = MODIFIERS[token.toLowerCase()];
    if (!mod) throw new Error("unknown modifier: " + token);
    args.push("-M", mod);
  }
  const lower = keyToken.toLowerCase();
  let key: string;
  if (KEY_ALIASES[lower]) key = KEY_ALIASES[lower];
  else if (/^f([1-9]|1[0-2])$/.test(lower)) key = "F" + lower.slice(1);
  else if (/^[a-z0-9]$/.test(lower)) key = lower;
  else if (/^[A-Za-z0-9_]+$/.test(keyToken)) key = keyToken;
  else throw new Error("unsupported key: " + keyToken);
  args.push("-k", key);
  return args;
}

function toInt(value: number, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(name + " must be a finite number");
  return Math.round(value);
}

export class Actuator {
  private run: RunCommand;
  private sleep: (ms: number) => Promise<void>;
  private launch: (command: string, args: string[]) => Promise<void>;

  constructor(deps: ActuatorDeps = {}) {
    this.run = deps.run ?? runCommand;
    this.sleep = deps.sleep ?? defaultSleep;
    this.launch = deps.launch ?? defaultLaunch;
  }

  private async must(cmd: string, args: string[], options: { input?: string; timeoutMs?: number } = {}): Promise<void> {
    const result = await this.run(cmd, args, options);
    if (result.timedOut) throw new Error(cmd + " timed out");
    if (result.code !== 0) {
      throw new Error(cmd + " failed: " + (result.stderr.trim() || result.error || "exit " + String(result.code)));
    }
  }

  async moveTo(x: number, y: number): Promise<void> {
    const px = toInt(x, "x");
    const py = toInt(y, "y");
    await this.must("hyprctl", ["dispatch", "hl.dsp.cursor.move({x=" + String(px) + ", y=" + String(py) + "})"], { timeoutMs: 5000 });
  }

  async click(x: number, y: number, button: MouseButton = "left"): Promise<void> {
    const codes = BUTTONS[button];
    if (!codes) throw new Error("unknown mouse button: " + String(button));
    await this.moveTo(x, y);
    await this.must("ydotool", ["click", codes.click], { timeoutMs: 5000 });
  }

  async type(text: string): Promise<void> {
    if (typeof text !== "string") throw new Error("text must be a string");
    if (text.length === 0) return;
    if (text.length > 5000) throw new Error("text too long (max 5000 characters)");
    await this.must("ydotool", ["type", "-f", "-"], {
      input: text,
      timeoutMs: Math.min(30000, 3000 + text.length * 8),
    });
  }

  async key(combo: string): Promise<void> {
    const args = buildKeyArgs(combo);
    await this.must("wtype", args, { timeoutMs: 5000 });
  }

  async scroll(dx: number, dy: number): Promise<void> {
    const sx = toInt(dx, "dx");
    const sy = toInt(dy, "dy");
    if (Math.abs(sx) > 20 || Math.abs(sy) > 20) throw new Error("scroll amount out of range (max 20)");
    if (sx === 0 && sy === 0) return;
    await this.must("ydotool", ["mousemove", "--wheel", "-x", String(sx), "-y", String(sy)], { timeoutMs: 5000 });
  }

  async drag(fromX: number, fromY: number, toX: number, toY: number, button: MouseButton = "left"): Promise<void> {
    const codes = BUTTONS[button];
    if (!codes) throw new Error("unknown mouse button: " + String(button));
    await this.moveTo(fromX, fromY);
    await this.must("ydotool", ["click", codes.down], { timeoutMs: 5000 });
    try {
      await this.sleep(30);
      await this.moveTo(toX, toY);
      await this.sleep(30);
    } finally {
      await this.must("ydotool", ["click", codes.up], { timeoutMs: 5000 });
    }
  }

  async openApp(command: string, args: string[] = []): Promise<void> {
    if (typeof command !== "string" || !command.trim()) throw new Error("open_app requires a non-empty command");
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) throw new Error("open_app args must be strings");
    await this.launch(command.trim(), args);
  }
}
