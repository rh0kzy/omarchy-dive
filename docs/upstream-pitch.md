# Upstream pitch — Omarchy Dive as a first-party Omarchy plugin

**Status: DRAFT — do not post, file, rename the repository, or contact maintainers without Aymen's explicit approval.** Per the `omarchy-contribute` skill: feature ideas go to GitHub **Discussions → Suggestions** on `omacom/omarchy` (not issues); verified bugs go to issues; anything machine-posted must end with a line naming the model and harness that produced it.

## Proposed Discussion title

Add Omarchy Dive: voice-first computer-use with your own AI provider (shell plugin + daemon)

## Category

Suggestions (https://github.com/omacom/omarchy/discussions/categories/suggestions)

## Draft body

> Hi Omarchy team,
>
> I built **Omarchy Dive**, an Omarchy-only voice computer-use assistant, and would like to offer it for first-party inclusion in a future Omarchy update.
>
> **What it does**
> - Hold Super+D push-to-talk (Super+Alt+W/Shift+W for quick write/rewrite), speak (Hex dictation), and an AI model sees screenshots of your desktop and drives the mouse/keyboard (click, type, keys, scroll, drag, launch apps), annotates the screen, and carries out the whole task end-to-end. A confirmation gate is on by default for risky keywords/actions; full access is opt-out.
> - HUD is a genuine Omarchy shell `panel` + `service` plugin inside `omarchy-shell` (`OverlayWindow`, qualified theme tokens, i18n catalogs, ShellIpc), with Stop and lock-screen auto-close. `plugin/Service.qml` supervises the bundled daemon; no separate Quickshell process.
> - Runs as a small Bun/TypeScript daemon + CLI bundled in the plugin repo; zero npm runtime dependencies; uses Hyprland/grim/ydotool/wl-clipboard/Hex/parec.
>
> **Why it fits Omarchy**
> - It is Omarchy-only by design: its installer and doctor require Omarchy 4.6+, the shell plugin system, Hyprland, and Hex.
> - It reuses existing Omarchy model/credential surfaces instead of asking users to re-enter keys: Omarchy Voice keyring (`secret-tool service omarchy-voice`), `~/.config/omarchy/agents/<provider>.json`, OpenCode auth, and standard env vars; presets cover OpenCode Go (default), OpenAI, Anthropic (native Messages API), Google, OpenRouter, DeepSeek, Fireworks, MiniMax, Synthetic, Z.ai, Mistral, xAI, Groq, Ollama and any OpenAI-compatible endpoint.
> - It complements rather than replaces `omarchy voice` (speech-first, desktop actions restricted to local brains) and `omarchy agent computer` (accessibility/pointer CLI): Dive adds the cloud/local vision-model loop with annotations, full-access autonomous execution, and an MCP server.
> - Safety: confirmation gate on by default (risky keywords + request_approval), opt-out full access, Stop as emergency cancel; password-manager capture guard; local redacted audit log; no shell tool; credentials never logged; private window capture option.
>
> **What I am asking**
> - Feedback on whether this belongs upstream as `omarchy.dive` (plugin id) and an `omarchy dive` command route via an `omarchy-pkgs` package.
> - If yes, I am happy to prepare the PR: move/keep the plugin under Omarchy's plugin layout, add `i18n` catalogs beyond English, package the daemon, and adjust naming/paths per Omarchy conventions.
>
> Repo (public): https://github.com/rh0kzy/omarchy-dive (MIT). Marketplace plugin id: `io.github.rh0kzy.omarchy-dive`. Demo recording/screenshots: `preview.gif` at the repository root.
>
> Thanks!
>
> Drafted by DeepSeek V4.1 Flash 1214 via OpenCode.

## Pre-post checklist (all require Aymen's approval)

- [x] Rename GitHub repo to `rh0kzy/omarchy-dive` (2026-12-18), local remote updated; public visibility approved 2026-12-22.
- [ ] Tag/release v1.0.0; attach `preview.gif` of HUD + a safe provider switch test.
- [ ] Package for Arch/Omarchy (AUR `omarchy-dive` or omarchy-pkgs recipe; depends `bun`, `ydotool`, `wl-clipboard`, `grim`; optional `pulseaudio-utils`/`pipewire-pulse` tools for `parec`).
- [ ] Verify `bash scripts/install.sh` live on Omarchy 4.6 (plugin enabled, HUD renders with state fixtures/live listen, Stop and optional Allow/Deny click through, doctor green).
- [ ] Confirm provider endpoint URLs for minimax/synthetic/zai against docs (currently overridable via config).
- [ ] Translate `plugin/i18n/en.json` to more Omarchy locales (optional before upstream; fallback is English).
- [ ] Search omacom/omarchy Discussions/issues for prior art/duplicates before posting.
- [ ] Post Discussion with demo media after Aymen reviews the exact text; end with accurate model/harness attribution line.
- [ ] If accepted: switch plugin id to `omarchy.dive`, move plugin QML to Omarchy chosen location, add first-party command metadata (`# omarchy:summary=...` etc. on an `/usr/bin/omarchy-dive` wrapper or `/usr/share/omarchy/bin/omarchy-dive`) so `omarchy dive` routes, add `omarchy-pkgs` recipe, submit PR to `omacom/omarchy` following its `AGENTS.md` and `./test/all`.
- [ ] If declined or deferred: keep third-party id `io.github.rh0kzy.omarchy-dive` and `omarchy plugin add` install path.
