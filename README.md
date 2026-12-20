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
  <strong>Voice-first, real-time computer-use assistant — built exclusively for Omarchy.</strong><br>
  Speak through a local voice engine extracted from Hex. Watch the screen. Let your own AI provider move the mouse, click, type, annotate and finish the whole task.
</p>

<p align="center">
  <img alt="Omarchy 4.6+" src="https://img.shields.io/badge/Omarchy-4.6%2B-9ECE6A?style=flat-square">
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square">
  <img alt="Bun 1.4+" src="https://img.shields.io/badge/Bun-1.4%2B-black?style=flat-square">
  <img alt="Tests offline" src="https://img.shields.io/badge/tests-offline-brightgreen?style=flat-square">
  <img alt="Plugin rh0kzy.dive" src="https://img.shields.io/badge/plugin-rh0kzy.dive-7d82d9?style=flat-square">
</p>

> **Status:** independent third-party Omarchy shell plugin (`rh0kzy.dive`) + Bun daemon/CLI + local Rust voice engine. This repository is **omarchy-dive**; it is **not** an official Omarchy component. If accepted upstream it would become `omarchy.dive` / `omarchy dive` — see [`docs/upstream-pitch.md`](docs/upstream-pitch.md).

---

## Contents

- [Why Omarchy Dive](#why-omarchy-dive)
- [Features](#features)
- [Built exclusively for Omarchy](#built-exclusively-for-omarchy)
- [Architecture](#architecture)
- [Requirements](#requirements)
- [Install](#install)
- [Usage](#usage)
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

- **Voice-first by design:** one hotkey starts the local `omarchy-dive-voice` engine (a slim Rust voice engine extracted from Hex); streaming Parakeet transcription and Silero VAD detect when you finish speaking, and ~1.4 s of silence automatically submits the task and launches it. No external Hex binary, no separate VAD watcher, no paste, no extra click.
- **Sees your desktop, acts on it:** each step sends a `grim` screenshot to a vision model and executes its tool calls with Hyprland + `ydotool` + `wl-clipboard`.
- **Bring the AI you already use:** OpenCode Go works out of the box; OpenAI, Anthropic (native Messages API), Google, OpenRouter, DeepSeek, Fireworks, MiniMax, Synthetic, Z.ai, Mistral, xAI, Groq, Ollama and any OpenAI-compatible server are one `provider use` away — reusing keys already in env vars, the Omarchy Voice keyring, Omarchy agent files, or OpenCode auth.
- **Native Omarchy shell plugin HUD:** the redesigned tall pixel D (Omarchy wordmark grid, five-band accent shading and an animated diagonal sheen like Omarchy's splash/About branding and `ttfx` screensaver effects), status pill, Stop button and click-through annotations render inside `omarchy-shell` with live Omarchy theme colors and translations. No second Quickshell process.
- **Theme-following icon:** registered as an Omarchy icon template (accent gradient `{{ icon_main }}` → `{{ icon_main_end }}`, same as the Papercraft icon set), redrawn by `omarchy-theme-set-icons` on every theme switch.
- **Keeps your Hex setup:** verified Hex speech/cleanup models, settings, vocabulary, dictation history and transform config import non-destructively — Hex's files stay where they are, and its ~1 GB of models are reused instead of re-downloaded.
- **Confirmation gate on by default:** risky task keywords pause for Allow/Deny and the model gets `request_approval` for sensitive actions; set `"safety": { "requireConfirmation": false }` to opt into full access (every step runs autonomously). Stop always cancels.
- **MCP server built in:** `omarchy-dive mcp` exposes screenshot + mouse/keyboard tools to OpenCode or any MCP client.
- **Zero runtime npm dependencies:** Bun + TypeScript daemon/CLI, and one local Rust engine binary. Speech and cleanup weights are downloaded on demand, never committed or bundled.

## Features

| Area | What you get |
|---|---|
| **Voice** | Local Rust engine `omarchy-dive-voice` (extracted from Hex; systemd user service) owning microphone capture, device selection, streaming/offline GGUF transcription via `transcribe.cpp` (21-model catalog, default Parakeet Unified English), timestamps, Silero VAD auto-stop, local Cleanup Tagger v3 ONNX, and the full output pipeline: spoken formatting/symbols, filler words, Italian cleanup, numbers, English casing, tech words, global + per-app/window replacements (v1 app/window modes; optional caller-supplied browser context), vocabulary with sounds-like/boost, dictation styles, and user transforms. Voice barge-in: speaking while a task runs aborts it on the spot and starts listening for a new instruction (spoken stop phrases cancel). AI rewrite uses Dive's provider layer. |
| **Quick write** | `omarchy-dive quick` dictates locally cleaned text at the cursor (engine + local cleanup/vocabulary, no screenshots and no cloud cleanup call); `--rewrite` edits selected/copied text from a spoken instruction through your configured provider; `--raw` skips processing; works on Wayland/Hyprland and keeps dictation offline once the model is installed. |
| **Voice CLI & local API** | `omarchy-dive voice status\|dictate\|transcribe\|paste-last\|model\|vocabulary\|history\|settings\|commands\|service\|migrate-hex`, plus an authenticated loopback HTTP API (`/health`, `/models`, `/transcriptions`, `/processing`, `/streams`, `/dictations`, `/dictation/*`, `/events`) discovered from an owner-only runtime file. |
| **Branding** | Tall pixel D on Omarchy's 15-unit wordmark grid (11×16 cells, 3-unit strokes, stepped right corners), five-band accent shading from Omarchy's `Logo.qml`, animated diagonal sheen while active, and a `{{ icon_main }}` → `{{ icon_main_end }}` icon template for dock/app theming. |
| **Screen** | `grim` capture of the focused monitor (or pinned `capture.monitor`), optional `capture.mode: "window"` focused-window capture, screenshot pixel → Hyprland logical coordinate mapping for fractional scaling. |
| **Tools** | `click`, `move_mouse`, `type_text`, `press_key`, `scroll`, `drag`, `open_app`, `annotate` (circle / arrow / text), `clear_annotations`, `wait`, `finish` (plus `request_approval` only when the safety gate is opted in). Up to 30 steps per task. |
| **Input reliability** | Clipboard paste (`wl-copy` + Ctrl+V / Ctrl+Shift+V) for `type_text` so `@` and symbols work regardless of keyboard layout; original clipboard restored. |
| **HUD** | Omarchy shell `panel` plugin (`keepLoaded: true`): transparent theme-accent tall pixel D (five-band accent shading + animated diagonal sheen while active), status pill (Listening / Thinking / tool labels / errors / final messages), Stop button, click-through annotation layer; lock-screen probe cancels active tasks. |
| **Providers** | 15 presets; OpenAI-compatible + native Anthropic Messages adapters; credential discovery from config env, standard env vars, Omarchy Voice keyring, `~/.config/omarchy/agents/*.json`, and `opencode auth export`; `provider list/use/test` CLI; live config reload in the daemon. |
| **MCP** | `omarchy-dive mcp` stdio JSON-RPC server: `screenshot`, `click`, `move_mouse`, `type_text`, `press_key`, `scroll`, `drag`, `open_app`, `wait`. |
| **Safety/control** | Confirmation gate on by default (opt-out full access); emergency Stop via Super+Alt+X, `omarchy-dive stop`, HUD Stop button; no shell tool; credentials never logged. |
| **Installation** | Omarchy-aware installer: plugin + icon theme overlay + local voice engine build/install (`omarchy-dive-voice.service`) + daemon service + desktop launcher + dock pin; migrates legacy `opendive` config/MCP and imports Hex models/settings/history/transforms non-destructively while leaving Hex's files intact. |

## Built exclusively for Omarchy

<p>
  <img src="docs/assets/omarchy-icon.png" alt="Omarchy icon" width="64" align="right">
</p>

Omarchy Dive does not try to be a generic Linux tool. It requires Omarchy 4.6+ and integrates with its actual systems:

- **Omarchy shell plugin system:** ships a root `manifest.json` (`schemaVersion: 1`, id `rh0kzy.dive`, kind `panel`, `keepLoaded: true`) and `plugin/Dive.qml` using Quickshell `OverlayWindow`, `Commons.Color`/`Style`, `Commons.Translations` (`plugin/i18n/en.json`) and `ShellIpc` target `dive`.
- **Omarchy icon theming:** installs `omarchy-dive.svg.tpl` (transparent background, `{{ icon_main }}` → `{{ icon_main_end }}` accent gradient) into `~/.config/omarchy/icons/{papercraft,arcade,original}/`; `omarchy-theme-set-icons` draws the dock/app icon with the same purple/accent gradient as the Papercraft icons and keeps it in sync on theme changes.
- **Omarchy voice/model ecosystem:** reads the Omarchy Voice keyring (`secret-tool lookup service omarchy-voice provider <name>`), Omarchy agent files, and OpenCode accounts; checks Omarchy ≥ 4.6, `omarchy-shell` IPC, the local voice engine binary/service/model health, and plugin state in `doctor`. Omarchy's own dictation backend is not required by Dive.
- **Omarchy desktop conventions:** `omarchy plugin validate/enable`, `omarchy restart shell`, `omarchy-dock pin`, Hyprland `o.bind(...)` Lua bindings, `grim`, `ydotool`, `wl-clipboard`, and systemd user services (`omarchy-dive.service`, `omarchy-dive-voice.service`) tied to `graphical-session.target`.
- **Omarchy theme-aware HUD:** the tall pixel D derives its five accent shade bands from `Commons.Color.accent` live (purple `#7d82d9` in Ethereal), adds a travelling diagonal sheen while active (disabled with reduced motion), and recolors on theme change — matching the splash logo and shell icons.

**Logos:** the Omarchy wordmark and icon in [`docs/assets/`](docs/assets/) come from `/usr/share/omarchy/` and identify the target OS; the Omarchy Dive tall pixel D lives in [`plugin/assets/omarchy-dive.svg`](plugin/assets/omarchy-dive.svg). Omarchy name and marks belong to the Omarchy project; this is an independent third-party plugin, not yet endorsed upstream.

## Architecture

```mermaid
flowchart LR
    U["You<br/>Super+D / dock logo / typed ask"] --> D["omarchy-dive daemon<br/>Bun + TypeScript · state machine · providers"]
    CLI["omarchy-dive voice CLI"] -->|discovery file + HTTP| V
    D <-->|loopback HTTP + SSE<br/>dictation control and events| V["omarchy-dive-voice.service<br/>Rust engine extracted from Hex<br/>mic · Silero VAD · STT · cleanup · history · API"]
    V -->|AI rewrite callback| D
    D -->|grim screenshot| W["Hyprland / Wayland desktop"]
    D -->|chat completions + tool schemas| P["AI provider<br/>OpenCode Go · OpenAI-compatible · Anthropic"]
    P -->|tool calls| D
    D -->|hyprctl · ydotool · wl-clipboard| W
    D -->|atomic state.json + omarchy-shell IPC| HUD["rh0kzy.dive HUD panel<br/>inside omarchy-shell"]
    D <-->|stdio| MCP["omarchy-dive mcp<br/>MCP server"]
    HUD -->|Stop / optional Allow-Deny| D
```

State machine: `idle → listening → working → idle/error` (+ `confirming` only if the opt-in safety gate is enabled). The daemon accepts controls over `$XDG_RUNTIME_DIR/omarchy-dive/control.sock` (`listen`, `stop`, `ask`, `status`, `confirm`, `deny`). The voice engine binds an ephemeral loopback port and writes an owner-only discovery file `$XDG_RUNTIME_DIR/omarchy-dive/voice.json` (`{ port, token, apiVersion, pid }`, mode 0600); every request requires `Authorization: Bearer <token>` and a loopback Host. The engine emits `speech-start`/`silence` events; the client (daemon or CLI) owns calling stop for auto-stop.

| Component | Path | Role |
|---|---|---|
| Daemon + CLI | `bin/omarchy-dive`, `src/*.ts` | State machine, voice-engine client, capture, agent loop, provider adapters, tools, doctor, voice CLI, provider CLI, MCP server |
| Voice engine | `engine/` (`omarchy-dive-voice`), `systemd/omarchy-dive-voice.service.in`, `src/voice-engine.ts`, `src/voice-cli.ts` | Local microphone capture, Silero VAD, GGUF STT via `transcribe.cpp`, Cleanup Tagger v3, output pipeline/vocabulary/transforms, history, authenticated local API/SSE, embedded `transcribe` |
| Omarchy shell plugin | `manifest.json`, `plugin/Dive.qml`, `plugin/i18n/en.json`, `plugin/assets/` | Theme-aware overlay HUD, status pill, Stop, annotations, `ShellIpc` refresh/update/close |
| Service & installer | `systemd/omarchy-dive.service.in`, `systemd/omarchy-dive-voice.service.in`, `scripts/install.sh`, `scripts/uninstall.sh`, `scripts/build-engine.sh`, `scripts/migrate-hex.ts`, `scripts/hypr-bindings.lua` | User daemon + voice engine units, source build, plugin/icon installation, non-destructive Hex migration, Hyprland binding snippet |
| Docs | `README.md`, `THIRD_PARTY_NOTICES.md`, `docs/omarchy-guide.md`, `docs/e2e.md`, `docs/superpowers/`, `docs/upstream-pitch.md` | Omarchy field guide, design/plan, verification log, upstream pitch draft, licenses |

## Requirements

| Requirement | Notes |
|---|---|
| **Omarchy 4.6+** | `/usr/share/omarchy`, `omarchy` CLI, running `omarchy-shell` with plugin support. Verified on Omarchy 4.6.0. |
| **Hyprland / Wayland** | `hyprctl`, `grim`, `ydotool` (user in `input` group, `ydotool.service` enabled), `wl-clipboard` (`wl-copy`/`wl-paste`). |
| **Bun 1.4.4+** | Arch package `bun` (in `extra`) or mise. Used by the CLI/daemon; no npm dependencies. |
| **Voice engine binary + service** | `omarchy-dive-voice` built from source into `~/.local/bin` with `omarchy-dive-voice.service`. Build prerequisites (Arch): `rust`, `cmake`, `clang` (C/C++ toolchain), `vulkan-headers`, `spirv-headers`, `shaderc` (glslc) for the default Vulkan build; set `OMARCHY_DIVE_ENGINE_CPU_ONLY=1` for a CPU-only build (skips Vulkan; much slower). Build with `bash scripts/build-engine.sh` (or `bun run engine:build`); `OMARCHY_DIVE_VOICE_BIN` overrides the binary for dev/tests. No Rust toolchain is needed at runtime once installed. |
| **Audio** | PipeWire or ALSA microphone accessible to the user systemd session. Capture is owned by the voice engine; no external dictation or VAD helper is required. |
| **AI provider** | `opencode` CLI + OpenCode account (`opencode auth login`) for the default OpenCode Go provider, **or** any supported provider key/source. |

Hex and the Omarchy dictation backend are not required. Existing Hex data can be imported non-destructively during install (see below). Check everything with `omarchy-dive doctor` after installing.

## Install

```bash
git clone https://github.com/rh0kzy/omarchy-dive.git ~/Projects/omarchy-dive
cd ~/Projects/omarchy-dive
bash scripts/install.sh
omarchy-dive doctor
```

What `scripts/install.sh` does (refuses non-Omarchy systems):

1. Links `~/.local/bin/omarchy-dive` and removes legacy `opendive` links/units.
2. Migrates `~/.config/opendive/config.json` → `~/.config/omarchy/dive.json` when the new file does not exist (honoring `XDG_CONFIG_HOME`).
3. Rewrites OpenCode MCP command `["opendive", "mcp"]` → `["omarchy-dive", "mcp"]` with a timestamped backup when found.
4. Installs `omarchy-dive.desktop`, theme-following icon template overlays, and pins `omarchy-dive` to the dock (`omarchy-dock pin omarchy-dive`).
5. Copies `manifest.json` + `plugin/` to `~/.config/omarchy/plugins/rh0kzy.dive/`, rescans `omarchy-shell`, and enables `rh0kzy.dive`.
6. Builds/installs the local voice engine: uses `$OMARCHY_DIVE_VOICE_BIN` when set, an existing `engine/target/release/omarchy-dive-voice`, or runs `scripts/build-engine.sh` (Cargo/CMake build; fails with prerequisite guidance if `rust`, `cmake`, `clang`, `vulkan-headers`, `spirv-headers` or `shaderc` are missing). Copies the binary to `~/.local/bin/omarchy-dive-voice`.
7. Enables `ydotool.service` when available, writes the `omarchy-dive.service` and `omarchy-dive-voice.service` units, then runs the idempotent Hex migration (`omarchy-dive voice migrate-hex`) before starting the voice service — imports verified Hex models, settings, vocabulary, history and transforms with backups; Hex's files are left untouched.
8. Reloads systemd, enables/starts `omarchy-dive-voice.service` then `omarchy-dive.service`, and prints the Hyprland bindings snippet (it does **not** edit your Hyprland config silently).

Add the bindings to `~/.config/hypr/bindings.lua` manually if the installer did not find migrated ones, then reload:

```lua
-- SUPER + D replaces Omarchy's default "Agent dialogue" (omarchy-voice toggle).
o.rebind("SUPER + D", "Omarchy Dive listen", "omarchy-dive listen")
o.bind("SUPER + ALT + X", "Omarchy Dive stop", "omarchy-dive stop")
o.bind("SUPER + ALT + W", "Omarchy Dive dictate", "omarchy-dive quick")
o.bind("SUPER + ALT + SHIFT + W", "Omarchy Dive rewrite", "omarchy-dive quick --rewrite")
```

```bash
hyprctl reload && hyprctl configerrors
```

To install only the HUD plugin from git into Omarchy's plugin folder:

```bash
omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable
```

> If the HUD does not appear after installing, run `omarchy restart shell` (briefly reloads bar/panels). The daemon and engine services are independent: `systemctl --user status omarchy-dive.service omarchy-dive-voice.service`.

### Building the engine from source (v1 packaging)

v1 ships as a local source build — there are no prebuilt downloads or AUR packages yet. On Arch Linux install the build prerequisites:

```bash
sudo pacman -S rust cmake clang vulkan-headers spirv-headers shaderc
```

Then build and test:

```bash
bash scripts/build-engine.sh          # or: bun run engine:build
bun run test:engine                   # cargo test --manifest-path engine/Cargo.toml
```

The first build compiles `transcribe.cpp`/ggml and can take several minutes. On machines without Vulkan, build CPU-only:

```bash
OMARCHY_DIVE_ENGINE_CPU_ONLY=1 bash scripts/build-engine.sh
```

Prebuilt release artifacts and AUR/omarchy-pkgs packaging are planned after v1. At runtime only the installed `~/.local/bin/omarchy-dive-voice` binary is needed; no Rust toolchain is required.

### Migrating from Hex

`omarchy-dive voice migrate-hex` (also run by `scripts/install.sh`) is idempotent and non-destructive:

- **Models:** scans `$XDG_DATA_HOME/hex/models` (default `~/.local/share/hex/models`, including `cleanup-v3/`). For each expected artifact whose size and SHA-256 verify, it copies the file into `$XDG_DATA_HOME/omarchy-dive/models` (default `~/.local/share/omarchy-dive/models`) and writes an engine-compatible `.verified.json` receipt so the engine trusts it without rehashing, avoiding a ~1 GB re-download. Hex's files are never moved, modified or deleted.
- **Settings:** reads `$XDG_DATA_HOME/hex/settings.json` (tolerating its absence) and maps supported fields — transcription selection/device, `clean_up_what_i_say`, vocabulary and boost, processing modes, history retention, supported labs and audio options — into `~/.config/omarchy/dive-voice.json` (0600). Existing files are backed up as `<file>.bak.<timestamp>`; unknown/unsupported Hex keys are reported and skipped.
- **History:** imports entries from `$XDG_DATA_HOME/hex/history.json` into `$XDG_DATA_HOME/omarchy-dive/history.json`, preserving Hex kinds and fields and deduplicating by id/content, with a backup.
- **Transforms:** copies `~/.config/hex/hex.config.ts` (and imported local files) into `~/.config/omarchy/dive/`; legacy `@hex/commands` imports keep working through an alias. Trust approvals are not copied — re-approve with `omarchy-dive voice commands trust`.

Models are also downloaded on demand if Hex's files are absent; weights are never shipped or committed (see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)).

## Usage

| Action | How |
|---|---|
| **Start listening** | Press **Super+D**, click the dock/launcher icon, or run `omarchy-dive listen`. The local engine starts capture and streaming transcription. |
| **Stop speaking → run task** | Just pause ~1.4 s after speech: the engine's Silero VAD emits silence, auto-stop transcribes, and the task starts. Or press **Super+D** / click the dock logo again / run `omarchy-dive listen` to stop and submit immediately. |
| **Cancel / discard** | Press **Super+Alt+X**, click the HUD Stop button, or run `omarchy-dive stop`. |
| **Interrupt by voice (barge-in)** | Start speaking while the HUD shows a task running: the engine's `speech-start` event aborts the task on the spot and the HUD switches to Listening; pause to submit the new instruction, or say **stop** / **cancel** / **never mind** to cancel. Requires `voice.bargeIn: true` (default) and `voice.autoStopOnSilence: true`. |
| **Dictate anywhere** | `omarchy-dive quick` (or **Super+Alt+W**): speak, pause, and locally cleaned text is pasted at the cursor. `--raw` pastes the raw transcript without processing; no cloud cleanup call is made. |
| **Rewrite selection** | Select or copy text, then `omarchy-dive quick --rewrite` (**Super+Alt+Shift+W**), speak how to change it (e.g. "make it shorter"), and the rewritten plain text is pasted in its place via your configured provider. |
| **Voice status & service** | `omarchy-dive voice status [--json]` · `omarchy-dive voice service start\|restart\|stop` · `systemctl --user status omarchy-dive-voice.service` |
| **Voice dictation** | `omarchy-dive voice dictate start\|stop\|toggle\|cancel [--print] [--raw]` · `omarchy-dive voice paste-last [--print]` |
| **Transcribe a file** | `omarchy-dive voice transcribe <file> [--model <id> --language <code> --timestamps none\|segment\|word --json]` (WAV and common audio formats decoded locally; runs embedded if the service is stopped) |
| **Models** | `omarchy-dive voice model list\|use\|switch <id>\|install <id>\|cancel\|import <path> [--name <name>]\|rename <id> <name>\|repair <id>\|remove <id>\|status\|devices` — 21 GGUF speech models, default `parakeet_unified_en`; downloads verify pinned sizes and SHA-256. |
| **Vocabulary** | `omarchy-dive voice vocabulary list\|add <term> [--sounds-like <words>]\|remove <term>` |
| **Dictation history** | `omarchy-dive voice history [search <q>] [--limit N] [--json]` · `omarchy-dive voice history clear --yes` — searchable bounded history (raw/final/processing metadata). |
| **Settings & transforms** | `omarchy-dive voice settings list\|get <key>\|set <key> <value>\|apply <file\|->` · `omarchy-dive voice commands init\|check\|trust` · `omarchy-dive voice migrate-hex` |
| **Audit history** | `omarchy-dive history [--limit N] [--json]` prints recent tool calls from the local redacted audit log (`$XDG_STATE_HOME/omarchy-dive/audit.jsonl`: tool name + coordinates/counts, never typed text or messages). |
| **Typed request** | `omarchy-dive ask "open the calculator"` — runs the same agent loop without voice. |
| **Status / health** | `omarchy-dive status --json` · `omarchy-dive voice status --json` · `omarchy-dive doctor` |
| **Provider management** | `omarchy-dive provider list [--json]` · `provider use <provider> [model]` · `provider test` |
| **HUD IPC** | `omarchy-shell -q dive refresh` / `close` / `update '<json>'` |
| **Confirmation gate** | On by default: risky task keywords pause for Allow/Deny and mid-task sensitive actions call `request_approval`. Set `"safety": { "requireConfirmation": false }` for full access (no prompts). Stop remains the emergency cancel. |

**Flow:** press **Super+D** → local engine listens (streaming Parakeet partials) → speak → pause ~1.4 s → engine returns the locally cleaned transcript → HUD shows the current action while the agent reads the screen and acts step by step → final message appears in the HUD for a few seconds (or call `finish` for results). Omarchy Dive never pastes the transcript into the focused app during listen.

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

Paths:

- **Daemon/provider config:** `~/.config/omarchy/dive.json` (override `OMARCHY_DIVE_CONFIG`).
- **Voice engine config:** `~/.config/omarchy/dive-voice.json` (override `OMARCHY_DIVE_VOICE_CONFIG`), owner-only 0600. The engine watches it and reloads safely between jobs, keeping the last good config on parse errors.
- **Models:** `$XDG_DATA_HOME/omarchy-dive/models` (default `~/.local/share/omarchy-dive/models`; override `OMARCHY_DIVE_DATA_DIR`), same flat layout and `.verified.json` receipts as Hex, cleanup bundle in `cleanup-v3/`.
- **History:** `$XDG_DATA_HOME/omarchy-dive/history.json` (0600, atomic writes).
- **Transforms:** `~/.config/omarchy/dive/` (`dive.config.ts`/`dive.config.js`, `dive.d.ts`, `AGENTS.md`, `tsconfig.json`); imports `@dive/commands` and legacy `@hex/commands`.
- **Runtime:** `$XDG_RUNTIME_DIR/omarchy-dive/` (`state.json`, `control.sock`, `voice.json`, `rewrite.json`; override runtime dir with `OMARCHY_DIVE_RUNTIME_DIR`; plugin state override `OMARCHY_DIVE_STATE_PATH`).

### Daemon config (`dive.json`)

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
    "startTimeoutMs": 10000,
    "stopTimeoutMs": 65000
  },
  "quick": { "cleanup": true }
}
```

- `reasoningEffort` (`low`/`high`/`max`) and the `x-opencode-session` header are only sent for `opencode`.
- `capture.mode`: `"monitor"` (default) or `"window"` (focused window only); pin a monitor with `"capture": { "monitor": "HDMI-A-1" }`.
- `safety.requireConfirmation`: **default `true`** — risky task keywords (send/email/delete/pay/...) pause for Allow/Deny and the model receives `request_approval` for sensitive actions. Set `false` to restore full access (no prompts; Stop remains emergency cancel). `safety.riskyKeywords` overrides the keyword list when the gate is enabled.
- `safety.blockedApps`: default list of password-manager apps (`keepassxc`, `bitwarden`, `1password`, `lastpass`, `protonpass`, `seahorse`, `kwallet`, `enpass`, `dashlane`). Screen capture is refused while the focused window matches a pattern (case-insensitive substring of Hyprland `class` or `initialClass` — never `title`). Set `[]` to disable.
- `voice.autoStopOnSilence`: default `true`; the engine's VAD/silence detector emits events and your client (daemon or CLI) calls stop after `silenceMs` of silence following speech. Raise `speechRmsThreshold` / `silenceRmsThreshold` for noisy rooms. Set `autoStopOnSilence: false` to require an explicit toggle every time.
- `voice.bargeIn`: default `true`; while a task runs the daemon keeps listening to engine events so `speech-start` aborts the running task immediately and dictates a new instruction ("stop"/"cancel"/"never mind" cancel it without calling the model). Requires `voice.autoStopOnSilence: true`. Set `false` in noisy rooms where background speech false-triggers.
- `voice.startTimeoutMs` / `voice.stopTimeoutMs`: startup/stop deadlines (defaults 10000/65000). Legacy top-level `hexStartTimeoutMs` / `hexStopTimeoutMs` are still accepted as fallbacks.
- `quick.cleanup`: default `true`; quick-write dictation runs through the local engine output pipeline (Cleanup Tagger v3, replacements, vocabulary, styles) with no cloud call. If the cleanup model is missing, downloading, or fails, the engine keeps the corrected transcript (fail-open, no cloud fallback). Set `false` or pass `--raw` to skip processing. `--rewrite` reads the primary selection (`wl-paste --primary`) with clipboard fallback, records a spoken instruction, and sends it to your configured provider before pasting plain text at the cursor via the clipboard-safe actuator.

Local OpenAI-compatible / LM Studio / vLLM example:

```json
{
  "provider": "openai-compatible",
  "apiBaseUrl": "http://127.0.0.1:1234/v1",
  "model": "local-vlm",
  "apiKeyEnv": ""
}
```

### Voice engine config (`dive-voice.json`)

```json
{
  "transcription": { "model": "parakeet_unified_en", "language": "en" },
  "transcription_device": "auto",
  "clean_up_what_i_say": true,
  "vocabulary": ["Omarchy", { "term": "Hyprland", "sounds_like": ["hiperland"] }],
  "vocabulary_boost": "normal",
  "dictation_processing": { "default_mode": { "name": "Global" }, "modes": [] },
  "history_retention": "week",
  "labs": {
    "spoken_formatting": true,
    "filler_words": true,
    "tech_words": true,
    "italian_cleanup": true,
    "dictation_style": true,
    "stop_phrase": true
  },
  "audio": {
    "microphone": null,
    "avoid_bluetooth_microphone": false,
    "release_microphone_while_idle": true
  }
}
```

- `transcription.model` defaults to `parakeet_unified_en` (Parakeet Unified English, streaming). Use `omarchy-dive voice model list` for the 21-model catalog and `voice model install <id>` / `voice model use <id>` to switch.
- `transcription_device`: `"auto"` (default), `"gpu"`, or `"cpu"`; `voice model devices` lists detected devices.
- `clean_up_what_i_say`: default `true`; runs the local Cleanup Tagger v3 ONNX bundle in `cleanup-v3/` for English. The engine auto-prepares the bundle on demand when cleanup is enabled (or via `POST /models/cleanup-v3/prepare`); `voice model install` manages the 21-model speech catalog. If the bundle is missing or fails, the pipeline keeps the corrected transcript fail-open.
- `vocabulary`: shared + per-mode terms, each a string or `{ "term": "...", "sounds_like": ["..."] }`; `vocabulary_boost` is `off`, `light`, `normal` (default) or `strong`. Manage with `voice vocabulary ...`.
- `dictation_processing`: `default_mode` and `modes` are mode objects (e.g. `{ "name": "Global" }`, with extra match fields preserved) that define global and per-application/window processing (replacements, vocabulary, styles, rewrite prompt). v1 matches application/window; callers may pass optional `browserHost`/`browserUrl` context, but Hyprland does not auto-detect browser URLs yet.
- `history_retention`: `off`, `day` (24h), `week` (7d), `month` (30d) or `forever`. History stores final/raw text and processing metadata, searchable via `voice history`; recording audio is not retained.
- Supported `labs` switches (Hex names/defaults): `spoken_formatting`, `spoken_symbols`, `filler_words`, `tech_words`, `italian_cleanup`, `dictation_style` (+ `dictation_style_choice`), `stop_phrase` (+ `stop_phrase_text`), `skip_short_rewrites`, `voice_prompt` (+ `voice_prompt_phrase`), `unload_idle` (+ `unload_idle_minutes`), `keep_microphone_open` (+ `keep_microphone_open_seconds`), `parakeet_ultra`, `vocabulary_spellings`, `sound_alike_vocabulary`. Unknown Hex labs keys are ignored; macOS/Windows-only, Meetings and Annotate switches are not ported.
- `audio`: microphone selection (`null` = system default), `avoid_bluetooth_microphone`, `release_microphone_while_idle`, listener/pre-roll options. Dive's silence auto-stop thresholds are sent from `dive.json` `voice` with each dictation start.
- AI rewrite: the engine calls the daemon's authenticated loopback rewrite callback, which forwards to your configured provider/model (a mode can override with a known provider prefix). If the callback is unavailable or fails, the engine keeps the processed transcript and records the fallback.

The engine's local API is loopback-only and authenticated with the discovery token (`voice.json`): `GET /health`, `/capabilities`, `/models`; `POST /models/{id}/prepare` (SSE), `/models/import`, `/models/{id}/rename|repair`, `DELETE /models/{id}`; `POST /transcriptions`, `/processing?process=global`, `/streams`, `/dictations`, microphone `/dictation/start|stop|cancel` and `GET /dictation/status`; `GET /events` (SSE). Requests require `Authorization: Bearer <token>`, a loopback Host, and bounded bodies; no CORS.

## MCP server

`omarchy-dive mcp` runs a stdio JSON-RPC MCP server so OpenCode or any MCP client can drive the desktop through Omarchy Dive's computer-use core.

Tools exposed: `screenshot`, `click`, `move_mouse`, `type_text`, `press_key`, `scroll`, `drag`, `open_app`, `wait`. Coordinates are pixels of the last screenshot — call `screenshot` first and again after actions.

```jsonc
// ~/.config/opencode/opencode.jsonc
"mcp": {
  "servers": {
    "omarchy-dive": { "type": "local", "command": ["omarchy-dive", "mcp"] }
  }
}
```

> These tools control your real mouse and keyboard without an approval gate. Only connect trusted MCP clients and keep an eye on what the agent does.

## Full access, privacy & safety

- **Voice stays local:** the Rust engine captures the microphone, runs Silero VAD, transcribes GGUF models on your machine via `transcribe.cpp`, runs the local Cleanup Tagger v3/replacements/vocabulary, and keeps history on disk. There is no cloud speech or cleanup fallback; only the transcript and screenshots needed for a task are sent to your configured provider. `--raw` and `voice transcribe` make no model/provider call at all.
- **Models download on demand:** speech and cleanup weights are fetched from pinned Hugging Face repositories and the pinned Hex release into `$XDG_DATA_HOME/omarchy-dive/models`, verified by size and SHA-256, and never committed or bundled. Their licenses are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). If the cleanup model is missing or fails, dictation keeps the corrected transcript (fail-open).
- **Daemon ↔ engine traffic stays on the loopback interface:** the engine listens on `127.0.0.1` with bearer-token auth (token in owner-only `voice.json`, mode 0600), loopback Host checks, bounded bodies and no CORS. Config/history/discovery files are owner-only; audio, transcripts, typed text and credentials are never logged.
- **Screenshots** of your monitor (or focused window with `capture.mode: "window"`) are sent to the configured AI provider. Default OpenCode Go is cloud; use `ollama` / local `openai-compatible` to keep screen data local. Screenshots stay in memory/temp files and are never written to history.
- **Quick write** sends no screenshots: cleanup/replacements run locally. Only `--rewrite` sends the transcript/instruction and selected/copied text to your configured provider; `--raw` and ordinary dictation stay local.
- **Confirmation gate is on by default:** risky task keywords pause for Allow/Deny, and the model is instructed to call `request_approval` before sending messages/emails, deleting, paying, submitting forms, entering credentials, or anything irreversible. Set `"safety": { "requireConfirmation": false }` to restore full access: there is no Allow/Deny prompt and the agent is told it has full permission to complete every step autonomously — treat that like handing a model your mouse and keyboard.
- **Always in control:** press **Super+Alt+X**, click the HUD **Stop** button, or run `omarchy-dive stop` to abort immediately (cancels listening or a running task). Max 30 steps per task; the HUD also closes and stops the task on session lock.
- **No sandbox, no shell tool:** Omarchy Dive has mouse/keyboard control and can launch apps (`open_app`); launched apps can do anything you can, and prompt-injection from on-screen content is a real risk.
- **Policy-level gate:** the keyword/approval gate (`omarchy-dive confirm` / `deny` or HUD buttons) and `request_approval` are policy-level/model-mediated, not a kernel sandbox.
- **Credentials** are never written to logs or state. `secret-tool` receives only fixed lookup arguments; provider keys are read from the sources above at runtime.
- **Password-manager guard:** screen capture is refused before `grim` runs while the focused window matches `safety.blockedApps` (defaults include keepassxc, bitwarden, 1password, lastpass, protonpass, seahorse, kwallet, enpass, dashlane; matched case-insensitively on Hyprland `class`/`initialClass`, never `title`).
- **Local audit log:** each tool call is appended to `$XDG_STATE_HOME/omarchy-dive/audit.jsonl` as a redacted summary (tool name + coordinates/counts — never typed text, final messages, transcripts or credentials); inspect it with `omarchy-dive history [--limit N] [--json]`. Voice-only history is separate under `omarchy-dive voice history`.
- **Non-destructive migration:** Hex migration never modifies or deletes `~/.local/share/hex` or `~/.config/hex`; any overwritten Omarchy Dive file is backed up first.
- **Know where data goes:** `omarchy-dive doctor` prints a `data-flow` check naming the configured provider endpoint and whether it is local (`localhost` / `127.0.0.1`) or cloud; the installer prints the same notice.

## Limitations

- **Omarchy only:** Arch Linux + Hyprland/Wayland + Quickshell `omarchy-shell` 4.6+; no X11, other distros, macOS, or Windows. Hex's macOS/Windows/Apple host code is intentionally not ported.
- **v1 voice modes:** global + app/window modes only. Optional caller-supplied `browserHost`/`browserUrl` context is accepted by the engine API, but there is no automatic browser URL/host lookup on Hyprland (no browser extension, remote debugging, or AT-SPI integration); website-only modes are a later enhancement.
- **Not included from Hex:** Meetings (recording, diarization, notes, calendar, transcript MCP), Annotate/Screenshots/OCR, the Rune desktop UI, updater, mobile apps, sound effects, and live input-method typing are out of scope.
- **Source-build packaging (v1):** the engine builds from source with `rust`, `cmake`, `clang`, `vulkan-headers`, `spirv-headers` and `shaderc` (or CPU-only via `OMARCHY_DIVE_ENGINE_CPU_ONLY=1`). There are no prebuilt downloads/AUR/release artifacts yet; prebuilt packaging is planned later. The installer never falls back to Hex.
- **Model/cleanup downloads:** a speech model must be installed before dictation (`omarchy-dive voice model install <id>`; the default Parakeet Unified English model is ~700 MB; migration reuses verified Hex weights). Cleanup needs the `cleanup-v3` bundle downloaded on demand; without it, or on failure, dictation keeps the corrected transcript (fail-open). Weights are not sold or shipped here; each model carries its own upstream license.
- **No Omarchy dictation backend coupling:** Dive manages its own microphone capture and transcript pipeline; Omarchy's built-in voice/dictation tools are unaffected and not required.
- **Single monitor capture:** focused monitor by default or one pinned `capture.monitor`; mixed-DPI multi-monitor layouts are not comprehensively tested. Optional window-only capture covers the focused window.
- **Stepwise screenshots, not video:** non-streaming chat completions with one fresh screenshot per step (not Skydive-style continuous video/audio streaming).
- **Mic tuning:** auto-stop uses Silero VAD plus RMS thresholds tuned on a local USB mic. Adjust `voice.speechRmsThreshold` / `voice.silenceRmsThreshold` / `voice.silenceMs` in `dive.json`, or choose a microphone and audio listeners in `dive-voice.json`.
- **Barge-in latency:** partial speech is not sent as agent input — speaking aborts the running task immediately, but the new instruction starts only after you pause (`voice.silenceMs`). Raise `voice.speechRmsThreshold` or set `voice.bargeIn: false` if background audio false-triggers.
- **Quick-write plain text:** rewrite replaces the selection/copied text as plain text (formatting is lost); terminals and password fields remain the app's responsibility; selection reading requires `wl-paste` (already a runtime requirement).
- **English HUD strings:** `plugin/i18n/en.json` currently ships English only; Omarchy’s 49 other locales fall back to English.
- **Third-party identity:** plugin id `rh0kzy.dive`; upstream first-party `omarchy.dive` / `omarchy dive` packaging is pending maintainer acceptance. This repository is currently private.
- **Safety gate is policy-level:** see [Full access, privacy & safety](#full-access-privacy--safety); it is on by default for risky keywords/approvals (opt-out full access available), not a kernel sandbox, and Stop is the emergency cancel.

## Build & development

There is no TypeScript compile step: the daemon/CLI execute directly under Bun and the HUD is QML loaded by `omarchy-shell`. The voice engine is a Rust crate under `engine/`, built with Cargo.

```bash
# from the repo root
bun test                         # offline Bun unit tests (docs, config, daemon, installer, …)
bun run test:engine              # cargo test --manifest-path engine/Cargo.toml (offline engine tests)
bash scripts/build-engine.sh     # cargo release build with pinned transcribe.cpp flags (or: bun run engine:build)
omarchy plugin validate .        # manifest + plugin layout check
bun run src/cli.ts doctor        # environment + engine + provider + plugin checks
bun run src/cli.ts daemon        # foreground daemon for debugging
omarchy plugin list --json       # verify rh0kzy.dive is enabled
omarchy-shell -q dive refresh    # reload HUD state from disk
```

- **Offline tests by default:** Bun tests use fake voice clients; engine tests use a fake transcriber/capture and temporary directories with no real microphone, network, or model download. Live service restarts, real microphone captures, and installs need explicit approval.
- **Try changes without installing:** edit files in `plugin/` and copy to `~/.config/omarchy/plugins/rh0kzy.dive/plugin/` (shell hot-reloads plugin files; if a cached component does not update, `omarchy restart shell`). The running daemon executes `src/` directly, so `systemctl --user restart omarchy-dive.service` picks up code changes. Rebuild the engine and copy `engine/target/release/omarchy-dive-voice` (or restart `omarchy-dive-voice.service` after `scripts/install.sh` copies it); `OMARCHY_DIVE_VOICE_BIN` overrides the binary for dev/tests.
- **Custom paths for development:** `OMARCHY_DIVE_CONFIG=/tmp/dive.json`, `OMARCHY_DIVE_RUNTIME_DIR=/tmp/omarchy-dive`, `OMARCHY_DIVE_STATE_PATH=/tmp/omarchy-dive/state.json`, `OMARCHY_DIVE_VOICE_CONFIG=/tmp/dive-voice.json`, `OMARCHY_DIVE_DATA_DIR=/tmp/omarchy-dive-data`, `OMARCHY_DIVE_VOICE_DISCOVERY=/tmp/omarchy-dive/voice.json`.
- **Install/uninstall:** `bash scripts/install.sh` / `bash scripts/uninstall.sh` (uninstall removes services including `omarchy-dive-voice.service` and the installed engine binary, plugin, templates, desktop entry and dock pin; keeps config, models, history and Hex files).
- **Installer tests:** `tests/installer.test.ts` exercises install/uninstall in a temporary HOME with stub `omarchy`/`systemctl`/`omarchy-shell` binaries and a stub engine (`OMARCHY_DIVE_VOICE_BIN`) — no live session changes or Rust build. `tests/migrate-hex.test.ts` uses temporary Hex fixtures; `tests/docs.test.ts` checks README/docs/licensing stay free of Hex runtime requirements.

## Project layout

```text
manifest.json                 Omarchy shell plugin manifest (id rh0kzy.dive, panel, keepLoaded)
plugin/
  Dive.qml                    HUD panel: OverlayWindow, shaded tall D Shape + animated sheen, pill, Stop, annotations
  i18n/en.json                HUD strings (Commons.Translations)
  assets/omarchy-dive.svg     transparent fallback mark (#7d82d9 → #a499cc gradient)
  assets/omarchy-dive.svg.tpl Omarchy icon template ({{ icon_main }} → {{ icon_main_end }})
engine/                       Rust voice engine crate (package omarchy-dive-voice)
  Cargo.toml / Cargo.lock     pinned dependencies (transcribe-cpp, tract-onnx, rquickjs, cpal, …)
  src/                        models, transcription, audio, dictation/cleanup, transforms, history, server
  UPSTREAM.md / LICENSE.hex   Hex upstream commit/version/module map + MIT license
src/
  cli.ts                      omarchy-dive CLI router (including `voice`)
  config.ts                   dive.json schema/defaults, provider presets, paths
  voice-engine.ts             discovery/auth/HTTP/SSE client for omarchy-dive-voice
  voice-cli.ts / voice-config.ts  `omarchy-dive voice` commands + dive-voice.json helpers
  context.ts                  active window application/title context (Hyprland)
  provider.ts / provider-cli.ts  credential discovery + /models check + provider commands
  openai.ts / anthropic.ts / chat.ts  protocol adapters + dispatcher
  agent.ts / tools.ts / actuator.ts  capture → model → tools loop, schemas, execution
  screen.ts / voice.ts        capture; stop-phrase helpers
  daemon.ts / state.ts        state machine, control socket, atomic state
  doctor.ts                   Omarchy/plugin/engine/provider/tool checks
  mcp.ts / mcp-tools.ts       stdio MCP server + tool layer
bin/omarchy-dive              Bun CLI wrapper
systemd/omarchy-dive.service.in
systemd/omarchy-dive-voice.service.in
scripts/                      install.sh, uninstall.sh, build-engine.sh, migrate-hex.ts, hypr-bindings.lua
docs/                         omarchy-guide.md, e2e.md, upstream-pitch.md, superpowers/{specs,plans}
docs/assets/                  Omarchy logo/icon + Dive logo for docs
tests/                        offline tests (config, provider, adapters, agent, daemon, tools, mcp, installer, docs, …)
THIRD_PARTY_NOTICES.md        Hex/transcribe.cpp/Silero/Cleanup Tagger + model license attributions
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
- **Voice engine** adapted from [Hex](https://github.com/anomalyco/hex) by Christopher Langton (MIT, commit `13901d721779c2f3f61764520f1e4f24e94a5374`, v3.9.0); see [`engine/UPSTREAM.md`](engine/UPSTREAM.md) and [`engine/LICENSE.hex`](engine/LICENSE.hex).
- **Third-party components:** `transcribe.cpp`/ggml (MIT), Silero VAD (MIT), Cleanup Tagger v3 (Apache-2.0, fine-tuned from ModernBERT-base). Downloaded speech models carry their own upstream licenses (e.g. NVIDIA Open Model License for Parakeet Unified English; CC BY 4.0 for Parakeet v2/v3). Full notices are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
- Built on [Quickshell](https://quickshell.org/), [Hyprland](https://hyprland.org/), [Omarchy](https://omarchy.org/), Bun, and the Omarchy Voice/agent conventions.
- **License:** [MIT](LICENSE).

## Documentation

- [`docs/omarchy-guide.md`](docs/omarchy-guide.md) — how Omarchy 4.6 works: command groups, plugin system, AI/voice/models layer, bundled skills, capabilities and limits, Omarchy Dive compatibility audit.
- [`docs/e2e.md`](docs/e2e.md) — end-to-end verification log (unit tests, live install, HUD render/Stop/Allow-Deny, theme logo, full-access mode, local voice engine migration).
- [`docs/superpowers/specs/2026-12-18-absorb-hex-voice-design.md`](docs/superpowers/specs/2026-12-18-absorb-hex-voice-design.md) — approved design for the local voice engine extracted from Hex.
- [`docs/superpowers/plans/2026-12-18-absorb-hex-voice.md`](docs/superpowers/plans/2026-12-18-absorb-hex-voice.md) — implementation plan for absorbing the Hex voice stack.
- [`docs/superpowers/specs/2026-12-18-omarchy-dive-design.md`](docs/superpowers/specs/2026-12-18-omarchy-dive-design.md) — original Omarchy Dive design spec.
- [`docs/superpowers/plans/2026-12-18-omarchy-dive.md`](docs/superpowers/plans/2026-12-18-omarchy-dive.md) — original implementation plan.
- [`docs/upstream-pitch.md`](docs/upstream-pitch.md) — draft proposal for first-party Omarchy inclusion (`omarchy.dive` / `omarchy dive`); **not posted yet**.
- [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) — Hex, transcribe.cpp, Silero VAD, Cleanup Tagger and model license attributions.

<p align="center"><sub>Made for Omarchy · voice → screen → action</sub></p>
