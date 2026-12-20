import { describe, expect, test } from "bun:test";
import { HexAdapter } from "../src/hex";
import type { ExecResult, RunCommand } from "../src/exec";

function seq(results: ExecResult[]): { run: RunCommand; calls: Array<{ cmd: string; args: string[] }> } {
  const calls: Array<{ cmd: string; args: string[] }> = [];
  const run: RunCommand = async (cmd, args) => {
    calls.push({ cmd, args });
    return results.shift() ?? { code: 0, stdout: "", stderr: "", timedOut: false };
  };
  return { run, calls };
}

const base = { code: 0, stdout: "", stderr: "", timedOut: false };

describe("HexAdapter", () => {
  test("starts dictation via CLI", async () => {
    const { run, calls } = seq([base]);
    await new HexAdapter({ run }).start();
    expect(calls[0]).toMatchObject({ cmd: "hex", args: ["dictation", "start"] });
  });

  test("start failure surfaces stderr", async () => {
    const { run } = seq([{ ...base, code: 1, stderr: "not running" }]);
    await expect(new HexAdapter({ run }).start()).rejects.toThrow("not running");
  });

  test("stop --print returns trimmed transcript", async () => {
    const { run, calls } = seq([{ ...base, stdout: " hello world\n" }]);
    const result = await new HexAdapter({ run }).stopAndTranscribe();
    expect(calls[0]).toMatchObject({ cmd: "hex", args: ["dictation", "stop", "--print"] });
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

  test("cancel is best effort", async () => {
    const { run, calls } = seq([{ ...base, code: 1 }]);
    await new HexAdapter({ run }).cancel();
    expect(calls[0]).toMatchObject({ cmd: "hex", args: ["dictation", "cancel"] });
  });
});
