import { chmodSync, mkdirSync } from "node:fs";
import { Agent, AgentHooks, AgentResult } from "./agent";
import { Actuator } from "./actuator";
import { Config, getPaths, loadConfig, OpenDivePaths } from "./config";
import { HexAdapter, HexStopResult } from "./hex";
import { resolveOpenCodeToken } from "./opencode-auth";
import { ControlRequest, ControlResponse, makeState, OpenDiveState, StatePatch, startControlServer, writeState } from "./state";
import type { ControlServer } from "./state";

export interface HexLike {
  start: () => Promise<void>;
  stopAndTranscribe: () => Promise<HexStopResult>;
  cancel: () => Promise<void>;
}

export type DaemonTaskRunner = (
  transcript: string,
  signal: AbortSignal,
  hooks: AgentHooks,
) => Promise<AgentResult>;

export interface DaemonOptions {
  config: Config;
  env?: NodeJS.ProcessEnv;
  paths?: OpenDivePaths;
  hex?: HexLike;
  createRunner?: (config: Config, env: NodeJS.ProcessEnv) => DaemonTaskRunner;
  sleep?: (ms: number) => Promise<void>;
  writeStateFn?: typeof writeState;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultCreateRunner(config: Config, env: NodeJS.ProcessEnv): DaemonTaskRunner {
  return async (transcript, signal, hooks) => {
    const token = await resolveOpenCodeToken({ env });
    const actuator = new Actuator();
    const agent = new Agent({ config, token, actuator });
    return agent.run(transcript, signal, hooks);
  };
}

export class OpenDiveDaemon {
  readonly paths: OpenDivePaths;
  private config: Config;
  private env: NodeJS.ProcessEnv;
  private hex: HexLike;
  private createRunner: (config: Config, env: NodeJS.ProcessEnv) => DaemonTaskRunner;
  private sleep: (ms: number) => Promise<void>;
  private writeStateFn: typeof writeState;
  private server: ControlServer | null = null;
  private state: OpenDiveState;
  private listening = false;
  private seq = 0;
  private taskAbort: AbortController | null = null;

  constructor(options: DaemonOptions) {
    this.config = options.config;
    this.env = options.env ?? process.env;
    this.paths = options.paths ?? getPaths(this.env);
    this.hex = options.hex ?? new HexAdapter({ config: this.config });
    this.createRunner = options.createRunner ?? defaultCreateRunner;
    this.sleep = options.sleep ?? defaultSleep;
    this.writeStateFn = options.writeStateFn ?? writeState;
    this.state = makeState("idle");
  }

  getState(): OpenDiveState {
    return this.state;
  }

  async start(): Promise<void> {
    mkdirSync(this.paths.runtimeDir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.paths.runtimeDir, 0o700);
    } catch {
      // ignore chmod failures
    }
    this.writeState();
    this.server = await startControlServer(this.paths.controlSocket, (request) => this.handleControl(request));
  }

  async close(): Promise<void> {
    this.seq += 1;
    this.listening = false;
    this.abortTask();
    if (this.server) {
      const server = this.server;
      this.server = null;
      await server.close();
    }
    this.setState({ phase: "idle", action: undefined, error: undefined, hideHud: false, message: undefined, annotations: [] });
  }

  private writeState(): void {
    try {
      this.writeStateFn(this.paths.statePath, this.state);
    } catch (error) {
      console.error("opendive: failed to write state: " + (error instanceof Error ? error.message : String(error)));
    }
  }

  private setState(patch: StatePatch): void {
    this.state = {
      ...this.state,
      ...patch,
      phase: patch.phase ?? this.state.phase,
      updatedAt: new Date().toISOString(),
    };
    this.writeState();
  }

  private abortTask(): void {
    if (this.taskAbort) {
      const controller = this.taskAbort;
      this.taskAbort = null;
      controller.abort();
    }
  }

  private async handleControl(request: ControlRequest): Promise<ControlResponse> {
    if (!request || typeof request.cmd !== "string") return { ok: false, error: "invalid request" };
    if (request.cmd === "status") {
      return { ok: true, phase: this.state.phase, state: this.state };
    }
    if (request.cmd === "listen") return this.beginListen();
    if (request.cmd === "stop") return this.stopAll();
    if (request.cmd === "ask") return this.ask(request.text);
    return { ok: false, error: "unknown command" };
  }

  private async beginListen(): Promise<ControlResponse> {
    if (this.listening) {
      this.listening = false;
      const mySeq = ++this.seq;
      this.setState({
        phase: "working",
        action: "Transcribing...",
        message: undefined,
        error: undefined,
        hideHud: false,
      });
      void this.finishTranscript(mySeq);
      return { ok: true, message: "Transcribing..." };
    }

    this.seq += 1;
    this.abortTask();
    try {
      await this.hex.start();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setState({ phase: "error", error: message, message: undefined, action: undefined, annotations: [] });
      return { ok: false, error: message };
    }
    this.listening = true;
    this.setState({
      phase: "listening",
      transcript: undefined,
      message: "Listening...",
      action: undefined,
      error: undefined,
      annotations: [],
      hideHud: false,
    });
    return { ok: true, message: "Listening..." };
  }

  private async finishTranscript(mySeq: number): Promise<void> {
    const result = await this.hex.stopAndTranscribe();
    if (mySeq !== this.seq) return;
    if (result.status === "ok") {
      this.setState({
        phase: "working",
        transcript: result.transcript,
        action: "Thinking...",
        message: undefined,
        error: undefined,
      });
      this.startTask(result.transcript);
      return;
    }
    if (result.status === "no-speech") {
      this.setState({
        phase: "idle",
        message: "No speech detected.",
        action: undefined,
        error: undefined,
        annotations: [],
      });
      return;
    }
    this.setState({
      phase: "error",
      error: result.message,
      message: undefined,
      action: undefined,
      annotations: [],
    });
  }

  private startTask(transcript: string): void {
    const mySeq = ++this.seq;
    const controller = new AbortController();
    this.taskAbort = controller;
    this.setState({
      phase: "working",
      transcript,
      action: "Thinking...",
      message: undefined,
      error: undefined,
      annotations: [],
      hideHud: false,
    });
    void this.executeTask(transcript, mySeq, controller);
  }

  private async executeTask(transcript: string, mySeq: number, controller: AbortController): Promise<void> {
    try {
      const runner = this.createRunner(this.config, this.env);
      const hooks: AgentHooks = {
        onAction: (action) => {
          if (mySeq === this.seq) this.setState({ action });
        },
        onAnnotations: (annotations) => {
          if (mySeq === this.seq) this.setState({ annotations });
        },
        onBeforeCapture: async () => {
          if (mySeq === this.seq) this.setState({ hideHud: true });
          await this.sleep(220);
        },
        onAfterCapture: async () => {
          if (mySeq === this.seq) this.setState({ hideHud: false });
        },
      };
      const result = await runner(transcript, controller.signal, hooks);
      if (mySeq !== this.seq) return;
      if (this.taskAbort === controller) this.taskAbort = null;
      this.setState({
        phase: "idle",
        message: result.finalMessage,
        action: undefined,
        error: undefined,
        annotations: [],
        hideHud: false,
      });
    } catch (error) {
      if (mySeq !== this.seq) return;
      if (this.taskAbort === controller) this.taskAbort = null;
      const err = error instanceof Error ? error : new Error(String(error));
      if (err.name === "AbortError" || controller.signal.aborted) {
        this.setState({
          phase: "idle",
          message: "Stopped.",
          action: undefined,
          error: undefined,
          hideHud: false,
        });
        return;
      }
      this.setState({
        phase: "error",
        error: err.message,
        message: undefined,
        action: undefined,
        annotations: [],
        hideHud: false,
      });
    }
  }

  private stopAll(): ControlResponse {
    const wasListening = this.listening;
    this.listening = false;
    this.seq += 1;
    this.abortTask();
    if (wasListening) void this.hex.cancel();
    this.setState({
      phase: "idle",
      message: "Stopped.",
      action: undefined,
      error: undefined,
      annotations: [],
      hideHud: false,
    });
    return { ok: true, message: "Stopped." };
  }

  private ask(text: string | undefined): ControlResponse {
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "text is required" };
    if (text.length > 5000) return { ok: false, error: "text too long" };
    if (this.listening) {
      this.listening = false;
      void this.hex.cancel();
    }
    this.seq += 1;
    this.abortTask();
    this.startTask(text.trim());
    return { ok: true, message: "Thinking..." };
  }
}

export async function runDaemon(options: Partial<DaemonOptions> = {}): Promise<OpenDiveDaemon> {
  const config = options.config ?? loadConfig(options.env ?? process.env);
  const daemon = new OpenDiveDaemon({ ...options, config });
  await daemon.start();
  console.log("opendive daemon listening on " + daemon.paths.controlSocket);
  await new Promise<void>((resolve) => {
    const stop = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      daemon.close().then(resolve, resolve);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return daemon;
}
