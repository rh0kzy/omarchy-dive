import { describe, expect, test } from "bun:test";
import { ModelApiError, chatCompletion } from "../src/chat";
import { defaultConfig } from "../src/config";

describe("chat dispatcher", () => {
  test("routes openai-compatible providers to the OpenAI adapter", async () => {
    const cfg = { ...defaultConfig(), provider: "openai" as const, apiBaseUrl: "https://api.openai.com/v1", model: "gpt-test" };
    let seenUrl = "";
    const fetchImpl = (async (url: string) => {
      seenUrl = String(url);
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }] }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const result = await chatCompletion({
      config: cfg,
      token: "k",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      sessionId: "s",
      fetchImpl,
    });
    expect(seenUrl).toBe("https://api.openai.com/v1/chat/completions");
    expect(result.content).toBe("ok");
  });

  test("routes anthropic providers to the Anthropic adapter", async () => {
    const cfg = { ...defaultConfig(), provider: "anthropic" as const, apiBaseUrl: "https://api.anthropic.com/v1", model: "claude-test" };
    let seenUrl = "";
    const fetchImpl = (async (url: string) => {
      seenUrl = String(url);
      return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const result = await chatCompletion({
      config: cfg,
      token: "k",
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      sessionId: "s",
      fetchImpl,
    });
    expect(seenUrl).toBe("https://api.anthropic.com/v1/messages");
    expect(result.content).toBe("ok");
  });
});
