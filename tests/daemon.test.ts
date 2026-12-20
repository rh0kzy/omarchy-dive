import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig, type Config } from "../src/config";
import { DiveDaemon, formatTiming, type QuickRequest } from "../src/daemon";
import type { AgentHooks, AgentResult } from "../src/agent";
import type { HexStopResult } from "../src/hex";
import { readState, sendControlCommand } from "../src/state";

function makePaths() {
  const dir = mkdtempSync(join(tmpdir(), "opendive-daemon-"));
  return {
    dir,
    paths: {
      configDir: dir,
      configPath: join(dir, "config.json"),
      runtimeDir: join(dir, "run"),
      statePath: join(dir, "run", "state.json"),
      controlSocket: join(dir, "run", "control.sock"),
      stateDir: join(dir, "state"),
      auditPath: join(dir, "state", "audit.jsonl"),
    },
  };
}

function makeHex() {
  const state = { starts: 0, stops: 0, cancels: 0, ops: [] as string[], next: { status: "ok", transcript: "hello" } as HexStopResult, failStart: false };
  return {
    state,
    hex: {
      start: async () => {
        state.starts += 1;
        state.ops.push("start");
        if (state.failStart) throw new Error("hex broke");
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
    },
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

function makeDeferredHex() {
  const state = { starts: 0, stops: 0, cancels: 0, ops: [] as string[] };
  const gates: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  return {
    state,
    pending: () => gates.length,
    resolveNext: () => {
      const gate = gates.shift();
      if (!gate) throw new Error("no pending start");
      gate.resolve();
    },
    rejectNext: (message: string) => {
      const gate = gates.shift();
      if (!gate) throw new Error("no pending start");
      gate.reject(new Error(message));
    },
    hex: {
      start: () => {
        state.starts += 1;
        state.ops.push("start");
        return new Promise<void>((resolve, reject) => {
          gates.push({ resolve, reject });
        });
      },
      stopAndTranscribe: async () => {
        state.stops += 1;
        state.ops.push("stop");
        return { status: "ok" as const, transcript: "hello" };
      },
      cancel: async () => {
        state.cancels += 1;
        state.ops.push("cancel");
      },
    },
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

function makeControlledWatcher() {
  let silence: (() => void) | null = null;
  let speech: (() => void) | null = null;
  let stops = 0;
  let created = 0;
  return {
    create: () => {
      created += 1;
      return {
        start: (onSilence: () => void, onSpeechStart?: () => void) => {
          silence = onSilence;
          speech = onSpeechStart ?? null;
        },
        stop: () => {
          stops += 1;
          silence = null;
          speech = null;
        },
      };
    },
    speech: () => speech?.(),
    silence: () => silence?.(),
    hasSpeech: () => speech !== null,
    stops: () => stops,
    created: () => created,
  };
}


describe("DiveDaemon", () => {
  test("listen -> transcript -> runner -> finish updates state and state file", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    let runTranscript = "";
    let resolveRun: ((result: AgentResult) => void) | null = null;
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex,
      sleep: async () => {},
      createRunner: () => {
        return async (transcript: string, signal: AbortSignal, hooks: AgentHooks) => {
          runTranscript = transcript;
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

      const listen = await sendControlCommand(paths.controlSocket, "listen");
      expect(listen.ok).toBe(true);
      expect(hexState.starts).toBe(1);
      expect(daemon.getState().phase).toBe("listening");

      const stopListen = await sendControlCommand(paths.controlSocket, "listen");
      expect(stopListen.ok).toBe(true);
      await waitFor(() => runTranscript === "hello" && daemon.getState().phase === "working");
      expect(hexState.stops).toBe(1);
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
    const { hex } = makeHex();
    let seenSignal: AbortSignal | null = null;
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex,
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
    const { hex, state: hexState } = makeHex();
    hexState.next = { status: "no-speech" };
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex,
      sleep: async () => {},
      createRunner: () => async () => ({ finalMessage: "unexpected", steps: 1 }),
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, "listen");
      await sendControlCommand(paths.controlSocket, "listen");
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "No speech detected.");
      hexState.failStart = true;
      const failed = await sendControlCommand(paths.controlSocket, "listen");
      expect(failed.ok).toBe(false);
      expect(daemon.getState().phase).toBe("error");
      expect(daemon.getState().error).toContain("hex broke");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ask validates and starts a task", async () => {
    const { dir, paths } = makePaths();
    const { hex } = makeHex();
    let seen = "";
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex,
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

  test("records capture monitor info in state from capture hooks", async () => {
    const { dir, paths } = makePaths();
    const { hex } = makeHex();
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex,
      sleep: async () => {},
      createRunner: () => async (_transcript, _signal, hooks: AgentHooks) => {
        hooks.onCapture?.({
          dataUrl: "data:image/jpeg;base64,AAAA",
          mime: "image/jpeg",
          width: 2560,
          height: 1440,
          bytes: 3,
          monitor: { name: "HDMI-A-1", width: 2560, height: 1440, scale: 1, x: -2560, y: 0, focused: false },
        });
        return { finalMessage: "done", steps: 1 };
      },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click the button" });
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "done");
      expect(daemon.getState().captureMonitor).toEqual({ name: "HDMI-A-1", x: -2560, y: 0, scale: 1 });
      expect(readState(paths.statePath)?.captureMonitor).toEqual({ name: "HDMI-A-1", x: -2560, y: 0, scale: 1 });
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("listen while working interrupts the task and starts dictation", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    let signal1: AbortSignal | null = null;
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex,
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
      await waitFor(() => hexState.starts === 2 && daemon.getState().phase === "listening");
      expect(signal1!.aborted).toBe(true);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("risky ask waits for confirmation, confirm starts it and deny cancels it", async () => {
    const { dir, paths } = makePaths();
    const { hex } = makeHex();
    let seen = "";
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: { ...noBarge(), safety: { ...noBarge().safety, requireConfirmation: true } },
      paths,
      hex,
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
    const { hex } = makeHex();
    const approvals: boolean[] = [];
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: { ...noBarge(), safety: { ...noBarge().safety, requireConfirmation: true } },
      paths,
      hex,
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
    const { hex } = makeHex();
    let runs = 0;
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: { ...noBarge(), safety: { ...noBarge().safety, requireConfirmation: true } },
      paths,
      hex,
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
    const offHex = makeHex();
    let offRun = "";
    const offDaemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: { ...noBarge(), safety: { requireConfirmation: false, riskyKeywords: noBarge().safety.riskyKeywords } },
      paths: offPaths.paths,
      hex: offHex.hex,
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
    const { hex } = makeHex();
    let seen = "";
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: { ...noBarge(), safety: { ...noBarge().safety, requireConfirmation: false } },
      paths,
      hex,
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

  test("voice silence auto-stop transcribes and starts task; manual toggle stops watcher", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    hexState.next = { status: "ok", transcript: "open the calculator" };
    const watchers: Array<{ starts: number; stops: number; onSilence: (() => void) | null }> = [];
    const createMicWatcher = () => {
      const w = { starts: 0, stops: 0, onSilence: null as (() => void) | null };
      watchers.push(w);
      return {
        start: (cb: () => void) => {
          w.starts += 1;
          w.onSilence = cb;
        },
        stop: () => {
          w.stops += 1;
        },
      };
    };
    let seen = "";
    const daemon = new DiveDaemon({
      config: noBarge(),
      paths,
      hex,
      createMicWatcher,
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
      expect(watchers.length).toBe(1);
      expect(watchers[0].starts).toBe(1);
      expect(daemon.getState().phase).toBe("listening");
      expect(watchers[0].onSilence).toBeTruthy();

      watchers[0].onSilence!();
      await waitFor(
        () => seen === "open the calculator" && daemon.getState().phase === "idle" && daemon.getState().message === "did open the calculator",
      );
      expect(hexState.stops).toBe(1);

      hexState.stops = 0;
      hexState.next = { status: "ok", transcript: "click the button" };
      seen = "";
      await sendControlCommand(paths.controlSocket, "listen");
      expect(watchers.length).toBe(2);
      expect(daemon.getState().phase).toBe("listening");
      const toggle = await sendControlCommand(paths.controlSocket, "listen");
      expect(toggle.message).toBe("Transcribing...");
      expect(watchers[1].stops).toBe(1);
      await waitFor(() => seen === "click the button" && daemon.getState().phase === "idle");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("barge-in arms Hex and mic while a task runs and cancels on completion", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    const mic = makeControlledWatcher();
    let resolveRun: ((result: AgentResult) => void) | null = null;
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: defaultConfig(),
      paths,
      hex,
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
      await waitFor(() => daemon.getState().phase === "working" && hexState.starts === 2 && mic.created() >= 2);
      resolveRun!({ finalMessage: "All done", steps: 1 });
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "All done");
      await waitFor(() => hexState.cancels === 1);
      expect(hexState.cancels).toBe(1);
      expect(mic.stops()).toBeGreaterThanOrEqual(2);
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
      const { hex, state: hexState } = makeHex();
      let resolveRun: ((result: AgentResult) => void) | null = null;
      const daemon = new DiveDaemon({
        createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
        config,
        paths,
        hex,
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
        expect(hexState.starts).toBe(1);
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
    const { hex, state: hexState } = makeHex();
    hexState.next = { status: "ok", transcript: "first task" };
    const mic = makeControlledWatcher();
    const transcripts: string[] = [];
    let signal1: AbortSignal | null = null;
    let resolveSecond: ((result: AgentResult) => void) | null = null;
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: defaultConfig(),
      paths,
      hex,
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
      await waitFor(() => daemon.getState().phase === "working" && hexState.starts === 2 && mic.hasSpeech());
      mic.speech();
      expect(signal1!.aborted).toBe(true);
      expect(daemon.getState().phase).toBe("listening");
      expect(daemon.getState().message).toBe("Listening...");
      expect(hexState.stops).toBe(1);
      hexState.next = { status: "ok", transcript: "second task" };
      mic.silence();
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
    const { hex, state: hexState } = makeHex();
    hexState.next = { status: "ok", transcript: "first task" };
    const mic = makeControlledWatcher();
    let resolveFirst: ((result: AgentResult) => void) | null = null;
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: defaultConfig(),
      paths,
      hex,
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
      await waitFor(() => daemon.getState().phase === "working" && hexState.starts === 2 && mic.hasSpeech());
      mic.speech();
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
    const { hex, state: hexState } = makeHex();
    hexState.next = { status: "ok", transcript: "first task" };
    const mic = makeControlledWatcher();
    let runs = 0;
    let signal1: AbortSignal | null = null;
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: defaultConfig(),
      paths,
      hex,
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
      await waitFor(() => daemon.getState().phase === "working" && hexState.starts === 2 && mic.hasSpeech());
      mic.speech();
      hexState.next = { status: "ok", transcript: "Stop it." };
      mic.silence();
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
    const { hex, state: hexState } = makeHex();
    hexState.next = { status: "ok", transcript: "cancel that" };
    let runs = 0;
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex,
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
  test("stop while a task is armed cancels Hex and stops the watcher", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    hexState.next = { status: "ok", transcript: "first task" };
    const mic = makeControlledWatcher();
    let signal1: AbortSignal | null = null;
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: defaultConfig(),
      paths,
      hex,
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
      await waitFor(() => daemon.getState().phase === "working" && hexState.starts === 2 && mic.hasSpeech());
      await sendControlCommand(paths.controlSocket, "stop");
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "Stopped.");
      await waitFor(() => hexState.ops.includes("cancel"));
      expect(signal1!.aborted).toBe(true);
      expect(hexState.ops.lastIndexOf("start")).toBeLessThan(hexState.ops.lastIndexOf("cancel"));
      expect(mic.stops()).toBeGreaterThanOrEqual(1);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("listen while working and armed cancels armed Hex before starting fresh dictation", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    hexState.next = { status: "ok", transcript: "first task" };
    const mic = makeControlledWatcher();
    let signal1: AbortSignal | null = null;
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: defaultConfig(),
      paths,
      hex,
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
      await waitFor(() => daemon.getState().phase === "working" && hexState.starts === 2 && mic.hasSpeech());
      const listen = await sendControlCommand(paths.controlSocket, "listen");
      expect(listen.ok).toBe(true);
      await waitFor(() => daemon.getState().phase === "listening" && hexState.starts === 3);
      expect(hexState.ops.slice(-2)).toEqual(["cancel", "start"]);
      expect(signal1!.aborted).toBe(true);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ask while armed cancels the armed recording before starting the new task", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    hexState.next = { status: "ok", transcript: "first task" };
    const mic = makeControlledWatcher();
    let seen = "";
    let signal1: AbortSignal | null = null;
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: defaultConfig(),
      paths,
      hex,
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
      await waitFor(() => daemon.getState().phase === "working" && hexState.starts === 2 && mic.hasSpeech());
      await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click it" });
      await waitFor(() => seen === "click it");
      await waitFor(() => hexState.cancels >= 1);
      expect(signal1!.aborted).toBe(true);
      const armedStart = hexState.ops.indexOf("start", hexState.ops.indexOf("start") + 1);
      expect(hexState.ops.indexOf("cancel")).toBeGreaterThan(armedStart);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("quick dictate cleans up and types text without running the agent", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    const mic = makeControlledWatcher();
    const quick = makeQuickDeps();
    let agentRuns = 0;
    hexState.next = { status: "ok", transcript: "hello world" };
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: noBarge(),
      paths,
      hex,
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
      expect(hexState.starts).toBe(1);
      mic.silence();
      await waitFor(() => quick.typed.length === 1 && daemon.getState().phase === "idle");
      expect(quick.typed).toEqual(["Hello world."]);
      expect(quick.requests.length).toBe(1);
      expect(quick.requests[0]).toMatchObject({ mode: "dictate", transcript: "hello world", cleanup: true, sourceText: "" });
      expect(daemon.getState().message).toBe("Typed.");
      expect(agentRuns).toBe(0);
      expect(hexState.ops).toEqual(["start", "stop"]);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick raw skips cleanup", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    const mic = makeControlledWatcher();
    const quick = makeQuickDeps();
    hexState.next = { status: "ok", transcript: "hello world" };
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: noBarge(),
      paths,
      hex,
      sleep: async () => {},
      typeText: quick.typeText,
      createQuickRunner: quick.createQuickRunner,
    });
    await daemon.start();
    try {
      const res = await sendControlCommand(paths.controlSocket, { cmd: "quick", raw: true });
      expect(res.ok).toBe(true);
      mic.silence();
      await waitFor(() => quick.typed.length === 1 && daemon.getState().phase === "idle");
      expect(quick.requests[0]).toMatchObject({ mode: "dictate", cleanup: false, transcript: "hello world" });
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick rewrite reads selection, records instruction and types rewritten text", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    const mic = makeControlledWatcher();
    const quick = makeQuickDeps();
    hexState.next = { status: "ok", transcript: "make it shorter" };
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: noBarge(),
      paths,
      hex,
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
      mic.silence();
      await waitFor(() => quick.typed.length === 1 && daemon.getState().phase === "idle");
      expect(quick.typed).toEqual(["Rewritten."]);
      expect(quick.requests[0]).toMatchObject({
        mode: "rewrite",
        transcript: "make it shorter",
        sourceText: "original text",
        cleanup: true,
      });
      expect(daemon.getState().message).toBe("Replaced.");
      expect(hexState.ops).toEqual(["start", "stop"]);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("quick rewrite without selected text fails before opening the mic", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    const quick = makeQuickDeps();
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex,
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
      expect(hexState.starts).toBe(0);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stop cancels quick write before typing", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    const mic = makeControlledWatcher();
    const quick = makeQuickDeps();
    let quickSignal: AbortSignal | null = null;
    hexState.next = { status: "ok", transcript: "hello" };
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: noBarge(),
      paths,
      hex,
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
      mic.silence();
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
    const { hex, state: hexState } = makeHex();
    const mic = makeControlledWatcher();
    const quick = makeQuickDeps();
    hexState.next = { status: "ok", transcript: "cancel" };
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: noBarge(),
      paths,
      hex,
      sleep: async () => {},
      typeText: quick.typeText,
      createQuickRunner: quick.createQuickRunner,
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, { cmd: "quick" });
      mic.silence();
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
    const { hex, state: hexState } = makeHex();
    const mic = makeControlledWatcher();
    const quick = makeQuickDeps();
    hexState.next = { status: "ok", transcript: "hello" };
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: noBarge(),
      paths,
      hex,
      sleep: async () => {},
      typeText: quick.typeText,
      createQuickRunner: () => async () => {
        throw new Error("model down");
      },
    });
    await daemon.start();
    try {
      await sendControlCommand(paths.controlSocket, { cmd: "quick" });
      mic.silence();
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
    const { hex } = makeHex();
    let seen = "";
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex,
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
    const { hex } = makeHex();
    let seen = "";
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex,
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
    const { hex } = makeHex();
    const entries: unknown[] = [];
    let seen = "";
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex,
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
    const deferred = makeDeferredHex();
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex: deferred.hex,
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
    const deferred = makeDeferredHex();
    let watchers = 0;
    const daemon = new DiveDaemon({
      createMicWatcher: () => {
        watchers += 1;
        return { start: () => {}, stop: () => {} };
      },
      config: noBarge(),
      paths,
      hex: deferred.hex,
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
      expect(watchers).toBe(0);
      expect(daemon.getState().phase).toBe("idle");
      expect(daemon.getState().message).toBe("Stopped.");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stale failed quick start does not clear the newer quick pending", async () => {
    const { dir, paths } = makePaths();
    const deferred = makeDeferredHex();
    const mic = makeControlledWatcher();
    const typed: string[] = [];
    const requests: QuickRequest[] = [];
    let agentRuns = 0;
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: noBarge(),
      paths,
      hex: deferred.hex,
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
      deferred.rejectNext("hex busy");
      await waitFor(() => deferred.state.starts === 2 && deferred.pending() === 1);
      const firstResult = await first;
      expect(firstResult.ok).toBe(false);
      deferred.resolveNext();
      const secondResult = await second;
      expect(secondResult.ok).toBe(true);
      await waitFor(() => daemon.getState().phase === "listening" && daemon.getState().message === "Dictating...");
      mic.silence();
      await waitFor(() => typed.length === 1 && daemon.getState().phase === "idle");
      expect(typed).toEqual(["Quick hello"]);
      expect(requests.length).toBe(1);
      expect(agentRuns).toBe(0);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("barge-in cancels armed Hex when creating the mic watcher fails", async () => {
    const { dir, paths } = makePaths();
    const deferred = makeDeferredHex();
    let resolveRun: ((result: AgentResult) => void) | null = null;
    const daemon = new DiveDaemon({
      createMicWatcher: () => {
        throw new Error("no mic");
      },
      config: defaultConfig(),
      paths,
      hex: deferred.hex,
      sleep: async () => {},
      createRunner: () => async () =>
        new Promise<AgentResult>((resolve) => {
          resolveRun = resolve;
        }),
    });
    await daemon.start();
    try {
      const ask = await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "click the button" });
      expect(ask.ok).toBe(true);
      await waitFor(() => deferred.pending() === 1 && deferred.state.starts === 1);
      deferred.resolveNext();
      await waitFor(() => deferred.state.cancels >= 1);
      expect(deferred.state.ops).toEqual(["start", "cancel"]);
      resolveRun!({ finalMessage: "done", steps: 1 });
      await waitFor(() => daemon.getState().phase === "idle");
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stale barge-in start failure does not disarm the newer task", async () => {
    const { dir, paths } = makePaths();
    const deferred = makeDeferredHex();
    const mic = makeControlledWatcher();
    let resolveTask2: ((result: AgentResult) => void) | null = null;
    const transcripts: string[] = [];
    const daemon = new DiveDaemon({
      createMicWatcher: () => mic.create(),
      config: defaultConfig(),
      paths,
      hex: deferred.hex,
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
      await waitFor(() => mic.hasSpeech());
      resolveTask2!({ finalMessage: "done two", steps: 1 });
      await waitFor(() => daemon.getState().phase === "idle" && daemon.getState().message === "done two");
      await waitFor(() => deferred.state.ops[deferred.state.ops.length - 1] === "cancel");
      expect(deferred.state.ops.filter((op) => op === "cancel").length).toBeGreaterThanOrEqual(2);
    } finally {
      await daemon.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("close during an in-flight listen start cancels the recording", async () => {
    const { dir, paths } = makePaths();
    const deferred = makeDeferredHex();
    const daemon = new DiveDaemon({
      createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
      config: noBarge(),
      paths,
      hex: deferred.hex,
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
  const { hex } = makeHex();
  const seen: string[] = [];
  const daemon = new DiveDaemon({
    config: noBarge(),
    paths,
    hex,
    sleep: async () => {},
    createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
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

test("does not hide the HUD around screenshot capture hooks", async () => {
  const { dir, paths } = makePaths();
  const { hex } = makeHex();
  let seenHide: boolean | undefined;
  let sleepCalls = 0;
  let ran = false;
  const daemon = new DiveDaemon({
    config: noBarge(),
    paths,
    hex,
    sleep: async () => {
      sleepCalls += 1;
    },
    createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
    createRunner: () => async (_transcript: string, _signal: AbortSignal, hooks: AgentHooks) => {
      await hooks.onBeforeCapture?.();
      seenHide = daemon.getState().hideHud;
      await hooks.onAfterCapture?.();
      ran = true;
      return { finalMessage: "ok", steps: 1 };
    },
  });
  await daemon.start();
  try {
    await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "hello" });
    await waitFor(() => ran && daemon.getState().phase === "idle");
    expect(seenHide).toBe(false);
    expect(sleepCalls).toBe(0);
  } finally {
    await daemon.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reloads config before starting a task after provider use", async () => {
  const { dir, paths } = makePaths();
  const { hex } = makeHex();
  writeFileSync(paths.configPath, JSON.stringify({ provider: "anthropic", model: "claude-test" }));
  let seenConfig: Config | null = null;
  const daemon = new DiveDaemon({
    config: noBarge(),
    paths,
    hex,
    sleep: async () => {},
    createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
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

test("formatTiming renders rounded compact phase timings", () => {
  const line = formatTiming({
    steps: 3,
    captureMs: 12.6,
    settleMs: 4.2,
    modelMs: 2100.4,
    toolsMs: 35.5,
    totalMs: 2200.9,
  });
  expect(line).toBe("omarchy-dive timings: steps=3 total=2201ms model=2100ms capture=13ms settle=4ms tools=36ms");
});

test("logs a compact timing line from the task runner", async () => {
  const { dir, paths } = makePaths();
  const { hex } = makeHex();
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    lines.push(args.map((value) => String(value)).join(" "));
  };
  const daemon = new DiveDaemon({
    config: noBarge(),
    paths,
    hex,
    sleep: async () => {},
    createMicWatcher: () => ({ start: () => {}, stop: () => {} }),
    createRunner: () => async (_transcript, _signal, hooks) => {
      hooks.onTiming?.({
        steps: 2,
        captureMs: 5,
        settleMs: 10,
        modelMs: 20,
        toolsMs: 3,
        totalMs: 40,
      });
      return { finalMessage: "ok", steps: 2 };
    },
  });
  try {
    await daemon.start();
    await sendControlCommand(paths.controlSocket, { cmd: "ask", text: "hello" });
    await waitFor(() => daemon.getState().phase === "idle");
    expect(lines).toContain("omarchy-dive timings: steps=2 total=40ms model=20ms capture=5ms settle=10ms tools=3ms");
  } finally {
    console.error = original;
    await daemon.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
