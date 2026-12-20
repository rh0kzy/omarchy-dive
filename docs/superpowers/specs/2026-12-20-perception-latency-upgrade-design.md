# Perception & Latency Upgrade (Route 1) — Design

**Date:** 2026-12-20
**Status:** Approved 2026-12-20, implemented
**Related:** `docs/skydive-vs-omarchy-dive-2026-12-20.md` §5.1 item 1, §6 item 1

## Intent

Close part of the "blind between steps" gap versus Skydive without changing
providers, losing local-first privacy, or pretending a chat-completions model
can watch a live video stream.

## What the measurements say (2026-12-20, this machine)

Local capture (`grim`, eDP-1 1920×1080 @ scale 1.25):

| Mode | Median | Size |
|---|---|---|
| JPEG q80 (current) | 43–48 ms | ~262 KB |
| JPEG q50 | 45 ms | ~181 KB |
| PNG | 136 ms | ~375 KB |
| PPM native to stdout | 48–57 ms | 6.2 MB |

Model round-trip (OpenCode Go `deepseek-v4.1-flash`, reasoning low, no cache):

| Call | Latency |
|---|---|
| text only, "reply ok" | 1.04–1.27 s |
| screenshot + tools, "reply ok" | 1.35–1.44 s |
| screenshot + tools, real `click` tool call (non-stream) | 2.33–2.67 s |
| same tool call, SSE streaming | first reasoning delta 1.84 s, complete tool args 2.19 s, done 2.35 s |

Conclusions:

1. **Capture is ~2–4 % of a step; the model round-trip dominates.** Continuous
   video capture would not close the speed gap. That needs a realtime streaming
   backend (route 3, deferred).
2. **Streaming saves little here** (~80–240 ms, mostly reasoning) and adds
   OpenAI + Anthropic SSE parsing complexity. Deferred.
3. **Idle desktop is not pixel-still** (animation/sheen/HUD: ~0.01–0.21 % of
   sampled pixels change per 200 ms), so motion detection needs a floor above
   baseline noise and a bounded timeout.
4. The useful, honest route-1 win is **fresh, settled perception after each
   action** plus **timing visibility** — not live video.

## Goals

- After an action that can change the screen, capture a screenshot once the
  screen has settled (or after a bounded timeout), instead of possibly catching
  a mid-animation / loading frame.
- Tell the model when the screen was still changing at capture time, so it can
  choose to `wait` instead of clicking a loading UI.
- Measure per-phase timings (settle, capture, model, tools, total) and log a
  compact summary for real runs so future changes are data-driven.
- Keep all 15 provider presets, local-model option, blocked-app guard, and
  zero runtime dependencies.

## Non-goals

- Continuous video/audio streaming to the model, WebRTC/H.264 pipeline, raw
  audio tokens, resident KV cache, or a realtime provider backend (route 3).
- SSE streaming (deferred after measurement; revisit only if tool-call latency
  starts being dominated by response transmission).
- Multi-image filmstrips (extra image tokens cost more latency/tokens than
  they buy; revisit with data).
- Multi-monitor behavior changes; existing monitor/window selection rules stay.
- New user-facing config keys in this pass; defaults are constants.

## Design

### 1. Pure screen-motion helpers — `src/motion.ts`

- `parsePpm(buffer: Buffer): { width: number; height: number; pixels: Buffer } | null`
  parses binary PPM `P6` headers (`P6\n<w> <h>\n<max>\n<data>`), tolerant of
  whitespace/comments; returns `null` on malformed/short input.
- `frameDiffRatio(a: PpmFrame, b: PpmFrame): number` compares two frames on a
  sparse grid (every 4th pixel in both axes) and returns the fraction of
  sampled pixels whose summed RGB channel delta exceeds 30. Different
  dimensions → `1`.
- `SCREEN_CHANGED_RATIO = 0.004` (0.4 % sampled pixels) clears the observed
  idle noise floor (~0.21 % worst observed) while catching real UI transitions.
  Exported constant; tunable by tests.

### 2. PPM probe + settle capture — `src/screen.ts`

- Extract the existing target/blocked-app logic into internal helpers so
  `captureScreen` behavior is unchanged.
- Add `probeScreen(options): Promise<Buffer>`: same blocked-app check and
  monitor/window target selection as `captureScreen`, runs
  `grim -t ppm [target args] -` with binary stdout (new binary runner in
  `src/exec.ts`, injected for tests), no temp file.
- Add `captureSettledScreen(options): Promise<{ screenshot: Screenshot; stillChanging: boolean; settleMs: number }>`:
  - Start `lastChangedAt = now`, previous = null.
  - Loop until `quietMs` (default 120 ms) elapsed since the later of start and
    last detected change, or `settleTimeoutMs` (default 500 ms) reached; at least two valid frames
    must be compared before declaring quiet; sleep `pollMs` (default 60 ms)
    between probes; stop early if `signal.aborted`. The probe timeout is
    clamped to the remaining settle budget and aborts kill the in-flight
    `grim` child.
  - Probe failure/blocked app propagates like normal capture errors; a probe
    timeout or unparseable PPM stops waiting and falls back to the normal JPEG
    capture with `stillChanging: true`; aborted signal throws the usual
    `AbortError` (including during sleep/probe/final capture).
  - When quiet (or timeout), take one normal JPEG `captureScreen`; return
    `stillChanging = !quiet` (timed out with recent motion).
  - All PPM buffers are in-memory only; the normal JPEG still follows the
    existing temp-file/cleanup path.
  - Defaults exported as constants (`SETTLE_QUIET_MS`, `SETTLE_TIMEOUT_MS`,
    `SETTLE_POLL_MS`).
  - Injectable clock/sleep/probe/capture for deterministic tests.

### 3. Agent integration — `src/agent.ts`

- `AgentDeps` gains optional:
  - `captureAfterAction?: (config: Config, signal?: AbortSignal) => Promise<{ screenshot: Screenshot; stillChanging: boolean }>`
  - `onTiming?: (timing: AgentTiming) => void` (or on hooks below)
- Default `captureAfterAction`: when no custom `capture` was injected, uses
  `captureSettledScreen`. When tests inject `capture`, default falls back to
  that capture so existing tests stay hermetic (no real `grim`).
- Initial capture at task start stays immediate `capture` (no settle wait).
- After tool calls (when task not finished), use `captureAfterAction`. If
  `stillChanging`, add a line to the screenshot user message:
  `Note: the screen was still changing/animating when this screenshot was taken. If it looks like it is loading, call wait before acting.`
- System prompt gains one line: when a screenshot note says the screen is still
  changing or loading, call `wait` before acting.
- `AgentHooks` gains optional `onTiming?: (timing: AgentTiming) => void` where
  `AgentTiming = { captureMs, settleMs, modelMs, toolsMs, totalMs, steps }`;
  emitted once before `run` returns (also on abort/error via `finally`, best
  effort). `AgentResult` shape unchanged (`{ finalMessage, steps }`) so existing
  callers/tests are untouched.

### 4. Daemon logging — `src/daemon.ts`

- Default task runner wraps hooks to log one compact stderr line per task:
  `omarchy-dive timings: steps=N total=…ms model=…ms capture=…ms settle=…ms tools=…ms`
  (numbers only; no transcript/screenshots). No new state/HUD surface.

### 5. Tests

- `tests/motion.test.ts`: PPM parse valid/malformed; diff identical = 0;
  below-threshold noise ignored; localized change detected; dimension change = 1.
- `tests/screen.test.ts`: probe uses `-t ppm` + target args + stdout; settle
  returns early when quiet; waits while frames change then settles; timeout
  returns `stillChanging: true`; blocked app/error propagate; abort rejects.
- `tests/agent.test.ts`: existing tests unchanged; new tests with injected
  `captureAfterAction` assert settle result is used after action, initial
  capture not settled, motion note injected only when `stillChanging`, prompt
  line present, `onTiming` emitted with phase values summing to total, and
  watcher/settle is skipped safely on abort/finish.
- `tests/daemon.test.ts`: default runner timing log behavior via injected
  runner/console capture if practical; otherwise verified through Agent hook
  tests + existing daemon tests still green.

### 6. Docs

- README "Limitations" / architecture section updated: still stepwise
  screenshots (no video streaming), now settle-aware after actions with
  motion note + timing log.
- This design doc + implementation plan committed.

## Privacy & safety

- PPM probes exist only in memory and are never sent or written to disk; only
  the same single JPEG per step is sent to the chosen provider.
- Blocked-app guard runs before every probe and JPEG capture exactly as today.
- Settle overhead is bounded (≤ ~500 ms + capture, typically ~200 ms after a
  screen-changing action); disabled implicitly in unit tests via injected
  capture.
- Abort/stop cancels settle loop immediately (existing AbortSignal plumbing);
  no lingering child processes.

## Review points / risks

- Idle animations above 0.4 % would delay every step to timeout; measured
  baseline is below, validate live after implementation.
- Small spinners (<0.4 % pixels) may not count as motion; timeout still bounds
  waiting and normal JPEG capture happens.
- `captureAfterAction` defaulting when tests inject `capture` must stay
  explicit in code/comments to avoid hidden real-grim calls in tests.
- Zero new runtime dependencies; Bun/TypeScript only.
