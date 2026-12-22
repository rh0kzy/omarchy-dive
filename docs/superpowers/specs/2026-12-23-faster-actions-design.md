# Faster actions with the same model — Design

**Date:** 2026-12-23
**Status:** Approved scope (items 1–4 from user review); implementation on local branch `feat/faster-actions`, not pushed while market listing validation is bound to `d7c7e28`.

## Problem evidence

Last recorded task (`usage.json`): 6 steps, 23.6 s total — `modelMs` 13.5 s (~2.25 s/decision), `toolsMs` 8.56 s dominated by model-requested `wait` calls (audit: 1.0–5.0 s waits, 16.5 s of waits across recent entries), `settleMs` 1.14 s. `move_mouse` itself takes ~10 ms (hyprctl dispatch). Perceived slowness is the stepwise loop: waits between moves, one action per model round-trip, forced settle+capture after non-visual tools, and no composite form actions.

Constraint: **do not change the model** (stay on `deepseek-v4.1-flash`).

## Items

1. **Stop unnecessary waits/moves** — prompt/tool guidance: `move_mouse` is instant; never wait after it; prefer `click` directly; only wait when the screenshot note says the screen is still changing or the UI visibly needs time; keep waits short (200–800 ms); clamp wait tool maximum to 2000 ms.
2. **Batch actions per turn** — strengthen prompt with deterministic batch examples (`click` → `type_text` → `press_key`; use `click_and_type`); guard against partial execution when `request_approval` is denied in a batch (skip remaining calls, still return tool messages for every call id so providers accept the next turn).
3. **Skip recapture after non-visual tools** — `move_mouse`, `annotate`, `clear_annotations`, `request_approval` do not trigger `captureAfterAction`/settle; reuse the current screenshot and continue to the next model call without a new screenshot user message. Any visual/action tool in the same batch still triggers one capture.
4. **Faster/higher-level tools** — add `clicks` (1 or 2) to `click` using two ydotool clicks with an 80 ms gap for double-click; add `click_and_type` (click + type + optional `commit`: `none`/`enter`/`tab`) for form fields; update prompt.

## Non-goals

- No model/provider change (fast model benchmark noted separately).
- No streaming/realtime/accessibility/browser integration (items 5–6 of the larger list; separate milestone).
- No push to `origin/main` while marketplace issue #19351 awaits approval.

## Compatibility and safety

- Existing tool call outputs and defaults stay backward compatible; `click` with no `clicks` still dispatches one ydotool click.
- Batched tool calls still execute sequentially; approval denial blocks later calls in the same batch and records `"Skipped: ..."` tool outputs.
- Tests: agent prompt/tool/actuator/tool loop tests (TDD), full `bun test`, typecheck, lint, format, clean-archive plugin validation.
- Live smoke with local branch on a temporary runtime/config, same model, comparing step count/waits/timings against the 6-step baseline if feasible without touching the installed released plugin.

## Success criteria

- Same-model task with mouse moves/forms avoids `wait` after `move_mouse`, avoids recapture on non-visual-only turns, supports double-click and click+type in one tool call, and batch denial is safe.
- All tests and checks green; commits only on local `feat/faster-actions`.
