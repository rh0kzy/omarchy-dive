import { describe, expect, test } from "bun:test";
import { callMcpTool, MCP_TOOL_DEFINITIONS } from "../src/mcp-tools";
import type { McpToolDeps, McpToolSession } from "../src/mcp-tools";
import type { Actuator } from "../src/actuator";
import { defaultConfig } from "../src/config";
import type { RunCommand } from "../src/exec";
import type { CaptureOptions, Monitor, Screenshot } from "../src/screen";

const monitor: Monitor = { name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true };

function fakeActuator(calls: unknown[][], fail = false): Actuator {
  const record = (name: string) => async (...args: unknown[]) => {
    if (fail) throw new Error(name + " exploded");
    calls.push([name, ...args]);
  };
  return {
    click: record("click"),
    moveTo: record("moveTo"),
    type: record("type"),
    key: record("key"),
    scroll: record("scroll"),
    drag: record("drag"),
    openApp: record("openApp"),
  } as unknown as Actuator;
}

function monitorsRun(list: Monitor[] = [monitor]): RunCommand {
  return async () => ({ code: 0, stdout: JSON.stringify(list), stderr: "", timedOut: false });
}

function deps(overrides: Partial<McpToolDeps> = {}): McpToolDeps {
  return {
    actuator: fakeActuator([]),
    config: defaultConfig(),
    run: monitorsRun(),
    sleep: async () => {},
    session: {},
    ...overrides,
  };
}

const shot: Screenshot = {
  dataUrl: "data:image/jpeg;base64,AAAA",
  mime: "image/jpeg",
  width: 1920,
  height: 1080,
  bytes: 3,
  monitor,
};

describe("mcp-tools", () => {
  test("definitions expose screenshot plus computer-use actions only", () => {
    const names = MCP_TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toEqual(["screenshot", "click", "move_mouse", "type_text", "press_key", "scroll", "drag", "open_app", "wait"]);
    for (const excluded of ["finish", "annotate", "clear_annotations", "request_approval"]) {
      expect(names).not.toContain(excluded);
    }
    for (const tool of MCP_TOOL_DEFINITIONS) {
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema.type).toBe("object");
    }
  });

  test("click maps screenshot pixels through the last screenshot monitor", async () => {
    const calls: unknown[][] = [];
    const session: McpToolSession = { monitor, screenshotWidth: 1920, screenshotHeight: 1080 };
    const result = await callMcpTool("click", { x: 960, y: 540, button: "left" }, deps({ actuator: fakeActuator(calls), session }));
    expect(result.isError).toBeUndefined();
    expect(calls[0]).toEqual(["click", 768, 432, "left"]);
    expect(result.content[0]).toEqual({ type: "text", text: "Clicked left at screenshot (960,540), layout (768,432)" });
  });

  test("click resolves the focused monitor when no screenshot was taken yet", async () => {
    const calls: unknown[][] = [];
    const result = await callMcpTool("move_mouse", { x: 960, y: 540 }, deps({ actuator: fakeActuator(calls) }));
    expect(result.isError).toBeUndefined();
    expect(calls[0]).toEqual(["moveTo", 768, 432]);
  });

  test("window capture dimensions from the last screenshot are honored", async () => {
    const calls: unknown[][] = [];
    const windowMonitor: Monitor = { name: "window", width: 1175, height: 1315, scale: 1.25, x: 768, y: 22, focused: true };
    const session: McpToolSession = { monitor: windowMonitor, screenshotWidth: 1175, screenshotHeight: 1315 };
    await callMcpTool("click", { x: 500, y: 500 }, deps({ actuator: fakeActuator(calls), session }));
    expect(calls[0]).toEqual(["click", 1168, 422, "left"]);
  });

  test("open_app respects the confirmation gate over MCP and fails closed without an approval UI", async () => {
    const calls: unknown[][] = [];
    const result = await callMcpTool(
      "open_app",
      { command: "gedit", args: ["/tmp/notes.txt"] },
      deps({ actuator: fakeActuator(calls) }),
    );
    expect(result.isError).toBe(true);
    expect(result.content[0]).toEqual({
      type: "text",
      text: expect.stringContaining("DENIED: approval is unavailable"),
    });
    expect(calls).toEqual([]);
  });

  test("open_app over MCP launches when full access disables confirmation", async () => {
    const calls: unknown[][] = [];
    const fullConfig = {
      ...defaultConfig(),
      safety: { ...defaultConfig().safety, requireConfirmation: false },
    };
    const result = await callMcpTool(
      "open_app",
      { command: "gedit", args: ["/tmp/notes.txt"] },
      deps({ actuator: fakeActuator(calls), config: fullConfig }),
    );
    expect(result.isError).toBeUndefined();
    expect(calls).toEqual([["openApp", "gedit", ["/tmp/notes.txt"]]]);
  });

  test("screenshot returns image content and updates the session", async () => {
    const session: McpToolSession = {};
    const seen: { options: CaptureOptions | null } = { options: null };
    const result = await callMcpTool("screenshot", {}, deps({
      session,
      capture: async (options) => {
        seen.options = options;
        return shot;
      },
    }));
    expect(result.isError).toBeUndefined();
    expect(result.content[0]).toEqual({ type: "image", data: "AAAA", mimeType: "image/jpeg" });
    expect(result.content[1]).toEqual({ type: "text", text: "Monitor eDP-1 1920x1080 scale 1.25" });
    expect(session).toEqual({ monitor, screenshotWidth: 1920, screenshotHeight: 1080 });
    expect(seen.options?.blockedApps).toContain("keepassxc");
  });

  test("screenshot and actions follow the active window's monitor on multi-monitor layouts", async () => {
    const monitors = [
      { id: 0, name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true },
      { id: 1, name: "HDMI-A-1", width: 2560, height: 1440, scale: 1, x: -2560, y: 0, focused: false },
    ];
    const active = { at: [-2400, 120], size: [900, 700], monitor: 1, class: "tk", initialClass: "tk", title: "Test" };
    const run: RunCommand = async (cmd, args) => {
      if (cmd === "hyprctl" && args[0] === "monitors") {
        return { code: 0, stdout: JSON.stringify(monitors), stderr: "", timedOut: false };
      }
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return { code: 0, stdout: JSON.stringify(active), stderr: "", timedOut: false };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    const session: McpToolSession = {};
    let seenOptions: CaptureOptions | null = null;
    const getSeenOptions = (): CaptureOptions | null => seenOptions;
    const result = await callMcpTool(
      "screenshot",
      {},
      deps({
        run,
        session,
        capture: async (options) => {
          seenOptions = options;
          return {
            dataUrl: "data:image/jpeg;base64,AAAA",
            mime: "image/jpeg",
            width: 2560,
            height: 1440,
            bytes: 3,
            monitor: options.monitor!,
          };
        },
      }),
    );
    expect(result.isError).toBeUndefined();
    expect(getSeenOptions()?.monitor?.name).toBe("HDMI-A-1");
    expect(session.monitor?.name).toBe("HDMI-A-1");
    expect(result.content[1]).toEqual({ type: "text", text: "Monitor HDMI-A-1 2560x1440 scale 1" });

    const calls: unknown[][] = [];
    const click = await callMcpTool("click", { x: 100, y: 100 }, deps({ run, session, actuator: fakeActuator(calls) }));
    expect(click.isError).toBeUndefined();
    expect(calls[0]).toEqual(["click", -2460, 100, "left"]);
  });

  test("same-session screenshots re-resolve the active window monitor and update the session", async () => {
    const monitors = [
      { id: 0, name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true },
      { id: 1, name: "HDMI-A-1", width: 2560, height: 1440, scale: 1, x: -2560, y: 0, focused: false },
    ];
    const activeWindows = [
      { at: [100, 100], size: [800, 600], monitor: 0, class: "tk", initialClass: "tk", title: "One" },
      { at: [-2400, 120], size: [900, 700], monitor: 1, class: "tk", initialClass: "tk", title: "Two" },
    ];
    let activeMonitorId = 0;
    const run: RunCommand = async (cmd, args) => {
      if (cmd === "hyprctl" && args[0] === "monitors") {
        return { code: 0, stdout: JSON.stringify(monitors), stderr: "", timedOut: false };
      }
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return { code: 0, stdout: JSON.stringify(activeWindows[activeMonitorId]), stderr: "", timedOut: false };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    const session: McpToolSession = {};
    const seenMonitors: string[] = [];
    const capture = async (options: CaptureOptions): Promise<Screenshot> => {
      const m = options.monitor!;
      seenMonitors.push(m.name);
      return { dataUrl: "data:image/jpeg;base64,AAAA", mime: "image/jpeg", width: m.width, height: m.height, bytes: 3, monitor: m };
    };

    const first = await callMcpTool("screenshot", {}, deps({ run, session, capture }));
    expect(first.isError).toBeUndefined();
    expect(seenMonitors).toEqual(["eDP-1"]);
    expect(session.monitor?.name).toBe("eDP-1");

    activeMonitorId = 1;
    const second = await callMcpTool("screenshot", {}, deps({ run, session, capture }));
    expect(second.isError).toBeUndefined();
    expect(seenMonitors).toEqual(["eDP-1", "HDMI-A-1"]);
    expect(session.monitor?.name).toBe("HDMI-A-1");
    expect(session.screenshotWidth).toBe(2560);
    expect(session.screenshotHeight).toBe(1440);
    expect(second.content[1]).toEqual({ type: "text", text: "Monitor HDMI-A-1 2560x1440 scale 1" });

    // Actions keep using the cached last-screenshot monitor even if the active window moves again.
    activeMonitorId = 0;
    const calls: unknown[][] = [];
    const click = await callMcpTool("click", { x: 100, y: 100 }, deps({ run, session, actuator: fakeActuator(calls) }));
    expect(click.isError).toBeUndefined();
    expect(calls[0]).toEqual(["click", -2460, 100, "left"]);
  });

  test("window-mode screenshot stores the synthetic window monitor for later actions", async () => {
    const monitors = [
      { id: 0, name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true },
      { id: 1, name: "HDMI-A-1", width: 2560, height: 1440, scale: 1, x: -2560, y: 0, focused: false },
    ];
    const run: RunCommand = async (cmd, args) => {
      if (cmd === "hyprctl" && args[0] === "monitors") {
        return { code: 0, stdout: JSON.stringify(monitors), stderr: "", timedOut: false };
      }
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return {
          code: 0,
          stdout: JSON.stringify({ at: [-2300, 70], size: [1000, 700], monitor: 1, class: "tk", initialClass: "tk", title: "Test" }),
          stderr: "",
          timedOut: false,
        };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    const cfg = defaultConfig();
    cfg.capture.mode = "window";
    const session: McpToolSession = {};
    const synthetic: Monitor = { name: "window", width: 1000, height: 700, scale: 1, x: -2300, y: 70, focused: true };
    const result = await callMcpTool(
      "screenshot",
      {},
      deps({
        run,
        config: cfg,
        session,
        capture: async (options) => {
          expect(options.monitor?.name).toBe("HDMI-A-1");
          return { dataUrl: "data:image/jpeg;base64,AAAA", mime: "image/jpeg", width: 1000, height: 700, bytes: 3, monitor: synthetic };
        },
      }),
    );
    expect(result.isError).toBeUndefined();
    expect(session.monitor).toEqual(synthetic);
    const calls: unknown[][] = [];
    await callMcpTool("click", { x: 500, y: 350 }, deps({ run, config: cfg, session, actuator: fakeActuator(calls) }));
    expect(calls[0]).toEqual(["click", -1800, 420, "left"]);
  });

  test("pinned capture.monitor wins over the active window in MCP sessions", async () => {
    const monitors = [
      { id: 0, name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true },
      { id: 1, name: "HDMI-A-1", width: 2560, height: 1440, scale: 1, x: -2560, y: 0, focused: false },
    ];
    const run: RunCommand = async (cmd, args) => {
      if (cmd === "hyprctl" && args[0] === "monitors") {
        return { code: 0, stdout: JSON.stringify(monitors), stderr: "", timedOut: false };
      }
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return { code: 0, stdout: JSON.stringify({ at: [-2400, 120], size: [900, 700], monitor: 1 }), stderr: "", timedOut: false };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    const cfg = defaultConfig();
    cfg.capture.monitor = "eDP-1";
    const calls: unknown[][] = [];
    const session: McpToolSession = {};
    const result = await callMcpTool("move_mouse", { x: 960, y: 540 }, deps({ run, config: cfg, session, actuator: fakeActuator(calls) }));
    expect(result.isError).toBeUndefined();
    expect(session.monitor?.name).toBe("eDP-1");
    expect(calls[0]).toEqual(["moveTo", 768, 432]);
  });

  test("capture failure becomes an isError result, not a throw", async () => {
    const result = await callMcpTool("screenshot", {}, deps({ capture: async () => { throw new Error("grim screenshot failed"); } }));
    expect(result.isError).toBe(true);
    expect(result.content[0]).toEqual({ type: "text", text: "Error: grim screenshot failed" });
  });

  test("actuator failure becomes an isError result", async () => {
    const result = await callMcpTool("type_text", { text: "hello" }, deps({ actuator: fakeActuator([], true) }));
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain("Error: type exploded");
  });

  test("unknown or non-exposed tools are rejected", async () => {
    for (const name of ["finish", "annotate", "request_approval", "nope"]) {
      const result = await callMcpTool(name, {}, deps());
      expect(result.isError).toBe(true);
      expect((result.content[0] as { text: string }).text).toContain("unknown tool");
    }
  });
});
