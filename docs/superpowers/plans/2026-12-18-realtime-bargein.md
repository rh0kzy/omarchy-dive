# Real-time Voice Barge-In Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user interrupt a running Omarchy Dive task just by speaking: the task aborts immediately, the utterance becomes the next instruction, and spoken "stop"/"cancel" ends everything without a model call.

**Architecture:** While a task is `working`, the daemon arms Hex dictation plus a `parec` VAD watcher (all Hex calls serialized through a promise queue). Speech onset (two loud 50 ms frames) aborts the task and switches the state to `listening`; existing silence auto-stop transcribes the utterance and dispatches the next task, unless it is a stop phrase. Normal task completion disarms the watcher and cancels the armed Hex recording. Config `voice.bargeIn` (default `true`) enables it; requires `voice.autoStopOnSilence`.

**Tech Stack:** Bun 1.4.4, TypeScript (zero runtime npm deps), Hex, `parec`, existing daemon state machine (`src/daemon.ts`, `src/mic.ts`, `src/voice.ts`, `src/config.ts`).

**Spec:** `docs/superpowers/specs/2026-12-18-best-in-class-design.md`

## Global Constraints

- Zero runtime npm dependencies; hand-rolled JSON/HTTP/validation; `bun test` offline only.
- Code style: double quotes, semicolons, explicit types, string concatenation with `+`, flat files in `src/`.
- Never edit `/usr/share/omarchy/`; plugin id stays `rh0kzy.dive`; no symlinks in plugin folder.
- Secrets are never printed to stdout/stderr, state files, or process arguments; never log tokens.
- Tests must run offline; do not restart `omarchy-shell`, the live service, or use the real microphone without user approval.
- Conventional commits, one commit per task at minimum.
- Do not rename/push/change GitHub visibility or post upstream material.
- Existing behavior must stay green: 117 tests currently pass in 20 files; existing daemon tests that count Hex/watcher calls should opt out of barge-in (`voice.bargeIn: false`) unless they exercise it.

## Review Focus

- **Immediate abort:** speech during `working` aborts the in-flight runner at speech onset, before silence/transcription; pinned by Task 5 test.
- **Idle privacy:** no Hex arm/watcher while idle; only the `working` phase arms barge-in; pinned by Task 4 tests.
- **Clean completion:** normal task completion cancels the armed Hex recording and stops the watcher, so nothing stale is transcribed later; pinned by Task 4 test.
- **Race-free Hex lifecycle:** `stop`, `ask`, and `listen` while armed must not double-start, leave Hex recording, or cancel a newer recording; pinned by Task 7 tests (order `cancel` before new `start`).
- **Spoken stop words:** "stop"/"cancel"/"never mind"/FR/ES equivalents cancel without calling the model/runner; pinned by Task 6 tests.
- **Stale callbacks:** callbacks from an old watcher or an old task must not overwrite newer state after `seq` changes; pinned by Task 5 test.

---

### Task 1: Add `voice.bargeIn` config flag

**Files:**
- Modify: `src/config.ts` (`VoiceConfig`, `defaultConfig`, `applyConfigFile` voice parsing)
- Modify: `tests/config.test.ts`
- Modify: `tests/mic.test.ts` (typed `VoiceConfig` fixtures gain `bargeIn: true`)

**Interfaces:**
- Produces: `VoiceConfig` gains `bargeIn: boolean`; `defaultConfig().voice.bargeIn === true`; `applyConfigFile` accepts `voice.bargeIn` boolean or fails with `"config.voice.bargeIn must be a boolean"`.

- [ ] **Step 1: Write failing config tests**

In `tests/config.test.ts` (use the existing `withConfigFile` helper + `loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path })` pattern):
```ts
test("voice barge-in defaults on", () => {
  expect(defaultConfig().voice.bargeIn).toBe(true);
});
test("loadConfig reads voice.bargeIn false", () => {
  withConfigFile(JSON.stringify({ voice: { bargeIn: false } }), (path) => {
    const cfg = loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path });
    expect(cfg.voice.bargeIn).toBe(false);
  });
});
test("loadConfig rejects non-boolean voice.bargeIn", () => {
  withConfigFile(JSON.stringify({ voice: { bargeIn: "yes" } }), (path) => {
    expect(() => loadConfig({ HOME: "/home/u", OMARCHY_DIVE_CONFIG: path })).toThrow("config.voice.bargeIn must be a boolean");
  });
});
```
Also update the two existing deep-equality `cfg.voice` assertions in `tests/config.test.ts` (`defaults are sensible` and `loads file overrides...`) to include `bargeIn: true`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/config.test.ts`
Expected: FAIL — `voice.bargeIn` is `undefined`.

- [ ] **Step 3: Implement config flag**

In `src/config.ts`:
```ts
export interface VoiceConfig {
  autoStopOnSilence: boolean;
  bargeIn: boolean;
  silenceMs: number;
  speechRmsThreshold: number;
  silenceRmsThreshold: number;
}
```
In `defaultConfig().voice` add `bargeIn: true`. In the `raw.voice` block of `applyConfigFile` add:
```ts
if (raw.voice.bargeIn !== undefined) {
  if (typeof raw.voice.bargeIn !== "boolean") fail("config.voice.bargeIn must be a boolean");
  next.voice.bargeIn = raw.voice.bargeIn;
}
```
Add `bargeIn: true` to any `VoiceConfig` object literals in `tests/mic.test.ts` and other test fixtures so typed fixtures stay complete.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/config.test.ts tests/mic.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/config.ts tests/config.test.ts tests/mic.test.ts
git commit -m "feat(voice): add barge-in config flag"
```

---

### Task 2: Speech-onset signal in detector and mic watcher

**Files:**
- Modify: `src/voice.ts` (`SilenceDetectorOptions`, `SilenceDetector.processFrame`)
- Modify: `src/mic.ts` (`MicWatcher`, `ParecMicWatcher.start`)
- Modify: `tests/voice.test.ts`, `tests/mic.test.ts`

**Interfaces:**
- Produces: `SilenceDetectorOptions.onSpeechStart?: () => void`; `SilenceDetector` invokes it once when speech is first detected (after 2 loud frames).
- Produces: `MicWatcher.start(onSilence: () => void, onSpeechStart?: () => void): void`; `ParecMicWatcher.start` forwards `onSpeechStart` into `SilenceDetector`.
- Consumes: existing `SilenceDetector` frame logic and test frame builders.

- [ ] **Step 1: Write failing tests**

In `tests/voice.test.ts`:
```ts
test("calls onSpeechStart once when speech begins", () => {
  // autoStop: true detector with onSpeechStart counter
  // feed two loud frames (same amplitude as existing speech tests) -> speechStarts === 1
  // feed two more loud frames -> speechStarts still === 1
  // feed silence frames until feed() returns true -> onSilence path triggers once
});
```
In `tests/mic.test.ts` extend the existing "spawns parec, detects silence after speech" test:
```ts
let speechStarts = 0;
watcher.start(() => { silenced += 1; }, () => { speechStarts += 1; });
// after the two loud frames assertions:
expect(speechStarts).toBe(1);
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/voice.test.ts tests/mic.test.ts`
Expected: FAIL — speech callback not accepted/called.

- [ ] **Step 3: Implement speech-onset callback**

`src/voice.ts`:
```ts
export interface SilenceDetectorOptions {
  silenceMs: number;
  speechRmsThreshold: number;
  silenceRmsThreshold: number;
  autoStopOnSilence?: boolean;
  sampleRate?: number;
  frameMs?: number;
  onSpeechStart?: () => void;
}
```
Store `private readonly onSpeechStart?: () => void;` from options. In `processFrame`, inside `if (this.aboveSpeechFrames >= 2) { ... }` after setting `this.speaking = true` and resetting counters, call `this.onSpeechStart?.();`.

`src/mic.ts`:
```ts
export interface MicWatcher {
  start(onSilence: () => void, onSpeechStart?: () => void): void;
  stop(): void;
}
```
In `ParecMicWatcher.start(onSilence: () => void, onSpeechStart?: () => void)` pass `onSpeechStart` into the `new SilenceDetector({ ..., onSpeechStart })`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/voice.test.ts tests/mic.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/voice.ts src/mic.ts tests/voice.test.ts tests/mic.test.ts
git commit -m "feat(voice): signal speech onset from VAD and mic watcher"
```

---

### Task 3: Stop-phrase helper

**Files:**
- Modify: `src/voice.ts`
- Modify: `tests/voice.test.ts`

**Interfaces:**
- Produces: `export function isStopPhrase(transcript: string): boolean` — trims, lowercases, strips trailing `[.!?,;:…]+`, collapses internal whitespace; true for exact phrases: `stop`, `stop it`, `stop that`, `stop now`, `cancel`, `cancel that`, `cancel it`, `never mind`, `nevermind`, `forget it`, `abort`, `arrête`, `arrete`, `arrête-toi`, `annule`, `annule ça`, `para`, `cancela`, `olvídalo`, `olvidalo`.

- [ ] **Step 1: Write failing table tests**

In `tests/voice.test.ts`:
```ts
test("isStopPhrase detects stop intents only", () => {
  for (const phrase of ["stop", "Stop!", "CANCEL that.", "never mind", "Arrête-toi.", "para", "olvídalo"]) {
    expect(isStopPhrase(phrase)).toBe(true);
  }
  for (const phrase of ["", "   ", "stop the music", "cancel my appointment", "delete the draft"]) {
    expect(isStopPhrase(phrase)).toBe(false);
  }
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/voice.test.ts`
Expected: FAIL — `isStopPhrase` not exported.

- [ ] **Step 3: Implement helper**

In `src/voice.ts`:
```ts
const STOP_PHRASES = new Set([
  "stop", "stop it", "stop that", "stop now",
  "cancel", "cancel that", "cancel it",
  "never mind", "nevermind", "forget it", "abort",
  "arrête", "arrete", "arrête-toi", "annule", "annule ça",
  "para", "cancela", "olvídalo", "olvidalo",
]);

export function isStopPhrase(transcript: string): boolean {
  const normalized = String(transcript ?? "")
    .trim()
    .toLowerCase()
    .replace(/[.!?,;:…]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.length > 0 && STOP_PHRASES.has(normalized);
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/voice.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/voice.ts tests/voice.test.ts
git commit -m "feat(voice): detect spoken stop phrases"
```

---

### Task 4: Serialize Hex operations and arm/disarm barge-in during tasks

**Files:**
- Modify: `src/daemon.ts`
- Modify: `tests/daemon.test.ts`

**Interfaces:**
- Produces in `DiveDaemon`:
  - `private hexQueue: Promise<unknown> = Promise.resolve();`
  - `private queueHex<T>(operation: () => Promise<T>): Promise<T>` — chains operations in order; every `this.hex.start/stopAndTranscribe/cancel` call in the daemon goes through it.
  - `private bargeArmed = false;`
  - `private async armBargeIn(mySeq: number, controller: AbortController): Promise<void>` — eligible only if `config.voice.bargeIn && config.voice.autoStopOnSilence && !this.listening && !this.bargeArmed`; starts Hex via queue, verifies `this.bargeArmed && mySeq === this.seq && this.taskAbort === controller`, creates a `MicWatcher` into `this.voiceWatcher`, starts it with the existing silence callback (only transcribes when `this.listening`).
  - `private disarmBargeIn(): void` — stops watcher; if `bargeArmed`, sets false and queues `hex.cancel()` (catch ignored).
- `startTask` calls `void this.armBargeIn(mySeq, controller)` after `void this.executeTask(...)`.
- `executeTask` calls `this.disarmBargeIn()` in its success, abort, and error branches after the `mySeq === this.seq` guard.

- [ ] **Step 1: Update existing daemon test helper and add barge-in tests**

In `tests/daemon.test.ts` add:
```ts
function noBarge(): Config {
  const cfg = defaultConfig();
  return { ...cfg, voice: { ...cfg.voice, bargeIn: false } };
}
```
Replace `defaultConfig()` in existing tests that don't exercise barge-in with `noBarge()` (including spread forms like `{ ...defaultConfig(), safety: ... }` → `{ ...noBarge(), safety: ... }`) so their Hex/watcher call counts stay deterministic.

Add a controlled watcher helper:
```ts
function makeControlledWatcher() {
  let silence: (() => void) | null = null;
  let speech: (() => void) | null = null;
  let stops = 0;
  return {
    create: () => ({
      start: (onSilence: () => void, onSpeechStart?: () => void) => {
        silence = onSilence;
        speech = onSpeechStart ?? null;
      },
      stop: () => {
        stops += 1;
        silence = null;
        speech = null;
      },
    }),
    speech: () => speech?.(),
    silence: () => silence?.(),
    stops: () => stops,
  };
}
```
Add tests:
1. `"barge-in arms Hex and mic while a task runs and cancels on completion"`: default config; controlled watcher; pending runner. Listen → listen again → wait `phase === "working"` and `hexState.starts === 2` (initial listen + armed). Resolve runner → wait idle message → expect `hexState.cancels === 1` and watcher `stops() >= 1`.
2. `"barge-in stays off when voice.bargeIn or autoStopOnSilence is false"`: config `noBarge()` (and a variant `{ ...noBarge(), voice: { ...noBarge().voice, bargeIn: true, autoStopOnSilence: false } }`), pending runner; after working expect `hexState.starts === 1` (no armed start).

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/daemon.test.ts`
Expected: FAIL — armed start never happens (`starts` stays 1).

- [ ] **Step 3: Implement queue and arm/disarm**

In `src/daemon.ts`:
```ts
private hexQueue: Promise<unknown> = Promise.resolve();
private bargeArmed = false;

private queueHex<T>(operation: () => Promise<T>): Promise<T> {
  const next = this.hexQueue.then(operation, operation);
  this.hexQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}
```
Route all Hex calls through `queueHex`:
- `beginListen`: `await this.queueHex(() => this.hex.start())`
- `transcribeListening`/`finishTranscript`: `await this.queueHex(() => this.hex.stopAndTranscribe())`
- `stopAll`: `if (wasListening) void this.queueHex(() => this.hex.cancel()).catch(() => {});`
- `ask`: `if (this.listening) { this.listening = false; void this.queueHex(() => this.hex.cancel()).catch(() => {}); }`

Implement:
```ts
private async armBargeIn(mySeq: number, controller: AbortController): Promise<void> {
  if (!this.config.voice.bargeIn || !this.config.voice.autoStopOnSilence) return;
  if (this.listening || this.bargeArmed) return;
  this.bargeArmed = true;
  try {
    await this.queueHex(() => this.hex.start());
  } catch {
    if (this.bargeArmed) this.bargeArmed = false;
    return;
  }
  if (!this.bargeArmed || mySeq !== this.seq || this.taskAbort !== controller) return;
  let watcher: MicWatcher;
  try {
    watcher = this.createMicWatcher(this.config);
  } catch {
    return;
  }
  this.voiceWatcher = watcher;
  const onSilence = () => {
    if (this.voiceWatcher !== watcher) return;
    this.voiceWatcher = null;
    if (!this.listening) return;
    this.transcribeListening();
  };
  try {
    watcher.start(onSilence);
  } catch {
    if (this.voiceWatcher === watcher) this.voiceWatcher = null;
  }
}

private disarmBargeIn(): void {
  this.stopVoiceWatcher();
  if (!this.bargeArmed) return;
  this.bargeArmed = false;
  void this.queueHex(() => this.hex.cancel()).catch(() => {});
}
```
Call `void this.armBargeIn(mySeq, controller)` in `startTask` after `void this.executeTask(...)`. In `executeTask`, insert `this.disarmBargeIn()` right after each `if (mySeq !== this.seq) return;` guard in the success and catch branches (including abort branch).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/daemon.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/daemon.ts tests/daemon.test.ts
git commit -m "feat(daemon): arm and disarm barge-in while tasks run"
```

---

### Task 5: Speech onset aborts the task and becomes the next instruction

**Files:**
- Modify: `src/daemon.ts`
- Modify: `tests/daemon.test.ts`

**Interfaces:**
- Produces: `private interruptForVoice(): void` — `seq += 1`, abort and null `taskAbort`, `bargeArmed = false`, `listening = true`, state `{ phase: "listening", transcript: undefined, message: "Listening...", action: undefined, error: undefined, annotations: [], hideHud: false }`.
- `armBargeIn` passes second callback to `watcher.start(onSilence, onSpeechStart)`; `onSpeechStart` runs `this.interruptForVoice()` when `this.voiceWatcher === watcher && this.bargeArmed`.

- [ ] **Step 1: Write failing tests**

Add in `tests/daemon.test.ts`:
1. `"speaking during a task aborts it immediately and starts the next task from silence"`:
   - default config, controlled watcher; runner records transcripts; first runner pending, rejects on abort with `AbortError`.
   - Start listen with hex next `{status:"ok", transcript:"first task"}`; toggle listen; wait working & armed (watcher exists, `hexState.starts === 2`).
   - Call `watcher.speech()`; expect first runner signal aborted, `daemon.getState().phase === "listening"`, `message === "Listening..."`, `hexState.stops === 1` (only the first transcription; armed Hex still recording).
   - Set `hexState.next = { status: "ok", transcript: "second task" }`; runner resolves `{ finalMessage: "second done", steps: 1 }`.
   - Call `watcher.silence()`; wait runner called with `"second task"` and state idle message `"second done"`.
2. `"late result from an interrupted task does not overwrite newer state"`: first runner ignores abort and resolves `{ finalMessage: "stale", steps: 1 }` after `watcher.speech()` switched state to listening; assert state stays `listening` / `"Listening..."` (not `"stale"`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/daemon.test.ts`
Expected: FAIL — `speech()` is not wired; task is not aborted and state stays `working`.

- [ ] **Step 3: Implement interrupt**

In `src/daemon.ts`:
```ts
private interruptForVoice(): void {
  this.seq += 1;
  const controller = this.taskAbort;
  this.taskAbort = null;
  this.bargeArmed = false;
  if (controller) controller.abort();
  this.listening = true;
  this.setState({
    phase: "listening",
    transcript: undefined,
    message: "Listening...",
    action: undefined,
    error: undefined,
    annotations: [],
    hideHud: false,
  });
}
```
In `armBargeIn`, change watcher start to:
```ts
try {
  watcher.start(
    onSilence,
    () => {
      if (this.voiceWatcher !== watcher || !this.bargeArmed) return;
      this.interruptForVoice();
    },
  );
} catch {
  if (this.voiceWatcher === watcher) this.voiceWatcher = null;
}
```
(`onSilence` from Task 4 already checks `this.listening`; after `interruptForVoice` sets it true, silence transcribes the new utterance.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/daemon.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/daemon.ts tests/daemon.test.ts
git commit -m "feat(daemon): abort running task and listen on speech barge-in"
```

---

### Task 6: Spoken stop phrases cancel without a task

**Files:**
- Modify: `src/daemon.ts`
- Modify: `tests/daemon.test.ts`

**Interfaces:**
- Consumes: `isStopPhrase` from `src/voice.ts` (Task 3), `queueHex`/armed flow (Task 4), `interruptForVoice` (Task 5).
- Produces: in `finishTranscript`, on `result.status === "ok"` and `isStopPhrase(result.transcript)`, set state `{ phase: "idle", message: "Stopped.", transcript: undefined, action: undefined, error: undefined, annotations: [], hideHud: false }` and return without calling `requestTask`.

- [ ] **Step 1: Write failing tests**

In `tests/daemon.test.ts`:
1. `"spoken stop phrase after barge-in stops without running a new task"`: armed task; `watcher.speech()`; `hexState.next = { status: "ok", transcript: "Stop it." }`; `watcher.silence()`; wait state idle message `"Stopped."`; runner call count stays 1 (the original task only); original signal aborted.
2. `"spoken stop phrase in normal listening does not start the runner"`: config `noBarge()`; listen, hex next `"cancel that"`, toggle listen; wait idle `"Stopped."`; runner never called.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/daemon.test.ts`
Expected: FAIL — runner is called with "Stop it." / "cancel that".

- [ ] **Step 3: Implement stop-phrase branch**

Import `isStopPhrase` from `./voice` in `src/daemon.ts`. In `finishTranscript`, inside `if (result.status === "ok")` before `this.requestTask(result.transcript)`:
```ts
if (isStopPhrase(result.transcript)) {
  this.setState({
    phase: "idle",
    message: "Stopped.",
    transcript: undefined,
    action: undefined,
    error: undefined,
    annotations: [],
    hideHud: false,
  });
  return;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/daemon.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/daemon.ts tests/daemon.test.ts
git commit -m "feat(daemon): cancel on spoken stop phrases"
```

---

### Task 7: Stop, ask, listen and close clean up armed Hex

**Files:**
- Modify: `src/daemon.ts`
- Modify: `tests/daemon.test.ts`

**Interfaces:**
- `stopAll()`: capture `wasBargeArmed`, set `bargeArmed = false`, cancel Hex via queue if `wasListening || wasBargeArmed`.
- `beginListen()`: after `abortTask()`, call `disarmBargeIn()` before queuing the new `hex.start()` (queue order: cancel then start).
- `ask()`: call `disarmBargeIn()` after `abortTask()`.
- `close()`: set `bargeArmed = false` and call `disarmBargeIn()`.
- Consumes: `queueHex`, `disarmBargeIn` (Task 4).

- [ ] **Step 1: Extend fake Hex to record operation order and add tests**

In `tests/daemon.test.ts` `makeHex()` add `ops: string[]` pushed in `start` (`"start"`), `stopAndTranscribe` (`"stop"`), `cancel` (`"cancel"`). Add tests:
1. `"stop while a task is armed cancels Hex and stops the watcher"`: default config, pending runner, controlled watcher; wait armed (`starts === 2`); send `stop`; wait idle `"Stopped."`; expect signal aborted, `hexState.ops` includes `"cancel"` after the armed `"start"`, `watcher.stops() >= 1`.
2. `"listen while working and armed cancels armed Hex before starting fresh dictation"`: armed task; send `listen`; wait state `listening` and `hexState.starts === 3`; expect `hexState.ops.slice(-2)` equals `["cancel", "start"]` and original task signal aborted.
3. `"ask while armed cancels the armed recording before starting the new task"`: armed task; send `{ cmd: "ask", text: "click it" }`; wait runner called with `"click it"`; expect `hexState.cancels >= 1` and `hexState.ops` contains a `"cancel"` after the armed `"start"`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/daemon.test.ts`
Expected: FAIL — stop does not cancel armed Hex; `listen` double-starts without cancel; `ask` leaves armed recording.

- [ ] **Step 3: Implement cleanup paths**

`stopAll()`:
```ts
const wasListening = this.listening;
const wasBargeArmed = this.bargeArmed;
this.listening = false;
this.bargeArmed = false;
this.stopVoiceWatcher();
this.seq += 1;
this.pendingTask = null;
this.resolvePendingApproval(false);
this.abortTask();
if (wasListening || wasBargeArmed) void this.queueHex(() => this.hex.cancel()).catch(() => {});
this.setState({ /* existing stopAll state patch */ });
```
`beginListen()` after `this.abortTask();`: add `this.disarmBargeIn();` before `this.stopVoiceWatcher()` / queued `hex.start()` (order: disarmBargeIn's queued cancel happens before the queued start).
`ask()` after `this.abortTask();`: add `this.disarmBargeIn();`; replace its `this.hex.cancel()` with `void this.queueHex(() => this.hex.cancel()).catch(() => {});`.
In `close()`: add `this.bargeArmed = false; this.disarmBargeIn();` with the other cleanup.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/daemon.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/daemon.ts tests/daemon.test.ts
git commit -m "fix(daemon): cleanly cancel armed Hex on stop, ask, listen and close"
```

---

### Task 8: Document barge-in and run full verification

**Files:**
- Modify: `README.md` (config snippet + bullet, Usage row, Limitations note)
- Modify: `docs/e2e.md` (append manual verification section; leave live smoke results for user-approved live check)

**Interfaces:**
- Consumes: all prior tasks; no code interfaces.

- [ ] **Step 1: Update README**

- Config JSON example `voice` block add `"bargeIn": true`.
- Config bullet: `voice.bargeIn` default `true`; while a task runs Hex + VAD stay armed; start speaking to abort the task immediately and dictate a new instruction; say "stop"/"cancel"/"never mind" to cancel; requires `voice.autoStopOnSilence: true`; set `false` to disable (e.g., noisy rooms where background speech triggers).
- Usage table row: **Interrupt by voice** — start speaking while the HUD shows a task running; it stops on the spot and listens for the new instruction.
- Limitations: note that partial speech is not streamed — the new task starts after you pause (`voice.silenceMs`); raise `voice.speechRmsThreshold` or disable `bargeIn` if background audio false-triggers.

- [ ] **Step 2: Add e2e verification checklist**

In `docs/e2e.md` append a section `## Voice barge-in (2026-12-18)` with the offline verification result from Step 3 and a clearly marked todo for the live smoke test (needs user approval): restart `omarchy-dive.service`, start a long task via `omarchy-dive ask`, speak during it, confirm HUD flips to Listening and new instruction runs; say "stop" during a task to confirm idle "Stopped." with no model call.

- [ ] **Step 3: Run the full suite and static checks**

Run: `bun test`
Expected: all tests pass (117 existing + new barge-in tests).
Run: `bash -n scripts/install.sh scripts/uninstall.sh` (should stay clean; no script changes expected).
Run: `omarchy plugin validate .`
Expected: exit 0.

- [ ] **Step 4: Commit**

```bash
git add README.md docs/e2e.md
git commit -m "docs: document voice barge-in"
```
