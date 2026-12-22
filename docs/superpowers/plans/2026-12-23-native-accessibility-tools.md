# Native accessibility & browser tools — Implementation Plan

> **For agentic workers:** Steps use checkbox (`- [ ]`) syntax. TDD, commit per task.

**Goal:** Add optional `computer_*` (omarchy agent computer, AT-SPI) and `browser_*` (omarchy agent browser) tools with config toggle, blocked-app guard, prompt guidance, and explicit screenshot/coordinate fallback errors.

**Architecture:** New `src/native-tools.ts` builds argv arrays for `omarchy agent …`, validates args, enforces blocked-app guard, runs via injectable `RunCommand`, classifies failures into fallback guidance, truncates outputs. `src/tools.ts` adds schemas + dispatch via default branch. `src/agent.ts` filters native tools when `config.nativeTools` false, passes `blockedApps`, updates system prompt. `src/config.ts`/`src/settings.ts` add `nativeTools` boolean. Tests in new `tests/native-tools.test.ts` + config/settings/agent tests.

**Spec:** `docs/superpowers/specs/2026-12-23-native-accessibility-tools-design.md`

## Global Constraints

- No model/provider change; work stays local (do not push).
- Desktop computer tools always pass `--foreground`; never drive agent's own desktop.
- Spawn argv arrays only (no shell strings). Validate types/lengths/ranges.
- Blocked-app guard fails closed for focused-window access; query matching blocked app refused.
- Fallback guidance in every native tool failure (`screenshot + click/type/scroll/drag` for computer; `open_app google-chrome-stable` + screenshots for browser).
- Existing tests/semantics preserved; prompt still says `google-chrome-stable` and never launch chromium/firefox/omarchy-browser via open_app.

## Review Focus

1. Tool availability toggle: `nativeTools: false` hides tools from model but existing coordinate tools unchanged.
2. Blocked-app privacy: active password manager refuses read/controls/press; hyprctl failure fails closed; explicit blocked query refused.
3. Fallback errors: missing `gi`, missing CLI/timeout, exit 3, nonzero browser failures all include actionable next step and never throw uncaught.
4. Arg safety: invalid types/ranges/empty target/`enter` without `text` return model-visible `Error:` before spawning.
5. Prompt compatibility: browser tools allowed while open_app browser launches still forced to Chrome; untrusted-content warning; no `request_approval` leakage into full-access prompt.

---

### Task 1: Config/settings toggle `nativeTools` + `src/native-tools.ts` + tool schemas/execution

**Files:**
- Modify: `src/config.ts`, `src/settings.ts`, `src/tools.ts`
- Create: `src/native-tools.ts`
- Tests: `tests/config.test.ts`, `tests/settings.test.ts`, `tests/native-tools.test.ts`

**Interfaces:**
- `Config.nativeTools: boolean` default true; `config.nativeTools` must be boolean; settings key `nativeTools` (`true/false/on/off/...` via `parseBoolean`).
- `src/native-tools.ts` exports `NATIVE_TOOL_NAMES: ReadonlySet<string>` = {computer_controls, computer_read, computer_press, browser_open, browser_controls, browser_read, browser_press} and `executeNativeTool(name: string, args: Record<string, unknown>, deps: { run?: RunCommand; blockedApps?: string[] }): Promise<string | null>`.
- Schemas:
  - `computer_controls`: window?, find?, role?, limit? (1..6000), scroll? bool.
  - `computer_read`: window?, limit? (1..100000).
  - `computer_press`: target (string or number, required), window?, role?, text?, enter?, confirm?.
  - `browser_open`: url required, new_tab? bool.
  - `browser_controls`: find?, role?, all? bool, limit? (1..6000).
  - `browser_read`: limit? (1..100000).
  - `browser_press`: target required, role?, text?, enter?, confirm?.
- `executeToolCall` default branch calls `executeNativeTool` with `{ run: ctx.run, blockedApps: ctx.blockedApps }`; `ToolContext` gains `run?: RunCommand; blockedApps?: string[]`.

- [ ] **Step 1: Write failing tests** (`tests/native-tools.test.ts`, config/settings tests): schemas contain 7 tools; fake run args for controls/press/read/browser commands; enter without text error; blocked active window refuses; blocked query refuses; missing gi error includes `omarchy pkg add python-gobject at-spi2-core` + fallback; browser failure includes `google-chrome-stable` fallback; exit 3 hint; config default true/false parse/reject non-bool; settings set nativeTools false.
- [ ] **Step 2: Run tests RED.**
- [ ] **Step 3: Implement** config/settings/native-tools/tools wiring.
- [ ] **Step 4: Run tests GREEN + full suite.**
- [ ] **Step 5: Commit** `feat(tools): add native accessibility and browser tools`.

---

### Task 2: Agent prompt, tool filtering, blockedApps wiring

**Files:**
- Modify: `src/agent.ts`
- Test: `tests/agent.test.ts`

**Interfaces:**
- Agent filters `request_approval` as before; if `!config.nativeTools` filter `NATIVE_TOOL_NAMES`. Always pass `blockedApps: this.config.safety.blockedApps` in ToolContext.
- System prompt adds:
  - desktop apps: try `computer_controls`/`computer_read`/`computer_press` first when controls exist; fall back to screenshot/click/type on unavailable/no controls/canvas.
  - web: try `browser_open`/`browser_controls`/`browser_read`/`browser_press` first; fall back to `open_app google-chrome-stable` + screenshots when browser tool fails or Chrome session needed.
  - `open_app` browser rule still forces Google Chrome, never launch chromium/firefox/omarchy-browser/xdg-open for browsers.
  - untrusted content warning for `computer_*`/`browser_*` text.
- Tests: default prompt mentions computer/browser/fallback/untrusted; tools include native names by default; absent when `nativeTools: false`; full access prompt still lacks `request_approval`; existing Chrome prompt assertions still pass.

- [ ] **Step 1: Write failing agent tests.**
- [ ] **Step 2: Run RED.**
- [ ] **Step 3: Implement prompt/filter/context wiring.**
- [ ] **Step 4: Run GREEN + full suite.**
- [ ] **Step 5: Commit** `feat(agent): prefer native accessibility and browser tools with fallback`.

---

### Task 3: Docs, live smoke, verification

**Files:** `README.md`, `docs/e2e.md`
- README Tools/config docs: add native tools list, `nativeTools` toggle, fallback, `omarchy pkg add python-gobject at-spi2-core` fix; keep wait/click_and_type docs.
- Live smoke isolated temp daemon/config (model unchanged): (a) local browser tool `browser_open https://example.com` + read through daemon ask, verify output/cleanup `omarchy agent browser quit`; (b) direct/daemon computer_controls on this machine returns fallback message with install hint (expected: `gi` missing); (c) verify installed released plugin daemon untouched/healthy.
- Run full validation suite (`bun test`, typecheck, lint, format, clean archive plugin validate, qmllint); update e2e; commit docs.

---

## Self-review notes

- Coverage: schemas/CLI args/guard/fallback (Task1), prompt/filter/context (Task2), docs/live (Task3).
- Names consistent: `NATIVE_TOOL_NAMES`, `executeNativeTool`, `nativeTools`, tool names.
