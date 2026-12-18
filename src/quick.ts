import { type ChatMessage, type chatCompletion, chatCompletion as defaultChatCompletion } from "./chat";
import { Config } from "./config";

const CLEAN_SYSTEM =
  "You clean up dictated text. Fix punctuation, capitalization and filler words without changing meaning or adding content. Return only the cleaned text, with no quotes and no commentary.";
const REWRITE_SYSTEM =
  "Rewrite the user's text according to their spoken instruction. Preserve the original language unless asked otherwise. Return only the rewritten text, with no quotes and no commentary.";

const QUICK_MAX_TOKENS = 2048;

export interface CleanDictationInput {
  text: string;
  config: Config;
  token: string | null;
  signal?: AbortSignal;
  chat?: typeof chatCompletion;
}

export async function cleanDictation(input: CleanDictationInput): Promise<string> {
  const chat = input.chat ?? defaultChatCompletion;
  const messages: ChatMessage[] = [
    { role: "system", content: CLEAN_SYSTEM },
    { role: "user", content: input.text },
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
