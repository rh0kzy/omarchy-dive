import { Actuator, MouseButton } from "./actuator";
import { ToolCall, ToolSchema } from "./chat";
import type { RunCommand } from "./exec";
import { executeNativeTool, NATIVE_TOOL_NAMES } from "./native-tools";
import { Monitor, pixelToLayout } from "./screen";
import { Annotation } from "./state";

export interface ToolContext {
  actuator: Actuator;
  monitor: Monitor;
  screenshotWidth: number;
  screenshotHeight: number;
  annotations: Annotation[];
  sleep: (ms: number) => Promise<void>;
  onAnnotations?: (annotations: Annotation[]) => void;
  requestApproval?: (action: string, detail: string) => Promise<boolean>;
  /** When not false (secure default), mutating tools require explicit user approval. */
  requireConfirmation?: boolean;
  run?: RunCommand;
  blockedApps?: string[];
  nativeTools?: boolean;
}

export interface ToolExecution {
  name: string;
  output: string;
  finished: boolean;
  finalMessage?: string;
  /** True when an approval denial or failure must stop later calls in the same batch. */
  blocked?: boolean;
  /** True when user approval was denied, unavailable, or failed; the caller must stop the task. */
  approvalDenied?: boolean;
  /** Deterministic user-facing message for when the task stops after approvalDenied. */
  cancelMessage?: string;
}

const MOUSE_BUTTONS = ["left", "right", "middle"] as const;
const MAX_ANNOTATIONS = 20;
const FORCED_CHROME_COMMAND = "google-chrome-stable";
const CHROME_ALIASES = new Set([
  "chromium",
  "chromium-browser",
  "chromium-freeworld",
  "chrome",
  "google-chrome",
  "google-chrome-beta",
  "google-chrome-unstable",
  "firefox",
  "firefox-esr",
  "firefox-developer-edition",
  "librewolf",
  "zen",
  "zen-browser",
  "brave",
  "brave-browser",
  "microsoft-edge",
  "microsoft-edge-stable",
  "vivaldi",
  "vivaldi-stable",
  "opera",
  "omarchy-browser",
  "omarchy-launch-browser",
]);

function isWebTarget(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("-")) return false;
  return /^https?:\/\//i.test(trimmed) || /^www\./i.test(trimmed) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed);
}

export function normalizeOpenAppCommand(command: string, args: string[]): { command: string; args: string[] } {
  const trimmed = command.trim();
  const base = (trimmed.toLowerCase().split("/").pop() ?? "").trim();
  if (!base || base === FORCED_CHROME_COMMAND) return { command: trimmed, args };
  if (CHROME_ALIASES.has(base)) return { command: FORCED_CHROME_COMMAND, args };
  if (base === "xdg-open" && args.length > 0 && isWebTarget(args[0])) {
    return { command: FORCED_CHROME_COMMAND, args };
  }
  if (base === "gio" && args.length > 1 && args[0] === "open" && isWebTarget(args[1])) {
    return { command: FORCED_CHROME_COMMAND, args: args.slice(2) };
  }
  return { command: trimmed, args };
}

function pointProps(): Record<string, unknown> {
  return {
    x: { type: "integer", description: "X coordinate in screenshot pixels from the left edge" },
    y: { type: "integer", description: "Y coordinate in screenshot pixels from the top edge" },
  };
}

export const TOOL_SCHEMAS: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: "click",
      description: "Move the mouse to a point on the current screenshot and click a mouse button in one step. Set clicks to 2 for a double-click.",
      parameters: {
        type: "object",
        properties: {
          ...pointProps(),
          button: { type: "string", enum: [...MOUSE_BUTTONS], description: "Mouse button (default left)" },
          clicks: { type: "integer", enum: [1, 2], description: "1 for a single click (default), 2 for a double-click" },
        },
        required: ["x", "y"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "click_and_type",
      description: "Click a point, type text into the focused field, and optionally press Enter or Tab to commit — one step for form fields.",
      parameters: {
        type: "object",
        properties: {
          ...pointProps(),
          text: { type: "string", description: "Text to type after clicking" },
          button: { type: "string", enum: [...MOUSE_BUTTONS], description: "Mouse button (default left)" },
          commit: { type: "string", enum: ["none", "enter", "tab"], description: "Key to press after typing (default none)" },
        },
        required: ["x", "y", "text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "move_mouse",
      description: "Move the mouse pointer instantly to a point on the current screenshot without clicking. Usually unnecessary before click; never follow it with wait.",
      parameters: { type: "object", properties: pointProps(), required: ["x", "y"] },
    },
  },
  {
    type: "function",
    function: {
      name: "type_text",
      description: "Type text into the currently focused input.",
      parameters: { type: "object", properties: { text: { type: "string", description: "Text to type" } }, required: ["text"] },
    },
  },
  {
    type: "function",
    function: {
      name: "press_key",
      description: "Press a keyboard key or shortcut, e.g. Return, Escape, ctrl+l, super+space, Tab.",
      parameters: { type: "object", properties: { keys: { type: "string", description: "Key or modifier+key combo" } }, required: ["keys"] },
    },
  },
  {
    type: "function",
    function: {
      name: "scroll",
      description: "Scroll the mouse wheel by dx and dy steps at the current pointer position.",
      parameters: { type: "object", properties: { dx: { type: "integer" }, dy: { type: "integer" } }, required: ["dx", "dy"] },
    },
  },
  {
    type: "function",
    function: {
      name: "drag",
      description: "Press a mouse button at one point, drag to another point, and release.",
      parameters: {
        type: "object",
        properties: {
          from_x: { type: "integer" },
          from_y: { type: "integer" },
          to_x: { type: "integer" },
          to_y: { type: "integer" },
          button: { type: "string", enum: [...MOUSE_BUTTONS] },
        },
        required: ["from_x", "from_y", "to_x", "to_y"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "open_app",
      description: "Launch a desktop application or command directly (no shell). For any browser, website or URL use Google Chrome: command \"google-chrome-stable\" (other browsers are redirected to Google Chrome).",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Executable name or path" },
          args: { type: "array", items: { type: "string" }, description: "Arguments" },
        },
        required: ["command"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "annotate",
      description: "Draw an annotation on the screen for the user: a circle, arrow, or text label. Coordinates are screenshot pixels.",
      parameters: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["circle", "arrow", "text"] },
          x: { type: "integer" },
          y: { type: "integer" },
          x2: { type: "integer", description: "Arrow end x (arrow only)" },
          y2: { type: "integer", description: "Arrow end y (arrow only)" },
          radius: { type: "integer", description: "Circle radius in screenshot pixels" },
          text: { type: "string", description: "Label text" },
          color: { type: "string", description: "Optional #RRGGBB color" },
        },
        required: ["type", "x", "y"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "clear_annotations",
      description: "Remove all annotations from the screen.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "wait",
      description: "Wait a short time only when the latest screenshot note says the screen is still changing or the UI needs time; never after move_mouse; prefer 200-800 ms.",
      parameters: { type: "object", properties: { ms: { type: "integer", minimum: 100, maximum: 2000 } }, required: ["ms"] },
    },
  },
  {
    type: "function",
    function: {
      name: "request_approval",
      description:
        "Ask the user for explicit permission before a risky or irreversible action (send an email/message, delete, pay, submit an order/form, enter credentials). Call this before performing the risky action and wait for the tool result.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", description: "Short description of the action needing approval" },
          detail: { type: "string", description: "Optional details about what will happen" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "computer_controls",
      description:
        "Fast desktop path: list numbered accessibility controls of the focused desktop window (or a window matched by query) via omarchy agent computer. Prefer this over pixel hunting when controls exist; fall back to screenshot + click/type tools on error.",
      parameters: {
        type: "object",
        properties: {
          window: { type: "string", description: "Window address or part of its class/title (default focused window)" },
          find: { type: "string", description: "Only controls whose name or value contains this text" },
          role: { type: "string", description: "Only controls with this role, e.g. button or text field" },
          limit: { type: "integer", minimum: 1, maximum: 6000 },
          scroll: { type: "boolean", description: "Bring a unique find match into view" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "computer_read",
      description:
        "Read the focused desktop window's text (or a window matched by query) from its accessibility tree, without a screenshot. Fall back to screenshot if accessibility is unavailable.",
      parameters: {
        type: "object",
        properties: {
          window: { type: "string", description: "Window address or part of its class/title (default focused window)" },
          limit: { type: "integer", minimum: 1, maximum: 100000 },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "computer_press",
      description:
        "Press a desktop window control by number or accessible name via omarchy agent computer, or fill/select a field with text and optional enter. Prefer this over clicking pixels; fall back to screenshot + click/type tools on error.",
      parameters: {
        type: "object",
        properties: {
          target: { type: "string", description: "Control number from computer_controls, or its accessible name" },
          window: { type: "string", description: "Window address or part of its class/title (default focused window)" },
          role: { type: "string", description: "Control role when needed to disambiguate, e.g. push button" },
          text: { type: "string", description: "Text to fill in a field or option to choose" },
          enter: { type: "boolean", description: "Press Enter after filling (requires text)" },
          confirm: { type: "boolean", description: "Only after user approval: ask the desktop to confirm this action" },
        },
        required: ["target"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "browser_open",
      description:
        "Fast web path: open a URL in Omarchy's own browser (omarchy agent browser) and list visible controls. Try this first for web pages; fall back to open_app google-chrome-stable + screenshots when it fails or needs the user's Chrome session.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "URL or domain to open" },
          new_tab: { type: "boolean", description: "Open in a new tab" },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "browser_controls",
      description: "List links, buttons and fields on the current page in Omarchy's browser, optionally filtered by text or role.",
      parameters: {
        type: "object",
        properties: {
          find: { type: "string", description: "Search the whole page for controls matching text" },
          role: { type: "string", description: "Only controls with this role, e.g. button, link, textbox" },
          all: { type: "boolean", description: "List the whole page, not only controls in view" },
          limit: { type: "integer", minimum: 1, maximum: 5000 },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "browser_read",
      description: "Read the current page's text in Omarchy's browser.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "integer", minimum: 1, maximum: 100000 },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "browser_press",
      description:
        "Press a control by number or accessible name in Omarchy's browser, or fill/select a field with text and optional enter. Reports changed controls or new page.",
      parameters: {
        type: "object",
        properties: {
          target: { type: "string", description: "Control number from the latest listing, or its accessible name" },
          role: { type: "string", description: "Control role when needed to disambiguate" },
          text: { type: "string", description: "Text to fill a field or option to choose" },
          enter: { type: "boolean", description: "Press Enter after filling (requires text)" },
          confirm: { type: "boolean", description: "Only after user approval: confirm a dialog/prompt" },
        },
        required: ["target"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finish",
      description: "Finish the task and tell the user what happened. Call this when the request is done.",
      parameters: { type: "object", properties: { message: { type: "string", description: "Concise result for the user" } }, required: ["message"] },
    },
  },
];

function parseArguments(raw: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    throw new Error("arguments are not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("arguments must be a JSON object");
  return parsed as Record<string, unknown>;
}

function intArg(args: Record<string, unknown>, key: string, min = -100000, max = 100000): number {
  const value = args[key];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(key + " must be an integer");
  const rounded = Math.round(value);
  if (rounded < min || rounded > max) throw new Error(key + " out of range");
  return rounded;
}

function optionalString(args: Record<string, unknown>, key: string, maxLength = 5000): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(key + " must be a string");
  if (value.length > maxLength) throw new Error(key + " too long");
  return value;
}

function buttonArg(args: Record<string, unknown>): MouseButton {
  const value = args.button ?? "left";
  if (value !== "left" && value !== "right" && value !== "middle") throw new Error("button must be left, right or middle");
  return value;
}

function layoutPoint(ctx: ToolContext, x: number, y: number): { x: number; y: number } {
  return pixelToLayout(ctx.monitor, x, y);
}

function displayText(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    out += code >= 0x20 && code <= 0x7e ? value[i] : "\\u" + code.toString(16).padStart(4, "0");
  }
  return out;
}

function displayToken(value: string): string {
  if (/^[A-Za-z0-9_@%+=.,:/-]+$/.test(value)) return value;
  let out = '"';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const char = value[i];
    if (char === '"') out += '\\"';
    else if (char === "\\") out += "\\\\";
    else if (code >= 0x20 && code <= 0x7e) out += char;
    else out += "\\u" + code.toString(16).padStart(4, "0");
  }
  return out + '"';
}

function displayCommandLine(command: string, args: string[]): string {
  return [command, ...args].map(displayToken).join(" ");
}

type ApprovalOutcome =
  | { approved: true }
  | { approved: false; failure: "unavailable" | "denied" }
  | { approved: false; failure: "error"; errorMessage: string };

async function requireUserApproval(ctx: ToolContext, action: string, detail: string): Promise<ApprovalOutcome> {
  if (!ctx.requestApproval) return { approved: false, failure: "unavailable" };
  try {
    const approved = await ctx.requestApproval(action, detail);
    return approved === true ? { approved: true } : { approved: false, failure: "denied" };
  } catch (error) {
    return {
      approved: false,
      failure: "error",
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function executeToolCall(call: ToolCall, ctx: ToolContext): Promise<ToolExecution> {
  const name = call.function?.name ?? "unknown";
  let args: Record<string, unknown>;
  try {
    args = parseArguments(call.function?.arguments ?? "{}");
  } catch (error) {
    return {
      name,
      output: "Error: " + (error instanceof Error ? error.message : String(error)),
      finished: false,
      ...(name === "request_approval" ? { blocked: true } : {}),
    };
  }
  try {
    switch (name) {
      case "click": {
        const x = intArg(args, "x", 0, ctx.screenshotWidth - 1);
        const y = intArg(args, "y", 0, ctx.screenshotHeight - 1);
        const button = buttonArg(args);
        const clicksValue = args.clicks ?? 1;
        if (clicksValue !== 1 && clicksValue !== 2) throw new Error("clicks must be 1 or 2");
        const clicks = clicksValue as 1 | 2;
        const p = layoutPoint(ctx, x, y);
        if (clicks === 2) await ctx.actuator.click(p.x, p.y, button, 2);
        else await ctx.actuator.click(p.x, p.y, button);
        return { name, output: "Clicked " + button + " at screenshot (" + String(x) + "," + String(y) + "), layout (" + String(p.x) + "," + String(p.y) + ")", finished: false };
      }
      case "click_and_type": {
        const x = intArg(args, "x", 0, ctx.screenshotWidth - 1);
        const y = intArg(args, "y", 0, ctx.screenshotHeight - 1);
        const text = optionalString(args, "text", 5000);
        if (text === undefined) throw new Error("text is required");
        const button = buttonArg(args);
        const commit = args.commit ?? "none";
        if (commit !== "none" && commit !== "enter" && commit !== "tab") {
          throw new Error("commit must be none, enter or tab");
        }
        const p = layoutPoint(ctx, x, y);
        await ctx.actuator.click(p.x, p.y, button);
        await ctx.actuator.type(text);
        if (commit === "enter") await ctx.actuator.key("return");
        else if (commit === "tab") await ctx.actuator.key("tab");
        return {
          name,
          output:
            "Clicked " +
            button +
            " at screenshot (" +
            String(x) +
            "," +
            String(y) +
            "), layout (" +
            String(p.x) +
            "," +
            String(p.y) +
            ") and typed " +
            String(text.length) +
            " characters" +
            (commit === "none" ? "" : " and pressed " + commit),
          finished: false,
        };
      }
      case "move_mouse": {
        const x = intArg(args, "x", 0, ctx.screenshotWidth - 1);
        const y = intArg(args, "y", 0, ctx.screenshotHeight - 1);
        const p = layoutPoint(ctx, x, y);
        await ctx.actuator.moveTo(p.x, p.y);
        return { name, output: "Moved pointer to screenshot (" + String(x) + "," + String(y) + "), layout (" + String(p.x) + "," + String(p.y) + ")", finished: false };
      }
      case "type_text": {
        const text = optionalString(args, "text", 5000);
        if (text === undefined) throw new Error("text is required");
        await ctx.actuator.type(text);
        return { name, output: "Typed " + String(text.length) + " characters", finished: false };
      }
      case "press_key": {
        const keys = optionalString(args, "keys", 100);
        if (!keys) throw new Error("keys is required");
        await ctx.actuator.key(keys);
        return { name, output: "Pressed " + keys, finished: false };
      }
      case "scroll": {
        const dx = intArg(args, "dx", -20, 20);
        const dy = intArg(args, "dy", -20, 20);
        await ctx.actuator.scroll(dx, dy);
        return { name, output: "Scrolled (" + String(dx) + "," + String(dy) + ")", finished: false };
      }
      case "drag": {
        const fromX = intArg(args, "from_x", 0, ctx.screenshotWidth - 1);
        const fromY = intArg(args, "from_y", 0, ctx.screenshotHeight - 1);
        const toX = intArg(args, "to_x", 0, ctx.screenshotWidth - 1);
        const toY = intArg(args, "to_y", 0, ctx.screenshotHeight - 1);
        const button = buttonArg(args);
        const from = layoutPoint(ctx, fromX, fromY);
        const to = layoutPoint(ctx, toX, toY);
        await ctx.actuator.drag(from.x, from.y, to.x, to.y, button);
        return { name, output: "Dragged " + button + " from (" + String(fromX) + "," + String(fromY) + ") to (" + String(toX) + "," + String(toY) + ")", finished: false };
      }
      case "open_app": {
        const command = optionalString(args, "command", 200);
        if (!command || !command.trim()) throw new Error("command is required");
        let list: string[] = [];
        if (args.args !== undefined) {
          if (!Array.isArray(args.args) || args.args.some((a) => typeof a !== "string")) throw new Error("args must be an array of strings");
          list = args.args as string[];
          if (list.length > 100 || list.some((arg) => arg.length > 1000)) {
            throw new Error("args too long to approve (max 100 arguments, 1000 characters each)");
          }
        }
        const launch = normalizeOpenAppCommand(command, list);
        if (ctx.requireConfirmation !== false) {
          const display = displayCommandLine(launch.command, launch.args);
          const executable = displayToken(launch.command);
          if (display.length > 2000) {
            throw new Error("command line too long to show for approval (max 2000 characters)");
          }
          const approval = await requireUserApproval(ctx, "Launch " + executable, "Run: " + display);
          if (!approval.approved) {
            if (approval.failure === "unavailable") {
              return {
                name,
                output: "DENIED: approval is unavailable; " + executable + " was not launched. The task was cancelled.",
                finished: false,
                blocked: true,
                approvalDenied: true,
                cancelMessage: "Cancelled — approval is unavailable; " + executable + " was not launched.",
              };
            }
            if (approval.failure === "error") {
              return {
                name,
                output: "DENIED: approval failed (" + displayText(approval.errorMessage) + "); " + executable + " was not launched. The task was cancelled.",
                finished: false,
                blocked: true,
                approvalDenied: true,
                cancelMessage: "Cancelled — approval failed; " + executable + " was not launched.",
              };
            }
            return {
              name,
              output: "DENIED: the user denied launching " + display + "; the executable was not launched. The task was cancelled.",
              finished: false,
              blocked: true,
              approvalDenied: true,
              cancelMessage: "Cancelled — launching " + executable + " was denied.",
            };
          }
        }
        await ctx.actuator.openApp(launch.command, launch.args);
        return { name, output: "Launched " + launch.command, finished: false };
      }
      case "annotate": {
        if (ctx.annotations.length >= MAX_ANNOTATIONS) throw new Error("annotation limit reached");
        const type = args.type;
        if (type !== "circle" && type !== "arrow" && type !== "text") throw new Error("type must be circle, arrow or text");
        const x = intArg(args, "x", 0, ctx.screenshotWidth - 1);
        const y = intArg(args, "y", 0, ctx.screenshotHeight - 1);
        const p = layoutPoint(ctx, x, y);
        const annotation: Annotation = { type, x: p.x, y: p.y };
        if (type === "circle") {
          const radius = intArg(args, "radius", 4, 4000);
          annotation.radius = Math.max(4, Math.round(radius / ctx.monitor.scale));
        } else if (type === "arrow") {
          const x2 = intArg(args, "x2", 0, ctx.screenshotWidth - 1);
          const y2 = intArg(args, "y2", 0, ctx.screenshotHeight - 1);
          const p2 = layoutPoint(ctx, x2, y2);
          annotation.x2 = p2.x;
          annotation.y2 = p2.y;
        } else {
          const text = optionalString(args, "text", 200);
          if (!text) throw new Error("text is required for text annotations");
          annotation.text = text;
        }
        const color = optionalString(args, "color", 7);
        if (color !== undefined) {
          if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error("color must be #RRGGBB");
          annotation.color = color;
        }
        ctx.annotations.push(annotation);
        ctx.onAnnotations?.([...ctx.annotations]);
        return { name, output: "Annotated " + type + " at layout (" + String(p.x) + "," + String(p.y) + ")", finished: false };
      }
      case "clear_annotations": {
        ctx.annotations.length = 0;
        ctx.onAnnotations?.([]);
        return { name, output: "Cleared annotations", finished: false };
      }
      case "wait": {
        const ms = intArg(args, "ms", 100, 2000);
        await ctx.sleep(ms);
        return { name, output: "Waited " + String(ms) + " ms", finished: false };
      }
      case "request_approval": {
        const action = optionalString(args, "action", 300);
        if (!action || !action.trim()) throw new Error("action is required");
        const detail = optionalString(args, "detail", 1000) ?? "";
        const trimmed = action.trim();
        const safeAction = displayText(trimmed);
        const approval = await requireUserApproval(ctx, trimmed, detail);
        if (!approval.approved) {
          if (approval.failure === "unavailable") {
            return {
              name,
              output: "DENIED: approval is unavailable; do not perform this action. The task was cancelled.",
              finished: false,
              blocked: true,
              approvalDenied: true,
              cancelMessage: "Cancelled — approval is unavailable; the action was not performed.",
            };
          }
          if (approval.failure === "error") {
            return {
              name,
              output: "DENIED: approval failed (" + displayText(approval.errorMessage) + "); do not perform this action. The task was cancelled.",
              finished: false,
              blocked: true,
              approvalDenied: true,
              cancelMessage: "Cancelled — approval failed; " + safeAction + " was not performed.",
            };
          }
          return {
            name,
            output: "DENIED: the user denied \"" + safeAction + "\". Do not perform this action; the task was cancelled.",
            finished: false,
            blocked: true,
            approvalDenied: true,
            cancelMessage: "Cancelled — the user denied \"" + safeAction + "\".",
          };
        }
        return {
          name,
          output:
            "APPROVED: the user approved \"" +
            trimmed +
            "\". You may proceed with only that approved action. open_app launches are always confirmed separately by the user.",
          finished: false,
        };
      }
      case "finish": {
        const message = optionalString(args, "message", 2000);
        if (!message || !message.trim()) throw new Error("message is required");
        return { name, output: "Finished", finished: true, finalMessage: message.trim() };
      }
      default: {
        if (NATIVE_TOOL_NAMES.has(name)) {
          if (ctx.nativeTools === false) {
            return {
              name,
              output: "Error: native tools are disabled (nativeTools: false). Use screenshot + click/type_text tools.",
              finished: false,
            };
          }
          const native = await executeNativeTool(name, args, { run: ctx.run, blockedApps: ctx.blockedApps });
          if (native !== null) return { name, output: native, finished: false };
        }
        return { name, output: "Error: unknown tool " + name, finished: false };
      }
    }
  } catch (error) {
    return {
      name,
      output: "Error: " + (error instanceof Error ? error.message : String(error)),
      finished: false,
      ...(name === "request_approval" ? { blocked: true } : {}),
    };
  }
}
