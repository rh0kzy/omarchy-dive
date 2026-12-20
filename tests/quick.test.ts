import { describe, expect, test } from "bun:test";
import { type ChatCallOptions, type ChatResult, type chatCompletion } from "../src/chat";
import { defaultConfig } from "../src/config";
import type { RunCommand } from "../src/exec";
import { cleanDictation, readSelectionText, rewriteDictation } from "../src/quick";

function stubChat(content: string, onCall?: (opts: ChatCallOptions) => void): typeof chatCompletion {
  return (async (opts: ChatCallOptions): Promise<ChatResult> => {
    onCall?.(opts);
    return {
      content,
      toolCalls: [],
      finishReason: "stop",
      assistantMessage: { role: "assistant", content },
    };
  }) as unknown as typeof chatCompletion;
}

describe("quick helpers", () => {
  test("cleanDictation asks for cleaned text only with no tools", async () => {
    let seen: ChatCallOptions | null = null;
    const chat = stubChat("  Hello there.\n", (opts) => {
      seen = opts;
    });
    const out = await cleanDictation({ text: "hello there", config: defaultConfig(), token: "t", chat });
    expect(out).toBe("Hello there.");
    expect(seen!.tools).toEqual([]);
    expect(seen!.maxTokens).toBe(2048);
    expect(seen!.sessionId.startsWith("omarchy-dive-quick-")).toBe(true);
    const system = String(seen!.messages[0].content);
    const user = seen!.messages[1].content;
    expect(system).toMatch(/clean up dictated text/i);
    expect(user).toBe("hello there");
  });

  test("rewriteDictation includes source text and instruction", async () => {
    let seen: ChatCallOptions | null = null;
    const chat = stubChat("  Short reply.  ", (opts) => {
      seen = opts;
    });
    const out = await rewriteDictation({
      text: "original long reply",
      instruction: "make it shorter",
      config: defaultConfig(),
      token: null,
      chat,
    });
    expect(out).toBe("Short reply.");
    expect(seen!.tools).toEqual([]);
    expect(seen!.maxTokens).toBe(2048);
    const system = String(seen!.messages[0].content);
    const user = String(seen!.messages[1].content);
    expect(system).toMatch(/rewrite/i);
    expect(user).toContain("original long reply");
    expect(user).toContain("make it shorter");
    expect(user).not.toContain("image_url");
  });

  test("readSelectionText prefers primary selection", async () => {
    const calls: string[][] = [];
    const run = (async (cmd: string, args: string[]) => {
      calls.push([cmd, ...args]);
      return { code: 0, stdout: " selected text \n", stderr: "", timedOut: false };
    }) as RunCommand;
    expect(await readSelectionText(run)).toBe("selected text");
    expect(calls[0]).toEqual(["wl-paste", "--primary", "--no-newline"]);
    expect(calls.length).toBe(1);
  });

  test("readSelectionText falls back to clipboard and returns empty on failure", async () => {
    const calls: string[][] = [];
    let mode: "fallback" | "fail" = "fallback";
    const run = (async (cmd: string, args: string[]) => {
      calls.push([cmd, ...args]);
      if (args.includes("--primary")) return { code: 1, stdout: "", stderr: "", timedOut: false };
      if (mode === "fallback") return { code: 0, stdout: " copied text \n", stderr: "", timedOut: false };
      return { code: 1, stdout: "", stderr: "", timedOut: false };
    }) as RunCommand;
    expect(await readSelectionText(run)).toBe("copied text");
    expect(calls[1]).toEqual(["wl-paste", "--no-newline"]);
    mode = "fail";
    expect(await readSelectionText(run)).toBe("");
    const timedOut = (async () => ({ code: 0, stdout: "ignored", stderr: "", timedOut: true })) as RunCommand;
    expect(await readSelectionText(timedOut)).toBe("");
  });

  test("quick helpers reject empty model output", async () => {
    const chat = stubChat("   \n");
    await expect(
      cleanDictation({ text: "hello", config: defaultConfig(), token: "t", chat }),
    ).rejects.toThrow("Quick write model returned empty text");
    await expect(
      rewriteDictation({ text: "x", instruction: "y", config: defaultConfig(), token: "t", chat }),
    ).rejects.toThrow("Quick write model returned empty text");
  });

  test("forwards usage to onUsage and swallows onUsage errors", async () => {
    const usage = { prompt_tokens: 6, completion_tokens: 2, total_tokens: 8 };
    const chatWithUsage = (async () => ({
      content: " cleaned ",
      toolCalls: [],
      finishReason: "stop",
      assistantMessage: { role: "assistant", content: " cleaned " },
      usage,
    })) as unknown as typeof chatCompletion;

    const cleanedUsages: unknown[] = [];
    expect(
      await cleanDictation({
        text: "hello",
        config: defaultConfig(),
        token: "t",
        chat: chatWithUsage,
        onUsage: (value) => cleanedUsages.push(value),
      }),
    ).toBe("cleaned");
    expect(cleanedUsages).toEqual([usage]);

    const rewrittenUsages: unknown[] = [];
    expect(
      await rewriteDictation({
        text: "original",
        instruction: "shorten",
        config: defaultConfig(),
        token: "t",
        chat: chatWithUsage,
        onUsage: (value) => {
          rewrittenUsages.push(value);
          throw new Error("usage callback broke");
        },
      }),
    ).toBe("cleaned");
    expect(rewrittenUsages).toEqual([usage]);
  });
});
