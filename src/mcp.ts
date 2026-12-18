import { Actuator } from "./actuator";
import { loadConfig } from "./config";
import { MCP_TOOL_DEFINITIONS, McpToolDefinition, McpToolResult, McpToolSession, callMcpTool } from "./mcp-tools";

export const LATEST_PROTOCOL_VERSION = "2025-06-18";
export const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"];

export interface McpServerOptions {
  input?: AsyncIterable<string | Uint8Array>;
  output?: { write: (chunk: string) => unknown };
  callTool?: (name: string, args: Record<string, unknown>) => Promise<McpToolResult>;
  tools?: McpToolDefinition[];
  serverInfo?: { name: string; version: string };
}

type JsonRpcId = string | number;

interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: JsonRpcId | null;
  method?: unknown;
  params?: unknown;
}

function defaultCallTool(): (name: string, args: Record<string, unknown>) => Promise<McpToolResult> {
  const actuator = new Actuator();
  const config = loadConfig();
  const session: McpToolSession = {};
  return (name, args) => callMcpTool(name, args, { actuator, config, session });
}

export async function runMcpServer(options: McpServerOptions = {}): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const tools = options.tools ?? MCP_TOOL_DEFINITIONS;
  const serverInfo = options.serverInfo ?? { name: "omarchy-dive", version: "0.1.0" };
  const callTool = options.callTool ?? defaultCallTool();

  const write = (message: Record<string, unknown>): void => {
    output.write(JSON.stringify(message) + "\n");
  };

  const fail = (id: JsonRpcId | null, code: number, message: string): void => {
    write({ jsonrpc: "2.0", id, error: { code, message } });
  };

  const handle = async (line: string): Promise<void> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      fail(null, -32700, "Parse error");
      return;
    }
    const message = parsed as JsonRpcMessage | null;
    if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      fail(message?.id ?? null, -32600, "Invalid Request");
      return;
    }
    if (message.id === undefined || message.id === null) return; // notifications need no response
    const id = message.id;
    try {
      switch (message.method) {
        case "initialize": {
          const params = (message.params ?? {}) as { protocolVersion?: unknown };
          const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : undefined;
          const protocolVersion = requested && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
          write({
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion,
              capabilities: { tools: {} },
              serverInfo,
              instructions: "Desktop control. Call screenshot first; click, drag and move_mouse coordinates are pixels of the last screenshot.",
            },
          });
          return;
        }
        case "ping": {
          write({ jsonrpc: "2.0", id, result: {} });
          return;
        }
        case "tools/list": {
          write({ jsonrpc: "2.0", id, result: { tools } });
          return;
        }
        case "tools/call": {
          const params = (message.params ?? {}) as { name?: unknown; arguments?: unknown };
          if (typeof params.name !== "string" || !params.name) {
            fail(id, -32602, "tools/call requires a tool name");
            return;
          }
          const args = params.arguments ?? {};
          if (!args || typeof args !== "object" || Array.isArray(args)) {
            fail(id, -32602, "tool arguments must be an object");
            return;
          }
          if (!tools.some((tool) => tool.name === params.name)) {
            fail(id, -32602, "unknown tool: " + params.name);
            return;
          }
          const result = await callTool(params.name, args as Record<string, unknown>);
          write({ jsonrpc: "2.0", id, result });
          return;
        }
        default:
          fail(id, -32601, "Method not found: " + message.method);
      }
    } catch (caught) {
      fail(id, -32603, caught instanceof Error ? caught.message : String(caught));
    }
  };

  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of input) {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) await handle(line);
      newline = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  const trailing = buffer.trim();
  if (trailing) await handle(trailing);
}
