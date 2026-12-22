import { describe, expect, test } from "bun:test";
import { Actuator, buildKeySequence } from "../src/actuator";
import type { ExecResult, RunCommand } from "../src/exec";

function runRecorder(results?: Partial<ExecResult>[]): { run: RunCommand; calls: Array<{ cmd: string; args: string[]; options?: any }> } {
  const calls: Array<{ cmd: string; args: string[]; options?: any }> = [];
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

  test("double click moves once and clicks twice with a short gap", async () => {
    const sleeps: number[] = [];
    const { run, calls } = runRecorder();
    const actuator = new Actuator({
      run,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await actuator.click(1150, 443, "left", 2);
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ["hyprctl", ["dispatch", "hl.dsp.cursor.move({x=1150, y=443})"]],
      ["ydotool", ["click", "0xC0"]],
      ["ydotool", ["click", "0xC0"]],
    ]);
    expect(sleeps).toEqual([80]);
    await expect(actuator.click(1, 2, "left", 3 as 1 | 2)).rejects.toThrow(/clicks/);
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

  test("type pastes text through wl-copy and Ctrl+V, restoring previous clipboard", async () => {
    const calls: Array<{ cmd: string; args: string[]; options?: any }> = [];
    const run: RunCommand = async (cmd, args, options) => {
      calls.push({ cmd, args, options });
      if (cmd === "wl-paste" && args[0] === "--list-types") return { code: 0, stdout: "text/plain;charset=utf-8\n", stderr: "", timedOut: false };
      if (cmd === "wl-paste" && args[0] === "--no-newline") return { code: 0, stdout: "old clipboard", stderr: "", timedOut: false };
      if (cmd === "hyprctl") return { code: 0, stdout: JSON.stringify({ class: "google-chrome", initialClass: "google-chrome", title: "Gmail" }), stderr: "", timedOut: false };
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    const actuator = new Actuator({ run, sleep: async () => {} });
    await actuator.type("user@example.com");
    const copyCall = calls.find((c) => c.cmd === "sh" && c.options?.input === "user@example.com");
    expect(copyCall).toBeTruthy();
    expect(copyCall?.args).toEqual(["-c", "exec wl-copy >/dev/null 2>&1"]);
    const pasteKey = calls.find((c) => c.cmd === "ydotool" && c.args[0] === "key");
    expect(pasteKey?.args).toEqual(["key", "29:1", "47:1", "47:0", "29:0"]);
    const restoreCall = calls.find((c) => c.cmd === "sh" && c.options?.input === "old clipboard");
    expect(restoreCall).toBeTruthy();
  });

  test("type uses Ctrl+Shift+V in terminals", async () => {
    const calls: Array<{ cmd: string; args: string[]; options?: any }> = [];
    const run: RunCommand = async (cmd, args, options) => {
      calls.push({ cmd, args, options });
      if (cmd === "wl-paste" && args[0] === "--list-types") return { code: 1, stdout: "", stderr: "", timedOut: false };
      if (cmd === "hyprctl") return { code: 0, stdout: JSON.stringify({ class: "foot", initialClass: "foot", title: "foot" }), stderr: "", timedOut: false };
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    const actuator = new Actuator({ run, sleep: async () => {} });
    await actuator.type("echo hi");
    const pasteKey = calls.find((c) => c.cmd === "ydotool" && c.args[0] === "key");
    expect(pasteKey?.args).toEqual(["key", "29:1", "42:1", "47:1", "47:0", "42:0", "29:0"]);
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
