import { spawn, type ChildProcess } from "node:child_process";

export interface TtsSpeaker {
  /** Start speaking asynchronously. Returns true when a speech process was started. */
  speak(text: string, language?: string): boolean;
  /** Stop any speech in progress immediately. */
  stop(): void;
}

export interface EspeakTtsOptions {
  /** Override binary lookup (tests). Returns the espeak-ng path or null. */
  which?: (cmd: string) => string | null;
  /** Override child_process.spawn (tests). */
  spawnImpl?: typeof spawn;
  /** Binary name looked up when which is not provided. */
  bin?: string;
  /** Maximum characters sent to the synthesizer. */
  maxChars?: number;
}

const DEFAULT_MAX_CHARS = 4000;

function defaultWhich(cmd: string): string | null {
  try {
    const result = Bun.spawnSync(["sh", "-c", 'command -v "$1"', "sh", cmd]);
    const path = result.stdout.toString().trim();
    return result.exitCode === 0 && path ? path : null;
  } catch {
    return null;
  }
}

function sanitizeLanguage(language: string | undefined): string {
  const value = String(language ?? "").trim();
  return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(value) ? value : "en";
}

/**
 * Minimal local TTS using espeak-ng when available. Never throws and never
 * blocks: speech runs in a detached child process that stop() kills.
 */
export class EspeakTts implements TtsSpeaker {
  private readonly which: (cmd: string) => string | null;
  private readonly spawnImpl: typeof spawn;
  private readonly bin: string;
  private readonly maxChars: number;
  private resolved: string | null | undefined;
  private child: ChildProcess | null = null;

  constructor(options: EspeakTtsOptions = {}) {
    this.which = options.which ?? defaultWhich;
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.bin = options.bin ?? "espeak-ng";
    this.maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  }

  private binary(): string | null {
    if (this.resolved === undefined) {
      try {
        this.resolved = this.which(this.bin);
      } catch {
        this.resolved = null;
      }
    }
    return this.resolved;
  }

  speak(text: string, language?: string): boolean {
    this.stop();
    const raw = String(text ?? "").trim();
    if (!raw) return false;
    const binary = this.binary();
    if (!binary) return false;
    const spoken = raw.length > this.maxChars ? raw.slice(0, this.maxChars - 1) + "…" : raw;
    const args = ["-v", sanitizeLanguage(language), "-s", "165", "--", spoken];
    try {
      const child = this.spawnImpl(binary, args, { stdio: "ignore" });
      this.child = child;
      child.on("error", () => {
        if (this.child === child) this.child = null;
      });
      child.on("exit", () => {
        if (this.child === child) this.child = null;
      });
      return true;
    } catch {
      return false;
    }
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.kill("SIGKILL");
    } catch {
      // process already exited
    }
  }
}
