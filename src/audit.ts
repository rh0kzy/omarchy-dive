import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ToolCall } from "./chat";

export interface AuditEntry {
  time: string;
  kind: "tool";
  name: string;
  detail: string;
}

export function appendAudit(path: string, entry: AuditEntry): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  appendFileSync(path, JSON.stringify(entry) + "\n", { mode: 0o600 });
}

export function readAudit(path: string, limit = 20): AuditEntry[] {
  if (!existsSync(path)) return [];
  const entries: AuditEntry[] = [];
  let raw = "";
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<AuditEntry>;
      if (!parsed || typeof parsed !== "object") continue;
      if (typeof parsed.time !== "string" || typeof parsed.name !== "string") continue;
      if (parsed.kind !== "tool" || typeof parsed.detail !== "string") continue;
      entries.push({ time: parsed.time, kind: "tool", name: parsed.name, detail: parsed.detail });
    } catch {
      // skip malformed line
    }
  }
  const start = Math.max(0, entries.length - Math.max(0, limit));
  return entries.slice(start);
}

export function summarizeToolCall(call: ToolCall): { name: string; detail: string } {
  const name = call.function?.name ?? "unknown";
  let args: Record<string, unknown>;
  try {
    const parsed = JSON.parse(call.function?.arguments || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { name, detail: "" };
    args = parsed as Record<string, unknown>;
  } catch {
    return { name, detail: "" };
  }
  const value = (key: string): unknown => args[key];
  switch (name) {
    case "click":
      return {
        name,
        detail: "x=" + String(value("x")) + " y=" + String(value("y")) + " button=" + String(value("button") ?? "left"),
      };
    case "move_mouse":
      return { name, detail: "x=" + String(value("x")) + " y=" + String(value("y")) };
    case "drag":
      return {
        name,
        detail:
          "from=" + String(value("from_x")) + "," + String(value("from_y")) +
          " to=" + String(value("to_x")) + "," + String(value("to_y")),
      };
    case "scroll":
      return { name, detail: "dx=" + String(value("dx")) + " dy=" + String(value("dy")) };
    case "press_key":
      return { name, detail: "keys=" + String(value("keys") ?? "") };
    case "type_text": {
      const text = typeof args.text === "string" ? args.text : "";
      return { name, detail: "chars=" + String(text.length) };
    }
    case "open_app":
      return { name, detail: "command=" + String(value("command") ?? "") };
    case "annotate":
      return { name, detail: "type=" + String(value("type") ?? "") };
    case "clear_annotations":
      return { name, detail: "" };
    case "wait":
      return { name, detail: "ms=" + String(value("ms")) };
    case "request_approval": {
      const action = typeof args.action === "string" ? args.action : "";
      return { name, detail: "actionChars=" + String(action.length) };
    }
    case "finish": {
      const message = typeof args.message === "string" ? args.message : "";
      return { name, detail: "messageChars=" + String(message.length) };
    }
    default:
      return { name, detail: "" };
  }
}
