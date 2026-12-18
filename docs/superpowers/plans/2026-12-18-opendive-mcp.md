# OpenDive MCP Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `opendive mcp` — a zero-dependency stdio MCP server that lets OpenCode (or any MCP client) see the screen and drive mouse/keyboard through OpenDive's existing computer-use core.

**Architecture:** A thin MCP protocol loop (`src/mcp.ts`) over newline-delimited JSON-RPC 2.0 on stdin/stdout, plus a tool layer (`src/mcp-tools.ts`) that exposes `screenshot` natively and adapts the existing `TOOL_SCHEMAS`/`executeToolCall` from `src/tools.ts` for actions. The tool layer keeps a small session cache of the last screenshot's monitor and pixel dimensions so screenshot-pixel coordinates map correctly through the existing `pixelToLayout`.

**Tech Stack:** Bun 1.4.4, TypeScript, zero runtime dependencies. Reuses `Actuator` (`src/actuator.ts`), `captureScreen` / `getMonitors` / `pickMonitor` / `pixelToLayout` (`src/screen.ts`), `executeToolCall` / `TOOL_SCHEMAS` (`src/tools.ts`), `loadConfig` (`src/config.ts`).

**Spec:** `docs/superpowers/specs/2026-12-18-opendive-mcp-design.md`

## Global Constraints

- Zero runtime dependencies: no npm packages, no MCP SDK. Hand-rolled JSON-RPC only.
- Bun 1.4.4 runtime; all tests run with `bun test`.
- In MCP mode, **stdout is the protocol channel**: never `console.log` there. Diagnostics go to `console.error` / stderr.
- Linux / Wayland / Hyprland only, like the rest of OpenDive.
- Code style follows the repo: double quotes, semicolons, explicit types, string concatenation with `+`.
- Conventional commit messages (`feat(mcp): ...`, `docs: ...`).
- Coordinates in tool arguments are pixels of the last screenshot; conversion uses `pixelToLayout(monitor, x, y)`.
- Screenshot size cap: `config.maxScreenshotBytes`; capture settings: `config.capture`.
- MCP protocol versions supported: `2024-11-05`, `2025-03-26`, `2025-06-18` (latest). Unknown requested versions fall back to the latest.

## Review Focus

- **Scaled / multi-monitor coordinates:** clicking a screenshot pixel on a scale-1.25 or offset monitor must land exactly at `monitor.x + round(px / scale)`. Pinned in Task 1 tests.
- **Window-capture dimensions:** in `capture.mode: "window"` the screenshot is smaller than the monitor; clicks must use the last screenshot's pixel dimensions, not monitor dimensions. Pinned in Task 1.
- **Tool failures keep the server alive:** grim missing, hyprctl failing, ydotool failing must come back as `isError` tool results, never crash the loop or kill the session. Pinned in Task 1 and Task 2.
- **stdout purity:** any stray log line on stdout corrupts the protocol. Verified by the Task 3 stdio smoke test (output must be exactly parseable JSON lines).
- **Partial / malformed input:** messages split across chunks, several per chunk, invalid JSON, and notifications must be handled without desync. Pinned in Task 2.

---

### Task 1: MCP tool layer

**Files:**
- Create: `src/mcp-tools.ts`
- Test: `tests/mcp-tools.test.ts`

**Interfaces:**
- Consumes: `Actuator` from `./actuator`; `Monitor`, `Screenshot`, `CaptureOptions`, `captureScreen`, `getMonitors`, `pickMonitor` from `./screen`; `Config` from `./config`; `executeToolCall`, `TOOL_SCHEMAS`, `ToolContext` from `./tools`; `RunCommand` from `./exec`.
- Produces:
  - `type McpContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }`
  - `interface McpToolDefinition { name: string; description: string; inputSchema: Record<string, unknown> }`
  - `interface McpToolResult { content: McpContent[]; isError?: boolean }`
  - `interface McpToolSession { monitor?: Monitor; screenshotWidth?: number; screenshotHeight?: number }`
  - `interface McpToolDeps { actuator: Actuator; config: Config; run?: RunCommand; sleep?: (ms: number) => Promise<void>; capture?: (options: CaptureOptions) => Promise<Screenshot>; session?: McpToolSession }`
  - `const MCP_TOOL_DEFINITIONS: McpToolDefinition[]`
  - `async function callMcpTool(name: string, args: Record<string, unknown>, deps: McpToolDeps): Promise<McpToolResult>`

- [ ] **Step 1: Write the failing tests**

Create `tests/mcp-tools.test.ts`:

```ts
import { describe, expect, test } from "bun:test";
import { callMcpTool, MCP_TOOL_DEFINITIONS } from "../src/mcp-tools";
import type { McpToolDeps, McpToolSession } from "../src/mcp-tools";
import type { Actuator } from "../src/actuator";
import { defaultConfig } from "../src/config";
import type { RunCommand } from "../src/exec";
import type { Monitor, Screenshot } from "../src/screen";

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

  test("screenshot returns image content and updates the session", async () => {
    const session: McpToolSession = {};
    const result = await callMcpTool("screenshot", {}, deps({ session, capture: async () => shot }));
    expect(result.isError).toBeUndefined();
    expect(result.content[0]).toEqual({ type: "image", data: "AAAA", mimeType: "image/jpeg" });
    expect(result.content[1]).toEqual({ type: "text", text: "Monitor eDP-1 1920x1080 scale 1.25" });
    expect(session).toEqual({ monitor, screenshotWidth: 1920, screenshotHeight: 1080 });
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd ~/Projects/OpenDive && bun test tests/mcp-tools.test.ts`
Expected: FAIL — `Cannot find module "../src/mcp-tools"`.

- [ ] **Step 3: Implement `src/mcp-tools.ts`**

Structure:

```ts
import { Actuator } from "./actuator";
import { Config } from "./config";
import { RunCommand } from "./exec";
import { CaptureOptions, Monitor, Screenshot, captureScreen, getMonitors, pickMonitor } from "./screen";
import { TOOL_SCHEMAS, ToolContext, executeToolCall } from "./tools";

export type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  content: McpContent[];
  isError?: boolean;
}

export interface McpToolSession {
  monitor?: Monitor;
  screenshotWidth?: number;
  screenshotHeight?: number;
}

export interface McpToolDeps {
  actuator: Actuator;
  config: Config;
  run?: RunCommand;
  sleep?: (ms: number) => Promise<void>;
  capture?: (options: CaptureOptions) => Promise<Screenshot>;
  session?: McpToolSession;
}

const ACTION_TOOLS = new Set(["click", "move_mouse", "type_text", "press_key", "scroll", "drag", "open_app", "wait"]);

const SCREENSHOT_TOOL: McpToolDefinition = {
  name: "screenshot",
  description: "Capture the screen and return it as an image. Call this first, and again after actions, to see the screen. Coordinates for click, drag and move_mouse are pixels of this screenshot.",
  inputSchema: { type: "object", properties: {} },
};

export const MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  SCREENSHOT_TOOL,
  ...TOOL_SCHEMAS.filter((schema) => ACTION_TOOLS.has(schema.function.name)).map((schema) => ({
    name: schema.function.name,
    description: schema.function.description,
    inputSchema: schema.function.parameters,
  })),
];
```

`callMcpTool` behavior:
1. `const session = deps.session ?? {};` in a `try`.
2. If `name === "screenshot"`:
   - `monitor = session.monitor ?? pickMonitor(await getMonitors(deps.run), deps.config.capture.monitor)` (note: `getMonitors` accepts `undefined` run and defaults to `runCommand`).
   - `const capture = deps.capture ?? captureScreen;`
   - `const result = await capture({ config: deps.config.capture, maxBytes: deps.config.maxScreenshotBytes, run: deps.run, monitor });`
   - update `session.monitor / screenshotWidth / screenshotHeight` from the result.
   - text: `"Monitor " + result.monitor.name + " " + String(result.width) + "x" + String(result.height) + " scale " + String(result.monitor.scale)`
   - return image content first: `{ type: "image", data: result.dataUrl.replace(/^data:image\/jpeg;base64,/, ""), mimeType: result.mime }`, then the text.
3. Else if `ACTION_TOOLS.has(name)`:
   - ensure `session.monitor` (same fallback as above).
   - build `ToolContext`: `actuator: deps.actuator`, `monitor: session.monitor`, `screenshotWidth: session.screenshotWidth ?? monitor.width`, `screenshotHeight: session.screenshotHeight ?? monitor.height`, `annotations: []`, `sleep: deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)))`.
   - `const execution = await executeToolCall({ id: "mcp", type: "function", function: { name, arguments: JSON.stringify(args) } }, ctx);`
   - return `{ content: [{ type: "text", text: execution.output }], ...(execution.output.startsWith("Error:") ? { isError: true } : {}) }`.
4. Else throw `new Error("unknown tool: " + name)`.
5. Catch: return `{ content: [{ type: "text", text: "Error: " + (error instanceof Error ? error.message : String(error)) }], isError: true }`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd ~/Projects/OpenDive && bun test tests/mcp-tools.test.ts`
Expected: PASS (8 tests). Then `bun test` to confirm nothing else broke.

- [ ] **Step 5: Commit**

```bash
git add src/mcp-tools.ts tests/mcp-tools.test.ts
git commit -m "feat(mcp): add MCP tool layer reusing the computer-use core"
```

---

### Task 2: MCP stdio protocol server

**Files:**
- Create: `src/mcp.ts`
- Test: `tests/mcp.test.ts`

**Interfaces:**
- Consumes: `MCP_TOOL_DEFINITIONS`, `McpToolDefinition`, `McpToolResult`, `McpToolSession`, `callMcpTool` from `./mcp-tools`; `Actuator` from `./actuator`; `loadConfig` from `./config`.
- Produces:
  - `const LATEST_PROTOCOL_VERSION = "2025-06-18"`
  - `const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"]`
  - `interface McpServerOptions { input?: AsyncIterable<string | Uint8Array>; output?: { write: (chunk: string) => unknown }; callTool?: (name: string, args: Record<string, unknown>) => Promise<McpToolResult>; tools?: McpToolDefinition[]; serverInfo?: { name: string; version: string } }`
  - `async function runMcpServer(options: McpServerOptions = {}): Promise<void>`

- [ ] **Step 1: Write the failing tests**

Create `tests/mcp.test.ts`:

```ts
import { describe, expect, test } from "bun:test";
import { LATEST_PROTOCOL_VERSION, runMcpServer } from "../src/mcp";
import type { McpServerOptions } from "../src/mcp";
import type { McpToolDefinition } from "../src/mcp-tools";

const tools: McpToolDefinition[] = [
  { name: "screenshot", description: "Capture the screen", inputSchema: { type: "object", properties: {} } },
];

async function session(chunks: string[], options: Partial<McpServerOptions> = {}) {
  const written: string[] = [];
  await runMcpServer({
    input: (async function* () {
      for (const chunk of chunks) yield chunk;
    })(),
    output: { write: (chunk: string) => { written.push(chunk); return true; } },
    callTool: async () => ({ content: [{ type: "text", text: "ok" }] }),
    tools,
    ...options,
  });
  return written.join("").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

const init = (id: number, version = LATEST_PROTOCOL_VERSION) => JSON.stringify({ jsonrpc: "2.0", id, method: "initialize", params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "test", version: "0" } } }) + "\n";

describe("mcp server", () => {
  test("initialize negotiates the protocol version and advertises tools", async () => {
    const [response] = await session([init(1)]);
    expect(response.id).toBe(1);
    expect(response.result.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
    expect(response.result.capabilities).toEqual({ tools: {} });
    expect(response.result.serverInfo.name).toBe("opendive");
  });

  test("unknown requested protocol versions fall back to the latest", async () => {
    const [response] = await session([init(1, "1999-01-01")]);
    expect(response.result.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
  });

  test("tools/list returns the registered tools", async () => {
    const [response] = await session([JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n"]);
    expect(response.result).toEqual({ tools });
  });

  test("tools/call dispatches with parsed arguments", async () => {
    const calls: unknown[][] = [];
    const responses = await session([JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "screenshot", arguments: { x: 1 } } }) + "\n"], {
      callTool: async (name, args) => { calls.push([name, args]); return { content: [{ type: "text", text: "done" }], isError: true }; },
    });
    expect(calls[0]).toEqual(["screenshot", { x: 1 }]);
    expect(responses[0].result).toEqual({ content: [{ type: "text", text: "done" }], isError: true });
  });

  test("unknown tools and methods return JSON-RPC errors", async () => {
    const responses = await session([
      JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope", arguments: {} } }) + "\n",
      JSON.stringify({ jsonrpc: "2.0", id: 5, method: "resources/list" }) + "\n",
    ]);
    expect(responses[0].error.code).toBe(-32602);
    expect(responses[1].error.code).toBe(-32601);
  });

  test("notifications produce no response and ping answers empty", async () => {
    const responses = await session([
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
      JSON.stringify({ jsonrpc: "2.0", id: 6, method: "ping" }) + "\n",
    ]);
    expect(responses.length).toBe(1);
    expect(responses[0].result).toEqual({});
  });

  test("invalid JSON is a parse error and the loop keeps going", async () => {
    const responses = await session(["{oops\n", JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" }) + "\n"]);
    expect(responses[0].error.code).toBe(-32700);
    expect(responses[1].id).toBe(7);
  });

  test("handles messages split across chunks and several per chunk", async () => {
    const first = JSON.stringify({ jsonrpc: "2.0", id: 8, method: "ping" });
    const second = JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" });
    const responses = await session([first.slice(0, 10), first.slice(10) + "\n" + second + "\n"]);
    expect(responses.map((r) => r.id)).toEqual([8, 9]);
  });

  test("a throwing callTool becomes an internal error response", async () => {
    const responses = await session([JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "screenshot", arguments: {} } }) + "\n"], {
      callTool: async () => { throw new Error("boom"); },
    });
    expect(responses[0].error.code).toBe(-32603);
    expect(responses[0].error.message).toContain("boom");
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd ~/Projects/OpenDive && bun test tests/mcp.test.ts`
Expected: FAIL — `Cannot find module "../src/mcp"`.

- [ ] **Step 3: Implement `src/mcp.ts`**

Structure:

```ts
import { Actuator } from "./actuator";
import { loadConfig } from "./config";
import { MCP_TOOL_DEFINITIONS, McpToolDefinition, McpToolResult, callMcpTool } from "./mcp-tools";

export const LATEST_PROTOCOL_VERSION = "2025-06-18";
export const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"];

export interface McpServerOptions {
  input?: AsyncIterable<string | Uint8Array>;
  output?: { write: (chunk: string) => unknown };
  callTool?: (name: string, args: Record<string, unknown>) => Promise<McpToolResult>;
  tools?: McpToolDefinition[];
  serverInfo?: { name: string; version: string };
}
```

`runMcpServer(options)`:
1. `const input = options.input ?? process.stdin;` `const output = options.output ?? process.stdout;` `const tools = options.tools ?? MCP_TOOL_DEFINITIONS;` `const serverInfo = options.serverInfo ?? { name: "opendive", version: "0.1.0" };`
2. `const callTool = options.callTool ?? makeDefaultCallTool();` where `makeDefaultCallTool()` builds the actuator, config and session **once** and returns `(name, args) => callMcpTool(name, args, { actuator, config, session })` — the session must survive across calls so the last screenshot's monitor/dimensions persist.
3. `const write = (message: unknown) => output.write(JSON.stringify(message) + "\n");`
4. `const handle = async (line: string) => { ... }` implementing:
   - parse JSON; on failure `write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })`.
   - reject non-objects / missing `jsonrpc: "2.0"` / non-string `method` with `-32600 Invalid Request`.
   - if `id === undefined`, treat as notification and return without responding.
   - `initialize`: `requested = params.protocolVersion` if string; `protocolVersion = requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION`; respond `{ protocolVersion, capabilities: { tools: {} }, serverInfo, instructions: "Desktop control. Call screenshot first; click/drag/move_mouse coordinates are pixels of the last screenshot." }`.
   - `ping`: `{}`.
   - `tools/list`: `{ tools }`.
   - `tools/call`: validate `params.name` is a non-empty string (`-32602`), `params.arguments` is a plain object or undefined (`-32602`), name exists in `tools` (`-32602` "unknown tool: ..."), then `write({ jsonrpc: "2.0", id, result: await callTool(name, args) })`.
   - default: `-32601` `"Method not found: " + method`.
   - wrap per-message handling in try/catch → `-32603` with the error message.
5. Read loop: buffer chunks as utf8 strings, split on `"\n"`, trim each line, skip empty, `await handle(line)`; flush a trailing non-empty line at end of input. Resolves when input ends.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd ~/Projects/OpenDive && bun test tests/mcp.test.ts && bun test`
Expected: PASS (9 tests) and the full suite green.

- [ ] **Step 5: Commit**

```bash
git add src/mcp.ts tests/mcp.test.ts
git commit -m "feat(mcp): add zero-dependency stdio JSON-RPC server"
```

---

### Task 3: CLI subcommand

**Files:**
- Modify: `src/cli.ts` (HELP text around lines 6-20; dispatch before the `daemon` branch around line 97)

**Interfaces:**
- Consumes: `runMcpServer` from `./mcp` (dynamic import).
- Produces: `opendive mcp` runs the server on stdio and returns 0 when stdin closes.

- [ ] **Step 1: Add the command**

In the HELP array, after the `doctor` line:

```
"  mcp               Run the MCP server on stdio (for OpenCode and other MCP clients)",
```

In `main()`:

```ts
if (command === "mcp") {
  const { runMcpServer } = await import("./mcp");
  await runMcpServer();
  return 0;
}
```

- [ ] **Step 2: Verify with a stdio smoke test**

Run:

```bash
cd ~/Projects/OpenDive
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | bun run src/cli.ts mcp
```

Expected: exactly two JSON lines; the first has `result.protocolVersion: "2025-06-18"` and `result.serverInfo.name: "opendive"`; the second has 9 tools starting with `screenshot`. No other output on stdout (stderr may be empty). Also run `bun run src/cli.ts help` and confirm the `mcp` line appears.

- [ ] **Step 3: Commit**

```bash
git add src/cli.ts
git commit -m "feat(cli): expose the mcp subcommand"
```

---

### Task 4: Documentation

**Files:**
- Modify: `README.md` (new section after `## Usage`)
- Modify: `docs/e2e.md` (new section at the end)

- [ ] **Step 1: README section**

Add `## MCP server (OpenCode)`:

- One paragraph: `opendive mcp` runs a local MCP server on stdio so an MCP client can drive the desktop through OpenDive's computer-use core.
- Tool list: `screenshot`, `click`, `move_mouse`, `type_text`, `press_key`, `scroll`, `drag`, `open_app`, `wait`. Coordinates are pixels of the last screenshot; call `screenshot` first.
- OpenCode config snippet (inside the existing `mcp.servers` shape):

```jsonc
"mcp": {
  "servers": {
    "opendive": { "type": "local", "command": ["opendive", "mcp"] }
  }
}
```

- A security note: these tools control the mouse and keyboard of your session; only connect trusted MCP clients.

- [ ] **Step 2: e2e doc section**

Add `## MCP server (OpenCode)` with:
- The stdio smoke command from Task 3 Step 2 and its expected output.
- A live check: with the server configured in OpenCode, restart OpenCode, ask the agent to take a screenshot; then `move_mouse` to the screen center and confirm with `hyprctl cursorpos` that the pointer is at `round(center / scale)`; then a click/type check on a harmless target (empty desktop area, or a scratch terminal opened with `open_app`).

- [ ] **Step 3: Commit**

```bash
git add README.md docs/e2e.md
git commit -m "docs: document the MCP server and OpenCode wiring"
```

---

### Task 5: Wire into OpenCode and verify live

**Files:**
- Modify: `~/.config/opencode/opencode.jsonc` (outside the repo; not committed)

- [ ] **Step 1: Check the binary is reachable**

Run: `command -v opendive`
Expected: `~/.local/bin/opendive` (a symlink into the repo). If missing, run `scripts/install.sh` or use the absolute path `["bun", "run", "~/Projects/OpenDive/src/cli.ts", "mcp"]` in the config instead.

- [ ] **Step 2: Back up and edit the config**

`cp ~/.config/opencode/opencode.jsonc ~/.config/opencode/opencode.jsonc.bak.$(date +%s)`, then add under `"mcp"` → `"servers"`:

```jsonc
"opendive": {
  "type": "local",
  "command": ["opendive", "mcp"]
},
```

- [ ] **Step 3: Verify OpenCode accepts the server**

Restart OpenCode and check the server's tools appear (they are listed as `opendive` MCP tools). If the JSONC edit breaks startup, restore the backup.

- [ ] **Step 4: Live check from a fresh OpenCode session (user-assisted)**

Ask the agent in a new session to: take a screenshot, move the mouse to the center, and report what it sees. Then a harmless click/type target. Confirm the pointer moves and the click lands where the screenshot showed.
