import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendAudit, readAudit, summarizeToolCall } from "../src/audit";
import type { ToolCall } from "../src/chat";

function call(name: string, args: unknown): ToolCall {
  return { id: "1", type: "function", function: { name, arguments: JSON.stringify(args) } };
}

describe("audit", () => {
  test("appendAudit and readAudit round-trip JSONL and respect limit", () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-audit-"));
    try {
      const path = join(dir, "nested", "audit.jsonl");
      appendAudit(path, { time: "t1", kind: "tool", name: "click", detail: "x=1 y=2 button=left" });
      appendAudit(path, { time: "t2", kind: "tool", name: "wait", detail: "ms=100" });
      appendAudit(path, { time: "t3", kind: "tool", name: "finish", detail: "messageChars=2" });
      expect(readFileSync(path, "utf8").trim().split("\n").length).toBe(3);
      const two = readAudit(path, 2);
      expect(two.map((entry) => entry.time)).toEqual(["t2", "t3"]);
      expect(readAudit(path).length).toBe(3);
      writeFileSync(path, readFileSync(path, "utf8") + "not json\n");
      expect(readAudit(path, 10).length).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("summarizeToolCall never exposes typed text or messages", () => {
    const typed = summarizeToolCall(call("type_text", { text: "hunter2" }));
    expect(typed).toEqual({ name: "type_text", detail: "chars=7" });
    expect(JSON.stringify(typed)).not.toContain("hunter2");
    expect(summarizeToolCall(call("finish", { message: "secret" }))).toEqual({ name: "finish", detail: "messageChars=6" });
    expect(summarizeToolCall(call("request_approval", { action: "send password", detail: "x" }))).toEqual({
      name: "request_approval",
      detail: "actionChars=13",
    });
    expect(summarizeToolCall(call("click", { x: 10, y: 20, button: "left" }))).toEqual({
      name: "click",
      detail: "x=10 y=20 button=left",
    });
    expect(summarizeToolCall(call("click", { x: 10, y: 20 }))).toEqual({ name: "click", detail: "x=10 y=20 button=left" });
  });

  test("summarizeToolCall handles malformed arguments", () => {
    const malformed: ToolCall = { id: "1", type: "function", function: { name: "click", arguments: "{bad" } };
    expect(summarizeToolCall(malformed)).toEqual({ name: "click", detail: "" });
  });
});
