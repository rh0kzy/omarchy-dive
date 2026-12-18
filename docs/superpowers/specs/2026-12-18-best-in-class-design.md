# Best-in-Class Roadmap — Omarchy Dive (design)

**Date:** 2026-12-18
**Status:** proposed — awaiting user approval before any implementation
**Author:** OpenCode session (DeepSeek V4.1 Flash 1214) + Aymen
**Research basis:** `docs/competitive-report-2026-12-18.md`, `docs/skydive-report.md`, `docs/omarchy-guide.md`

## Intent

Make **Omarchy Dive** the best computer-use assistant *for Omarchy*, and strong enough to stand next to OpenAI Skydive, Freefall and Claude quick write on the things users notice: real-time voice feel, safety/trust, and Omarchy-native magic. The chosen direction is **Omarchy-first depth**, not cross-platform parity and not generic screen streaming.

We win where nobody else can:
- **Real-time voice**: interrupt a running task just by speaking (Skydive's signature feel) on Wayland with Hex.
- **Wayland-native quick write**: cleaned dictation and spoken-instruction rewriting at the cursor — Claude quick write explicitly does not support Wayland.
- **Safe-by-default trust**: confirmation gate by default, password-manager apps never captured, local audit trail, clear data-flow reporting.
- **Omarchy-native powers** (Wave 2): Hyprland context, whitelisted `omarchy` actions, workflow → replayable skill, local models via `omarchy models`.
- **Distribution**: public repo, tag, AUR/`omarchy-pkgs`, demo + benchmark, upstream pitch (approval-gated).

## Goals

1. Barge-in: while a task runs, start speaking → the task aborts immediately and your utterance becomes the next instruction; spoken "stop"/"cancel" stops everything.
2. Quick write: `omarchy-dive quick` dictates cleaned text into the focused app; `omarchy-dive quick --rewrite` rewrites selected/copied text per a spoken instruction; never takes screenshots.
3. Safety hardening: `safety.requireConfirmation` defaults to `true` (explicit opt-out keeps full access); `safety.blockedApps` blocks capture while password managers are focused; local JSONL audit of tool calls (no typed text); `doctor` reports where screen data goes.
4. Keep the Omarchy-native plugin/daemon architecture, zero runtime npm dependencies, provider freedom, and verified live behavior intact.

## Non-goals (Wave 1)

- Cross-platform support (macOS/Windows/other distros).
- WebRTC/video streaming or replacing the stepwise screenshot loop with continuous video in this wave.
- Replacing Omarchy Voice or editing `/usr/share/omarchy/`.
- Building model adapters beyond the existing provider layer.
- Public release, GitHub rename/push, packaging, or upstream contact before explicit user go-ahead.

## Anti-goals (failure even if it works)

- Barge-in that records while idle, steals the mic from `omarchy voice`, or constantly false-triggers on background audio.
- Quick write that takes screenshots or sends selected text without an explicit user action.
- Safety default silently reverting to full access, or blocking apps based on window title text (browser page titles would false-positive).
- Typed text, final model messages, transcripts or credentials appearing in the audit log.
- Breaking the live install, plugin validation, existing tests, or config migration.
- Publishing repo, changing visibility, or posting upstream pitches without Aymen's approval.

## Constraints

- Bun 1.4.4, TypeScript with zero runtime npm dependencies, flat files in `src/`, double quotes, semicolons, string concatenation with `+`.
- All tests offline via `bun test`; keep the suite green after every task.
- Omarchy 4.6+ only; plugin id `rh0kzy.dive`; root `manifest.json`; no symlinks in plugin dir.
- Runtime stack: Hex dictation, `parec` VAD, Hyprland (`hyprctl`), `grim`, `ydotool`, `wl-clipboard`; provider credentials never logged or placed in state/argv.
- Live service restarts / real microphone checks require user approval; offline tests are mandatory.
- Conventional commits, one commit per task at minimum.
- GitHub/public/packaging/upstream steps are approval-gated, not automated.

## Approaches considered

1. **Omarchy-first depth (chosen).** Add barge-in + quick-write + safety hardening now, then Omarchy-native powers and release momentum. Beats Skydive on interruptibility (local, free, Wayland), beats Claude quick write on Wayland, matches Freefall's safety posture where it matters. Small, testable increments; no dilution of the Omarchy-only advantage.
2. **Cross-platform feature parity with Freefall.** Rejected: multi-month scope (Windows/macOS capture, signing, huge test matrix), loses focus, competes on Freefall's home turf.
3. **Thin plugin over `omarchy voice` / `omarchy agent computer`.** Rejected: loses independent vision loop, provider breadth, and upstream acceptance dependency; can still reuse those surfaces later.

## Program structure (independent subsystems, separate plans)

### Wave 1 — executable plans now

| # | Subsystem | Plan | Depends on |
|---|---|---|---|
| 1 | Real-time voice barge-in (`voice.bargeIn`, speech-onset abort, stop phrases, Hex serialization) | `docs/superpowers/plans/2026-12-18-realtime-bargein.md` | — |
| 2 | Quick-write dictation/rewrite mode (`omarchy-dive quick`, `quick.cleanup`, selection read, typing, bindings) | `docs/superpowers/plans/2026-12-18-quick-write.md` | Plan 1 (`isStopPhrase`, `queueHex`, `disarmBargeIn`, `bargeArmed`) |
| 3 | Safety hardening (confirmation default on, blocked apps, audit log + `history`, data-flow doctor) | `docs/superpowers/plans/2026-12-18-safety-hardening.md` | — |

Plan 3 is independent and can run in parallel with Plan 1/2. Plan 2 must land after Plan 1 (it reuses its Hex queue/disarm helpers and stop-phrase helper).

### Wave 2 — plan right after Wave 1 lands (outline for a future detailed plan)

4. **Omarchy-native powers**
   - `omarchy_action` tool with a **fixed allowlist** of validated Omarchy commands (e.g. theme set, workspace/window, audio/brightness, briefing commands discovered from `omarchy commands --json`) and strict argument validation; no arbitrary shell.
   - Hyprland context injected into the agent prompt each step: active window class/title, monitor layout/scale, workspace, fullscreen/floating state.
   - Hybrid actuator: use `omarchy agent computer` accessibility-tree controls when the active app exposes them, falling back to pixel coordinates/`ydotool`; verify target still matches before acting.
   - Workflow recorder: after a successful task, save the tool sequence/parameters as an Omarchy/agent skill so repeats replay locally without a model call.
   - Local-first option: local VLM/STT via `omarchy models` and Omarchy Voice credentials, surfaced in `doctor`.

### Wave 3 — release & momentum (explicit user approval gates)

- Make `rh0kzy/omarchy-dive` public, push `main`, tag `v0.3.0`, add AUR/`omarchy-pkgs` recipe, README demo GIF + benchmark section (latency/success on Omarchy tasks vs Freefall Linux preview).
- Post `omacom/omarchy` Discussions suggestion (`omarchy.dive` + `omarchy dive`), only after Aymen reviews and approves the exact text.
- Operator checklist (each step gated): push → public visibility → release tag + artifacts → AUR submit → demo/benchmark publish → upstream Discussion.

### Wave 4 — polish/reliability

- HUD i18n (fr/ar/es + more of Omarchy's locales); multi-monitor validation and tests; live drag/scroll integration checks; retries/backoff + action verification; Guide / ask-about-screen mode; optional TTS replies; `memory.md` + per-app notes; task history/queue; more MCP tools.

## Key decisions

- **Barge-in default:** `voice.bargeIn: true`, active only while phase is `working` and only when `voice.autoStopOnSilence` is true. Hex is armed for the task lifetime and serialized with every other Hex operation through a promise queue to prevent races; normal completion cancels Hex, speech onset aborts immediately, silence transcribes the new instruction, stop phrases cancel without a model call.
- **Quick write:** separate `quick` control command/mode; uses Hex + `parec` VAD; no screenshots; `quick.cleanup` default `true` sends only the transcript to the configured provider for punctuation/filler cleanup (`maxTokens: 2048`); `--raw` skips the model entirely; `--rewrite` reads primary selection via `wl-paste --primary` with clipboard fallback, records a spoken instruction, then pastes the rewritten plain text at the cursor through the existing clipboard-safe `Actuator.type`. Stop phrases cancel.
- **Safety defaults:** flip `safety.requireConfirmation` default to `true` (reverting the earlier full-access default) with documented opt-out `{"safety":{"requireConfirmation":false}}`; blocked apps are matched by window `class`/`initialClass` substrings only (never title), default list = common password managers; audit log at `$XDG_STATE_HOME/omarchy-dive/audit.jsonl`, append-only JSONL `{time,name,detail}`, pages/state redacted (typed text only as char count); `doctor` prints a `data-flow` check with local vs cloud endpoint.
- **No shell tool** remains; quick-write rewrite is plain text (formatting lost, documented); no settings UI beyond CLI/bindings yet.

## Acceptance criteria for "best"

- Speaking mid-task aborts the running task before the user finishes the sentence; HUD flips to Listening; after pause the new instruction runs; saying "stop" cancels with no new model call.
- `omarchy-dive quick` dictation with cleanup types cleaned text at the cursor without any screenshot or agent-loop call; `--rewrite` rewrites selection/clipboard text; both work on Wayland/Hyprland.
- Fresh install gates risky tasks by default; KeePassXC/Bitwarden/etc. focused focus blocks capture; `omarchy-dive history` shows tool summaries with zero typed-text content; `doctor` shows data-flow line.
- `bun test` green after each task (target grows from 117 to ~150+ tests); `omarchy plugin validate .` green; installer unchanged/working.
- Wave 2/3 progress measurable: allowlisted Omarchy actions tested; public release installable in one line; benchmark + demo published; upstream pitch ready.

## What is left to the builder

- Exact QML/HUD wording for quick mode comes from existing state `message`/`action` fields (no QML changes required in Wave 1 unless live verification shows a need).
- Live verification steps on the real Omarchy session (service restart, real mic utterance, wl-paste selection, blocked-app check) after offline tests pass and with user approval.
- Wave 2 design/plan (Omarchy commands allowlist exact list from `omarchy commands --json`, recorder file format/skill dirs) to be brainstormed once Wave 1 lands.
- Release checklist execution (public repo, tag, AUR, demo, pitch) only after explicit go-ahead.
