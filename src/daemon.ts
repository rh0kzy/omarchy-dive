import { spawn } from "node:child_process";
import { appendAudit, type AuditEntry, summarizeToolCall } from "./audit";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { Agent, AgentHooks, AgentResult } from "./agent";
import { Actuator } from "./actuator";
import { Config, getPaths, loadConfig, VoiceConfig, DivePaths } from "./config";
import { activeWindowContext } from "./context";
import { resolveProviderToken } from "./provider";
import { readSelectionText, rewriteDictation } from "./quick";
import { detectRiskKeywords } from "./safety";
import { isStopPhrase } from "./voice";
import { startRewriteCallback, type RewriteCallback, type StartRewriteCallbackOptions } from "./voice-rewrite";
import {
  DictationContext,
  StartOptions,
  VoiceEngineClient,
  VoiceEvent,
  VoiceLike,
  VoiceStartResult,
  VoiceStopResult,
} from "./voice-engine";
import { ConfirmationRequest, ControlRequest, ControlResponse, makeState, DiveState, StatePatch, startControlServer, writeState } from "./state";
import type { ControlServer } from "./state";

export type DaemonTaskRunner = (
  transcript: string,
  signal: AbortSignal,
  hooks: AgentHooks,
) => Promise<AgentResult>;

export interface QuickRequest {
  mode: "dictate" | "rewrite";
  transcript: string;
  sourceText: string;
  cleanup: boolean;
  signal: AbortSignal;
}

export type DaemonQuickRunner = (request: QuickRequest) => Promise<string>;

export interface DaemonOptions {
  config: Config;
  env?: NodeJS.ProcessEnv;
  paths?: DivePaths;
  voice?: VoiceLike;
  getContext?: () => Promise<DictationContext>;
  createRewriteCallback?: (options: StartRewriteCallbackOptions) => Promise<RewriteCallback | null>;
  createRunner?: (config: Config, env: NodeJS.ProcessEnv) => DaemonTaskRunner;
  sleep?: (ms: number) => Promise<void>;
  writeStateFn?: typeof writeState;
  notifyPlugin?: (state: DiveState) => void;
  reloadConfig?: () => Config;
  readSelection?: () => Promise<string>;
  typeText?: (text: string) => Promise<void>;
  createQuickRunner?: (config: Config, env: NodeJS.ProcessEnv) => DaemonQuickRunner;
  appendAudit?: (entry: AuditEntry) => void;
}

interface StartedVoice {
  result: VoiceStartResult;
  events: VoiceEvent[];
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function voiceAutoStop(voice: VoiceConfig): NonNullable<StartOptions["autoStop"]> {
  return {
    enabled: voice.autoStopOnSilence,
    silenceMs: voice.silenceMs,
    speechRmsThreshold: voice.speechRmsThreshold,
    silenceRmsThreshold: voice.silenceRmsThreshold,
  };
}

function defaultCreateRunner(config: Config, env: NodeJS.ProcessEnv): DaemonTaskRunner {
  return async (transcript, signal, hooks) => {
    const token = await resolveProviderToken(config, { env });
    const actuator = new Actuator();
    const agent = new Agent({ config, token, actuator });
    return agent.run(transcript, signal, hooks);
  };
}

function defaultCreateQuickRunner(config: Config, env: NodeJS.ProcessEnv): DaemonQuickRunner {
  return async (request) => {
    if (request.mode === "dictate") {
      return request.transcript.trim();
    }
    if (!request.sourceText.trim()) throw new Error("No selected or copied text to rewrite.");
    const token = await resolveProviderToken(config, { env });
    return rewriteDictation({
      text: request.sourceText,
      instruction: request.transcript,
      config,
      token,
      signal: request.signal,
    });
  };
}

export class DiveDaemon {
  readonly paths: DivePaths;
  private config: Config;
  private env: NodeJS.ProcessEnv;
  private voice: VoiceLike;
  private createRunner: (config: Config, env: NodeJS.ProcessEnv) => DaemonTaskRunner;
  private contextProvider: () => Promise<DictationContext>;
  private createRewriteCallbackFn: (options: StartRewriteCallbackOptions) => Promise<RewriteCallback | null>;
  private rewriteCallback: RewriteCallback | null = null;
  private sleep: (ms: number) => Promise<void>;
  private writeStateFn: typeof writeState;
  private notifyPlugin: (state: DiveState) => void;
  private reloadConfigFn: () => Config;
  private server: ControlServer | null = null;
  private state: DiveState;
  private listening = false;
  private seq = 0;
  private voiceQueue: Promise<unknown> = Promise.resolve();
  private voiceStarting = 0;
  private voiceEventsOff: (() => void) | null = null;
  private activeDictationId: string | null = null;
  private pendingStartEvents: VoiceEvent[] | null = null;
  private bargeArmed = false;
  private taskAbort: AbortController | null = null;
  private pendingTask: { transcript: string; request: ConfirmationRequest } | null = null;
  private pendingApproval: { request: ConfirmationRequest; resolve: (approved: boolean) => void } | null = null;
  private quickPending: { mode: "dictate" | "rewrite"; sourceText: string; cleanup: boolean } | null = null;
  private readSelectionFn: () => Promise<string>;
  private typeTextFn: (text: string) => Promise<void>;
  private createQuickRunnerFn: (config: Config, env: NodeJS.ProcessEnv) => DaemonQuickRunner;
  private appendAuditFn: (entry: AuditEntry) => void;

  constructor(options: DaemonOptions) {
    this.config = options.config;
    this.env = options.env ?? process.env;
    this.paths = options.paths ?? getPaths(this.env);
    this.voice = options.voice ?? new VoiceEngineClient({ env: this.env, paths: this.paths });
    this.contextProvider = options.getContext ?? (() => activeWindowContext());
    this.createRewriteCallbackFn = options.createRewriteCallback ?? startRewriteCallback;
    this.createRunner = options.createRunner ?? defaultCreateRunner;
    this.sleep = options.sleep ?? defaultSleep;
    this.writeStateFn = options.writeStateFn ?? writeState;
    this.notifyPlugin = options.notifyPlugin ?? (() => {});
    this.readSelectionFn = options.readSelection ?? readSelectionText;
    this.typeTextFn = options.typeText ?? ((text) => new Actuator().type(text));
    this.createQuickRunnerFn = options.createQuickRunner ?? defaultCreateQuickRunner;
    this.appendAuditFn =
      options.appendAudit ??
      ((entry) => {
        if (!this.paths.auditPath) return;
        try {
          appendAudit(this.paths.auditPath, entry);
        } catch {
          // best effort audit; never break a task
        }
      });
    this.reloadConfigFn =
      options.reloadConfig ??
      (() => {
        if (!existsSync(this.paths.configPath)) return this.config;
        try {
          return loadConfig({ ...this.env, OMARCHY_DIVE_CONFIG: this.paths.configPath });
        } catch (error) {
          console.error(
            "omarchy-dive: failed to reload config: " + (error instanceof Error ? error.message : String(error)),
          );
          return this.config;
        }
      });
    this.state = makeState("idle");
  }

  getState(): DiveState {
    return this.state;
  }

  async start(): Promise<void> {
    mkdirSync(this.paths.runtimeDir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.paths.runtimeDir, 0o700);
    } catch {
      // ignore chmod failures
    }
    if (this.voice.subscribe) {
      try {
        const off = this.voice.subscribe((event) => this.onVoiceEvent(event));
        this.voiceEventsOff = typeof off === "function" ? off : null;
      } catch (error) {
        console.error(
          "omarchy-dive: failed to subscribe to voice events: " + (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    this.writeState();
    this.server = await startControlServer(this.paths.controlSocket, (request) => this.handleControl(request));
    try {
      this.rewriteCallback = await this.createRewriteCallbackFn({
        config: () => this.config,
        env: this.env,
        discoveryPath: this.paths.rewriteDiscovery,
      });
    } catch (error) {
      this.rewriteCallback = null;
      console.error(
        "omarchy-dive: failed to start rewrite callback: " + (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  async close(): Promise<void> {
    const wasActive = this.listening || this.bargeArmed || this.voiceStarting > 0;
    this.seq += 1;
    this.listening = false;
    this.bargeArmed = false;
    this.activeDictationId = null;
    this.pendingStartEvents = null;
    this.quickPending = null;
    this.pendingTask = null;
    this.resolvePendingApproval(false);
    this.abortTask();
    if (wasActive) await this.queueVoice(() => this.voice.cancel()).catch(() => {});
    const rewriteCallback = this.rewriteCallback;
    this.rewriteCallback = null;
    if (rewriteCallback) {
      try {
        await rewriteCallback.close();
      } catch {
        // best effort
      }
    }
    this.unsubscribeVoiceEvents();
    if (this.server) {
      const server = this.server;
      this.server = null;
      await server.close();
    }
    this.setState({ phase: "idle", action: undefined, error: undefined, hideHud: false, message: undefined, annotations: [] });
  }

  private unsubscribeVoiceEvents(): void {
    const off = this.voiceEventsOff;
    this.voiceEventsOff = null;
    if (!off) return;
    try {
      off();
    } catch {
      // best effort
    }
  }

  private writeState(): void {
    try {
      this.writeStateFn(this.paths.statePath, this.state);
      this.notifyPlugin(this.state);
    } catch (error) {
      console.error("omarchy-dive: failed to write state: " + (error instanceof Error ? error.message : String(error)));
    }
  }

  private setState(patch: StatePatch): void {
    this.state = {
      ...this.state,
      ...patch,
      phase: patch.phase ?? this.state.phase,
      updatedAt: new Date().toISOString(),
    };
    if (this.state.phase !== "confirming") this.state.confirmation = undefined;
    this.writeState();
  }

  private resolvePendingApproval(approved: boolean): void {
    if (!this.pendingApproval) return;
    const pending = this.pendingApproval;
    this.pendingApproval = null;
    pending.resolve(approved);
  }

  private abortTask(): void {
    if (this.taskAbort) {
      const controller = this.taskAbort;
      this.taskAbort = null;
      controller.abort();
    }
  }

  private queueVoice<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.voiceQueue.then(operation, operation);
    this.voiceQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private startVoice(options: StartOptions): Promise<StartedVoice> {
    this.voiceStarting += 1;
    return this.queueVoice(async (): Promise<StartedVoice> => {
      let context = options.context;
      if (context === undefined) {
        try {
          context = await this.contextProvider();
        } catch {
          context = {};
        }
      }
      const events: VoiceEvent[] = [];
      this.pendingStartEvents = events;
      try {
        const result = await this.voice.start({
          ...options,
          autoStop: options.autoStop ?? voiceAutoStop(this.config.voice),
          context,
        });
        return { result, events };
      } finally {
        if (this.pendingStartEvents === events) this.pendingStartEvents = null;
      }
    }).finally(() => {
      this.voiceStarting -= 1;
    });
  }

  private async armBargeIn(mySeq: number, controller: AbortController): Promise<void> {
    if (!this.config.voice.bargeIn || !this.config.voice.autoStopOnSilence) return;
    if (this.listening || this.bargeArmed) return;
    this.bargeArmed = true;
    let started: StartedVoice;
    try {
      started = await this.startVoice({ raw: false, print: true });
    } catch {
      if (mySeq === this.seq && this.taskAbort === controller && this.bargeArmed) this.bargeArmed = false;
      return;
    }
    if (mySeq !== this.seq || this.taskAbort !== controller || !this.bargeArmed) return;
    this.activeDictationId = started.result.id;
    this.replayVoiceEvents(started.events);
  }

  private interruptForVoice(): void {
    this.seq += 1;
    const controller = this.taskAbort;
    this.taskAbort = null;
    this.bargeArmed = false;
    if (controller) controller.abort();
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
  }

  private disarmBargeIn(): void {
    if (!this.bargeArmed) return;
    this.bargeArmed = false;
    if (!this.listening) this.activeDictationId = null;
    void this.queueVoice(() => this.voice.cancel()).catch(() => {});
  }

  private onVoiceEvent(event: VoiceEvent): void {
    if (!event || typeof event !== "object") return;
    if (this.pendingStartEvents !== null) {
      this.pendingStartEvents.push(event);
      return;
    }
    this.handleVoiceEvent(event);
  }

  private replayVoiceEvents(events: VoiceEvent[]): void {
    for (const event of events.splice(0)) this.handleVoiceEvent(event);
  }

  private handleVoiceEvent(event: VoiceEvent): void {
    if (!this.activeDictationId) return;
    const rawId = event.id;
    if (rawId !== undefined && rawId !== null && String(rawId) !== this.activeDictationId) {
      return;
    }
    if (event.type === "speech-start") {
      if (this.bargeArmed) this.interruptForVoice();
      return;
    }
    if (event.type === "silence") {
      if (this.listening) this.transcribeListening();
      return;
    }
    if (event.type === "result") {
      if (this.listening) {
        this.transcribeListening();
      } else if (this.bargeArmed) {
        this.bargeArmed = false;
        this.activeDictationId = null;
      }
      return;
    }
    if (event.type === "state") {
      if (event.state === "idle") {
        if (this.listening) {
          this.transcribeListening();
        } else if (this.bargeArmed) {
          this.bargeArmed = false;
          this.activeDictationId = null;
        }
      }
      return;
    }
    if (event.type === "error") {
      const message =
        typeof event.message === "string" && event.message.trim()
          ? event.message.trim()
          : typeof event.code === "string" && event.code
            ? event.code
            : "voice engine error";
      if (this.listening) {
        this.transcribeListening();
      } else if (this.bargeArmed) {
        this.bargeArmed = false;
        this.activeDictationId = null;
        this.setState({
          phase: "error",
          error: message,
          message: undefined,
          action: undefined,
          annotations: [],
          hideHud: false,
        });
        void this.queueVoice(() => this.voice.cancel()).catch(() => {});
      }
      return;
    }
    // partial and level events do not change daemon state.
  }

  private transcribeListening(): ControlResponse {
    this.listening = false;
    this.activeDictationId = null;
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

  private async handleControl(request: ControlRequest): Promise<ControlResponse> {
    if (!request || typeof request.cmd !== "string") return { ok: false, error: "invalid request" };
    if (request.cmd === "status") {
      return { ok: true, phase: this.state.phase, state: this.state };
    }
    if (request.cmd === "listen") return this.beginListen();
    if (request.cmd === "stop") return this.stopAll();
    if (request.cmd === "ask") return this.ask(request.text);
    if (request.cmd === "confirm") return this.confirm(request.id);
    if (request.cmd === "deny") return this.deny(request.id);
    if (request.cmd === "quick") return this.beginQuick(request);
    return { ok: false, error: "unknown command" };
  }

  private async beginQuick(request: ControlRequest): Promise<ControlResponse> {
    const mode = request.mode ?? "dictate";
    if (mode !== "dictate" && mode !== "rewrite") {
      return { ok: false, error: "mode must be dictate or rewrite" };
    }
    this.refreshConfig();
    const wasListening = this.listening;
    const hadPendingStart = this.voiceStarting > 0;
    this.listening = false;
    this.activeDictationId = null;
    this.quickPending = null;
    this.disarmBargeIn();
    this.seq += 1;
    this.pendingTask = null;
    this.resolvePendingApproval(false);
    this.abortTask();
    if (wasListening || hadPendingStart) void this.queueVoice(() => this.voice.cancel()).catch(() => {});
    const mySeq = this.seq;

    let sourceText = "";
    if (mode === "rewrite") {
      sourceText = await this.readSelectionFn();
      if (mySeq !== this.seq) return { ok: false, error: "Cancelled" };
      if (!sourceText.trim()) {
        this.setState({
          phase: "error",
          error: "No selected or copied text to rewrite.",
          message: undefined,
          action: undefined,
          annotations: [],
          hideHud: false,
        });
        return { ok: false, error: "No selected or copied text to rewrite." };
      }
    }

    const pending = {
      mode,
      sourceText,
      cleanup: request.raw === true ? false : this.config.quick.cleanup,
    };
    this.quickPending = pending;
    const raw = request.raw === true ? true : mode === "dictate" ? !this.config.quick.cleanup : false;
    let started: StartedVoice;
    try {
      started = await this.startVoice({ raw, print: mode === "rewrite" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (mySeq === this.seq && this.quickPending === pending) this.quickPending = null;
      if (mySeq === this.seq) {
        this.setState({ phase: "error", error: message, message: undefined, action: undefined, annotations: [] });
      }
      return { ok: false, error: message };
    }
    if (mySeq !== this.seq) return { ok: false, error: "Cancelled" };
    this.listening = true;
    this.activeDictationId = started.result.id;
    const message = mode === "dictate" ? "Dictating..." : "Say how to rewrite it...";
    this.setState({
      phase: "listening",
      transcript: undefined,
      message,
      action: undefined,
      error: undefined,
      annotations: [],
      hideHud: false,
    });
    this.replayVoiceEvents(started.events);
    return { ok: true, message };
  }

  private async beginListen(): Promise<ControlResponse> {
    if (this.listening) return this.transcribeListening();

    const hadPendingStart = this.voiceStarting > 0;
    this.seq += 1;
    const mySeq = this.seq;
    this.activeDictationId = null;
    this.pendingTask = null;
    this.quickPending = null;
    this.resolvePendingApproval(false);
    this.abortTask();
    this.disarmBargeIn();
    if (hadPendingStart) void this.queueVoice(() => this.voice.cancel()).catch(() => {});
    let started: StartedVoice;
    try {
      started = await this.startVoice({ raw: false, print: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (mySeq === this.seq) {
        this.setState({ phase: "error", error: message, message: undefined, action: undefined, annotations: [] });
      }
      return { ok: false, error: message };
    }
    if (mySeq !== this.seq) return { ok: false, error: "Cancelled" };
    this.listening = true;
    this.activeDictationId = started.result.id;
    this.setState({
      phase: "listening",
      transcript: undefined,
      message: "Listening...",
      action: undefined,
      error: undefined,
      annotations: [],
      hideHud: false,
    });
    this.replayVoiceEvents(started.events);
    return { ok: true, message: "Listening..." };
  }

  private async finishTranscript(mySeq: number): Promise<void> {
    let result: VoiceStopResult;
    try {
      result = await this.queueVoice(() => this.voice.stopAndTranscribe());
    } catch (error) {
      result = { status: "error", message: error instanceof Error ? error.message : String(error) };
    }
    if (mySeq !== this.seq) return;
    const quick = this.quickPending;
    if (result.status === "ok") {
      if (isStopPhrase(result.transcript)) {
        this.quickPending = null;
        this.setState({
          phase: "idle",
          message: "Stopped.",
          transcript: undefined,
          action: undefined,
          error: undefined,
          annotations: [],
          hideHud: false,
        });
        return;
      }
      if (quick) {
        this.quickPending = null;
        this.startQuickTask(mySeq, quick, result.transcript);
        return;
      }
      this.requestTask(result.transcript);
      return;
    }
    if (result.status === "no-speech") {
      this.quickPending = null;
      this.setState({
        phase: "idle",
        message: "No speech detected.",
        action: undefined,
        error: undefined,
        annotations: [],
      });
      return;
    }
    this.quickPending = null;
    this.setState({
      phase: "error",
      error: result.message,
      message: undefined,
      action: undefined,
      annotations: [],
    });
    void this.queueVoice(() => this.voice.cancel()).catch(() => {});
  }

  private startQuickTask(
    mySeq: number,
    pending: { mode: "dictate" | "rewrite"; sourceText: string; cleanup: boolean },
    transcript: string,
  ): void {
    const action =
      pending.mode === "rewrite"
        ? "Rewriting..."
        : pending.cleanup
          ? "Cleaning up..."
          : "Typing...";
    this.setState({
      phase: "working",
      transcript,
      action,
      message: undefined,
      error: undefined,
      annotations: [],
      hideHud: false,
    });
    const controller = new AbortController();
    this.taskAbort = controller;
    void this.executeQuick(mySeq, pending, transcript, controller);
  }

  private async executeQuick(
    mySeq: number,
    pending: { mode: "dictate" | "rewrite"; sourceText: string; cleanup: boolean },
    transcript: string,
    controller: AbortController,
  ): Promise<void> {
    try {
      const runner = this.createQuickRunnerFn(this.config, this.env);
      const output = await runner({
        mode: pending.mode,
        transcript,
        sourceText: pending.sourceText,
        cleanup: pending.cleanup,
        signal: controller.signal,
      });
      if (mySeq !== this.seq) return;
      if (!output.trim()) throw new Error("Quick write produced no text");
      if (this.taskAbort === controller) this.taskAbort = null;
      await this.typeTextFn(output);
      if (mySeq !== this.seq) return;
      this.setState({
        phase: "idle",
        message: pending.mode === "dictate" ? "Typed." : "Replaced.",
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
          annotations: [],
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

  private refreshConfig(): void {
    this.config = this.reloadConfigFn();
  }

  private requestTask(transcript: string): "started" | "confirming" {
    this.refreshConfig();
    this.pendingTask = null;
    if (this.config.safety.requireConfirmation) {
      const risks = detectRiskKeywords(transcript, this.config.safety.riskyKeywords);
      if (risks.length > 0) {
        this.seq += 1;
        this.abortTask();
        this.resolvePendingApproval(false);
        const request: ConfirmationRequest = {
          id: "conf-" + crypto.randomUUID(),
          kind: "task",
          title: "Confirm risky task",
          detail: transcript,
          createdAt: new Date().toISOString(),
        };
        this.pendingTask = { transcript, request };
        this.setState({
          phase: "confirming",
          transcript,
          action: "Waiting for confirmation...",
          message: undefined,
          error: undefined,
          annotations: [],
          hideHud: false,
          confirmation: request,
        });
        return "confirming";
      }
    }
    this.startTask(transcript);
    return "started";
  }

  private startTask(transcript: string): void {
    this.refreshConfig();
    const mySeq = ++this.seq;
    const controller = new AbortController();
    this.taskAbort = controller;
    this.pendingTask = null;
    this.setState({
      phase: "working",
      transcript,
      action: "Thinking...",
      message: undefined,
      error: undefined,
      annotations: [],
      hideHud: false,
      confirmation: undefined,
    });
    void this.executeTask(transcript, mySeq, controller);
    void this.armBargeIn(mySeq, controller);
  }

  private waitForApproval(
    request: { action: string; detail: string },
    mySeq: number,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (!this.config.safety.requireConfirmation) return Promise.resolve(true);
    if (mySeq !== this.seq || signal.aborted) return Promise.resolve(false);
    this.resolvePendingApproval(false);
    return new Promise<boolean>((resolve) => {
      const confirmation: ConfirmationRequest = {
        id: "conf-" + crypto.randomUUID(),
        kind: "action",
        title: request.action.trim() || "Approve action",
        detail: request.detail ?? "",
        createdAt: new Date().toISOString(),
      };
      const onAbort = () => {
        if (this.pendingApproval?.request.id === confirmation.id) this.pendingApproval = null;
        signal.removeEventListener("abort", onAbort);
        resolve(false);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.pendingApproval = {
        request: confirmation,
        resolve: (approved) => {
          signal.removeEventListener("abort", onAbort);
          resolve(approved);
        },
      };
      if (mySeq === this.seq) {
        this.setState({
          phase: "confirming",
          action: "Waiting for approval...",
          confirmation,
        });
      }
    });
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
        onRequestApproval: (request) => this.waitForApproval(request, mySeq, controller.signal),
        onToolCall: (call) => {
          if (mySeq !== this.seq) return;
          const summary = summarizeToolCall(call);
          this.appendAuditFn({
            time: new Date().toISOString(),
            kind: "tool",
            name: summary.name,
            detail: summary.detail,
          });
        },
      };
      const result = await runner(transcript, controller.signal, hooks);
      if (mySeq !== this.seq) return;
      this.disarmBargeIn();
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
      this.disarmBargeIn();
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
    const wasBargeArmed = this.bargeArmed;
    const hadPendingStart = this.voiceStarting > 0;
    this.listening = false;
    this.bargeArmed = false;
    this.activeDictationId = null;
    this.quickPending = null;
    this.seq += 1;
    this.pendingTask = null;
    this.resolvePendingApproval(false);
    this.abortTask();
    if (wasListening || wasBargeArmed || hadPendingStart) {
      void this.queueVoice(() => this.voice.cancel()).catch(() => {});
    }
    this.setState({
      phase: "idle",
      message: "Stopped.",
      action: undefined,
      error: undefined,
      annotations: [],
      hideHud: false,
      confirmation: undefined,
    });
    return { ok: true, message: "Stopped." };
  }

  private ask(text: string | undefined): ControlResponse {
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "text is required" };
    if (text.length > 5000) return { ok: false, error: "text too long" };
    const hadPendingStart = this.voiceStarting > 0;
    if (this.listening || hadPendingStart) {
      this.listening = false;
      this.activeDictationId = null;
      void this.queueVoice(() => this.voice.cancel()).catch(() => {});
    }
    this.seq += 1;
    this.pendingTask = null;
    this.quickPending = null;
    this.resolvePendingApproval(false);
    this.abortTask();
    this.disarmBargeIn();
    const result = this.requestTask(text.trim());
    return { ok: true, message: result === "confirming" ? "Waiting for confirmation..." : "Thinking..." };
  }

  private confirm(id?: string): ControlResponse {
    if (this.pendingTask) {
      if (typeof id === "string" && id && id !== this.pendingTask.request.id) {
        return { ok: false, error: "confirmation id mismatch" };
      }
      const transcript = this.pendingTask.transcript;
      this.pendingTask = null;
      this.startTask(transcript);
      return { ok: true, message: "Confirmed — starting task." };
    }
    if (this.pendingApproval) {
      if (typeof id === "string" && id && id !== this.pendingApproval.request.id) {
        return { ok: false, error: "confirmation id mismatch" };
      }
      const pending = this.pendingApproval;
      this.pendingApproval = null;
      this.setState({ phase: "working", action: "Approved — continuing...", confirmation: undefined });
      pending.resolve(true);
      return { ok: true, message: "Approved." };
    }
    return { ok: false, error: "No pending confirmation." };
  }

  private deny(id?: string): ControlResponse {
    if (this.pendingTask) {
      if (typeof id === "string" && id && id !== this.pendingTask.request.id) {
        return { ok: false, error: "confirmation id mismatch" };
      }
      this.pendingTask = null;
      this.seq += 1;
      this.setState({
        phase: "idle",
        message: "Cancelled — risky task was not started.",
        action: undefined,
        error: undefined,
        annotations: [],
        hideHud: false,
        confirmation: undefined,
      });
      return { ok: true, message: "Denied — task cancelled." };
    }
    if (this.pendingApproval) {
      if (typeof id === "string" && id && id !== this.pendingApproval.request.id) {
        return { ok: false, error: "confirmation id mismatch" };
      }
      const pending = this.pendingApproval;
      this.pendingApproval = null;
      this.setState({ phase: "working", action: "Continuing after denial...", confirmation: undefined });
      pending.resolve(false);
      return { ok: true, message: "Denied." };
    }
    return { ok: false, error: "No pending confirmation." };
  }
}

function notifyShellState(_state: DiveState): void {
  try {
    const child = spawn("omarchy-shell", ["-q", "dive", "refresh"], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // best-effort HUD refresh; the plugin also watches the state file
  }
}

export async function runDaemon(options: Partial<DaemonOptions> = {}): Promise<DiveDaemon> {
  const config = options.config ?? loadConfig(options.env ?? process.env);
  const daemon = new DiveDaemon({ notifyPlugin: notifyShellState, ...options, config });
  await daemon.start();
  console.log("omarchy-dive daemon listening on " + daemon.paths.controlSocket);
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
