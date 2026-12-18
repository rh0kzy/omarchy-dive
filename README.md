# Omarchy Dive

Open-source, real-time voice computer-use assistant made **exclusively for [Omarchy](https://omarchy.org/)** (Arch Linux + Hyprland/Wayland + Quickshell).

Speak through **Hex dictation**, let your AI provider (OpenCode Go by default, or your own OpenAI-compatible / Anthropic / Omarchy-stored provider) look at screenshots of your desktop, and watch it move the mouse, click, type, annotate the screen, and carry out the whole task end-to-end with full access (no per-action permission prompts). Stop is always available.

> Omarchy Dive was formerly OpenDive. It ships as a third-party Omarchy shell plugin (`rh0kzy.dive`) plus a Bun daemon/CLI; the first-party `omarchy.dive` id and `omarchy dive` command are only used if the Omarchy maintainers accept it upstream (see `docs/upstream-pitch.md`).

## How it works

- **Daemon + CLI** (`omarchy-dive`, Bun/TypeScript, zero runtime npm dependencies): a state machine `idle -> listening -> working -> idle/error` owns the Unix control socket and atomic `state.json`, captures screenshots with `grim`, calls the configured AI provider, and executes tools with `hyprctl` + `ydotool`.
- **HUD as an Omarchy shell plugin** (`manifest.json` + `plugin/Dive.qml`, id `rh0kzy.dive`): renders inside the long-lived `omarchy-shell` process using Omarchy `OverlayWindow`, theme tokens (`Commons.Color`, `Style`), translations (`plugin/i18n/en.json`), and `ShellIpc` target `dive`. Shows the transparent pixel-block Dive mark (green D colored from the Omarchy theme `green` token), status pill, Stop button, click-through annotations (and optional Allow/Deny buttons only if the opt-in safety gate is enabled). There is no separate Quickshell HUD process.
- **Voice**: starts/stops Hex through its CLI (`hex dictation start` / `hex dictation stop --print`). Hex transcribes locally; nothing is pasted into the focused app. While listening, a `parec` watcher measures microphone RMS: after speech is detected and the mic stays quiet for `voice.silenceMs` (default 1400 ms), Omarchy Dive stops dictation and transcribes automatically. Pressing Super+Alt+Space again still stops immediately; Stop cancels/discards.
- **AI providers**: presets for OpenCode Go (`opencode`, default), `openai`, `anthropic` (native Messages API), `google`, `openrouter`, `deepseek`, `fireworks`, `minimax`, `synthetic`, `zai`, `mistral`, `xai`, `groq`, `ollama`, and generic `openai-compatible`. Keys are discovered from env vars, the Omarchy Voice keyring (`secret-tool lookup service omarchy-voice provider <name>`), `~/.config/omarchy/agents/<provider>.json`, `opencode auth export` integrations, or `config.apiKeyEnv`. See [Providers](#providers).
- **Tools**: click, move_mouse, type_text, press_key, scroll, drag, open_app, annotate (circle/arrow/text), clear_annotations, wait, finish (request_approval is exposed only when the opt-in safety gate is enabled). Max 30 steps per task; every action is followed by a fresh screenshot. `type_text` pastes through the Wayland clipboard (`wl-copy` + Ctrl+V, Ctrl+Shift+V in terminals) so characters like `@` work on any keyboard layout; the previous text clipboard is restored afterwards.
- **Full access & privacy**: by default there is no Allow/Deny prompt or approval tool — the agent is told it has full permission and must execute every step of your request autonomously (send, delete, pay, submit, enter credentials, etc.). Stop (Super+Alt+X / HUD Stop / `omarchy-dive stop`) always cancels. The old two-layer safety gate remains available only as an opt-in via `"safety": { "requireConfirmation": true }`. Optional `capture.mode: "window"` sends only the focused window; `capture.monitor` pins a Hyprland monitor.

## Requirements

- **Omarchy 4.6+** with the shell plugin system (`/usr/share/omarchy`, `omarchy` CLI, running `omarchy-shell`). Omarchy Dive refuses non-Omarchy systems in its installer and doctor.
- Hyprland/Wayland session, `bun` 1.4.4 (Arch package `bun` in `extra` or mise), `grim`, `ydotool` 1.0.4, `wl-clipboard` (`wl-copy`/`wl-paste`), `parec` (PulseAudio/PipeWire tools, for voice silence auto-stop), `hyprctl`.
- Hex 3.8.1 running with permissions ready, configured as Omarchy's dictation backend (`omarchy default dictation` should be `hex`; check with `omarchy-dive doctor`).
- User in the `input` group (for `/dev/uinput`) and `ydotool.service` enabled.
- `opencode` CLI + an OpenCode account (`opencode auth login`) **or** another provider key/source (see Providers).

## Install

```bash
git clone https://github.com/rh0kzy/omarchy-dive.git ~/Projects/omarchy-dive
cd ~/Projects/omarchy-dive
bash scripts/install.sh
omarchy-dive doctor
```

The installer (Omarchy-only):
- verifies `omarchy` is present, validates the plugin, and links `~/.local/bin/omarchy-dive`;
- migrates `~/.config/opendive/config.json` to `~/.config/omarchy/dive.json` if the new file does not exist, removes legacy `opendive` user units, and rewrites an OpenCode MCP command `["opendive", "mcp"]` to `["omarchy-dive", "mcp"]` (with a timestamped backup; honors `XDG_CONFIG_HOME`);
- installs the plugin into `~/.config/omarchy/plugins/rh0kzy.dive/`, runs `omarchy-shell shell rescanPlugins`, and enables it with `omarchy plugin enable rh0kzy.dive` (if the HUD does not appear, run `omarchy restart shell`);
- enables the user `ydotool.service` and installs/starts the user unit `omarchy-dive.service` (daemon);
- installs an `omarchy-dive.desktop` launcher + theme-following pixel-block D icon (transparent background, Omarchy icon template overlay in `~/.config/omarchy/icons/` drawn in the theme's `green`) and pins `omarchy-dive` to the Omarchy dock (`omarchy-dock pin omarchy-dive`); clicking the dock icon runs `omarchy-dive listen`;
- does **not** edit your Hyprland config; add the snippet from `scripts/hypr-bindings.lua` to `~/.config/hypr/bindings.lua`:

```lua
o.bind("SUPER + ALT + SPACE", "Omarchy Dive listen", "omarchy-dive listen")
o.bind("SUPER + ALT + X", "Omarchy Dive stop", "omarchy-dive stop")
```

Then reload Hyprland (`hyprctl reload`) and check `hyprctl configerrors`.

To install only the HUD plugin from git into Omarchy's plugin folder (the daemon/CLI still need installing):

```bash
omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable
```

## Usage

1. Press **Super+Alt+Space** (or run `omarchy-dive listen`) -> HUD shows *Listening* via Hex.
2. Speak your request. After at least ~150 ms of speech, Omarchy Dive auto-stops once the mic stays quiet for ~1.4 s and transcribes without pasting. You can still press **Super+Alt+Space** again (or run `omarchy-dive listen`) to stop immediately; **Super+Alt+X** / Stop cancels and discards the recording.
3. The task runs immediately with full access — there is no Allow/Deny prompt. (If you explicitly opt into `safety.requireConfirmation: true`, risky tasks pause on `Allow?` for `omarchy-dive confirm` / `omarchy-dive deny` or the HUD buttons.)
4. Watch Omarchy Dive work; the HUD shows the current action and annotations. Press **Super+Alt+X** / `omarchy-dive stop` (or the Stop button) to abort immediately.
5. Typed fallback: `omarchy-dive ask "open the calculator"`; state: `omarchy-dive status --json`; health: `omarchy-dive doctor`.
6. Plugin IPC: `omarchy-shell -q dive refresh|close|update '<json>'`.

## Providers

Default provider is `opencode` (OpenCode Go, `deepseek-v4.1-flash` = "DeepSeek V4.1 Flash 1214"). Switch with:

```bash
omarchy-dive provider list          # every preset + credential source availability
omarchy-dive provider list --json
omarchy-dive provider use anthropic claude-sonnet-4-5
omarchy-dive provider use openrouter "anthropic/claude-sonnet-4.5"
omarchy-dive provider test          # checks credentials and GET /models without inference
```

`provider use` writes the config atomically and the running daemon reloads it at the next task, so no restart is needed.

Credential lookup order for a configured provider:

1. Explicit `apiKeyEnv` variable from `config` (if non-empty).
2. The provider's standard environment variables (e.g. `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` / `GOOGLE_API_KEY`, `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `FIREWORKS_API_KEY`, `MINIMAX_API_KEY`, `SYNTHETIC_API_KEY`, `ZAI_API_KEY` / `ZHIPU_API_KEY`, `MISTRAL_API_KEY`, `XAI_API_KEY`, `GROQ_API_KEY`, `OLLAMA_API_KEY`).
3. Omarchy Voice keyring: `secret-tool lookup service omarchy-voice provider <provider>` (OpenRouter, OpenAI, Anthropic, Google — keys stored by `omarchy voice brain key <provider>`).
4. `~/.config/omarchy/agents/<provider>.json` field `apiKey` (e.g. OpenRouter, Z.ai, Ollama).
5. `opencode auth export` integration matching the provider id (and OpenCode account for `opencode`), skipping expired entries.

The model must support **vision (image input) and tool calling**. Anthropic uses the native Messages API (`/v1/messages`); all other presets use OpenAI-compatible `/chat/completions` (Google via its OpenAI-compatible endpoint `.../v1beta/openai`). `ollama` and `openai-compatible` with `apiKeyEnv: ""` work without a key.

## Configuration

Config file: `~/.config/omarchy/dive.json` (override path with `OMARCHY_DIVE_CONFIG`; runtime dir `$XDG_RUNTIME_DIR/omarchy-dive`, override with `OMARCHY_DIVE_RUNTIME_DIR`). Defaults shown:

```json
{
  "provider": "opencode",
  "model": "deepseek-v4.1-flash",
  "apiBaseUrl": "https://opencode.ai/inference/go/openai/v1",
  "apiKeyEnv": "OPENCODE_API_KEY",
  "reasoningEffort": "low",
  "maxSteps": 30,
  "capture": { "format": "jpeg", "quality": 80, "mode": "monitor" },
  "safety": { "requireConfirmation": false },
  "voice": {
    "autoStopOnSilence": true,
    "silenceMs": 1400,
    "speechRmsThreshold": 700,
    "silenceRmsThreshold": 450
  }
}
```

`reasoningEffort` (`low`/`high`/`max`) and the `x-opencode-session` header are only sent for `opencode`. Provider switch via `omarchy-dive provider use <provider> [model]` resets `apiBaseUrl`/`apiKeyEnv` to that provider's defaults while preserving other keys.

Example local OpenAI-compatible server:

```json
{
  "provider": "openai-compatible",
  "apiBaseUrl": "http://127.0.0.1:1234/v1",
  "model": "local-vlm",
  "apiKeyEnv": ""
}
```

Use `"capture": { "monitor": "HDMI-A-1" }` to pin a monitor; `"capture": { "mode": "window" }` captures only the focused window. `safety.requireConfirmation` defaults to `false` (full access, no approval prompts); set it to `true` to opt into the task keyword gate and `request_approval` tool. `safety.riskyKeywords` replaces the default keyword list when that gate is enabled. Raise `speechRmsThreshold` / `silenceRmsThreshold` for a noisier room; set `voice.autoStopOnSilence`: false to require an explicit stop every time.

## MCP server (OpenCode)

`omarchy-dive mcp` runs a local MCP server on stdio so an MCP client can drive the desktop through Omarchy Dive's computer-use core. Tools: `screenshot`, `click`, `move_mouse`, `type_text`, `press_key`, `scroll`, `drag`, `open_app`, `wait`. Coordinates are pixels of the last screenshot, so call `screenshot` first and again after actions.

Wire it into OpenCode (`~/.config/opencode/opencode.jsonc`):

```jsonc
"mcp": {
  "servers": {
    "omarchy-dive": { "type": "local", "command": ["omarchy-dive", "mcp"] }
  }
}
```

These tools control your mouse and keyboard: only connect trusted MCP clients, and keep an eye on what the agent does.

## Privacy & safety

- Your voice is transcribed locally by Hex; the transcript is passed to Omarchy Dive.
- **Screenshots of your monitor (or, with `capture.mode: "window"`, only the focused window) are sent to the configured model provider.** With the default OpenCode provider that is cloud; use `ollama` or a local `openai-compatible` endpoint to keep screen data local. Do not use it with sensitive content visible on screen unless you accept that. Screenshots are kept in memory/temp files only and deleted after encoding; they are not written to history.
- **Full access by default**: the task-level keyword gate and the model `request_approval` tool are off, and the agent is instructed to complete everything you asked without asking permission. This is like handing the model your mouse/keyboard — keep using Stop if a task goes wrong. An optional opt-in safety gate (`safety.requireConfirmation: true`) restores keyword filtering and Allow/Deny; it is policy-level, not a kernel sandbox.
- Omarchy Dive has full mouse/keyboard control and can launch applications (`open_app` tool) on your real desktop; there is **no sandbox** and no shell tool, but launched applications can do anything you can. Prompt-injection from on-screen content is a real risk.
- Stop immediately with Super+Alt+X, `omarchy-dive stop`, or the HUD Stop button. Max 30 steps per task. The HUD also closes and stops the task when the session locks.
- Credentials are never written to logs or state; provider keys are read from environment variables, Omarchy Voice keyring, Omarchy agent config files, OpenCode auth export, or the configured env var at runtime. `secret-tool` receives only the fixed lookup keys as arguments.

## Limitations

- Omarchy only: Arch Linux + Hyprland/Wayland + Quickshell (`omarchy-shell` 4.6+); no X11, other distros, or other desktop environments.
- Dictation transcript extraction uses **Hex** (`hex dictation stop --print`); Omarchy's `superwhisper`/`voxtype` backends paste text themselves and are not usable as the transcript source. Doctor warns if `omarchy default dictation` is not `hex`.
- Capture targets one monitor at a time (focused by default, or `capture.monitor`); mixed-DPI multi-monitor layouts are not comprehensively tested. Optional window-only capture covers the focused window.
- Non-streaming chat-completions calls + one screenshot per step (not true video streaming like OpenAI Skydive).
- Voice auto-stop uses a `parec` RMS threshold tuned on the local USB mic; a human end-to-end speech smoke test and tuning on other microphones are still useful.
- HUD is an Omarchy shell `panel` plugin (`keepLoaded: true`) driven by state file + `omarchy-shell -q dive refresh`; the plugin UI currently ships English strings only (`plugin/i18n/en.json`, Omarchy fallback handles other 49 locales in English).
- No permission gate by default (full access); the optional opt-in confirmation is policy-level/model-mediated, not a kernel sandbox. Stop remains the emergency cancel.
- Third-party plugin id `rh0kzy.dive`: upstream first-party `omarchy.dive` / `omarchy dive` packaging is pending maintainer acceptance.

## Development

```bash
bun test            # unit tests (108+ tests, all offline)
bun run src/cli.ts doctor
bun run src/cli.ts daemon   # foreground daemon for debugging
omarchy plugin validate .   # validate manifest + plugin layout
omarchy plugin list --json  # check rh0kzy.dive enabled
```

See `docs/omarchy-guide.md` (how Omarchy works, skills, plugin system, capabilities/limits), `docs/superpowers/specs/2026-12-18-omarchy-dive-design.md`, `docs/superpowers/plans/2026-12-18-omarchy-dive.md`, `docs/e2e.md`, and `docs/upstream-pitch.md`.

MIT License.
