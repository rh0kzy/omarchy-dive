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

const MODIFIER_KEYS: Record<string, number> = {
  ctrl: 29,
  control: 29,
  shift: 42,
  alt: 56,
  option: 56,
  super: 125,
  meta: 125,
  win: 125,
  logo: 125,
};

const KEY_CODES: Record<string, number> = {
  esc: 1, escape: 1,
  "1": 2, "2": 3, "3": 4, "4": 5, "5": 6, "6": 7, "7": 8, "8": 9, "9": 10, "0": 11,
  minus: 12, equal: 13, backspace: 14, tab: 15,
  q: 16, w: 17, e: 18, r: 19, t: 20, y: 21, u: 22, i: 23, o: 24, p: 25,
  bracketleft: 26, bracketright: 27, enter: 28, return: 28,
  a: 30, s: 31, d: 32, f: 33, g: 34, h: 35, j: 36, k: 37, l: 38,
  semicolon: 39, apostrophe: 40, grave: 41, backslash: 43,
  z: 44, x: 45, c: 46, v: 47, b: 48, n: 49, m: 50,
  comma: 51, period: 52, slash: 53,
  space: 57, capslock: 58,
  f1: 59, f2: 60, f3: 61, f4: 62, f5: 63, f6: 64, f7: 65, f8: 66, f9: 67, f10: 68,
  f11: 87, f12: 88,
  home: 102, up: 103, pageup: 104, left: 105, right: 106, end: 107, down: 108, pagedown: 109,
  insert: 110, delete: 111, del: 111,
};

const SHIFT_SYMBOLS: Record<string, number> = {
  "!": 2, "@": 3, "#": 4, "$": 5, "%": 6, "^": 7, "&": 8, "*": 9, "(": 10, ")": 11,
  _: 12, "+": 13, "{": 26, "}": 27, ":": 39, "\"": 40, "~": 41, "|": 43,
  "<": 51, ">": 52, "?": 53,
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

function dedupe(values: number[]): number[] {
  const seen = new Set<number>();
  const result: number[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

export function buildKeySequence(combo: string): string[] {
  if (typeof combo !== "string" || !combo.trim()) throw new Error("key combo must be non-empty");
  const tokens = combo.split("+").map((s) => s.trim());
  if (tokens.some((t) => !t)) throw new Error("invalid key combo: " + combo);
  const keyToken = tokens.pop() as string;

  const modifiers: number[] = [];
  for (const token of tokens) {
    const code = MODIFIER_KEYS[token.toLowerCase()];
    if (!code) throw new Error("unknown modifier: " + token);
    modifiers.push(code);
  }

  let keyCode: number | undefined;
  let needsShift = false;
  const lower = keyToken.toLowerCase();
  if (/^[A-Z]$/.test(keyToken)) {
    keyCode = KEY_CODES[lower];
    needsShift = true;
  } else if (KEY_CODES[lower] !== undefined) {
    keyCode = KEY_CODES[lower];
  } else if (SHIFT_SYMBOLS[keyToken] !== undefined) {
    keyCode = SHIFT_SYMBOLS[keyToken];
    needsShift = true;
  } else if (/^f([1-9]|1[0-2])$/i.test(keyToken)) {
    keyCode = KEY_CODES["f" + keyToken.slice(1).toLowerCase()];
  }
  if (keyCode === undefined) throw new Error("unsupported key: " + keyToken);
  if (needsShift) modifiers.push(42);

  const mods = dedupe(modifiers);
  const events: string[] = [];
  for (const mod of mods) events.push(String(mod) + ":1");
  events.push(String(keyCode) + ":1");
  events.push(String(keyCode) + ":0");
  for (let i = mods.length - 1; i >= 0; i--) events.push(String(mods[i]) + ":0");
  return events;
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

  async click(x: number, y: number, button: MouseButton = "left", clicks: 1 | 2 = 1): Promise<void> {
    const codes = BUTTONS[button];
    if (!codes) throw new Error("unknown mouse button: " + String(button));
    if (clicks !== 1 && clicks !== 2) throw new Error("clicks must be 1 or 2");
    await this.moveTo(x, y);
    await this.must("ydotool", ["click", codes.click], { timeoutMs: 5000 });
    if (clicks === 2) {
      await this.sleep(80);
      await this.must("ydotool", ["click", codes.click], { timeoutMs: 5000 });
    }
  }

  async type(text: string): Promise<void> {
    if (typeof text !== "string") throw new Error("text must be a string");
    if (text.length === 0) return;
    if (text.length > 5000) throw new Error("text too long (max 5000 characters)");

    // Type by pasting through the Wayland clipboard: ydotool type maps
    // characters using a US keymap, which breaks on layouts like Spanish
    // (es,ara) where Shift+2 is '"' and '@' is AltGr+2. Clipboard paste is
    // layout-independent and handles punctuation, '@' and Unicode exactly.
    let previous: string | null = null;
    try {
      const types = await this.run("wl-paste", ["--list-types"], { timeoutMs: 1500 });
      if (types.code === 0 && !types.timedOut && /text\/plain|UTF8_STRING|STRING/i.test(types.stdout)) {
        const prev = await this.run("wl-paste", ["--no-newline"], { timeoutMs: 1500 });
        if (prev.code === 0 && !prev.timedOut && prev.stdout.length <= 100000) previous = prev.stdout;
      }
    } catch {
      // no previous text clipboard
    }

    await this.must("sh", ["-c", "exec wl-copy >/dev/null 2>&1"], { input: text, timeoutMs: 3000 });
    await this.sleep(80);

    let keyArgs = ["key", "29:1", "47:1", "47:0", "29:0"];
    try {
      const win = await this.run("hyprctl", ["activewindow", "-j"], { timeoutMs: 1500 });
      if (win.code === 0 && !win.timedOut && win.stdout.trim()) {
        const parsed = JSON.parse(win.stdout) as { class?: string; initialClass?: string; title?: string };
        const identity = String(parsed.class ?? "") + " " + String(parsed.initialClass ?? "") + " " + String(parsed.title ?? "");
        if (/foot|alacritty|kitty|ghostty|wezterm|konsole|xterm|org\.gnome\.console/i.test(identity)) {
          keyArgs = ["key", "29:1", "42:1", "47:1", "47:0", "42:0", "29:0"];
        }
      }
    } catch {
      // default Ctrl+V
    }
    await this.must("ydotool", keyArgs, { timeoutMs: 5000 });
    await this.sleep(350);

    if (previous !== null) {
      try {
        await this.run("sh", ["-c", "exec wl-copy >/dev/null 2>&1"], { input: previous, timeoutMs: 3000 });
      } catch {
        // restore is best effort
      }
    }
  }

  async key(combo: string): Promise<void> {
    const events = buildKeySequence(combo);
    await this.must("ydotool", ["key", ...events], { timeoutMs: 5000 });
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
