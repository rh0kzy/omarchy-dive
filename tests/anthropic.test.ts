import { describe, expect, test } from "bun:test";
import { chatCompletionAnthropic } from "../src/anthropic";
import { ModelApiError } from "../src/chat";
import type { ChatMessage, ToolSchema } from "../src/chat";
import { defaultConfig } from "../src/config";

const tools: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "click",
      description: "Click",
      parameters: { type: "object", properties: { x: { type: "integer" } }, required: ["x"] },
    },
  },
];
const cfg = {
  ...defaultConfig(),
  provider: "anthropic" as const,
  apiBaseUrl: "https://api.anthropic.com/v1",
  model: "claude-test",
};

describe("anthropic adapter", () => {
  test("sends system, tools, image blocks, and auth headers to /messages", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: any = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seenUrl = String(url);
      seenHeaders = init.headers as Record<string, string>;
      seenBody = JSON.parse(String(init.body));
      return new Response(
        JSON.stringify({ content: [{ type: "text", text: "Hello" }], stop_reason: "end_turn", usage: { input_tokens: 1 } }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const messages: ChatMessage[] = [
      { role: "system", content: "You are Omarchy Dive." },
      {
        role: "user",
        content: [
          { type: "text", text: "Look" },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
        ],
      },
    ];
    const result = await chatCompletionAnthropic({
      config: cfg,
      token: "ak",
      messages,
      tools,
      sessionId: "s",
      fetchImpl,
    });
    expect(seenUrl).toBe("https://api.anthropic.com/v1/messages");
    expect(seenHeaders["x-api-key"]).toBe("ak");
    expect(seenHeaders["anthropic-version"]).toBe("2023-06-01");
    expect(seenBody.model).toBe("claude-test");
    expect(seenBody.system).toBe("You are Omarchy Dive.");
    expect(seenBody.tools[0]).toEqual({
      name: "click",
      description: "Click",
      input_schema: tools[0].function.parameters,
    });
    expect(seenBody.messages[0]).toEqual({
      role: "user",
      content: [
        { type: "text", text: "Look" },
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } },
      ],
    });
    expect(result).toMatchObject({ content: "Hello", toolCalls: [], finishReason: "end_turn" });
  });

  test("uses custom maxTokens when provided", async () => {
    let seenBody: any = null;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seenBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }), { status: 200 });
    }) as unknown as typeof fetch;
    await chatCompletionAnthropic({
      config: cfg,
      token: "ak",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      sessionId: "s",
      fetchImpl,
      maxTokens: 2048,
    });
    expect(seenBody.max_tokens).toBe(2048);
  });

  test("converts tool_use/tool_result and merges adjacent user blocks", async () => {
    let seenBody: any = null;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seenBody = JSON.parse(String(init.body));
      return new Response(
        JSON.stringify({
          content: [
            { type: "text", text: "ok" },
            { type: "tool_use", id: "tu1", name: "click", input: { x: 5 } },
          ],
          stop_reason: "tool_use",
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const messages: ChatMessage[] = [
      { role: "user", content: "click it" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "c1", type: "function", function: { name: "click", arguments: "{\"x\":1}" } }],
      },
      { role: "tool", tool_call_id: "c1", content: "clicked" },
      {
        role: "user",
        content: [
          { type: "text", text: "next screenshot" },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,BBBB" } },
        ],
      },
    ];
    const result = await chatCompletionAnthropic({
      config: cfg,
      token: "ak",
      messages,
      tools,
      sessionId: "s",
      fetchImpl,
    });
    expect(seenBody.messages).toHaveLength(3);
    expect(seenBody.messages[1]).toEqual({
      role: "assistant",
      content: [{ type: "tool_use", id: "c1", name: "click", input: { x: 1 } }],
    });
    expect(seenBody.messages[2].role).toBe("user");
    expect(seenBody.messages[2].content[0]).toEqual({
      type: "tool_result",
      tool_use_id: "c1",
      content: "clicked",
    });
    expect(seenBody.messages[2].content[1]).toEqual({ type: "text", text: "next screenshot" });
    expect(seenBody.messages[2].content[2].type).toBe("image");
    expect(result.toolCalls).toEqual([
      { id: "tu1", type: "function", function: { name: "click", arguments: "{\"x\":5}" } },
    ]);
    expect(result.content).toBe("ok");
  });

  test("surfaces HTTP errors without leaking the key", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: { message: "invalid x-api-key" } }), { status: 401 })) as unknown as typeof fetch;
    let error: unknown;
    try {
      await chatCompletionAnthropic({
        config: cfg,
        token: "very-secret",
        messages: [{ role: "user", content: "hi" }],
        tools: [],
        sessionId: "s",
        fetchImpl,
      });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ModelApiError);
    expect((error as Error).message).toContain("Anthropic API HTTP 401: invalid x-api-key");
    expect((error as Error).message).not.toContain("very-secret");
  });
});
