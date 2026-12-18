import { describe, expect, test } from "bun:test";
import { LATEST_PROTOCOL_VERSION, runMcpServer } from "../src/mcp";
import type { McpServerOptions } from "../src/mcp";
import type { McpToolDefinition } from "../src/mcp-tools";

const tools: McpToolDefinition[] = [
  { name: "screenshot", description: "Capture the screen", inputSchema: { type: "object", properties: {} } },
];

async function session(chunks: Array<string | Uint8Array>, options: Partial<McpServerOptions> = {}) {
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
    expect(response.result.serverInfo.name).toBe("omarchy-dive");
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

  test("multibyte UTF-8 split across chunks is decoded intact", async () => {
    const calls: unknown[][] = [];
    const line = JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "screenshot", arguments: { text: "café" } } }) + "\n";
    const bytes = Buffer.from(line, "utf8");
    const split = bytes.indexOf(Buffer.from("é")) + 1; // split inside the 2-byte é
    await session([bytes.subarray(0, split), bytes.subarray(split)], {
      callTool: async (name, args) => { calls.push([name, args]); return { content: [{ type: "text", text: "ok" }] }; },
    });
    expect(calls[0]).toEqual(["screenshot", { text: "café" }]);
  });

  test("a throwing callTool becomes an internal error response", async () => {
    const responses = await session([JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "screenshot", arguments: {} } }) + "\n"], {
      callTool: async () => { throw new Error("boom"); },
    });
    expect(responses[0].error.code).toBe(-32603);
    expect(responses[0].error.message).toContain("boom");
  });
});
