# Omarchy 4.6 — how it works, its skills, what it can and cannot do

Verified on this machine on 2026-12-18: Omarchy `4.6.0.r9510.g94e09f0-1`, Hyprland/Wayland, Quickshell shell (`omarchy-shell`), Bun not shipped by Omarchy (present via mise; `bun` is in Arch `extra`), Hex as the configured dictation backend at verification time (Omarchy Dive now ships its own local voice engine and no longer requires Hex), `opencode` as the configured default agent.

## 1. What Omarchy is

Omarchy is not a distribution built from scratch: it is an opinionated, automated layer on top of **Arch Linux**, **Hyprland (Wayland)**, and **Quickshell** (`omarchy-shell`), plus a large, self-documenting `omarchy` command surface and an "agentic" layer for AI coding agents and voice control.

- `/usr/share/omarchy/` is owned by the Omarchy package and is **read-only for users** (edits are overwritten by `omarchy update`). It contains `bin/` (all `omarchy-*` commands), `config/` defaults, `default/` system defaults and bundled agent skills, `shell/` (Quickshell shell + built-in plugins), `themes/`, `install/`, `migrations/`.
- User configuration lives in `~/.config/`: `~/.config/hypr/`, `~/.config/omarchy/shell.json`, `~/.config/omarchy/plugins/<id>/`, `~/.config/omarchy/hooks/`, `~/.config/omarchy/agents/`, terminal configs, etc.
- `omarchy` is a router that scans metadata headers (`# omarchy:summary=...`, `# omarchy:group=...`) from `/usr/share/omarchy/bin/` and `/usr/bin/`. Commands are invoked as `omarchy <group> <action>`; `omarchy commands --json` is the machine-readable catalogue.
- Updates go through `omarchy update` with Btrfs/snapshot integration; `omarchy snapshot`, `omarchy reinstall`, `omarchy refresh` handle rollback and reset flows.

## 2. What Omarchy can do (capability map)

The command groups (from `omarchy --help`):

| Area | Groups / tools | What it does |
|---|---|---|
| Desktop | `hyprland`, `monitor`, `display`, `device`, `bar`, `dock`, `osd`, `toggle`, `theme`, `font`, `icons`, `branding`, `capture`, `transcode`, `camera` | Hyprland windows/monitors/workspaces/bindings, bar & dock layout, themes/fonts/icons/backgrounds, screenshots, screen recording, OCR/QR capture, display scaling, night light, idle/lock |
| System | `update`, `snapshot`, `pkg`, `install`, `remove`, `security`, `system`, `power`, `powerprofiles`, `network`, `bluetooth`, `audio`, `dns`, `tailscale`, `disk`, `drive`, `hibernation`, `kernel`, `boot`, `rollcall`, `hw`, `setup`, `language`, `region`, `default` | Package management (pacman/AUR/curated installers), updates/snapshots, sudo/passwords/fingerprint/SSH, power profiles, networking, Tailscale, hardware detection, default apps/terminal/editor/dictation/agent, system language and locale |
| Apps & media | `launch`, `webapp`, `tui`, `menu`, `notification`, `reminder`, `weather`, `phone`, `windows`, `openclaw` | App launchers, installable web apps and TUI wrappers, menus, notifications, reminders, weather, Android phone control (`omarchy phone`), Windows VM helpers |
| Automation | `plugin`, `hook`, `shell`, `dev`, `ascii`, `games`, `migrate`, `channel`, `cmd` | Shell plugins, event hooks, shell IPC, dev tools, game launchers |
| AI layer | `agent`, `models`, `voice`, `dictation`, `voxtype` | Coding-agent launcher/accounts, local models, full-duplex voice assistant, dictation backends |
| Messaging | `authenticated` | Checks which accounts/integrations the machine is signed into |

### AI agent layer (`omarchy agent`)

- Launches the default coding agent (`omarchy default agent` — currently `opencode` on this machine) in a terminal, with `--inline`, `--pick`, `--agent <id>`, `--provider <fireworks|openrouter|deepseek|minimax|synthetic|zai>`, `--local-model <recipe>`, `--session`, `--continue`, `--app-id`.
- **Accounts**: `omarchy agent account add <agent>` signs into subscriptions and pay-as-you-go providers: `claude`, `codex`, `grok`, `gemini` via `agy` (Antigravity), `opencode`, `copilot`, `cursor`, `muse`, `openrouter`, `deepseek`, `fireworks`, `minimax`, `synthetic`, `zai` (full list in `omarchy agent --help`). `account list/remove/rename/use/threshold/copy` manage them.
- **Usage panel**: built-in bar plugin `omarchy.agents` shows limits, balances, spend, local model state for every agent/provider; data is written under `~/.local/state/omarchy/agents/usage/` by `omarchy-agent-usage-update`.
- **Instructions & skills**: `omarchy agent instructions` links every harness's global instructions to `~/.agents/AGENTS.md`; `omarchy agent skills-link` wires bundled skills into harnesses.
- **UI production**: `omarchy agent make <theme|plugin|app|game>` starts the default agent on that task; `omarchy agent look <app|page|plugin|theme>` renders a screenshot offscreen and reports QML/console errors.
- **Browser control**: `omarchy agent browser` drives a Chromium browser it owns (`open`, `controls`, `press`, `type`, `key`, `scroll`, `read`, `tabs`, `screenshot`, `dialog`, …). It works page-level and can operate while hidden.
- **Computer control**: `omarchy agent computer` lists windows/monitors, reads a window's accessibility tree (`controls`, `read`), presses/fills controls by name or number, types keys, clicks/drags/scrolls/moves the pointer, takes window/monitor/region screenshots, and launches apps. It has its own hidden desktop (`launch`, `show`, `hide`, `ask`, `borrow`) and can target the person's screen with `--foreground`. It relies on AT-SPI accessibility (Qt/Firefox publish by default; Chromium/Electron need `--force-renderer-accessibility`; terminals/XWayland often publish nothing) and falls back to pointer coordinates on screenshots. No LLM is built into it — it is the action layer for agents.
- **Crash diagnosis**: `omarchy agent crash <pid>` (and the `omarchy-diagnose-crash` skill) analyzes systemd-coredump cores.
- **Local models**: `omarchy models use|list|status|start|stop|update|remove|share|pair|network|logs|link` runs open models on this machine, shares them over Tailscale, pairs machines, and feeds agents and voice (`--local-model`).

### Voice (`omarchy voice`)

Omarchy 4.6 ships its own full-duplex voice mode: local audio stack (PipeWire AEC, VAD), local voice model (STT/TTS via `omarchy models`), a router, and a Quickshell HUD (`omarchy.voice` panel plugin, overlay effects `halo`/`ribbons`, custom effects in `~/.config/omarchy/voice/effects/`).

- **Brains** (`omarchy voice brain`):
  - `local` (default): local model/router.
  - `agent <claude|codex|agy> [model]`: uses a signed-in coding-agent subscription as the brain.
  - `api <openrouter|openai|anthropic|google> <model>`: OpenAI-compatible cloud endpoints. API keys are stored in the desktop keyring via `secret-tool` under `service=omarchy-voice`, `provider=<provider>`.
  - Key storage: `omarchy voice brain key <provider>` prompts on a terminal and stores in the keyring.
- **HUD**: `omarchy.voice` reads `$XDG_RUNTIME_DIR/omarchy-voice/state.json` (`phase`, `user_text`, `assistant_text`, `confirmation`, etc.); `omarchy-shell -q voice close` closes it; confirmation prompts use `WlrKeyboardFocus.Exclusive` while active.
- **Desktop actions**: local desktop reflexes (open apps, media/volume/brightness/window/workspace/theme/timer) run locally. `use_computer` (driving apps via `omarchy agent computer`) is only enabled when the brain is a **local safe endpoint** (`_is_safe_local_endpoint`) and not a cloud provider; cloud API brains do not get desktop control, and the `see_screen` tool is restricted (explicit screen requests only). Destructive actions go through confirmation (`omarchy voice confirm-destructive-actions`).
- **Limits**: voice supports only four API providers (via their OpenAI-compatible endpoints), three subscription agent brains, and local models. It is speech-first, not a general vision computer-use agent loop.

### Dictation

`omarchy dictation start|stop|toggle` runs the backend selected with `omarchy default dictation` (`hex`, `superwhisper`, `voxtype`). The Hex adapter (`omarchy-dictation-hex`) uses `hex dictation stop --print` to get text and pastes it through `omarchy-clipboard-paste-text --universal` (Ctrl+Shift+V in terminals). Superwhisper/Voxtype adapters simply trigger the apps (they type/paste themselves).

Omarchy Dive does not use this path: it ships its own local voice engine (`omarchy-dive-voice`, extracted from Hex) for microphone capture, Silero VAD, transcription, cleanup and history, and does not require Omarchy's dictation default to point at any particular backend.

## 3. Bundled agent skills

These are Markdown instruction bundles in `/usr/share/omarchy/default/agents/skills/<name>/SKILL.md`, linked into agent harnesses by `omarchy agent instructions` / `skills-link`. They are guidance for agents, **not** runtime capabilities or permissions; the capabilities are the commands they describe.

| Skill | Purpose |
|---|---|
| `omarchy` | End-user customization: configs in `~/.config/`, keybindings, themes, bar/dock/widgets, plugins, hooks, apps, capture, system commands. Enforces read-only `/usr/share/omarchy` and hooks/plugin patterns. |
| `omarchy-browser` | Use `omarchy agent browser` to read and operate web pages. |
| `omarchy-computer` | Use `omarchy agent computer` to see and operate apps (windows, controls, read, press, type, keys, click, drag, screenshots, own desktop vs `--foreground`). |
| `omarchy-contribute` | Route reports to `omacom/omarchy`: verified bugs → GitHub issues, feature ideas → Discussions suggestions; requires user approval and `gh` auth. |
| `omarchy-diagnose-crash` | Diagnose segfaults/aborts from systemd-coredump cores. |
| `omarchy-make-app` | Build Omarchy-style C++/Qt Quick desktop apps (scaffold, theme, i18n, offscreen tests). |
| `omarchy-make-game` | Build single-file three.js browser games under `~/Games/vibes/`. |
| `omarchy-make-plugin` | Build Omarchy Quickshell shell plugins (`bar-widget`, `popup`, `panel`, `overlay`), manifest, validate, visual test, bar placement. |
| `omarchy-make-theme` | Build themes (colors.toml + wallpapers), preview with `look theme`. |
| `omarchy-phone` | Operate an Android phone with `omarchy phone`. |

## 4. The shell plugin system

All bar widgets, notifications, menus, overlays, panels and services run inside one long-lived Quickshell process (`omarchy-shell`). A plugin is a folder under `~/.config/omarchy/plugins/<plugin-id>/` containing `manifest.json` and QML.

- **Kinds and required entry points**:
  - `bar` → `entryPoints.bar` (replaces the whole bar)
  - `bar-widget` → `entryPoints.barWidget` (adds a widget; `barWidget` block describes `displayName`, `description`, `category`, `allowMultiple`, `defaultSection`)
  - `menu` → `entryPoints.menu`
  - `overlay` → `entryPoints.overlay`
  - `panel` → `entryPoints.panel` (loaded on demand; `keepLoaded: true` mounts it at startup like `omarchy.voice` and `omarchy.osd`)
  - `service` → `entryPoints.service` (mounted at startup)
- **Manifest schemaVersion 1 required fields**: `id`, `name`, `version`, `kinds`, `entryPoints`; optional `author`, `license`, `description`, `keepLoaded`, `barWidget`.
- **Namespaces**: IDs starting with `omarchy.` are reserved for first-party plugins shipped in `/usr/share/omarchy/shell/plugins/`. Third-party plugins use `username.plugin` (e.g. `navjottomer.sysmon`, `io.github.rajesh-bandi.music-flow`). Third-party plugins cannot run `omarchy <group>` commands unless packaged as an `/usr/bin/omarchy-*` binary with metadata (scanned by the router), and the `omarchy.*` ID requires upstream acceptance.
- **Validation** (`omarchy plugin validate <dir>`): JSON manifest with `schemaVersion == 1`, valid id (regex, no `..`, not `omarchy.*`), non-empty `kinds`, each kind's entry point present, safe relative entry-point paths that exist, no symlinks anywhere in the plugin folder (except `.git`), `barWidget.defaultSection` valid.
- **Install / lifecycle**:
  - `omarchy plugin add <git-url> [--enable] [--section <left|centerBegin|center|centerEnd|tray|right>] [--before|--after <id>] [--yes]` clones the repo into a temp dir, validates it, moves it to `~/.config/omarchy/plugins/<id>/`, and rescans. Refuses to overwrite an existing id.
  - `omarchy plugin clone <first-party-id>` clones a built-in into your own namespace; `omarchy plugin enable|disable <id> [placement]`, `list [--json]` (fields: `id`, `name`, `kinds`, `enabled`, `active`, `canDisable`, `firstParty`, `clonedFrom`), `remove`, `update`.
  - Non-bar plugins live in `shell.json`'s `plugins[]` once enabled; bar widgets in `bar.layout.<section>[]`; first-party non-bar plugins are enabled unless in `disabledPlugins[]`.
  - Saving any plugin file hot-reloads it; `omarchy-shell shell reloadPlugins` forces a reload; `omarchy-shell -q <target> <method> ...` talks to a plugin via `ShellIpc { target: "..." }`.
  - `omarchy agent look plugin <dir> [--set key=value]` renders a plugin offscreen with the current theme and prints QML errors.
- **Rules for third-party plugin code**:
  - Theme live via `import qs.Commons` (`Commons.Color.background/foreground/accent/urgent/...` read from `~/.local/state/omarchy/current/theme/colors.toml`) and `qs.Ui` components (`WidgetButton`, `PopupCard`, `Panel`, `OverlayWindow`, `KeyboardPanel`).
  - Motion via `Style.duration(ms)` and `Style.easeOut` / `Easing.OutCubic`, 180 ms in / 120 ms out max, respect reduced motion.
  - Translations: `Commons.Translations { directory: Qt.resolvedUrl("i18n") }` reading flat JSON files (`en.json`, `<code>.json`); 50 Omarchy locales fall back to base language then `en.json`; use `Commons.I18n.formatNumber`; support RTL/mirroring where relevant.
  - UI safety: use `textFormat: Text.PlainText` for any untrusted text (network/file/IPC/state data); treat QML text as rich text by default. Bound/validate data.
  - Never edit `/usr/share/omarchy`; never add symlinks to plugin folders.

## 5. What Omarchy cannot do / boundaries

- **No persistent changes under `/usr/share/omarchy/`.** Any edit is overwritten by `omarchy update`; customization belongs in `~/.config/`.
- **Arch + Hyprland/Wayland only.** No X11, Debian/Fedora, macOS, or Windows support. Omarchy commands assume Hyprland (`hyprctl`), Wayland (`grim`, `wl-clipboard`, `ydotool`/uinput), Quickshell, systemd user session, and Arch packages.
- **Shell plugins are unsandboxed QML/JS in a long-lived trusted process.** They are not native binaries; installing a third-party plugin runs arbitrary code with the user's session privileges. `omarchy plugin add` warns about this. There is no official plugin marketplace/store — install is by git URL or manual folder.
- **`omarchy.*` IDs and `/usr/share/omarchy/bin/omarchy-*` commands are first-party only.** A third-party project must use `<user>.<name>` and its own CLI binary; `~/.local/bin/omarchy-dive` is not picked up by the `omarchy` router (it only scans `/usr/share/omarchy/bin` and `/usr/bin`). `omarchy dive` would require either an upstreamed command or a package installing a metadata-tagged `/usr/bin/omarchy-dive`.
- **Upstream acceptance is manual.** Feature ideas go to GitHub Discussions suggestions on `omacom/omarchy` (verified bugs to issues); inclusion requires maintainer (DHH/omacom) approval, code in `omacom/omarchy` (shell plugins/commands) and packaging in `omacom/omarchy-pkgs`. There is no automatic plugin inclusion in updates.
- **Omarchy Voice is not a general computer-use agent.** Cloud API brains are limited (no `use_computer`; only local safe endpoints get desktop control); brain choices are local, three CLI agent subscriptions, or four OpenAI-compatible API providers; no native Anthropic Messages/Gemini APIs; no multi-step screenshot-vision tool loop beyond its local computer tools.
- **`omarchy agent computer` is not a vision model.** It is an accessibility-tree + pointer automation CLI. Many apps expose no controls (XWayland, terminals, Chromium without accessibility flag); it cannot read notifications/launcher; it has no sandbox; destructive-action safety is policy/confirmation, not kernel enforcement.
- **Omarchy models need capable hardware.** Local model recipes depend on GPU/RAM; sharing across machines needs Tailscale pairing. Cloud providers receive screenshots/prompts.
- **No streaming video computer-use** (no Skydive-style continuous WebRTC video + audio-in loop) in Omarchy or Omarchy Dive today.
- **Omarchy manages no arbitrary user commands or aliases** beyond `~/.bashrc`/terminal config; hooks only fire for fixed events (`theme-set`, `font-set`, `post-boot`, `post-update`, `battery-low`, `pre-refresh-pacman`).

## 6. Where Omarchy Dive fits today (gap audit)

Omarchy Dive already is Omarchy/Hyprland-only in practice: `hyprctl`, `grim`, `ydotool`, Quickshell, `wl-clipboard`, a local Rust voice engine (`omarchy-dive-voice`, extracted from Hex), systemd user units, Hyprland bindings. The gaps for a truly Omarchy-native plugin are:

| Area | Today | Omarchy-native target |
|---|---|---|
| Identity | `opendive` package/bin/desktop/service/config `~/.config/opendive/` | Omarchy-branded name, `~/.config/omarchy/dive.json`, `$XDG_RUNTIME_DIR/omarchy-dive/`, plugin id `rh0kzy.dive` (upstream `omarchy.dive`) |
| HUD | standalone Quickshell config (`qs -p hud`) + `opendive-hud.service`, fixed Skydive palette | Omarchy shell `panel` plugin (`keepLoaded: true`) rendering inside `omarchy-shell`, `Commons` theme tokens, `Translations` i18n, `ShellIpc`, validated by `omarchy plugin validate` and visually checked |
| AI providers | `opencode` (OpenCode Go), `openai-compatible`, `ollama`; key from env or OpenCode account | OpenAI-compatible presets + native Anthropic Messages adapter; credentials discovered from env, Omarchy voice keyring (`secret-tool service omarchy-voice`), `~/.config/omarchy/agents/*.json`, OpenCode auth export, config `apiKeyEnv`; `provider list/use/test` CLI |
| Voice/dictation | raw `hex` commands + external VAD watcher | local Rust voice engine (`omarchy-dive-voice`, extracted from Hex) with Silero VAD, local STT/Cleanup Tagger, vocabulary, history and API; required engine/service/model checks in doctor; no Hex backend or external VAD helper dependency; migrates Hex models/settings/history/transforms non-destructively |
| Installer | links bin, systemd services, desktop entry, dock pin, asks user to edit bindings | installs shell plugin into `~/.config/omarchy/plugins/rh0kzy.dive/`, enables via `omarchy plugin enable`, migrates old config, removes old HUD service, keeps user editing bindings snippet |
| Safety/privacy | keyword gate + model `request_approval` + Stop | keep, document alongside Omarchy Voice's destructive-action confirmations; one consent UX in HUD |
| MCP | `opendive mcp` stdio server | rename to `omarchy-dive mcp`, update docs/wiring |
| Upstream | private repo, no pitch | public repo rename, release, AUR/packaging, omacom/omarchy Discussion proposal + PR after user approval |

## 7. Practical commands reference

```bash
omarchy commands --json                 # full machine-readable command catalogue
omarchy plugin list --json              # plugins with enabled/active/firstParty
omarchy plugin validate <dir>           # plugin manifest/layout check
omarchy agent look plugin <dir>         # render plugin UI offscreen, report QML errors
omarchy-shell -q <target> <method> ...  # IPC to a shell plugin
omarchy voice brain                     # current brain + supported routes
omarchy voice brain api openrouter <model>
omarchy voice brain key openrouter      # store key in keyring (secret-tool service omarchy-voice)
omarchy default dictation               # current dictation backend (hex here)
omarchy default agent                   # current default coding agent (opencode here)
omarchy dock pin <desktop-id>           # pin an app to the dock
omarchy hook install <type> <script>    # install event hook
omarchy pkg add <pkg>                   # install Arch packages (curated installers first)
```
