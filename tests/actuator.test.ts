import { describe, expect, test } from "bun:test";
import { Actuator, buildKeySequence } from "../src/actuator";
import type { ExecResult, RunCommand } from "../src/exec";

function runRecorder(results?: Partial<ExecResult>[]): { run: RunCommand; calls: Array<{ cmd: string; args: string[]; options?: unknown }> } {
  const calls: Array<{ cmd: string; args: string[]; options?: unknown }> = [];
  const queue = results ?? [];
  const run: RunCommand = async (cmd, args, options) => {
    calls.push({ cmd, args, options });
    const next = queue.shift();
    return { code: 0, stdout: "", stderr: "", timedOut: false, ...(next ?? {}) };
  };
  return { run, calls };
}

describe("buildKeySequence", () => {
  test("maps combos to ydotool key events", () => {
    expect(buildKeySequence("ctrl+l")).toEqual(["29:1", "38:1", "38:0", "29:0"]);
    expect(buildKeySequence("Return")).toEqual(["28:1", "28:0"]);
    expect(buildKeySequence("enter")).toEqual(["28:1", "28:0"]);
    expect(buildKeySequence("super+space")).toEqual(["125:1", "57:1", "57:0", "125:0"]);
    expect(buildKeySequence("ctrl+shift+Tab")).toEqual(["29:1", "42:1", "15:1", "15:0", "42:0", "29:0"]);
    expect(buildKeySequence("escape")).toEqual(["1:1", "1:0"]);
    expect(buildKeySequence("!")).toEqual(["42:1", "2:1", "2:0", "42:0"]);
    expect(buildKeySequence("A")).toEqual(["42:1", "30:1", "30:0", "42:0"]);
    expect(buildKeySequence("F5")).toEqual(["63:1", "63:0"]);
  });

  test("rejects malformed combos", () => {
    expect(() => buildKeySequence("")).toThrow();
    expect(() => buildKeySequence("ctrl+")).toThrow();
    expect(() => buildKeySequence("hyper+x")).toThrow();
    expect(() => buildKeySequence("ctrl+not a key")).toThrow();
  });
});

describe("Actuator", () => {
  test("click moves with hyprctl layout coords then ydotool click", async () => {
    const { run, calls } = runRecorder();
    const actuator = new Actuator({ run });
    await actuator.click(1150, 443, "left");
    expect(calls[0].cmd).toBe("hyprctl");
    expect(calls[0].args).toEqual(["dispatch", "hl.dsp.cursor.move({x=1150, y=443})"]);
    expect(calls[1].cmd).toBe("ydotool");
    expect(calls[1].args).toEqual(["click", "0xC0"]);
  });

  test("right click and drag use the right button codes", async () => {
    const { run, calls } = runRecorder();
    const actuator = new Actuator({ run, sleep: async () => {} });
    await actuator.click(1, 2, "right");
    expect(calls[1].args).toEqual(["click", "0xC1"]);
    calls.length = 0;
    await actuator.drag(10, 20, 30, 40, "left");
    const clicks = calls.filter((c) => c.cmd === "ydotool").map((c) => c.args[1]);
    expect(clicks).toEqual(["0x40", "0x80"]);
  });

  test("type uses ydotool type -f - with stdin input", async () => {
    const { run, calls } = runRecorder();
    const actuator = new Actuator({ run });
    await actuator.type("hello world");
    expect(calls[0]).toMatchObject({ cmd: "ydotool", args: ["type", "-f", "-"], options: { input: "hello world" } });
  });

  test("key uses ydotool key with keycodes and scroll uses ydotool wheel", async () => {
    const { run, calls } = runRecorder();
    const actuator = new Actuator({ run });
    await actuator.key("ctrl+l");
    expect(calls[0]).toMatchObject({ cmd: "ydotool", args: ["key", "29:1", "38:1", "38:0", "29:0"] });
    await actuator.scroll(0, -2);
    expect(calls[1]).toMatchObject({ cmd: "ydotool", args: ["mousemove", "--wheel", "-x", "0", "-y", "-2"] });
  });

  test("openApp validates inputs and launches", async () => {
    const launched: Array<{ cmd: string; args: string[] }> = [];
    const actuator = new Actuator({ launch: async (cmd, args) => { launched.push({ cmd, args }); } });
    await actuator.openApp("firefox", ["https://example.com"]);
    expect(launched).toEqual([{ cmd: "firefox", args: ["https://example.com"] }]);
    await expect(actuator.openApp("", [])).rejects.toThrow();
  });

  test("failures surface command stderr", async () => {
    const { run } = runRecorder([{ code: 1, stderr: "boom" }]);
    const actuator = new Actuator({ run });
    await expect(actuator.moveTo(1, 2)).rejects.toThrow("boom");
  });
});
