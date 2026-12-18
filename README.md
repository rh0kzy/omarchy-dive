# OpenDive

Open-source, real-time voice computer-use assistant for **Omarchy** (Hyprland/Wayland), inspired by OpenAI Skydive.

Speak to your computer through **Hex dictation**, let **DeepSeek V4.1 Flash 1214** (via the OpenCode Go API) look at screenshots of your desktop, and watch it move the mouse, click, type, and annotate the screen while you stay in control.

## How it works

- **Daemon** (Bun/TypeScript, zero runtime deps): state machine `idle -> listening -> working -> idle/error`, owns the Unix control socket and atomic `state.json`, captures screenshots with `grim`, calls the model through the OpenCode Go OpenAI-compatible API, and executes tools with `hyprctl` + `ydotool`.
- **Voice**: starts/stops Hex through its CLI (`hex dictation start` / `hex dictation stop --print`). Hex transcribes locally; nothing is pasted into the focused app. While listening, a `parec` watcher measures microphone RMS: once speech is detected and then stays quiet for `voice.silenceMs` (default 1400 ms), OpenDive stops dictation and transcribes automatically. Pressing Super+Alt+Space again still stops immediately; Stop cancels/discards.
- **Model**: configurable provider. Default is `deepseek-v4.1-flash` ("DeepSeek V4.1 Flash 1214") at `https://opencode.ai/inference/go/openai/v1/chat/completions`, using a stored OpenCode account (`opencode auth export`) or `OPENCODE_API_KEY` (requires the `x-opencode-session` header). Also supports `openai-compatible` endpoints (OpenAI, local servers) and `ollama` (see Configuration).
- **Tools**: click, move_mouse, type_text, press_key, scroll, drag, open_app, annotate (circle/arrow/text), clear_annotations, wait, request_approval, finish. Max 30 steps per task; every action is followed by a fresh screenshot. `type_text` pastes through the Wayland clipboard (`wl-copy` + Ctrl+V, Ctrl+Shift+V in terminals) so characters like `@` work on any keyboard layout (e.g. Spanish es,ara); the previous text clipboard is restored afterwards.
- **Safety & privacy**: risky tasks (send, email, delete, pay, password, credentials, etc.) pause in `confirming` until `opendive confirm` / `opendive deny` (or HUD Allow/Deny). The agent is instructed to call `request_approval` before sending, deleting, paying, submitting or entering credentials. Optional `capture.mode: "window"` sends only the focused window; `capture.monitor` pins a specific Hyprland monitor.
- **HUD** (standalone Quickshell config in `hud/`): recreates OpenAI Skydive's public interface design — a glossy cyan-blue scalloped cloud orb with a dark play cursor floating top-center above a translucent light-cyan glass status pill (`Listening`, tool/action labels, errors, final messages) with a black circular stop button. Inter DemiBold text, subtle breathing motion while active, fixed Skydive palette (independent of the desktop theme), and a click-through blue-glass annotation layer.

## Requirements

- Omarchy / Hyprland Wayland session (tested: Omarchy 4.6.0, Hyprland 0.57.2, single eDP-1 monitor 1920x1080 @ 1.25 scale)
- `bun` (tested 1.4.4), `quickshell` 0.3.2 (`qs`), `grim`, `ydotool` 1.0.4, `wl-clipboard` (`wl-copy`/`wl-paste`), `parec` (PulseAudio/PipeWire tools, for voice silence auto-stop), `hyprctl`, `opencode` CLI with an OpenCode Go account (or an API key)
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
- installs an OpenDive desktop launcher + orb icon (`~/.local/share/applications/opendive.desktop`, `~/.local/share/icons/hicolor/scalable/apps/opendive.svg`) and pins `opendive` to the Omarchy dock via `omarchy-dock pin opendive`; clicking the dock icon runs `opendive listen`
- does **not** edit your Hyprland config; add the snippet from `scripts/hypr-bindings.lua` to `~/.config/hypr/bindings.lua`:

```lua
o.bind("SUPER + ALT + SPACE", "OpenDive listen", "opendive listen")
o.bind("SUPER + ALT + X", "OpenDive stop", "opendive stop")
```

Then reload Hyprland (`hyprctl reload`) and check `hyprctl configerrors`.

## Usage

1. Press **Super+Alt+Space** (or run `opendive listen`) -> HUD shows *Listening* via Hex.
2. Speak your request. After at least ~150 ms of speech, OpenDive auto-stops once the mic stays quiet for ~1.4 s and transcribes without pasting. You can still press **Super+Alt+Space** again (or `opendive listen`) to stop immediately; **Super+Alt+X** / Stop cancels and discards the recording.
3. If the request looks risky (send/email/delete/pay/password/credentials...), the HUD switches to `Allow?` and waits. Approve with the HUD **Allow** button or `opendive confirm [id]`; reject with **Deny** / `opendive deny [id]`. Mid-task approval requests from `request_approval` use the same prompt.
4. Watch OpenDive work; the HUD shows the current action and annotations. Press **Super+Alt+X** / `opendive stop` (or the Stop button) to abort immediately.
5. Typed fallback: `opendive ask "open the calculator"`; state: `opendive status --json`; health: `opendive doctor`.

## MCP server (OpenCode)

`opendive mcp` runs a local MCP server on stdio so an MCP client can drive the desktop through OpenDive's computer-use core. Tools: `screenshot`, `click`, `move_mouse`, `type_text`, `press_key`, `scroll`, `drag`, `open_app`, `wait`. Coordinates are pixels of the last screenshot, so call `screenshot` first and again after actions.

Wire it into OpenCode (`~/.config/opencode/opencode.jsonc`):

```jsonc
"mcp": {
  "servers": {
    "opendive": { "type": "local", "command": ["opendive", "mcp"] }
  }
}
```

These tools control your mouse and keyboard: only connect trusted MCP clients, and keep an eye on what the agent does.

## Configuration

Optional `~/.config/opendive/config.json` (defaults shown in `src/config.ts`):

```json
{
  "provider": "opencode",
  "model": "deepseek-v4.1-flash",
  "apiBaseUrl": "https://opencode.ai/inference/go/openai/v1",
  "apiKeyEnv": "OPENCODE_API_KEY",
  "maxSteps": 30,
  "capture": { "format": "jpeg", "quality": 80, "mode": "monitor" },
  "safety": { "requireConfirmation": true },
  "voice": {
    "autoStopOnSilence": true,
    "silenceMs": 1400,
    "speechRmsThreshold": 700,
    "silenceRmsThreshold": 450
  }
}
```

Provider examples:

```json
// OpenAI-compatible server (OpenAI, LM Studio, vLLM, ...)
{
  "provider": "openai-compatible",
  "apiBaseUrl": "http://127.0.0.1:1234/v1",
  "model": "local-vlm",
  "apiKeyEnv": "LOCAL_KEY"
}
```

```json
// Ollama (default base URL http://127.0.0.1:11434/v1, no API key)
{ "provider": "ollama", "model": "qwen2.5vl:7b" }
```

Set `apiKeyEnv` to `""` for an unauthenticated OpenAI-compatible local server. Pin a monitor with `"capture": { "monitor": "HDMI-A-1" }`; capture only the focused window with `"capture": { "mode": "window" }`. Custom confirmation keywords: `"safety": { "riskyKeywords": ["send", "delete"] }` (set `requireConfirmation`: false to disable the task gate). Voice auto-stop adapts its noise floor from ambient frames; raise `speechRmsThreshold` / `silenceRmsThreshold` for a noisier room, increase `silenceMs` if it cuts you off during pauses, or set `autoStopOnSilence`: false to require an explicit stop every time.

## Privacy & safety

- Your voice is transcribed locally by Hex; the transcript is passed to OpenDive.
- **Screenshots of your monitor (or, with `capture.mode: "window"`, only the focused window) are sent to the configured model provider.** With the default OpenCode provider that is cloud; use `ollama` or a local `openai-compatible` endpoint to keep screen data local. Do not use it with sensitive content visible on screen unless you accept that. Screenshots are kept in memory/temp files only and deleted after encoding; they are not written to history.
- **Two-layer confirmation gate**: risky transcripts (keyword-based, default list covers English/French/Spanish send/delete/pay/password/credentials terms) pause before any action; and the system prompt requires the model to call `request_approval` before sending, deleting, paying, submitting or entering credentials. The action-approval layer is model-mediated, not a kernel-level sandbox — a prompt-injected model could still try to bypass it, so keep using Stop.
- OpenDive has full mouse/keyboard control and can launch applications (`open_app` tool) on your real desktop; there is **no sandbox** and no shell tool, but launched applications can do anything you can. Prompt-injection from on-screen content is a real risk.
- Stop immediately with Super+Alt+X, `opendive stop`, or the HUD Stop button. Max 30 steps per task.
- Credentials are never written to logs; provider keys are read from the environment at runtime or the local OpenCode account store.

## Limitations (MVP)

- Capture targets one monitor at a time (focused by default, or `capture.monitor`); mixed-DPI multi-monitor layouts are not comprehensively tested. Optional window-only capture covers the focused window.
- Non-streaming chat-completions calls + one screenshot per step (not true video streaming like Skydive)
- Voice auto-stop uses a `parec` RMS threshold tuned on the local USB mic; a human end-to-end speech smoke test and tuning on other microphones are still useful
- HUD is a standalone Quickshell config, not an embedded Omarchy shell plugin
- Action-level confirmation is model-mediated (`request_approval`) plus task-level keyword detection; it is not a hard permission sandbox
- No CI release artifacts yet; CI runs unit tests only

## Development

```bash
bun test            # unit tests (config, state, screen, actuator, hex, opencode, tools, agent, daemon)
bun run src/cli.ts doctor
bun run src/cli.ts daemon   # foreground daemon for debugging
timeout 6 qs -p hud         # HUD standalone
```

See `docs/superpowers/specs/2026-12-16-opendive-design.md`, `docs/superpowers/plans/2026-12-16-opendive-daemon-quickshell-hud.md`, and `docs/spikes.md`.

MIT License.
