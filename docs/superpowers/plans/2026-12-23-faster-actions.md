# Faster actions with the same model — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Omarchy Dive feel much faster without changing the model, by removing unnecessary waits/recaptures, batching deterministic actions safely, and adding double-click and click+type composite tools.

**Architecture:** Localized changes in `src/agent.ts` (prompt + loop recapture rules + batch guard), `src/tools.ts` (tool schemas/execution), `src/actuator.ts` (double-click), plus tests and short docs. No provider/model changes, no streaming/realtime rewrite.

**Tech Stack:** Bun 1.4.4 + TypeScript, existing `bun test` suite (326 tests baseline), Biome, pre-existing agent/tool/actuator mocks.

**Spec:** `docs/superpowers/specs/2026-12-23-faster-actions-design.md`

## Global Constraints

- Do **not** change the configured model/provider (`deepseek-v4.1-flash` stays default); no provider preset edits.
- Work stays on local branch `feat/faster-actions`; do **not** push `main` or change tag `v1.0.0` while marketplace issue #19351 is awaiting approval.
- Keep existing defaults/backward compatibility: `click` without `clicks` emits exactly one `ydotool click`; existing tool outputs/tests remain valid unless intentionally extended.
- Safety: a denied `request_approval` must prevent all following tool calls in the same response from executing; still emit a `tool` message for every `tool_call_id` so OpenAI/Anthropic accept the next turn.
- Wait tool ceiling is 2000 ms (was 5000 ms); lower bound stays 100 ms. Prompt guidance prefers 200–800 ms only when needed.
- No new runtime dependencies.

## Review Focus

1. **Provider rejection after batched denial / skipped capture:** the next model call must include a `tool` message for every assistant `tool_call_id`, and a non-visual-only turn must leave a valid message sequence (OpenAI + Anthropic conversion). Pinned in Task 2/3 agent tests.
2. **`move_mouse` then `wait` still possible:** prompt/schema must make no-wait guidance explicit; clamp wait >2000 ms. Pinned in Task 1 tests.
3. **Double-click semantics and layout coordinates:** `click(..., clicks: 2)` must map screenshot→layout once, move pointer once, then perform two clicks with a gap; invalid clicks values rejected. Pinned in Task 4 actuator/tool tests.
4. **`click_and_type` failure/commit behavior:** invalid text/commit rejected model-visibly; `tab`/`enter` dispatch after typing; no clipboard regression. Pinned in Task 4 tests.
5. **Batch mix correctness:** a batch containing non-visual + visual tool must still capture once; a batch with only annotations/approval must not capture. Pinned in Task 3 tests.

---

### Task 1: Action guidance and wait cap (item 1)

**Files:**
- Modify: `src/agent.ts` (system prompt)
- Modify: `src/tools.ts` (`wait` schema description + max; tool description tweaks for `move_mouse`/`click`)
- Test: `tests/agent.test.ts`, `tests/tools.test.ts`

**Interfaces:**
- `systemPrompt` guidance includes: pointer moves instantly, never `wait` after `move_mouse`, prefer `click` directly, only `wait` when screenshot note says still changing/UI needs time, keep waits 200–800 ms.
- `wait` tool schema maximum 2000; `executeToolCall` `wait` accepts 100–2000 ms and rejects >2000 with model-visible error.

- [ ] **Step 1: Write failing tests**

In `tests/agent.test.ts`, add test asserting default prompt contains the fast-action guidance:
```ts
expect(system).toMatch(/move_mouse[^.]*instant|pointer moves instantly/i);
expect(system).toMatch(/never call wait after move_mouse|never wait after move_mouse/i);
expect(system).toMatch(/prefer click/i);
expect(system).toMatch(/200.800 ms|200–800 ms/i);
```
In `tests/tools.test.ts`: `wait` schema `.function.parameters.properties.ms.maximum === 2000`; `executeToolCall(call("wait", { ms: 2001 }), ctx)` returns output starting `Error:`; `wait` 2000 works.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/agent.test.ts tests/tools.test.ts`
Expected: FAIL on missing prompt guidance and wait max 5000.

- [ ] **Step 3: Implement prompt + wait cap**

Update `systemPrompt` in `src/agent.ts` with concise lines (keep existing safety/Chrome/name lines intact). Update `wait` schema max to 2000, description to `Wait a short time (100-2000 ms) only when the latest screenshot note says the screen is still changing or the UI needs time; never after move_mouse; prefer 200-800 ms.` and `executeToolCall` wait `intArg(args, "ms", 100, 2000)`. Update `click`/`move_mouse` descriptions minimally (e.g. `click` description notes "Moves the pointer and clicks in one step."; `move_mouse` notes "Instant pointer move; usually unnecessary before click.").

- [ ] **Step 4: Run tests**

Run: `bun test tests/agent.test.ts tests/tools.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/agent.ts src/tools.ts tests/agent.test.ts tests/tools.test.ts
git commit -m "feat(agent): guide faster actions and cap waits"
```

---

### Task 2: Safe action batching (item 2)

**Files:**
- Modify: `src/agent.ts` (system prompt batch examples + deny guard)
- Modify: `src/tools.ts` (`ToolExecution.blocked?: boolean`; denied `request_approval` sets `blocked: true`)
- Test: `tests/agent.test.ts`, `tests/tools.test.ts`

**Interfaces:**
- `ToolExecution` adds `blocked?: boolean`.
- `executeToolCall("request_approval")`: denied output returns `{ name, output: "DENIED: ...", finished: false, blocked: true }`; approved remains no `blocked`.
- Agent: when `execution.blocked` is true, remaining calls in the same `response.toolCalls` are **not executed**; each skipped call gets a `tool` message: `Skipped: an earlier approval request in this batch was denied.` (same `tool_call_id`). Prompt adds batch guidance: deterministic multi-action sequences (click field → type → Tab/Return; use click_and_type), call `request_approval` first when needed, don't batch actions requiring a new screenshot.

- [ ] **Step 1: Write failing tests**

`tests/tools.test.ts`: denied `request_approval` result has `blocked === true`; approved does not.
`tests/agent.test.ts`: model returns one response with `[request_approval, click]`; `requestApproval` returns false; expect actuator click not called; second chat call contains two `tool` messages: denied output + `Skipped: ...` for the click `tool_call_id`; prompt contains batch guidance (`batch`, `click_and_type` or `deterministic`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/agent.test.ts tests/tools.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement guard and prompt**

Add `blocked?: boolean` to `ToolExecution`; set on denied approval paths (both missing `requestApproval` and `approved === false`). In agent loop track `let batchBlocked = false`; at top of loop over `response.toolCalls`: if blocked, push skipped tool message and continue; after execution if `execution.blocked` set `batchBlocked = true`. Add batch guidance lines to `systemPrompt`.

- [ ] **Step 4: Run tests**

Run: `bun test tests/agent.test.ts tests/tools.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/agent.ts src/tools.ts tests/agent.test.ts tests/tools.test.ts
git commit -m "feat(agent): skip remaining batch calls after denied approval"
```

---

### Task 3: Skip recapture after non-visual tools (item 3)

**Files:**
- Modify: `src/agent.ts`
- Test: `tests/agent.test.ts`

**Interfaces:**
- `const NON_VISUAL_TOOLS = new Set(["move_mouse", "annotate", "clear_annotations", "request_approval"])` in `src/agent.ts`.
- In the loop, track `needsCapture` per model response batch: set `true` only for executed tool calls whose name is not in `NON_VISUAL_TOOLS`. If `finished` is false and `needsCapture` is false: skip `pruneImages`, `onBeforeCapture`, `captureAfterActionFn`, `onCapture`, `onAfterCapture`, and skip pushing a new user screenshot message; continue the while loop with the existing `currentShot` and message history ending in tool messages.
- If any visual tool ran, existing settle/capture + user message behavior is unchanged.

- [ ] **Step 1: Write failing tests**

`tests/agent.test.ts`:
- `"move_mouse + finish reuses the screenshot without recapturing"`: responses `[toolResult(call("move_mouse",{x:10,y:10})), toolResult(call("finish",{message:"done"},"c2"))]`; fake actuator has `moveTo`; `capture` returns shot; `captureAfterAction` throws if called; expect `result` done, capture calls 1, after calls 0, chatCalls length 2, and second chat call's last message role is `"tool"` (no new user image message).
- `"mixed move_mouse + click batch still recaptures once"`: response one with `[move_mouse, click]`, then finish; expect after calls 1.
- `"annotation-only batch skips recapture"`: annotate then finish; after calls 0.

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/agent.test.ts`
Expected: FAIL (captureAfterAction called / new user message present).

- [ ] **Step 3: Implement non-visual skip**

Add `NON_VISUAL_TOOLS`, set `needsCapture` while executing calls (only for executed non-skipped calls), and wrap post-action pruning/capture/user-message push in `if (needsCapture) { ... }`. Ensure `throwIfAborted` still checked before next loop iteration and maxSteps path unchanged.

- [ ] **Step 4: Run tests**

Run: `bun test tests/agent.test.ts`
Expected: PASS; run full `bun test` to catch regressions (expected 326+ new tests).

- [ ] **Step 5: Commit**

```bash
git add src/agent.ts tests/agent.test.ts
git commit -m "perf(agent): skip recapture after non-visual tools"
```

---

### Task 4: Double-click and click_and_type tools (item 4)

**Files:**
- Modify: `src/actuator.ts`, `src/tools.ts`, `src/agent.ts` (prompt mention)
- Test: `tests/actuator.test.ts`, `tests/tools.test.ts`, `tests/agent.test.ts`

**Interfaces:**
- `Actuator.click(x: number, y: number, button: MouseButton = "left", clicks: 1 | 2 = 1): Promise<void>` — validates `clicks === 1 || clicks === 2`; one `moveTo`; for `clicks === 1` one `ydotool click <code>` call (unchanged); for `clicks === 2` two `ydotool click <code>` calls separated by `await this.sleep(80)`.
- `click` schema adds `clicks: { type: "integer", enum: [1, 2], description: ... }`; `executeToolCall` parses `clicks` (default 1; invalid → Error output), calls `actuator.click(p.x, p.y, button, clicks)` (passing 4th arg only when 2 to keep existing mocks/assertions; describe in plan: `clicks === 1 ? fake.click(3 args) : fake.click(4 args)`).
- New tool `click_and_type`: schema properties `x` (int), `y` (int), `text` (string, required non-empty? allow empty string? require string), `button` enum left/right/middle default left, `commit` enum `["none","enter","tab"]` default `none`; required `x`,`y`,`text`. Execution: layoutPoint, `await ctx.actuator.click(p.x, p.y, button)` then `await ctx.actuator.type(text)` then if commit === `"enter"` `await ctx.actuator.key("return")`, if `"tab"` `await ctx.actuator.key("tab")`; output `Clicked <button> at ... and typed <N> characters` plus ` and pressed <commit>` if committed; invalid commit → model-visible Error.
- Prompt: mention `click_and_type` for form fields and `clicks: 2` for double-click.

- [ ] **Step 1: Write failing tests**

`tests/actuator.test.ts`: clicks=2 calls hyprctl once then two ydotool `["click","0xC0"]`, with one `sleep(80)`; clicks=3 rejects. Existing click test unchanged.
`tests/tools.test.ts`: schema includes `click_and_type`; `click {clicks:2}` calls fake `["click",768,432,"left",2]`; `click_and_type {x:960,y:540,text:"hello",commit:"tab"}` calls `[click,768,432,"left"], [type,"hello"], [key,"tab"]`; commit enter uses `"return"`; invalid commit output Error. Add `type`/`key` to `makeCtx` fake already present.
`tests/agent.test.ts`: prompt contains `click_and_type` and `double-click`/`clicks`. (Optionally test default click mock signature unaffected.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/actuator.test.ts tests/tools.test.ts tests/agent.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement actuator + tools + prompt**

Apply interfaces; keep `BUTTONS` codes; validate `clicks`. In `executeToolCall` `click` case parse clicks with `intArg`/enum check (only 1 or 2). Add `click_and_type` schema/case. Update prompt line.

- [ ] **Step 4: Run tests**

Run: `bun test tests/actuator.test.ts tests/tools.test.ts tests/agent.test.ts && bun test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/actuator.ts src/tools.ts src/agent.ts tests/actuator.test.ts tests/tools.test.ts tests/agent.test.ts
git commit -m "feat(tools): add double-click and click_and_type"
```

---

### Task 5: Verification, live smoke, docs/ledger (all items)

**Files:**
- Modify: `docs/e2e.md` (sanitized record), optional `docs/benchmark.md` note? Only if measurements recorded.
- No production code unless smoke finds a defect (then fix with failing test + commit).

**Interfaces:**
- Run `bun test`, `bun run typecheck`, `bun run lint`, `bun run format:check`, clean-archive `omarchy plugin validate`, `qmllint`.
- Live smoke with local branch isolated from installed released plugin: use temporary config/runtime env (`OMARCHY_DIVE_CONFIG=~/.config/omarchy/dive.json`, `OMARCHY_DIVE_RUNTIME_DIR=/tmp/opencode/dive-fast-runtime`, `OMARCHY_DIVE_STATE_PATH=...`, `OMARCHY_DIVE_AUDIT_PATH=...`) running local `bun run src/cli.ts daemon` and `bun run src/cli.ts ask ...` on same model; verify a mouse task no longer calls `wait` after `move_mouse` and non-visual-only actions skip settle/capture (observe timings/audit). If local live task needs real provider/desktop, do a simple safe "move mouse then finish" text ask or actual task; record result in sanitized e2e. Do not disturb published plugin state if possible.
- Record final test counts and benchmark comparison (baseline last task 6 steps/23.6s vs same-style local smoke if run). Commit docs.

- [ ] **Step 1: Run full local validation suite** (commands above). Record outputs; fix failures with tests first.
- [ ] **Step 2: Live smoke** as above; clean up temp runtime/process and verify installed released plugin daemon remains idle/healthy.
- [ ] **Step 3: Update `docs/e2e.md`** with sanitized verification record; commit.
- [ ] **Step 4: Commit docs**:
```bash
git add docs/e2e.md
git commit -m "docs(e2e): record faster-actions verification"
```
- [ ] **Step 5: Stop** — report branch/commits/tests and leave `main` untouched until marketplace approval.

---

## Self-review notes

- **Spec coverage:** item 1 → Task 1; item 2 → Task 2; item 3 → Task 3; item 4 → Task 4; verification/docs → Task 5; non-goals respected (no model/push).
- **Type consistency:** `ToolExecution.blocked`, `NON_VISUAL_TOOLS`, `Actuator.click(..., clicks: 1 | 2)`, `click_and_type` schema/args match across tasks; `click` 4th arg passed only for clicks=2 to preserve existing tests.
- **Review focus mapping:** provider message validity after denied batch (Tasks 2/3), no-wait guidance + wait ceiling (Task 1), double-click coordinates/validation (Task 4), click_and_type errors/commit (Task 4), mixed batch capture (Task 3).
