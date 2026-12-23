import { Actuator } from "./actuator";
import { Config } from "./config";
import { RunCommand } from "./exec";
import { CaptureOptions, Monitor, Screenshot, captureScreen, resolveCaptureMonitor } from "./screen";
import { TOOL_SCHEMAS, ToolContext, executeToolCall } from "./tools";

export type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  content: McpContent[];
  isError?: boolean;
}

export interface McpToolSession {
  monitor?: Monitor;
  screenshotWidth?: number;
  screenshotHeight?: number;
}

export interface McpToolDeps {
  actuator: Actuator;
  config: Config;
  run?: RunCommand;
  sleep?: (ms: number) => Promise<void>;
  capture?: (options: CaptureOptions) => Promise<Screenshot>;
  session?: McpToolSession;
}

const ACTION_TOOLS = new Set(["click", "move_mouse", "type_text", "press_key", "scroll", "drag", "open_app", "wait"]);

const SCREENSHOT_TOOL: McpToolDefinition = {
  name: "screenshot",
  description: "Capture the screen and return it as an image. Call this first, and again after actions, to see the screen. Coordinates for click, drag and move_mouse are pixels of this screenshot.",
  inputSchema: { type: "object", properties: {} },
};

export const MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  SCREENSHOT_TOOL,
  ...TOOL_SCHEMAS.filter((schema) => ACTION_TOOLS.has(schema.function.name)).map((schema) => ({
    name: schema.function.name,
    description: schema.function.description,
    inputSchema: schema.function.parameters,
  })),
];

async function resolveMonitor(deps: McpToolDeps, session: McpToolSession): Promise<Monitor> {
  if (!session.monitor) {
    session.monitor = await resolveCaptureMonitor(deps.config.capture, deps.run);
  }
  return session.monitor;
}

export async function callMcpTool(name: string, args: Record<string, unknown>, deps: McpToolDeps): Promise<McpToolResult> {
  const session = deps.session ?? {};
  try {
    if (name === "screenshot") {
      // Always resolve the current target so a task that moves to another
      // monitor picks it up on the next screenshot; actions keep using the
      // cached monitor from the last screenshot for coordinate consistency.
      const monitor = await resolveCaptureMonitor(deps.config.capture, deps.run);
      const capture = deps.capture ?? captureScreen;
      const result = await capture({
        config: deps.config.capture,
        maxBytes: deps.config.maxScreenshotBytes,
        run: deps.run,
        monitor,
        blockedApps: deps.config.safety.blockedApps,
      });
      session.monitor = result.monitor;
      session.screenshotWidth = result.width;
      session.screenshotHeight = result.height;
      return {
        content: [
          { type: "image", data: result.dataUrl.replace(/^data:image\/jpeg;base64,/, ""), mimeType: result.mime },
          {
            type: "text",
            text: "Monitor " + result.monitor.name + " " + String(result.width) + "x" + String(result.height) + " scale " + String(result.monitor.scale),
          },
        ],
      };
    }
    if (!ACTION_TOOLS.has(name)) throw new Error("unknown tool: " + name);
    const monitor = await resolveMonitor(deps, session);
    const context: ToolContext = {
      actuator: deps.actuator,
      monitor,
      screenshotWidth: session.screenshotWidth ?? monitor.width,
      screenshotHeight: session.screenshotHeight ?? monitor.height,
      annotations: [],
      sleep: deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
      requireConfirmation: deps.config.safety.requireConfirmation,
    };
    const execution = await executeToolCall(
      { id: "mcp", type: "function", function: { name, arguments: JSON.stringify(args) } },
      context,
    );
    const result: McpToolResult = { content: [{ type: "text", text: execution.output }] };
    if (execution.output.startsWith("Error:") || execution.output.startsWith("DENIED:")) result.isError = true;
    return result;
  } catch (error) {
    return {
      content: [{ type: "text", text: "Error: " + (error instanceof Error ? error.message : String(error)) }],
      isError: true,
    };
  }
}
