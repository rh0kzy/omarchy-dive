import { RunCommand, runCommand } from "./exec";
import type { DictationContext } from "./voice-engine";

export async function activeWindowContext(run: RunCommand = runCommand): Promise<DictationContext> {
  try {
    const result = await run("hyprctl", ["activewindow", "-j"], { timeoutMs: 500 });
    if (result.code !== 0 || result.timedOut) return {};
    const text = result.stdout.trim();
    if (!text) return {};
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const record = parsed as { class?: unknown; title?: unknown };
    const context: DictationContext = {};
    if (typeof record.class === "string" && record.class.trim()) {
      context.application = record.class.trim();
    }
    if (typeof record.title === "string" && record.title.trim()) {
      context.windowTitle = record.title.trim();
    }
    return context;
  } catch {
    return {};
  }
}
