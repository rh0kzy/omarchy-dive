import { describe, expect, test } from "bun:test";
import { Agent } from "../src/agent";
import type { Actuator } from "../src/actuator";
import { defaultConfig } from "../src/config";
import type { ChatResult, ToolCall } from "../src/chat";
import type { Screenshot } from "../src/screen";

const monitor = { name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true };

function shot(dataUrl: string): Screenshot {
  return { dataUrl, mime: "image/jpeg", width: 1920, height: 1080, bytes: 10, monitor };
}

function toolResult(call: ToolCall): ChatResult {
  return {
    content: "",
    toolCalls: [call],
    finishReason: "tool_calls",
    assistantMessage: { role: "assistant", content: null, tool_calls: [call] },
  };
}

function call(name: string, args: unknown, id = "c1"): ToolCall {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

describe("Agent", () => {
  test("captures, calls model with image, executes click, refreshes screenshot, prunes old images, finishes", async () => {
    let captureCount = 0;
    let before = 0;
    let after = 0;
    const shots = [shot("data:image/jpeg;base64,ONE"), shot("data:image/jpeg;base64,TWO")];
    const actuatorCalls: unknown[][] = [];
    const fakeActuator = {
      click: async (...args: unknown[]) => actuatorCalls.push(["click", ...args]),
    } as unknown as Actuator;
    const chatCalls: Array<{ messages: any[]; tools: unknown; signal: AbortSignal }> = [];
    const responses = [
      toolResult(call("click", { x: 960, y: 540 })),
      toolResult(call("finish", { message: "clicked" }, "c2")),
    ];
    const chat = async (opts: { messages: any[]; tools: unknown; signal: AbortSignal }) => {
      chatCalls.push({
        messages: JSON.parse(JSON.stringify(opts.messages)),
        tools: opts.tools,
        signal: opts.signal,
      });
      const next = responses.shift();
      if (!next) throw new Error("unexpected chat call");
      return next;
    };
    const agent = new Agent({
      config: { ...defaultConfig(), maxSteps: 4 },
      token: "t",
      actuator: fakeActuator,
      capture: async () => shots[Math.min(captureCount++, shots.length - 1)],
      chat: chat as any,
      sleep: async () => {},
    });
    const actions: string[] = [];
    const annotationSnapshots: unknown[] = [];
    const result = await agent.run("Click the button", new AbortController().signal, {
      onAction: (a) => actions.push(a),
      onAnnotations: (a) => annotationSnapshots.push(a),
      onBeforeCapture: () => {
        before += 1;
      },
      onAfterCapture: () => {
        after += 1;
      },
    });
    expect(result).toEqual({ finalMessage: "clicked", steps: 2 });
    expect(actuatorCalls).toEqual([["click", 768, 432, "left"]]);
    expect(captureCount).toBe(2);
    expect(before).toBe(2);
    expect(after).toBe(2);
    expect(actions.length).toBeGreaterThanOrEqual(2);
    expect(chatCalls.length).toBe(2);

    const firstImages = chatCalls[0].messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content.filter((p: any) => p.type === "image_url") : []));
    expect(firstImages.length).toBe(1);
    expect(firstImages[0].image_url.url).toContain("ONE");

    const secondImages = chatCalls[1].messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content.filter((p: any) => p.type === "image_url") : []));
    expect(secondImages.length).toBe(1);
    expect(secondImages[0].image_url.url).toContain("TWO");
    const allText = chatCalls[1].messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content.filter((p: any) => p.type === "text").map((p: any) => p.text) : [String(m.content ?? "")])).join("\n");
    expect(allText).toContain("previous screenshot omitted");
    expect(JSON.stringify(chatCalls[1].messages)).toContain("Clicked left");
    expect(annotationSnapshots.length).toBe(0);
  });

  test("hits max steps and reports truthfully", async () => {
    let captures = 0;
    const fakeActuator = { click: async () => {} } as unknown as Actuator;
    const chat = async () => toolResult(call("click", { x: 10, y: 10 }));
    const agent = new Agent({
      config: { ...defaultConfig(), maxSteps: 2 },
      token: "t",
      actuator: fakeActuator,
      capture: async () => {
        captures += 1;
        return shot("data:image/jpeg;base64,SAME");
      },
      chat: chat as any,
      sleep: async () => {},
    });
    const result = await agent.run("Do something long", new AbortController().signal, {});
    expect(result).toEqual({ finalMessage: "Reached the maximum number of steps (2).", steps: 2 });
    expect(captures).toBe(3);
  });

  test("aborted signal rejects with AbortError before calling the model", async () => {
    let chatCalls = 0;
    const fakeActuator = {} as unknown as Actuator;
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: fakeActuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async () => {
        chatCalls += 1;
        return toolResult(call("finish", { message: "no" }));
      }) as any,
      sleep: async () => {},
    });
    const controller = new AbortController();
    controller.abort();
    await expect(agent.run("nope", controller.signal, {})).rejects.toMatchObject({ name: "AbortError" });
    expect(chatCalls).toBe(0);
  });

  test("abort during a tool prevents further actions and screenshots", async () => {
    let captures = 0;
    let clicks = 0;
    const controller = new AbortController();
    const fakeActuator = {
      click: async () => {
        clicks += 1;
        controller.abort();
      },
    } as unknown as Actuator;
    let chatCalls = 0;
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: fakeActuator,
      capture: async () => {
        captures += 1;
        return shot("data:image/jpeg;base64,A");
      },
      chat: (async () => {
        chatCalls += 1;
        return toolResult(call("click", { x: 10, y: 10 }));
      }) as any,
      sleep: async () => {},
    });
    await expect(agent.run("interrupt", controller.signal, {})).rejects.toMatchObject({ name: "AbortError" });
    expect(clicks).toBe(1);
    expect(chatCalls).toBe(1);
    expect(captures).toBe(1);
  });

  test("plain text reply with no tool calls finishes", async () => {
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: {} as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async () => ({
        content: "Nothing to do.",
        toolCalls: [],
        finishReason: "stop",
        assistantMessage: { role: "assistant", content: "Nothing to do." },
      })) as any,
      sleep: async () => {},
    });
    const result = await agent.run("Just tell me", new AbortController().signal, {});
    expect(result).toEqual({ finalMessage: "Nothing to do.", steps: 1 });
  });
});

describe("Agent safety gate", () => {
  test("default config includes request_approval and instructs confirmation before risky actions", async () => {
    let seenTools: string[] = [];
    let system = "";
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: {} as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async (opts: { tools: Array<{ function: { name: string } }>; messages: Array<{ content: unknown }> }) => {
        seenTools = opts.tools.map((tool) => tool.function.name);
        system = String(opts.messages[0].content ?? "");
        return {
          content: "done",
          toolCalls: [],
          finishReason: "stop",
          assistantMessage: { role: "assistant", content: "done" },
        };
      }) as any,
      sleep: async () => {},
    });
    await agent.run("send an email", new AbortController().signal, {});
    expect(seenTools).toContain("request_approval");
    expect(seenTools).toContain("finish");
    expect(system).toContain("request_approval");
    expect(system).not.toMatch(/full access/i);
    expect(system).toContain("Your name is Omarchy Dive");
  });

  test("explicit full access hides request_approval and instructs autonomous execution", async () => {
    let seenTools: string[] = [];
    let system = "";
    const fullConfig = {
      ...defaultConfig(),
      safety: { ...defaultConfig().safety, requireConfirmation: false },
    };
    const agent = new Agent({
      config: fullConfig,
      token: "t",
      actuator: {} as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async (opts: { tools: Array<{ function: { name: string } }>; messages: Array<{ content: unknown }> }) => {
        seenTools = opts.tools.map((tool) => tool.function.name);
        system = String(opts.messages[0].content ?? "");
        return {
          content: "done",
          toolCalls: [],
          finishReason: "stop",
          assistantMessage: { role: "assistant", content: "done" },
        };
      }) as any,
      sleep: async () => {},
    });
    await agent.run("send an email", new AbortController().signal, {});
    expect(seenTools).not.toContain("request_approval");
    expect(seenTools).toContain("finish");
    expect(system).toMatch(/full access/i);
    expect(system).not.toContain("request_approval");
  });
});

test("forwards each tool call to onToolCall hook", async () => {
  const seen: ToolCall[] = [];
  const fakeActuator = {
    click: async () => {},
  } as unknown as Actuator;
  const responses = [
    toolResult(call("click", { x: 10, y: 10 })),
    toolResult(call("finish", { message: "done" }, "c2")),
  ];
  const agent = new Agent({
    config: defaultConfig(),
    token: "t",
    actuator: fakeActuator,
    capture: async () => shot("data:image/jpeg;base64,A"),
    chat: (async () => responses.shift()) as any,
    sleep: async () => {},
  });
  await agent.run("click it", new AbortController().signal, {
    onToolCall: (toolCall) => seen.push(toolCall),
  });
  expect(seen.map((toolCall) => toolCall.function.name)).toEqual(["click", "finish"]);
});
