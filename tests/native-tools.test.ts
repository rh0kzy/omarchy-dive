import { describe, expect, test } from "bun:test";
import type { Actuator } from "../src/actuator";
import type { ToolCall } from "../src/chat";
import type { ExecResult, RunCommand } from "../src/exec";
import { NATIVE_TOOL_NAMES } from "../src/native-tools";
import { executeToolCall, TOOL_SCHEMAS } from "../src/tools";
import type { ToolContext } from "../src/tools";

function call(name: string, args: unknown): ToolCall {
  return { id: "call_1", type: "function", function: { name, arguments: JSON.stringify(args) } };
}

type Recorder = {
  run: RunCommand;
  calls: Array<{ cmd: string; args: string[]; options?: unknown }>;
};

function recorder(responses: Array<Partial<ExecResult> | ((cmd: string, args: string[]) => Partial<ExecResult>)> = []): Recorder {
  const calls: Array<{ cmd: string; args: string[]; options?: unknown }> = [];
  const run: RunCommand = async (cmd, args, options) => {
    calls.push({ cmd, args, options });
    const next = responses.shift();
    const value = typeof next === "function" ? next(cmd, args) : next;
    return { code: 0, stdout: "", stderr: "", timedOut: false, ...(value ?? {}) };
  };
  return { run, calls };
}

function makeCtx(run: RunCommand, blockedApps?: string[]): ToolContext {
  return {
    actuator: {} as Actuator,
    monitor: { name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true },
    screenshotWidth: 1920,
    screenshotHeight: 1080,
    annotations: [],
    sleep: async () => {},
    run,
    blockedApps,
  };
}

describe("native tool schemas", () => {
  test("all native tools are exposed in TOOL_SCHEMAS", () => {
    const names = new Set(TOOL_SCHEMAS.map((t) => t.function.name));
    for (const expected of [
      "computer_controls",
      "computer_read",
      "computer_press",
      "browser_open",
      "browser_controls",
      "browser_read",
      "browser_press",
    ]) {
      expect(NATIVE_TOOL_NAMES.has(expected)).toBe(true);
      expect(names.has(expected)).toBe(true);
    }
  });
});

describe("computer native tools", () => {
  test("computer_controls passes foreground and filters to omarchy agent computer", async () => {
    const { run, calls } = recorder([{ stdout: '1 push button "Save"\n' }]);
    const result = await executeToolCall(
      call("computer_controls", { window: "Gedit", find: "Save", role: "push button", limit: 50, scroll: true }),
      makeCtx(run),
    );
    expect(result.output).toBe('1 push button "Save"');
    expect(result.finished).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toBe("omarchy");
    expect(calls[0].args).toEqual([
      "agent",
      "computer",
      "controls",
      "--foreground",
      "--window",
      "Gedit",
      "--find",
      "Save",
      "--role",
      "push button",
      "--limit",
      "50",
      "--scroll",
    ]);
  });

  test("computer_read reads a window with foreground and limit", async () => {
    const { run, calls } = recorder([{ stdout: "Document text" }]);
    const result = await executeToolCall(
      call("computer_read", { window: "Gedit", limit: 500 }),
      makeCtx(run),
    );
    expect(result.output).toBe("Document text");
    expect(calls[0].args).toEqual(["agent", "computer", "read", "--foreground", "--window", "Gedit", "--limit", "500"]);
  });

  test("computer_press fills a field and presses enter; enter without text is rejected locally", async () => {
    const { run, calls } = recorder([{ stdout: "field changed" }]);
    const ctx = makeCtx(run);
    const ok = await executeToolCall(
      call("computer_press", { target: "Name", window: "Gedit", role: "text", text: "Alice", enter: true }),
      ctx,
    );
    expect(ok.output).toBe("field changed");
    expect(calls[0].args).toEqual([
      "agent",
      "computer",
      "press",
      "Name",
      "--foreground",
      "--window",
      "Gedit",
      "--role",
      "text",
      "--text",
      "Alice",
      "--enter",
    ]);
    calls.length = 0;
    const bad = await executeToolCall(call("computer_press", { target: "Search", enter: true }), ctx);
    expect(bad.output).toContain("Error:");
    expect(calls).toEqual([]);
  });

  test("computer tools fail with install hint and fallback when accessibility library is missing", async () => {
    const { run } = recorder([
      {
        code: 1,
        stderr: "The accessibility library is missing (python-gobject and at-spi2-core): No module named 'gi'",
      },
    ]);
    const result = await executeToolCall(call("computer_controls", {}), makeCtx(run));
    expect(result.output).toContain("omarchy pkg add python-gobject at-spi2-core");
    expect(result.output).toMatch(/fall back/i);
    expect(result.output).toContain("screenshot");
    expect(result.output).toContain("click");
  });

  test("computer tools fail with fallback when omarchy CLI is missing, times out, or matches ambiguously", async () => {
    const missing = await executeToolCall(
      call("computer_read", {}),
      makeCtx(recorder([{ code: null, error: "spawn omarchy ENOENT" }]).run),
    );
    expect(missing.output).toMatch(/unavailable/i);
    expect(missing.output).toMatch(/fall back/i);

    const timedOut = await executeToolCall(
      call("computer_read", {}),
      makeCtx(recorder([{ timedOut: true }]).run),
    );
    expect(timedOut.output).toMatch(/timed out/i);
    expect(timedOut.output).toMatch(/fall back/i);

    const ambiguous = await executeToolCall(
      call("computer_press", { target: "Save" }),
      makeCtx(recorder([{ code: 3, stderr: '2 controls match "Save":\n1 push button "Save"\n2 push button "Save as"' }]).run),
    );
    expect(ambiguous.output).toMatch(/no unique match/i);
    expect(ambiguous.output).toMatch(/fall back/i);
  });

  test("computer tools refuse password-manager windows and fail closed when active window is unknown", async () => {
    const blockedRun = recorder([
      (cmd) => {
        if (cmd === "hyprctl") {
          return {
            stdout: JSON.stringify({
              address: "0x999",
              class: "keepassxc",
              initialClass: "keepassxc",
              title: "KeePassXC",
            }),
          };
        }
        return { stdout: "should not happen" };
      },
    ]);
    const blocked = await executeToolCall(call("computer_read", {}), makeCtx(blockedRun.run, ["keepassxc"]));
    expect(blocked.output).toContain("Blocked app (keepassxc)");
    expect(blockedRun.calls.some((c) => c.cmd === "omarchy")).toBe(false);

    const blockedQuery = recorder();
    const queryRefused = await executeToolCall(
      call("computer_controls", { window: "KeePassXC" }),
      makeCtx(blockedQuery.run, ["keepassxc"]),
    );
    expect(queryRefused.output).toContain("Blocked app");
    expect(blockedQuery.calls).toEqual([]);

    const failedHyprctl = recorder([{ code: 1, stderr: "no hyprland" }]);
    const unknown = await executeToolCall(call("computer_controls", {}), makeCtx(failedHyprctl.run, ["keepassxc"]));
    expect(unknown.output).toMatch(/blocked-app guard/i);
    expect(unknown.output).toMatch(/refused/i);
    expect(failedHyprctl.calls.some((c) => c.cmd === "omarchy")).toBe(false);
  });

  test("blocked-app guard resolves partial, title and address queries and refuses password managers", async () => {
    for (const query of ["keepass", "Vault", "address:0x111", "0x111"]) {
      let omarchyCalls = 0;
      const run: RunCommand = async (cmd) => {
        if (cmd === "hyprctl") {
          return {
            code: 0,
            stdout: JSON.stringify([
              { address: "0x111", class: "keepassxc", initialClass: "keepassxc", title: "Vault" },
            ]),
            stderr: "",
            timedOut: false,
          };
        }
        omarchyCalls += 1;
        return { code: 0, stdout: "secret", stderr: "", timedOut: false };
      };
      const result = await executeToolCall(call("computer_read", { window: query }), makeCtx(run, ["keepassxc"]));
      expect(result.output).toContain("Blocked app (keepassxc)");
      expect(omarchyCalls).toBe(0);
    }
  });

  test("blocked-app guard passes verified window address to prevent focus TOCTOU", async () => {
    const calls: string[][] = [];
    const run: RunCommand = async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return {
          code: 0,
          stdout: JSON.stringify({ address: "0x222", class: "firefox", initialClass: "firefox", title: "Docs" }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "hyprctl" && args[0] === "clients") {
        return {
          code: 0,
          stdout: JSON.stringify([
            { address: "0x333", class: "firefox", initialClass: "firefox", title: "Docs" },
            { address: "0x444", class: "keepassxc", initialClass: "keepassxc", title: "Vault" },
          ]),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "omarchy") return { code: 0, stdout: "ok", stderr: "", timedOut: false };
      return { code: 1, stdout: "", stderr: "unexpected", timedOut: false };
    };
    const ctx = makeCtx(run, ["keepassxc"]);
    const active = await executeToolCall(call("computer_read", {}), ctx);
    expect(active.output).toBe("ok");
    expect(calls.find((c) => c[0] === "omarchy")).toEqual([
      "omarchy",
      "agent",
      "computer",
      "read",
      "--foreground",
      "--window",
      "0x222",
    ]);
    calls.length = 0;
    const query = await executeToolCall(call("computer_controls", { window: "Doc" }), ctx);
    expect(query.output).toBe("ok");
    expect(calls.find((c) => c[0] === "omarchy")).toEqual([
      "omarchy",
      "agent",
      "computer",
      "controls",
      "--foreground",
      "--window",
      "0x333",
    ]);
  });

  test("nativeTools false rejects native calls even if emitted and leaves coordinate tools available", async () => {
    const { run, calls } = recorder();
    const ctx = { ...makeCtx(run), nativeTools: false };
    const blocked = await executeToolCall(call("computer_read", {}), ctx);
    expect(blocked.output).toContain("Error:");
    expect(blocked.output).toMatch(/disabled|unknown/i);
    expect(calls).toEqual([]);
    const browserBlocked = await executeToolCall(call("browser_open", { url: "https://example.com" }), ctx);
    expect(browserBlocked.output).toContain("Error:");
    expect(calls).toEqual([]);
    const click = await executeToolCall(
      call("click", { x: 10, y: 10 }),
      { ...ctx, actuator: { click: async () => {} } as unknown as Actuator },
    );
    expect(click.output).toContain("Clicked");
  });

  test("rejects leading-dash option values, '-' stdin text, and oversized error details are truncated", async () => {
    const { run, calls } = recorder();
    const ctx = makeCtx(run);
    for (const [name, args] of [
      ["computer_controls", { find: "-x" }],
      ["computer_controls", { role: "-x" }],
      ["computer_read", { window: "-x" }],
      ["computer_press", { target: "Name", text: "-" }],
      ["computer_press", { target: "Name", text: "-secret" }],
      ["computer_press", { target: "Name", text: "  ", enter: true }],
      ["browser_controls", { limit: 5001 }],
      ["browser_controls", { find: "-x" }],
      ["browser_press", { target: "Search", text: "-" }],
    ] as Array<[string, Record<string, unknown>]>) {
      const result = await executeToolCall(call(name, args), ctx);
      expect(result.output).toContain("Error:");
    }
    expect(calls).toEqual([]);

    const huge = recorder([
      { code: 3, stderr: "2 controls match:\n" + "x".repeat(30000) },
      { code: 1, stderr: "failure: " + "y".repeat(30000) },
    ]);
    const ambiguous = await executeToolCall(call("computer_press", { target: "Save" }), makeCtx(huge.run));
    expect(ambiguous.output).toContain("no unique match");
    expect(ambiguous.output.length).toBeLessThan(5000);
    const failure = await executeToolCall(call("computer_press", { target: "Save" }), makeCtx(huge.run));
    expect(failure.output.length).toBeLessThan(5000);
  });

  test("long output is truncated safely", async () => {
    const { run } = recorder([{ stdout: "x".repeat(25000) }]);
    const result = await executeToolCall(call("computer_read", {}), makeCtx(run));
    expect(result.output.length).toBeLessThan(21000);
    expect(result.output).toContain("truncated");
  });
});

describe("browser native tools", () => {
  test("browser_open passes url and new-tab", async () => {
    const { run, calls } = recorder([{ stdout: 'page "Example Domain" https://example.com/' }]);
    const result = await executeToolCall(
      call("browser_open", { url: "https://example.com", new_tab: true }),
      makeCtx(run),
    );
    expect(result.output).toContain("Example Domain");
    expect(calls[0].args).toEqual(["agent", "browser", "open", "https://example.com", "--new-tab"]);
  });

  test("browser_controls, browser_read and browser_press build commands safely", async () => {
    const { run, calls } = recorder([{ stdout: "1 link \"More\"" }, { stdout: "Page text" }, { stdout: "changed" }]);
    const ctx = makeCtx(run);
    await executeToolCall(
      call("browser_controls", { all: true, find: "price", role: "button", limit: 50 }),
      ctx,
    );
    expect(calls[0].args).toEqual([
      "agent",
      "browser",
      "controls",
      "--all",
      "--find",
      "price",
      "--role",
      "button",
      "--limit",
      "50",
    ]);
    const read = await executeToolCall(call("browser_read", { limit: 1200 }), ctx);
    expect(read.output).toBe("Page text");
    expect(calls[1].args).toEqual(["agent", "browser", "read", "--limit", "1200"]);
    const press = await executeToolCall(
      call("browser_press", { target: "Search", text: "night light", enter: true }),
      ctx,
    );
    expect(press.output).toBe("changed");
    expect(calls[2].args).toEqual([
      "agent",
      "browser",
      "press",
      "Search",
      "--text",
      "night light",
      "--enter",
    ]);
    const bad = await executeToolCall(call("browser_press", { target: "Search", enter: true }), ctx);
    expect(bad.output).toContain("Error:");
  });

  test("browser errors include Chrome/coordinate fallback guidance", async () => {
    const { run } = recorder([
      { code: 1, stderr: "The agent's browser is not running: open a page with omarchy agent browser open <url>" },
    ]);
    const result = await executeToolCall(call("browser_read", {}), makeCtx(run));
    expect(result.output).toContain("google-chrome-stable");
    expect(result.output).toMatch(/fall back/i);
    expect(result.output).toContain("screenshot");
  });

  test("invalid URL or empty target is rejected before spawning", async () => {
    const { run, calls } = recorder();
    const ctx = makeCtx(run);
    for (const url of [
      "-x",
      "file:///etc/passwd",
      "file:///home/aymen/.ssh/id_rsa",
      "data:text/plain,hello",
      "about:blank",
      "chrome://settings",
      "https://example.com/a b",
    ]) {
      const badUrl = await executeToolCall(call("browser_open", { url }), ctx);
      expect(badUrl.output).toContain("Error:");
    }
    const noTarget = await executeToolCall(call("browser_press", { target: "   " }), ctx);
    expect(noTarget.output).toContain("Error:");
    expect(calls).toEqual([]);
    const bare = await executeToolCall(call("browser_open", { url: "example.com" }), makeCtx(recorder().run));
    expect(bare.output).toBeDefined();
    const local = await executeToolCall(call("browser_open", { url: "localhost:3000/app" }), makeCtx(recorder().run));
    expect(local.output).toBeDefined();
  });
});
