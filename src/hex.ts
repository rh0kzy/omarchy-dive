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

  constructor(deps: HexDeps = {}) {
    this.run = deps.run ?? runCommand;
    this.config = deps.config ?? { hexStartTimeoutMs: 10000, hexStopTimeoutMs: 65000 };
  }

  async start(): Promise<void> {
    const result = await this.run("hex", ["dictation", "start"], { timeoutMs: this.config.hexStartTimeoutMs });
    if (result.timedOut) throw new Error("Hex dictation start timed out");
    if (result.code !== 0) {
      throw new Error("Hex dictation start failed: " + (result.stderr.trim() || result.stdout.trim() || result.error || "exit " + String(result.code)));
    }
  }

  async stopAndTranscribe(): Promise<HexStopResult> {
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
  }

  async cancel(): Promise<void> {
    try {
      await this.run("hex", ["dictation", "cancel"], { timeoutMs: 5000 });
    } catch {
      // best effort
    }
  }
}
