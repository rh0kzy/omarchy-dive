# Quick-Write Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Wayland-native quick-write mode to Omarchy Dive: `omarchy-dive quick` dictates cleaned text at the cursor; `omarchy-dive quick --rewrite` rewrites selected/copied text from a spoken instruction. No screenshots, no agent loop — the answer to Claude quick write that actually works on Omarchy/Wayland.

**Architecture:** A new daemon control command `quick` reuses Hex dictation + `parec` VAD; on silence it transcribes, optionally calls the configured provider with a tiny cleanup/rewrite prompt (`maxTokens` 2048), and pastes the plain-text result via the clipboard-safe `Actuator.type`. `quick.cleanup` (default true) can be skipped with `--raw`; rewrite reads `wl-paste --primary` (fallback clipboard) before recording the spoken instruction. A CLI command and two Hyprland bindings expose it; stop phrases cancel.

**Tech Stack:** Bun 1.4.4, TypeScript (zero npm deps), Hex, `parec`, `wl-paste`, `Actuator.type`, existing provider layer (`chatCompletion`, `resolveProviderToken`).

**Spec:** `docs/superpowers/specs/2026-12-18-best-in-class-design.md`

**Prerequisite:** Plan 1 (`docs/superpowers/plans/2026-12-18-realtime-bargein.md`) landed — this plan consumes `isStopPhrase` (`src/voice.ts`), `queueHex`, `bargeArmed`, `disarmBargeIn` (`src/daemon.ts`).

## Global Constraints

- Zero runtime npm dependencies; `bun test` offline only.
- Code style: double quotes, semicolons, explicit types, string concatenation with `+`, flat files in `src/`.
- Never edit `/usr/share/omarchy/`; plugin id stays `rh0kzy.dive`; no symlinks in plugin folder.
- Secrets/tokens never logged or stored; quick-write sends only transcript (+ selected/copied text for rewrite) to the configured provider when cleanup/rewrite uses the model; no screenshot is taken.
- Quick text never replaces the user's clipboard permanently — reuse `Actuator.type` which restores previous text clipboard.
- Live service restarts / real microphone checks require user approval; tests are offline.
- Conventional commits, one commit per task minimum.
- Do not rename/push/change visibility or post upstream without approval.

## Review Focus

- **No screenshot/agent loop:** quick mode must never call the runner/screenshot path; only `quickRunner` + `typeText`; pinned by Task 6 daemon tests (runner factory never called).
- **Stop phrases / stop:** saying "stop"/"cancel" or pressing Stop cancels quick mode without typing anything; pinned by Task 6 tests.
- **Selection safety:** `--rewrite` with no selected/copied text fails with a clear error before opening the mic; pinned by Task 4 + Task 6 tests.
- **Raw mode:** `--raw` (or `quick.cleanup: false`) types the transcript without any provider call/token resolution; pinned by Task 1/Task 6 tests and default runner logic.
- **Control validation:** invalid `quick` mode is rejected; `quick` accepted by control socket; pinned by Task 5/6 tests.
- **No typed-text leak:** quick mode writes only to `Actuator.type`; audit log (Plan 3) must never store quick transcript content — keep quick mode out of tool audit entries.

---

### Task 1: Add `quick.cleanup` config

**Files:**
- Modify: `src/config.ts` (`QuickConfig`, `Config`, `defaultConfig`, `applyConfigFile`)
- Modify: `tests/config.test.ts`

**Interfaces:**
- Produces: `export interface QuickConfig { cleanup: boolean }`; `Config.quick: QuickConfig`; default `{ cleanup: true }`; parser accepts `quick.cleanup` boolean or fails `"config.quick.cleanup must be a boolean"`.

- [ ] **Step 1: Write failing tests**

In `tests/config.test.ts` (same `withConfigFile` + `loadConfig` pattern as the existing tests):
```ts
test("quick cleanup defaults on", () => {
  expect(defaultConfig().quick.cleanup).toBe(true);
});
test("loadConfig reads quick.cleanup false", () => {
  withConfigFile(JSON.stringify({ quick: { cleanup: false } }), (path) => {
    const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
    expect(cfg.quick.cleanup).toBe(false);
  });
});
test("loadConfig rejects non-boolean quick.cleanup", () => {
  withConfigFile(JSON.stringify({ quick: { cleanup: "yes" } }), (path) => {
    expect(() => loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path })).toThrow("config.quick.cleanup must be a boolean");
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/config.test.ts`
Expected: FAIL — `quick` undefined.

- [ ] **Step 3: Implement config**

In `src/config.ts`:
```ts
export interface QuickConfig {
  cleanup: boolean;
}
export interface Config {
  // ...
  quick: QuickConfig;
}
```
Default `quick: { cleanup: true }`. In `applyConfigFile`, clone `quick: { ...base.quick }` and add:
```ts
if (raw.quick !== undefined) {
  if (!isRecord(raw.quick)) fail("config.quick must be an object");
  if (raw.quick.cleanup !== undefined) {
    if (typeof raw.quick.cleanup !== "boolean") fail("config.quick.cleanup must be a boolean");
    next.quick.cleanup = raw.quick.cleanup;
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/config.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/config.ts tests/config.test.ts
git commit -m "feat(config): add quick-write cleanup setting"
```

---

### Task 2: Optional per-call `maxTokens`

**Files:**
- Modify: `src/chat.ts` (`ChatCallOptions`)
- Modify: `src/openai.ts`, `src/anthropic.ts` (request body `max_tokens`)
- Modify: `tests/openai.test.ts`, `tests/anthropic.test.ts`

**Interfaces:**
- Produces: `ChatCallOptions.maxTokens?: number`; OpenAI adapter body `max_tokens: options.maxTokens ?? 1024`; Anthropic adapter body `max_tokens: options.maxTokens ?? 1024`.
- Default behavior unchanged (`1024`).

- [ ] **Step 1: Write failing tests**

In `tests/openai.test.ts` and `tests/anthropic.test.ts`, add tests using the existing fetch-capture pattern:
```ts
test("uses custom maxTokens when provided", async () => {
  // call with maxTokens: 2048; parse captured JSON request body
  expect(body.max_tokens).toBe(2048);
});
```
Existing tests that omit `maxTokens` continue to assert `1024`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/openai.test.ts tests/anthropic.test.ts`
Expected: FAIL — body has `1024` instead of `2048`.

- [ ] **Step 3: Implement option**

`src/chat.ts`: add `maxTokens?: number;` to `ChatCallOptions`. In `src/openai.ts` change `max_tokens: 1024` to `max_tokens: options.maxTokens ?? 1024`. In `src/anthropic.ts` change/omit `max_tokens: 1024` to `max_tokens: options.maxTokens ?? 1024`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/openai.test.ts tests/anthropic.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/chat.ts src/openai.ts src/anthropic.ts tests/openai.test.ts tests/anthropic.test.ts
git commit -m "feat(chat): allow per-call max_tokens"
```

---

### Task 3: Quick model helpers (`src/quick.ts`)

**Files:**
- Create: `src/quick.ts`
- Create: `tests/quick.test.ts`

**Interfaces:**
```ts
export interface CleanDictationInput {
  text: string;
  config: Config;
  token: string | null;
  signal?: AbortSignal;
  chat?: typeof chatCompletion;
}
export async function cleanDictation(input: CleanDictationInput): Promise<string>;

export interface RewriteDictationInput {
  text: string;
  instruction: string;
  config: Config;
  token: string | null;
  signal?: AbortSignal;
  chat?: typeof chatCompletion;
}
export async function rewriteDictation(input: RewriteDictationInput): Promise<string>;
```
Both build `messages` (system + one user message), call `chat({ config, token, messages, tools: [], sessionId: "omarchy-dive-quick-" + crypto.randomUUID(), signal, maxTokens: 2048 })`, trim `response.content`, and throw `new Error("Quick write model returned empty text")` when empty. No image parts, no tools.

- [ ] **Step 1: Write failing tests**

In `tests/quick.test.ts`:
```ts
test("cleanDictation asks for cleaned text only with no tools", async () => {
  let seen: ChatCallOptions | null = null;
  const chat = (async (opts: ChatCallOptions) => {
    seen = opts;
    return {
      content: "  Hello there.\n",
      toolCalls: [],
      finishReason: "stop",
      assistantMessage: { role: "assistant", content: "  Hello there.\n" },
    };
  }) as typeof chatCompletion;
  const out = await cleanDictation({ text: "hello there", config: defaultConfig(), token: "t", chat });
  expect(out).toBe("Hello there.");
  expect(seen!.tools).toEqual([]);
  expect(seen!.maxTokens).toBe(2048);
  const system = String((seen!.messages[0].content as string));
  expect(system).toMatch(/clean up dictated text/i);
  // user message contains "hello there" as text only (no image_url parts)
});
test("rewriteDictation includes source text and instruction", async () => { /* assert both appear in user message + trimmed result */ });
test("quick helpers reject empty model output", async () => { /* content "   " -> rejects "Quick write model returned empty text" */ });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/quick.test.ts`
Expected: FAIL — module `../src/quick` not found.

- [ ] **Step 3: Implement helpers**

Create `src/quick.ts`:
```ts
import { chatCompletion, ChatCallOptions, ChatMessage } from "./chat";
import { Config } from "./config";

const CLEAN_SYSTEM =
  "You clean up dictated text. Fix punctuation, capitalization and filler words without changing meaning or adding content. Return only the cleaned text, with no quotes and no commentary.";
const REWRITE_SYSTEM =
  "Rewrite the user's text according to their spoken instruction. Preserve the original language unless asked otherwise. Return only the rewritten text, with no quotes and no commentary.";
```
Implement both functions with `messages: [{ role: "system", content: ... }, { role: "user", content: ... }]`. For rewrite include `"Text:\n" + input.text + "\n\nInstruction:\n" + input.instruction`. Use injected `chat ?? chatCompletion`; pass `maxTokens: 2048`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/quick.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/quick.ts tests/quick.test.ts
git commit -m "feat(quick): add dictation cleanup and rewrite model helpers"
```

---

### Task 4: Selection text reader

**Files:**
- Modify: `src/quick.ts`
- Modify: `tests/quick.test.ts`

**Interfaces:**
- Produces: `export async function readSelectionText(run: RunCommand = runCommand): Promise<string>`
- Behavior: try `run("wl-paste", ["--primary", "--no-newline"], { timeoutMs: 1500 })`; if exit 0, not timed out, trimmed stdout non-empty → return trimmed; else try `run("wl-paste", ["--no-newline"], { timeoutMs: 1500 })`; if exit 0, not timed out → return trimmed (can be empty); on errors → `""`. Never throws.

- [ ] **Step 1: Write failing tests**

In `tests/quick.test.ts`:
```ts
test("readSelectionText prefers primary selection", async () => {
  const calls: string[][] = [];
  const run = (async (cmd: string, args: string[]) => {
    calls.push([cmd, ...args]);
    return { code: 0, stdout: " selected text \n", stderr: "", timedOut: false };
  }) as RunCommand;
  expect(await readSelectionText(run)).toBe("selected text");
  expect(calls[0]).toEqual(["wl-paste", "--primary", "--no-newline"]);
});
test("readSelectionText falls back to clipboard and returns empty on failure", async () => {
  // primary code 1, clipboard stdout "copied" -> "copied"
  // both code 1 or timedOut -> ""
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/quick.test.ts`
Expected: FAIL — `readSelectionText` not exported.

- [ ] **Step 3: Implement reader**

Add imports `RunCommand, runCommand` from `./exec`; implement as specified in Interfaces, wrapping each attempt in try/catch.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/quick.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/quick.ts tests/quick.test.ts
git commit -m "feat(quick): read primary selection or clipboard text"
```

---

### Task 5: Control protocol accepts `quick`

**Files:**
- Modify: `src/state.ts` (`ControlRequest`, control server validation)
- Modify: `tests/state.test.ts`

**Interfaces:**
- `ControlRequest.cmd` union adds `"quick"`; fields add `mode?: "dictate" | "rewrite"; raw?: boolean`.
- Control server's command allowlist includes `"quick"` (reaches handler); daemon validates `mode`/`raw`.

- [ ] **Step 1: Write failing test**

In `tests/state.test.ts` (reuse existing control server test harness):
```ts
test("control server accepts quick requests", async () => {
  // send { cmd: "quick", mode: "dictate", raw: true }; handler receives it and responds ok:true
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/state.test.ts`
Expected: FAIL — response `{ ok: false, error: "invalid command" }`.

- [ ] **Step 3: Implement protocol change**

In `src/state.ts`:
```ts
export interface ControlRequest {
  cmd: "listen" | "stop" | "status" | "ask" | "confirm" | "deny" | "quick";
  text?: string;
  id?: string;
  mode?: "dictate" | "rewrite";
  raw?: boolean;
}
```
Add `request.cmd !== "quick"` to the invalid-command check in `startControlServer` (keep the existing checks).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/state.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/state.ts tests/state.test.ts
git commit -m "feat(state): accept quick control command"
```

---

### Task 6: Daemon quick-write flow

**Files:**
- Modify: `src/daemon.ts`
- Modify: `tests/daemon.test.ts`

**Interfaces:**
- Produces:
```ts
export interface QuickRequest {
  mode: "dictate" | "rewrite";
  transcript: string;
  sourceText: string;
  cleanup: boolean;
  signal: AbortSignal;
}
export type DaemonQuickRunner = (request: QuickRequest) => Promise<string>;
```
- `DaemonOptions` adds `readSelection?: () => Promise<string>`, `typeText?: (text: string) => Promise<void>`, `createQuickRunner?: (config: Config, env: NodeJS.ProcessEnv) => DaemonQuickRunner`.
- Defaults: `readSelection = readSelectionText`; `typeText = (text) => new Actuator().type(text)`; `createQuickRunner` returns async runner: dictate + `cleanup === false` → `transcript.trim()`; dictate + cleanup → resolve token (`resolveProviderToken`) + `cleanDictation`; rewrite → resolve token + `rewriteDictation`.
- `DiveDaemon.handleControl` handles `{ cmd: "quick", mode?, raw? }` via `beginQuick`.
- State during quick listening: `phase: "listening"`, `message: "Dictating..."` (dictate) or `"Say how to rewrite it..."` (rewrite); during model: `phase: "working"` with action `"Cleaning up..."` / `"Rewriting..."` / `"Typing..."` (raw dictate); final `phase: "idle"`, `message: "Typed."` (dictate) or `"Replaced."` (rewrite); errors → `phase: "error"`, `error: message`; stop → `idle`/`"Stopped."`.

- [ ] **Step 1: Write failing daemon tests**

In `tests/daemon.test.ts` add a quick-test helper capturing `typeText` calls and runner requests:
```ts
function makeQuickDeps() {
  const typed: string[] = [];
  const requests: QuickRequest[] = [];
  return {
    typed,
    requests,
    typeText: async (text: string) => { typed.push(text); },
    createQuickRunner: () => async (request: QuickRequest) => {
      requests.push(request);
      return request.mode === "dictate" ? "Hello world." : "Rewritten.";
    },
  };
}
```
Add tests (using the controlled watcher helper from Plan 1 and `noBarge()` base config):
1. **dictate cleaned:** `hexState.next = { status: "ok", transcript: "hello world" }`; send `{ cmd: "quick" }`; expect `{ ok: true }`, state `listening`/"Dictating..."; `watcher.silence()`; wait `typed` equals `["Hello world."]`; expect `requests[0]` matches `{ mode: "dictate", transcript: "hello world", cleanup: true, sourceText: "" }`; state idle `"Typed."`; `createRunner` (agent runner) never called; `hexState.ops` is `["start", "stop"]` (or includes `start` then `stop`).
2. **raw skips cleanup:** send `{ cmd: "quick", raw: true }`; silence returns transcript; expect runner request `cleanup === false`.
3. **rewrite:** `readSelection: async () => "original text"`; control `{ cmd: "quick", mode: "rewrite" }`; state listening `"Say how to rewrite it..."`; hex next transcript `"make it shorter"`; silence; runner request `{ mode: "rewrite", transcript: "make it shorter", sourceText: "original text", cleanup: true }`; typed `"Rewritten."`; state idle `"Replaced."`.
4. **rewrite without selection:** `readSelection: async () => "   "`; control returns `{ ok: false, error: "No selected or copied text to rewrite." }`; state phase `error`; `hexState.starts === 0`.
5. **stop cancels:** runner returns a pending promise; send `quick`, trigger silence, wait state working; send `stop`; wait idle `"Stopped."`; `typed` stays empty; request signal aborted.
6. **stop phrase:** `hexState.next = { status: "ok", transcript: "cancel" }`; quick; silence → state idle `"Stopped."`; `requests` empty; `typed` empty.
7. **model error:** `createQuickRunner` throws `Error("model down")`; quick; silence → state error contains `"model down"`; `typed` empty.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/daemon.test.ts`
Expected: FAIL — `quick` control returns `unknown command` / `invalid command`.

- [ ] **Step 3: Implement quick flow in `src/daemon.ts`**

Imports: `Actuator` already imported; add `cleanDictation, readSelectionText, rewriteDictation` from `./quick`; `isStopPhrase` from `./voice`; `resolveProviderToken` already imported.

Add fields:
```ts
private quickPending: { mode: "dictate" | "rewrite"; sourceText: string; cleanup: boolean } | null = null;
private readSelectionFn: () => Promise<string>;
private typeTextFn: (text: string) => Promise<void>;
private createQuickRunnerFn: (config: Config, env: NodeJS.ProcessEnv) => DaemonQuickRunner;
```
Initialize from options/defaults in constructor.

`handleControl`: add `if (request.cmd === "quick") return this.beginQuick(request);`

`beginQuick(request: ControlRequest): Promise<ControlResponse>`:
1. `const mode = request.mode ?? "dictate"; if (mode !== "dictate" && mode !== "rewrite") return { ok: false, error: "mode must be dictate or rewrite" };`
2. `this.refreshConfig();`
3. Cancel current activity: capture `const wasListening = this.listening;`; `this.listening = false; this.stopVoiceWatcher(); this.quickPending = null; this.disarmBargeIn(); this.seq += 1; this.pendingTask = null; this.resolvePendingApproval(false); this.abortTask(); if (wasListening) void this.queueHex(() => this.hex.cancel()).catch(() => {});` Let `const mySeq = this.seq;`.
4. Rewrite source: `let sourceText = ""; if (mode === "rewrite") { sourceText = await this.readSelectionFn(); if (mySeq !== this.seq) return { ok: false, error: "Cancelled" }; if (!sourceText.trim()) { setState error phase, error: "No selected or copied text to rewrite.", message/action undefined, annotations [], hideHud false; return { ok: false, error: "No selected or copied text to rewrite." }; } }`
5. `this.quickPending = { mode, sourceText, cleanup: request.raw === true ? false : this.config.quick.cleanup };`
6. `try { await this.queueHex(() => this.hex.start()); } catch (error) { this.quickPending = null; if (mySeq === this.seq) setState error phase/error message; return { ok: false, error: message }; } if (mySeq !== this.seq) return { ok: false, error: "Cancelled" };`
7. `this.listening = true; const message = mode === "dictate" ? "Dictating..." : "Say how to rewrite it..."; setState({ phase: "listening", transcript: undefined, message, action: undefined, error: undefined, annotations: [], hideHud: false }); this.startVoiceWatcher(); return { ok: true, message };`

`finishTranscript`: after `if (mySeq !== this.seq) return;` and `const quick = this.quickPending;`:
- if `result.status === "ok"`: stop phrase check (existing from Plan 1) should clear `quickPending = null` too before returning Stopped; if `quick` → `this.quickPending = null; this.startQuickTask(mySeq, quick, result.transcript); return;` else existing `requestTask`.
- `no-speech` and error branches: clear `this.quickPending = null;` before setting state.

`startQuickTask(mySeq, pending, transcript)`:
```ts
private startQuickTask(
  mySeq: number,
  pending: { mode: "dictate" | "rewrite"; sourceText: string; cleanup: boolean },
  transcript: string,
): void {
  const action =
    pending.mode === "rewrite"
      ? "Rewriting..."
      : pending.cleanup
        ? "Cleaning up..."
        : "Typing...";
  this.setState({
    phase: "working",
    transcript,
    action,
    message: undefined,
    error: undefined,
    annotations: [],
    hideHud: false,
  });
  const controller = new AbortController();
  this.taskAbort = controller;
  void this.executeQuick(mySeq, pending, transcript, controller);
}
```
`executeQuick`:
```ts
private async executeQuick(
  mySeq: number,
  pending: { mode: "dictate" | "rewrite"; sourceText: string; cleanup: boolean },
  transcript: string,
  controller: AbortController,
): Promise<void> {
  try {
    const runner = this.createQuickRunnerFn(this.config, this.env);
    const output = await runner({
      mode: pending.mode,
      transcript,
      sourceText: pending.sourceText,
      cleanup: pending.cleanup,
      signal: controller.signal,
    });
    if (mySeq !== this.seq) return;
    if (!output.trim()) throw new Error("Quick write produced no text");
    if (this.taskAbort === controller) this.taskAbort = null;
    await this.typeTextFn(output);
    if (mySeq !== this.seq) return;
    this.setState({
      phase: "idle",
      message: pending.mode === "dictate" ? "Typed." : "Replaced.",
      action: undefined,
      error: undefined,
      annotations: [],
      hideHud: false,
    });
  } catch (error) {
    if (mySeq !== this.seq) return;
    if (this.taskAbort === controller) this.taskAbort = null;
    const err = error instanceof Error ? error : new Error(String(error));
    if (err.name === "AbortError" || controller.signal.aborted) {
      this.setState({ phase: "idle", message: "Stopped.", action: undefined, error: undefined, annotations: [], hideHud: false });
      return;
    }
    this.setState({ phase: "error", error: err.message, message: undefined, action: undefined, annotations: [], hideHud: false });
  }
}
```
Clear `this.quickPending = null` in `stopAll`, `close`, `beginListen`, `ask` (and before `requestTask` if not already). Default quick runner implementation in `defaultCreateQuickRunner(config, env)` exactly as in Interfaces (dictate: raw returns `req.transcript.trim()`, cleanup uses `resolveProviderToken` + `cleanDictation`; rewrite checks sourceText, resolves token, calls `rewriteDictation`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/daemon.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/daemon.ts tests/daemon.test.ts
git commit -m "feat(daemon): add quick-write dictation and rewrite flow"
```

---

### Task 7: CLI `quick` command

**Files:**
- Modify: `src/cli.ts`

**Interfaces:**
- `omarchy-dive quick [--rewrite] [--raw] [--json]` sends `{ cmd: "quick", mode: flags.has("--rewrite") ? "rewrite" : "dictate", raw: flags.has("--raw") }` over the control socket, prints response message/error, exits 0 on ok / 1 on failure / 1 if daemon unreachable.
- Help line added.

- [ ] **Step 1: Implement command**

In `src/cli.ts` `HELP` add:
```
"  quick [--rewrite] [--raw]  Dictate cleaned text at the cursor (--rewrite rewrites selected/copied text)",
```
In `main`, add a branch before `provider` (follow the `listen`/`stop` error handling pattern):
```ts
if (command === "quick") {
  const paths = getPaths();
  const mode: "dictate" | "rewrite" = flags.has("--rewrite") ? "rewrite" : "dictate";
  const raw = flags.has("--raw");
  try {
    const result = await sendControlCommand(paths.controlSocket, { cmd: "quick", mode, raw });
    if (flags.has("--json")) console.log(JSON.stringify(result));
    if (!result.ok) {
      console.error(result.error ?? "quick failed");
      return 1;
    }
    if (!flags.has("--json")) console.log(result.message ?? "Quick write...");
    return 0;
  } catch (error) {
    console.error("Could not reach Omarchy Dive daemon: " + (error instanceof Error ? error.message : String(error)));
    return 1;
  }
}
```

- [ ] **Step 2: Verify manually offline**

Run: `bun run src/cli.ts help | grep -F "quick [--rewrite] [--raw]"`
Expected: prints the quick help line.
Run: `bun run src/cli.ts quick --rewrite` with no daemon running
Expected: exit 1, message `Could not reach Omarchy Dive daemon: ...` (no crash). Note: do not start/restart the live daemon in this step.

- [ ] **Step 3: Run tests**

Run: `bun test`
Expected: all pass.

- [ ] **Step 4: Commit**

```bash
git add src/cli.ts
git commit -m "feat(cli): add quick command"
```

---

### Task 8: Bindings, README and e2e documentation

**Files:**
- Modify: `scripts/hypr-bindings.lua`
- Modify: `README.md`
- Modify: `docs/e2e.md`

**Interfaces:**
- Consumes: all prior tasks.

- [ ] **Step 1: Add Hyprland bindings**

In `scripts/hypr-bindings.lua` append:
```lua
-- Quick write: dictate / rewrite without screen capture
o.bind("SUPER + ALT + W", "Omarchy Dive dictate", "omarchy-dive quick")
o.bind("SUPER + ALT + SHIFT + W", "Omarchy Dive rewrite", "omarchy-dive quick --rewrite")
```
Update the README install bindings snippet to show these lines too.

- [ ] **Step 2: Update README**

- Features table: add row **Quick write** — `omarchy-dive quick` dictates cleaned text at the cursor (Hex + VAD, no screenshots); `--rewrite` edits selected/copied text from a spoken instruction; `--raw` skips the cleanup model; works on Wayland/Hyprland.
- Usage table: **Dictate anywhere** — `omarchy-dive quick` (or `Super+Alt+W`); **Rewrite selection** — select/copy text, then `omarchy-dive quick --rewrite` (`Super+Alt+Shift+W`).
- Configuration JSON add `"quick": { "cleanup": true }` + bullet: cleanup default `true`; set `false` or pass `--raw` to paste the raw Hex transcript without calling a model; rewrite reads primary selection (`wl-paste --primary`) falling back to the clipboard, then pastes plain text at the cursor via the clipboard-safe actuator.
- Privacy section: quick write sends no screenshots; in cleanup/rewrite mode only transcript (and selected/copied text for rewrite) goes to the configured provider; `--raw` sends nothing to the model.
- Limitations: rewrite replaces selection/clipboard content as plain text (formatting lost); terminals/password fields remain the app's responsibility; selection read requires `wl-paste` (already a runtime requirement).

- [ ] **Step 3: Append e2e entry**

In `docs/e2e.md` add `## Quick write (2026-12-18)` with offline verification (bun test count, CLI help/offline check) and a clearly marked todo for user-approved live smoke: update Hyprland binding, restart service, focus a text field, `omarchy-dive quick` speak and confirm cleaned text typed; select text and `omarchy-dive quick --rewrite` speak an instruction and confirm replacement; verify no screenshot/tool action occurred.

- [ ] **Step 4: Run full verification**

Run: `bun test`
Expected: all pass.
Run: `bash -n scripts/install.sh scripts/uninstall.sh`
Expected: clean.
Run: `omarchy plugin validate .`
Expected: exit 0.

- [ ] **Step 5: Commit**

```bash
git add scripts/hypr-bindings.lua README.md docs/e2e.md
git commit -m "docs: document quick-write dictation and rewrite"
```
