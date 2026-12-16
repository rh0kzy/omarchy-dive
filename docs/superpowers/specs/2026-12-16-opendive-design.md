# OpenDive — Design (2026-12-16)

## Intent

An open-source, Skydive-style real-time computer-use assistant for Omarchy (Hyprland/Wayland). You speak (via Hex dictation), the daemon sees the screen, and DeepSeek V4.1 Flash 1214 through the OpenCode Go API decides and executes mouse/keyboard actions so you can watch, steer, and stop it.

## Goals

- Voice-first control: **Hex 3.8.1** is the only speech source (`hex dictation start` → `hex dictation stop --print`), so no audio leaves the machine for transcription.
- Screen-aware control: capture the desktop with `grim`; send the latest screenshot plus transcript to **`deepseek-v4.1-flash`** (DeepSeek V4.1 Flash 1214) via the OpenCode Go OpenAI-compatible API; execute tool calls with `ydotool`/`wtype`/Hyprland IPC.
- Skydive-like interaction: a Quickshell HUD shows listening/working/error state, current action, transcript, Stop button, and optional annotation overlay; user can interrupt/stop at any time.
- Open source: MIT license, private GitHub repo first, no secrets committed; supports `OPENCODE_API_KEY` and the active OpenCode account token from `opencode auth export`.
- Full desktop access in MVP through screen + pointer/keyboard tools; **no raw shell tool** in MVP.

## Non-goals (MVP)

- Native video/audio streaming (DeepSeek V4.1 Flash 1214 accepts text + images; voice is Hex's transcript).
- Multi-monitor capture (current machine has one eDP-1 display; coordinate mapping is structured to extend).
- Windows/Linux non-Omarchy packaging, local model inference, TTS voice replies, shell/file tools, or an embedded Omarchy shell plugin (HUD is a standalone Quickshell config for crash isolation and persistent layer-shell overlay).
- Publishing credentials or automatic GitHub account management beyond the private repo.

## Constraints (verified on target machine)

- Omarchy 4.6.0, Hyprland 0.57.2 (Wayland), kernel 7.3.6-17-omarchy; monitor eDP-1 1920x1080 at scale 1.25; `grim` screenshot is 1920x1080; `hyprctl cursorpos` is layout coordinates.
- Hex 3.8.1 running, permissions ready; local API supports dictation, partials, streams; CLI `stop --print` waits up to 60 s, prints transcript, exit 4 = no speech.
- OpenCode Go API base `https://opencode.ai/inference/go/openai/v1`; `deepseek-v4.1-flash` name "DeepSeek V4.1 Flash 1214", input text + JPEG/PNG/GIF/WebP, output text, tools + structured output, 1M context, recommended API chat-completions.
- `ydotool` 1.0.4 unit `ydotool.service` exists as a user unit but is disabled/inactive; user is in `input` group and `/dev/uinput` is group-writable. `wtype` 0.4 present. Quickshell 0.3.2 present. Bun 1.4.4 present.
- Current theme colors: `~/.local/state/omarchy/current/theme/colors.toml` (keys include accent, background, foreground, muted, mode).

## Approaches considered

1. **Bun/TS daemon + Quickshell HUD (chosen)** — isolated daemon owns capture/model/tools/Hex/state; standalone Quickshell config renders HUD/annotations from state JSON and Omarchy theme colors. Fastest to build and test; crash isolation; needs two processes + installer.
2. **OpenCode-hosted agent** — use OpenCode session/SDK as the brain with computer-use tools. Reuses auth/session/tool loop, but coding-agent prompt/permission overhead and latency hurt the Skydive feel and live screenshot injection.
3. **Headless CLI MVP** — daemon only with notifications. Fastest proof, but misses the watchable/steerable HUD and Omarchy look; UI rebuilt later.

## Architecture

- **Daemon** (`src/*`): CLI commands `daemon`, `listen`, `stop`, `status`, `doctor`. State machine `idle → listening → working → idle/error`. State file `$XDG_RUNTIME_DIR/opendive/state.json` written atomically; Unix control socket `$XDG_RUNTIME_DIR/opendive/control.sock` (JSON lines) serves CLI/HUD controls.
- **Hex adapter** (`src/hex.ts`): `hex dictation start`, `hex dictation stop --print`; no paste path. Errors/no-speech surfaced to HUD/state.
- **Screen** (`src/screen.ts`): `hyprctl monitors -j` metadata, `grim -t jpeg -o <monitor> ...` capture, in-memory bytes only, delete temp file; HUD hides during capture via `hideHud` state flag.
- **Actuator** (`src/actuator.ts`): `hyprctl dispatch hl.dsp.cursor.move` for pointer layout coords, `ydotool click`, `ydotool type -f -` for text, `ydotool key` evdev keycodes for keys/shortcuts (wtype proved unreliable in an XWayland test and is no longer required), optional drag/scroll/open-app; coordinates converted from screenshot pixels to layout coords using monitor scale.
- **Model client** (`src/opencode.ts`): auth from `OPENCODE_API_KEY` or active OpenCode export token; non-streaming chat-completions with image data URLs and function tools; abortable via AbortSignal; errors surfaced.
- **Agent & tools** (`src/tools.ts`, `src/agent.ts`): sequential tool call execution, fresh screenshot after actions, keep latest screenshot only in message history, max 20 steps, stop/interrupt priority, final `finish` message.
- **HUD** (`hud/`): standalone Quickshell config (`qs -p hud/`), `PanelWindow` layer-shell overlay redesigned to match OpenAI Skydive's public look: glossy cyan-blue scalloped orb (`hud/skydive-orb.svg`) with dark play cursor over a translucent light-cyan glass pill, dark navy Inter text, black circular stop button, subtle breathing animation; fixed Skydive palette; plain-text only; Stop button calls `opendive stop`; click-through annotation layer renders blue-glass model annotations when present.
- **Packaging** (`systemd/`, `scripts/`, README): systemd user units, wrapper `bin/opendive`, Hyprland `o.bind` snippet (documented, not silently overwritten), MIT license.

## Safety and privacy

- Stop/abort command and HUD button immediately cancel HTTP requests and pending actions; phase resets to idle.
- Max step limit and per-call timeout; no shell tool in MVP.
- Screenshots/transcripts live only in memory/temp; never written to history. Screenshots are sent to OpenCode's cloud inference API — documented in README.
- Secrets are never logged; auth errors tell the user to set `OPENCODE_API_KEY` or re-run `opencode auth login`.
- Prompt injection from on-screen content is a documented risk; model cannot run shell in MVP and stop is always available.
