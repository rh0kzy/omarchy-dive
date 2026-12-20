import { Config } from "./config";
import { RunCommand, runCommand } from "./exec";

export interface HexDeps {
  run?: RunCommand;
  config?: Pick<Config, "hexStartTimeoutMs" | "hexStopTimeoutMs">;
}

export type HexStopResult =
  | { status: "ok"; transcript: string }
  | { status: "no-speech" }
  | { status: "error"; message: string };

export class HexAdapter {
  private run: RunCommand;
  private config: Pick<Config, "hexStartTimeoutMs" | "hexStopTimeoutMs">;
  private originalIndicatorPosition: string | null = null;
  private indicatorHidden = false;

  constructor(deps: HexDeps = {}) {
    this.run = deps.run ?? runCommand;
    this.config = deps.config ?? { hexStartTimeoutMs: 10000, hexStopTimeoutMs: 65000 };
  }

  private async hideIndicator(): Promise<void> {
    if (this.indicatorHidden) return;
    try {
      const current = await this.run("hex", ["settings", "get", "indicator_position"], { timeoutMs: 2000 });
      if (current.timedOut || current.code !== 0) return;
      const position = current.stdout.trim();
      if (!position || position === "hidden") return;
      const set = await this.run("hex", ["settings", "set", "indicator_position", "hidden"], { timeoutMs: 2000 });
      if (set.timedOut || set.code !== 0) return;
      this.originalIndicatorPosition = position;
      this.indicatorHidden = true;
    } catch {
      // best effort: never block dictation on the indicator setting
    }
  }

  private async restoreIndicator(): Promise<void> {
    if (!this.indicatorHidden) return;
    const previous = this.originalIndicatorPosition;
    this.indicatorHidden = false;
    this.originalIndicatorPosition = null;
    if (!previous) return;
    try {
      await this.run("hex", ["settings", "set", "indicator_position", previous], { timeoutMs: 2000 });
    } catch {
      // best effort
    }
  }

  async start(): Promise<void> {
    await this.hideIndicator();
    try {
      const result = await this.run("hex", ["dictation", "start"], { timeoutMs: this.config.hexStartTimeoutMs });
      if (result.timedOut) throw new Error("Hex dictation start timed out");
      if (result.code !== 0) {
        throw new Error("Hex dictation start failed: " + (result.stderr.trim() || result.stdout.trim() || result.error || "exit " + String(result.code)));
      }
    } catch (error) {
      await this.restoreIndicator();
      throw error;
    }
  }

  async stopAndTranscribe(): Promise<HexStopResult> {
    try {
      const result = await this.run("hex", ["dictation", "stop", "--print"], { timeoutMs: this.config.hexStopTimeoutMs });
      if (result.timedOut) return { status: "error", message: "Hex dictation transcription timed out" };
      if (result.code === 4) return { status: "no-speech" };
      if (result.code !== 0) {
        return {
          status: "error",
          message: "Hex dictation failed: " + (result.stderr.trim() || result.stdout.trim() || result.error || "exit " + String(result.code)),
        };
      }
      const transcript = result.stdout.trim();
      if (!transcript) return { status: "no-speech" };
      return { status: "ok", transcript };
    } finally {
      await this.restoreIndicator();
    }
  }

  async cancel(): Promise<void> {
    try {
      await this.run("hex", ["dictation", "cancel"], { timeoutMs: 5000 });
    } catch {
      // best effort
    } finally {
      await this.restoreIndicator();
    }
  }
}
