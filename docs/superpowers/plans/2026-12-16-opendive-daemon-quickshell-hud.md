# OpenDive Daemon + Quickshell HUD — Implementation Plan

> **For agentic workers:** execute task-by-task; verify each task's acceptance checks and commit each step.

**Goal:** Implement the OpenDive MVP: a Bun/TypeScript daemon, Quickshell HUD, Hex dictation voice input, DeepSeek V4.1 Flash 1214 via OpenCode Go API, and desktop control on Omarchy/Hyprland.

**Architecture:** daemon owns state machine, Hex, screen capture, model/tool loop, and control socket; standalone Quickshell HUD watches state/theme files and renders overlay.

**Tech Stack:** Bun 1.4.4 + TypeScript (zero runtime deps), Quickshell 0.3.2 QML, Hex 3.8.1, grim, ydotool 1.0.4, wtype, hyprctl, OpenCode Go inference API.

**Spec:** `docs/superpowers/specs/2026-12-16-opendive-design.md`

## Global Constraints

- Target: Omarchy 4.6.0 / Hyprland 0.57.2 / Wayland, single monitor eDP-1 1920x1080 scale 1.25 (layout 1536x864); see design for verified tool facts.
- Model: `deepseek-v4.1-flash` at `https://opencode.ai/inference/go/openai/v1/chat/completions`; auth via `OPENCODE_API_KEY` or active OpenCode account via `opencode auth export`.
- Voice only through Hex: `hex dictation start` / `hex dictation stop --print`; never paste.
- No shell tool in MVP; no secrets committed; MIT license; commit each logical change.

## Review Focus

- Inputs/conditions most likely to break: pointer coordinate scaling mismatch under Hyprland 1.25; HUD appearing in its own screenshot; abort during in-flight HTTP/tool call; Hex no-speech/timeout; expired OpenCode token; double click/toggle races; malformed state JSON into QML; prompt-injected on-screen content.

## Tasks

### Task 1: Private GitHub repo, docs, mission setup

- [x] Create private GitHub repo rh0kzy/OpenDive
- [x] Add MIT license, .gitignore, design/plan docs, commit research report
- [x] Commit scaffold

**Acceptance:** `gh repo view rh0kzy/OpenDive --json visibility,url` shows PRIVATE and remote pushes succeed.

### Task 2: Project scaffold, config, CLI doctor

- [x] `package.json`, `tsconfig.json`, `src/config.ts`, `src/cli.ts`
- [x] `opendive doctor` checks Bun, Hex, OpenCode auth/models, grim, hyprctl/monitors, ydotool/uinput, wtype, qs, theme file
- [x] Unit tests for config

**Acceptance:** `bun test` passes; `bun run src/cli.ts doctor` reports checks accurately.

### Task 3: Feasibility spikes

- [x] OpenCode API minimal image + tool call request shape validated/documented
- [x] Hex dictation start / stop --print behavior validated
- [x] ydotool service enabled; pointer/click/type/key/scroll behavior and coordinate space validated; formula documented
- [x] Screenshot behavior validated

**Acceptance:** results recorded in `docs/spikes.md`; fallbacks chosen where needed.

### Task 4: Screen + actuator modules

- [x] `src/screen.ts`, `src/actuator.ts` with injectable command runner
- [x] Unit tests coordinate conversion, capture metadata, command argument construction
- [x] Manual smoke click/type/key

**Acceptance:** tests pass; smoke test in disposable window works.

### Task 5: Hex adapter + daemon state/control socket

- [x] `src/hex.ts`, `src/state.ts`, daemon state machine + CLI commands
- [x] Unit tests for exit codes, transcript, state writes, socket roundtrip, idempotent listen
- [x] Manual listen/stop cycle verified

**Acceptance:** tokenless dictation stop returns transcript without pasting; stop returns promptly.

### Task 6: OpenCode client + agent tool loop

- [x] `src/opencode.ts`, `src/tools.ts`, `src/agent.ts`
- [x] Mocked tests for tool calls, step cap, abort, error reporting
- [x] Real smoke task on a controlled test window

**Acceptance:** mocked loop passes; real task performs a click/type and finishes; stop aborts promptly.

### Task 7: Quickshell HUD + theme + annotations

- [x] `hud/shell.qml` + components watch state/theme files; states/buttons/annotations; plain-text safety
- [x] Fixture rendering test / visual check

**Acceptance:** `qs -p hud` starts cleanly; states display; Stop calls `opendive stop`; overlay doesn't steal focus; theme colors apply.

### Task 8: E2E integration + installer/docs

- [x] End-to-end wiring, systemd units, install script, Hyprland binding snippet, README
- [x] E2E smoke checklist, privacy/limitations documented
- [x] Final tests, commit, push

**Acceptance:** doctor + tests pass; E2E checks pass; repo pushed private; README covers install/privacy/limitations.
