import { describe, expect, test } from "bun:test";
import { defaultConfig } from "../src/config";
import { chatCompletionOpenAI } from "../src/openai";
import { ModelApiError } from "../src/chat";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("chatCompletion", () => {
  test("sends required headers, image content, tools and parses tool calls", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenInit = init;
      return jsonResponse({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              content: null,
              reasoning_content: "thinking",
              tool_calls: [
                { id: "call_1", type: "function", function: { name: "finish", arguments: "{\"message\":\"pong\"}" } },
              ],
            },
          },
        ],
        usage: { total_tokens: 10 },
      });
    }) as typeof fetch;

    const result = await chatCompletionOpenAI({
      config: defaultConfig(),
      token: "test-token",
      sessionId: "session-1",
      messages: [
        { role: "system", content: "sys" },
        {
          role: "user",
          content: [
            { type: "text", text: "hi" },
            { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
          ],
        },
      ],
      tools: [{ type: "function", function: { name: "finish", description: "finish", parameters: { type: "object" } } }],
      fetchImpl,
    });

    expect(seenUrl).toBe("https://opencode.ai/inference/go/openai/v1/chat/completions");
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer test-token");
    expect(headers["x-opencode-session"]).toBe("session-1");
    const body = JSON.parse(String(seenInit?.body));
    expect(body.model).toBe("deepseek-v4.1-flash");
    expect(body.tool_choice).toBe("auto");
    expect(body.tools.length).toBe(1);
    expect(body.messages[1].content[1].image_url.url).toContain("data:image/jpeg");
    expect(result.toolCalls.length).toBe(1);
    expect(result.toolCalls[0].function.name).toBe("finish");
    expect(result.assistantMessage.tool_calls?.[0].id).toBe("call_1");
    expect(result.content).toBe("");
    expect(result.finishReason).toBe("tool_calls");
  });

  test("uses custom maxTokens when provided", async () => {
    let seenBody: any = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenBody = JSON.parse(String(init?.body));
      return jsonResponse({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }] });
    }) as typeof fetch;
    await chatCompletionOpenAI({
      config: defaultConfig(),
      token: "t",
      sessionId: "s",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      fetchImpl,
      maxTokens: 2048,
    });
    expect(seenBody.max_tokens).toBe(2048);
  });

  test("non-2xx responses throw ModelApiError with server message", async () => {
    const fetchImpl = (async () => jsonResponse({ error: { type: "MissingSessionID", message: "missing header" } }, 400)) as unknown as typeof fetch;
    await expect(
      chatCompletionOpenAI({
        config: defaultConfig(),
        token: "t",
        sessionId: "s",
        messages: [{ role: "user", content: "hi" }],
        tools: [],
        fetchImpl,
      }),
    ).rejects.toThrow("missing header");
  });

  test("already aborted signal rejects with AbortError without calling fetch", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return jsonResponse({});
    }) as unknown as typeof fetch;
    const controller = new AbortController();
    controller.abort();
    let caught: Error | undefined;
    try {
      await chatCompletionOpenAI({
        config: defaultConfig(),
        token: "t",
        sessionId: "s",
        messages: [{ role: "user", content: "hi" }],
        tools: [],
        signal: controller.signal,
        fetchImpl,
      });
    } catch (error) {
      caught = error as Error;
    }
    expect(caught?.name).toBe("AbortError");
    expect(caught instanceof ModelApiError).toBe(false);
    expect(called).toBe(false);
  });

  test("openai-compatible sends bearer token without OpenCode session header or reasoning_effort", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenInit = init;
      return jsonResponse({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }] });
    }) as typeof fetch;
    const config = { ...defaultConfig(), provider: "openai-compatible" as const, apiBaseUrl: "http://127.0.0.1:1234/v1", model: "local-vlm", apiKeyEnv: "LOCAL_KEY" };
    const result = await chatCompletionOpenAI({
      config,
      token: "local-key",
      sessionId: "session-1",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      fetchImpl,
    });
    expect(seenUrl).toBe("http://127.0.0.1:1234/v1/chat/completions");
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer local-key");
    expect(headers["x-opencode-session"]).toBeUndefined();
    const body = JSON.parse(String(seenInit?.body));
    expect(body.model).toBe("local-vlm");
    expect(body.reasoning_effort).toBeUndefined();
    expect(result.content).toBe("ok");
  });

  test("ollama works without token and omits Authorization header", async () => {
    let seenInit: RequestInit | undefined;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenInit = init;
      return jsonResponse({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }] });
    }) as typeof fetch;
    const config = { ...defaultConfig(), provider: "ollama" as const, apiBaseUrl: "http://127.0.0.1:11434/v1", model: "qwen", apiKeyEnv: "" };
    await chatCompletionOpenAI({
      config,
      token: null,
      sessionId: "session-1",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      fetchImpl,
    });
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(headers["x-opencode-session"]).toBeUndefined();
    expect(headers["Content-Type"]).toBe("application/json");
  });

  test("merges top-level cost into usage and preserves cost without usage", async () => {
    let callIndex = 0;
    const fetchImpl = (async () => {
      callIndex += 1;
      if (callIndex === 1) {
        return jsonResponse({
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
          cost: 0.003,
        });
      }
      return jsonResponse({
        choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
        total_cost: "0.0015",
      });
    }) as unknown as typeof fetch;
    const first = await chatCompletionOpenAI({
      config: defaultConfig(),
      token: "t",
      sessionId: "s",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      fetchImpl,
    });
    expect(first.usage).toMatchObject({
      prompt_tokens: 5,
      completion_tokens: 2,
      total_tokens: 7,
      cost: 0.003,
    });
    const second = await chatCompletionOpenAI({
      config: defaultConfig(),
      token: "t",
      sessionId: "s",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      fetchImpl,
    });
    expect(second.usage).toEqual({ total_cost: "0.0015" });
  });
});
