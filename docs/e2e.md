# End-to-End Verification — OpenDive MVP (2026-12-16)

> **Historical note:** entries dated 2026-12-16 through 2026-12-18 below were recorded on builds that used the external Hex binary and a `parec` VAD watcher. Current builds use the local voice engine (`omarchy-dive-voice`, a Rust engine extracted from Hex) with no Hex or `parec` runtime requirement — see [Local voice engine](#local-voice-engine-absorb-hex-voice-stack-2026-12-18) at the end. Those earlier results are kept as a record of their build, not as current requirements.

All checks run on the target machine: Omarchy 4.6.0, Hyprland 0.57.2 (Wayland), eDP-1 1920x1080 @ scale 1.25, Bun 1.4.4, Hex 3.8.1, Quickshell 0.3.2, ydotool 1.0.4.

## Unit tests

- `bun test`: **44 pass, 0 fail**, 154 expects, 9 files (config, state, screen, actuator, hex, opencode, tools, agent, daemon).

## Environment / doctor

- `opendive doctor`: all required checks ok — Bun 1.4.4; Hex 3.8.1 permissions ready; OpenCode model `deepseek-v4.1-flash` ("DeepSeek V4.1 Flash 1214"); grim; Hyprland 1 monitor eDP-1 1920x1080 scale 1.25; ydotool binary + /dev/uinput writable + service active; hud qs + theme colors yes; config + paths ok.

## Installer / services

- `bash scripts/install.sh`: symlinked `~/.local/bin/opendive`, enabled `ydotool.service`, installed and started `opendive.service` + `opendive-hud.service`; both active; daemon logs "opendive daemon listening on /run/user/1000/opendive/control.sock"; HUD journal has no QML errors (only harmless xdg portal registration WARN).

## Voice / dictation path

- `opendive listen` -> state `listening` / "Listening..." (Hex `dictation start --json` verified).
- `opendive listen` again with silence -> Hex exit 4 -> state `idle` / "No speech detected."; nothing pasted.
- Human spoken success path depends on Hex `stop --print`; covered by unit tests parsing mocked transcript, not by a recorded human utterance in this run.

## HUD behavior (OpenAI Skydive-style design)

- Standalone Quickshell HUD recreated from OpenAI's public Skydive interface: glossy cyan-blue 8-lobe cloud orb with dark blue play cursor (`hud/skydive-orb.svg`, radial glow + shine) above a translucent light-cyan glass status pill with Inter DemiBold 19px dark-navy text and a black circular stop button (white rounded square) inside; top-center placement with slight orb/pill overlap and subtle 0.975↔1.025 breathing animation while active.
- Status pill labels: "Listening" while dictating; mapped action verbs while working ("Looking at screen", "Deciding", "Clicking", "Typing", "Pressing keys", "Scrolling", "Dragging", "Opening app", "Annotating", "Waiting", "Finishing", etc.); error text or short final message when idle (hidden after 6.5 s).
- Verified visually by screenshot after `systemctl --user restart opendive-hud.service` + `opendive listen`: orb and glass pill render at top center; HUD service journal clean (only harmless xdg portal WARN); `bun test` still 44 pass, 0 fail.
- Note: previous HUD version used Omarchy theme colors; redesign intentionally switches to the fixed Skydive palette (blue orb, pale cyan translucent pill, dark text/stop disc) to match OpenAI's design.
- Hide during capture wired through `visible: root.hudVisible` (state `hideHud`); previously verified via screenshot diff and unchanged by the redesign.
- Live Stop button: with HUD visible during `opendive listen`, detected pill/stop geometry (physical pill rows y 92..159, right edge x≈1051; stop center physical ≈1023,125 = logical 818,100) and clicked via hyprctl cursor.move + ydotool click 0xC0 -> state `idle` / "Stopped.".
- Annotation overlay: fixture state with circle, arrow and text rendered in blue (`#4ecbff`) with dark shadow over the desktop (verified by screenshot); Canvas compiles and paints; empty Region mask keeps it click-through and it requests no keyboard focus.

## Model / action loop

- `opendive ask "Call the finish tool with the message exactly: pong"` -> working -> idle message "pong" in ~4s.
- Real click action: launched Tk test window "OpenDiveTest" (large CLICK TARGET button); asked OpenDive "Click the large CLICK TARGET button in it. After clicking, call finish with message clicked." -> 2 model calls, screenshot + coordinate mapping -> button wrote `/tmp/od-click-result.txt = clicked`; final state idle message "clicked" (~7s).
- Abort: `opendive ask "First call the wait tool with ms 3000..."`, after 0.7s `opendive stop` -> state `idle` / "Stopped." in 130 ms; 3.5 s later still idle/Stopped (no delayed continuation).

## Input devices / tools

- Pointer: `hyprctl dispatch 'hl.dsp.cursor.move({x=..., y=...})'` places cursor at exact logical layout coordinates; `ydotool click 0xC0` clicks; verified clicking Tk button wrote clicked result.
- Text: `ydotool type` broke on this machine because the keyboard layout is `es,ara` (Spanish): `@` came out as quote/curly quote (Shift+2 vs AltGr+2), and long `-f -` stdin text produced stray repeated s characters. Fixed in `Actuator.type`: text is pasted through `wl-copy` + Ctrl+V (Ctrl+Shift+V when the active window is a terminal) and the previous text clipboard is restored. Verified exact `user@example.com` in a focused Tk window.
- Keys: `ydotool key 28:1 28:0` produced Return; Actuator key sequence for `a`, `Return`, `ctrl+l` logged keysyms `a`, `Return`, `Control_L`, `l`. wtype was observed sending Escape in the XWayland Tk test, so keys were switched to ydotool keycodes and wtype is no longer required.
- Drag/scroll code paths unit-tested; scroll wheel and drag not separately exercised in a live scrollable app during this run.

## Repository / delivery

- Private repo: `gh repo view rh0kzy/OpenDive --json visibility,url` -> PRIVATE, https://github.com/rh0kzy/OpenDive.
- No secrets committed (gitignore excludes .env, .opencode ignored).
- Hyprland bindings snippet added/validated separately (see repo `scripts/hypr-bindings.lua`).


## Email send test (retest after @ fix)

- Gmail was open in Google Chrome (logged in as user@example.com).
- First attempt failed: ydotool type sent quote/curly quote instead of @ because the Hyprland layout is es,ara; the recipient field was wrong and the run hit the 20-step limit.
- Fix: type_text now uses layout-independent Wayland clipboard paste (wl-copy + Ctrl+V via ydotool key; Ctrl+Shift+V in terminals; restores previous text clipboard); default maxSteps raised to 30; system prompt tells the model to commit each form field with Return/Tab.
- Retest: opendive ask clicked Compose, typed user@example.com, pressed Return, Tab -> subject OpenDive test email, typed body Hello test account, this is a test email sent by OpenDive from your Omarchy desktop. Everything works!, clicked Send, and finished confirming the sent message and snackbar.
- Verified in Gmail Sent folder screenshot: OpenDive test email at 18:43 with the exact body and Inbox label.
- Tests after fix: 45 pass, 0 fail.
- Independent REA reconfirmation (2026-12-16 18:51): passive browser observation via CDP on Gmail Sent Mail (Chrome profile copy in a temporary dir, removed afterwards). Evidence `ev_34ce21634c4c9b48fa453e5cc2eb348406304aba0504f1950bb3501e6a0db7b3` / `ev_3a993c308643fd377443febd3b750a76c594de7e583fa84be7e2bff8d2d77bf8` (`inspect_web_page`, confidence observed, authority external-service): page `Sent Mail - user@example.com - Gmail` contains the row `unread, To: me , OpenDive test email , 18:43 , Hello test account, this is a test email sent by OpenDive from your Omarchy desktop. Everything works!.` with Inbox label. Coverage limitation: passive capture starts at attach (`policy_filtered`; prior activity unavailable).

## Parity fixes (safety, providers, private capture, CI)

- `bun test`: 60 pass, 0 fail (11 files, 260 expect calls) after adding safety/provider/daemon/screen/tool tests.
- Safety gate live: `opendive ask "send an email to test@example.com"` paused in `confirming` with `confirmation.kind = task`; HUD rendered `Allow? send a…` with Allow / Deny / Stop buttons (screenshot inspected); `opendive deny` returned to idle with message `Cancelled — risky task was not started.` and no model/action ran. `opendive stop` and `opendive confirm [id]` covered by daemon tests; mid-task `request_approval` approve/deny covered by daemon/tool tests.
- Providers: config now supports `provider: "opencode" | "openai-compatible" | "ollama"` with provider-specific defaults, `apiKeyEnv` selection and no `x-opencode-session`/reasoning field for non-OpenCode providers. Unit tests cover config defaults/validation, token resolution and headers. `opendive doctor` reports `provider=opencode, model=deepseek-v4.1-flash (DeepSeek V4.1 Flash 1214)`.
- Private capture live: `capture.mode: "window"` captured only the focused Chrome window via `grim -g "0,22 1536x842"` -> 1920x1052 screenshot with synthetic monitor `{name:"window", x:0, y:22, scale:1.25}`; pinned `capture.monitor: "eDP-1"` captured 1920x1080. Unit tests cover geometry, JPEG dimension parsing and coordinate mapping.
- CI: added `.github/workflows/ci.yml` (checkout + bun 1.4.4 + `bun test` on push/PR). Repo remains private; no public release/visibility change.

## Desktop app + Omarchy dock

- `scripts/install.sh` now installs `~/.local/share/applications/opendive.desktop`, `~/.local/share/icons/hicolor/scalable/apps/opendive.svg` (Skydive orb) and runs `omarchy-dock pin opendive`; `uninstall.sh` removes them and unpins.
- Desktop entry validated with `desktop-file-validate`; `omarchy-dock pinned` lists `opendive` last; `~/.config/omarchy/shell.json` dock.pinned updated; dock hover screenshot shows the orb icon.
- Desktop Exec is `~/.local/bin/opendive listen`; tested it transitions to listening and `opendive stop` returns idle.

## Voice silence auto-stop

- Root cause: `hex dictation start` locks recording until an explicit stop; speaking alone never ended it, and pressing `Super+Alt+X`/Stop called `hex dictation cancel` (discarded the recording).
- Fix: while listening, daemon starts `parec --format=s16le --rate=16000 --channels=1 --latency-msec=50` and feeds samples to `SilenceDetector` (src/voice.ts). Adaptive noise floor (from ambient frames) -> speech starts after two consecutive frames above max(speechRmsThreshold, noiseFloor*2.4); once speech was detected, `silenceMs` (default 1400 ms) below max(silenceRmsThreshold, noiseFloor*1.5) triggers the same path as toggling `opendive listen` (stop dictation + transcribe). Manual toggle still stops immediately; Stop cancels; leading silence never auto-stops.
- Config: `voice.autoStopOnSilence` (default true), `voice.silenceMs` (1400), `voice.speechRmsThreshold` (700), `voice.silenceRmsThreshold` (450). `opendive doctor` shows `audio parec found ...` and `autoStop=true (1400ms)`.
- Verified: `bun test` -> **69 pass, 0 fail** (13 files, 321 expect calls) including SilenceDetector synthetic PCM tests, ParecMicWatcher spawn/trigger/kill tests and daemon fake-watcher auto-stop/manual-toggle tests.
- Live: `opendive listen` spawned parec (PID confirmed); 3.6s of ambient silence did not false-trigger (phase stayed listening); `opendive stop` canceled and no parec process remained; Hex capture returned idle; HUD/daemon services active.

## HUD full text (no truncation)

- Problem: HUD used `shortLabel()` (32-char ellipsis) for final messages/errors/transcripts and capped pill width at 260px single-line, so final replies like "I'm doing great, thanks for..." were cut off.
- Fix in `hud/shell.qml`: status text for idle message, errors, transcripts and confirmation details is no longer shortened; Text uses `TextMetrics` + `wrapMode: Text.Wrap` up to 620px logical width, pill height grows with wrapped text (`displayedPillHeight`), radius caps at 22, window/hud height follows the pill, and state text caps raised to 8000 chars. Idle message display time scales with text length (6.5s..20s).
- Verified with a long idle-message fixture: full ~250-char message rendered across 5 wrapped lines in the glass pill with orb/stop button intact; separate `qs -p hud` log had no QML errors; `opendive-hud.service` restarted active. `bun test` 69 pass, 0 fail. Commit/push HUD fix.

## MCP server (OpenCode) (2026-12-18)

- Stdio smoke test:
  `printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | opendive mcp`
  Expected: exactly two JSON lines; `initialize` returns `protocolVersion`, `capabilities.tools`, `serverInfo.name` = `opendive`; `tools/list` returns 9 tools starting with `screenshot`. Nothing else on stdout.
- Live check (after wiring `"opendive": { "type": "local", "command": ["opendive", "mcp"] }` into `~/.config/opencode/opencode.jsonc` and restarting OpenCode):
  1. Ask the agent to take a screenshot -> image of the focused monitor comes back.
  2. `move_mouse` to the screen center, then `hyprctl cursorpos` -> pointer at `round(center / scale)` (e.g. 960,540 on a 1920x1080 scale-1.25 monitor -> `768, 432`).
  3. Click/type on a harmless target (empty desktop area, or a scratch terminal opened with `open_app`) and confirm the action landed where the screenshot showed.

## Omarchy Dive — Omarchy-native plugin + providers (2026-12-18)

- Identity rename verified in tests: paths `~/.config/omarchy/dive.json`, runtime `$XDG_RUNTIME_DIR/omarchy-dive/{state.json,control.sock}`, env `OMARCHY_DIVE_*`; `bun test` 109 pass, 0 fail (19 files).
- Provider layer (unit-tested offline): presets for opencode/openai/anthropic/google/openrouter/deepseek/fireworks/minimax/synthetic/zai/mistral/xai/groq/ollama/openai-compatible; credential resolution env → Omarchy Voice keyring (`secret-tool lookup service omarchy-voice provider <p>`) → `~/.config/omarchy/agents/<p>.json` → OpenCode auth export; native Anthropic Messages adapter (`/v1/messages` with `x-api-key`, `anthropic-version: 2023-06-01`, tool_use/tool_result + image blocks); `checkProvider` shared by doctor and `provider test`.
- Live CLI read-only check: `bun run src/cli.ts provider list` showed current `opencode` available from OpenCode account (`opencode-auth`), ollama available keyless, other presets "not configured". `provider use` writes atomically and preserves unrelated keys (tested in temp dirs).
- Plugin validation: `omarchy plugin validate .` → exit 0 with root `manifest.json` (`schemaVersion: 1`, id `rh0kzy.dive`, kinds `["panel"]`, keepLoaded true, entryPoint `plugin/Dive.qml`). `omarchy agent look plugin .` does not render panel-only plugins (reports missing `entryPoints.barWidget`); QML syntax checked with Qt `qmllint` (only import-path and block-scope-var warnings), source uses `OverlayWindow`, `Commons.Color.popups`, `Style.font/duration`, `Commons.Translations` + `plugin/i18n/en.json`, `ShellIpc target "dive"`, plain-text bindings, and lock-screen close via `root.shell`.
- Daemon → HUD refresh: `runDaemon` passes a best-effort notifier spawning `omarchy-shell -q dive refresh`; unit test confirms `notifyPlugin` receives state changes; plugin also watches state file via `FileView`.
- Doctor checks (unit-tested with stubs): Omarchy >= 4.6 required, `omarchy-shell shell ping` warn-only, `omarchy default dictation` hex check warn-only, `rh0kzy.dive` plugin enabled required, provider check through `checkProvider`.
- Installer sandbox test (fake HOME + stub `omarchy`/`systemctl`/`omarchy-shell`/`omarchy-dock`): migrated `~/.config/opendive/config.json` → `~/.config/omarchy/dive.json`, removed legacy `opendive.service` unit, linked `~/.local/bin/omarchy-dive`, wrote new desktop entry/unit, copied `manifest.json` + `plugin/` into `~/.config/omarchy/plugins/rh0kzy.dive/`; `bash -n` clean.
- **Still pending live verification on the real session (needs Aymen's go-ahead):** run `bash scripts/install.sh`, confirm `omarchy plugin list --json` shows `rh0kzy.dive` enabled, HUD appears in running omarchy-shell (restart shell if needed), Stop/Allow/Deny click dispatch, `omarchy-dive doctor` green, and a real provider switch/vision call.

## Final review fixes (2026-12-18)

- Review findings addressed (TDD, branch `feat/omarchy-dive`):
  - Ollama credential discovery fixed: `OLLAMA_API_KEY` env and `~/.config/omarchy/agents/ollama.json` now resolve even with default `apiKeyEnv: ""`; agent-file lookup now runs for all providers. Test: `tests/provider.test.ts` "ollama reads OLLAMA_API_KEY and Omarchy agents file".
  - `openai-compatible` with a custom `apiKeyEnv` no longer falls back to `OPENAI_API_KEY` (prevents sending an unrelated OpenAI key to a local/custom endpoint). Test: "openai-compatible custom apiKeyEnv does not fall back to OPENAI_API_KEY".
  - Running daemon now reloads `~/.config/omarchy/dive.json` before risk checks/task start, so `omarchy-dive provider use ...` takes effect on the next task without restart. Test: `tests/daemon.test.ts` "reloads config before starting a task after provider use".
  - Third-party panel plugins do not receive `shell.sessionLocked`; the HUD now probes `omarchy-shell lock isLocked` once per second only while active and closes + runs `omarchy-dive stop` when locked (keeps the `shell.sessionLocked` connection for hosts that provide it).
  - Installer now honors `XDG_CONFIG_HOME` for legacy/new config and plugin paths and migrates OpenCode MCP command `["opendive", "mcp"]` → `["omarchy-dive", "mcp"]` with a timestamped backup. Automated test: `tests/installer.test.ts` (install migration + uninstall removal, stub PATH).
- Verification: `bun test` **114 pass, 0 fail** (20 files); `omarchy plugin validate .` exit 0; `bash -n scripts/install.sh scripts/uninstall.sh` clean.

## Live verification on Omarchy 4.6 (2026-12-18, user-approved)

- `bash scripts/install.sh` succeeded: migrated/backed up the OpenCode MCP command to `"omarchy-dive"` in `~/.config/opencode/opencode.jsonc`, enabled plugin `rh0kzy.dive`, replaced `opendive.service`/`opendive-hud.service` with `omarchy-dive.service`, pinned `omarchy-dive` in the dock (`omarchy-dock pinned` shows it; old `opendive` gone), disabled old units, `desktop-file-validate` ok.
- `systemctl --user is-active omarchy-dive.service` → active; log: `omarchy-dive daemon listening on /run/user/1000/omarchy-dive/control.sock`. `~/config/opendive` legacy files absent here (fresh install had no old config).
- `omarchy plugin list --json` → `{id: "rh0kzy.dive", name: "Omarchy Dive", kinds: ["panel"], enabled: true, firstParty: false}`; `~/.config/omarchy/shell.json` `plugins: [{"id":"rh0kzy.dive"}]`; plugin mounted via rescan without restarting the shell (`DEBUG qml: Local plugin changed: rh0kzy.dive`).
- `omarchy-dive doctor` → all checks ok: Omarchy 4.6.0, shell IPC ok, dictation backend=hex, Hex 3.9.0 ready, provider opencode deepseek-v4.1-flash, grim, Hyprland 1 monitor, ydotool, clipboard, parec, plugin `rh0kzy.dive enabled`, paths `/run/user/1000/omarchy-dive/{state.json,control.sock}`.
- Live HUD render (screenshots inspected, `/tmp/omarchy-dive-hud-listen-crop.png`, `/tmp/omarchy-dive-hud-confirm-crop.png`, `/tmp/omarchy-dive-hud-annot-crop.png`):
  - listening: orb + theme-colored pill "Listening" + stop button, top center.
  - confirming: pill "Allow? send email to test@example.com" with Allow / Deny / Stop buttons.
  - annotations: circle + arrow rendered in theme accent (`#7d82d9`).
  - `ShellIpc` target `dive` answered `ok` for `update`; `omarchy-shell -q dive close` hides it.
- Live Stop button click (Hyprland cursor move to logical 987,110 + `ydotool click 0xC0`): daemon state went to `{"phase":"idle","message":"Stopped."}` at 15:20:25, confirming button → `omarchy-dive stop` → daemon → `omarchy-shell -q dive refresh` → HUD path.
- Live daemon→HUD path: `omarchy-dive listen` → state `listening` (`message: "Listening..."`), screenshot shows "Listening"; `omarchy-dive stop` → `idle` with message `"Stopped."`; Hex capture recording `"none"` after stop.
- Lock probe: `omarchy-shell lock isLocked` returns `false`/rc 0 while unlocked; the probe runs only while the HUD is active. Actual lock-screen trigger not exercised to avoid interrupting the session (same behavior is unit-less QML; verified command output and no QML errors when the probe ran during active fixtures).
- Provider CLI live: `omarchy-dive provider test` → `ok provider provider=opencode, model=deepseek-v4.1-flash (...)`; `OMARCHY_DIVE_CONFIG=/tmp/... omarchy-dive provider use anthropic claude-test` wrote config with provider/model and omitted `apiBaseUrl`/`apiKeyEnv` (defaults resolve to Anthropic). Real inference calls with other providers were not run (no keys supplied).
- MCP smoke: `omarchy-dive mcp` initialize → `serverInfo.name: "omarchy-dive"`, tools/list → 9 tools, exactly JSON lines on stdout.
- Known harmless warning: `omarchy-shell` logs `Binding loop detected for property "scaleReady"` from Omarchy's own `OverlayWindow.qml:66` when our overlays open; the same warning occurs for Omarchy's built-in `Menu.qml` OverlayWindow (journal 13:55), so it is not introduced by the plugin. No plugin-specific QML errors/TypeErrors were logged.

## Theme-following transparent green logo (2026-12-18)

- Replaced the green tile/black D with a transparent-background D filled from the Omarchy theme's `green` token:
  - `plugin/assets/omarchy-dive.svg.tpl` (transparent SVG template with `fill="{{ green }}"`) is installed into `~/.config/omarchy/icons/{papercraft,arcade,original}/omarchy-dive.svg.tpl`; `omarchy-theme-set-icons` redrew `~/.local/state/omarchy/current/icons/omarchy-dive.svg` with current theme green `#92a593` and linked it at `~/.local/share/icons/hicolor/scalable/apps/omarchy-dive.svg` (icon theme follows future theme changes).
  - `plugin/assets/omarchy-dive.svg` is the transparent `#9ECE6A` fallback when the theme icon pipeline is unavailable.
  - `plugin/Dive.qml` now draws the pixel-block D as a QML `Shape`/`PathSvg` filled by a watched parse of `~/.local/state/omarchy/current/theme/colors.toml` `green` (fallback `#9ECE6A`), so the HUD follows theme changes live without an image asset.
- Tests: `bun test` 114 pass (installer test asserts template tokens, no `<rect>` background, uninstall cleanup); `omarchy plugin validate .` ok. Live: ran `scripts/install.sh`, generated themed icon confirmed (`fill="#92a593"`, 0 `<rect>`), `omarchy restart shell` (user-approved) loaded the new QML, HUD screenshot verified transparent sage-green D above the pill; no `Cannot open`/QML errors.

## Smaller themed D mark (2026-12-18)

- Scaled the pixel-block D path to 80% around center (integer pixel coordinates preserved) in `plugin/assets/omarchy-dive.svg`, `plugin/assets/omarchy-dive.svg.tpl`, and the HUD `markPath` in `plugin/Dive.qml`. Icon template re-rendered by `omarchy-theme-set-icons` (`fill="#92a593"`, smaller glyph); shell restarted (user-approved) and HUD screenshot verified smaller transparent green D above the pill; `bun test` 114 pass, plugin validates.

## Full-access mode, no Allow/Deny by default (2026-12-18)

- Default `safety.requireConfirmation` changed `true` → `false` in `src/config.ts`; task keyword gate skipped by default and `request_approval` no longer sent to the model (`src/agent.ts` filters it out unless the opt-in gate is explicitly enabled).
- System prompt for default mode now says the agent has full access and full permission to complete every action (including sending messages/emails, deleting, paying, submitting forms, entering credentials) without asking for confirmation or permission; the old `request_approval` instruction is only used when `requireConfirmation: true`.
- Tests added/updated (`bun test` **117 pass, 0 fail**): config defaults false + explicit true opt-in; Agent default prompt hides `request_approval` / mentions full access, gate-enabled exposes it; daemon default runs a risky transcript (`send an email to bob`) directly to completion with mid-task approval auto-true and no `confirming` state. Existing opt-in gate tests now set `requireConfirmation: true` explicitly.
- Live: restarted `omarchy-dive.service`; `omarchy-dive doctor` config check shows `confirm=false`; daemon active. No live risky model task was launched to avoid real side effects.

## Purple accent-gradient logo matching Ethereal theme/icons (2026-12-18)

- Confirmed live theme: `theme.name = ethereal`, icon set `papercraft`, `accent = #7d82d9`, icon palette `icon_main = #7d82d9`, `icon_main_end = #a499cc`; across 183 generated themed icons the dominant fills are `#7d82d9` (236×) and `#a499cc` (180×), with our old green `#92a593` appearing only once (our own icon).
- Switched `plugin/assets/omarchy-dive.svg.tpl` to the Papercraft accent gradient (`<linearGradient id="main">` stops `{{ icon_main }}` → `{{ icon_main_end }}`, `fill="url(#main)"`, transparent background); static fallback `plugin/assets/omarchy-dive.svg` and `docs/assets/omarchy-dive.svg` use `#7d82d9` → `#a499cc`. HUD `plugin/Dive.qml` now fills the Shape mark with `Commons.Color.accent` live (removed green colors.toml parser); README logo descriptions updated.
- Tests: `tests/installer.test.ts` asserts `{{ icon_main }}`/`{{ icon_main_end }}` and fallback `#7d82d9`/`#a499cc`; `bun test` 117 pass; `omarchy plugin validate .` ok.
- Live: `scripts/install.sh` re-rendered `~/.local/state/omarchy/current/icons/omarchy-dive.svg` with stops `#7d82d9` / `#a499cc`; `omarchy restart shell` (approved) loaded HUD; screenshot verified purple transparent D matching the theme accent.

## Redesigned wordmark-style D with accent bands + sheen animation (2026-12-18)

- Checked Omarchy branding sources: screensaver (`omarchy-launch-screensaver` → `/usr/lib/omarchy-screensaver/omarchy-screensaver`, ttfx effects over `~/.config/omarchy/branding/screensaver.txt` block wordmark), splash `Logo.qml` (five-band accent shading from lightest to darkest), and `omarchy-branding-about-animation` (diagonal sheen sweep).
- Replaced the wide 30×30 pixel D with a tall 11×16 pixel D on Omarchy's 15-unit wordmark grid (3-unit strokes, 1-cell stepped right corners, flat left stem, same family as O/M/A/R/C/H/Y), unit 12px in a 300 viewBox → 132×192 mark; static fallback + `{{ icon_main }}`→`{{ icon_main_end }}` template updated.
- HUD `plugin/Dive.qml`: base ShapePath filled with a five-stop vertical gradient computed from `Commons.Color.accent` using Omarchy `Logo.qml` HSL band math; second ShapePath overlays a diagonal translucent white sheen whose gradient coordinates animate (`sheenT` -170 → 110, 1.4 s, pauses 2.2 s, loops only while active and `!Style.reduceMotion`). Existing breathing scale retained.
- Verification: `bun test` 117 pass, `omarchy plugin validate .` ok, generated themed icon re-rendered with new shape (`fill="url(#main)"`, stops `#7d82d9`→`#a499cc`). `omarchy restart shell` (approved) loaded HUD; two live screenshots verified the tall band-shaded purple D and sheen sweep above the Listening pill; no new QML errors.

## Voice barge-in (2026-12-18)

- Offline verification: `bun test` **131 pass, 0 fail** (555 expects, 20 files) across config (`voice.bargeIn` default true, parsing/rejection), `SilenceDetector`/`ParecMicWatcher` speech-onset callback, `isStopPhrase` table tests, and daemon tests for arm/disarm on task completion, speech-onset abort + next task, stale task result ignored, stop-phrase cancel after barge-in and normal listening, stop/ask/listen/close cancelling armed Hex in order (`cancel` before `start`).
- Static checks: `bash -n scripts/install.sh scripts/uninstall.sh` clean; `omarchy plugin validate .` exit 0.
- TODO (live smoke, needs user approval — restarting the service interrupts the current session): `systemctl --user restart omarchy-dive.service`, start a long task via `omarchy-dive ask`, speak during it, confirm HUD flips to Listening and the new instruction runs after pause; say "stop" during a task to confirm idle "Stopped." with no model call.

## Quick write (2026-12-18)

- Offline verification: `bun test` **149 pass, 0 fail** (612 expects, 21 files) covering `quick.cleanup` config, `maxTokens` override in OpenAI/Anthropic adapters, quick cleanup/rewrite helpers (no tools, 2048 tokens, empty-output rejection), primary-selection/clipboard reader, control-server `quick` command, and daemon quick flows (cleaned dictate without agent runner, `--raw`, rewrite with selection, missing selection error, stop before typing, stop phrase, model error).
- CLI checks: `bun run src/cli.ts help` lists `quick [--rewrite] [--raw]`; `OMARCHY_DIVE_RUNTIME_DIR=/tmp/opencode/no-such-dive-runtime bun run src/cli.ts quick --rewrite` exits 1 with `Could not reach Omarchy Dive daemon: ...` (no crash, live daemon untouched).
- Static checks: `bash -n scripts/install.sh scripts/uninstall.sh` clean; `omarchy plugin validate .` exit 0.
- TODO (live smoke, needs user approval): add the two quick bindings from `scripts/hypr-bindings.lua` and reload Hyprland, restart `omarchy-dive.service`, focus a text field, run `omarchy-dive quick`, speak and confirm cleaned text is typed at the cursor; select text and run `omarchy-dive quick --rewrite`, say "make it shorter" and confirm replacement; verify no screenshot/agent tool action occurred.

## Safety hardening (2026-12-18)

- Offline verification: `bun test` **163 pass, 0 fail** (663 expects, 22 files): default `safety.requireConfirmation: true` with explicit full-access opt-out (config/agent/daemon tests), `safety.blockedApps` defaults/parsing + `findBlockedApp` class-only matching + `captureScreen` refusal before `grim` + MCP screenshot pass-through, `src/audit.ts` JSONL round-trip/limit/malformed-line skip + redacted `summarizeToolCall` (typed text only as `chars=N`, finish only `messageChars=N`, approval only `actionChars=N`) + `AgentHooks.onToolCall` + daemon `appendAudit` test, `isLocalApiBaseUrl` + doctor `data-flow` local/cloud test, installer stdout notice assertion, `omarchy-dive history --limit/--json` smoke-tested against a temp audit file.
- Static checks: `bash -n scripts/install.sh scripts/uninstall.sh` clean; `omarchy plugin validate .` exit 0.
- TODO (live checks, need user approval): restart `omarchy-dive.service`; ask a risky task ("send an email to bob") and confirm HUD Allow/Deny appears under default config; focus KeePassXC/Bitwarden and run `omarchy-dive ask` to confirm the capture-blocked error; run `omarchy-dive history` after a task and confirm redacted entries; run `omarchy-dive doctor` and confirm the `data-flow` line.

## Local voice engine (absorb Hex voice stack, 2026-12-18)

- **Runtime dependency removed:** Omarchy Dive no longer invokes the external `hex` binary, `hex status`, `omarchy default dictation`, or spawns `parec`. The local voice engine (`omarchy-dive-voice`, a Rust engine extracted from Hex commit `13901d7`, v3.9.0, MIT) runs as `omarchy-dive-voice.service` and provides microphone capture, Silero VAD events, streaming/offline GGUF STT via `transcribe.cpp`, Cleanup Tagger v3, output pipeline/vocabulary/modes, history, file transcription and an authenticated loopback API.
- **Daemon/CLI integration:** `src/voice-engine.ts` reads the owner-only discovery file (`$XDG_RUNTIME_DIR/omarchy-dive/voice.json`) and talks HTTP/SSE; the daemon owns stop decisions for auto-stop and barge-in from engine `silence`/`speech-start` events; quick write cleans locally (no cloud cleanup call); doctor checks the engine binary, service `/health`, model readiness and cleanup status instead of Hex/parec.
- **Migration (`omarchy-dive voice migrate-hex`, also run by `scripts/install.sh`):** reuses verified Hex models (~1 GB Parakeet/Silero/cleanup) into `$XDG_DATA_HOME/omarchy-dive/models`, imports supported Hex settings into `dive-voice.json`, imports history and transforms with backups, never modifies or deletes Hex's files, and does not copy trust approvals.
- **Packaging (v1):** source build via `scripts/build-engine.sh` (Arch prerequisites `rust`, `cmake`, `clang`, `vulkan-headers`, `spirv-headers`, `shaderc`; CPU-only path via `OMARCHY_DIVE_ENGINE_CPU_ONLY=1`; `OMARCHY_DIVE_VOICE_BIN` override for tests); no prebuilt download path yet.
- **Licensing/docs:** `THIRD_PARTY_NOTICES.md`, `engine/LICENSE.hex`, `engine/UPSTREAM.md`, README and operational docs updated; `tests/docs.test.ts` guards against Hex/parec runtime requirements returning.
- **Offline coverage:** Bun tests (including voice-engine client, daemon event/barge-in, local quick cleanup, doctor, migration fixtures, installer engine stub, CLI/voice commands and docs checks) and engine unit tests run offline without microphone, network or model downloads. Live engine/mic/install verification remains approval-gated and is tracked in the absorb-hex-voice plan.
