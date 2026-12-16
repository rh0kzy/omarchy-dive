# OpenDive

Open-source, real-time voice computer-use assistant for **Omarchy** (Hyprland/Wayland), inspired by OpenAI Skydive.

Speak to your computer through **Hex dictation**, let **DeepSeek V4.1 Flash 1214** (via the OpenCode Go API) look at screenshots of your desktop, and watch it move the mouse, click, type, and annotate the screen while you stay in control.

## How it works

- **Daemon** (Bun/TypeScript, zero runtime deps): state machine `idle -> listening -> working -> idle/error`, owns the Unix control socket and atomic `state.json`, captures screenshots with `grim`, calls the model through the OpenCode Go OpenAI-compatible API, and executes tools with `hyprctl` + `ydotool`.
- **Voice**: starts/stops Hex through its CLI (`hex dictation start` / `hex dictation stop --print`). Hex transcribes locally; nothing is pasted into the focused app.
- **Model**: `deepseek-v4.1-flash` ("DeepSeek V4.1 Flash 1214") at `https://opencode.ai/inference/go/openai/v1/chat/completions`, using a stored OpenCode account (`opencode auth export`) or `OPENCODE_API_KEY`. Requires the `x-opencode-session` header.
- **Tools**: click, move_mouse, type_text, press_key, scroll, drag, open_app, annotate (circle/arrow/text), clear_annotations, wait, finish. Max 30 steps per task; every action is followed by a fresh screenshot. `type_text` pastes through the Wayland clipboard (`wl-copy` + Ctrl+V, Ctrl+Shift+V in terminals) so characters like `@` work on any keyboard layout (e.g. Spanish es,ara); the previous text clipboard is restored afterwards.
- **HUD** (standalone Quickshell config in `hud/`): recreates OpenAI Skydive's public interface design — a glossy cyan-blue scalloped cloud orb with a dark play cursor floating top-center above a translucent light-cyan glass status pill (`Listening`, tool/action labels, errors, final messages) with a black circular stop button. Inter DemiBold text, subtle breathing motion while active, fixed Skydive palette (independent of the desktop theme), and a click-through blue-glass annotation layer.

## Requirements

- Omarchy / Hyprland Wayland session (tested: Omarchy 4.6.0, Hyprland 0.57.2, single eDP-1 monitor 1920x1080 @ 1.25 scale)
- `bun` (tested 1.4.4), `quickshell` 0.3.2 (`qs`), `grim`, `ydotool` 1.0.4, `wl-clipboard` (`wl-copy`/`wl-paste`), `hyprctl`, `opencode` CLI with an OpenCode Go account (or an API key)
- Hex 3.8.1 running and its permissions ready
- User in the `input` group (for `/dev/uinput`); `ydotool.service` enabled

## Install

```bash
git clone https://github.com/rh0kzy/OpenDive.git ~/Projects/OpenDive
cd ~/Projects/OpenDive
bash scripts/install.sh
opendive doctor
```

The installer:
- links `~/.local/bin/opendive` -> `bin/opendive` in this repo
- enables the user `ydotool.service` (needed for pointer buttons/typing)
- installs and starts user units `opendive.service` (daemon) and `opendive-hud.service` (Quickshell HUD)
- does **not** edit your Hyprland config; add the snippet from `scripts/hypr-bindings.lua` to `~/.config/hypr/bindings.lua`:

```lua
o.bind("SUPER + ALT + SPACE", "OpenDive listen", "opendive listen")
o.bind("SUPER + ALT + X", "OpenDive stop", "opendive stop")
```

Then reload Hyprland (`hyprctl reload`) and check `hyprctl configerrors`.

## Usage

1. Press **Super+Alt+Space** (or run `opendive listen`) -> HUD shows *Listening* via Hex.
2. Speak your request, then press **Super+Alt+Space** again (or `opendive listen`) to stop; Hex returns the transcript without pasting.
3. Watch OpenDive work; the HUD shows the current action and annotations. Press **Super+Alt+X** / `opendive stop` (or the Stop button) to abort immediately.
4. Typed fallback: `opendive ask "open the calculator"`; state: `opendive status --json`; health: `opendive doctor`.

## Privacy & safety

- Your voice is transcribed locally by Hex; the transcript is passed to OpenDive.
- **Screenshots of your entire monitor are sent to the OpenCode Go inference API** (cloud). Do not use it with sensitive content visible on screen unless you accept that. Screenshots are kept in memory/temp files only and deleted after encoding; they are not written to history.
- OpenDive has full mouse/keyboard control and can launch applications (`open_app` tool) on your real desktop; there is **no sandbox** and no shell tool, but launched applications can do anything you can. Prompt-injection from on-screen content is a real risk.
- Stop immediately with Super+Alt+X, `opendive stop`, or the HUD Stop button. Max 30 steps per task.
- Credentials are never written to logs; `OPENCODE_API_KEY` or the local OpenCode account store is read at runtime.

## Limitations (MVP)

- Single-monitor capture/mapping (built for the 1920x1080 eDP-1 at 1.25; multi-monitor is future work)
- Non-streaming chat-completions calls + one screenshot per step (not true video streaming like Skydive)
- Voice success path depends on Hex CLI `stop --print` and needs a human speech smoke test
- HUD is a standalone Quickshell config, not an embedded Omarchy shell plugin
- No local model; requires OpenCode Go API network access

## Development

```bash
bun test            # unit tests (config, state, screen, actuator, hex, opencode, tools, agent, daemon)
bun run src/cli.ts doctor
bun run src/cli.ts daemon   # foreground daemon for debugging
timeout 6 qs -p hud         # HUD standalone
```

See `docs/superpowers/specs/2026-12-16-opendive-design.md`, `docs/superpowers/plans/2026-12-16-opendive-daemon-quickshell-hud.md`, and `docs/spikes.md`.

MIT License.
