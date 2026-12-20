# Perception & Latency Upgrade (Route 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Omarchy Dive's step loop settle-aware after actions, tell the model when the screen is still moving, and log per-phase timings — without changing providers or privacy posture.

**Architecture:** Pure PPM parse/diff helpers (`src/motion.ts`) feed a `probeScreen` + `captureSettledScreen` pipeline in `src/screen.ts` (in-memory `grim -t ppm … -` probes, normal JPEG capture, bounded wait). `src/agent.ts` uses the settled capture after actions, injects a motion note when timed out, and emits `AgentTiming`; daemon logs one compact line.

**Tech Stack:** Bun 1.4.4 + TypeScript (zero runtime deps), `grim`, `hyprctl`, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-20-perception-latency-upgrade-design.md`

## Global Constraints

- Zero new runtime dependencies; Bun/TypeScript only.
- Existing 15 providers, blocked-app guard, and `AgentResult = { finalMessage, steps }` shape stay unchanged.
- Existing tests using injected `capture` must stay hermetic (never spawn real `grim`).
- PPM probes stay in memory only; never written to disk or sent to providers.
- Constants: `SCREEN_CHANGED_RATIO = 0.004`, `MOTION_PIXEL_DELTA = 30`, sample stride 4; `SETTLE_QUIET_MS = 120`, `SETTLE_TIMEOUT_MS = 500`, `SETTLE_POLL_MS = 60`.

## Review Focus

- Malformed/truncated PPM probe output must not crash the task loop.
- Abort during settle polling must reject with `AbortError` and leave no pending timers/processes.
- Probe must never call `grim` while a blocked app is focused.
- Settle timeout must return `stillChanging: true` and still deliver a normal JPEG screenshot.
- Timing phases must not throw `NaN`/negative or break the result when onTiming is absent.

---

### Task 1: Screen motion helpers

**Files:**
- Create: `src/motion.ts`
- Test: `tests/motion.test.ts`

**Interfaces:**
- Produces: `PpmFrame { width: number; height: number; pixels: Buffer }`, `SCREEN_CHANGED_RATIO`, `MOTION_PIXEL_DELTA`, `parsePpm(buffer: Buffer): PpmFrame | null`, `frameDiffRatio(a: PpmFrame, b: PpmFrame): number`.

- [x] **Step 1: Write failing tests** in `tests/motion.test.ts`: parse valid P6 with comment/whitespace and exact pixels; reject bad magic/truncated/maxval!=255; identical frames → 0; dimension mismatch → 1; small noise below threshold vs localized change above `SCREEN_CHANGED_RATIO`.
- [x] **Step 2: Run** `bun test tests/motion.test.ts` — expect module-not-found failure.
- [x] **Step 3: Implement `src/motion.ts`** with a header scanner skipping `#` comments, sparse grid diff (stride 4, summed RGB delta > 30).
- [x] **Step 4: Run** `bun test tests/motion.test.ts` — PASS.
- [x] **Step 5: Commit** `feat: add screen motion helpers`.

### Task 2: Binary runner, PPM probe, settle-aware capture

**Files:**
- Modify: `src/exec.ts` (add `BinaryExecResult`, `RunBinaryCommand`, `runBinaryCommand`)
- Modify: `src/screen.ts` (shared target resolution, `probeScreen`, `captureSettledScreen`, constants)
- Test: `tests/screen.test.ts`

**Interfaces:**
- `runBinaryCommand(cmd: string, args: string[], options?: RunOptions): Promise<BinaryExecResult>` where `BinaryExecResult = { code: number | null; stdout: Buffer; stderr: string; timedOut: boolean; error?: string }`.
- `probeScreen(options: ScreenProbeOptions): Promise<Buffer>` with `ScreenProbeOptions = { config: CaptureConfig; blockedApps?: string[]; run?: RunCommand; runBinary?: RunBinaryCommand; monitor?: Monitor; timeoutMs?: number }`; uses same target args as `captureScreen` plus `["-t","ppm", …, "-"]`.
- `captureSettledScreen(options: SettleOptions): Promise<SettledCapture>` where `SettleOptions extends CaptureOptions { signal?: AbortSignal; quietMs?: number; settleTimeoutMs?: number; pollMs?: number; probe?: typeof probeScreen; capture?: (options: CaptureOptions) => Promise<Screenshot>; now?: () => number; sleep?: (ms: number, signal?: AbortSignal) => Promise<void> }` and `SettledCapture = { screenshot: Screenshot; stillChanging: boolean; settleMs: number }`.

- [x] **Step 1: Add failing tests** in `tests/screen.test.ts`: `runBinaryCommand` returns binary stdout; `probeScreen` arg/target and blocked-app no-grim behavior; settle early quiet path, changing-then-quiet path, timeout path (`stillChanging: true`, JPEG still returned), abort path (`AbortError`).
- [x] **Step 2: Run** `bun test tests/screen.test.ts` — expect failures on missing exports.
- [x] **Step 3: Implement** binary runner in `src/exec.ts`; refactor target/blocked resolution in `src/screen.ts` without changing existing `captureScreen` arg order/behavior; add `probeScreen` and `captureSettledScreen` with injected clock/sleep/probe/capture.
- [x] **Step 4: Run** `bun test tests/screen.test.ts` — PASS.
- [x] **Step 5: Commit** `feat: add PPM screen probes and settle-aware capture`.

### Task 3: Agent settle integration, motion note, timing hook

**Files:**
- Modify: `src/agent.ts`
- Test: `tests/agent.test.ts`

**Interfaces:**
- `AgentTiming = { steps: number; captureMs: number; settleMs: number; modelMs: number; toolsMs: number; totalMs: number }`.
- `AgentDeps.captureAfterAction?: (config: Config, signal: AbortSignal) => Promise<{ screenshot: Screenshot; stillChanging: boolean; settleMs?: number }>`; default uses `captureSettledScreen` unless `capture` was injected (then falls back to injected capture, `stillChanging: false`).
- `AgentHooks.onTiming?: (timing: AgentTiming) => void` emitted once in `finally`; `AgentResult` unchanged.

- [x] **Step 1: Add failing tests** in `tests/agent.test.ts`: after-action uses `captureAfterAction` (not extra `capture`), motion note present only when `stillChanging`, system prompt contains wait guidance, `onTiming` numbers have expected values and non-negative phases, fallback with only injected `capture` adds no note/real settle.
- [x] **Step 2: Run** `bun test tests/agent.test.ts` — expect failures.
- [x] **Step 3: Implement** timing accumulation, `captureAfterAction` default/fallback, motion note, system prompt line, `finally` timing emit.
- [x] **Step 4: Run** `bun test tests/agent.test.ts` — PASS plus existing agent tests still pass.
- [x] **Step 5: Commit** `feat: use settled capture and motion hints in agent`.

### Task 4: Daemon timing log + docs

**Files:**
- Modify: `src/daemon.ts` (export `formatTiming`, log in `executeTask` hooks `onTiming`)
- Modify: `README.md` (architecture/limitations/tests count)
- Test: `tests/daemon.test.ts` (formatTiming unit test)

**Interfaces:**
- `formatTiming(timing: AgentTiming): string` returns `omarchy-dive timings: steps=N total=Xms model=Xms capture=Xms settle=Xms tools=Xms` (rounded integers).

- [x] **Step 1: Add failing test** in `tests/daemon.test.ts` for `formatTiming`.
- [x] **Step 2: Run** `bun test tests/daemon.test.ts` — expect failure.
- [x] **Step 3: Implement** `formatTiming` and wire `onTiming` logging in `executeTask`; update README limitations/architecture and test badge/count.
- [x] **Step 4: Run** `bun test` (all) — PASS; update README exact test count/files if needed.
- [x] **Step 5: Commit** `docs: document settle capture and timing log`.
