import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Actuator } from "./actuator";
import { Agent, AgentHooks, AgentResult, AgentTiming } from "./agent";
import { type AuditEntry, appendAudit, summarizeToolCall } from "./audit";
import { Config, DivePaths, getPaths, loadConfig } from "./config";
import { acquireDaemonLock, DaemonAlreadyRunningError } from "./daemon-lock";
import { HexAdapter, HexStopResult } from "./hex";
import { MicWatcher, ParecMicWatcher } from "./mic";
import { resolveProviderToken } from "./provider";
import { cleanDictation, readSelectionText, rewriteDictation } from "./quick";
import { detectRiskKeywords } from "./safety";
import type { ControlServer } from "./state";
import { ConfirmationRequest, ControlRequest, ControlResponse, DiveState, makeState, StatePatch, startControlServer, writeState } from "./state";
import { EspeakTts, TtsSpeaker } from "./tts";
import { LastTaskStatus, normalizeUsage, recordModelRequest, recordTask, TaskUsageSummary } from "./usage";
import { isStopPhrase } from "./voice";

export interface HexLike {
  start: () => Promise<void>;
  stopAndTranscribe: () => Promise<HexStopResult>;
  cancel: () => Promise<void>;
  recoverStale?: () => Promise<void>;
}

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
  onUsage?: (usage: unknown) => void;
}

export type DaemonQuickRunner = (request: QuickRequest) => Promise<string>;

export interface DaemonOptions {
  config: Config;
  env?: NodeJS.ProcessEnv;
  paths?: DivePaths;
  hex?: HexLike;
  createRunner?: (config: Config, env: NodeJS.ProcessEnv) => DaemonTaskRunner;
  createMicWatcher?: (config: Config) => MicWatcher;
  sleep?: (ms: number) => Promise<void>;
  writeStateFn?: typeof writeState;
  notifyPlugin?: (state: DiveState) => void;
  reloadConfig?: () => Config;
  readSelection?: () => Promise<string>;
  typeText?: (text: string) => Promise<void>;
  createQuickRunner?: (config: Config, env: NodeJS.ProcessEnv) => DaemonQuickRunner;
  appendAudit?: (entry: AuditEntry) => void;
  tts?: TtsSpeaker;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatTiming(timing: AgentTiming): string {
  return (
    "omarchy-dive timings: steps=" +
    String(timing.steps) +
    " total=" +
    String(Math.round(timing.totalMs)) +
    "ms model=" +
    String(Math.round(timing.modelMs)) +
    "ms capture=" +
    String(Math.round(timing.captureMs)) +
    "ms settle=" +
    String(Math.round(timing.settleMs)) +
    "ms tools=" +
    String(Math.round(timing.toolsMs)) +
    "ms"
  );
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
      if (!request.cleanup) return request.transcript.trim();
      const token = await resolveProviderToken(config, { env });
      return cleanDictation({
        text: request.transcript,
        config,
        token,
        signal: request.signal,
        onUsage: request.onUsage,
      });
    }
    if (!request.sourceText.trim()) throw new Error("No selected or copied text to rewrite.");
    const token = await resolveProviderToken(config, { env });
    return rewriteDictation({
      text: request.sourceText,
      instruction: request.transcript,
      config,
      token,
      signal: request.signal,
      onUsage: request.onUsage,
    });
  };
}

export class DiveDaemon {
  readonly paths: DivePaths;
  private config: Config;
  private env: NodeJS.ProcessEnv;
  private hex: HexLike;
  private createRunner: (config: Config, env: NodeJS.ProcessEnv) => DaemonTaskRunner;
  private createMicWatcher: (config: Config) => MicWatcher;
  private voiceWatcher: MicWatcher | null = null;
  private sleep: (ms: number) => Promise<void>;
  private writeStateFn: typeof writeState;
  private notifyPlugin: (state: DiveState) => void;
  private reloadConfigFn: () => Config;
  private server: ControlServer | null = null;
  private state: DiveState;
  private listening = false;
  private holdActive = false;
  private holdReleasePending = false;
  private seq = 0;
  private hexQueue: Promise<unknown> = Promise.resolve();
  private hexStarting = 0;
  private bargeArmed = false;
  private taskAbort: AbortController | null = null;
  private pendingTask: { transcript: string; request: ConfirmationRequest } | null = null;
  private pendingApproval: { request: ConfirmationRequest; resolve: (approved: boolean) => void } | null = null;
  private quickPending: { mode: "dictate" | "rewrite"; sourceText: string; cleanup: boolean } | null = null;
  private readSelectionFn: () => Promise<string>;
  private typeTextFn: (text: string) => Promise<void>;
  private createQuickRunnerFn: (config: Config, env: NodeJS.ProcessEnv) => DaemonQuickRunner;
  private appendAuditFn: (entry: AuditEntry) => void;
  private tts: TtsSpeaker;

  constructor(options: DaemonOptions) {
    this.config = options.config;
    this.env = options.env ?? process.env;
    this.paths = options.paths ?? getPaths(this.env);
    this.hex = options.hex ?? new HexAdapter({ config: this.config, statePath: join(this.paths.runtimeDir, "hex.json") });
    this.createRunner = options.createRunner ?? defaultCreateRunner;
    this.createMicWatcher = options.createMicWatcher ?? ((cfg) => new ParecMicWatcher(cfg.voice));
    this.sleep = options.sleep ?? defaultSleep;
    this.writeStateFn = options.writeStateFn ?? writeState;
    this.notifyPlugin = options.notifyPlugin ?? (() => {});
    this.readSelectionFn = options.readSelection ?? readSelectionText;
    this.typeTextFn = options.typeText ?? ((text) => new Actuator().type(text));
    this.createQuickRunnerFn = options.createQuickRunner ?? defaultCreateQuickRunner;
    this.tts = options.tts ?? new EspeakTts();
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
    try {
      await this.hex.recoverStale?.();
    } catch {
      // best effort: never block daemon startup on stale dictation cleanup
    }
    this.writeState();
    this.server = await startControlServer(this.paths.controlSocket, (request) => this.handleControl(request));
  }

  async close(): Promise<void> {
    const wasActive = this.listening || this.bargeArmed || this.hexStarting > 0;
    this.stopSpeaking();
    this.seq += 1;
    this.listening = false;
    this.clearHold();
    this.bargeArmed = false;
    this.quickPending = null;
    this.stopVoiceWatcher();
    this.pendingTask = null;
    this.resolvePendingApproval(false);
    this.abortTask();
    if (wasActive) await this.queueHex(() => this.hex.cancel()).catch(() => {});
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

  private recordUsageRequest(provider: string, model: string, usage: unknown): void {
    const path = this.paths.usagePath;
    if (!path) return;
    try {
      recordModelRequest(path, { provider, model, usage });
    } catch {
      // usage tracking must never break a task
    }
  }

  private recordUsageTask(input: {
    provider: string;
    model: string;
    status: LastTaskStatus;
    timing?: AgentTiming;
    summary: TaskUsageSummary;
  }): void {
    const path = this.paths.usagePath;
    if (!path) return;
    try {
      recordTask(path, {
        provider: input.provider,
        model: input.model,
        status: input.status,
        timing: input.timing,
        summary: input.summary,
      });
    } catch {
      // usage tracking must never break a task
    }
  }

  private speak(text: string, kind: "final" | "error" | "cue"): void {
    const mode = this.config.voice.speakReplies;
    if (mode === "off") return;
    if (kind === "cue" && mode !== "all") return;
    const value = text.trim();
    if (!value) return;
    try {
      this.tts.speak(value, this.config.voice.language);
    } catch {
      // TTS is optional and must never fail a task
    }
  }

  private stopSpeaking(): void {
    try {
      this.tts.stop();
    } catch {
      // TTS is optional
    }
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

  private clearHold(): void {
    this.holdActive = false;
    this.holdReleasePending = false;
  }

  private queueHex<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.hexQueue.then(operation, operation);
    this.hexQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private startHex(): Promise<void> {
    this.hexStarting += 1;
    return this.queueHex(() => this.hex.start()).finally(() => {
      this.hexStarting -= 1;
    });
  }

  private stopVoiceWatcher(): void {
    const watcher = this.voiceWatcher;
    if (!watcher) return;
    this.voiceWatcher = null;
    try {
      watcher.stop();
    } catch {
      // best effort
    }
  }

  private async armBargeIn(mySeq: number, controller: AbortController): Promise<void> {
    if (!this.config.voice.bargeIn || !this.config.voice.autoStopOnSilence) return;
    if (this.listening || this.bargeArmed) return;
    this.bargeArmed = true;
    try {
      await this.startHex();
    } catch {
      if (mySeq === this.seq && this.taskAbort === controller && this.bargeArmed) this.bargeArmed = false;
      return;
    }
    if (!this.bargeArmed || mySeq !== this.seq || this.taskAbort !== controller) return;
    let watcher: MicWatcher;
    try {
      watcher = this.createMicWatcher(this.config);
    } catch {
      if (mySeq === this.seq && this.taskAbort === controller) this.disarmBargeIn();
      return;
    }
    this.voiceWatcher = watcher;
    const onSilence = () => {
      if (this.voiceWatcher !== watcher) return;
      this.voiceWatcher = null;
      if (!this.listening) return;
      this.transcribeListening();
    };
    try {
      watcher.start(
        onSilence,
        () => {
          if (this.voiceWatcher !== watcher || !this.bargeArmed) return;
          this.interruptForVoice();
        },
      );
    } catch {
      if (this.voiceWatcher === watcher) this.voiceWatcher = null;
      if (mySeq === this.seq && this.taskAbort === controller) this.disarmBargeIn();
    }
  }

  private interruptForVoice(): void {
    this.seq += 1;
    this.stopSpeaking();
    this.clearHold();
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
    this.stopVoiceWatcher();
    if (!this.bargeArmed) return;
    this.bargeArmed = false;
    void this.queueHex(() => this.hex.cancel()).catch(() => {});
  }

  private startVoiceWatcher(): void {
    this.stopVoiceWatcher();
    if (!this.config.voice.autoStopOnSilence) return;
    let watcher: MicWatcher;
    try {
      watcher = this.createMicWatcher(this.config);
    } catch {
      return;
    }
    this.voiceWatcher = watcher;
    try {
      watcher.start(() => {
        if (this.voiceWatcher !== watcher) return;
        this.voiceWatcher = null;
        if (!this.listening) return;
        this.transcribeListening();
      });
    } catch {
      if (this.voiceWatcher === watcher) this.voiceWatcher = null;
    }
  }

  private transcribeListening(): ControlResponse {
    this.listening = false;
    this.clearHold();
    this.stopVoiceWatcher();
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
    if (request.cmd === "hold") return this.beginHold();
    if (request.cmd === "release") return this.endHold();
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
    this.stopSpeaking();
    const wasListening = this.listening;
    const hadPendingStart = this.hexStarting > 0;
    this.listening = false;
    this.clearHold();
    this.stopVoiceWatcher();
    this.quickPending = null;
    this.disarmBargeIn();
    this.seq += 1;
    this.pendingTask = null;
    this.resolvePendingApproval(false);
    this.abortTask();
    if (wasListening || hadPendingStart) void this.queueHex(() => this.hex.cancel()).catch(() => {});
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
        this.speak("No selected or copied text to rewrite.", "error");
        return { ok: false, error: "No selected or copied text to rewrite." };
      }
    }

    const pending = {
      mode,
      sourceText,
      cleanup: request.raw === true ? false : this.config.quick.cleanup,
    };
    this.quickPending = pending;
    try {
      await this.startHex();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (mySeq === this.seq && this.quickPending === pending) this.quickPending = null;
      if (mySeq === this.seq) {
        this.setState({ phase: "error", error: message, message: undefined, action: undefined, annotations: [] });
        this.speak(message, "error");
      }
      return { ok: false, error: message };
    }
    if (mySeq !== this.seq) return { ok: false, error: "Cancelled" };
    this.listening = true;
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
    this.startVoiceWatcher();
    return { ok: true, message };
  }

  private async beginListen(): Promise<ControlResponse> {
    if (this.listening) return this.transcribeListening();
    this.clearHold();
    return this.startListeningSession(false);
  }

  private async beginHold(): Promise<ControlResponse> {
    if (this.holdActive) return { ok: true, message: "Listening..." };
    this.holdReleasePending = false;
    if (this.listening && !this.quickPending) {
      // Already listening from toggle/dock/barge-in: take over as push-to-talk
      // without restarting Hex, and stop silence auto-stop until key release.
      this.stopSpeaking();
      this.holdActive = true;
      this.stopVoiceWatcher();
      return { ok: true, message: "Listening..." };
    }
    const cancelActiveHex = this.listening;
    this.holdActive = true;
    return this.startListeningSession(true, cancelActiveHex);
  }

  private endHold(): ControlResponse {
    if (!this.holdActive) return { ok: true, message: "Not listening." };
    if (!this.listening) {
      if (this.hexStarting > 0) {
        this.holdReleasePending = true;
        return { ok: true, message: "Transcribing..." };
      }
      this.clearHold();
      return { ok: true, message: "Not listening." };
    }
    return this.transcribeListening();
  }

  private async startListeningSession(hold: boolean, cancelActiveHex = false): Promise<ControlResponse> {
    this.stopSpeaking();
    const hadPendingStart = this.hexStarting > 0 || cancelActiveHex;
    this.seq += 1;
    const mySeq = this.seq;
    this.pendingTask = null;
    this.quickPending = null;
    this.resolvePendingApproval(false);
    this.abortTask();
    this.disarmBargeIn();
    this.stopVoiceWatcher();
    if (hadPendingStart) void this.queueHex(() => this.hex.cancel()).catch(() => {});
    try {
      await this.startHex();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (mySeq === this.seq) {
        this.clearHold();
        this.setState({ phase: "error", error: message, message: undefined, action: undefined, annotations: [] });
        this.speak(message, "error");
      }
      return { ok: false, error: message };
    }
    if (mySeq !== this.seq) return { ok: false, error: "Cancelled" };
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
    if (hold) {
      if (this.holdReleasePending) {
        this.holdReleasePending = false;
        return this.transcribeListening();
      }
      return { ok: true, message: "Listening..." };
    }
    this.startVoiceWatcher();
    return { ok: true, message: "Listening..." };
  }

  private async finishTranscript(mySeq: number): Promise<void> {
    const result = await this.queueHex(() => this.hex.stopAndTranscribe());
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
    this.speak(result.message, "error");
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
      const cfg = this.config;
      const runner = this.createQuickRunnerFn(cfg, this.env);
      const output = await runner({
        mode: pending.mode,
        transcript,
        sourceText: pending.sourceText,
        cleanup: pending.cleanup,
        signal: controller.signal,
        onUsage: (usage) => this.recordUsageRequest(cfg.provider, cfg.model, usage),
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
      this.speak(err.message, "error");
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
        this.speak("Waiting for confirmation.", "cue");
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
    const taskMeta = { provider: this.config.provider, model: this.config.model };
    const taskUsage: TaskUsageSummary = { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    let taskTiming: AgentTiming | undefined;
    let taskRecorded = false;
    const finishTaskUsage = (status: LastTaskStatus) => {
      if (taskRecorded) return;
      taskRecorded = true;
      this.recordUsageTask({
        provider: taskMeta.provider,
        model: taskMeta.model,
        status,
        timing: taskTiming,
        summary: taskUsage,
      });
    };
    try {
      const runner = this.createRunner(this.config, this.env);
      const hooks: AgentHooks = {
        onAction: (action) => {
          if (mySeq === this.seq) this.setState({ action });
        },
        onAnnotations: (annotations) => {
          if (mySeq === this.seq) this.setState({ annotations });
        },
        onCapture: (screenshot) => {
          if (mySeq !== this.seq) return;
          const monitor = screenshot.monitor;
          this.setState({
            captureMonitor: {
              name: monitor.name,
              x: monitor.x,
              y: monitor.y,
              scale: monitor.scale,
            },
          });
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
        onTiming: (timing) => {
          taskTiming = timing;
          console.error(formatTiming(timing));
        },
        onUsage: (event) => {
          taskUsage.requests += 1;
          taskMeta.provider = event.provider;
          taskMeta.model = event.model;
          const normalized = normalizeUsage(event.usage);
          if (normalized) {
            taskUsage.promptTokens += normalized.promptTokens;
            taskUsage.completionTokens += normalized.completionTokens;
            taskUsage.totalTokens += normalized.totalTokens;
            if (normalized.costUsd !== undefined) {
              taskUsage.costUsd = (taskUsage.costUsd ?? 0) + normalized.costUsd;
            }
          }
          this.recordUsageRequest(event.provider, event.model, event.usage);
        },
      };
      const result = await runner(transcript, controller.signal, hooks);
      finishTaskUsage(mySeq === this.seq ? "ok" : "stopped");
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
      this.speak(result.finalMessage, "final");
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      const aborted = err.name === "AbortError" || controller.signal.aborted;
      finishTaskUsage(aborted ? "stopped" : "error");
      if (mySeq !== this.seq) return;
      this.disarmBargeIn();
      if (this.taskAbort === controller) this.taskAbort = null;
      if (aborted) {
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
      this.speak(err.message, "error");
    }
  }

  private stopAll(): ControlResponse {
    const wasListening = this.listening;
    const wasBargeArmed = this.bargeArmed;
    const hadPendingStart = this.hexStarting > 0;
    const wasActive = wasListening || wasBargeArmed || hadPendingStart || this.taskAbort !== null;
    this.stopSpeaking();
    this.listening = false;
    this.clearHold();
    this.bargeArmed = false;
    this.quickPending = null;
    this.stopVoiceWatcher();
    this.seq += 1;
    this.pendingTask = null;
    this.resolvePendingApproval(false);
    this.abortTask();
    if (wasListening || wasBargeArmed || hadPendingStart) {
      void this.queueHex(() => this.hex.cancel()).catch(() => {});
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
    if (wasActive) this.speak("Stopped.", "cue");
    return { ok: true, message: "Stopped." };
  }

  private ask(text: string | undefined): ControlResponse {
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "text is required" };
    if (text.length > 5000) return { ok: false, error: "text too long" };
    this.stopSpeaking();
    const hadPendingStart = this.hexStarting > 0;
    if (this.listening || hadPendingStart) {
      this.listening = false;
      void this.queueHex(() => this.hex.cancel()).catch(() => {});
    }
    this.clearHold();
    this.stopVoiceWatcher();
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

export async function runDaemon(options: Partial<DaemonOptions> = {}): Promise<DiveDaemon | null> {
  const config = options.config ?? loadConfig(options.env ?? process.env);
  const paths = options.paths ?? getPaths(options.env ?? process.env);
  let lock: ReturnType<typeof acquireDaemonLock>;
  try {
    lock = acquireDaemonLock(paths.runtimeDir);
  } catch (error) {
    if (error instanceof DaemonAlreadyRunningError) {
      console.error("omarchy-dive daemon: already running (pid " + String(error.pid) + ")");
      return null;
    }
    throw error;
  }
  const daemon = new DiveDaemon({ notifyPlugin: notifyShellState, ...options, config });
  try {
    await daemon.start();
  } catch (error) {
    lock.release();
    throw error;
  }
  console.log("omarchy-dive daemon listening on " + daemon.paths.controlSocket);
  try {
    await new Promise<void>((resolve) => {
      const stop = () => {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        daemon.close().then(resolve, resolve);
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
  } finally {
    lock.release();
  }
  return daemon;
}
