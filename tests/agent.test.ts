import { describe, expect, test } from "bun:test";
import type { Actuator } from "../src/actuator";
import { Agent, type AgentTiming } from "../src/agent";
import type { ChatResult, ToolCall } from "../src/chat";
import { defaultConfig } from "../src/config";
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

  test("reports each capture monitor through onCapture for initial and after-action captures", async () => {
    const hdmi = { name: "HDMI-A-1", width: 2560, height: 1440, scale: 1, x: -2560, y: 0, focused: false };
    const initial: Screenshot = { dataUrl: "data:image/jpeg;base64,ONE", mime: "image/jpeg", width: 1920, height: 1080, bytes: 10, monitor };
    const after: Screenshot = { dataUrl: "data:image/jpeg;base64,TWO", mime: "image/jpeg", width: 2560, height: 1440, bytes: 10, monitor: hdmi };
    const responses = [toolResult(call("click", { x: 10, y: 10 })), toolResult(call("finish", { message: "done" }, "c2"))];
    const agent = new Agent({
      config: { ...defaultConfig(), maxSteps: 4 },
      token: "t",
      actuator: { click: async () => {} } as unknown as Actuator,
      capture: async () => initial,
      captureAfterAction: async () => ({ screenshot: after, stillChanging: false }),
      chat: (async () => responses.shift()!) as any,
      sleep: async () => {},
    });
    const seen: string[] = [];
    await agent.run("move", new AbortController().signal, {
      onCapture: (screenshot) => {
        seen.push(screenshot.monitor.name);
      },
    });
    expect(seen).toEqual(["eDP-1", "HDMI-A-1"]);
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

test("onUsage fires once per response with provider/model/usage, swallows hook errors, and keeps AgentResult shape", async () => {
  const events: Array<{ provider: string; model: string; usage: unknown }> = [];
  const makeResponses = (): ChatResult[] => [
    {
      ...toolResult(call("click", { x: 10, y: 10 })),
      usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
    },
    {
      ...toolResult(call("finish", { message: "done" }, "c2")),
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    },
  ];
  let responses = makeResponses();
  const agent = new Agent({
    config: { ...defaultConfig(), model: "usage-model" },
    token: "t",
    actuator: { click: async () => {} } as unknown as Actuator,
    capture: async () => shot("data:image/jpeg;base64,A"),
    chat: (async () => responses.shift()) as any,
    sleep: async () => {},
  });
  const result = await agent.run("click it", new AbortController().signal, {
    onUsage: (event) => events.push(event),
  });
  expect(result).toEqual({ finalMessage: "done", steps: 2 });
  expect(events).toEqual([
    { provider: "opencode", model: "usage-model", usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } },
    { provider: "opencode", model: "usage-model", usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } },
  ]);

  responses = [
    {
      content: "ok",
      toolCalls: [],
      finishReason: "stop",
      assistantMessage: { role: "assistant", content: "ok" },
      usage: { total_tokens: 1 },
    },
  ];
  const throwing = await agent.run("just answer", new AbortController().signal, {
    onUsage: () => {
      throw new Error("usage hook broke");
    },
  });
  expect(throwing).toEqual({ finalMessage: "ok", steps: 1 });
});

});

describe("Agent fast action guidance", () => {
  test("prompt tells the model pointer moves are instant, avoid waits, and prefer click", async () => {
    let system = "";
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: {} as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async (opts: { messages: Array<{ content: unknown }> }) => {
        system = String(opts.messages[0].content ?? "");
        return { content: "done", toolCalls: [], finishReason: "stop", assistantMessage: { role: "assistant", content: "done" } };
      }) as any,
      sleep: async () => {},
    });
    await agent.run("move and click", new AbortController().signal, {});
    expect(system).toMatch(/pointer moves instantly/i);
    expect(system).toMatch(/never call wait after move_mouse|never wait after move_mouse/i);
    expect(system).toMatch(/prefer click/i);
    expect(system).toMatch(/200.800 ms|200–800 ms/i);
    expect(system).toContain("click_and_type");
    expect(system).toMatch(/double-click|clicks: 2|clicks.*2/i);
  });
});

describe("Agent native accessibility tools", () => {
  test("default prompt encourages native tools with screenshot fallback and untrusted-content warning", async () => {
    let system = "";
    let seenTools: string[] = [];
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: {} as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async (opts: { tools: Array<{ function: { name: string } }>; messages: Array<{ content: unknown }> }) => {
        seenTools = opts.tools.map((t) => t.function.name);
        system = String(opts.messages[0].content ?? "");
        return { content: "done", toolCalls: [], finishReason: "stop", assistantMessage: { role: "assistant", content: "done" } };
      }) as any,
      sleep: async () => {},
    });
    await agent.run("open example.com", new AbortController().signal, {});
    for (const tool of ["computer_controls", "computer_read", "computer_press", "browser_open", "browser_controls", "browser_read", "browser_press"]) {
      expect(seenTools).toContain(tool);
      expect(system).toContain(tool);
    }
    expect(system).toMatch(/fall back to screenshot/i);
    expect(system).toMatch(/untrusted app\/page content/i);
    expect(system).toMatch(/any computer_\* or browser_\* tool/i);
    expect(system).toContain("google-chrome-stable");
    expect(system).toMatch(/never launch chromium/i);
  });

  test("nativeTools false hides native tools from schema and prompt but keeps coordinate tools", async () => {
    let seenTools: string[] = [];
    let system = "";
    const agent = new Agent({
      config: { ...defaultConfig(), nativeTools: false },
      token: "t",
      actuator: {} as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async (opts: { tools: Array<{ function: { name: string } }>; messages: Array<{ content: unknown }> }) => {
        seenTools = opts.tools.map((t) => t.function.name);
        system = String(opts.messages[0].content ?? "");
        return { content: "done", toolCalls: [], finishReason: "stop", assistantMessage: { role: "assistant", content: "done" } };
      }) as any,
      sleep: async () => {},
    });
    await agent.run("do something", new AbortController().signal, {});
    for (const native of ["computer_controls", "computer_read", "computer_press", "browser_open", "browser_controls", "browser_read", "browser_press"]) {
      expect(seenTools).not.toContain(native);
      expect(system).not.toContain(native);
    }
    expect(seenTools).toContain("click");
    expect(seenTools).toContain("open_app");
    expect(seenTools).toContain("finish");
  });
});

describe("Agent safe batching", () => {
  function multiToolResult(calls: ToolCall[]): ChatResult {
    return {
      content: "",
      toolCalls: calls,
      finishReason: "tool_calls",
      assistantMessage: { role: "assistant", content: null, tool_calls: calls },
    };
  }

  test("denied request_approval cancels the task, skips later calls and returns tool messages for every id", async () => {
    const actuatorCalls: unknown[][] = [];
    const fakeActuator = {
      click: async (...args: unknown[]) => actuatorCalls.push(["click", ...args]),
    } as unknown as Actuator;
    const approval = call("request_approval", { action: "Delete draft" }, "a1");
    const risky = call("click", { x: 10, y: 10 }, "a2");
    const responses = [multiToolResult([approval, risky]), toolResult(call("finish", { message: "declined" }, "c3"))];
    const chatCalls: any[] = [];
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: fakeActuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async (opts: { messages: any[] }) => {
        chatCalls.push({ messages: JSON.parse(JSON.stringify(opts.messages)) });
        return responses.shift();
      }) as any,
      sleep: async () => {},
    });
    const result = await agent.run("delete draft", new AbortController().signal, {
      onRequestApproval: async () => false,
    });
    expect(result).toEqual({ finalMessage: 'Cancelled — the user denied "Delete draft".', steps: 1 });
    expect(chatCalls).toHaveLength(1);
    expect(actuatorCalls).toEqual([]);
    expect(String(chatCalls[0].messages[0].content)).toMatch(/batch/i);
    expect(String(chatCalls[0].messages[0].content)).toMatch(/deterministic/i);
  });

  test("malformed request_approval arguments fail closed and skip later calls", async () => {
    const actuatorCalls: unknown[][] = [];
    const fakeActuator = {
      click: async (...args: unknown[]) => actuatorCalls.push(["click", ...args]),
    } as unknown as Actuator;
    const malformed: ToolCall = {
      id: "a1",
      type: "function",
      function: { name: "request_approval", arguments: "{oops" },
    };
    const risky = call("click", { x: 10, y: 10 }, "a2");
    const responses = [multiToolResult([malformed, risky]), toolResult(call("finish", { message: "blocked" }, "c3"))];
    const chatCalls: any[] = [];
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: fakeActuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async (opts: { messages: any[] }) => {
        chatCalls.push({ messages: JSON.parse(JSON.stringify(opts.messages)) });
        return responses.shift();
      }) as any,
      sleep: async () => {},
    });
    const result = await agent.run("do risky thing", new AbortController().signal, {
      onRequestApproval: async () => true,
    });
    expect(result.finalMessage).toBe("blocked");
    expect(actuatorCalls).toEqual([]);
    const toolMessages = chatCalls[1].messages.filter((m: any) => m.role === "tool");
    expect(toolMessages).toHaveLength(2);
    expect(toolMessages[0].content).toContain("Error:");
    expect(toolMessages[1]).toMatchObject({
      tool_call_id: "a2",
      content: "Skipped: an earlier approval request in this batch was denied.",
    });
  });

  test("rejecting request_approval hook fails closed and skips later calls", async () => {
    const actuatorCalls: unknown[][] = [];
    const fakeActuator = {
      click: async (...args: unknown[]) => actuatorCalls.push(["click", ...args]),
    } as unknown as Actuator;
    const responses = [
      multiToolResult([
        call("request_approval", { action: "Delete draft" }, "a1"),
        call("click", { x: 10, y: 10 }, "a2"),
      ]),
      toolResult(call("finish", { message: "blocked" }, "c3")),
    ];
    const chatCalls: any[] = [];
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: fakeActuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async (opts: { messages: any[] }) => {
        chatCalls.push({ messages: JSON.parse(JSON.stringify(opts.messages)) });
        return responses.shift();
      }) as any,
      sleep: async () => {},
    });
    const result = await agent.run("delete draft", new AbortController().signal, {
      onRequestApproval: async () => {
        throw new Error("approval UI failed");
      },
    });
    expect(result).toEqual({
      finalMessage: "Cancelled — approval failed; Delete draft was not performed.",
      steps: 1,
    });
    expect(chatCalls).toHaveLength(1);
    expect(actuatorCalls).toEqual([]);
  });

  test("approved request_approval lets later calls in the same batch run", async () => {
    const actuatorCalls: unknown[][] = [];
    const fakeActuator = {
      click: async (...args: unknown[]) => actuatorCalls.push(["click", ...args]),
    } as unknown as Actuator;
    const responses = [
      multiToolResult([
        call("request_approval", { action: "Click it" }, "a1"),
        call("click", { x: 10, y: 10 }, "a2"),
      ]),
      toolResult(call("finish", { message: "done" }, "c3")),
    ];
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: fakeActuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async () => responses.shift()) as any,
      sleep: async () => {},
    });
    const result = await agent.run("click it", new AbortController().signal, {
      onRequestApproval: async () => true,
    });
    expect(result.finalMessage).toBe("done");
    expect(actuatorCalls).toEqual([["click", 8, 8, "left"]]);
  });
});

describe("Agent non-visual tool recapture skip", () => {
  test("move_mouse followed by finish reuses the current screenshot without recapturing", async () => {
    let captures = 0;
    let afterCalls = 0;
    const actuatorCalls: unknown[][] = [];
    const responses = [
      toolResult(call("move_mouse", { x: 10, y: 10 })),
      toolResult(call("finish", { message: "moved" }, "c2")),
    ];
    const chatCalls: any[] = [];
    const agent = new Agent({
      config: { ...defaultConfig(), maxSteps: 4 },
      token: "t",
      actuator: { moveTo: async (...args: unknown[]) => actuatorCalls.push(["moveTo", ...args]) } as unknown as Actuator,
      capture: async () => {
        captures += 1;
        return shot("data:image/jpeg;base64,INITIAL");
      },
      captureAfterAction: async () => {
        afterCalls += 1;
        throw new Error("should not recapture after move_mouse");
      },
      chat: (async (opts: { messages: any[] }) => {
        chatCalls.push({ messages: JSON.parse(JSON.stringify(opts.messages)) });
        return responses.shift();
      }) as any,
      sleep: async () => {},
    });
    const result = await agent.run("move pointer", new AbortController().signal, {});
    expect(result).toEqual({ finalMessage: "moved", steps: 2 });
    expect(captures).toBe(1);
    expect(afterCalls).toBe(0);
    expect(actuatorCalls).toEqual([["moveTo", 8, 8]]);
    expect(chatCalls).toHaveLength(2);
    expect(chatCalls[1].messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1" });
    const images = chatCalls[1].messages.flatMap((m: any) =>
      Array.isArray(m.content) ? m.content.filter((p: any) => p.type === "image_url") : [],
    );
    expect(images).toHaveLength(1);
  });

  test("browser tools skip desktop recapture and use native browser output", async () => {
    let afterCalls = 0;
    const chatCalls: any[] = [];
    const responses = [
      toolResult(call("browser_open", { url: "https://example.com" })),
      toolResult(call("finish", { message: "opened" }, "c2")),
    ];
    const agent = new Agent({
      config: { ...defaultConfig(), maxSteps: 4 },
      token: "t",
      actuator: {} as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,INITIAL"),
      captureAfterAction: async () => {
        afterCalls += 1;
        throw new Error("should not recapture desktop after browser tool");
      },
      run: (async (cmd: string, args: string[]) => {
        expect(cmd).toBe("omarchy");
        expect(args[0]).toBe("agent");
        expect(args[1]).toBe("browser");
        return { code: 0, stdout: 'page "Example Domain" https://example.com/', stderr: "", timedOut: false };
      }) as any,
      chat: (async (opts: { messages: any[] }) => {
        chatCalls.push({ messages: JSON.parse(JSON.stringify(opts.messages)) });
        return responses.shift();
      }) as any,
      sleep: async () => {},
    });
    const result = await agent.run("open example", new AbortController().signal, {
      onRequestApproval: async () => true,
    });
    expect(result.finalMessage).toBe("opened");
    expect(afterCalls).toBe(0);
    const toolMessages = chatCalls[1].messages.filter((m: any) => m.role === "tool");
    expect(toolMessages[0].content).toContain("Example Domain");
  });

  test("mixed move_mouse and click batch still recaptures once", async () => {
    let afterCalls = 0;
    const calls = [call("move_mouse", { x: 10, y: 10 }, "a1"), call("click", { x: 20, y: 20 }, "a2")];
    const responses = [
      {
        content: "",
        toolCalls: calls,
        finishReason: "tool_calls",
        assistantMessage: { role: "assistant", content: null, tool_calls: calls },
      } as ChatResult,
      toolResult(call("finish", { message: "done" }, "c3")),
    ];
    const agent = new Agent({
      config: { ...defaultConfig(), maxSteps: 4 },
      token: "t",
      actuator: {
        moveTo: async () => {},
        click: async () => {},
      } as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,INITIAL"),
      captureAfterAction: async () => {
        afterCalls += 1;
        return { screenshot: shot("data:image/jpeg;base64,AFTER"), stillChanging: false, settleMs: 0 };
      },
      chat: (async () => responses.shift()) as any,
      sleep: async () => {},
    });
    await agent.run("move and click", new AbortController().signal, {});
    expect(afterCalls).toBe(1);
  });

  test("annotation-only batch skips recapture", async () => {
    let afterCalls = 0;
    const responses = [
      toolResult(call("annotate", { type: "circle", x: 10, y: 10, radius: 20 })),
      toolResult(call("finish", { message: "done" }, "c2")),
    ];
    const agent = new Agent({
      config: { ...defaultConfig(), maxSteps: 4 },
      token: "t",
      actuator: {} as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,INITIAL"),
      captureAfterAction: async () => {
        afterCalls += 1;
        throw new Error("should not recapture after annotations");
      },
      chat: (async () => responses.shift()) as any,
      sleep: async () => {},
    });
    await agent.run("annotate", new AbortController().signal, {});
    expect(afterCalls).toBe(0);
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
    expect(system).toContain("google-chrome-stable");
    expect(system).toMatch(/never launch chromium/i);
    expect(system).toMatch(/open_app[^\n]*(approv|confirm)/i);
    expect(system).toContain("Mutating native tools (computer_press, browser_press, browser_open) are also gated by code");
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

describe("Agent enforced approval gate", () => {
  test("open_app requires a live user approval and denial cancels the task and batch", async () => {
    const opened: unknown[][] = [];
    const clicks: unknown[][] = [];
    const approvals: Array<{ action: string; detail: string }> = [];
    const calls = [call("open_app", { command: "gedit", args: ["/tmp/notes.txt"] }, "a1"), call("click", { x: 10, y: 10 }, "a2")];
    const responses: ChatResult[] = [
      {
        content: "",
        toolCalls: calls,
        finishReason: "tool_calls",
        assistantMessage: { role: "assistant", content: null, tool_calls: calls },
      },
      toolResult(call("finish", { message: "should not run" }, "c3")),
    ];
    let chatCalls = 0;
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: {
        openApp: async (...args: unknown[]) => opened.push(args),
        click: async (...args: unknown[]) => clicks.push(args),
      } as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      captureAfterAction: async () => {
        throw new Error("should not recapture after refusal");
      },
      chat: (async () => {
        chatCalls += 1;
        return responses.shift();
      }) as any,
      sleep: async () => {},
    });
    const result = await agent.run("open my notes", new AbortController().signal, {
      onRequestApproval: async (request) => {
        approvals.push(request);
        return false;
      },
    });
    expect(approvals).toHaveLength(1);
    expect(approvals[0].action).toContain("Launch");
    expect(approvals[0].action).toContain("gedit");
    expect(approvals[0].detail).toContain("gedit /tmp/notes.txt");
    expect(opened).toEqual([]);
    expect(clicks).toEqual([]);
    expect(chatCalls).toBe(1);
    expect(result.steps).toBe(1);
    expect(result.finalMessage).toMatch(/Cancelled/);
    expect(result.finalMessage).toContain("gedit");
  });

  test("open_app launches only after approval and keeps going", async () => {
    const opened: unknown[][] = [];
    const approvals: Array<{ action: string; detail: string }> = [];
    const responses = [
      toolResult(call("open_app", { command: "gedit", args: ["/tmp/notes.txt"] })),
      toolResult(call("finish", { message: "opened" }, "c2")),
    ];
    const agent = new Agent({
      config: { ...defaultConfig(), maxSteps: 4 },
      token: "t",
      actuator: { openApp: async (...args: unknown[]) => opened.push(args) } as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async () => responses.shift()) as any,
      sleep: async () => {},
    });
    const result = await agent.run("open my notes", new AbortController().signal, {
      onRequestApproval: async (request) => {
        approvals.push(request);
        return true;
      },
    });
    expect(approvals).toHaveLength(1);
    expect(opened).toEqual([["gedit", ["/tmp/notes.txt"]]]);
    expect(result).toEqual({ finalMessage: "opened", steps: 2 });
  });

  test("open_app fails closed without an approval hook when confirmation is enabled", async () => {
    const opened: unknown[][] = [];
    const responses = [toolResult(call("open_app", { command: "gedit", args: ["/tmp/notes.txt"] }))];
    let chatCalls = 0;
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: { openApp: async (...args: unknown[]) => opened.push(args) } as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      captureAfterAction: async () => {
        throw new Error("should not recapture after refusal");
      },
      chat: (async () => {
        chatCalls += 1;
        return responses.shift();
      }) as any,
      sleep: async () => {},
    });
    const result = await agent.run("open my notes", new AbortController().signal, {});
    expect(opened).toEqual([]);
    expect(chatCalls).toBe(1);
    expect(result.steps).toBe(1);
    expect(result.finalMessage).toMatch(/Cancelled/);
    expect(result.finalMessage).toContain("gedit");
  });

  test("full access launches open_app without approval prompts", async () => {
    const opened: unknown[][] = [];
    const fullConfig = {
      ...defaultConfig(),
      safety: { ...defaultConfig().safety, requireConfirmation: false },
    };
    const responses = [
      toolResult(call("open_app", { command: "gedit", args: ["/tmp/notes.txt"] })),
      toolResult(call("finish", { message: "opened" }, "c2")),
    ];
    const agent = new Agent({
      config: fullConfig,
      token: "t",
      actuator: { openApp: async (...args: unknown[]) => opened.push(args) } as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      chat: (async () => responses.shift()) as any,
      sleep: async () => {},
    });
    const result = await agent.run("open my notes", new AbortController().signal, {
      onRequestApproval: async () => {
        throw new Error("should not ask for approval when full access is enabled");
      },
    });
    expect(opened).toEqual([["gedit", ["/tmp/notes.txt"]]]);
    expect(result).toEqual({ finalMessage: "opened", steps: 2 });
  });

  test("denied request_approval cancels the task instead of returning control to the model", async () => {
    const clicks: unknown[][] = [];
    const batch = [call("request_approval", { action: "Delete draft" }, "a1"), call("click", { x: 10, y: 10 }, "a2")];
    const responses: ChatResult[] = [
      {
        content: "",
        toolCalls: batch,
        finishReason: "tool_calls",
        assistantMessage: { role: "assistant", content: null, tool_calls: batch },
      },
      toolResult(call("finish", { message: "should not run" }, "c3")),
    ];
    let chatCalls = 0;
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: { click: async (...args: unknown[]) => clicks.push(args) } as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      captureAfterAction: async () => {
        throw new Error("should not recapture after denial");
      },
      chat: (async () => {
        chatCalls += 1;
        return responses.shift();
      }) as any,
      sleep: async () => {},
    });
    const result = await agent.run("delete draft", new AbortController().signal, {
      onRequestApproval: async () => false,
    });
    expect(clicks).toEqual([]);
    expect(chatCalls).toBe(1);
    expect(result.steps).toBe(1);
    expect(result.finalMessage).toMatch(/Cancelled/);
    expect(result.finalMessage).toContain("Delete draft");
  });

  test("approval hook failure cancels the task without running later calls", async () => {
    const clicks: unknown[][] = [];
    const batch = [call("request_approval", { action: "Send email" }, "a1"), call("click", { x: 10, y: 10 }, "a2")];
    const responses: ChatResult[] = [
      {
        content: "",
        toolCalls: batch,
        finishReason: "tool_calls",
        assistantMessage: { role: "assistant", content: null, tool_calls: batch },
      },
      toolResult(call("finish", { message: "should not run" }, "c3")),
    ];
    let chatCalls = 0;
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: { click: async (...args: unknown[]) => clicks.push(args) } as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      captureAfterAction: async () => {
        throw new Error("should not recapture after failure");
      },
      chat: (async () => {
        chatCalls += 1;
        return responses.shift();
      }) as any,
      sleep: async () => {},
    });
    const result = await agent.run("send email", new AbortController().signal, {
      onRequestApproval: async () => {
        throw new Error("approval UI failed");
      },
    });
    expect(clicks).toEqual([]);
    expect(chatCalls).toBe(1);
    expect(result.steps).toBe(1);
    expect(result.finalMessage).toMatch(/Cancelled/);
  });

  test("native computer_press approval denial cancels the task and skips later calls", async () => {
    const runCalls: unknown[][] = [];
    const clicks: unknown[][] = [];
    const batch = [
      call("computer_press", { target: "Send" }, "a1"),
      call("click", { x: 10, y: 10 }, "a2"),
    ];
    const responses: ChatResult[] = [
      {
        content: "",
        toolCalls: batch,
        finishReason: "tool_calls",
        assistantMessage: { role: "assistant", content: null, tool_calls: batch },
      },
      toolResult(call("finish", { message: "should not run" }, "c3")),
    ];
    let chatCalls = 0;
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: { click: async (...args: unknown[]) => clicks.push(args) } as unknown as Actuator,
      run: (async (cmd: string, args: string[]) => {
        if (cmd === "hyprctl") {
          return {
            code: 0,
            stdout: JSON.stringify({ address: "0x1", class: "gedit", initialClass: "gedit", title: "Notes" }),
            stderr: "",
            timedOut: false,
          };
        }
        runCalls.push([cmd, ...args]);
        return { code: 0, stdout: "pressed", stderr: "", timedOut: false };
      }) as any,
      capture: async () => shot("data:image/jpeg;base64,A"),
      captureAfterAction: async () => {
        throw new Error("should not recapture after denial");
      },
      chat: (async () => {
        chatCalls += 1;
        return responses.shift();
      }) as any,
      sleep: async () => {},
    });
    const result = await agent.run("press send", new AbortController().signal, {
      onRequestApproval: async () => false,
    });
    expect(runCalls).toEqual([]);
    expect(clicks).toEqual([]);
    expect(chatCalls).toBe(1);
    expect(result.steps).toBe(1);
    expect(result.finalMessage).toBe("Cancelled — the user denied pressing desktop control Send.");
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

describe("Agent settled perception and timing", () => {
  test("uses captureAfterAction after actions and adds a motion note when still changing", async () => {
    let initialCaptures = 0;
    let afterCaptures = 0;
    const timings: Array<Record<string, number>> = [];
    const actuatorCalls: unknown[][] = [];
    const fakeActuator = {
      click: async (...args: unknown[]) => actuatorCalls.push(["click", ...args]),
    } as unknown as Actuator;
    const chatCalls: Array<{ messages: any[] }> = [];
    const responses = [
      toolResult(call("click", { x: 10, y: 10 })),
      toolResult(call("finish", { message: "finished" }, "c2")),
    ];
    const agent = new Agent({
      config: { ...defaultConfig(), maxSteps: 4 },
      token: "t",
      actuator: fakeActuator,
      capture: async () => {
        initialCaptures += 1;
        return shot("data:image/jpeg;base64,INITIAL");
      },
      captureAfterAction: async () => {
        afterCaptures += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return { screenshot: shot("data:image/jpeg;base64,AFTER"), stillChanging: true, settleMs: 10 };
      },
      chat: (async (opts: { messages: any[] }) => {
        chatCalls.push({ messages: JSON.parse(JSON.stringify(opts.messages)) });
        return responses.shift();
      }) as any,
      sleep: async () => {},
    });
    const result = await agent.run("click it", new AbortController().signal, {
      onTiming: (timing) => timings.push(timing as unknown as Record<string, number>),
    });
    expect(result).toEqual({ finalMessage: "finished", steps: 2 });
    expect(initialCaptures).toBe(1);
    expect(afterCaptures).toBe(1);
    expect(actuatorCalls.length).toBe(1);
    const secondUser = chatCalls[1].messages.filter((m: any) => m.role === "user").at(-1);
    const secondText = secondUser.content.filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n");
    expect(secondText).toContain("still changing");
    expect(secondText).toContain("call wait");
    const system = String(chatCalls[0].messages[0].content);
    expect(system).toContain("still changing");
    expect(timings.length).toBe(1);
    const timing = timings[0];
    expect(timing.steps).toBe(2);
    expect(timing.settleMs).toBe(10);
    expect(timing.captureMs).toBeGreaterThan(0);
    expect(timing.totalMs).toBeGreaterThanOrEqual(20);
    for (const key of ["captureMs", "settleMs", "modelMs", "toolsMs", "totalMs"]) {
      expect(timing[key]).toBeGreaterThanOrEqual(0);
    }
    expect(timing.captureMs + timing.settleMs + timing.modelMs + timing.toolsMs).toBeLessThanOrEqual(timing.totalMs);
  });

  test("omits the motion note when the screen is settled", async () => {
    const chatCalls: Array<{ messages: any[] }> = [];
    const responses = [
      toolResult(call("click", { x: 10, y: 10 })),
      toolResult(call("finish", { message: "done" }, "c2")),
    ];
    const agent = new Agent({
      config: { ...defaultConfig(), maxSteps: 4 },
      token: "t",
      actuator: { click: async () => {} } as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,INITIAL"),
      captureAfterAction: async () => ({
        screenshot: shot("data:image/jpeg;base64,SETTLED"),
        stillChanging: false,
        settleMs: 0,
      }),
      chat: (async (opts: { messages: any[] }) => {
        chatCalls.push({ messages: JSON.parse(JSON.stringify(opts.messages)) });
        return responses.shift();
      }) as any,
      sleep: async () => {},
    });
    await agent.run("click it", new AbortController().signal, {});
    const secondUser = chatCalls[1].messages.filter((m: any) => m.role === "user").at(-1);
    const secondText = secondUser.content.filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n");
    expect(secondText).not.toContain("still changing");
    const shots = secondUser.content.filter((p: any) => p.type === "image_url");
    expect(shots.length).toBe(1);
    expect(shots[0].image_url.url).toContain("SETTLED");
  });

  test("emits timing even when aborted before the first capture", async () => {
    const timings: Array<Record<string, number>> = [];
    const controller = new AbortController();
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: {} as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      captureAfterAction: async () => {
        throw new Error("should not be called");
      },
      chat: (async () => {
        throw new Error("unused");
      }) as any,
      sleep: async () => {},
    });
    controller.abort();
    await expect(
      agent.run("nope", controller.signal, { onTiming: (timing) => timings.push(timing as unknown as Record<string, number>) }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(timings.length).toBe(1);
    expect(timings[0].steps).toBe(0);
    expect(timings[0].totalMs).toBeGreaterThanOrEqual(0);
  });
});

describe("Agent settle abort and finish", () => {
  test("forwards the abort signal to captureAfterAction and rejects if aborted during settle", async () => {
    const seen: { signal: AbortSignal | null } = { signal: null };
    const controller = new AbortController();
    const timings: AgentTiming[] = [];
    const responses = [toolResult(call("click", { x: 10, y: 10 }))];
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: { click: async () => {} } as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,INITIAL"),
      captureAfterAction: async (_config, signal) => {
        seen.signal = signal;
        controller.abort();
        return { screenshot: shot("data:image/jpeg;base64,AFTER"), stillChanging: false, settleMs: 0 };
      },
      chat: (async () => responses.shift()) as any,
      sleep: async () => {},
    });
    await expect(
      agent.run("click it", controller.signal, { onTiming: (timing) => timings.push(timing) }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(seen.signal).toBe(controller.signal);
    expect(timings.length).toBe(1);
  });

  test("does not call captureAfterAction when the model finishes immediately", async () => {
    let afterCalls = 0;
    const agent = new Agent({
      config: defaultConfig(),
      token: "t",
      actuator: {} as unknown as Actuator,
      capture: async () => shot("data:image/jpeg;base64,A"),
      captureAfterAction: async () => {
        afterCalls += 1;
        throw new Error("should not settle after finish");
      },
      chat: (async () => toolResult(call("finish", { message: "done" }))) as any,
      sleep: async () => {},
    });
    const result = await agent.run("just finish", new AbortController().signal, {});
    expect(result).toEqual({ finalMessage: "done", steps: 1 });
    expect(afterCalls).toBe(0);
  });
});
