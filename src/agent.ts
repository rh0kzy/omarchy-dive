import { Actuator } from "./actuator";
import { Config } from "./config";
import { Annotation } from "./state";
import { captureScreen, Screenshot } from "./screen";
import { chatCompletion, ChatMessage, createAbortError, ToolCall } from "./chat";
import { executeToolCall, TOOL_SCHEMAS, ToolContext } from "./tools";

export interface AgentDeps {
  config: Config;
  token: string | null;
  actuator: Actuator;
  sessionId?: string;
  capture?: (config: Config) => Promise<Screenshot>;
  chat?: typeof chatCompletion;
  sleep?: (ms: number) => Promise<void>;
}

export interface AgentHooks {
  onAction?: (action: string) => void;
  onAnnotations?: (annotations: Annotation[]) => void;
  onBeforeCapture?: () => Promise<void> | void;
  onAfterCapture?: () => Promise<void> | void;
  onRequestApproval?: (request: { action: string; detail: string }) => Promise<boolean>;
  onToolCall?: (call: ToolCall) => void;
}

export interface AgentResult {
  finalMessage: string;
  steps: number;
}

function systemPrompt(config: Config): string {
  const approvalLine = config.safety.requireConfirmation
    ? "Before sending a message or email, deleting, paying, submitting an order/form, entering credentials, or doing anything irreversible, you MUST call request_approval with a short description of the action. If the user denies, do not perform the action and call finish explaining that the user declined. Never bypass this."
    : "You have full access and full permission to do everything the user asked, including sending messages or emails, deleting, paying, submitting forms, entering credentials, and any other action. Do not ask for confirmation or permission and never pause for approval; carry out every step autonomously until the task is complete.";
  return [
    "Your name is Omarchy Dive. You are a voice-controlled computer-use assistant on Omarchy Linux (Hyprland/Wayland). Always identify the assistant and project as Omarchy Dive.",
    "You see screenshots of the user's desktop and control the real mouse and keyboard through tools.",
    "Coordinates passed to click, move_mouse, drag and annotate are pixels in the screenshot attached to the latest user message: (0,0) is the top-left, x grows right, y grows down.",
    "The screenshot may show annotations or a small HUD; never click your own HUD or annotations.",
    "Work step by step: call one or a few tools, inspect the new screenshot after they run, then continue.",
    "In forms, commit each field before moving on: type the value, press Return or Tab to confirm the chip/field, then move to the next field (for Gmail recipients press Return after the address, then Tab to Subject). Never type two fields into one input.",
    approvalLine,
    "If the user must do something manually or you need clarification, call finish with a clear message.",
    "When the task succeeds, call finish with a concise description of what you did. Do not claim success without seeing the result.",
    "Never modify the Omarchy Dive settings, API credentials, or files unless the user explicitly asked.",
  ].join("\n");
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw createAbortError();
}

function pruneImages(messages: ChatMessage[]): void {
  for (const message of messages) {
    if (Array.isArray(message.content)) {
      message.content = message.content.map((part) =>
        part.type === "image_url" ? ({ type: "text", text: "[previous screenshot omitted]" } as const) : part,
      );
    }
  }
}

function userPrompt(transcript: string, shot: Screenshot): string {
  return (
    "User request: " +
    transcript +
    "\n\nScreenshot dimensions: " +
    String(shot.width) +
    "x" +
    String(shot.height) +
    " pixels. Use these pixel coordinates for tools."
  );
}

export class Agent {
  private config: Config;
  private actuator: Actuator;
  private token: string | null;
  private sessionId: string;
  private captureFn: (config: Config) => Promise<Screenshot>;
  private chatFn: typeof chatCompletion;
  private sleepFn: (ms: number) => Promise<void>;

  constructor(deps: AgentDeps) {
    this.config = deps.config;
    this.actuator = deps.actuator;
    this.token = deps.token;
    this.sessionId = deps.sessionId ?? ("omarchy-dive-" + crypto.randomUUID());
    this.captureFn =
      deps.capture ??
      ((config) =>
        captureScreen({
          config: config.capture,
          maxBytes: config.maxScreenshotBytes,
          blockedApps: config.safety.blockedApps,
        }));
    this.chatFn = deps.chat ?? chatCompletion;
    this.sleepFn = deps.sleep ?? defaultSleep;
  }

  private async capture(hooks: AgentHooks): Promise<Screenshot> {
    await hooks.onBeforeCapture?.();
    try {
      return await this.captureFn(this.config);
    } finally {
      await hooks.onAfterCapture?.();
    }
  }

  async run(transcript: string, signal: AbortSignal, hooks: AgentHooks = {}): Promise<AgentResult> {
    const annotations: Annotation[] = [];
    const tools = this.config.safety.requireConfirmation
      ? TOOL_SCHEMAS
      : TOOL_SCHEMAS.filter((tool) => tool.function.name !== "request_approval");
    const messages: ChatMessage[] = [{ role: "system", content: systemPrompt(this.config) }];
    let steps = 0;
    let finalMessage = "";
    let currentShot = await this.capture(hooks);
    messages.push({
      role: "user",
      content: [
        { type: "text", text: userPrompt(transcript, currentShot) },
        { type: "image_url", image_url: { url: currentShot.dataUrl } },
      ],
    });

    while (steps < this.config.maxSteps) {
      throwIfAborted(signal);
      hooks.onAction?.(steps === 0 ? "Looking at the screen..." : "Deciding the next step...");
      const response = await this.chatFn({
        config: this.config,
        token: this.token,
        messages,
        tools,
        sessionId: this.sessionId,
        signal,
      });
      steps += 1;
      messages.push(response.assistantMessage as ChatMessage);

      if (response.toolCalls.length === 0) {
        finalMessage = response.content.trim() || "Done.";
        break;
      }

      let finished = false;
      for (const call of response.toolCalls) {
        throwIfAborted(signal);
        hooks.onAction?.("Running " + call.function.name + "...");
        const ctx: ToolContext = {
          actuator: this.actuator,
          monitor: currentShot.monitor,
          screenshotWidth: currentShot.width,
          screenshotHeight: currentShot.height,
          annotations,
          sleep: this.sleepFn,
          onAnnotations: hooks.onAnnotations,
          requestApproval: hooks.onRequestApproval
            ? (action, detail) => hooks.onRequestApproval!({ action, detail })
            : async () => !this.config.safety.requireConfirmation,
        };
        hooks.onToolCall?.(call);
        const execution = await executeToolCall(call, ctx);
        messages.push({ role: "tool", tool_call_id: call.id, content: execution.output });
        if (execution.finished) {
          finished = true;
          finalMessage = execution.finalMessage || "Done.";
          break;
        }
      }
      if (finished) break;
      throwIfAborted(signal);
      pruneImages(messages);
      currentShot = await this.capture(hooks);
      messages.push({
        role: "user",
        content: [
          { type: "text", text: "Current screenshot after the actions (" + String(currentShot.width) + "x" + String(currentShot.height) + " pixels):" },
          { type: "image_url", image_url: { url: currentShot.dataUrl } },
        ],
      });
    }

    if (!finalMessage) finalMessage = "Reached the maximum number of steps (" + String(this.config.maxSteps) + ").";
    return { finalMessage, steps };
  }
}
