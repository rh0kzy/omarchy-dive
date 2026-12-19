import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig, type Config } from "../src/config";
import { DiveDaemon, type DaemonOptions, type QuickRequest } from "../src/daemon";
import type { AgentHooks, AgentResult } from "../src/agent";
import { VoiceUnavailableError } from "../src/voice-engine";
import type { VoiceEvent, VoiceLike, VoiceStopResult } from "../src/voice-engine";
import type { RewriteCallback, StartRewriteCallbackOptions } from "../src/voice-rewrite";
import { readState, sendControlCommand } from "../src/state";

function makePaths() {
  const dir = mkdtempSync(join(tmpdir(), "opendive-daemon-"));
  const runtimeDir = join(dir, "run");
  const dataDir = join(dir, "data");
  return {
    dir,
    paths: {
      configDir: dir,
      configPath: join(dir, "config.json"),
      voiceConfigPath: join(dir, "dive-voice.json"),
      runtimeDir,
      statePath: join(runtimeDir, "state.json"),
      controlSocket: join(runtimeDir, "control.sock"),
      voiceDiscovery: join(runtimeDir, "voice.json"),
      rewriteDiscovery: join(runtimeDir, "rewrite.json"),
      stateDir: join(dir, "state"),
      auditPath: join(dir, "state", "audit.jsonl"),
      dataDir,
      modelsDir: join(dataDir, "models"),
      historyPath: join(dataDir, "history.json"),
      transformsDir: join(dir, "transforms"),
    },
  };
}

function createDaemon(options: DaemonOptions): DiveDaemon {
  return new DiveDaemon({
    getContext: async () => ({}),
    createRewriteCallback: async () => null,
    ...options,
  });
}

function offlineQuickConfig(): Config {
  const cfg = noBarge();
  return {
    ...cfg,
    provider: "ollama",
    model: "local",
    apiBaseUrl: "http://127.0.0.1:1/v1",
    apiKeyEnv: "",
    modelTimeoutMs: 100,
  };
}

function makeVoice() {
  let handler: ((event: VoiceEvent) => void) | null = null;
  let subscribeCalls = 0;
  let unsubscribeCalls = 0;
  const state = {
    starts: 0,
    stops: 0,
    cancels: 0,
    ops: [] as string[],
    startsWith: [] as unknown[],
    ids: [] as string[],
    next: { status: "ok", transcript: "hello" } as VoiceStopResult,
    failStart: false,
  };
  return {
    state,
    emit: (event: VoiceEvent) => {
      handler?.(event);
    },
    subscribeCount: () => subscribeCalls,
    unsubscribeCount: () => unsubscribeCalls,
    voice: {
      start: async (options?: unknown) => {
        state.starts += 1;
        state.startsWith.push(options ?? {});
        state.ops.push("start");
        if (state.failStart) throw new Error("voice broke");
        return { id: state.ids.shift() ?? "dict-1", state: "listening" };
      },
      stopAndTranscribe: async () => {
        state.stops += 1;
        state.ops.push("stop");
        return state.next;
      },
      cancel: async () => {
        state.cancels += 1;
        state.ops.push("cancel");
      },
      subscribe: (fn: (event: VoiceEvent) => void) => {
        subscribeCalls += 1;
        handler = fn;
        return () => {
          unsubscribeCalls += 1;
          if (handler === fn) handler = null;
        };
      },
    } as VoiceLike,
  };
}

async function waitFor(check: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting for condition");
}

function noBarge(): Config {
  const cfg = defaultConfig();
  return { ...cfg, voice: { ...cfg.voice, bargeIn: false } };
}

function makeDeferredVoice() {
  let handler: ((event: VoiceEvent) => void) | null = null;
  const state = {
    starts: 0,
    stops: 0,
    cancels: 0,
    ops: [] as string[],
    next: { status: "ok", transcript: "hello" } as VoiceStopResult,
  };
  const gates: Array<{ resolve: (result: { id: string; state: string }) => void; reject: (error: Error) => void }> = [];
  return {
    state,
    pending: () => gates.length,
    resolveNext: () => {
      const gate = gates.shift();
      if (!gate) throw new Error("no pending start");
      gate.resolve({ id: "dict-1", state: "listening" });
    },
    rejectNext: (message: string) => {
      const gate = gates.shift();
      if (!gate) throw new Error("no pending start");
      gate.reject(new Error(message));
    },
    emit: (event: VoiceEvent) => {
      handler?.(event);
    },
    voice: {
      start: () => {
        state.starts += 1;
        state.ops.push("start");
        return new Promise<{ id: string; state: string }>((resolve, reject) => {
          gates.push({ resolve, reject });
        });
      },
      stopAndTranscribe: async () => {
        state.stops += 1;
        state.ops.push("stop");
        return state.next;
      },
      cancel: async () => {
        state.cancels += 1;
        state.ops.push("cancel");
      },
      subscribe: (fn: (event: VoiceEvent) => void) => {
        handler = fn;
        return () => {
          if (handler === fn) handler = null;
        };
      },
    } as VoiceLike,
  };
}

function makeQuickDeps() {
  const typed: string[] = [];
  const requests: QuickRequest[] = [];
  return {
    typed,
    requests,
    typeText: async (text: string) => {
      typed.push(text);
    },
    createQuickRunner: () => async (request: QuickRequest) => {
      requests.push(request);
      return request.mode === "dictate" ? "Hello world." : "Rewritten.";
    },
  };
}

describe("DiveDaemon", () => {
  test("listen -> transcript -> runner -> finish updates state and state file", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState } = makeVoice();
    const typed: string[] = [];
    let resolveRun: ((result: AgentResult) => void) | null = null;
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => {
        return async (transcript: string, signal: AbortSignal, hooks: AgentHooks) => {
          void transcript;
          hooks.onAction?.("Step 1");
          return new Promise<AgentResult>((resolve, reject) => {
            resolveRun = resolve;
            signal.addEventListener("abort", () => {
              const error = new Error("Aborted");
              error.name = "AbortError";
              reject(error);
            });
          });
        };
      },
    });
    await daemon.start();
    try {
      let status = await sendControlCommand(paths.controlSocket, "status");
      expect(status).toMatchObject({ ok: true, phase: "idle" });
      void typed;

      const listen = await sendControlCommand(paths.controlSocket, "listen");
      expect(listen.ok).toBe(true);
      expect(voiceState.starts).toBe(1);
      expect(daemon.getState().phase).toBe("listening");

      const stopListen = await sendControlCommand(paths.controlSocket, "listen");
      expect(stopListen.ok).toBe(true);
      await waitFor(() => daemon.getState().phase === "working" && daemon.getState().transcript === "hello");
      expect(voiceState.stops).toBe(1);
      expect(daemon.getState().transcript).toBe("hello");
      expect(daemon.getState().action).toBe("Step 1");

      resolveRun!({ finalMessage: "All done", steps: 2 });
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "All done");
      expect(readState(paths.statePath)?.phase).toBe("idle");
      expect(readState(paths.statePath)?.message).toBe("All done");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stop aborts a running task and resets state", async () => {
    const { dir, paths } = makePaths();
    const { voice } = makeVoice();
    let seenSignal: AbortSignal | null = null;
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (_transcript: string, signal: AbortSignal) => {
        seenSignal = signal;
        return new Promise<AgentResult>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            const error = new Error("Aborted");
            error.name = "AbortError";
            reject(error);
          });
        });
      },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => seenSignal !== null);
      const stop = await sendControlCommand(paths.controlSocket, "stop");
      expect(stop.ok).toBe(true);
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "Stopped.");
      expect(seenSignal!.aborted).toBe(true);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("no-speech returns to idle; start failure and errors surface", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState } = makeVoice();
    voiceState.next = { status: "no-speech" };
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async () => ({ finalMessage: "unexpected", steps: 1 }),
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "No speech detected.");
      voiceState.failStart = true;
      const failed = await sendControlCommand(paths.controlSocket, "listen");
      expect(failed.ok).toBe(false);
      expect(daemon.getState().phase).toBe("error");
      expect(daemon.getState().error).toContain("voice broke");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ask validates and starts a task", async () => {
    const { dir, paths } = makePaths();
    const { voice } = makeVoice();
    let seen = "";
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (transcript: string) => {
        seen = transcript;
        return { finalMessage: "done " + transcript, steps: 1 };
      },
    });
    await daemon.start();
    try {
      const empty = await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "  " });
      expect(empty.ok).toBe(false);
      const ok = await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click it" });
      expect(ok.ok).toBe(true);
      await waitFor(() => seen === "click it" && daemon.getState().phase === "idle" && daemon.getState().message === "done click it");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("listen while working interrupts the task and starts dictation", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState } = makeVoice();
    let signal1: AbortSignal | null = null;
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (_transcript: string, signal: AbortSignal) => {
        signal1 = signal;
        return new Promise<AgentResult>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            const error = new Error("Aborted");
            error.name = "AbortError";
            reject(error);
          });
        });
      },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => signal1 !== null);
      const listenAgain = await sendControlCommand(paths.controlSocket, "listen");
      expect(listenAgain.ok).toBe(true);
      await waitFor(() => voiceState.starts === 2 && daemon.getState().phase === "listening");
      expect(signal1!.aborted).toBe(true);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("risky ask waits for confirmation, confirm starts it and deny cancels it", async () => {
    const { dir, paths } = makePaths();
    const { voice } = makeVoice();
    let seen = "";
    const daemon = createDaemon({
      config: { ...noBarge(), safety: { ...noBarge().safety, requireConfirmation: true } },
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (transcript: string) => {
        seen = transcript;
        return { finalMessage: "done", steps: 1 };
      },
    });
    await daemon.start();
    try {
      const asked = await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "send an email to bob" });
      expect(asked.ok).toBe(true);
      expect(asked.message).toBe("Waiting for confirmation...");
      expect(daemon.getState().phase).toBe("confirming");
      expect(daemon.getState().confirmation?.kind).toBe("task");
      expect(daemon.getState().confirmation?.detail).toBe("send an email to bob");
      expect(seen).toBe("");

      const wrong = await sendControlCommand(paths.controlSocket, { cmd: "confirm", id: "wrong-id" });
      expect(wrong.ok).toBe(false);
      expect(daemon.getState().phase).toBe("confirming");

      const id = daemon.getState().confirmation!.id;
      const confirmed = await sendControlCommand(paths.controlSocket, { cmd: "confirm", id });
      expect(confirmed.ok).toBe(true);
      await waitFor(() => seen === "send an email to bob" && daemon.getState().phase === "idle" && daemon.getState().message === "done");
      expect(daemon.getState().confirmation).toBeUndefined();

      seen = "";
      const riskyAgain = await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "delete the draft" });
      expect(riskyAgain.ok).toBe(true);
      expect(daemon.getState().phase).toBe("confirming");
      const denied = await sendControlCommand(paths.controlSocket, "deny");
      expect(denied.ok).toBe(true);
      expect(daemon.getState().phase).toBe("idle");
      expect(daemon.getState().message).toContain("Cancelled");
      expect(daemon.getState().confirmation).toBeUndefined();
      expect(seen).toBe("");
      const noPending = await sendControlCommand(paths.controlSocket, "confirm");
      expect(noPending.ok).toBe(false);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("mid-task approval pauses, confirm approves and deny rejects", async () => {
    const { dir, paths } = makePaths();
    const { voice } = makeVoice();
    const approvals: boolean[] = [];
    const daemon = createDaemon({
      config: { ...noBarge(), safety: { ...noBarge().safety, requireConfirmation: true } },
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (_transcript: string, _signal: AbortSignal, hooks: AgentHooks) => {
        expect(hooks.onRequestApproval).toBeTruthy();
        const approved = await hooks.onRequestApproval!({ action: "Send email", detail: "To bob@example.com" });
        approvals.push(approved);
        return { finalMessage: approved ? "approved" : "denied", steps: 1 };
      },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click the button" });
      await waitFor(() => daemon.getState().phase === "confirming" && daemon.getState().confirmation?.kind === "action");
      expect(daemon.getState().confirmation?.title).toBe("Send email");
      expect(daemon.getState().confirmation?.detail).toBe("To bob@example.com");
      const confirmed = await sendControlCommand(paths.controlSocket, "confirm");
      expect(confirmed.ok).toBe(true);
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "approved");
      expect(approvals).toEqual([true]);

      await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click the button" });
      await waitFor(() => daemon.getState().phase === "confirming" && daemon.getState().confirmation?.kind === "action");
      const denied = await sendControlCommand(paths.controlSocket, "deny");
      expect(denied.ok).toBe(true);
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "denied");
      expect(approvals).toEqual([true, false]);
      expect(daemon.getState().confirmation).toBeUndefined();
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stop cancels a pending task or action confirmation; safety off skips the task gate", async () => {
    const { dir, paths } = makePaths();
    const { voice } = makeVoice();
    let runs = 0;
    const daemon = createDaemon({
      config: { ...noBarge(), safety: { ...noBarge().safety, requireConfirmation: true } },
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (_transcript: string, _signal: AbortSignal, hooks: AgentHooks) => {
        runs += 1;
        if (runs === 2) {
          const approved = await hooks.onRequestApproval!({ action: "Pay invoice", detail: "" });
          return { finalMessage: approved ? "approved" : "denied", steps: 1 };
        }
        return { finalMessage: "done", steps: 1 };
      },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "send an email" });
      expect(daemon.getState().phase).toBe("confirming");
      await sendControlCommand(paths.controlSocket, "stop");
      expect(daemon.getState().phase).toBe("idle");
      expect(daemon.getState().message).toBe("Stopped.");
      expect(daemon.getState().confirmation).toBeUndefined();
      expect(runs).toBe(0);

      await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click the button" });
      await waitFor(() => runs === 1 && daemon.getState().phase === "idle");
      await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click the button" });
      await waitFor(() => daemon.getState().phase === "confirming" && daemon.getState().confirmation?.kind === "action");
      await sendControlCommand(paths.controlSocket, "stop");
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "Stopped.");
      expect(daemon.getState().confirmation).toBeUndefined();
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }

    const offPaths = makePaths();
    const offVoice = makeVoice();
    let offRun = "";
    const offDaemon = createDaemon({
      config: { ...noBarge(), safety: { requireConfirmation: false, riskyKeywords: noBarge().safety.riskyKeywords } },
      paths: offPaths.paths,
      voice: offVoice.voice,
      sleep: async () => {},
      createRunner: () => async (transcript: string) => {
        offRun = transcript;
        return { finalMessage: "started", steps: 1 };
      },
    });
    await offDaemon.start();
    try {
      await sendControlCommand(offPaths.paths.controlSocket, { cmd: "ask", text: "send an email" });
      await waitFor(() => offRun === "send an email" && offDaemon.getState().phase === "idle");
      expect(offDaemon.getState().message).toBe("started");
    } finally {
      await offDaemon.close();
      rmSync(offPaths.dir, { recursive: true, force: true });
    }
  });

  test("explicit full access config skips task or action confirmation", async () => {
    const { dir, paths } = makePaths();
    const { voice } = makeVoice();
    let seen = "";
    const daemon = createDaemon({
      config: { ...noBarge(), safety: { ...noBarge().safety, requireConfirmation: false } },
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (transcript: string, _signal: AbortSignal, hooks: AgentHooks) => {
        seen = transcript;
        const approved = await hooks.onRequestApproval!({ action: "Send email", detail: "To bob@example.com" });
        return { finalMessage: approved ? "full access done" : "denied", steps: 1 };
      },
    });
    await daemon.start();
    try {
      const asked = await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "send an email to bob" });
      expect(asked.ok).toBe(true);
      expect(asked.message).not.toBe("Waiting for confirmation...");
      await waitFor(() => seen === "send an email to bob" && daemon.getState().phase === "idle" && daemon.getState().message === "full access done");
      expect(daemon.getState().confirmation).toBeUndefined();
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("voice silence event transcribes and starts task; manual toggle stops listening", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    voiceState.next = { status: "ok", transcript: "open the calculator" };
    let seen = "";
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (transcript: string) => {
        seen = transcript;
        return { finalMessage: "did " + transcript, steps: 1 };
      },
    });
    await daemon.start();
    try {
      const listen = await sendControlCommand(paths.controlSocket, "listen");
      expect(listen.ok).toBe(true);
      expect(daemon.getState().phase).toBe("listening");
      expect(voiceState.starts).toBe(1);

      emit({ type: "silence" });
      await waitFor(
        () => seen === "open the calculator" && daemon.getState().phase === "idle" && daemon.getState().message === "did open the calculator",
      );
      expect(voiceState.stops).toBe(1);

      voiceState.stops = 0;
      voiceState.next = { status: "ok", transcript: "click the button" };
      seen = "";
      await sendControlCommand(paths.controlSocket, "listen");
      expect(voiceState.starts).toBe(2);
      expect(daemon.getState().phase).toBe("listening");
      const toggle = await sendControlCommand(paths.controlSocket, "listen");
      expect(toggle.message).toBe("Transcribing...");
      await waitFor(() => seen === "click the button" && daemon.getState().phase === "idle");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("listen starts voice with print, autoStop config and active window context", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState } = makeVoice();
    const daemon = createDaemon({
      config: defaultConfig(),
      paths,
      voice,
      sleep: async () => {},
      getContext: async () => ({ application: "kitty", windowTitle: "zsh" }),
      createRunner: () => async () => ({ finalMessage: "done", steps: 1 }),
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      expect(voiceState.starts).toBe(1);
      expect(voiceState.startsWith[0]).toEqual({
        raw: false,
        print: true,
        autoStop: { enabled: true, silenceMs: 1400, speechRmsThreshold: 700, silenceRmsThreshold: 450 },
        context: { application: "kitty", windowTitle: "zsh" },
      });
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("barge-in starts voice while a task runs and cancels on completion", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState } = makeVoice();
    let resolveRun: ((result: AgentResult) => void) | null = null;
    const daemon = createDaemon({
      config: defaultConfig(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () =>
        async () =>
          new Promise<AgentResult>((resolve) => {
            resolveRun = resolve;
          }),
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "working" && voiceState.starts === 2);
      resolveRun!({ finalMessage: "All done", steps: 1 });
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "All done");
      await waitFor(() => voiceState.cancels === 1);
      expect(voiceState.cancels).toBe(1);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("barge-in stays off when voice.bargeIn or autoStopOnSilence is false", async () => {
    const configs = [
      noBarge(),
      { ...noBarge(), voice: { ...noBarge().voice, bargeIn: true, autoStopOnSilence: false } },
    ];
    for (const config of configs) {
      const { dir, paths } = makePaths();
      const { voice, state: voiceState } = makeVoice();
      let resolveRun: ((result: AgentResult) => void) | null = null;
      const daemon = createDaemon({
        config,
        paths,
        voice,
        sleep: async () => {},
        createRunner: () =>
          async () =>
            new Promise<AgentResult>((resolve) => {
              resolveRun = resolve;
            }),
      });
      await daemon.start();
      try {
        await sendControlCommand(paths.controlSocket, "listen");
        await sendControlCommand(paths.controlSocket, "listen");
        await waitFor(() => daemon.getState().phase === "working");
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(voiceState.starts).toBe(1);
        resolveRun!({ finalMessage: "done", steps: 1 });
        await waitFor(() => daemon.getState().phase === "idle");
      } finally {
        await daemon.close();
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("speaking during a task aborts it immediately and starts the next task from silence", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    voiceState.next = { status: "ok", transcript: "first task" };
    const transcripts: string[] = [];
    let signal1: AbortSignal | null = null;
    let resolveSecond: ((result: AgentResult) => void) | null = null;
    const daemon = createDaemon({
      config: defaultConfig(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () =>
        async (transcript: string, signal: AbortSignal) => {
          transcripts.push(transcript);
          if (transcript === "first task") {
            signal1 = signal;
            return new Promise<AgentResult>((_resolve, reject) => {
              signal.addEventListener("abort", () => {
                const error = new Error("Aborted");
                error.name = "AbortError";
                reject(error);
              });
            });
          }
          return new Promise<AgentResult>((resolve) => {
            resolveSecond = resolve;
          });
        },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "working" && voiceState.starts === 2);
      emit({ type: "speech-start" });
      expect(signal1!.aborted).toBe(true);
      expect(daemon.getState().phase).toBe("listening");
      expect(daemon.getState().message).toBe("Listening...");
      expect(voiceState.stops).toBe(1);
      voiceState.next = { status: "ok", transcript: "second task" };
      emit({ type: "silence" });
      await waitFor(() => transcripts.includes("second task") && resolveSecond !== null);
      resolveSecond!({ finalMessage: "second done", steps: 1 });
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "second done");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("late result from an interrupted task does not overwrite newer state", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    voiceState.next = { status: "ok", transcript: "first task" };
    let resolveFirst: ((result: AgentResult) => void) | null = null;
    const daemon = createDaemon({
      config: defaultConfig(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () =>
        async () =>
          new Promise<AgentResult>((resolve) => {
            resolveFirst = resolve;
          }),
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "working" && voiceState.starts === 2);
      emit({ type: "speech-start" });
      expect(daemon.getState().phase).toBe("listening");
      resolveFirst!({ finalMessage: "stale", steps: 1 });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(daemon.getState().phase).toBe("listening");
      expect(daemon.getState().message).toBe("Listening...");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spoken stop phrase after barge-in stops without running a new task", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    voiceState.next = { status: "ok", transcript: "first task" };
    let runs = 0;
    let signal1: AbortSignal | null = null;
    const daemon = createDaemon({
      config: defaultConfig(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () =>
        async (_transcript: string, signal: AbortSignal) => {
          runs += 1;
          signal1 = signal;
          return new Promise<AgentResult>((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              const error = new Error("Aborted");
              error.name = "AbortError";
              reject(error);
            });
          });
        },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "working" && voiceState.starts === 2);
      emit({ type: "speech-start" });
      voiceState.next = { status: "ok", transcript: "Stop it." };
      emit({ type: "silence" });
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "Stopped.");
      expect(runs).toBe(1);
      expect(signal1!.aborted).toBe(true);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("spoken stop phrase in normal listening does not start the runner", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState } = makeVoice();
    voiceState.next = { status: "ok", transcript: "cancel that" };
    let runs = 0;
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () =>
        async () => {
          runs += 1;
          return { finalMessage: "unexpected", steps: 1 };
        },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "Stopped.");
      expect(runs).toBe(0);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stop while a task is armed cancels voice", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState } = makeVoice();
    voiceState.next = { status: "ok", transcript: "first task" };
    let signal1: AbortSignal | null = null;
    const daemon = createDaemon({
      config: defaultConfig(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () =>
        async (_transcript: string, signal: AbortSignal) => {
          signal1 = signal;
          return new Promise<AgentResult>((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              const error = new Error("Aborted");
              error.name = "AbortError";
              reject(error);
            });
          });
        },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "working" && voiceState.starts === 2);
      await sendControlCommand(paths.controlSocket, "stop");
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "Stopped.");
      await waitFor(() => voiceState.ops.includes("cancel"));
      expect(signal1!.aborted).toBe(true);
      expect(voiceState.ops.lastIndexOf("start")).toBeLessThan(voiceState.ops.lastIndexOf("cancel"));
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("listen while working and armed cancels armed voice before starting fresh dictation", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState } = makeVoice();
    voiceState.next = { status: "ok", transcript: "first task" };
    let signal1: AbortSignal | null = null;
    const daemon = createDaemon({
      config: defaultConfig(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () =>
        async (_transcript: string, signal: AbortSignal) => {
          signal1 = signal;
          return new Promise<AgentResult>((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              const error = new Error("Aborted");
              error.name = "AbortError";
              reject(error);
            });
          });
        },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "working" && voiceState.starts === 2);
      const listen = await sendControlCommand(paths.controlSocket, "listen");
      expect(listen.ok).toBe(true);
      await waitFor(() => daemon.getState().phase === "listening" && voiceState.starts === 3);
      expect(voiceState.ops.slice(-2)).toEqual(["cancel", "start"]);
      expect(signal1!.aborted).toBe(true);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ask while armed cancels the armed recording before starting the new task", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState } = makeVoice();
    voiceState.next = { status: "ok", transcript: "first task" };
    let seen = "";
    let signal1: AbortSignal | null = null;
    const daemon = createDaemon({
      config: defaultConfig(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () =>
        async (transcript: string, signal: AbortSignal) => {
          if (transcript === "first task") {
            signal1 = signal;
            return new Promise<AgentResult>((_resolve, reject) => {
              signal.addEventListener("abort", () => {
                const error = new Error("Aborted");
                error.name = "AbortError";
                reject(error);
              });
            });
          }
          seen = transcript;
          return { finalMessage: "done", steps: 1 };
        },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "working" && voiceState.starts === 2);
      await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click it" });
      await waitFor(() => seen === "click it");
      await waitFor(() => voiceState.cancels >= 1);
      expect(signal1!.aborted).toBe(true);
      const armedStart = voiceState.ops.indexOf("start", voiceState.ops.indexOf("start") + 1);
      expect(voiceState.ops.indexOf("cancel")).toBeGreaterThan(armedStart);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick dictate cleans up and types text without running the agent", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    const quick = makeQuickDeps();
    let agentRuns = 0;
    voiceState.next = { status: "ok", transcript: "hello world" };
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      typeText: quick.typeText,
      createQuickRunner: quick.createQuickRunner,
      createRunner: () => async () => {
        agentRuns += 1;
        return { finalMessage: "unexpected", steps: 1 };
      },
    });
    await daemon.start();
    try {
      const res = await sendControlCommand(paths.controlSocket, { cmd: "quick" });
      expect(res.ok).toBe(true);
      expect(daemon.getState().phase).toBe("listening");
      expect(daemon.getState().message).toBe("Dictating...");
      expect(voiceState.starts).toBe(1);
      expect(voiceState.startsWith[0]).toEqual({
        raw: false,
        print: false,
        autoStop: { enabled: true, silenceMs: 1400, speechRmsThreshold: 700, silenceRmsThreshold: 450 },
        context: {},
      });
      emit({ type: "silence" });
      await waitFor(() => quick.typed.length === 1 && daemon.getState().phase === "idle");
      expect(quick.typed).toEqual(["Hello world."]);
      expect(quick.requests.length).toBe(1);
      expect(quick.requests[0]).toMatchObject({ mode: "dictate", transcript: "hello world", cleanup: true, sourceText: "" });
      expect(daemon.getState().message).toBe("Typed.");
      expect(agentRuns).toBe(0);
      expect(voiceState.ops).toEqual(["start", "stop"]);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick raw skips cleanup", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    const quick = makeQuickDeps();
    voiceState.next = { status: "ok", transcript: "hello world" };
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      typeText: quick.typeText,
      createQuickRunner: quick.createQuickRunner,
    });
    await daemon.start();
    try {
      const res = await sendControlCommand(paths.controlSocket, { cmd: "quick", raw: true });
      expect(res.ok).toBe(true);
      expect(voiceState.startsWith[0]).toMatchObject({ raw: true, print: false });
      emit({ type: "silence" });
      await waitFor(() => quick.typed.length === 1 && daemon.getState().phase === "idle");
      expect(quick.requests[0]).toMatchObject({ mode: "dictate", cleanup: false, transcript: "hello world" });
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick rewrite reads selection, records instruction and types rewritten text", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    const quick = makeQuickDeps();
    voiceState.next = { status: "ok", transcript: "make it shorter" };
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      readSelection: async () => "original text",
      typeText: quick.typeText,
      createQuickRunner: quick.createQuickRunner,
    });
    await daemon.start();
    try {
      const res = await sendControlCommand(paths.controlSocket, { cmd: "quick", mode: "rewrite" });
      expect(res.ok).toBe(true);
      expect(daemon.getState().phase).toBe("listening");
      expect(daemon.getState().message).toBe("Say how to rewrite it...");
      expect(voiceState.startsWith[0]).toMatchObject({ raw: false, print: true });
      emit({ type: "silence" });
      await waitFor(() => quick.typed.length === 1 && daemon.getState().phase === "idle");
      expect(quick.typed).toEqual(["Rewritten."]);
      expect(quick.requests[0]).toMatchObject({
        mode: "rewrite",
        transcript: "make it shorter",
        sourceText: "original text",
        cleanup: true,
      });
      expect(daemon.getState().message).toBe("Replaced.");
      expect(voiceState.ops).toEqual(["start", "stop"]);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick rewrite without selected text fails before opening the mic", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState } = makeVoice();
    const quick = makeQuickDeps();
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      readSelection: async () => "   ",
      typeText: quick.typeText,
      createQuickRunner: quick.createQuickRunner,
    });
    await daemon.start();
    try {
      const res = await sendControlCommand(paths.controlSocket, { cmd: "quick", mode: "rewrite" });
      expect(res.ok).toBe(false);
      expect(res.error).toBe("No selected or copied text to rewrite.");
      expect(daemon.getState().phase).toBe("error");
      expect(voiceState.starts).toBe(0);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stop cancels quick write before typing", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    const quick = makeQuickDeps();
    let quickSignal: AbortSignal | null = null;
    voiceState.next = { status: "ok", transcript: "hello" };
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      typeText: quick.typeText,
      createQuickRunner: () => async (request: QuickRequest) => {
        quickSignal = request.signal;
        return new Promise<string>((_resolve, reject) => {
          request.signal.addEventListener("abort", () => {
            const error = new Error("Aborted");
            error.name = "AbortError";
            reject(error);
          });
        });
      },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, { cmd: "quick" });
      emit({ type: "silence" });
      await waitFor(() => daemon.getState().phase === "working" && quickSignal !== null);
      await sendControlCommand(paths.controlSocket, "stop");
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "Stopped.");
      expect(quickSignal!.aborted).toBe(true);
      expect(quick.typed).toEqual([]);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick stops without typing on a stop phrase", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    const quick = makeQuickDeps();
    voiceState.next = { status: "ok", transcript: "cancel" };
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      typeText: quick.typeText,
      createQuickRunner: quick.createQuickRunner,
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, { cmd: "quick" });
      emit({ type: "silence" });
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "Stopped.");
      expect(quick.requests).toEqual([]);
      expect(quick.typed).toEqual([]);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick surfaces model errors without typing", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    const quick = makeQuickDeps();
    voiceState.next = { status: "ok", transcript: "hello" };
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      typeText: quick.typeText,
      createQuickRunner: () => async () => {
        throw new Error("model down");
      },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, { cmd: "quick" });
      emit({ type: "silence" });
      await waitFor(() => daemon.getState().phase === "error");
      expect(daemon.getState().error).toContain("model down");
      expect(quick.typed).toEqual([]);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("default config pauses risky task for confirmation", async () => {
    const { dir, paths } = makePaths();
    const { voice } = makeVoice();
    let seen = "";
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (transcript: string) => {
        seen = transcript;
        return { finalMessage: "done", steps: 1 };
      },
    });
    await daemon.start();
    try {
      const asked = await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "send an email to bob" });
      expect(asked.ok).toBe(true);
      expect(asked.message).toBe("Waiting for confirmation...");
      expect(daemon.getState().phase).toBe("confirming");
      expect(daemon.getState().confirmation?.kind).toBe("task");
      expect(seen).toBe("");
      const id = daemon.getState().confirmation!.id;
      const confirmed = await sendControlCommand(paths.controlSocket, { cmd: "confirm", id });
      expect(confirmed.ok).toBe(true);
      await waitFor(() => seen === "send an email to bob" && daemon.getState().phase === "idle" && daemon.getState().message === "done");
      expect(daemon.getState().confirmation).toBeUndefined();
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("default config runs non-risky ask immediately", async () => {
    const { dir, paths } = makePaths();
    const { voice } = makeVoice();
    let seen = "";
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (transcript: string) => {
        seen = transcript;
        return { finalMessage: "done", steps: 1 };
      },
    });
    await daemon.start();
    try {
      const asked = await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click the button" });
      expect(asked.ok).toBe(true);
      expect(asked.message).not.toBe("Waiting for confirmation...");
      await waitFor(() => seen === "click the button" && daemon.getState().phase === "idle" && daemon.getState().message === "done");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("tool calls are audited with redacted summaries", async () => {
    const { dir, paths } = makePaths();
    const { voice } = makeVoice();
    const entries: unknown[] = [];
    let seen = "";
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      appendAudit: (entry) => {
        entries.push(entry);
      },
      createRunner: () => async (transcript: string, _signal: AbortSignal, hooks: AgentHooks) => {
        seen = transcript;
        hooks.onToolCall?.({
          id: "1",
          type: "function",
          function: { name: "type_text", arguments: JSON.stringify({ text: "hunter2" }) },
        });
        return { finalMessage: "done", steps: 1 };
      },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click the button" });
      await waitFor(() => seen === "click the button" && daemon.getState().phase === "idle");
      expect(entries.length).toBe(1);
      expect(entries[0]).toMatchObject({ kind: "tool", name: "type_text", detail: "chars=7" });
      expect(typeof (entries[0] as { time?: unknown }).time).toBe("string");
      expect(JSON.stringify(entries)).not.toContain("hunter2");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stop during an in-flight quick start cancels the recording", async () => {
    const { dir, paths } = makePaths();
    const deferred = makeDeferredVoice();
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice: deferred.voice,
      sleep: async () => {},
      createQuickRunner: () => async () => "unused",
    });
    await daemon.start();
    try {
      const quickPromise = sendControlCommand(paths.controlSocket, { cmd: "quick" });
      await waitFor(() => deferred.pending() === 1 && deferred.state.starts === 1);
      const stop = await sendControlCommand(paths.controlSocket, "stop");
      expect(stop.ok).toBe(true);
      deferred.resolveNext();
      const quickResult = await quickPromise;
      expect(quickResult.ok).toBe(false);
      expect(quickResult.error).toBe("Cancelled");
      await waitFor(() => deferred.state.cancels === 1);
      expect(deferred.state.ops).toEqual(["start", "cancel"]);
      expect(daemon.getState().phase).toBe("idle");
      expect(daemon.getState().message).toBe("Stopped.");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stop during an in-flight listen start cancels the recording", async () => {
    const { dir, paths } = makePaths();
    const deferred = makeDeferredVoice();
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice: deferred.voice,
      sleep: async () => {},
    });
    await daemon.start();
    try {
      const listenPromise = sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => deferred.pending() === 1 && deferred.state.starts === 1);
      const stop = await sendControlCommand(paths.controlSocket, "stop");
      expect(stop.ok).toBe(true);
      deferred.resolveNext();
      const listenResult = await listenPromise;
      expect(listenResult.ok).toBe(false);
      expect(listenResult.error).toBe("Cancelled");
      await waitFor(() => deferred.state.cancels === 1);
      expect(deferred.state.ops).toEqual(["start", "cancel"]);
      expect(daemon.getState().phase).toBe("idle");
      expect(daemon.getState().message).toBe("Stopped.");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stale failed quick start does not clear the newer quick pending", async () => {
    const { dir, paths } = makePaths();
    const deferred = makeDeferredVoice();
    const typed: string[] = [];
    const requests: QuickRequest[] = [];
    let agentRuns = 0;
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice: deferred.voice,
      sleep: async () => {},
      typeText: async (text: string) => {
        typed.push(text);
      },
      createQuickRunner: () => async (request: QuickRequest) => {
        requests.push(request);
        return "Quick hello";
      },
      createRunner: () => async () => {
        agentRuns += 1;
        return { finalMessage: "agent ran", steps: 1 };
      },
    });
    await daemon.start();
    try {
      const first = sendControlCommand(paths.controlSocket, { cmd: "quick" });
      await waitFor(() => deferred.pending() === 1 && deferred.state.starts === 1);
      const second = sendControlCommand(paths.controlSocket, { cmd: "quick" });
      await new Promise((resolve) => setTimeout(resolve, 25));
      deferred.rejectNext("voice busy");
      await waitFor(() => deferred.state.starts === 2 && deferred.pending() === 1);
      const firstResult = await first;
      expect(firstResult.ok).toBe(false);
      deferred.resolveNext();
      const secondResult = await second;
      expect(secondResult.ok).toBe(true);
      await waitFor(() => daemon.getState().phase === "listening" && daemon.getState().message === "Dictating...");
      deferred.emit({ type: "silence" });
      await waitFor(() => typed.length === 1 && daemon.getState().phase === "idle");
      expect(typed).toEqual(["Quick hello"]);
      expect(requests.length).toBe(1);
      expect(agentRuns).toBe(0);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("listen buffers error and idle events emitted before the start response", async () => {
    const { dir, paths } = makePaths();
    const deferred = makeDeferredVoice();
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice: deferred.voice,
      sleep: async () => {},
    });
    await daemon.start();
    try {
      deferred.state.next = { status: "error", message: "capture failed" };
      const listenPromise = sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => deferred.pending() === 1 && deferred.state.starts === 1);
      deferred.emit({ type: "error", id: "dict-1", message: "capture failed" });
      deferred.emit({ type: "state", state: "idle", id: "dict-1" });
      deferred.resolveNext();
      await listenPromise;
      await waitFor(
        () => daemon.getState().phase === "error" && daemon.getState().error === "capture failed",
      );
      await waitFor(() => deferred.state.cancels === 1);
      expect(daemon.getState().message).toBeUndefined();
      expect(deferred.state.stops).toBe(1);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick buffers idle before start response and completes; buffered error surfaces", async () => {
    const { dir, paths } = makePaths();
    const typed: string[] = [];
    const deferred = makeDeferredVoice();
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice: deferred.voice,
      sleep: async () => {},
      typeText: async (text: string) => {
        typed.push(text);
      },
    });
    await daemon.start();
    try {
      const quickPromise = sendControlCommand(paths.controlSocket, { cmd: "quick" });
      await waitFor(() => deferred.pending() === 1 && deferred.state.starts === 1);
      deferred.emit({ type: "state", state: "idle", id: "dict-1" });
      deferred.resolveNext();
      expect((await quickPromise).ok).toBe(true);
      await waitFor(() => typed.length === 1 && daemon.getState().phase === "idle");
      expect(typed).toEqual(["hello"]);

      deferred.state.next = { status: "error", message: "fresh mic failed" };
      const failingQuick = sendControlCommand(paths.controlSocket, { cmd: "quick" });
      await waitFor(() => deferred.pending() === 1 && deferred.state.starts === 2);
      deferred.emit({ type: "error", id: "dict-1", message: "fresh mic failed" });
      deferred.emit({ type: "state", state: "idle", id: "dict-1" });
      deferred.resolveNext();
      await failingQuick;
      await waitFor(
        () => daemon.getState().phase === "error" && daemon.getState().error === "fresh mic failed",
      );
      expect(typed).toEqual(["hello"]);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("barge-in buffers idle/error events emitted before the start response", async () => {
    const { dir, paths } = makePaths();
    const deferred = makeDeferredVoice();
    let signal1: AbortSignal | null = null;
    let resolveTask: ((result: AgentResult) => void) | null = null;
    const daemon = createDaemon({
      config: defaultConfig(),
      paths,
      voice: deferred.voice,
      sleep: async () => {},
      createRunner: () => async (_transcript: string, signal: AbortSignal) => {
        signal1 = signal;
        return new Promise<AgentResult>((resolve) => {
          resolveTask = resolve;
        });
      },
    });
    await daemon.start();
    try {
      const listenPromise = sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => deferred.pending() === 1 && deferred.state.starts === 1);
      deferred.state.next = { status: "ok", transcript: "long task words" };
      deferred.resolveNext();
      await listenPromise;
      await waitFor(() => daemon.getState().phase === "listening");
      deferred.state.next = { status: "ok", transcript: "hello" };
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "working" && signal1 !== null);
      await waitFor(() => deferred.pending() === 1 && deferred.state.starts === 2);

      // A stop-phrase completion emitted before /dictation/start responds must
      // disarm barge-in rather than being ignored during pending start.
      deferred.emit({ type: "state", state: "idle", id: "dict-1" });
      deferred.resolveNext();
      await waitFor(() => deferred.pending() === 0);
      deferred.emit({ type: "speech-start", id: "dict-1" });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(daemon.getState().phase).toBe("working");
      expect(signal1!.aborted).toBe(false);

      // A later buffered capture error surfaces and cancels the barge start.
      deferred.state.next = { status: "error", message: "barge mic failed" };
      await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "next task" });
      await waitFor(() => deferred.pending() === 1 && deferred.state.starts === 3);
      deferred.emit({ type: "error", id: "dict-1", message: "barge mic failed" });
      deferred.emit({ type: "state", state: "idle", id: "dict-1" });
      deferred.resolveNext();
      await waitFor(
        () => daemon.getState().phase === "error" && daemon.getState().error === "barge mic failed",
      );
      expect(deferred.state.cancels).toBeGreaterThanOrEqual(1);
      resolveTask!({ finalMessage: "done", steps: 1 });
      await waitFor(() => daemon.getState().phase === "idle");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stale events from an old dictation id are ignored while a new one listens", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    voiceState.ids = ["dict-1", "dict-2"];
    const transcripts: string[] = [];
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (transcript: string) => {
        transcripts.push(transcript);
        return { finalMessage: "done", steps: 1 };
      },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "listening");
      expect(voiceState.starts).toBe(1);
      await sendControlCommand(paths.controlSocket, "stop");
      await waitFor(() => daemon.getState().phase === "idle" && voiceState.cancels >= 1);

      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "listening");
      expect(voiceState.starts).toBe(2);

      emit({ type: "state", state: "idle", id: "dict-1" });
      emit({ type: "result", id: "dict-1", transcript: "stale result" });
      emit({ type: "error", id: "dict-1", message: "stale error" });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(daemon.getState().phase).toBe("listening");
      expect(voiceState.stops).toBe(0);
      expect(transcripts).toEqual([]);

      emit({ type: "state", state: "idle", id: "dict-2" });
      await waitFor(() => transcripts.includes("hello"));
      expect(transcripts).toEqual(["hello"]);
      expect(voiceState.stops).toBe(1);
      await waitFor(() => daemon.getState().phase === "idle");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("speech-start is ignored when barge-in is not armed", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    let seenSignal: AbortSignal | null = null;
    let resolveRun: ((result: AgentResult) => void) | null = null;
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (_transcript: string, signal: AbortSignal) => {
        seenSignal = signal;
        return new Promise<AgentResult>((resolve) => {
          resolveRun = resolve;
        });
      },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click the button" });
      await waitFor(() => daemon.getState().phase === "working" && seenSignal !== null);
      emit({ type: "speech-start" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(seenSignal!.aborted).toBe(false);
      expect(daemon.getState().phase).toBe("working");
      expect(voiceState.starts).toBe(0);
      resolveRun!({ finalMessage: "done", steps: 1 });
      await waitFor(() => daemon.getState().phase === "idle");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("silence event is ignored when not listening", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    let resolveRun: ((result: AgentResult) => void) | null = null;
    const daemon = createDaemon({
      config: defaultConfig(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () =>
        async () =>
          new Promise<AgentResult>((resolve) => {
            resolveRun = resolve;
          }),
    });
    await daemon.start();
    try {
      emit({ type: "silence" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(voiceState.stops).toBe(0);
      expect(daemon.getState().phase).toBe("idle");

      await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click the button" });
      await waitFor(() => daemon.getState().phase === "working" && voiceState.starts === 1);
      emit({ type: "silence" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(voiceState.stops).toBe(0);
      expect(daemon.getState().phase).toBe("working");
      resolveRun!({ finalMessage: "done", steps: 1 });
      await waitFor(() => daemon.getState().phase === "idle");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("engine result and state idle events complete listening via stopAndTranscribe", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    const transcripts: string[] = [];
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () => async (transcript: string) => {
        transcripts.push(transcript);
        return { finalMessage: "done", steps: 1 };
      },
    });
    await daemon.start();
    try {
      voiceState.next = { status: "ok", transcript: "from idle event" };
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "listening");
      emit({ type: "state", state: "idle", id: "dict-1" });
      await waitFor(() => transcripts.includes("from idle event"));
      expect(voiceState.stops).toBe(1);

      voiceState.next = { status: "ok", transcript: "from result event" };
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "listening");
      emit({ type: "result", id: "dict-1", transcript: "from result event" });
      await waitFor(() => transcripts.includes("from result event"));
      expect(voiceState.stops).toBe(2);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("engine error event clears listening/barge and stop errors surface and cancel", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "listening");
      voiceState.next = { status: "error", message: "microphone failed" };
      emit({ type: "error", id: "dict-1", message: "microphone failed" });
      await waitFor(() => daemon.getState().phase === "error" && daemon.getState().error === "microphone failed");
      expect(voiceState.stops).toBe(1);
      expect(voiceState.cancels).toBe(1);

      voiceState.next = { status: "error", message: "stop timed out" };
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "listening");
      emit({ type: "silence" });
      await waitFor(() => daemon.getState().phase === "error" && daemon.getState().error === "stop timed out");
      expect(voiceState.cancels).toBe(2);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("error event while barge-in is armed clears barge armed and surfaces the error", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    voiceState.ids = ["dict-1", "dict-2"];
    voiceState.next = { status: "ok", transcript: "first task" };
    let resolveRun: ((result: AgentResult) => void) | null = null;
    const daemon = createDaemon({
      config: defaultConfig(),
      paths,
      voice,
      sleep: async () => {},
      createRunner: () =>
        async () =>
          new Promise<AgentResult>((resolve) => {
            resolveRun = resolve;
          }),
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "working" && voiceState.starts === 2);
      emit({ type: "error", id: "dict-2", message: "barge mic failed" });
      await waitFor(() => daemon.getState().phase === "error" && daemon.getState().error === "barge mic failed");
      expect(voiceState.cancels).toBe(1);
      resolveRun!({ finalMessage: "done", steps: 1 });
      await waitFor(() => daemon.getState().phase === "idle");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("subscribe is active from start and unsubscribed on close", async () => {
    const { dir, paths } = makePaths();
    const fixture = makeVoice();
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice: fixture.voice,
      sleep: async () => {},
    });
    expect(fixture.subscribeCount()).toBe(0);
    await daemon.start();
    expect(fixture.subscribeCount()).toBe(1);
    await daemon.close();
    expect(fixture.unsubscribeCount()).toBe(1);
    rmSync(dir, { recursive: true, force: true });
  });

  test("daemon start continues when voice subscribe throws", async () => {
    const { dir, paths } = makePaths();
    const { voice: base } = makeVoice();
    const voice: VoiceLike = {
      ...base,
      subscribe: () => {
        throw new Error("subscribe failed");
      },
    };
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
    });
    const originalError = console.error;
    const errors: unknown[] = [];
    console.error = (...args: unknown[]) => {
      errors.push(args);
    };
    try {
      await daemon.start();
      const status = await sendControlCommand(paths.controlSocket, "status");
      expect(status.ok).toBe(true);
      expect(errors.length).toBeGreaterThan(0);
    } finally {
      console.error = originalError;
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stale barge-in start failure does not disarm the newer task", async () => {
    const { dir, paths } = makePaths();
    const deferred = makeDeferredVoice();
    let resolveTask2: ((result: AgentResult) => void) | null = null;
    const transcripts: string[] = [];
    const daemon = createDaemon({
      config: defaultConfig(),
      paths,
      voice: deferred.voice,
      sleep: async () => {},
      createRunner: () => async (transcript: string, signal: AbortSignal) => {
        transcripts.push(transcript);
        if (transcript === "hello") {
          return new Promise<AgentResult>((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              const error = new Error("Aborted");
              error.name = "AbortError";
              reject(error);
            });
          });
        }
        return new Promise<AgentResult>((resolve) => {
          resolveTask2 = resolve;
        });
      },
    });
    await daemon.start();
    try {
      const listenPromise = sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => deferred.pending() === 1 && deferred.state.starts === 1);
      deferred.resolveNext();
      expect((await listenPromise).ok).toBe(true);
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => transcripts.includes("hello"));
      await waitFor(() => deferred.state.starts === 2 && deferred.pending() === 1);
      const ask = await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click the button" });
      expect(ask.ok).toBe(true);
      await waitFor(() => transcripts.includes("click the button"));
      deferred.rejectNext("barge start failed");
      await waitFor(() => deferred.state.starts === 3 && deferred.pending() === 1);
      deferred.resolveNext();
      await waitFor(() => deferred.pending() === 0);
      resolveTask2!({ finalMessage: "done two", steps: 1 });
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "done two");
      await waitFor(() => deferred.state.ops[deferred.state.ops.length - 1] === "cancel");
      expect(deferred.state.ops.filter((op) => op === "cancel").length).toBeGreaterThanOrEqual(2);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick dictate types engine transcript without provider token or provider call", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    const typed: string[] = [];
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("unexpected provider fetch");
    }) as unknown as typeof fetch;
    const daemon = createDaemon({
      config: offlineQuickConfig(),
      env: { HOME: "/home/test" },
      paths,
      voice,
      sleep: async () => {},
      typeText: async (text: string) => {
        typed.push(text);
      },
    });
    try {
      await daemon.start();
      voiceState.next = { status: "ok", transcript: "  Hello, world.  " };
      const res = await sendControlCommand(paths.controlSocket, { cmd: "quick" });
      expect(res.ok).toBe(true);
      expect(voiceState.startsWith[0]).toMatchObject({ raw: false, print: false });
      emit({ type: "silence" });
      await waitFor(() => typed.length === 1 && daemon.getState().phase === "idle");
      expect(typed).toEqual(["Hello, world."]);
      expect(daemon.getState().message).toBe("Typed.");
      expect(daemon.getState().error).toBeUndefined();
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick raw sends raw:true and types the raw engine transcript", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    const typed: string[] = [];
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("unexpected provider fetch");
    }) as unknown as typeof fetch;
    const daemon = createDaemon({
      config: offlineQuickConfig(),
      env: { HOME: "/home/test" },
      paths,
      voice,
      sleep: async () => {},
      typeText: async (text: string) => {
        typed.push(text);
      },
    });
    try {
      await daemon.start();
      voiceState.next = { status: "ok", transcript: "  raw  words  " };
      const res = await sendControlCommand(paths.controlSocket, { cmd: "quick", raw: true });
      expect(res.ok).toBe(true);
      expect(voiceState.startsWith[0]).toMatchObject({ raw: true, print: false });
      emit({ type: "silence" });
      await waitFor(() => typed.length === 1 && daemon.getState().phase === "idle");
      expect(typed).toEqual(["raw  words"]);
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick rewrite reads selection, sends print, and calls provider rewrite", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    const typed: string[] = [];
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      const payload = {
        choices: [
          {
            finish_reason: "stop",
            message: { role: "assistant", content: "  Shorter text.  " },
          },
        ],
      };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const config: Config = {
      ...noBarge(),
      provider: "openai",
      model: "gpt-test",
      apiBaseUrl: "http://127.0.0.1:1/v1",
      apiKeyEnv: "OPENAI_API_KEY",
    };
    const daemon = createDaemon({
      config,
      env: { HOME: "/home/test", OPENAI_API_KEY: "test-key" },
      paths,
      voice,
      sleep: async () => {},
      readSelection: async () => "Original long text",
      typeText: async (text: string) => {
        typed.push(text);
      },
    });
    try {
      await daemon.start();
      voiceState.next = { status: "ok", transcript: "make it shorter" };
      const res = await sendControlCommand(paths.controlSocket, { cmd: "quick", mode: "rewrite" });
      expect(res.ok).toBe(true);
      expect(voiceState.startsWith[0]).toMatchObject({ raw: false, print: true });
      emit({ type: "silence" });
      await waitFor(() => typed.length === 1 && daemon.getState().phase === "idle");
      expect(typed).toEqual(["Shorter text."]);
      expect(daemon.getState().message).toBe("Replaced.");
      expect(calls.length).toBe(1);
      expect(calls[0].url).toBe("http://127.0.0.1:1/v1/chat/completions");
      const headers = calls[0].init.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer test-key");
      const body = JSON.parse(String(calls[0].init.body)) as {
        model?: string;
        max_tokens?: number;
        tools?: unknown[];
        messages?: Array<{ role?: string; content?: string }>;
      };
      expect(body.model).toBe("gpt-test");
      expect(body.max_tokens).toBe(2048);
      expect(body.tools).toEqual([]);
      expect(body.messages?.[1]?.content).toContain("Original long text");
      expect(body.messages?.[1]?.content).toContain("make it shorter");
    } finally {
      globalThis.fetch = originalFetch;
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("voice service unavailable fails listen and quick with a clear error and no provider fallback", async () => {
    const { dir, paths } = makePaths();
    const { voice: base } = makeVoice();
    const voice: VoiceLike = {
      ...base,
      start: async () => {
        throw new VoiceUnavailableError(
          "Omarchy Dive voice service is not running. Start it with: systemctl --user start omarchy-dive-voice.service",
        );
      },
    };
    const typed: string[] = [];
    let runnerRuns = 0;
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("unexpected provider fetch");
    }) as unknown as typeof fetch;
    const daemon = createDaemon({
      config: offlineQuickConfig(),
      env: { HOME: "/home/test" },
      paths,
      voice,
      sleep: async () => {},
      typeText: async (text: string) => {
        typed.push(text);
      },
      createRunner: () => async () => {
        runnerRuns += 1;
        return { finalMessage: "unexpected", steps: 1 };
      },
    });
    try {
      await daemon.start();
      const listen = await sendControlCommand(paths.controlSocket, "listen");
      expect(listen.ok).toBe(false);
      expect(daemon.getState().phase).toBe("error");
      expect(daemon.getState().error).toContain("omarchy-dive-voice.service");

      const quick = await sendControlCommand(paths.controlSocket, { cmd: "quick" });
      expect(quick.ok).toBe(false);
      expect(daemon.getState().phase).toBe("error");
      expect(daemon.getState().error).toContain("omarchy-dive-voice.service");
      expect(typed).toEqual([]);
      expect(runnerRuns).toBe(0);
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick dictate fails open and types the engine transcript when cleanup model is missing", async () => {
    const { dir, paths } = makePaths();
    const { voice, state: voiceState, emit } = makeVoice();
    const typed: string[] = [];
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("unexpected provider fetch");
    }) as unknown as typeof fetch;
    const daemon = createDaemon({
      config: offlineQuickConfig(),
      env: { HOME: "/home/test" },
      paths,
      voice,
      sleep: async () => {},
      typeText: async (text: string) => {
        typed.push(text);
      },
    });
    try {
      await daemon.start();
      voiceState.next = {
        status: "ok",
        transcript: "um, hello world",
        processing: { cleanup: { fallback: "not_installed" } },
      };
      const res = await sendControlCommand(paths.controlSocket, { cmd: "quick" });
      expect(res.ok).toBe(true);
      emit({ type: "silence" });
      await waitFor(() => typed.length === 1 && daemon.getState().phase === "idle");
      expect(typed).toEqual(["um, hello world"]);
      expect(daemon.getState().message).toBe("Typed.");
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("daemon starts and closes an injected rewrite callback with config and discovery options", async () => {
    const { dir, paths } = makePaths();
    const { voice } = makeVoice();
    let seen: StartRewriteCallbackOptions | null = null;
    let closes = 0;
    const callback: RewriteCallback = {
      url: "http://127.0.0.1:9",
      token: "tok",
      handle: async () => new Response(JSON.stringify({ text: "ok" })),
      close: async () => {
        closes += 1;
      },
    };
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
      createRewriteCallback: async (options) => {
        seen = options;
        return callback;
      },
    });
    await daemon.start();
    try {
      expect(seen).not.toBeNull();
      expect(seen!.discoveryPath).toBe(paths.rewriteDiscovery);
      expect(typeof seen!.config).toBe("function");
      expect(seen!.config().provider).toBe("opencode");
      expect(seen!.env).toBeDefined();
      expect(closes).toBe(0);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
    expect(closes).toBe(1);
  });

  test("daemon tests disabled rewrite callback do not create rewrite discovery", async () => {
    const { dir, paths } = makePaths();
    const { voice } = makeVoice();
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice,
      sleep: async () => {},
    });
    await daemon.start();
    try {
      expect(existsSync(paths.rewriteDiscovery)).toBe(false);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("daemon production default creates and removes rewrite discovery file", async () => {
    const { dir, paths } = makePaths();
    const { voice } = makeVoice();
    const daemon = new DiveDaemon({
      config: noBarge(),
      env: { HOME: "/home/test" },
      paths,
      voice,
      sleep: async () => {},
      getContext: async () => ({}),
    });
    let existsAfterClose = true;
    await daemon.start();
    try {
      expect(existsSync(paths.rewriteDiscovery)).toBe(true);
      expect(statSync(paths.rewriteDiscovery).mode & 0o777).toBe(0o600);
      const parsed = JSON.parse(readFileSync(paths.rewriteDiscovery, "utf8")) as {
        url?: string;
        token?: string;
      };
      expect(parsed.url?.startsWith("http://127.0.0.1:")).toBe(true);
      expect(typeof parsed.token).toBe("string");
      expect((parsed.token ?? "").length).toBeGreaterThan(0);
    } finally {
      await daemon.close();
      existsAfterClose = existsSync(paths.rewriteDiscovery);
      rmSync(dir, { recursive: true, force: true });
    }
    expect(existsAfterClose).toBe(false);
  });

  test("close during an in-flight listen start cancels the recording", async () => {
    const { dir, paths } = makePaths();
    const deferred = makeDeferredVoice();
    const daemon = createDaemon({
      config: noBarge(),
      paths,
      voice: deferred.voice,
      sleep: async () => {},
    });
    await daemon.start();
    try {
      const listenPromise = sendControlCommand(paths.controlSocket, "listen").catch(() => null);
      await waitFor(() => deferred.pending() === 1 && deferred.state.starts === 1);
      const closePromise = daemon.close();
      deferred.resolveNext();
      await closePromise;
      await listenPromise;
      expect(deferred.state.ops).toEqual(["start", "cancel"]);
      expect(deferred.state.cancels).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("notifyPlugin receives state changes", async () => {
  const { dir, paths } = makePaths();
  const { voice } = makeVoice();
  const seen: string[] = [];
  const daemon = createDaemon({
    config: noBarge(),
    paths,
    voice,
    sleep: async () => {},
    notifyPlugin: (state) => seen.push(state.phase),
    createRunner: () => async () => ({ finalMessage: "ok", steps: 1 }),
  });
  await daemon.start();
  try {
    await sendControlCommand(paths.controlSocket, "listen");
    expect(seen).toContain("listening");
  } finally {
    await daemon.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reloads config before starting a task after provider use", async () => {
  const { dir, paths } = makePaths();
  const { voice } = makeVoice();
  writeFileSync(paths.configPath, JSON.stringify({ provider: "anthropic", model: "claude-test" }));
  let seenConfig: Config | null = null;
  const daemon = createDaemon({
    config: noBarge(),
    paths,
    voice,
    sleep: async () => {},
    createRunner: (config) => async () => {
      seenConfig = config;
      return { finalMessage: "ok", steps: 1 };
    },
  });
  await daemon.start();
  try {
    await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "hello" });
    await waitFor(() => daemon.getState().phase === "idle" && seenConfig !== null);
    expect(seenConfig?.provider).toBe("anthropic");
    expect(seenConfig?.model).toBe("claude-test");
  } finally {
    await daemon.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
