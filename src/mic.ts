import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { VoiceConfig } from "./config";
import { SilenceDetector } from "./voice";

export interface MicWatcher {
  start(onSilence: () => void, onSpeechStart?: () => void): void;
  stop(): void;
}

export interface ParecMicWatcherDeps {
  spawnFn?: typeof spawn;
}

export class ParecMicWatcher implements MicWatcher {
  private voice: VoiceConfig;
  private spawnFn: typeof spawn;
  private child: ChildProcess | null = null;

  constructor(voice: VoiceConfig, deps: ParecMicWatcherDeps = {}) {
    this.voice = voice;
    this.spawnFn = deps.spawnFn ?? spawn;
  }

  start(onSilence: () => void, onSpeechStart?: () => void): void {
    if (this.child || !this.voice.autoStopOnSilence) return;
    const detector = new SilenceDetector({
      silenceMs: this.voice.silenceMs,
      speechRmsThreshold: this.voice.speechRmsThreshold,
      silenceRmsThreshold: this.voice.silenceRmsThreshold,
      autoStopOnSilence: this.voice.autoStopOnSilence,
      onSpeechStart,
    });
    let child: ChildProcess;
    try {
      child = this.spawnFn(
        "parec",
        ["--format=s16le", "--rate=16000", "--channels=1", "--latency-msec=50"],
        { stdio: ["ignore", "pipe", "ignore"] },
      );
    } catch {
      return;
    }
    this.child = child;
    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (this.child !== child) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (detector.feed(buffer)) {
        this.stopChild(child);
        onSilence();
      }
    });
    child.on("error", () => {
      if (this.child === child) this.child = null;
    });
    child.on("exit", () => {
      if (this.child === child) this.child = null;
    });
  }

  stop(): void {
    const child = this.child;
    if (!child) return;
    this.stopChild(child);
  }

  private stopChild(child: ChildProcess): void {
    if (this.child === child) this.child = null;
    try {
      child.kill("SIGTERM");
    } catch {
      // best effort
    }
  }
}
