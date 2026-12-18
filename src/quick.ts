import { type ChatMessage, type chatCompletion, chatCompletion as defaultChatCompletion } from "./chat";
import { Config } from "./config";
import { RunCommand, runCommand } from "./exec";

const REWRITE_SYSTEM =
  "Rewrite the user's text according to their spoken instruction. Preserve the original language unless asked otherwise. Return only the rewritten text, with no quotes and no commentary.";

const QUICK_MAX_TOKENS = 2048;

export interface RewriteDictationInput {
  text: string;
  instruction: string;
  config: Config;
  token: string | null;
  signal?: AbortSignal;
  chat?: typeof chatCompletion;
}

export async function rewriteDictation(input: RewriteDictationInput): Promise<string> {
  const chat = input.chat ?? defaultChatCompletion;
  const messages: ChatMessage[] = [
    { role: "system", content: REWRITE_SYSTEM },
    { role: "user", content: "Text:\n" + input.text + "\n\nInstruction:\n" + input.instruction },
  ];
  const response = await chat({
    config: input.config,
    token: input.token,
    messages,
    tools: [],
    sessionId: "omarchy-dive-quick-" + crypto.randomUUID(),
    signal: input.signal,
    maxTokens: QUICK_MAX_TOKENS,
  });
  const content = response.content.trim();
  if (!content) throw new Error("Quick write model returned empty text");
  return content;
}

export async function readSelectionText(run: RunCommand = runCommand): Promise<string> {
  try {
    const primary = await run("wl-paste", ["--primary", "--no-newline"], { timeoutMs: 1500 });
    if (primary.code === 0 && !primary.timedOut && primary.stdout.trim()) {
      return primary.stdout.trim();
    }
  } catch {
    // fall through to clipboard
  }
  try {
    const clipboard = await run("wl-paste", ["--no-newline"], { timeoutMs: 1500 });
    if (clipboard.code === 0 && !clipboard.timedOut) {
      return clipboard.stdout.trim();
    }
  } catch {
    // no clipboard text
  }
  return "";
}
