import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecResult, RunCommand } from "../src/exec";
import { HexAdapter } from "../src/hex";

function seq(results: ExecResult[]): { run: RunCommand; calls: Array<{ cmd: string; args: string[] }> } {
  const calls: Array<{ cmd: string; args: string[] }> = [];
  const run: RunCommand = async (cmd, args) => {
    calls.push({ cmd, args });
    return results.shift() ?? { code: 0, stdout: "", stderr: "", timedOut: false };
  };
  return { run, calls };
}

const base = { code: 0, stdout: "", stderr: "", timedOut: false };
const getTop = { ...base, stdout: "top\n" };

describe("HexAdapter", () => {
  test("hides Hex's indicator while Dive dictates and restores it after stop", async () => {
    const { run, calls } = seq([
      getTop,
      base,
      base,
      { ...base, stdout: " hello world\n" },
      base,
    ]);
    const adapter = new HexAdapter({ run });
    await adapter.start();
    const result = await adapter.stopAndTranscribe();
    expect(calls).toEqual([
      { cmd: "hex", args: ["settings", "get", "indicator_position"] },
      { cmd: "hex", args: ["settings", "set", "indicator_position", "hidden"] },
      { cmd: "hex", args: ["dictation", "start"] },
      { cmd: "hex", args: ["dictation", "stop", "--print"] },
      { cmd: "hex", args: ["settings", "set", "indicator_position", "top"] },
    ]);
    expect(result).toEqual({ status: "ok", transcript: "hello world" });
  });

  test("restores the previous indicator position when start fails", async () => {
    const { run, calls } = seq([
      { ...base, stdout: "bottom\n" },
      base,
      { ...base, code: 1, stderr: "not running" },
      base,
    ]);
    await expect(new HexAdapter({ run }).start()).rejects.toThrow("not running");
    expect(calls).toEqual([
      { cmd: "hex", args: ["settings", "get", "indicator_position"] },
      { cmd: "hex", args: ["settings", "set", "indicator_position", "hidden"] },
      { cmd: "hex", args: ["dictation", "start"] },
      { cmd: "hex", args: ["settings", "set", "indicator_position", "bottom"] },
    ]);
  });

  test("leaves an already hidden Hex indicator untouched", async () => {
    const { run, calls } = seq([{ ...base, stdout: "hidden\n" }, base, { ...base, stdout: "hello\n" }]);
    const adapter = new HexAdapter({ run });
    await adapter.start();
    const result = await adapter.stopAndTranscribe();
    expect(calls).toEqual([
      { cmd: "hex", args: ["settings", "get", "indicator_position"] },
      { cmd: "hex", args: ["dictation", "start"] },
      { cmd: "hex", args: ["dictation", "stop", "--print"] },
    ]);
    expect(result).toEqual({ status: "ok", transcript: "hello" });
  });

  test("still starts dictation when the indicator setting cannot be read or changed", async () => {
    const unreadable = seq([{ ...base, code: 1, stderr: "settings failed" }, base]);
    await new HexAdapter({ run: unreadable.run }).start();
    expect(unreadable.calls).toEqual([
      { cmd: "hex", args: ["settings", "get", "indicator_position"] },
      { cmd: "hex", args: ["dictation", "start"] },
    ]);

    const unwritable = seq([getTop, { ...base, code: 1, stderr: "read-only" }, base]);
    await new HexAdapter({ run: unwritable.run }).start();
    expect(unwritable.calls).toEqual([
      { cmd: "hex", args: ["settings", "get", "indicator_position"] },
      { cmd: "hex", args: ["settings", "set", "indicator_position", "hidden"] },
      { cmd: "hex", args: ["dictation", "start"] },
    ]);
  });

  test("restores the indicator after cancel", async () => {
    const { run, calls } = seq([getTop, base, base, base, base]);
    const adapter = new HexAdapter({ run });
    await adapter.start();
    await adapter.cancel();
    expect(calls).toEqual([
      { cmd: "hex", args: ["settings", "get", "indicator_position"] },
      { cmd: "hex", args: ["settings", "set", "indicator_position", "hidden"] },
      { cmd: "hex", args: ["dictation", "start"] },
      { cmd: "hex", args: ["dictation", "cancel"] },
      { cmd: "hex", args: ["settings", "set", "indicator_position", "top"] },
    ]);
  });

  test("restores the indicator even when stop times out", async () => {
    const { run, calls } = seq([getTop, base, base, { ...base, timedOut: true }, base]);
    const adapter = new HexAdapter({ run });
    await adapter.start();
    const result = await adapter.stopAndTranscribe();
    expect(result.status).toBe("error");
    expect(calls.at(-1)).toEqual({ cmd: "hex", args: ["settings", "set", "indicator_position", "top"] });
  });

  test("start failure surfaces stderr", async () => {
    const { run } = seq([getTop, base, { ...base, code: 1, stderr: "not running" }, base]);
    await expect(new HexAdapter({ run }).start()).rejects.toThrow("not running");
  });

  test("stop --print returns trimmed transcript", async () => {
    const { run, calls } = seq([{ ...base, stdout: " hello world\n" }]);
    const result = await new HexAdapter({ run }).stopAndTranscribe();
    expect(calls).toEqual([{ cmd: "hex", args: ["dictation", "stop", "--print"] }]);
    expect(result).toEqual({ status: "ok", transcript: "hello world" });
  });

  test("exit 4 or empty output means no speech", async () => {
    const exit4 = seq([{ ...base, code: 4 }]);
    expect(await new HexAdapter({ run: exit4.run }).stopAndTranscribe()).toEqual({ status: "no-speech" });
    const empty = seq([{ ...base, stdout: "  \n" }]);
    expect(await new HexAdapter({ run: empty.run }).stopAndTranscribe()).toEqual({ status: "no-speech" });
  });

  test("timeout and runtime failure become error status", async () => {
    const timed = seq([{ ...base, timedOut: true }]);
    expect((await new HexAdapter({ run: timed.run }).stopAndTranscribe()).status).toBe("error");
    const failed = seq([{ ...base, code: 1, stderr: "transcription failed" }]);
    const result = await new HexAdapter({ run: failed.run }).stopAndTranscribe();
    expect(result.status).toBe("error");
    if (result.status === "error") expect(result.message).toContain("transcription failed");
  });

  test("recovers stale Hex dictation and indicator from a state marker", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-hex-"));
    const statePath = join(dir, "hex.json");
    try {
      writeFileSync(statePath, JSON.stringify({ indicator: "bottom" }));
      const { run, calls } = seq([base, base]);
      const adapter = new HexAdapter({ run, statePath });
      await adapter.recoverStale();
      expect(calls).toEqual([
        { cmd: "hex", args: ["dictation", "cancel"] },
        { cmd: "hex", args: ["settings", "set", "indicator_position", "bottom"] },
      ]);
      expect(existsSync(statePath)).toBe(false);

      const clean = seq([]);
      await new HexAdapter({ run: clean.run, statePath }).recoverStale();
      expect(clean.calls).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("persists the active indicator while dictating and clears it after cancel", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-hex-"));
    const statePath = join(dir, "hex.json");
    try {
      const { run } = seq([getTop, base, base, base, base]);
      const adapter = new HexAdapter({ run, statePath });
      await adapter.start();
      expect(JSON.parse(readFileSync(statePath, "utf8"))).toEqual({ indicator: "top" });
      await adapter.cancel();
      expect(existsSync(statePath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("cancel is best effort", async () => {
    const { run, calls } = seq([{ ...base, code: 1 }]);
    await new HexAdapter({ run }).cancel();
    expect(calls[0]).toMatchObject({ cmd: "hex", args: ["dictation", "cancel"] });
  });
});
