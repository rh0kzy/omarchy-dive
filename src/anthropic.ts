import {
  ChatCallOptions,
  ChatMessage,
  ChatResult,
  ModelApiError,
  ToolCall,
  createAbortError,
} from "./chat";

interface AnthropicMessage {
  role: "user" | "assistant";
  content: Record<string, unknown>[];
}

function textOf(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}

function imageBlock(url: string): Record<string, unknown> | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(url);
  if (!match) return null;
  return {
    type: "image",
    source: { type: "base64", media_type: match[1], data: match[2] },
  };
}

function convertMessages(messages: ChatMessage[]): { system: string; messages: AnthropicMessage[] } {
  const systemParts: string[] = [];
  const output: AnthropicMessage[] = [];
  const push = (role: "user" | "assistant", blocks: Record<string, unknown>[]) => {
    const content = blocks.length > 0 ? blocks : [{ type: "text", text: "" }];
    const last = output[output.length - 1];
    if (last && last.role === role) {
      last.content.push(...content);
    } else {
      output.push({ role, content });
    }
  };

  for (const message of messages) {
    if (message.role === "system") {
      const text = textOf(message.content);
      if (text) systemParts.push(text);
      continue;
    }
    if (message.role === "user") {
      const blocks: Record<string, unknown>[] = [];
      if (typeof message.content === "string") {
        if (message.content) blocks.push({ type: "text", text: message.content });
      } else if (Array.isArray(message.content)) {
        for (const part of message.content) {
          if (part.type === "text") {
            if (part.text) blocks.push({ type: "text", text: part.text });
          } else if (part.type === "image_url") {
            const image = imageBlock(part.image_url.url);
            blocks.push(image ?? { type: "text", text: "[image omitted: only data URLs are supported]" });
          }
        }
      }
      push("user", blocks);
      continue;
    }
    if (message.role === "assistant") {
      const blocks: Record<string, unknown>[] = [];
      if (typeof message.content === "string" && message.content) {
        blocks.push({ type: "text", text: message.content });
      }
      for (const call of message.tool_calls ?? []) {
        let input: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(call.function.arguments || "{}") as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            input = parsed as Record<string, unknown>;
          }
        } catch {
          input = {};
        }
        blocks.push({ type: "tool_use", id: call.id, name: call.function.name, input });
      }
      push("assistant", blocks);
      continue;
    }
    if (message.role === "tool") {
      const content = typeof message.content === "string" ? message.content : textOf(message.content);
      push("user", [{ type: "tool_result", tool_use_id: message.tool_call_id ?? "", content }]);
    }
  }
  return { system: systemParts.join("\n\n"), messages: output };
}

export async function chatCompletionAnthropic(options: ChatCallOptions): Promise<ChatResult> {
  const { config, token, messages, tools, signal } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, config.modelTimeoutMs);

  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    if (signal?.aborted) throw createAbortError();
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
    };
    if (token) headers["x-api-key"] = token;
    const converted = convertMessages(messages);
    const body: Record<string, unknown> = {
      model: config.model,
      max_tokens: options.maxTokens ?? 1024,
      messages: converted.messages,
    };
    if (converted.system) body.system = converted.system;
    if (tools.length > 0) {
      body.tools = tools.map((tool) => ({
        name: tool.function.name,
        description: tool.function.description,
        input_schema: tool.function.parameters,
      }));
      body.tool_choice = { type: "auto" };
    }

    let response: Response;
    try {
      response = await fetchImpl(config.apiBaseUrl + "/messages", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (signal?.aborted) throw createAbortError();
      if (timedOut) throw new ModelApiError("Anthropic API request timed out");
      throw new ModelApiError(
        "Anthropic API request failed: " + (error instanceof Error ? error.message : String(error)),
      );
    }

    const text = await response.text();
    if (!response.ok) {
      let detail = text.slice(0, 300);
      try {
        const errorBody = JSON.parse(text) as { error?: { message?: string } };
        detail = errorBody.error?.message ?? detail;
      } catch {
        // keep text snippet
      }
      throw new ModelApiError("Anthropic API HTTP " + response.status + ": " + detail, response.status);
    }

    let parsed: {
      content?: Array<{ type?: string; text?: string; id?: string; name?: string; input?: unknown }>;
      stop_reason?: string;
      usage?: unknown;
    };
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      throw new ModelApiError("Anthropic API returned invalid JSON");
    }
    if (!Array.isArray(parsed.content)) {
      throw new ModelApiError("Anthropic API response had no content");
    }
    let content = "";
    const toolCalls: ToolCall[] = [];
    for (const block of parsed.content) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "text" && typeof block.text === "string") {
        content += block.text;
      } else if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
        toolCalls.push({
          id: block.id,
          type: "function",
          function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
        });
      }
    }
    const assistantMessage: ChatMessage = {
      role: "assistant",
      content: content || null,
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    };
    return {
      content,
      toolCalls,
      finishReason: typeof parsed.stop_reason === "string" ? parsed.stop_reason : null,
      assistantMessage,
      usage: parsed.usage,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
