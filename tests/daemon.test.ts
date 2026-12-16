import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../src/config";
import { OpenDiveDaemon } from "../src/daemon";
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
    },
  };
}

function makeHex() {
  const state = { starts: 0, stops: 0, cancels: 0, next: { status: "ok", transcript: "hello" } as HexStopResult, failStart: false };
  return {
    state,
    hex: {
      start: async () => {
        state.starts += 1;
        if (state.failStart) throw new Error("hex broke");
      },
      stopAndTranscribe: async () => {
        state.stops += 1;
        return state.next;
      },
      cancel: async () => {
        state.cancels += 1;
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

describe("OpenDiveDaemon", () => {
  test("listen -> transcript -> runner -> finish updates state and state file", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    let runTranscript = "";
    let resolveRun: ((result: AgentResult) => void) | null = null;
    const daemon = new OpenDiveDaemon({
      config: defaultConfig(),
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
    const daemon = new OpenDiveDaemon({
      config: defaultConfig(),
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
    const daemon = new OpenDiveDaemon({
      config: defaultConfig(),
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
    const daemon = new OpenDiveDaemon({
      config: defaultConfig(),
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

  test("listen while working interrupts the task and starts dictation", async () => {
    const { dir, paths } = makePaths();
    const { hex, state: hexState } = makeHex();
    let signal1: AbortSignal | null = null;
    const daemon = new OpenDiveDaemon({
      config: defaultConfig(),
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
});
