import { describe, expect, test } from "bun:test";
import type { Actuator } from "../src/actuator";
import type { ToolCall } from "../src/chat";
import type { ToolContext } from "../src/tools";
import { executeToolCall, TOOL_SCHEMAS } from "../src/tools";

function call(name: string, args: unknown): ToolCall {
  return { id: "call_1", type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function makeCtx() {
  const calls: unknown[][] = [];
  const annotations: ToolContext["annotations"] = [];
  const notifications: unknown[][] = [];
  const actuator = {
    click: async (...args: unknown[]) => calls.push(["click", ...args]),
    moveTo: async (...args: unknown[]) => calls.push(["moveTo", ...args]),
    type: async (...args: unknown[]) => calls.push(["type", ...args]),
    key: async (...args: unknown[]) => calls.push(["key", ...args]),
    scroll: async (...args: unknown[]) => calls.push(["scroll", ...args]),
    drag: async (...args: unknown[]) => calls.push(["drag", ...args]),
    openApp: async (...args: unknown[]) => calls.push(["openApp", ...args]),
  } as unknown as Actuator;
  const ctx: ToolContext = {
    actuator,
    monitor: { name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true },
    screenshotWidth: 1920,
    screenshotHeight: 1080,
    annotations,
    sleep: async () => {},
    onAnnotations: (list) => notifications.push(list.map((a) => ({ ...a }))),
    requireConfirmation: false,
  };
  return { ctx, calls, annotations, notifications };
}

describe("tools", () => {
  test("schemas include core tools and finish", () => {
    const names = TOOL_SCHEMAS.map((t) => t.function.name);
    for (const expected of ["click", "type_text", "press_key", "scroll", "drag", "open_app", "annotate", "clear_annotations", "wait", "request_approval", "finish"]) {
      expect(names).toContain(expected);
    }
  });

  test("click maps screenshot pixels to layout coordinates", async () => {
    const { ctx, calls } = makeCtx();
    const result = await executeToolCall(call("click", { x: 960, y: 540, button: "left" }), ctx);
    expect(result.finished).toBe(false);
    expect(calls[0]).toEqual(["click", 768, 432, "left"]);
  });

  test("click supports double-click and click_and_type composes form entry", async () => {
    const { ctx, calls } = makeCtx();
    const clickSchema = TOOL_SCHEMAS.find((t) => t.function.name === "click")!;
    expect((clickSchema.function.parameters as any).properties.clicks.enum).toEqual([1, 2]);
    expect(TOOL_SCHEMAS.map((t) => t.function.name)).toContain("click_and_type");

    const single = await executeToolCall(call("click", { x: 960, y: 540, button: "left" }), ctx);
    expect(single.output).toContain("Clicked left");
    const double = await executeToolCall(call("click", { x: 960, y: 540, clicks: 2 }), ctx);
    expect(double.output).toContain("Clicked left");
    expect(calls).toEqual([
      ["click", 768, 432, "left"],
      ["click", 768, 432, "left", 2],
    ]);
    const badClicks = await executeToolCall(call("click", { x: 1, y: 2, clicks: 3 }), ctx);
    expect(badClicks.output).toContain("Error:");

    calls.length = 0;
    const tab = await executeToolCall(call("click_and_type", { x: 960, y: 540, text: "hello", commit: "tab" }), ctx);
    expect(tab.output).toContain("typed 5 characters");
    expect(tab.output).toContain("tab");
    const enter = await executeToolCall(call("click_and_type", { x: 960, y: 540, text: "world", commit: "enter" }), ctx);
    expect(enter.output).toContain("enter");
    expect(calls).toEqual([
      ["click", 768, 432, "left"],
      ["type", "hello"],
      ["key", "tab"],
      ["click", 768, 432, "left"],
      ["type", "world"],
      ["key", "return"],
    ]);
    const badCommit = await executeToolCall(call("click_and_type", { x: 1, y: 2, text: "x", commit: "space" }), ctx);
    expect(badCommit.output).toContain("Error:");
  });

  test("annotate converts circle/arrow/text coordinates and clears", async () => {
    const { ctx, notifications, annotations } = makeCtx();
    await executeToolCall(call("annotate", { type: "circle", x: 960, y: 540, radius: 50 }), ctx);
    expect(annotations[0]).toEqual({ type: "circle", x: 768, y: 432, radius: 40 });
    await executeToolCall(call("annotate", { type: "arrow", x: 100, y: 100, x2: 960, y2: 540 }), ctx);
    expect(annotations[1]).toMatchObject({ type: "arrow", x: 80, y: 80, x2: 768, y2: 432 });
    await executeToolCall(call("annotate", { type: "text", x: 0, y: 0, text: "Click here", color: "#ff00aa" }), ctx);
    expect(annotations[2]).toMatchObject({ type: "text", x: 0, y: 0, text: "Click here", color: "#ff00aa" });
    expect(notifications.length).toBe(3);
    await executeToolCall(call("clear_annotations", {}), ctx);
    expect(annotations.length).toBe(0);
    expect(notifications.length).toBe(4);
  });

  test("finish returns finalMessage, invalid args become model-visible errors", async () => {
    const { ctx } = makeCtx();
    const ok = await executeToolCall(call("finish", { message: "All done" }), ctx);
    expect(ok).toEqual({ name: "finish", output: "Finished", finished: true, finalMessage: "All done" });
    const bad = await executeToolCall({ id: "c", type: "function", function: { name: "click", arguments: "{oops" } }, ctx);
    expect(bad.output).toContain("Error:");
    expect(bad.finished).toBe(false);
    const outOfRange = await executeToolCall(call("click", { x: 5000, y: 10 }), ctx);
    expect(outOfRange.output).toContain("Error:");
  });

  test("request_approval pauses and returns approved or denied", async () => {
    const { ctx } = makeCtx();
    const missing = await executeToolCall(call("request_approval", { action: "Send email" }), ctx);
    expect(missing.output).toContain("DENIED");
    expect(missing.finished).toBe(false);
    expect(missing.blocked).toBe(true);
    expect(missing.approvalDenied).toBe(true);
    expect(missing.cancelMessage).toContain("Cancelled");
    const seen: string[][] = [];
    ctx.requestApproval = async (action, detail) => {
      seen.push([action, detail]);
      return true;
    };
    const ok = await executeToolCall(call("request_approval", { action: "Send email", detail: "to Aymen" }), ctx);
    expect(seen).toEqual([["Send email", "to Aymen"]]);
    expect(ok.output).toContain("APPROVED");
    expect(ok.output).toMatch(/open_app/);
    expect(ok.blocked).toBeUndefined();
    expect(ok.approvalDenied).toBeUndefined();
    ctx.requestApproval = async () => false;
    const denied = await executeToolCall(call("request_approval", { action: "Delete draft" }), ctx);
    expect(denied.output).toContain("DENIED");
    expect(denied.blocked).toBe(true);
    expect(denied.approvalDenied).toBe(true);
    expect(denied.cancelMessage).toContain("Cancelled");
    expect(denied.cancelMessage).toContain("Delete draft");
    ctx.requestApproval = async () => "yes" as unknown as boolean;
    const truthy = await executeToolCall(call("request_approval", { action: "Send email" }), ctx);
    expect(truthy.output).toContain("DENIED");
    expect(truthy.approvalDenied).toBe(true);
    const hiddenDenied = await executeToolCall(call("request_approval", { action: "Delete \u202e draft\u200b" }), ctx);
    expect(hiddenDenied.cancelMessage).toBe('Cancelled — the user denied "Delete \\u202e draft\\u200b".');
    ctx.requestApproval = async () => {
      throw new Error("approval UI failed");
    };
    const failed = await executeToolCall(call("request_approval", { action: "Send email" }), ctx);
    expect(failed.output).toContain("DENIED");
    expect(failed.output).toContain("approval UI failed");
    expect(failed.blocked).toBe(true);
    expect(failed.approvalDenied).toBe(true);
    expect(failed.cancelMessage).toContain("Cancelled");
    const invalid = await executeToolCall(call("request_approval", {}), ctx);
    expect(invalid.output).toContain("Error:");
    expect(invalid.approvalDenied).toBeUndefined();
    expect(invalid.blocked).toBe(true);
    const malformed = await executeToolCall(
      { id: "c", type: "function", function: { name: "request_approval", arguments: "{oops" } },
      ctx,
    );
    expect(malformed.output).toContain("Error:");
    expect(malformed.blocked).toBe(true);
  });

  test("type, key, scroll, drag, open_app, wait dispatch safely", async () => {
    const { ctx, calls } = makeCtx();
    await executeToolCall(call("type_text", { text: "hello" }), ctx);
    await executeToolCall(call("press_key", { keys: "ctrl+l" }), ctx);
    await executeToolCall(call("scroll", { dx: 0, dy: -3 }), ctx);
    await executeToolCall(call("drag", { from_x: 100, from_y: 100, to_x: 200, to_y: 200 }), ctx);
    await executeToolCall(call("open_app", { command: "firefox", args: ["--new-window"] }), ctx);
    await executeToolCall(call("wait", { ms: 100 }), ctx);
    expect(calls).toEqual([
      ["type", "hello"],
      ["key", "ctrl+l"],
      ["scroll", 0, -3],
      ["drag", 80, 80, 160, 160, "left"],
      ["openApp", "google-chrome-stable", ["--new-window"]],
    ]);
  });

  test("wait schema and execution cap waits at 2000 ms", async () => {
    const waitSchema = TOOL_SCHEMAS.find((t) => t.function.name === "wait")!;
    const msSchema = (waitSchema.function.parameters as any).properties.ms;
    expect(msSchema.maximum).toBe(2000);
    const { ctx } = makeCtx();
    const tooLong = await executeToolCall(call("wait", { ms: 2001 }), ctx);
    expect(tooLong.output).toContain("Error:");
    const maxOk = await executeToolCall(call("wait", { ms: 2000 }), ctx);
    expect(maxOk.output).toBe("Waited 2000 ms");
  });

  test("open_app forces Google Chrome for browser and web launches only", async () => {
    const { ctx, calls } = makeCtx();
    for (const command of [
      "chromium",
      "chromium-browser",
      "firefox",
      "omarchy-browser",
      "omarchy-launch-browser",
      "google-chrome",
      "/usr/bin/chromium",
      "brave",
      "microsoft-edge",
    ]) {
      await executeToolCall(call("open_app", { command, args: ["https://example.com"] }), ctx);
    }
    const redirected = await executeToolCall(call("open_app", { command: "chromium", args: [] }), ctx);
    expect(redirected.output).toBe("Launched google-chrome-stable");
    await executeToolCall(call("open_app", { command: "xdg-open", args: ["https://example.com"] }), ctx);
    await executeToolCall(call("open_app", { command: "xdg-open", args: ["/tmp/file.pdf"] }), ctx);
    await executeToolCall(call("open_app", { command: "gedit", args: ["/tmp/notes.txt"] }), ctx);
    expect(calls.slice(0, 9)).toEqual(
      Array.from({ length: 9 }, () => ["openApp", "google-chrome-stable", ["https://example.com"]]),
    );
    expect(calls[9]).toEqual(["openApp", "google-chrome-stable", []]);
    expect(calls[10]).toEqual(["openApp", "google-chrome-stable", ["https://example.com"]]);
    expect(calls[11]).toEqual(["openApp", "xdg-open", ["/tmp/file.pdf"]]);
    expect(calls[12]).toEqual(["openApp", "gedit", ["/tmp/notes.txt"]]);
  });

  test("open_app enforces user approval before launching and fails closed", async () => {
    const { ctx, calls } = makeCtx();
    delete ctx.requireConfirmation;
    const missing = await executeToolCall(call("open_app", { command: "gedit", args: ["/tmp/notes.txt"] }), ctx);
    expect(missing.output).toContain("DENIED");
    expect(missing.output).toContain("approval is unavailable");
    expect(missing.blocked).toBe(true);
    expect(missing.approvalDenied).toBe(true);
    expect(missing.cancelMessage).toContain("Cancelled");
    expect(missing.cancelMessage).toContain("gedit");
    expect(calls).toEqual([]);

    ctx.requireConfirmation = true;
    const seen: Array<{ action: string; detail: string }> = [];
    ctx.requestApproval = async (action, detail) => {
      seen.push({ action, detail });
      return false;
    };
    const denied = await executeToolCall(call("open_app", { command: "gedit", args: ["/tmp/notes.txt"] }), ctx);
    expect(seen).toHaveLength(1);
    expect(seen[0].action).toContain("Launch");
    expect(seen[0].action).toContain("gedit");
    expect(seen[0].detail).toContain("Run: gedit /tmp/notes.txt");
    expect(denied.output).toContain("DENIED");
    expect(denied.blocked).toBe(true);
    expect(denied.approvalDenied).toBe(true);
    expect(denied.cancelMessage).toContain("gedit");
    expect(calls).toEqual([]);

    ctx.requestApproval = async (action, detail) => {
      seen.push({ action, detail });
      return "yes" as unknown as boolean;
    };
    const truthy = await executeToolCall(call("open_app", { command: "gedit", args: [] }), ctx);
    expect(truthy.output).toContain("DENIED");
    expect(truthy.approvalDenied).toBe(true);
    expect(calls).toEqual([]);

    ctx.requestApproval = async (action, detail) => {
      seen.push({ action, detail });
      return true;
    };
    const approved = await executeToolCall(call("open_app", { command: "gedit", args: ["/tmp/notes.txt"] }), ctx);
    expect(approved.output).toBe("Launched gedit");
    expect(approved.approvalDenied).toBeUndefined();
    expect(calls).toEqual([["openApp", "gedit", ["/tmp/notes.txt"]]]);

    ctx.requestApproval = async () => {
      throw new Error("approval UI failed");
    };
    const failed = await executeToolCall(call("open_app", { command: "gedit", args: [] }), ctx);
    expect(failed.output).toContain("DENIED");
    expect(failed.output).toContain("approval UI failed");
    expect(failed.blocked).toBe(true);
    expect(failed.approvalDenied).toBe(true);
    expect(calls).toEqual([["openApp", "gedit", ["/tmp/notes.txt"]]]);
  });

  test("open_app approval text escapes invisible, bidi, control and non-ASCII characters", async () => {
    const { ctx, calls } = makeCtx();
    ctx.requireConfirmation = true;
    const approvals: Array<{ action: string; detail: string }> = [];
    ctx.requestApproval = async (action, detail) => {
      approvals.push({ action, detail });
      return false;
    };
    const tricky = [
      ["\u202e", "\\u202e"],
      ["\u202a", "\\u202a"],
      ["\u2066", "\\u2066"],
      ["\u2069", "\\u2069"],
      ["\u200e", "\\u200e"],
      ["\u200b", "\\u200b"],
      ["\u200d", "\\u200d"],
      ["\ufeff", "\\ufeff"],
      ["\u00ad", "\\u00ad"],
      ["\u2028", "\\u2028"],
      ["\u2029", "\\u2029"],
      ["\u0085", "\\u0085"],
      ["\u00e9", "\\u00e9"],
      ["\u{1f600}", "\\ud83d\\ude00"],
    ];
    for (const [raw, escaped] of tricky) {
      const result = await executeToolCall(call("open_app", { command: "gedit", args: ["a" + raw + "b"] }), ctx);
      const seen = approvals.at(-1)!;
      expect(seen.detail).toBe('Run: gedit "a' + escaped + 'b"');
      expect(seen.action).toBe("Launch gedit");
      expect(seen.detail).not.toContain(raw);
      expect(/^[\x20-\x7e]+$/.test(seen.detail)).toBe(true);
      expect(/^[\x20-\x7e]+$/.test(seen.action)).toBe(true);
      expect(result.approvalDenied).toBe(true);
    }
    const hiddenCommand = await executeToolCall(call("open_app", { command: "a\u202eb", args: [] }), ctx);
    expect(approvals.at(-1)).toEqual({ action: 'Launch "a\\u202eb"', detail: 'Run: "a\\u202eb"' });
    expect(hiddenCommand.approvalDenied).toBe(true);

    ctx.requestApproval = async (action, detail) => {
      approvals.push({ action, detail });
      return true;
    };
    const approved = await executeToolCall(
      call("open_app", {
        command: "gedit",
        args: ["/tmp/a\u202eb", "x\u200by", "line\nbreak", "two words"],
      }),
      ctx,
    );
    expect(approvals.at(-1)).toEqual({
      action: "Launch gedit",
      detail: 'Run: gedit "/tmp/a\\u202eb" "x\\u200by" "line\\u000abreak" "two words"',
    });
    expect(approved.approvalDenied).toBeUndefined();
    expect(calls).toEqual([["openApp", "gedit", ["/tmp/a\u202eb", "x\u200by", "line\nbreak", "two words"]]]);
  });
});
