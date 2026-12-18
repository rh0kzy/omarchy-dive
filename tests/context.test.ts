import { describe, expect, test } from "bun:test";
import { activeWindowContext } from "../src/context";
import type { ExecResult, RunCommand } from "../src/exec";

function result(partial: Partial<ExecResult> = {}): ExecResult {
  return { code: 0, stdout: "", stderr: "", timedOut: false, ...partial };
}

describe("context", () => {
  test("maps Hyprland active window class and title", async () => {
    const calls: Array<{ cmd: string; args: string[]; timeoutMs?: number }> = [];
    const run = (async (cmd: string, args: string[], options?: { timeoutMs?: number }) => {
      calls.push({ cmd, args, timeoutMs: options?.timeoutMs });
      return result({ stdout: JSON.stringify({ class: "kitty", title: "zsh" }) });
    }) as RunCommand;
    const context = await activeWindowContext(run);
    expect(context).toEqual({ application: "kitty", windowTitle: "zsh" });
    expect(calls).toEqual([{ cmd: "hyprctl", args: ["activewindow", "-j"], timeoutMs: 500 }]);
    expect(context.browserHost).toBeUndefined();
    expect(context.browserUrl).toBeUndefined();
  });

  test("failure, timeout, malformed JSON and thrown errors return empty context", async () => {
    const failed = (async () => result({ code: 1, stderr: "no active window" })) as RunCommand;
    expect(await activeWindowContext(failed)).toEqual({});

    const timedOut = (async () => result({ timedOut: true })) as RunCommand;
    expect(await activeWindowContext(timedOut)).toEqual({});

    const malformed = (async () => result({ stdout: "{not json" })) as RunCommand;
    expect(await activeWindowContext(malformed)).toEqual({});

    const throwing = (async () => {
      throw new Error("hyprctl missing");
    }) as RunCommand;
    expect(await activeWindowContext(throwing)).toEqual({});
  });
});
