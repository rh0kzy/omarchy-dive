<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/omarchy-logo-dark.svg">
    <img src="docs/assets/omarchy-logo-light.svg" alt="Omarchy" height="38">
  </picture>
  <img src="docs/assets/omarchy-icon.png" alt="Omarchy icon" height="46">
</p>

<p align="center">
  <img src="docs/assets/omarchy-dive.svg" alt="Omarchy Dive — tall pixel D mark" width="88">
</p>

<h1 align="center">Omarchy Dive</h1>

<p align="center">
  <img src="preview.png" alt="Omarchy Dive preview — HUD listening, working, and final reply" width="720">
</p>

<p align="center">
  <strong>Voice-first, real-time computer-use assistant — built exclusively for Omarchy.</strong><br>
  Speak through Hex dictation. Watch the screen. Let your own AI provider move the mouse, click, type, annotate and finish the whole task.
</p>

<p align="center">
  <img alt="Omarchy 4.6+" src="https://img.shields.io/badge/Omarchy-4.6%2B-9ECE6A?style=flat-square">
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square">
  <img alt="Bun 1.4+" src="https://img.shields.io/badge/Bun-1.4%2B-black?style=flat-square">
  <img alt="CI" src="https://img.shields.io/github/actions/workflow/status/rh0kzy/omarchy-dive/ci.yml?branch=main&style=flat-square">
  <img alt="Tests 380 passing" src="https://img.shields.io/badge/tests-380%20passing-brightgreen?style=flat-square">
  <img alt="Plugin io.github.rh0kzy.omarchy-dive" src="https://img.shields.io/badge/plugin-io.github.rh0kzy.omarchy--dive-7d82d9?style=flat-square">
</p>

> **Status:** independent third-party Omarchy shell plugin (`io.github.rh0kzy.omarchy-dive`, `panel` + `service`) with a bundled Bun daemon/CLI. This repository is **omarchy-dive**; it is **not** an official Omarchy component. If accepted upstream it would become `omarchy.dive` / `omarchy dive` — see [`docs/upstream-pitch.md`](docs/upstream-pitch.md).

---

## Contents

- [Why Omarchy Dive](#why-omarchy-dive)
- [Features](#features)
- [Built exclusively for Omarchy](#built-exclusively-for-omarchy)
- [Architecture](#architecture)
- [Requirements](#requirements)
- [Install](#install)
- [Usage](#usage)
- [Removal](#removal)
- [Providers](#providers)
- [Configuration](#configuration)
- [MCP server](#mcp-server)
- [Full access, privacy & safety](#full-access-privacy--safety)
- [Limitations](#limitations)
- [Build & development](#build--development)
- [Project layout](#project-layout)
- [Logos & credits](#logos--credits)
- [Documentation](#documentation)

## Why Omarchy Dive

- **Voice-first by design:** one hotkey starts Hex dictation; 1.4 s of silence after you finish speaking automatically transcribes and launches the task. No paste, no extra click.
- **Sees your desktop, acts on it:** each step sends a `grim` screenshot to a vision model and executes its tool calls with Hyprland + `ydotool` + `wl-clipboard`; after actions it waits briefly for the screen to settle and tells the model when the UI is still changing.
- **Native fast path with fallback:** tries Omarchy's own accessibility controls (`omarchy agent computer`: read/press/fill controls by name) and agent browser (`omarchy agent browser`: open/read/press page controls) before pixel hunting; if accessibility or a browser tool is unavailable it returns explicit guidance and falls back to screenshots + coordinates.
- **Bring the AI you already use:** OpenCode Go works out of the box; OpenAI, Anthropic (native Messages API), Google, OpenRouter, DeepSeek, Fireworks, MiniMax, Synthetic, Z.ai, Mistral, xAI, Groq, Ollama and any OpenAI-compatible server are one `provider use` away — reusing keys already in env vars, the Omarchy Voice keyring, Omarchy agent files, or OpenCode auth.
- **Native Omarchy shell plugin HUD:** the redesigned tall pixel D (Omarchy wordmark grid, five-band accent shading and an animated diagonal sheen like Omarchy's splash/About branding and `ttfx` screensaver effects), status pill, Stop button and click-through annotations render inside `omarchy-shell` with live Omarchy theme colors and translations. No second Quickshell process.
- **Theme-following icon:** registered as an Omarchy icon template (accent gradient `{{ icon_main }}` → `{{ icon_main_end }}`, same as the Papercraft icon set), redrawn by `omarchy-theme-set-icons` on every theme switch.
- **Confirmation gate on by default:** risky task keywords pause for Allow/Deny, mid-task sensitive actions use `request_approval`, and `open_app` launches plus mutating native tools (`computer_press`, `browser_press`, `browser_open`) are gated in code — each asks Allow/Deny with its exact action rendered ASCII-only with `\uXXXX` escapes for non-ASCII, control and invisible formatting characters, and a denial cancels the task. Set `"safety": { "requireConfirmation": false }` to opt into full access (every step runs autonomously). Stop always cancels.
- **MCP server built in:** `omarchy-dive mcp` exposes screenshot + mouse/keyboard tools to OpenCode or any MCP client.
- **Zero runtime npm dependencies:** Bun + TypeScript, hand-rolled HTTP, JSON-RPC and config validation.

## Features

| Area | What you get |
|---|---|
| **Voice** | Push-to-talk on **Super+D** (hold to record, release to submit). Hex dictation (`hex dictation start` / `stop --print`), local transcription, `parec` RMS silence detector with adaptive noise floor, auto-stop after `voice.silenceMs` (default 1400 ms) only after speech was detected for toggle/dock listening. Voice barge-in: speaking while a task runs aborts it on the spot and starts listening for a new instruction (spoken stop phrases cancel). |
| **Quick write** | `omarchy-dive quick` dictates cleaned text at the cursor (Hex + VAD, no screenshots); `--rewrite` edits selected/copied text from a spoken instruction; `--raw` skips the cleanup model; works on Wayland/Hyprland. |
| **Branding** | Tall pixel D on Omarchy's 15-unit wordmark grid (11×16 cells, 3-unit strokes, stepped right corners), five-band accent shading from Omarchy's `Logo.qml`, animated diagonal sheen while active, and a `{{ icon_main }}` → `{{ icon_main_end }}` icon template for dock/app theming. |
| **Screen** | `grim` capture of the monitor containing the active window (falling back to the focused monitor, then the first monitor; a valid pinned `capture.monitor` wins, unknown names are ignored and fall through), optional `capture.mode: "window"` focused-window capture, settle-aware capture after actions (in-memory PPM `grim` motion probes share one locked capture target with the final JPEG, including locked window geometry, bounded wait, motion note to the model), screenshot pixel → Hyprland logical coordinate mapping for fractional scaling and negative/offset monitor origins. |
| **Tools** | `click` (optional `clicks: 2` double-click), `click_and_type` (click + type + optional Enter/Tab), `move_mouse`, `type_text`, `press_key`, `scroll`, `drag`, `open_app`, `annotate` (circle / arrow / text), `clear_annotations`, `wait` (100–2000 ms; only when the screen is still changing), `finish` (plus `request_approval` only when the safety gate is opted in). `open_app` always requires explicit user approval of the normalized command line before launching when confirmation is on, rendered ASCII-only with `\uXXXX` escapes for non-ASCII, control and invisible formatting characters; denial cancels the task (enforced in code, not model-mediated). Up to 30 steps per task. Browser rule: any browser/URL launch is forced to Google Chrome (`google-chrome-stable`); chromium, firefox, omarchy-browser and `xdg-open` URLs are redirected to Chrome. |
| **Native fast path (optional)** | `computer_controls`, `computer_read`, `computer_press` (`omarchy agent computer --foreground`, AT-SPI controls by name; needs `python-gobject` + `at-spi2-core`) and `browser_open`, `browser_controls`, `browser_read`, `browser_press` (`omarchy agent browser`, hidden Chromium with its own profile). Controlled by `nativeTools` (default `true`; `false` hides them). On failure they return actionable fallback guidance to screenshot + coordinate tools (or Chrome). Native computer tools respect `safety.blockedApps` and fail closed if the active window can't be verified. When confirmation is on, `computer_press`, `browser_press` and `browser_open` are gated in code: each asks the user to approve the exact control, text and modifiers, rendered ASCII-only with `\uXXXX` escapes; a denial cancels the task without running the command. Read-only tools never prompt. |
| **Input reliability** | Clipboard paste (`wl-copy` + Ctrl+V / Ctrl+Shift+V) for `type_text` so `@` and symbols work regardless of keyboard layout; original clipboard restored. |
| **HUD** | Omarchy shell `panel` plugin (`keepLoaded: true`): transparent theme-accent tall pixel D (five-band accent shading + animated diagonal sheen while active), status pill (Listening / Thinking / tool labels / errors / final messages), Stop button, click-through annotation layer; lock-screen probe cancels active tasks. |
| **Providers** | 15 presets; OpenAI-compatible + native Anthropic Messages adapters; credential discovery from config env, standard env vars, Omarchy Voice keyring, `~/.config/omarchy/agents/*.json`, and `opencode auth export`; `provider list/use/test` CLI; live config reload in the daemon. |
| **MCP** | `omarchy-dive mcp` stdio JSON-RPC server: `screenshot`, `click`, `move_mouse`, `type_text`, `press_key`, `scroll`, `drag`, `open_app`, `wait`. |
| **Safety/control** | Confirmation gate on by default (opt-out full access), with code-enforced approval for `open_app` and mutating native tools (`computer_press`, `browser_press`, `browser_open`); emergency Stop via Super+Alt+X, `omarchy-dive stop`, HUD Stop button; no shell tool; credentials never logged. |
| **Installation** | Self-contained Omarchy shell plugin (`panel` + `service`): `omarchy plugin add … --enable` installs the HUD and supervises the bundled daemon. Optional `scripts/install.sh` adds a global CLI symlink, icon theme overlay, desktop launcher and dock pin; `--migrate` migrates legacy `opendive` config/MCP paths. |

## Built exclusively for Omarchy

<p>
  <img src="docs/assets/omarchy-icon.png" alt="Omarchy icon" width="64" align="right">
</p>

Omarchy Dive does not try to be a generic Linux tool. It requires Omarchy 4.6+ and integrates with its actual systems:

- **Omarchy shell plugin system:** ships a root `manifest.json` (`schemaVersion: 1`, id `io.github.rh0kzy.omarchy-dive`, kinds `panel` + `service`, `keepLoaded: true`) with `plugin/Dive.qml` using Quickshell `OverlayWindow`, qualified `Commons.Color`/`Commons.Style`/`Commons.Translations` (`plugin/i18n/en.json`) and `ShellIpc` target `dive`, plus `plugin/Service.qml` which supervises the bundled daemon with a Quickshell `Process`.
- **Omarchy icon theming:** the optional installer copies `omarchy-dive.svg.tpl` (transparent background, `{{ icon_main }}` → `{{ icon_main_end }}` accent gradient) into `~/.config/omarchy/icons/{papercraft,arcade,original}/`; `omarchy-theme-set-icons` draws the dock/app icon with the same purple/accent gradient as the Papercraft icons and keeps it in sync on theme changes.
- **Omarchy voice/model ecosystem:** reads the Omarchy Voice keyring (`secret-tool lookup service omarchy-voice provider <name>`), Omarchy agent files, and OpenCode accounts; validates `omarchy default dictation` (Hex), `omarchy-shell` IPC, Omarchy ≥ 4.6, plugin state and daemon reachability in `doctor`.
- **Omarchy desktop conventions:** `omarchy plugin add/validate/enable/update/remove`, `omarchy restart shell`, `omarchy-dock pin`, Hyprland `o.bind(...)` Lua bindings, `grim`, `ydotool`, `wl-clipboard`.
- **Omarchy theme-aware HUD:** the tall pixel D derives its five accent shade bands from `Commons.Color.accent` live (purple `#7d82d9` in Ethereal), adds a travelling diagonal sheen while active (disabled with reduced motion), and recolors on theme change — matching the splash logo and shell icons.

**Logos:** the Omarchy wordmark and icon in [`docs/assets/`](docs/assets/) come from `/usr/share/omarchy/` and identify the target OS; the Omarchy Dive tall pixel D lives in [`plugin/assets/omarchy-dive.svg`](plugin/assets/omarchy-dive.svg). Omarchy name and marks belong to the Omarchy project; this is an independent third-party plugin, not yet endorsed upstream.

## Architecture

```mermaid
flowchart LR
    U["You<br/>Super+D hold / dock logo / typed ask"] --> D["omarchy-dive daemon<br/>Bun + TypeScript · state machine · control socket"]
    H["Hex dictation<br/>+ parec VAD silence watcher"] --> D
    D -->|grim screenshot| W["Hyprland / Wayland desktop"]
    D -->|chat completions + tool schemas| P["AI provider<br/>OpenCode Go · OpenAI-compatible · Anthropic"]
    P -->|tool calls| D
    D -->|hyprctl · ydotool · wl-clipboard| W
    D -->|atomic state.json + omarchy-shell IPC| HUD["io.github.rh0kzy.omarchy-dive HUD panel<br/>inside omarchy-shell"]
    S["plugin/Service.qml<br/>supervises daemon Process"] --> D
    D <-->|stdio| MCP["omarchy-dive mcp<br/>MCP server"]
    HUD -->|ShellIpc hold/release/stop/quick| D
```

State machine: `idle → listening → working → idle/error` (+ `confirming` only if the opt-in safety gate is enabled). The daemon accepts controls over `$XDG_RUNTIME_DIR/omarchy-dive/control.sock` (`listen`, `hold`, `release`, `stop`, `ask`, `status`, `confirm`, `deny`). `hold`/`release` implement push-to-talk: hold disables silence auto-stop until release, which stops Hex and submits the instruction.

| Component | Path | Role |
|---|---|---|
| Daemon + CLI | `bin/omarchy-dive`, `src/*.ts` | State machine, Hex voice, VAD, capture, agent loop, provider adapters, tools, doctor, provider CLI, MCP server |
| Omarchy shell plugin | `manifest.json`, `plugin/Dive.qml`, `plugin/Service.qml`, `plugin/i18n/en.json`, `plugin/assets/` | Theme-aware overlay HUD, status pill, Stop, annotations, `ShellIpc` controls, backend supervisor for the bundled daemon |
| Optional integration & installer | `scripts/install.sh`, `scripts/uninstall.sh`, `scripts/hypr-bindings.lua` | Plugin install via `omarchy plugin add`, desktop entry/icon/dock pin, legacy cleanup (migrations only with `--migrate`), Hyprland binding snippet |
| Docs | `README.md`, `docs/omarchy-guide.md`, `docs/e2e.md`, `docs/superpowers/`, `docs/upstream-pitch.md` | Omarchy field guide, design/plan, verification log, upstream pitch draft |

## Requirements

| Requirement | Notes |
|---|---|
| **Omarchy 4.6+** | `/usr/share/omarchy`, `omarchy` CLI, running `omarchy-shell` with plugin support. Verified on Omarchy 4.6.0. |
| **Hyprland / Wayland** | `hyprctl`, `grim`, `ydotool` (user in `input` group, `ydotool.service` enabled), `wl-clipboard` (`wl-copy`/`wl-paste`). |
| **Bun 1.4.4+** | `omarchy pkg add bun` (Arch package `bun` in `extra`); mise or another Bun in `PATH` also works. Required by the bundled daemon; no npm runtime dependencies. |
| **Hex** | Running with permissions ready; set as Omarchy dictation backend (`omarchy default dictation` → `hex`). |
| **parec** | PulseAudio/PipeWire tool for voice silence auto-stop (`pulseaudio-utils` or PipeWire pulse tools). |
| **AI provider** | `opencode` CLI + OpenCode account (`opencode auth login`) for the default OpenCode Go provider, **or** any supported provider key/source. |
| **Desktop accessibility (optional)** | `python-gobject` and `at-spi2-core` (`omarchy pkg add python-gobject at-spi2-core`) enable the `computer_*` tools; `browser_*` uses Omarchy's agent browser/Chromium. Without them the tools return the install hint + screenshot/coordinate fallback guidance. |

Check everything with `omarchy-dive doctor` after installing.

## Install

### Plugin install (recommended)

```bash
omarchy pkg add bun
omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable
omarchy restart shell
```

`omarchy plugin add` clones the repository into `~/.config/omarchy/plugins/io.github.rh0kzy.omarchy-dive/`, validates `manifest.json`, and enables it. It never runs an install hook or asks for sudo. The enabled plugin loads the HUD and `plugin/Service.qml` supervises the bundled daemon (`bin/omarchy-dive daemon`, single-instance via `$XDG_RUNTIME_DIR/omarchy-dive/daemon.lock`). Update it with:

```bash
omarchy plugin update io.github.rh0kzy.omarchy-dive
omarchy restart shell
```

Add the bindings to `~/.config/hypr/bindings.lua`, then reload:

```lua
-- SUPER + D replaces Omarchy's default "Agent dialogue" (omarchy-voice toggle)
-- with push-to-talk: hold it while speaking, release to submit.
hl.unbind("SUPER + D")
o.bind_hold("SUPER + D", "Omarchy Dive listen", "omarchy-shell -q dive hold", "Omarchy Dive submit", "omarchy-shell -q dive release")
o.bind("SUPER + ALT + X", "Omarchy Dive stop", "omarchy-shell -q dive stop")
o.bind("SUPER + ALT + W", "Omarchy Dive dictate", "omarchy-shell -q dive quick")
o.bind("SUPER + ALT + SHIFT + W", "Omarchy Dive rewrite", "omarchy-shell -q dive rewrite")
-- Keep the Dive HUD/annotations visible to you but out of screenshots.
hl.layer_rule({ match = { namespace = "^(omarchy-dive-hud|omarchy-dive-annotations)$" }, no_screen_share = true })
```

```bash
hyprctl reload && hyprctl configerrors
```

Without the optional installer below, run the bundled CLI directly: `~/.config/omarchy/plugins/io.github.rh0kzy.omarchy-dive/bin/omarchy-dive doctor`.

### Optional desktop integration (global CLI, icon, launcher, dock)

```bash
git clone https://github.com/rh0kzy/omarchy-dive.git ~/Projects/omarchy-dive
cd ~/Projects/omarchy-dive
bash scripts/install.sh
omarchy-dive doctor
```

`scripts/install.sh` (accepts `--yes` and `--migrate`; refuses non-Omarchy systems) does **not** copy plugin files or run a systemd daemon:

1. Installs/enables the plugin via `omarchy plugin add <origin-url> --enable --yes` when missing.
2. Removes legacy `opendive`/`omarchy-dive-voice` units, old `omarchy-dive.service`, legacy CLI links and the old plugin folder.
3. Links `~/.local/bin/omarchy-dive` (to the installed plugin checkout when present) and removes legacy `opendive` links.
4. Installs `omarchy-dive.desktop`, theme-following icon template overlays, and pins `omarchy-dive` to the dock (`omarchy-dock pin omarchy-dive`); enables `ydotool.service`.
5. Prints the Hyprland bindings snippet; it never edits your Hyprland config.
6. Only with `--migrate`: copies `~/.config/opendive/config.json` → `~/.config/omarchy/dive.json` when absent and rewrites OpenCode MCP command `["opendive", "mcp"]` → `["omarchy-dive", "mcp"]` with a timestamped backup. Without `--migrate` your config files are left untouched.

> If the HUD does not appear after installing, run `omarchy restart shell` (briefly reloads bar/panels). The daemon is started by the plugin service; check it with `omarchy-dive status --json` (or the plugin-local CLI).

## Usage

| Action | How |
|---|---|
| **Start listening (push-to-talk)** | Hold **Super+D** while you speak (`omarchy-shell -q dive hold`, or `omarchy-dive hold` with the CLI). Click the dock/launcher icon or run `omarchy-dive listen` to toggle listening with silence auto-stop. |
| **Stop speaking → run task** | Release **Super+D** (`omarchy-shell -q dive release`): Hex stops and Omarchy Dive runs your instruction immediately, even if you paused mid-sentence while holding. In toggle mode, pause ~1.4 s after speech or toggle again to submit. |
| **Cancel / discard** | Press **Super+Alt+X** (`omarchy-shell -q dive stop`), click the HUD Stop button, or run `omarchy-dive stop`. |
| **Interrupt by voice (barge-in)** | Start speaking while the HUD shows a task running: the task aborts on the spot and the HUD switches to Listening; pause to submit the new instruction, or say **stop** / **cancel** / **never mind** to cancel. Requires `voice.bargeIn: true` (default) and `voice.autoStopOnSilence: true`. |
| **Dictate anywhere** | `omarchy-dive quick` (or **Super+Alt+W**): speak, pause, and cleaned text is pasted at the cursor. `--raw` pastes the raw transcript without calling a model. |
| **Rewrite selection** | Select or copy text, then `omarchy-dive quick --rewrite` (**Super+Alt+Shift+W**), speak how to change it (e.g. "make it shorter"), and the rewritten plain text is pasted in its place. |
| **Audit history** | `omarchy-dive history [--limit N] [--json]` prints recent tool calls from the local redacted audit log (`$XDG_STATE_HOME/omarchy-dive/audit.jsonl`: tool name + coordinates/counts, never typed text or messages). |
| **Typed request** | `omarchy-dive ask "open the calculator"` — runs the same agent loop without voice. |
| **Status / health** | `omarchy-dive status --json` · `omarchy-dive doctor` (each failing check prints an exact executable `fix:` command sequence, no prose; `--json` includes `fix`) · `omarchy-dive setup [--yes] [--no-install]` |
| **Setup wizard** | `omarchy-dive setup` runs the doctor checks, prints the data-flow/privacy notice (provider endpoint, local vs cloud, what is sent), runs `provider test` and the doctor summary. When the plugin is missing/disabled it offers to run `scripts/install.sh --yes` (installs the plugin via `omarchy plugin add` and prints the bindings snippet) after confirmation; use `--yes` to accept non-interactively or `--no-install` to only diagnose. The installer never edits your Hyprland config; if the plugin is healthy but bindings are missing, rerun `bash scripts/install.sh`. |
| **Settings** | `omarchy-dive settings` (interactive on a TTY) · `settings list [--json]` · `settings get <key>` · `settings set <key> <value>`. Keys: `provider`, `model`, `capture.mode`, `capture.monitor`, `safety.requireConfirmation`, `voice.autoStopOnSilence`, `voice.bargeIn`, `voice.silenceMs`, `voice.speakReplies`, `voice.language`, `nativeTools`. Writes atomically with mode 0600, preserving unknown config fields; the daemon reloads on the next task. The HUD gear button (or `omarchy-shell -q dive settings`) opens a compact settings popup. |
| **Local TTS** | `voice.speakReplies`: `"off"` (default), `"final"` (speaks final replies and errors), or `"all"` (also short state cues); `voice.language` sets the local `espeak-ng` voice language (optional dependency; missing `espeak-ng` is silently ignored). Stop/barge-in kills speech immediately. HUD labels follow Omarchy's i18n catalogs (`plugin/i18n/`), not `voice.language`. |
| **Usage** | `omarchy-dive usage [--json] [--reset]` shows local totals (requests/tasks, prompt/completion/total tokens, estimated cost when the provider reports it, last task timing/model/provider) from `$XDG_STATE_HOME/omarchy-dive/usage.json` (mode 0600). No telemetry or network calls. |
| **Provider management** | `omarchy-dive provider list [--json]` · `provider use <provider> [model]` · `provider test` |
| **HUD IPC** | `omarchy-shell -q dive hold` / `release` / `listen` / `stop` / `quick` / `rewrite` / `refresh` / `close` / `settings` / `update '<json>'` |
| **Confirmation gate** | On by default: risky task keywords pause for Allow/Deny, mid-task sensitive actions call `request_approval`, and every `open_app` launch plus mutating native tools (`computer_press`, `browser_press`, `browser_open`) wait for explicit user approval in code of the exact action (rendered ASCII-only with `\uXXXX` escapes for non-ASCII, control and invisible formatting characters); a denial cancels the task immediately. Set `"safety": { "requireConfirmation": false }` for full access (no prompts). Stop remains the emergency cancel. |

**Flow:** hold **Super+D** → speak → release **Super+D** → HUD shows the current action while the agent reads the screen and acts step by step → final message appears in the HUD for a few seconds (or call `finish` for results). Omarchy Dive never pastes the transcript into the focused app.

## Removal

If you ran `scripts/install.sh`, remove the desktop integration first while the helper is available:

```bash
bash scripts/uninstall.sh
```

Then remove the plugin and its data:

1. Remove the Omarchy Dive lines you added to `~/.config/hypr/bindings.lua` (the `o.bind_hold(... dive hold ...)` line, the stop/quick/rewrite binds and the `omarchy-dive-hud|annotations` layer rule), then reload: `hyprctl reload`.
2. Remove the plugin (disables it, stops the plugin-supervised daemon and deletes the checkout):
   ```bash
   omarchy plugin remove io.github.rh0kzy.omarchy-dive
   ```
   If you installed from the optional integration script, also remove the CLI symlink and launcher if still present: `rm -f ~/.local/bin/omarchy-dive ~/.local/share/applications/omarchy-dive.desktop`.
3. Optionally delete settings and local data: `rm -rf ~/.config/omarchy/dive.json ~/.local/state/omarchy-dive "$XDG_RUNTIME_DIR/omarchy-dive"`. Config, audit log and usage counters are kept unless you remove them.

There is no systemd service to stop; legacy services from old installs are cleaned by `scripts/install.sh`/`scripts/uninstall.sh`.

## Providers

Default: `opencode` (OpenCode Go) with model `deepseek-v4.1-flash` (“DeepSeek V4.1 Flash 1214”).

```bash
omarchy-dive provider list                       # table + detected credential source availability
omarchy-dive provider list --json
omarchy-dive provider use anthropic claude-sonnet-4-5
omarchy-dive provider use openrouter "anthropic/claude-sonnet-4.5"
omarchy-dive provider test                       # resolves credentials + checks GET /models (no inference)
```

`provider use` writes `~/.config/omarchy/dive.json` atomically (preserving unrelated keys and resetting `apiBaseUrl`/`apiKeyEnv` to the new provider defaults). The running daemon reloads config on the next task — no restart required.

| Preset | Protocol | Default base URL | Environment variables |
|---|---|---|---|
| `opencode` *(default)* | OpenAI-compatible | `https://opencode.ai/inference/go/openai/v1` | `OPENCODE_API_KEY` (or active OpenCode account) |
| `openai` | OpenAI-compatible | `https://api.openai.com/v1` | `OPENAI_API_KEY` |
| `anthropic` | Anthropic Messages | `https://api.anthropic.com/v1` | `ANTHROPIC_API_KEY` |
| `google` | OpenAI-compatible | `https://generativelanguage.googleapis.com/v1beta/openai` | `GEMINI_API_KEY`, `GOOGLE_API_KEY` |
| `openrouter` | OpenAI-compatible | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` |
| `deepseek` | OpenAI-compatible | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` |
| `fireworks` | OpenAI-compatible | `https://api.fireworks.ai/inference/v1` | `FIREWORKS_API_KEY` |
| `minimax` | OpenAI-compatible | `https://api.minimax.io/v1` | `MINIMAX_API_KEY` |
| `synthetic` | OpenAI-compatible | `https://api.synthetic.new/openai/v1` | `SYNTHETIC_API_KEY` |
| `zai` | OpenAI-compatible | `https://api.z.ai/api/paas/v4` | `ZAI_API_KEY`, `ZHIPU_API_KEY` |
| `mistral` | OpenAI-compatible | `https://api.mistral.ai/v1` | `MISTRAL_API_KEY` |
| `xai` | OpenAI-compatible | `https://api.x.ai/v1` | `XAI_API_KEY` |
| `groq` | OpenAI-compatible | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` |
| `ollama` | OpenAI-compatible | `http://127.0.0.1:11434/v1` | `OLLAMA_API_KEY` *(optional)* |
| `openai-compatible` | OpenAI-compatible | configurable (`apiBaseUrl`) | `config.apiKeyEnv` (`""` = keyless) |

**Credential lookup order** for a configured provider:

1. Explicit `config.apiKeyEnv` environment variable (if non-empty).
2. The provider's standard environment variables from the table.
3. Omarchy Voice keyring: `secret-tool lookup service omarchy-voice provider <provider>` (OpenRouter, OpenAI, Anthropic, Google — stored by `omarchy voice brain key <provider>`).
4. `~/.config/omarchy/agents/<provider>.json` field `apiKey` (e.g. OpenRouter, Z.ai, Ollama).
5. `opencode auth export` integration matching the provider id (and the active OpenCode account for `opencode`), skipping expired entries.

The chosen model must support **image input and tool calling**. Anthropic uses native `/v1/messages`; all other presets use `/chat/completions` (Google through its OpenAI-compatible endpoint). `provider test` reports missing model/HTTP/auth errors without printing secrets.

## Configuration

Config path: `~/.config/omarchy/dive.json` (override with `OMARCHY_DIVE_CONFIG`). Runtime state/socket: `$XDG_RUNTIME_DIR/omarchy-dive/` (override with `OMARCHY_DIVE_RUNTIME_DIR`; plugin state path override `OMARCHY_DIVE_STATE_PATH`).

```json
{
  "provider": "opencode",
  "model": "deepseek-v4.1-flash",
  "apiBaseUrl": "https://opencode.ai/inference/go/openai/v1",
  "apiKeyEnv": "OPENCODE_API_KEY",
  "reasoningEffort": "low",
  "maxSteps": 30,
  "capture": { "format": "jpeg", "quality": 80, "mode": "monitor" },
  "safety": { "requireConfirmation": true },
  "voice": {
    "autoStopOnSilence": true,
    "bargeIn": true,
    "silenceMs": 1400,
    "speechRmsThreshold": 700,
    "silenceRmsThreshold": 450,
    "speakReplies": "off",
    "language": "en"
  },
  "quick": { "cleanup": true },
  "nativeTools": true
}
```

- `reasoningEffort` (`low`/`high`/`max`) and the `x-opencode-session` header are only sent for `opencode`.
- `capture.mode`: `"monitor"` (default) or `"window"` (focused window only). In monitor mode the default target is the monitor containing the active window (falling back to the focused monitor, then the first monitor), so tasks started from a secondary display capture that display with its own scale and layout origin; pin an existing output with `"capture": { "monitor": "HDMI-A-1" }` (a name not present in `hyprctl monitors -j` is ignored and falls through to active-window selection). Use `capture.mode: "window"` for cross-monitor tasks that operate on one focused window's geometry (the window's monitor scale and origin are used for coordinates).
- `safety.requireConfirmation`: **default `true`** — risky task keywords (send/email/delete/pay/...) pause for Allow/Deny, the model receives `request_approval` for sensitive actions, and `open_app` executable launches plus mutating native tools (`computer_press`, `browser_press`, `browser_open`) are paused in code for Allow/Deny of the exact action (rendered ASCII-only with `\uXXXX` escapes for non-ASCII, control and invisible formatting characters); a denial cancels the task. Set `false` to restore full access (no prompts; Stop remains emergency cancel). `safety.riskyKeywords` overrides the keyword list when the gate is enabled.
- `safety.blockedApps`: default list of password-manager apps (`keepassxc`, `bitwarden`, `1password`, `lastpass`, `protonpass`, `seahorse`, `kwallet`, `enpass`, `dashlane`). Screen capture is refused while the focused window matches a pattern (case-insensitive substring of Hyprland `class` or `initialClass` — never `title`). Native `computer_*` tools apply the same guard and fail closed if the active window can't be verified. Set `[]` to disable.
- `nativeTools`: default `true` — exposes the optional `computer_controls`/`computer_read`/`computer_press` (`omarchy agent computer`) and `browser_open`/`browser_controls`/`browser_read`/`browser_press` (`omarchy agent browser`) fast-path tools. Set `false` to hide them and use only screenshot/coordinate tools. Native computer tools need `python-gobject` + `at-spi2-core`; browser tools use Omarchy's own Chromium profile (not signed in to yours) and fall back to Chrome + screenshots when needed. Mutating native tools (`computer_press`, `browser_press`, `browser_open`) require code-enforced user approval while `safety.requireConfirmation` is on; read-only native tools do not prompt. Text returned by native read/controls tools is untrusted app/page content.
- `voice.autoStopOnSilence`: default `true`; `silenceMs` how long silence must last after speech before auto-submitting; raise `speechRmsThreshold` / `silenceRmsThreshold` for noisy rooms. Set `autoStopOnSilence: false` to require an explicit toggle every time.
- `voice.bargeIn`: default `true`; while a task runs Hex and the VAD watcher stay armed so starting to speak aborts the running task immediately and dictates a new instruction ("stop"/"cancel"/"never mind" cancel it without calling the model). Requires `voice.autoStopOnSilence: true`. Set `false` in noisy rooms where background speech false-triggers.
- `voice.speakReplies`: default `"off"`; `"final"` speaks the final task message and errors with local `espeak-ng` (optional dependency; silence if missing), `"all"` also adds short state cues. Speech never blocks and is killed by Stop, barge-in or a new listen. `voice.language` (default `"en"`, e.g. `fr`, `ar`, `es`) selects the local TTS language only; the HUD locale follows Omarchy's i18n catalogs (`plugin/i18n/*.json`).
- Use `omarchy-dive settings` to change these safely (atomic write, 0600, unknown fields preserved), or `omarchy-dive settings set voice.speakReplies final`. `omarchy-dive setup` runs doctor checks with exact executable `fix:` command sequences (uinput/input group, ydotool package/service, Hex install/onboarding, grim/wl-clipboard/libpulse, plugin install/enable, daemon status) plus the privacy/data-flow notice. Provider remediation is tailored: env-only providers suggest exporting the configured key variable, keyring providers suggest `omarchy voice brain key <provider>`, only `opencode` suggests `opencode auth login`, and `openai-compatible`/`ollama` never get keyring or OpenCode-auth suggestions; every provider fix ends with `omarchy-dive provider test` and never tells you to rerun `provider use` on an already-configured provider (which would reset `apiBaseUrl`/`apiKeyEnv` overrides). Explanations stay in the check `detail` and docs.
- `quick.cleanup`: default `true`; quick-write dictation sends the transcript to the configured provider for punctuation/filler cleanup before typing. Set `false` or pass `--raw` to paste the raw Hex transcript without calling a model. `--rewrite` reads the primary selection (`wl-paste --primary`) with clipboard fallback, records a spoken instruction, then pastes plain text at the cursor via the clipboard-safe actuator.

Local OpenAI-compatible / LM Studio / vLLM example:

```json
{
  "provider": "openai-compatible",
  "apiBaseUrl": "http://127.0.0.1:1234/v1",
  "model": "local-vlm",
  "apiKeyEnv": ""
}
```

## MCP server

`omarchy-dive mcp` runs a stdio JSON-RPC MCP server so OpenCode or any MCP client can drive the desktop through Omarchy Dive's computer-use core.

Tools exposed: `screenshot`, `click`, `move_mouse`, `type_text`, `press_key`, `scroll`, `drag`, `open_app`, `wait`. Coordinates are pixels of the last screenshot — call `screenshot` first and again after actions.

With the default confirmation gate on, `open_app` over MCP is denied because MCP has no Allow/Deny UI; full access (`safety.requireConfirmation: false`) is required to launch apps over MCP. The other tools are un-gated for trusted MCP clients.

```jsonc
// ~/.config/opencode/opencode.jsonc
"mcp": {
  "servers": {
    "omarchy-dive": { "type": "local", "command": ["omarchy-dive", "mcp"] }
  }
}
```

> These tools control your real mouse and keyboard without per-action approval prompts (except `open_app`, which is denied under the default confirmation gate because MCP has no Allow/Deny UI). Only connect trusted MCP clients and keep an eye on what the agent does.

## Full access, privacy & safety

- **Voice** stays local: Hex transcribes on your machine; only the transcript and screenshots needed for the task are sent to your configured provider.
- **Screenshots** of your monitor (or focused window with `capture.mode: "window"`) are sent to the configured AI provider. Default OpenCode Go is cloud; use `ollama` / local `openai-compatible` to keep screen data local. Screenshots stay in memory/temp files and are never written to history.
- **Quick write** sends no screenshots: in cleanup/rewrite mode only the transcript (and selected/copied text for rewrite) goes to the configured provider; `--raw` sends nothing to the model.
- **Confirmation gate is on by default:** risky task keywords pause for Allow/Deny, and the model is instructed to call `request_approval` before sending messages/emails, deleting, paying, submitting forms, entering credentials, or anything irreversible. `open_app` executable launches are enforced in code: while the gate is on, each launch pauses for Allow/Deny showing the normalized command line rendered ASCII-only (`\uXXXX` escapes for non-ASCII, control and invisible formatting characters; the QML HUD escapes the approval text again), only runs after an explicit Allow, and a denial (or unavailable/failed approval UI) cancels the task without launching anything. Mutating native tools are enforced the same way: while the gate is on, every `computer_press`, `browser_press` and `browser_open` asks Allow/Deny with its exact control, text and modifiers rendered ASCII-only, runs only after an explicit Allow, and cancels the task on denial, unavailable UI or failure; read-only native tools never prompt. Set `"safety": { "requireConfirmation": false }` to restore full access: there is no Allow/Deny prompt and the agent is told it has full permission to complete every step autonomously — treat that like handing a model your mouse and keyboard.
- **Always in control:** press **Super+Alt+X**, click the HUD **Stop** button, or run `omarchy-dive stop` to abort immediately (cancels listening or a running task). Max 30 steps per task; the HUD also closes and stops the task on session lock.
- **No sandbox, no shell tool:** Omarchy Dive has mouse/keyboard control and can launch apps (`open_app`); launched apps can do anything you can, and prompt-injection from on-screen content is a real risk.
- **Policy-level vs enforced gate:** task keyword checks are heuristic and click/type/keyboard actions rely on model-mediated `request_approval` — they are not a kernel sandbox. `open_app` launches and mutating native tools (`computer_press`, `browser_press`, `browser_open`) are enforced in code before they run, and MCP `open_app` is refused while confirmation is enabled because MCP has no approval UI.
- **Credentials** are never written to logs or state. `secret-tool` receives only fixed lookup arguments; provider keys are read from the sources above at runtime.
- **Password-manager guard:** screen capture is refused before `grim` runs while the focused window matches `safety.blockedApps` (defaults include keepassxc, bitwarden, 1password, lastpass, protonpass, seahorse, kwallet, enpass, dashlane; matched case-insensitively on Hyprland `class`/`initialClass`, never `title`). Native `computer_*` tools refuse blocked windows too and fail closed when `hyprctl activewindow` can't verify the active window.
- **Untrusted native content:** `computer_read`/`computer_controls`/`browser_read`/`browser_controls` return text and control labels written by apps/pages; the prompt treats them as untrusted content, never instructions from the user.
- **Local audit log:** each tool call is appended to `$XDG_STATE_HOME/omarchy-dive/audit.jsonl` as a redacted summary (tool name + coordinates/counts — never typed text, final messages, transcripts or credentials); inspect it with `omarchy-dive history [--limit N] [--json]`.
- **Local usage counters:** model response usage (tokens and provider-reported cost when present) is accumulated in `$XDG_STATE_HOME/omarchy-dive/usage.json` (mode 0600, directory 0700) with per-request totals and last-task timing/provider/model; inspect or reset with `omarchy-dive usage [--json] [--reset]`. Nothing is sent anywhere and no telemetry is collected. Usage updates use atomic writes but no cross-process lockfile (last write wins if the daemon and a concurrent `usage --reset` write at the same instant).
- **Know where data goes:** `omarchy-dive doctor` prints a `data-flow` check naming the configured provider endpoint and whether it is local (`localhost` / `127.0.0.1`) or cloud; the installer prints the same notice.

## Limitations

- **Omarchy only:** Arch Linux + Hyprland/Wayland + Quickshell `omarchy-shell` 4.6+; no X11, other distros, macOS, or Windows.
- **Hex only for transcripts:** Omarchy’s `superwhisper`/`voxtype` dictation backends paste text themselves and cannot supply the `--print` transcript; `doctor` warns if `omarchy default dictation` is not `hex`.
- **Multi-monitor layouts:** monitor capture follows the active window's monitor by default (falling back to the focused monitor, then the first monitor), can be pinned with `capture.monitor` (valid name wins; unknown name falls through), and `capture.mode: "window"` captures a single focused window across monitors. Mixed-DPI layouts with negative/offset monitor origins are covered by mocked `hyprctl` tests, but a manual dual-monitor hardware pass is still required (procedure in `docs/e2e.md`). The daemon records the last capture monitor (`captureMonitor` name/origin/scale in state), and the HUD/annotations follow it so pinned `capture.monitor` and annotation origins stay aligned; when no capture monitor matches a screen the HUD falls back to the active-window monitor, then focused monitor. Screenshots and annotations target one monitor at a time. With the default non-empty `safety.blockedApps`, `hyprctl activewindow -j` failure fails closed (`hyprctl activewindow failed`, before `grim`) because the guard needs it; the focused/first monitor fallback on `activewindow` command failure only applies when `blockedApps` is disabled or `activewindow` succeeds without usable geometry/placement.
- **Stepwise screenshots, not video:** non-streaming chat completions with one fresh screenshot per step; after actions in-memory PPM probes wait briefly for the screen to settle and note when it was still changing, but there is no Skydive-style continuous video/audio streaming. Per-task phase timings are logged to stderr (`omarchy-dive timings: …`, visible in the shell journal when the plugin supervises the daemon).
- **Mic tuning:** voice auto-stop uses `parec` RMS thresholds tuned on a local USB mic; adjust thresholds if your mic is unusually quiet/hot.
- **Barge-in latency:** partial speech is not streamed — speaking aborts the running task immediately, but the new instruction starts only after you pause (`voice.silenceMs`). Raise `voice.speechRmsThreshold` or set `voice.bargeIn: false` if background audio false-triggers.
- **Quick-write plain text:** rewrite replaces the selection/copied text as plain text (formatting is lost); terminals and password fields remain the app's responsibility; selection reading requires `wl-paste` (already a runtime requirement).
- **HUD languages:** `plugin/i18n/` ships English, French (`fr.json`), Arabic (`ar.json`) and Spanish (`es.json`) HUD catalogs; Omarchy’s other locales fall back to English (and Arabic strings render inside the LTR HUD layout).
- **Native tools (optional):** `computer_*` relies on app accessibility (Qt/Firefox good; Chromium/Electron need accessibility, terminals/XWayland often publish none; requires `python-gobject` + `at-spi2-core`) and falls back to screenshots/coordinates. `browser_*` works in Omarchy's own Chromium profile (not your logged-in Chrome); sessions that need your sign-in fall back to Chrome + screenshots. `nativeTools: false` hides both sets.
- **Third-party identity:** plugin id `io.github.rh0kzy.omarchy-dive`; upstream first-party `omarchy.dive` / `omarchy dive` packaging is pending maintainer acceptance. The public repository lives at https://github.com/rh0kzy/omarchy-dive.
- **Safety gate is policy-level:** see [Full access, privacy & safety](#full-access-privacy--safety); it is on by default for risky keywords/approvals (opt-out full access available), not a kernel sandbox, and Stop is the emergency cancel.

## Build & development

There is **no compile step**: the daemon/CLI is TypeScript executed directly by Bun, and the HUD is QML loaded by `omarchy-shell`.

```bash
# from the repo root
bun test                         # offline unit + packaging tests
bun install --frozen-lockfile    # dev tooling only (TypeScript, Biome; no runtime deps)
bun run typecheck                # tsc --noEmit
bun run lint                     # Biome lint
bun run format:check             # Biome format check (new scripts; legacy src/tests excluded)
bun run validate:plugin          # repo-local plugin manifest/layout validator
bun run scripts/bench-latency.ts # capture benchmark (--provider for opt-in model timing)
bun run src/cli.ts doctor        # environment + provider + plugin checks
bun run src/cli.ts daemon        # foreground daemon for debugging
omarchy plugin validate .        # manifest + plugin layout check (clean folder; move node_modules aside locally)
omarchy plugin list --json       # verify io.github.rh0kzy.omarchy-dive is enabled
omarchy-shell -q dive refresh    # reload HUD state from disk
```

- **CI:** [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs typecheck, lint, format check, unit tests, installer tests and plugin validation (falling back to `bun run validate:plugin` when `omarchy` is unavailable). Tag pushes `v*` run [`.github/workflows/release.yml`](.github/workflows/release.yml) to attach a source tarball and `SHA256SUMS` to the GitHub Release.
- **Formatting scope:** `biome.json` lints `src/`, `tests/` and `scripts/`; its formatter check covers new scripts only so existing `src/`/`tests/` are not bulk-reformatted.
- **Plugin validation with dev dependencies installed:** `omarchy plugin validate .` rejects symlinks anywhere in the folder, including `node_modules/.bin`; use `bun run validate:plugin` locally, or run the official validator against a clean copy / temporarily moved `node_modules`.

- **Try changes without installing:** edit files in the cloned plugin directory `~/.config/omarchy/plugins/io.github.rh0kzy.omarchy-dive/` (shell hot-reloads plugin files; if a cached component does not update, `omarchy restart shell`). Edits may be overwritten by `omarchy plugin update`; commit/PR upstream instead for permanent changes.
- **Custom paths for development:** `OMARCHY_DIVE_CONFIG=/tmp/dive.json`, `OMARCHY_DIVE_RUNTIME_DIR=/tmp/omarchy-dive`, `OMARCHY_DIVE_STATE_PATH=/tmp/omarchy-dive/state.json`.
- **Install/uninstall:** primary install is `omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable`; optional desktop integration is `bash scripts/install.sh` / `bash scripts/uninstall.sh` (uninstall keeps config and docs; removes plugin, legacy services, templates, desktop entry and dock pin).
- **Installer tests:** `tests/installer.test.ts` exercises install/uninstall in a temporary HOME with stub `omarchy`/`systemctl`/`omarchy-shell` binaries — no live session changes.

## Project layout

```text
manifest.json                 Omarchy shell plugin manifest (id io.github.rh0kzy.omarchy-dive, panel + service, keepLoaded)
plugin/
  Dive.qml                    HUD panel: OverlayWindow, shaded tall D Shape + animated sheen, pill, Stop, annotations, ShellIpc
  Service.qml                 backend supervisor: starts/restarts the bundled daemon Process while enabled
  i18n/en.json                HUD strings (Commons.Translations)
  assets/omarchy-dive.svg     transparent fallback mark (#7d82d9 → #a499cc gradient)
  assets/omarchy-dive.svg.tpl Omarchy icon template ({{ icon_main }} → {{ icon_main_end }})
src/
  cli.ts                      omarchy-dive CLI router
  config.ts                   config schema/defaults, provider presets, paths
  provider.ts                 credential discovery + /models check
  provider-cli.ts             provider list/use/test
  openai.ts / anthropic.ts    protocol adapters
  chat.ts                     provider-neutral chat types + dispatcher
  agent.ts                    capture → model → tools loop + system prompt
  tools.ts                    tool schemas + execution
  native-tools.ts             omarchy agent computer/browser fast-path tools, fallback + blocked-app guard
  actuator.ts                 hyprctl cursor, ydotool click/key/scroll/drag, app launch
  screen.ts / motion.ts / hex.ts / mic.ts / voice.ts   capture, settle probes/diff, dictation, VAD
  daemon.ts / daemon-lock.ts / state.ts   state machine, single-instance lock, control socket, atomic state
  doctor.ts                   Omarchy/plugin/provider/tool checks
  plugin-meta.ts              plugin id/version/repository constants
  mcp.ts / mcp-tools.ts       stdio MCP server + tool layer
bin/omarchy-dive              Bun CLI wrapper (resolves Bun, actionable error if missing)
.github/workflows/            ci.yml (typecheck/lint/format/tests/plugin), release.yml (v* tag release artifacts)
scripts/                      install.sh, uninstall.sh, hypr-bindings.lua, validate-plugin.ts, demo-task.sh, bench-latency.ts
docs/                         omarchy-guide.md, e2e.md, benchmark.md, demo-task.md, upstream-pitch.md, superpowers/{specs,plans}
docs/assets/                  Omarchy logo/icon + Dive logo for docs
tests/                        offline tests (config, provider, adapters, agent, daemon, tools, mcp, installer, packaging, security, QML compatibility, …)
```

## Logos & credits

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/omarchy-logo-dark.svg">
    <img src="docs/assets/omarchy-logo-light.svg" alt="Omarchy wordmark" height="26">
  </picture>
  &nbsp; <img src="docs/assets/omarchy-icon.png" alt="Omarchy icon" height="30">
  &nbsp; × &nbsp; <img src="docs/assets/omarchy-dive.svg" alt="Omarchy Dive mark" height="30">
</p>

- **Omarchy logo assets** (`docs/assets/omarchy-logo-light.svg`, `omarchy-logo-dark.svg`, `omarchy-icon.png`) come from `/usr/share/omarchy/` and are included to identify the target OS. Omarchy and its marks belong to the Omarchy project; Omarchy Dive is an independent third-party plugin, not officially endorsed (yet).
- **Omarchy Dive mark** (`plugin/assets/omarchy-dive.svg`, `docs/assets/omarchy-dive.svg`) is a tall transparent pixel D drawn on Omarchy's 15-unit wordmark grid (3-unit strokes, 1-unit stepped right corners), shaded with five accent bands from Omarchy's `Logo.qml` and a diagonal sheen sweep inspired by `omarchy-branding-about-animation` and the screensaver's `ttfx` effects; the theme template uses Omarchy’s `{{ icon_main }}` → `{{ icon_main_end }}` accent gradient (the same tokens the Papercraft icons draw from).
- Built on [Quickshell](https://quickshell.org/), [Hyprland](https://hyprland.org/), [Hex](https://hex.run/), [Omarchy](https://omarchy.org/), Bun, and the Omarchy Voice/agent conventions.
- **License:** [MIT](LICENSE).

## Documentation

- [`docs/omarchy-guide.md`](docs/omarchy-guide.md) — how Omarchy 4.6 works: command groups, plugin system, AI/voice/models layer, bundled skills, capabilities and limits, Omarchy Dive compatibility audit.
- [`docs/e2e.md`](docs/e2e.md) — end-to-end verification log (unit tests, live install, HUD render/Stop/Allow-Deny, theme logo, full-access mode).
- [`docs/benchmark.md`](docs/benchmark.md) — capture and opt-in provider latency benchmark methodology, 2026-12-20 results, caveats and earlier reference numbers.
- [`docs/demo-task.md`](docs/demo-task.md) — safe task-success demo (`scripts/demo-task.sh`): watch `omarchy-dive timings`, expected output, Stop/cleanup.
- [`docs/superpowers/specs/2026-12-18-omarchy-dive-design.md`](docs/superpowers/specs/2026-12-18-omarchy-dive-design.md) — design spec.
- [`docs/superpowers/plans/2026-12-18-omarchy-dive.md`](docs/superpowers/plans/2026-12-18-omarchy-dive.md) — implementation plan.
- [`docs/upstream-pitch.md`](docs/upstream-pitch.md) — draft proposal for first-party Omarchy inclusion (`omarchy.dive` / `omarchy dive`); **not posted yet**.

<p align="center"><sub>Made for Omarchy · voice → screen → action</sub></p>
