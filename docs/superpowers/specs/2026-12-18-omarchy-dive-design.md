# Omarchy Dive — Omarchy-native OpenDive design (proposed)

Date: 2026-12-18
Status: **proposed — awaiting user approval (no code written yet)**
Author: OpenCode session (DeepSeek V4.1 Flash 1214) + Aymen
Research: `docs/omarchy-guide.md` (verified on Omarchy 4.6.0.r9510.g94e09f0-1)

## Intent

Turn OpenDive into **Omarchy Dive**, an assistant that exists only for Omarchy: renamed and packaged as an Omarchy shell plugin with a Bun daemon, and able to use any AI API the user already works with (their own keys, Omarchy Voice keyring keys, Omarchy agent/OpenCode accounts, or local endpoints).

The project stops being a generic Wayland tool that happens to run on Omarchy. It becomes an Omarchy component installable with `omarchy plugin add` (HUD) + installer/AUR (daemon/CLI), prepared for a first-party pitch to Omarchy's maintainer (`omacom/omarchy`).

## Goals

1. **Rename and rebrand** OpenDive → **Omarchy Dive** (`omarchy-dive`):
   - UI name: `Omarchy Dive`; package/bin/CLI: `omarchy-dive`; repo: `omarchy-dive`.
   - Plugin id: `rh0kzy.dive` now (third-party namespace required by `omarchy plugin validate`); becomes `omarchy.dive` only if accepted upstream.
   - Config: `~/.config/omarchy/dive.json` (Omarchy-style, next to `voice.json`, `agents/`); runtime: `$XDG_RUNTIME_DIR/omarchy-dive/{state.json,control.sock}`; env prefix `OMARCHY_DIVE_*`.
   - Migrate existing `~/.config/opendive/config.json`, service units, desktop entry, dock pin, MCP snippet.
2. **Make it exclusively Omarchy-native**:
   - Drop any pretense of generic Linux support; doctor requires `omarchy` CLI and checks Omarchy 4.6+ plugin support, `omarchy-shell` ping, plugin enabled, Hyprland, ydotool, grim, wl-clipboard, Hex, parec, and that `omarchy default dictation` is `hex`.
   - Keep Hyprland/grim/ydotool/Hex/parec as the runtime (they are Omarchy's stack); use Omarchy commands for integration (`omarchy plugin enable`, `omarchy-dock pin`, notifications, version).
3. **Ship as a real Omarchy shell plugin**:
   - Root `manifest.json` (schemaVersion 1) and `plugin/Dive.qml` (`kinds: ["panel"]`, `keepLoaded: true`, entry point `plugin/Dive.qml`) so the whole repo is installable with `omarchy plugin add <git-url>`.
   - HUD becomes an Omarchy Quickshell panel plugin inside `omarchy-shell` (no standalone `qs -p hud` process, no `opendive-hud.service`), built on `OverlayWindow` from `qs.Ui`, theme tokens from `qs.Commons` (`Commons.Color`, `Style`), `Commons.Translations` with `i18n/en.json`, `ShellIpc { target: "dive" }`, plain-text-safe rendering (`Text.PlainText`), respecting reduced motion.
   - Keep the orb + Stop + Allow/Deny + annotations behaviour; theme the pill/buttons with Omarchy palette instead of hard-coded light-cyan glass (orb asset stays as brand mark).
4. **Give access to other AI APIs**:
   - Provider presets: `opencode` (default, unchanged), `openai`, `anthropic`, `google`, `openrouter`, `deepseek`, `fireworks`, `minimax`, `synthetic`, `zai`, `mistral`, `xai`, `groq`, `ollama`, `openai-compatible`.
   - Protocols: OpenAI-compatible Chat Completions adapter (all except Anthropic) + native **Anthropic Messages** adapter. Google uses its OpenAI-compatible endpoint (`.../v1beta/openai`) as Omarchy Voice does.
   - Credential discovery order: explicit `config.apiKeyEnv` env var → provider's standard env vars → Omarchy Voice keyring (`secret-tool lookup service omarchy-voice provider <name>`) → `~/.config/omarchy/agents/<provider>.json` `apiKey` → OpenCode auth export (`opencode auth export`, matching `integrationID`). Keys never logged or passed in argv except to `secret-tool` as the fixed lookup key.
   - CLI: `omarchy-dive provider list [--json]`, `omarchy-dive provider use <provider> [model]`, `omarchy-dive provider test [provider] [--json]`; doctor uses the same test.
5. **Prepare for upstream inclusion** (not done without explicit user approval):
   - Rename repo public, add AUR/PKGBUILD path, write pitch for `omacom/omarchy` Discussions (Suggestions), then PR/package in `omacom/omarchy` + `omacom/omarchy-pkgs` to become `omarchy.dive` / `omarchy dive`. Follows `omarchy-contribute` rules (no unprompted filing, user approval before posting).

## Non-goals

- Rewriting the agent loop, tools, screen capture, actuator, mic VAD, or safety gate behaviour beyond adapter refactor and renames.
- Multi-monitor/mixed-DPI work, streaming/video capture, shell/file tools, TTS voice replies.
- Editing `/usr/share/omarchy` or claiming `omarchy.*` ids before acceptance.
- Building a plugin settings UI beyond the existing HUD actions and provider CLI.
- Changing Omarchy Voice or `omarchy agent computer`; no dependency on them (they overlap, see below).
- Supporting Superwhisper/Voxtype dictation transcript extraction (they paste; OpenDive needs text) — doctor guides users to Hex.
- Automatic GitHub repo rename/push, release creation, or contacting Omarchy maintainers (needs user go-ahead).

## Anti-goals (failure even if it works)

- Using the reserved `omarchy.dive` id or implying official status before maintainer acceptance.
- Leaking API keys in logs, errors, `doctor`, state files, or process arguments.
- Breaking the existing install/config on upgrade (config/service/dock/bindings must migrate cleanly).
- A plugin that fails `omarchy plugin validate` (symlinks, missing entry point, unsafe text, hard-coded palette/i18n).
- A second parallel HUD process or conflicting mic use with `omarchy voice`.

## Constraints (verified)

- Omarchy 4.6.0 plugin manifest: `schemaVersion: 1`, required `id,name,version,kinds,entryPoints`; third-party id regex `^[A-Za-z0-9][A-Za-z0-9._-]*$`, no `omarchy.*`; no symlinks inside plugin folder; entry points must exist and stay inside plugin dir; `panel` needs `entryPoints.panel`.
- `omarchy plugin add <git-url>` validates the cloned repo root as the plugin folder. The repo root must contain `manifest.json` (and must stay symlink-free).
- Third-party panels are enabled by `omarchy plugin enable <id>` (stored in `shell.json.plugins[]`); `keepLoaded: true` mounts at startup; state-file driven HUD works like `omarchy.voice`.
- Quickshell plugin APIs: `OverlayWindow` (`qs.Ui`), `Commons.Color`, `Commons.Translations`, `ShellIpc` target dispatch; `WlrLayershell.namespace` set per surface.
- Bun 1.4.4 in dev; `bun` package exists in Arch `extra` (not installed by default on Omarchy). Zero npm runtime dependencies; single-file code layout in `src/`; tests via `bun test`.
- Omarchy credential stores verified: keyring service `omarchy-voice` (providers openrouter/openai/anthropic/google) via `secret-tool`; `~/.config/omarchy/agents/*.json` docs (apiKey for openrouter/zai/ollama); `opencode auth export` returns an array of `{integrationID,label,active,value:{access,...}}` (OpenCode and GitHub Copilot present today).
- Omarchy's own voice mode only enables `use_computer` for local safe endpoints; cloud voices don't get desktop control — OpenDive's cloud vision loop remains distinct and useful.
- `omarchy` router only scans `/usr/share/omarchy/bin` and `/usr/bin`; a local `~/.local/bin/omarchy-dive` works as a plain command (`omarchy-dive`), not as `omarchy dive`.

## Approaches considered

### Packaging / identity

1. **Rename to Omarchy Dive + convert HUD into an Omarchy shell plugin + keep Bun daemon/CLI** *(chosen)*. Native theme/i18n/IPC, installable with `omarchy plugin add`, no separate Quickshell process; moderate work; daemon stays testable in Bun; plugin id `rh0kzy.dive` respects namespace.
2. **Fold OpenDive into upstream `omarchy voice` as a brain/tools** — would require porting to Python/Qt inside `/usr/share/omarchy` or a PR there; blocked until maintainer acceptance; loses independent sign-off; rejected for now, but the upstream pitch can propose deeper voice integration later.
3. **Keep standalone Quickshell HUD; only rename + add providers** — least work, but not a plugin and not first-class Omarchy; fails the user's plugin/upstream goal.

### AI provider access

1. **In-app adapters + Omarchy credential discovery** *(chosen)*: OpenAI-compatible + Anthropic Messages adapters behind `chatCompletion`; presets for all major providers; resolve keys from env, Omarchy Voice keyring, Omarchy agent files, OpenCode auth export, config override; CLI to list/use/test. Keeps zero deps and the existing loop.
2. **Delegate all model calls to OpenCode server/SDK** — gives OpenCode's provider catalogue/credentials (including Copilot etc.) but adds a heavy service dependency and mismatches our screenshot/tool loop; rejected.
3. **Only expose base URL + env var presets** — trivial, but Anthropic native API can't be used and users must hand-edit config; weak for "any AI they work with".

### HUD look

- Keep the Skydive-inspired orb and interactions, but move glass pill/buttons/annotation colors to Omarchy theme tokens and strings to i18n catalogs; motion via `Style.duration`. (Alternative: keep fixed cyan glass palette — rejected for plugin consistency/light themes.)

## Design

### Repository layout (target)

```
manifest.json                       # Omarchy plugin manifest, id rh0kzy.dive
plugin/
  Dive.qml                          # panel entry: HUD + annotation overlay windows
  i18n/en.json                      # UI strings (Commons.Translations)
  assets/dive-orb.svg               # orb mark (from hud/skydive-orb.svg)
src/
  chat.ts                           # provider-neutral types + chatCompletion dispatcher
  openai.ts                         # OpenAI-compatible adapter (moved from opencode.ts)
  anthropic.ts                      # Anthropic Messages adapter
  provider.ts                       # presets, credential resolution, checkProvider
  provider-cli.ts                   # provider list/use/test command handlers
  ...                               # existing daemon/agent/tools/screen/actuator/config/...
bin/omarchy-dive
systemd/omarchy-dive.service.in
scripts/install.sh | uninstall.sh | hypr-bindings.lua
docs/omarchy-guide.md, docs/superpowers/{specs,plans}/...
```

`hud/` and `systemd/opendive-hud.service.in` are removed. `opendive` names are migrated everywhere.

### Paths, config, migration

| Thing | Old | New |
|---|---|---|
| CLI | `opendive` | `omarchy-dive` |
| Config | `~/.config/opendive/config.json` (`OPENDIVE_CONFIG`) | `~/.config/omarchy/dive.json` (`OMARCHY_DIVE_CONFIG`) |
| Runtime dir | `$XDG_RUNTIME_DIR/opendive` (`OPENDIVE_RUNTIME_DIR`) | `$XDG_RUNTIME_DIR/omarchy-dive` (`OMARCHY_DIVE_RUNTIME_DIR`) |
| State/socket | `.../state.json`, `.../control.sock` (`OPENDIVE_STATE_PATH`) | `.../state.json`, `.../control.sock` (`OMARCHY_DIVE_STATE_PATH`) |
| Service | `opendive.service`, `opendive-hud.service` | `omarchy-dive.service` (HUD service removed; plugin replaces it) |
| Desktop/dock | `opendive.desktop`, icon `opendive.svg`, dock pin `opendive` | `omarchy-dive.desktop`, icon `omarchy-dive.svg`, dock pin `omarchy-dive` |
| Plugin | none | `~/.config/omarchy/plugins/rh0kzy.dive/` enabled in `shell.json` |
| Bindings | `opendive listen` / `opendive stop` | `omarchy-dive listen` / `omarchy-dive stop` |

Migration in `install.sh`: if old config exists and new absent, copy; disable/remove old `opendive*` user units if present; remove old `~/.config/omarchy/plugins/opendive`? none; re-pin dock; update desktop; print new bindings snippet (never edit Hyprland config automatically). Uninstaller cleans new names + plugin + old names.

### Provider system

`ProviderName` union: `opencode | openai | anthropic | google | openrouter | deepseek | fireworks | minimax | synthetic | zai | mistral | xai | groq | ollama | openai-compatible`.

Preset table (protocol, base URL, env vars):

| Provider | Protocol | Base URL | Env |
|---|---|---|---|
| opencode | openai-compatible | `https://opencode.ai/inference/go/openai/v1` | `OPENCODE_API_KEY` (fallback: OpenCode account) |
| openai | openai-compatible | `https://api.openai.com/v1` | `OPENAI_API_KEY` |
| anthropic | anthropic | `https://api.anthropic.com/v1` | `ANTHROPIC_API_KEY` |
| google | openai-compatible | `https://generativelanguage.googleapis.com/v1beta/openai` | `GEMINI_API_KEY`, `GOOGLE_API_KEY` |
| openrouter | openai-compatible | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` |
| deepseek | openai-compatible | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` |
| fireworks | openai-compatible | `https://api.fireworks.ai/inference/v1` | `FIREWORKS_API_KEY` |
| minimax | openai-compatible | `https://api.minimax.io/v1` | `MINIMAX_API_KEY` |
| synthetic | openai-compatible | `https://api.synthetic.new/openai/v1` | `SYNTHETIC_API_KEY` |
| zai | openai-compatible | `https://api.z.ai/api/paas/v4` | `ZAI_API_KEY`, `ZHIPU_API_KEY` |
| mistral | openai-compatible | `https://api.mistral.ai/v1` | `MISTRAL_API_KEY` |
| xai | openai-compatible | `https://api.x.ai/v1` | `XAI_API_KEY` |
| groq | openai-compatible | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` |
| ollama | openai-compatible | `http://127.0.0.1:11434/v1` | `OLLAMA_API_KEY` (optional) |
| openai-compatible | openai-compatible | config `apiBaseUrl` (default `https://api.openai.com/v1`) | `OPENAI_API_KEY` |

Preset URLs for minimax/synthetic/zai must be checked against provider docs during implementation; they are overridable via `apiBaseUrl`.

Credential resolution for a config `provider`:
1. `config.apiKeyEnv` env var (if non-empty).
2. Preset env vars in order.
3. Keyring: only `openrouter|openai|anthropic|google`: `secret-tool lookup service omarchy-voice provider <provider>` (timeout 3 s, failure = none).
4. Omarchy agent config: `${XDG_CONFIG_HOME:-$HOME/.config}/omarchy/agents/<provider>.json` field `apiKey` (string, non-empty).
5. OpenCode auth: `opencode auth export` array; entry `integrationID === provider` (aliases per preset); prefer `active === true`, token `value.access`; for `opencode` use existing active-account selection. Expired numeric `expires` skipped.
6. none → throw `ProviderAuthError` naming the sources tried and `omarchy-dive provider use` / config hint (never secrets).

`ollama` and `openai-compatible` with `apiKeyEnv: ""` may run unauthenticated (`token: null`). `opencode` retains `x-opencode-session` header and `reasoning_effort` body field.

Adapters:
- `src/chat.ts`: canonical types (`ChatMessage`, `ToolCall`, `ToolSchema`, `ChatCallOptions`, `ChatResult`) and `chatCompletion(options)` that picks `chatCompletionAnthropic` for protocol `anthropic`, else `chatCompletionOpenAI`. Error class `ModelApiError` (status optional).
- `src/openai.ts`: current request/response logic; generic error prefix `Model API (<provider>)`; auth header only when token; images/tools unchanged.
- `src/anthropic.ts`: POST `{apiBaseUrl}/messages`, headers `x-api-key`, `anthropic-version: 2023-06-01`; body `model`, `max_tokens: 1024`, `system` joined, `messages` converted: system messages hoisted; user text/images → `text`/`image` blocks (base64 from data URL); assistant content + `tool_calls` → `text` + `tool_use` blocks; tool results → `tool_result` blocks; adjacent same-role messages merged (block arrays always); tools mapped to `{name, description, input_schema}`; `tool_choice: {type: "auto"}`. Response: join `text` blocks, `tool_use` → normalized `ToolCall` with JSON-string arguments, `finishReason = stop_reason`. Same timeout/abort/error semantics; parse `{error:{message}}`.

### Plugin/HUD behaviour

- `manifest.json`: `schemaVersion: 1`, `id: "rh0kzy.dive"`, `name: "Omarchy Dive"`, `version: "0.2.0"`, `author: "Aymen Belkadi"`, `license: "MIT"`, `description`, `kinds: ["panel"]`, `keepLoaded: true`, `entryPoints: { "panel": "plugin/Dive.qml" }`.
- `plugin/Dive.qml` is a `Item` (like `omarchy.voice`) with two `OverlayWindow`s (`hud` interactive, `annotations` click-through), reading state from `$XDG_RUNTIME_DIR/omarchy-dive/state.json` via watched `FileView`; `ShellIpc { target: "dive" }` exposes `refresh`, `update(payloadJson)`, `close`.
  - HUD: hidden unless phase active/confirming/error or idle message visible; `shown` binds to visibility; mask includes pill/buttons only; annotations window mask empty.
  - Controls call `Quickshell.execDetached(["omarchy-dive", ...])`: `stop`, `confirm <id>`, `deny <id>`.
  - Theme: `Commons.Color.background/foreground/accent/urgent`, `Style.font.*`, `Style.duration`/`Style.easeOut`; orb `plugin/assets/dive-orb.svg` keeps Skydive-like look; glass effect can use theme background alpha + accent border.
  - i18n: `Commons.Translations { directory: Qt.resolvedUrl("i18n") }`; `plugin/i18n/en.json` keys for listening/working/confirm labels/stop/allow/deny/tool names; fallback to English for other 49 locales.
  - Safety: all state-derived strings bound with `textFormat: Text.PlainText`; keep existing length caps and `safeText`.
- Installer copies `manifest.json` + `plugin/` into `~/.config/omarchy/plugins/rh0kzy.dive/` (backup existing), runs `omarchy-shell shell rescanPlugins` (or waits for auto-rescan), `omarchy plugin enable rh0kzy.dive`; if the panel does not mount on rescan, verify with `omarchy plugin list --json` (`enabled: true`) and only restart shell (`omarchy restart shell`) with user consent because it interrupts the session.
- `omarchy plugin validate .` and `omarchy agent look plugin .` (or a temporary bare plugin dir) must pass with no errors.
- Embedding in the shell means no separate HUD service; daemon remains `omarchy-dive.service`.

### Upstream path (after local approval/testing)

1. Rename GitHub repo `rh0kzy/OpenDive` → `rh0kzy/omarchy-dive`, make public (MIT), README with screenshots/demo; tag v0.2.0; AUR `omarchy-dive` package (depends `bun`, `ydotool`, `wl-clipboard`, `grim`, arch deps; optional).
2. Draft pitch for `omacom/omarchy` GitHub Discussions → Suggestions (not an issue): Omarchy-only voice computer-use, plugin + daemon, reuses Omarchy providers/keyring/agents/local models, uses `omarchy agent computer` compatibility path, safety design, why it belongs; ask maintainer if they want a PR for `omarchy.dive` + `omarchy dive` command + `omarchy-pkgs` recipe. Only post after explicit user approval.
3. If accepted: rename id `omarchy.dive`, move plugin QML under `shell/plugins/dive/`, add `/usr/share/omarchy/bin/omarchy-dive` metadata wrapper or package in `/usr/bin`, add to `omarchy-pkgs`, keep standalone installer for non-official installs.

## Open decisions for the user (needed before implementation)

1. **Name**: confirm `Omarchy Dive` (repo/bin `omarchy-dive`, plugin `rh0kzy.dive` now / `omarchy.dive` if accepted). Any other preferred name?
2. **HUD look**: theme-aware Omarchy plugin with orb brand (recommended) vs keep fixed cyan glass palette.
3. **Provider list**: is the preset list above enough, or add/remove specific providers? Default remains `opencode`.
4. **Interim distribution/upstream**: OK to rename repo + make public + draft Discussion pitch later (requires explicit go-ahead before posting)?
5. **Backward compatibility**: keep config migration from `~/.config/opendive/` (recommended) or start fresh?

## What is left to the builder

Exact adapter conversion edge cases and test fixtures; QML port verification inside live `omarchy-shell`; channel quirks (Omarchy shell plugin enable/rescan without restarting session); provider endpoint URL verification for minimax/synthetic/zai; installer migration edge cases; README rewrite and upstream pitch text.
