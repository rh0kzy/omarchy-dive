# Safety Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Omarchy Dive safe by default and auditable: risky-task confirmation is on unless explicitly opted out, focused password-manager apps are never captured, every tool call is logged locally without typed text, and `doctor` says plainly where screen data goes.

**Architecture:** Flip `safety.requireConfirmation` default to `true` (opt-out `false` restores full access). Add `safety.blockedApps` (substring match on Hyprland window `class`/`initialClass`, never `title`) checked by `captureScreen`. Add `src/audit.ts` (JSONL append/read + tool-call summarizer) and an `AgentHooks.onToolCall` hook wired by the daemon to `$XDG_STATE_HOME/omarchy-dive/audit.jsonl`, exposed by `omarchy-dive history`. Add `isLocalApiBaseUrl` + `doctor` `data-flow` check and an installer notice.

**Tech Stack:** Bun 1.4.4, TypeScript (zero npm deps), existing config/provider/agent/daemon/screen/doctor/installer.

**Spec:** `docs/superpowers/specs/2026-12-18-best-in-class-design.md`

**Ordering:** Independent of Plans 1 and 2; can run in parallel. (The README edits overlap; keep both.)

## Global Constraints

- Zero runtime npm dependencies; `bun test` offline only.
- Code style: double quotes, semicolons, explicit types, string concatenation with `+`, flat files in `src/`.
- Never edit `/usr/share/omarchy/`; plugin id stays `rh0kzy.dive`; no symlinks in plugin folder.
- Secrets, typed text, final messages, and transcripts never appear in audit logs; `doctor` never prints secrets.
- `safety.requireConfirmation: false` must remain a documented opt-out restoring full-access behavior.
- Live installs/service restarts require user approval; installer test exercises temp HOME with stubs.
- Conventional commits, one commit per task minimum; no repo visibility/push/upstream changes.

## Review Focus

- **Default gate:** a fresh `defaultConfig()` pauses risky task transcripts (`send an email`, `delete`, `pay`...) in `confirming`; explicit `requireConfirmation: false` keeps the old full-access behavior; pinned by Task 1 tests.
- **Password managers never captured:** active window `class`/`initialClass` matching blocked app aborts capture before `grim`; a browser title containing "1password" must NOT block; pinned by Task 2 tests.
- **No secrets in audit:** `type_text` logs only character count, `finish` only message length, `request_approval` only action length; pinned by Task 3 tests.
- **Paths and backward compatibility:** old config without `blockedApps`/`quick` still loads; existing config tests keep passing; `DivePaths` fixtures updated; pinned by Tasks 1–3 tests.
- **Local vs cloud reporting:** single `data-flow` doctor check names provider + URL and classifies localhost/127.0.0.1/[::1] as local, everything else cloud; pinned by Task 4 tests.

---

### Task 1: Confirmation gate on by default (opt-out full access)

**Files:**
- Modify: `src/config.ts` (`defaultConfig().safety.requireConfirmation: true`)
- Modify: `tests/config.test.ts`, `tests/agent.test.ts`, `tests/daemon.test.ts`
- Modify: `README.md` (config snippet + Full access/privacy section)

**Interfaces:**
- Produces: `defaultConfig().safety.requireConfirmation === true`; `loadConfig` still accepts explicit `false`; daemon/agent behavior unchanged otherwise (existing `requireConfirmation` branches already handle both).

- [ ] **Step 1: Update tests to encode the new default**

`tests/config.test.ts`: change the default expectation `requireConfirmation` to `true`; keep the `safety.requireConfirmation` parsing tests; add `test("explicit requireConfirmation false opts into full access")` loading `{ safety: { requireConfirmation: false } }` → `false`.

`tests/agent.test.ts`: replace the `Agent full access` default test so that:
- default config includes `request_approval` in `seenTools`, system prompt contains `request_approval` and does NOT match "full access";
- explicit `{ ...defaultConfig(), safety: { ...defaultConfig().safety, requireConfirmation: false } }` hides `request_approval` (the existing full-access assertions become this test).

`tests/daemon.test.ts`: change `"default config gives full access without task or action confirmation"` to use explicit `requireConfirmation: false` full-access config (assertion unchanged). Add `"default config pauses risky task for confirmation"`: default config; `ask "send an email to bob"` → `{ ok: true, message: "Waiting for confirmation..." }`, state `confirming`, `confirmation.kind === "task"`, runner not called; `confirm` → runner runs. Keep a test that a non-risky ask (`"click the button"`) starts immediately under default config.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/config.test.ts tests/agent.test.ts tests/daemon.test.ts`
Expected: FAIL — default is still `false`.

- [ ] **Step 3: Implement default change + README wording**

In `src/config.ts` `defaultConfig()`:
```ts
safety: { requireConfirmation: true, riskyKeywords: [...DEFAULT_RISKY_KEYWORDS] },
```
Unless previous task added `blockedApps`/quick fields, keep their existing shapes; only flip the boolean.

`README.md`:
- Config JSON snippet `"safety": { "requireConfirmation": true }`.
- Config bullet: `safety.requireConfirmation`: **default `true`** — risky task keywords pause for Allow/Deny and the model gets `request_approval`; set `false` to restore full access (no prompt; Stop remains emergency cancel).
- "Full access, privacy & safety": replace "Full access is the default" with "The confirmation gate is on by default"; keep the full-access opt-out description and prompt-injection warning.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/config.test.ts tests/agent.test.ts tests/daemon.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/config.ts tests/config.test.ts tests/agent.test.ts tests/daemon.test.ts README.md
git commit -m "feat(safety): require confirmation by default with opt-out full access"
```

---

### Task 2: Block capture of password-manager apps

**Files:**
- Modify: `src/config.ts` (`SafetyConfig`, defaults, parser)
- Modify: `src/screen.ts` (`getActiveWindowInfo`, `findBlockedApp`, `CaptureOptions.blockedApps`, `captureScreen` pre-check)
- Modify: `src/agent.ts` (default capture passes `blockedApps`)
- Modify: `src/mcp-tools.ts` (screenshot call passes `blockedApps`)
- Modify: `tests/config.test.ts`, `tests/screen.test.ts`, `tests/mcp-tools.test.ts` (if it asserts capture options)

**Interfaces:**
- `SafetyConfig` gains `blockedApps: string[]`; default:
```ts
[
  "keepassxc", "bitwarden", "1password", "lastpass", "protonpass",
  "seahorse", "kwallet", "enpass", "dashlane",
]
```
Parser: `safety.blockedApps` must be an array of non-empty strings, else fail `"config.safety.blockedApps must be an array of non-empty strings"`; missing = defaults.
- `screen.ts`:
```ts
export interface ActiveWindowInfo { class: string; initialClass: string; title: string }
export async function getActiveWindowInfo(run: RunCommand = runCommand): Promise<ActiveWindowInfo>;
export function findBlockedApp(info: ActiveWindowInfo, blockedApps: string[]): string | null;
```
`getActiveWindowInfo` runs `hyprctl activewindow -j` (5 s timeout), throws on timedOut/non-zero/invalid JSON, returns string-or-`""` fields for `class`, `initialClass`, `title`.
`findBlockedApp` matches each trimmed non-empty pattern lowercased against `class`/`initialClass` lowercased via `includes`; ignores `title`; returns the original pattern or `null`.
- `CaptureOptions` adds `blockedApps?: string[]`; `captureScreen` calls `getActiveWindowInfo(run)` + `findBlockedApp` before any `grim` call and throws `new Error("Capture blocked: active app is a blocked app (" + hit + ")")` on match.
- Callers: `src/agent.ts` default capture function passes `blockedApps: config.safety.blockedApps`; `src/mcp-tools.ts` screenshot call adds `blockedApps: deps.config.safety.blockedApps`.

- [ ] **Step 1: Write failing tests**

`tests/config.test.ts`:
```ts
test("blockedApps defaults include keepassxc and parse overrides", async () => {
  expect(defaultConfig().safety.blockedApps).toContain("keepassxc");
  // load { safety: { blockedApps: ["myvault"] } } -> ["myvault"]
  // load { safety: { blockedApps: ["ok", ""] } } throws "config.safety.blockedApps must be an array of non-empty strings"
});
```
`tests/screen.test.ts`:
```ts
test("findBlockedApp matches class/initialClass only, never title", () => {
  expect(findBlockedApp({ class: "org.keepassxc.KeePassXC", initialClass: "keepassxc", title: "Vault" }, ["keepassxc"])).toBe("keepassxc");
  expect(findBlockedApp({ class: "firefox", initialClass: "firefox", title: "1password blog" }, ["1password"])).toBeNull();
});
test("captureScreen refuses when active app is blocked", async () => {
  // stub run: hyprctl monitors -j -> monitor JSON; hyprctl activewindow -j -> { class: "Bitwarden", initialClass: "bitwarden", title: "x" }
  // captureScreen({..., blockedApps: ["bitwarden"]}) rejects with "Capture blocked: active app is a blocked app (bitwarden)"
  // assert grim was never invoked (track calls in stub run)
});
```
`tests/mcp-tools.test.ts`: if there is a screenshot test capturing options, assert it receives `blockedApps: config.safety.blockedApps`; otherwise add a small assertion via injected `capture: async (options) => { expect(options.blockedApps).toContain("keepassxc"); ... }`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/config.test.ts tests/screen.test.ts tests/mcp-tools.test.ts`
Expected: FAIL — `blockedApps` undefined; `findBlockedApp` not exported.

- [ ] **Step 3: Implement blocked-app guard**

Implement config field/parser/default exactly as Interfaces. Implement `getActiveWindowInfo`, `findBlockedApp` in `src/screen.ts`; extend `CaptureOptions` and add the pre-check at the top of `captureScreen`:
```ts
if (options.blockedApps && options.blockedApps.length > 0) {
  const info = await getActiveWindowInfo(run);
  const hit = findBlockedApp(info, options.blockedApps);
  if (hit) throw new Error("Capture blocked: active app is a blocked app (" + hit + ")");
}
```
Update `src/agent.ts` default capture:
```ts
this.captureFn = deps.capture ?? ((config) => captureScreen({
  config: config.capture,
  maxBytes: config.maxScreenshotBytes,
  blockedApps: config.safety.blockedApps,
}));
```
Update `src/mcp-tools.ts` screenshot `capture({...})` call with `blockedApps: deps.config.safety.blockedApps`.
In `tests/screen.test.ts` existing `captureScreen` tests call without `blockedApps`, so no extra stub needed; add `hyprctl activewindow -j` response only in the new blocked test.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/config.test.ts tests/screen.test.ts tests/mcp-tools.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/config.ts src/screen.ts src/agent.ts src/mcp-tools.ts tests/config.test.ts tests/screen.test.ts tests/mcp-tools.test.ts
git commit -m "feat(safety): block screen capture for password-manager apps"
```

---

### Task 3: Local audit log + `history` CLI

**Files:**
- Modify: `src/config.ts` (`DivePaths.stateDir`, `DivePaths.auditPath`, `getPaths`)
- Create: `src/audit.ts`
- Modify: `src/tools.ts` or `src/audit.ts` (tool-call summarizer), `src/agent.ts` (`AgentHooks.onToolCall`), `src/daemon.ts` (append audit + default writer option), `src/cli.ts` (`history`)
- Modify: `tests/config.test.ts`, `tests/daemon.test.ts` (`makePaths` helper includes new fields), `tests/agent.test.ts` (hook call test)
- Create: `tests/audit.test.ts`

**Interfaces:**
- `DivePaths` adds `stateDir: string; auditPath: string`; `getPaths(env)`:
```ts
const stateRoot = env.XDG_STATE_HOME || join(home, ".local", "state");
const stateDir = join(stateRoot, "omarchy-dive");
auditPath: env.OMARCHY_DIVE_AUDIT_PATH || join(stateDir, "audit.jsonl")
```
- `src/audit.ts`:
```ts
export interface AuditEntry { time: string; kind: "tool"; name: string; detail: string }
export function appendAudit(path: string, entry: AuditEntry): void;
export function readAudit(path: string, limit?: number): AuditEntry[];
export function summarizeToolCall(call: ToolCall): { name: string; detail: string };
```
`appendAudit`: `mkdirSync(dirname(path), { recursive: true, mode: 0o700 })`, `appendFileSync(path, JSON.stringify(entry) + "\n", { mode: 0o600 })`. `readAudit(path, limit = 20)`: read file, parse valid JSON lines (skip malformed), return last `limit` entries. `summarizeToolCall`: parse `call.function.arguments` JSON safely (malformed → `{}`), return:
  - `click`: `detail = "x=" + x + " y=" + y + " button=" + (button ?? "left")`
  - `move_mouse`: `"x=" + x + " y=" + y`
  - `drag`: `"from=" + from_x + "," + from_y + " to=" + to_x + "," + to_y`
  - `scroll`: `"dx=" + dx + " dy=" + dy`
  - `press_key`: `"keys=" + keys`
  - `type_text`: `"chars=" + String(text.length)` — **never the text**
  - `open_app`: `"command=" + command` (no args)
  - `annotate`: `"type=" + type`
  - `clear_annotations`: `""`
  - `wait`: `"ms=" + ms`
  - `request_approval`: `"actionChars=" + String(action.length)` — **never the action/details**
  - `finish`: `"messageChars=" + String(message.length)` — **never the message**
  - unknown/missing: `""`
- `AgentHooks` adds `onToolCall?: (call: ToolCall) => void`; in `Agent.run` loop call `hooks.onToolCall?.(call)` right before `executeToolCall(call, ctx)` (inside the per-call loop after abort check).
- `DaemonOptions` adds `appendAudit?: (entry: AuditEntry) => void`; default writes via `appendAudit(this.paths.auditPath, entry)` inside try/catch (never breaks a task).
- In `executeTask` hooks add:
```ts
onToolCall: (call) => {
  if (mySeq !== this.seq) return;
  const summary = summarizeToolCall(call);
  this.appendAuditFn({ time: new Date().toISOString(), kind: "tool", name: summary.name, detail: summary.detail });
},
```
- CLI `omarchy-dive history [--limit N] [--json]`: parse limit positive int 1..500 default 20; read from `getPaths().auditPath`; print `time + " " + name + (detail ? " " + detail : "")` or JSON array; help line `history [--limit N]  Show the local tool-call audit log`.

- [ ] **Step 1: Write failing tests**

`tests/config.test.ts`: paths test asserts `paths.auditPath` equals `"/state/omarchy-dive/audit.jsonl"` when `XDG_STATE_HOME=/state` and `OMARCHY_DIVE_AUDIT_PATH=/tmp/a.jsonl` override works; `tests/daemon.test.ts` `makePaths()` add `stateDir: join(dir, "state")` and `auditPath: join(dir, "state", "audit.jsonl")`.
`tests/audit.test.ts`:
```ts
test("appendAudit and readAudit round-trip JSONL and respect limit", () => {
  // temp dir; append 3 entries; readAudit(path, 2) returns last 2; malformed line skipped
});
test("summarizeToolCall never exposes typed text or messages", () => {
  const summary = summarizeToolCall({ type: "function", id: "1", function: { name: "type_text", arguments: JSON.stringify({ text: "hunter2" }) } });
  expect(summary).toEqual({ name: "type_text", detail: "chars=7" });
  expect(JSON.stringify(summary)).not.toContain("hunter2");
  // finish message "secret" -> messageChars=6; request_approval action "send password" -> actionChars=13
  // click -> "x=10 y=20 button=left"
});
test("summarizeToolCall handles malformed arguments", () => { /* invalid JSON -> detail "" no throw */ });
```
`tests/agent.test.ts`: hook test passes `onToolCall` spy and asserts called once per tool call with the raw `ToolCall`.
`tests/daemon.test.ts`: test `"tool calls are audited with redacted summaries"`: fake runner invokes `hooks.onToolCall!({ id: "1", type: "function", function: { name: "type_text", arguments: JSON.stringify({ text: "hunter2" }) } })` and resolves; inject `appendAudit` capturing entries; assert one entry `{ kind: "tool", name: "type_text", detail: "chars=7" }` and `JSON.stringify(entries)` does not contain `"hunter2"`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/audit.test.ts tests/config.test.ts tests/agent.test.ts tests/daemon.test.ts`
Expected: FAIL — `../src/audit` missing, `auditPath` undefined, hook missing.

- [ ] **Step 3: Implement audit system**

Create `src/audit.ts` and implement all interfaces; update `src/config.ts` DivePaths/getPaths; add `onToolCall` hook in `src/agent.ts`; add daemon fields `private appendAuditFn: (entry: AuditEntry) => void;` initialized from options default (uses `this.paths.auditPath`; when missing/empty path skip); wire `onToolCall` in `executeTask` hooks; add CLI `history` branch + help line per Interfaces. Update all `DivePaths` test fixtures (`tests/daemon.test.ts`; search for `controlSocket:` in tests to find any others).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/audit.test.ts tests/config.test.ts tests/agent.test.ts tests/daemon.test.ts`
Expected: PASS. Also run `bun test` after.

- [ ] **Step 5: Commit**

```bash
git add src/audit.ts src/config.ts src/agent.ts src/daemon.ts src/cli.ts tests/audit.test.ts tests/config.test.ts tests/agent.test.ts tests/daemon.test.ts
git commit -m "feat(safety): add local action audit log and history command"
```

---

### Task 4: Data-flow doctor check + installer notice

**Files:**
- Modify: `src/provider.ts` (`isLocalApiBaseUrl`)
- Modify: `src/doctor.ts` (`data-flow` check)
- Modify: `scripts/install.sh` (notice lines)
- Modify: `tests/provider.test.ts`, `tests/doctor.test.ts`, `tests/installer.test.ts` (if it asserts stdout)
- Modify: `README.md` (privacy section: audit + data-flow summary; `doctor` output description)

**Interfaces:**
- `export function isLocalApiBaseUrl(value: string): boolean` in `src/provider.ts`: parse `new URL(value)`; return true when hostname lowercased is `localhost`, `127.0.0.1`, `::1`, or `[::1]`; false on invalid URL/other hosts.
- `doctor.ts`: after the existing `provider` check, add a non-required ok check:
```ts
const local = isLocalApiBaseUrl(config.apiBaseUrl);
add(
  "data-flow",
  true,
  "provider=" + config.provider + " -> " + config.apiBaseUrl +
    (local
      ? " (local: screenshots/transcripts stay on this machine)"
      : " (cloud: screenshots, transcripts and quick-write text go to this provider)"),
  false,
);
```
- `scripts/install.sh`: before the final success output, print a clear notice:
```
Omarchy Dive sends screenshots + transcripts to your configured AI provider.
Use a local provider (ollama / openai-compatible on 127.0.0.1) to keep data on this machine.
Check data flow any time: omarchy-dive doctor
```

- [ ] **Step 1: Write failing tests**

`tests/provider.test.ts`:
```ts
test("isLocalApiBaseUrl detects local hosts only", () => {
  expect(isLocalApiBaseUrl("http://127.0.0.1:1234/v1")).toBe(true);
  expect(isLocalApiBaseUrl("http://localhost:11434/v1")).toBe(true);
  expect(isLocalApiBaseUrl("http://[::1]:8080/v1")).toBe(true);
  expect(isLocalApiBaseUrl("https://api.openai.com/v1")).toBe(false);
  expect(isLocalApiBaseUrl("not a url")).toBe(false);
});
```
`tests/doctor.test.ts`:
```ts
test("reports local vs cloud data flow", async () => {
  const cloud = await runDoctor(doctorEnv());
  const cloudCheck = cloud.find((c) => c.name === "data-flow");
  expect(cloudCheck?.ok).toBe(true);
  expect(cloudCheck?.detail).toContain("cloud: screenshots, transcripts and quick-write text go to this provider");
  const local = await runDoctor({
    ...doctorEnv(),
    config: { ...defaultConfig(), provider: "ollama", apiBaseUrl: "http://127.0.0.1:11434/v1" },
  });
  expect(local.find((c) => c.name === "data-flow")?.detail).toContain("local: screenshots/transcripts stay on this machine");
});
```
Add assertion in `tests/installer.test.ts` if the test captures install stdout; otherwise add one checking the notice text appears in `scripts/install.sh` via readFile (matches existing pattern if any).

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/provider.test.ts tests/doctor.test.ts tests/installer.test.ts`
Expected: FAIL — `isLocalApiBaseUrl` missing; `data-flow` check undefined.

- [ ] **Step 3: Implement provider helper, doctor check, installer notice**

Implement per Interfaces; import `isLocalApiBaseUrl` in `src/doctor.ts`. Add notice echo lines to `scripts/install.sh` near the stage where bindings/doctor instructions print (keep `bash -n` clean).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/provider.test.ts tests/doctor.test.ts tests/installer.test.ts`
Expected: PASS. Run `bash -n scripts/install.sh scripts/uninstall.sh` → clean.

- [ ] **Step 5: Commit**

```bash
git add src/provider.ts src/doctor.ts scripts/install.sh tests/provider.test.ts tests/doctor.test.ts tests/installer.test.ts README.md
git commit -m "feat(doctor): report data flow and print installer privacy notice"
```

---

### Task 5: Full verification and docs polish

**Files:**
- Modify: `README.md` (final safety/privacy section coherence: default gate, blockedApps, audit log + `history`, data-flow doctor)
- Modify: `docs/e2e.md` (append `## Safety hardening (2026-12-18)` section with offline checks + user-approved live checklist)

**Interfaces:**
- Consumes: all prior tasks.

- [ ] **Step 1: Finish README safety/config docs**

Ensure README config JSON includes `"safety": { "requireConfirmation": true }` (and optionally mentions `blockedApps` default list under bullets); document `omarchy-dive history [--limit N]` under Usage; document `safety.blockedApps` (window class/initialClass match, never title) and audit path `$XDG_STATE_HOME/omarchy-dive/audit.jsonl` (contains tool names + redacted summaries; never typed text, messages, transcripts, or credentials).

- [ ] **Step 2: Append e2e entry**

`docs/e2e.md` `## Safety hardening (2026-12-18)`: record offline results (bun test count, installer test, doctor tests); mark live checks as todo needing user approval: default-confirm a risky ask in HUD (Allow/Deny), focus KeePassXC/Bitwarden and `omarchy-dive ask` shows capture-blocked error, `omarchy-dive history` shows redacted entries, `omarchy-dive doctor` shows `data-flow`.

- [ ] **Step 3: Run full verification**

Run: `bun test`
Expected: all tests pass.
Run: `bash -n scripts/install.sh scripts/uninstall.sh`
Expected: clean.
Run: `omarchy plugin validate .`
Expected: exit 0.

- [ ] **Step 4: Commit**

```bash
git add README.md docs/e2e.md
git commit -m "docs: document safety defaults, blocked apps and audit history"
```
