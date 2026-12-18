# OpenDive MCP server for OpenCode — design

Date: 2026-12-18
Status: approved (short design)
Author: OpenCode session (SubQ Savant 1.4) + Aymen

## Intent

Let OpenCode (or any MCP client) drive the desktop through OpenDive: see the
screen and act on it (click, type, keys, scroll, drag, launch apps) while the
user works in an interactive OpenCode session.

## Goals

- A local stdio MCP server shipped inside OpenDive: `opendive mcp`.
- Reuse the existing computer-use core: `Actuator` (hyprctl cursor, ydotool
  click/type/key/scroll/drag, app launch) and `captureScreen` +
  `pixelToLayout` from `src/screen.ts`, with `loadConfig()` for capture
  settings.
- Tools: `screenshot`, `click`, `move_mouse`, `type_text`, `press_key`,
  `scroll`, `drag`, `open_app`, `wait`.
- Coordinates are screenshot pixels, converted to layout coordinates through
  the monitor of the last screenshot (fallback: the focused monitor).
- `screenshot` returns MCP image content (JPEG base64) plus monitor and size
  metadata as text.
- Wire into OpenCode through its `mcp` config section.

## Non-goals

- HUD feedback / annotations (`annotate`, `clear_annotations`).
- Daemon changes or daemon-backed MCP; no voice, no model loop.
- OpenDive's Allow/Deny confirmation gate in v1: it exists for unsupervised
  voice tasks; in an interactive session the user is present. OpenCode's own
  configuration can gate the server.
- Continuous screen streaming; every capture is on demand.
- New multi-monitor logic beyond what `src/screen.ts` already does.

## Constraints

- Zero runtime dependencies (OpenDive policy): hand-rolled JSON-RPC 2.0 over
  stdio, newline-delimited, implemented with Bun/TypeScript only.
- Bun 1.4.4 runtime; tests run with `bun test`.
- Linux/Wayland/Hyprland only, like the rest of OpenDive.

## Approaches considered

1. **Standalone stdio MCP server (`opendive mcp`)** driving the actuator and
   capture directly. Simple, independent of the daemon, no shared state.
   **Chosen.**
2. **Daemon-backed MCP**: route tool calls through the running daemon's
   control socket. Gets HUD visibility and the safety gate, but requires new
   daemon commands, the daemon + HUD to be running, and its Allow/Deny flow
   would block an interactive session. Rejected for v1; can layer on later.

## Design

- `src/mcp.ts`: MCP server loop. Reads JSON-RPC messages from stdin
  (newline-delimited), writes responses to stdout, logs to stderr only
  (stdout is protocol). Handles `initialize` (protocol version negotiation,
  server info), `notifications/initialized`, `ping`, `tools/list`,
  `tools/call`, unknown methods (JSON-RPC error -32601), and exits cleanly on
  stdin close.
- Tool schemas are defined for MCP (`name`, `description`, `inputSchema`) and
  dispatched to the existing `executeToolCall` from `src/tools.ts` where
  possible, adapting MCP arguments to the `ToolCall` shape and building a
  `ToolContext` from the actuator, the last captured monitor, and the capture
  dimensions. `finish` and `request_approval` are not exposed; `annotate` /
  `clear_annotations` are not exposed (HUD-only).
- A small session context caches the last screenshot's monitor and
  dimensions. `screenshot` refreshes it. Action tools use it; if no
  screenshot has been taken yet, monitor geometry is resolved through
  `getMonitors` + `pickMonitor`.
- Tool results: text content for actions; `screenshot` returns
  `[{type: "image", data, mimeType}, {type: "text", text}]`. Tool failures
  return `isError: true` with the message, never crash the server.
- `src/cli.ts`: add the `mcp` subcommand to the help text and dispatch.
- Docs: README section "MCP server (OpenCode)" with the config snippet;
  `docs/e2e.md` manual test notes.

## OpenCode wiring

```jsonc
"mcp": {
  "servers": {
    "opendive": {
      "type": "local",
      "command": ["opendive", "mcp"]
    }
  }
}
```

## Left to the builder

- Exact JSON-RPC/protocol-version details and message framing.
- Whether tool schemas are shared with `TOOL_SCHEMAS` (converted) or defined
  natively for MCP.
- Test fixtures for screen capture (fake `run` command, as in existing
  `tests/screen.test.ts`).
- Optional post-action screenshot (`capture: true`) may be added after live
  testing; not in v1.
