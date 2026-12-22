# Publish Omarchy Dive as an Omarchy Plugin — Design

**Date:** 2026-12-22
**Status:** Approved design for planning (implementation not started)
**Requirements source:** https://plugins.omarchy.org/publish.html, https://omarchy.org/manual/shell-plugins/, `omacom/omarchy-plugin-marketplace` (`SUBMISSION.md`, `SECURITY.md`, `scripts/build-catalog.mjs`, `scripts/validation`).

## Goal

Get Omarchy Dive listed in the Omarchy plugin marketplace as a public, one-command-installable plugin:

```sh
omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable
```

and pass automated compatibility validation + Automated Security Baseline, then maintainer review (`approved-and-verified`).

## Goals

- Repository root is a valid single plugin (`manifest.json`, README with install/usage/dependencies/removal, LICENSE, root preview).
- `omarchy plugin add <url> --enable` alone yields a working Omarchy Dive: HUD loads inside `omarchy-shell`, daemon starts automatically, push-to-talk/stop/quick work, settings work.
- Plugin id follows the marketplace convention: `io.github.rh0kzy.omarchy-dive` (lowercase, namespaced, outside `omarchy.*`), version `1.0.0`.
- Zero security-baseline findings (no `curl-pipe-shell`, no unpinned git execution, no `NOPASSWD`, no `/tmp` PID privileged control). Review-only capabilities are documented honestly in maintainer notes.
- Repository is public, free of personal data/secrets, with a real preview asset and passing CI.
- Submission is made only after Aymen's explicit approval.

## Non-goals

- First-party inclusion (`omarchy.dive`, `omarchy dive` CLI route in `omarchy-pkgs`). That remains a later, separate path.
- Rewriting the agent on Omarchy's default coding agent (Omaracle model); Omarchy Dive keeps its own vision computer-use loop.
- Preserving the legacy `rh0kzy.dive` install path or systemd-managed daemon as the default; migration cleanup is kept, but the plugin supervises the daemon.
- Streaming/screenshot architecture changes unrelated to packaging.

## Constraints from the publish page / registry

- Repository root = one plugin; `manifest.json` has `schemaVersion: 1`, required `id`, `name`, `version`, `author`, `description`; lowercase id; license; entry points safe relative paths; no symlinks in the plugin folder.
- Root `README.md`, root `LICENSE`, root preview (`preview.png|jpg|jpeg|webp|avif|gif`, ≤ 50 MB, ≤ 40 MP; animated GIF ≤ 300 frames / 120 MP).
- `omarchy plugin add` only clones files, validates the manifest, and enables; it never runs install hooks or asks for sudo. Therefore the plugin must be self-contained.
- Plugin runs inside `omarchy-shell`; never start a second Quickshell process. Backend helper processes launched from QML are allowed (Quickshell `Process`).
- Qt 6.12: qualify `Commons.*` (`import qs.Commons as Commons`), use theme/style tokens; avoid unqualified `Style.*` / `Color.*`.
- No direct host-Bar/Shell internals or authentication services.
- Automated Security Baseline deterministic findings and review capabilities are defined in `SECURITY.md`; `review-required` is publishable after maintainer acceptance of exact capabilities, `needs-fixes` is not.
- Submission form: title `[Plugin]: Omarchy Dive`, headings `Repository URL`, `Category`, `Tags`, `Suggest a missing tag`, `Maintainer notes`, `Submission checklist`; all five checklist items true; exact commit SHA binding.

## Approaches considered

1. **Self-contained plugin repository (chosen).** Repo = plugin. `plugin/Service.qml` (declared as `kinds: ["panel", "service"]`) spawns the Bun daemon through `bin/omarchy-dive daemon` using Quickshell `Process`; panel uses plugin-local launcher paths and `ShellIpc` methods for hold/release/stop/quick; Hyprland bindings call `omarchy-shell -q dive ...`; `scripts/install.sh` becomes optional desktop integration (CLI symlink, icon, desktop entry, dock pin). `omarchy plugin add` is the primary install and works as documented. Trade-off: daemon lifecycle is tied to plugin/shell (good for plugin uninstall, update restarts daemon); requires Bun + runtime dependencies documented and checked by doctor.
2. **Thin HUD plugin + external app package/installer (rejected for marketplace listing).** `omarchy plugin add` would install only a HUD that reads a state file and shells out to `omarchy-dive`, leaving a dead HUD until the user discovers `scripts/install.sh`. Violates the one-command plugin promise and would depict capabilities incompletely.
3. **Rewrite as a wrapper over `omarchy default agent` (rejected).** Matches Omaracle's lean packaging but abandons Omarchy Dive's differentiating vision/actuator loop, MCP, providers and quick-write.

## Architecture details

- **Plugin units:** `manifest.json` (id `io.github.rh0kzy.omarchy-dive`, version `1.0.0`, kinds `panel` + `service`, entry points `plugin/Dive.qml` and `plugin/Service.qml`), `plugin/Dive.qml` (HUD/panel/ShellIpc/settings), `plugin/Service.qml` (backend supervisor), `plugin/i18n/`, `plugin/assets/`.
- **Backend launcher:** `bin/omarchy-dive` stays a Bash wrapper that resolves the repo/plugin root from its own path, adds mise shims/local bin to PATH, checks `bun`, and runs `src/cli.ts`. QML invokes `["/bin/bash", repoRoot + "/bin/omarchy-dive", ...]` so no global symlink is required.
- **Daemon lifecycle:** singleton via lock file `$XDG_RUNTIME_DIR/omarchy-dive/daemon.lock` (atomic create, pid liveness check, stale cleanup) acquired in `runDaemon` before the control socket binds/unlinks. Second instance exits 0 with "already running". `Service.qml` starts `daemon` with Quickshell `Process`, logs stderr, restarts after 2 s on unexpected exit while the plugin is loaded, and stops on component destruction (plugin disable/remove/shell restart).
- **Shell IPC:** `Dive.qml` `ShellIpc` target `dive` keeps `refresh/update/close/settings`, adds `hold/release/listen/stop/quick/rewrite`; each calls the plugin-local CLI asynchronously. Hyprland bindings use `omarchy-shell -q dive hold|release|stop|quick|rewrite`; the installer only prints the snippet (never edits bindings).
- **Optional installer:** `scripts/install.sh` ensures plugin installed via `omarchy plugin add <origin-url> --enable --yes` if missing, then optionally links CLI, installs icon template/desktop entry, pins dock. It removes legacy `opendive*`, `omarchy-dive-voice*`, `rh0kzy.dive`, and old `omarchy-dive.service` user units. Legacy config/OpenCode MCP migration happens only with `--migrate` (or explicit prompt), never silently. Systemd user unit is removed from the product.
- **Packaging state:** `package.json` version `1.0.0`, manifest version `1.0.0`; root `preview.gif` (or png) recorded from a real HUD demo; README rewritten around the one-command install with explicit Requirements and Removal sections.
- **Public repo:** sanitize personal emails/paths in docs/tests, scan history for secrets/PII before changing visibility; rewrite history only with Aymen's approval if needed.

## Configuration / conventions

- `PLUGIN_ID = "io.github.rh0kzy.omarchy-dive"`; marketplace category `Productivity`; tags `ai`, `hyprland`, `quickshell`.
- Runtime paths stay: `~/.config/omarchy/dive.json`, `$XDG_RUNTIME_DIR/omarchy-dive/`, `~/.local/state/omarchy-dive/` (audit/usage), so existing installs keep data.
- QML imports: `import qs.Commons as Commons` and qualified `Commons.Color`, `Commons.Style`, `Commons.Translations`.
- Forked process rules: daemon must remain single-instance; no credentials in argv/logs/state; no `sudo` in plugin runtime; no `curl|bash`.

## Marketplace capabilities

The marketplace Automated Security Baseline statically scans runtime files and the root README. This repository is expected to produce **no deterministic findings** (`curl-pipe-shell` was removed from `src/doctor.ts`; the launcher uses `omarchy pkg add bun`) but may report review-only capabilities: `installer` (`scripts/install.sh`, `scripts/uninstall.sh`, `src/setup.ts`), `package-manager` (`omarchy pkg add …` remediation strings), `service-management` (`ydotool.service` enable/check and legacy unit cleanup), and `privilege` (`usermod`/`sudo` guidance in `doctor` for ydotool input access). These are documented in the submission maintainer notes for exact-capability acceptance.

## Risks and mitigations

- **Bun not installed on stock Omarchy** → README `omarchy pkg add bun`, `doctor` fix (replace curl-pipe fix), `bin/omarchy-dive` exits 127 with exact fix message; plugin HUD/service log it. Confirm whether to add a visible HUD error notice if backend fails to start (test fixture).
- **Existing systemd daemon from old install** → singleton lock prevents double daemon; installer/uninstall removes old unit; README migration note.
- **Security review latency** → expected `review-required` capabilities (`installer`, `package-manager`, `service-management`, `privilege`) documented in maintainer notes; no deterministic findings.
- **PII in current history** (`docs/e2e.md`, `docs/spikes.md`, `tests/actuator.test.ts` contain a personal Gmail address; local paths in docs) → sanitize before public; history audit; approval gate for history rewrite.

## Success criteria

- Clean-archive `omarchy plugin validate` passes; `qmllint -I "$OMARCHY_PATH/shell"` reports no errors; `omarchy-shell shell rescanPlugins && omarchy plugin list --json` shows enabled `io.github.rh0kzy.omarchy-dive`.
- Fresh-user live test via `omarchy plugin add <url> --enable`: HUD renders, hold/release/stop works, daemon starts once, plugin remove stops it.
- `bun test`, typecheck, lint, format check pass; CI green on public `main`.
- Public repo has preview, aligned version `1.0.0`, tag `v1.0.0`, no secrets/PII, README install/removal/dependencies accurate.
- Submission issue opened with exact template and all checklist boxes true; automated validation passes; baseline has no findings; listing reaches `approved-and-verified`.
