# Publish Omarchy Dive as an Omarchy Plugin — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `rh0kzy/omarchy-dive` a public, one-command-installable, marketplace-listed Omarchy plugin (`io.github.rh0kzy.omarchy-dive`) that passes compatibility validation and the Automated Security Baseline with no findings.

**Architecture:** The repository becomes the plugin: `manifest.json` declares `panel` + `service`; `plugin/Service.qml` supervises the bundled Bun daemon through `bin/omarchy-dive daemon` using a Quickshell `Process`; `plugin/Dive.qml` uses plugin-local launcher paths and `ShellIpc` methods (`hold`, `release`, `stop`, `quick`, `rewrite`) instead of requiring a global CLI. The daemon is single-instance via an owner-only runtime lock. `scripts/install.sh` shrinks to optional desktop integration and legacy cleanup. The repo is sanitized, given a root preview and versioned `1.0.0`, made public, validated, and submitted through the marketplace issue form.

**Tech Stack:** Bun 1.4.4 + TypeScript (zero runtime npm deps), Quickshell/QML (Omarchy shell plugin APIs), Bash installer scripts, Hyprland/grim/ydotool/wl-clipboard/Hex/parec.

**Spec:** `docs/superpowers/specs/2026-12-22-publish-omarchy-dive-plugin-design.md`

## Global Constraints

- Plugin id `io.github.rh0kzy.omarchy-dive` (lowercase, outside `omarchy.*`); manifest and `package.json` version `1.0.0`; one plugin per repository.
- Repository root must contain `manifest.json` (schemaVersion 1, required fields `id`, `name`, `version`, `author`, `description`, plus `license`), `README.md` with install/usage/dependencies/removal, `LICENSE`, and a root preview (`preview.png|jpg|jpeg|webp|avif|gif`, ≤ 50 MB, ≤ 40 MP; animated GIF ≤ 300 frames / 120 MP).
- No symlinks in the plugin folder; no second Quickshell process; plugin install never runs an install hook or requires sudo.
- QML uses `import qs.Commons as Commons` and only qualified `Commons.Color` / `Commons.Style` / `Commons.Translations` (Qt 6.12 safety).
- No deterministic baseline findings: no `curl`/`wget` piped to a shell, no unpinned git build/execution, no passwordless `NOPASSWD` sudoers, no PID from `/tmp` passed to privileged process control.
- `safety.requireConfirmation` stays `true` by default; credentials never logged/written to state; no secrets or personal data in the public repo.
- Submission is made only after Aymen's explicit approval; category `Productivity`; tags `ai, hyprland, quickshell`.

## Review Focus

1. **Fresh Omarchy with Bun missing:** `omarchy plugin add ... --enable` succeeds, the HUD loads, but the backend cannot start. Expected: a clear actionable message (`omarchy pkg add bun`) via launcher stderr/README/doctor, no crash loop or silent dead state. Pinned in Task 2 (launcher/doctor) and Task 6 (README).
2. **Old systemd daemon + plugin-supervised daemon:** an existing `omarchy-dive.service` from a prior install is still running while `Service.qml` starts its own daemon. Expected: exactly one daemon owns the control socket; second start exits cleanly; installer removes/ disables the legacy unit. Pinned in Task 2 (lock tests) and Task 3 (installer tests).
3. **Plugin disable/remove/shell restart while running:** the daemon child must exit with the plugin, clean its socket/lock, and not leave an orphan holding the microphone or control socket. Pinned in Task 2 (Process lifecycle in `Service.qml`) and Task 9 (live remove/update verification).
4. **Installer touching user config without consent:** `scripts/install.sh` must not rewrite `~/.config/opencode/*` or migrate configs unless explicitly requested (`--migrate` or an explicit interactive yes). Pinned in Task 3 (`tests/installer.test.ts`).
5. **Public repo leaking PII or a baseline finding:** a personal email address appears in `docs/e2e.md`, `docs/spikes.md`, `tests/actuator.test.ts`, and `src/doctor.ts` contains a `curl … | bash` fix string. Expected: sanitized current tree, history audited/rewritten with approval, regex test guards findings. Pinned in Task 4 and Task 7.

---

### Task 1: Plugin identity, version, and packaging invariants

**Files:**
- Create: `src/plugin-meta.ts`, `tests/packaging.test.ts`
- Modify: `manifest.json`, `package.json`, `src/doctor.ts`, `src/setup.ts`, `scripts/install.sh`, `scripts/uninstall.sh`, `tests/installer.test.ts`, `tests/doctor.test.ts`, `tests/setup.test.ts`

**Interfaces:**
- `src/plugin-meta.ts` exports `PLUGIN_ID = "io.github.rh0kzy.omarchy-dive"`, `PLUGIN_VERSION = "1.0.0"`, `PLUGIN_REPO_URL = "https://github.com/rh0kzy/omarchy-dive"`.
- `manifest.json`: `id = PLUGIN_ID`, `version = PLUGIN_VERSION`, `license = "MIT"`, add `"repository": PLUGIN_REPO_URL`.
- `package.json`: `version = "1.0.0"`.

- [ ] **Step 1: Write the failing packaging test**

Create `tests/packaging.test.ts` with test `"manifest, package metadata, and plugin-meta constants match marketplace requirements"`: read `manifest.json`, `package.json`, import `src/plugin-meta.ts`; assert `schemaVersion === 1`, `id === PLUGIN_ID`, `version === PLUGIN_VERSION === package.json.version`, `author`, `description`, `license` non-empty strings, `id` matches `/^[a-z0-9][a-z0-9._-]*$/` and does not start with `omarchy.`, every `entryPoints` value is a relative path whose repo file exists.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/packaging.test.ts`
Expected: FAIL (manifest id is `rh0kzy.dive`, package version `0.1.0`, module missing).

- [ ] **Step 3: Implement identity constants and replace hardcoded id/version**

Create `src/plugin-meta.ts`. Update `manifest.json` and `package.json` fields. Replace `"rh0kzy.dive"` literals with `PLUGIN_ID` imports in `src/doctor.ts` and `src/setup.ts`; update shell scripts `PLUGIN_ID`, `PLUGIN_DIR`, messages and paths to `io.github.rh0kzy.omarchy-dive` (old `rh0kzy.dive` references kept only where they name the legacy path to remove). Update test fixtures/expectations in `tests/installer.test.ts`, `tests/doctor.test.ts`, `tests/setup.test.ts`.

- [ ] **Step 4: Run tests**

Run: `bun test tests/packaging.test.ts tests/installer.test.ts tests/doctor.test.ts tests/setup.test.ts`
Expected: PASS.

- [ ] **Step 5: Validate plugin manifest**

Run: `bun run validate:plugin`
Expected: `validate-plugin: OK — io.github.rh0kzy.omarchy-dive v1.0.0 (panel -> plugin/Dive.qml; ...)`.

Run: `tmp=$(mktemp -d) && git archive HEAD | tar -x -C "$tmp" && omarchy plugin validate "$tmp"; rm -rf "$tmp"`
Expected: validation passes on the clean archive.

- [ ] **Step 6: Commit**

```bash
git add manifest.json package.json src/plugin-meta.ts src/doctor.ts src/setup.ts scripts/install.sh scripts/uninstall.sh tests/packaging.test.ts tests/installer.test.ts tests/doctor.test.ts tests/setup.test.ts
git commit -m "chore(plugin): align plugin id and version for marketplace"
```

---

### Task 2: Single-instance daemon, QML service supervisor, and plugin-local ShellIpc

**Files:**
- Create: `src/daemon-lock.ts`, `tests/daemon-lock.test.ts`, `plugin/Service.qml`, `tests/plugin-runtime.test.ts`
- Modify: `src/daemon.ts`, `src/cli.ts`, `bin/omarchy-dive`, `manifest.json`, `plugin/Dive.qml`, `scripts/hypr-bindings.lua`

**Interfaces:**
- `src/daemon-lock.ts`: `export class DaemonAlreadyRunningError extends Error { constructor(pid: number) }`; `export function acquireDaemonLock(runtimeDir: string): { lockPath: string; release: () => void }`. Lock path `<runtimeDir>/daemon.lock`, mode `0600`, content PID. `acquireDaemonLock` creates with `openSync(..., "wx", 0o600)`; on `EEXIST` reads PID, checks `process.kill(pid, 0)`, throws `DaemonAlreadyRunningError(pid)` if alive, unlinks and retries once on `ESRCH`/invalid content; `release()` unlinks only if the file still contains this process's PID.
- `manifest.json`: `"kinds": ["panel", "service"]`, `"entryPoints": { "panel": "plugin/Dive.qml", "service": "plugin/Service.qml" }`.
- `plugin/Service.qml`: `Item { visible: false }` with `readonly property string launcher` = parent of resolved plugin dir + `/bin/omarchy-dive`; `Process` command `["/bin/bash", launcher, "daemon"]`, `running: true`, stdout/stderr `SplitParser` logging `omarchy-dive:`; restart with 2 s delay up to 5 consecutive failures while component alive (reset counter after 30 s uptime); no restart when destroyed.
- `plugin/Dive.qml`: `function backend(args)` calls `Quickshell.execDetached(["/bin/bash", root.launcher].concat(args))`; replace all `Quickshell.execDetached(["omarchy-dive", ...])` and `root.setSetting` paths with `root.backend([...])`; `ShellIpc target: "dive"` keeps `refresh/update/close/settings` and adds `hold()`, `release()`, `listen()`, `stop()`, `quick()`, `rewrite()` each invoking `root.backend([...])` and returning `"ok"`.
- `bin/omarchy-dive`: resolves `BUN="${OMARCHY_DIVE_BUN:-$(command -v bun || true)}"` after PATH setup; if empty or not executable print to stderr `omarchy-dive: Bun is not installed. Install it with: omarchy pkg add bun` and exit 127; otherwise `exec "$BUN" run ...`.
- `scripts/hypr-bindings.lua`: bindings call `omarchy-shell -q dive hold`, `omarchy-shell -q dive release`, `omarchy-shell -q dive stop`, `omarchy-shell -q dive quick`, `omarchy-shell -q dive rewrite`.

- [ ] **Step 1: Write failing lock tests**

`tests/daemon-lock.test.ts` tests:
- `"acquireDaemonLock creates an owner-only lock and releases it"`: temp runtime dir; acquire; expect `statSync(lockPath).mode & 0o077 === 0`, `readFileSync` trimmed equals `String(process.pid)`; release; expect file gone; reacquire succeeds.
- `"second acquire in the same runtime dir throws DaemonAlreadyRunningError"`: acquire twice in one process using a child PID check? Use same process: first acquire, second call throws `DaemonAlreadyRunningError` (current PID alive).
- `"stale lock with dead pid is replaced"`: write lock with pid `999999`; acquire succeeds and file contains current PID.
- `"release does not unlink another owner's lock"`: acquire, overwrite lock with other pid, call release, file remains.

Run: `bun test tests/daemon-lock.test.ts` — expect FAIL (module missing).

- [ ] **Step 2: Implement `src/daemon-lock.ts` and wire `runDaemon`**

In `src/daemon.ts` `runDaemon`, call `acquireDaemonLock(paths.runtimeDir)` before `startControlServer`; on `DaemonAlreadyRunningError` log `omarchy-dive daemon: already running (pid <pid>)` and return without unlinking the socket; release lock in the stop path and in a `finally`. Update `src/cli.ts` daemon command to propagate return. Run lock tests — expect PASS.

- [ ] **Step 3: Write failing plugin runtime tests**

`tests/plugin-runtime.test.ts` tests:
- `"manifest declares panel and service entry points that exist"`: kinds contains `panel` and `service`; both entry point files exist; service entry file contains `Process` and `daemon`.
- `"QML does not call global omarchy-dive CLI"`: `plugin/Dive.qml` does not match `/execDetached\(\[\s*"omarchy-dive"/` and contains `ShellIpc` functions `hold`, `release`, `stop`, `quick`, `rewrite`.
- `"hypr bindings use shell IPC"`: `scripts/hypr-bindings.lua` contains `omarchy-shell -q dive hold` and `omarchy-shell -q dive release`.

Run: `bun test tests/plugin-runtime.test.ts` — expect FAIL.

- [ ] **Step 4: Implement `plugin/Service.qml`, update `plugin/Dive.qml`, `manifest.json`, bindings, and launcher**

Apply interfaces above. Keep `plugin/Dive.qml` existing behavior for `update`/`refresh`/`close` throughout. Run `bun test tests/plugin-runtime.test.ts tests/daemon-lock.test.ts` — expect PASS.

- [ ] **Step 5: Verify local launcher failure and plugin validation**

Add test `"launcher fails with actionable Bun fix when Bun is unavailable"` to `tests/plugin-runtime.test.ts`: spawn `/bin/bash bin/omarchy-dive status` with `OMARCHY_DIVE_BUN=/nonexistent`; expect exit code 127 and stderr contains `omarchy pkg add bun`. Run `bun test tests/plugin-runtime.test.ts` — expect PASS.

Run: `tmp=$(mktemp -d) && git archive HEAD | tar -x -C "$tmp" && omarchy plugin validate "$tmp"; rm -rf "$tmp"`
Expected: validation passes with service entry point.

- [ ] **Step 6: Commit**

```bash
git add src/daemon-lock.ts src/daemon.ts src/cli.ts bin/omarchy-dive manifest.json plugin/Service.qml plugin/Dive.qml scripts/hypr-bindings.lua tests/daemon-lock.test.ts tests/plugin-runtime.test.ts
git commit -m "feat(plugin): self-start daemon and shell IPC controls"
```

---

### Task 3: Optional installer, removal of systemd daemon dependency, doctor/setup updates

**Files:**
- Modify: `scripts/install.sh`, `scripts/uninstall.sh`, `src/doctor.ts`, `src/setup.ts`, `scripts/demo-task.sh`, `tests/installer.test.ts`, `tests/doctor.test.ts`, `tests/setup.test.ts`
- Delete: `systemd/omarchy-dive.service.in`

**Interfaces:**
- `scripts/install.sh` behavior: requires `omarchy`; if `omarchy plugin list --json` lacks enabled `PLUGIN_ID`, runs `omarchy plugin add <url> --enable --yes` where `<url>` = `git -C "$REPO_DIR" remote get-url origin` fallback `https://github.com/rh0kzy/omarchy-dive.git`; links `~/.local/bin/omarchy-dive` to `bin/omarchy-dive`; installs icon template overlays/desktop entry and pins dock; disables/removes legacy `opendive*`, `omarchy-dive-voice*`, `omarchy-dive.service`, old plugin dir `rh0kzy.dive`; does NOT copy the plugin or install/write a systemd unit; legacy config + OpenCode MCP rewrite only on `--migrate`; prints bindings snippet and `Run: omarchy-dive doctor`. Accepts `--yes` and `--migrate`.
- `scripts/uninstall.sh`: removes plugin via `omarchy plugin remove <PLUGIN_ID> --yes`, removes CLI symlink/desktop/icon/legacy units/dock pin, leaves config/state.
- `src/doctor.ts`: add `daemonStatus?: () => Promise<boolean>` to `DoctorDeps` (default: call `sendControlCommand(paths.controlSocket, "status")` from `src/state.ts`, resolving `true` on success and `false` on throw). Replace the `service` (`systemctl --user is-active omarchy-dive.service`) check with a `daemon` check using `daemonStatus`, detail `daemon running` / `daemon not running (started by the plugin service)`; fix `omarchy plugin enable io.github.rh0kzy.omarchy-dive; omarchy restart shell`. `plugin` check uses `PLUGIN_ID` with fix `omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable; omarchy restart shell`.
- `src/setup.ts`: `needsInstall` based on plugin check only; on accept runs `bash scripts/install.sh --yes`; messages updated for plugin id and no daemon service.
- `scripts/demo-task.sh`: replace systemd start hint with `omarchy-shell -q dive hold`/plugin wording.

- [ ] **Step 1: Update failing installer/doctor/setup tests**

Update `tests/installer.test.ts`:
- fake `omarchy plugin list --json` reflects a marker file that fake `plugin add` creates; fake `plugin add` logs args to a log file and exits 0.
- install test expects `plugin add` called with origin URL + `--enable --yes` when plugin missing, no `omarchy-dive.service` written, legacy units/plugin old id removed, new plugin id referenced, CLI/desktop/icon/dock behavior preserved, OpenCode MCP config untouched by default and rewritten with `--migrate` backup.
- uninstall test expects `omarchy plugin remove io.github.rh0kzy.omarchy-dive --yes` logged and legacy units removed.

Update `tests/doctor.test.ts`: `daemonStatus` env resolves running/not running; `plugin` fix text updated; remove `systemctl --user is-active omarchy-dive.service` stub. Update `tests/setup.test.ts` stubs for new id and no service check.

Run: `bun test tests/installer.test.ts tests/doctor.test.ts tests/setup.test.ts` — expect FAIL.

- [ ] **Step 2: Rewrite `scripts/install.sh` and `scripts/uninstall.sh`**

Implement the interface; delete `systemd/omarchy-dive.service.in` and update any references in docs/README later (Task 6). Ensure shellcheck-style quoting and `bash -n` pass.

- [ ] **Step 3: Update `src/doctor.ts`, `src/setup.ts`, `scripts/demo-task.sh`**

Apply interface changes; export/inject `daemonStatus` in doctor options for tests.

- [ ] **Step 4: Run tests**

Run: `bun test tests/installer.test.ts tests/doctor.test.ts tests/setup.test.ts && bun run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/install.sh scripts/uninstall.sh src/doctor.ts src/setup.ts scripts/demo-task.sh tests/installer.test.ts tests/doctor.test.ts tests/setup.test.ts systemd/omarchy-dive.service.in
git commit -m "refactor(installer): make plugin add self-sufficient and drop systemd daemon"
```

---

### Task 4: Automated Security Baseline compliance

**Files:**
- Modify: `src/doctor.ts`, `tests/doctor.test.ts`
- Create: `tests/security-baseline.test.ts`

**Interfaces:**
- Remove the `curl -fsSL https://bun.sh/install | bash` fix string; Bun fix becomes `omarchy pkg add bun` (detail updated accordingly).
- `tests/security-baseline.test.ts` scans runtime inputs (`manifest.json`, every entry point, `README.md`, `bin/`, `src/`, `scripts/`, `package.json`) for deterministic findings: curl/wget piped to a shell, `cargo install --git` without full 40-char `--rev`, `NOPASSWD` broad sudoers, and `/tmp` PID passed to `sudo`/`pkexec`/privilege wrapper.

- [ ] **Step 1: Write failing baseline regression test**

Create test `"runtime files contain no deterministic security-baseline findings"`: recursively collect files from the listed paths; regex checks:
- `/\\b(?:curl|wget)\\b[^\\n|]*\\|\\s*(?:\\/bin\\/)?(?:ba)?sh\\b/i`
- `/cargo\\s+install\\s+--git\\s+\\S+(?![^\\n]*--rev\\s+[0-9a-f]{40})/i`
- `/NOPASSWD\\s*:\\s*ALL/i`
- `/\\/tmp\\/[^\\s"']*pid[^\\n]*(?:sudo|pkexec)/i`
Ignore `docs/` and `tests/` (excluded by marketplace scan); assert every match array is empty with file path + line detail.

Run: `bun test tests/security-baseline.test.ts` — expect FAIL on `src/doctor.ts` curl-pipe line.

- [ ] **Step 2: Fix doctor Bun fix and any test expectations**

Replace the curl fix with `omarchy pkg add bun`; update `tests/doctor.test.ts`. Re-run test — expect PASS.

- [ ] **Step 3: Document expected review capabilities**

Add a short `## Marketplace capabilities` subsection to the design spec (or README maintainer note in Task 6) listing that baseline may report `installer`, `package-manager`, `service-management`, `privilege` because of `scripts/install.sh`, `omarchy pkg add` fix strings, `ydotool.service` handling, and `usermod` instructions; confirm no deterministic finding patterns remain.

- [ ] **Step 4: Commit**

```bash
git add src/doctor.ts tests/doctor.test.ts tests/security-baseline.test.ts docs/superpowers/specs/2026-12-22-publish-omarchy-dive-plugin-design.md
git commit -m "fix(security): remove curl-pipe-shell fix and guard baseline rules"
```

---

### Task 5: Qt 6.12 / Omarchy 4.6 QML qualification

**Files:**
- Modify: `plugin/Dive.qml`, `plugin/Service.qml`
- Create: `tests/qml-compat.test.ts`

**Interfaces:**
- `plugin/Dive.qml` imports `qs.Commons as Commons` (remove unqualified `import qs.Commons`); every style/color reference is `Commons.Style.*` / `Commons.Color.*` / `Commons.Translations`.
- `tests/qml-compat.test.ts`: `"QML entries import qs.Commons only as alias"` (no line matching `/^\s*import\s+qs\.Commons\s*$/m`), `"QML entries use qualified Style and Color references"` (no match `/(?<!Commons\.)\bStyle\./` or `/(?<!Commons\.)\bColor\./` in non-comment/non-string code — implement a simple line scan excluding lines whose first non-space is `//` and quoted property values), `"QML entries use theme tokens and don't access authentication services"` (assert no `AuthService`/`omarchy-auth` strings).

- [ ] **Step 1: Write failing QML compatibility test**

Create test with the assertions above; run `bun test tests/qml-compat.test.ts` — expect FAIL on unqualified `Style.` and `import qs.Commons`.

- [ ] **Step 2: Fix qualification**

In `plugin/Dive.qml`: remove unqualified import; replace `Style.` → `Commons.Style.` and verify remaining `Color.` references are `Commons.Color.`; keep `import qs.Ui` and other imports. In `plugin/Service.qml`: use only `import Quickshell`, `import Quickshell.Io`, `import QtQuick` as needed. Run test — expect PASS.

- [ ] **Step 3: Run strict qmllint**

Run: `/usr/lib/qt6/bin/qmllint -I "$OMARCHY_PATH/shell" plugin/Dive.qml plugin/Service.qml`
Expected: exit 0, no errors (review warnings; fix any new errors). Also run `bun test tests/i18n.test.ts` — expect PASS.

- [ ] **Step 4: Commit**

```bash
git add plugin/Dive.qml plugin/Service.qml tests/qml-compat.test.ts
git commit -m "fix(plugin): qualify qs.Commons imports for Qt 6.12"
```

---

### Task 6: Marketplace-ready README and documentation

**Files:**
- Modify: `README.md`, `docs/omarchy-guide.md`, `docs/upstream-pitch.md`
- Create: `tests/readme.test.ts`

**Interfaces (README required sections/content):**
- Required headings/sections: `## Requirements` (or Dependencies), `## Install`, `## Usage`, `## Removal` (or Uninstall).
- Install primary path:
  ```sh
  omarchy pkg add bun
  omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable
  omarchy restart shell
  ```
  Then bindings snippet using `omarchy-shell -q dive hold` / `release`, `stop`, `quick`, `rewrite`; optional desktop integration `git clone … && bash scripts/install.sh` (explain it installs `~/.local/bin/omarchy-dive`, icon, desktop entry, dock pin; never edits Hyprland config; legacy migrations only with `--migrate`).
- Dependencies explicitly documented: Omarchy 4.6+, Hyprland/Wayland, Bun (`omarchy pkg add bun`), `grim`, `ydotool` (input group + user service), `wl-clipboard`, Hex, `parec`, optional `espeak-ng`, AI provider (OpenCode Go default or other).
- Removal: if installer used, `bash scripts/uninstall.sh` first; then remove binding line + `hyprctl reload`; `omarchy plugin remove io.github.rh0kzy.omarchy-dive`; delete config/state (`~/.config/omarchy/dive.json`, `~/.local/state/omarchy-dive`, runtime dir) — mention data kept otherwise.
- Update status line/id/version/tests badge/architecture/component table: remove "currently private", update id and plugin-only install, describe `plugin/Service.qml` daemon supervision, remove systemd unit references, note global CLI optional, privacy/safety unchanged (confirmation default true), limitations updated.
- Update `docs/upstream-pitch.md` and `docs/omarchy-guide.md` private/outdated statements (`Super+Alt+Space` vs `Super+D`, full-access default vs confirmation gate true, private repo).

- [ ] **Step 1: Write failing README test**

`tests/readme.test.ts` tests:
- `"README documents marketplace install, dependencies, usage, and removal"`: contains `omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable`, `io.github.rh0kzy.omarchy-dive`, `omarchy plugin remove io.github.rh0kzy.omarchy-dive`, the strings `bun`, `grim`, `ydotool`, `wl-clipboard`, `Hex`, `parec`, headings matching `/^## (Install|Requirements|Dependencies|Usage|Removal|Uninstall)\b/m` for at least Install, Usage, Removal.
- `"README does not claim the repository is private or use the stale curl install"`: not `/currently private/i`; not `/curl\\s+-fsSL\\s+https:\\/\\/bun\\.sh\\/install/i`; no `systemctl --user enable --now omarchy-dive.service` as install instruction.
- `"manifest id appears consistently in README"`: no `rh0kzy.dive` except legacy migration note? assert no occurrences.

Run: `bun test tests/readme.test.ts` — expect FAIL.

- [ ] **Step 2: Rewrite README and fix docs**

Apply interface content; preserve accurate feature/safety/config/provider/MCP docs, fix stale count badge. Verify commands in README match `scripts/hypr-bindings.lua` and plugin launcher paths. Run README test — expect PASS.

- [ ] **Step 3: Commit**

```bash
git add README.md docs/omarchy-guide.md docs/upstream-pitch.md tests/readme.test.ts
git commit -m "docs: rewrite install and removal for marketplace plugin"
```

---

### Task 7: Public-repository hygiene (PII/secrets/dangling files)

**Files:**
- Modify: `docs/e2e.md`, `docs/spikes.md`, `tests/actuator.test.ts`, `docs/superpowers/**` where personal paths/emails appear, `Git.control` (verify tracked/ignored), `.gitignore`
- Audit: git history (`git log --all`), untracked ignored files (`.opencode/context.md`)

**Interfaces:**
- No personal email address or home-directory path in tracked files; test fixtures use `user@example.com`; docs/e2e retains technical evidence without Gmail address/account/message contents (replace with `<redacted test account>`).
- Audit commands: `git grep -nE 'aymen|belkadi|@gmail\.com|~'`, `git log --all -p -- . ':!*.pdf' | grep -nE 'sk-[A-Za-z0-9]{16,}|api[_-]?key\\s*[:=]\\s*[A-Za-z0-9]|@gmail\\.com|~'`; run `gitleaks detect --source . --log-opts="--all"` if installed (else pattern grep). Record findings.
- If history contains PII/secrets: obtain Aymen's explicit approval, then rewrite with `git filter-repo --replace-text <patterns>` (or squash to fresh initial commit); never push rewritten history without approval.

- [ ] **Step 1: Audit current tree and history**

Run the audit commands above; list every personal data hit and any secret-like string. Inspect `git ls-files` for `Git.control`, `.opencode`, `.superpowers`, local paths. Check whether `.opencode/context.md` is tracked (`git ls-files .opencode`).

- [ ] **Step 2: Sanitize current tree**

Replace the email in `docs/e2e.md`, `docs/spikes.md`, `tests/actuator.test.ts` with `user@example.com`; redact Gmail account/message details in `docs/e2e.md`; replace `~/...` paths in tracked docs with `/home/<user>/...` or `~/Projects/...`; update/remove `Git.control` if tracked; keep technical test semantics (tests still assert `user@example.com`).

- [ ] **Step 3: Verify**

Run: `git grep -nE 'aymen|belkadi|@gmail\\.com|~' -- . ':!docs/superpowers'` (and check docs/superpowers); `bun test` — expect all pass.

- [ ] **Step 4: Commit and decision gate for history rewrite**

Commit sanitization. If history audit found PII/secrets, stop and ask Aymen to approve history rewrite before making repo public; otherwise note clean history and proceed.

```bash
git add -A
git commit -m "chore: sanitize personal data for public repository"
```

---

### Task 8: Root preview asset, CI hardening, and release version

**Files:**
- Create: `preview.gif` (or `preview.png`) at repo root
- Modify: `README.md` (embed preview at top), `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `tests/packaging.test.ts`

**Interfaces:**
- `preview.gif` (preferred) or static `preview.png`: real HUD demo (hold Super+D, Listening/Thinking/working/final/Stop or annotations), 1280×720 at ≤ 10 fps for 6–10 s (≤ 100 frames, ≤ 92 MP total) or 960×540 at ≤ 12 fps for 6–10 s (≤ 120 frames, ≤ 62 MP total); per-frame ≤ 40 MP, file ≤ 50 MB, animated GIF ≤ 300 frames and ≤ 120 MP total; no symlink.
- CI: stage clean archive for plugin validation (manifest + plugin only or `git archive`), run `bun install --frozen-lockfile`, typecheck, lint, format check, `bun test` (covers packaging/readme/security/qml tests), installer tests, validate plugin fallback; optionally run `scripts/validate-plugin.ts .`. Release workflow remains tag-triggered and uploads source tarball.
- `tests/packaging.test.ts` extended: `"root preview exists and matches marketplace limits"` asserts a file matching `/^preview\.(png|jpe?g|webp|avif|gif)$/i` exists at root, is not a symlink, size ≤ 50*1024*1024; if `ffprobe`/`identify` absent, only check extension/size.

- [ ] **Step 1: Add failing preview test**

Extend `tests/packaging.test.ts` with preview test; run `bun test tests/packaging.test.ts` — expect FAIL (missing preview).

- [ ] **Step 2: Record and add preview**

Record a real demo on the live Omarchy session (use `wf-recorder`/`gpu-screen-recorder` or a short screen capture + `ffmpeg` to GIF: 1280×720 at ≤ 10 fps for 6–10 s, or 960×540 at ≤ 12 fps for 6–10 s, optimize with palette). Copy to repo root as `preview.gif` (or static `preview.png` screenshot). Verify dimensions/frames: `ffprobe -v error -select_streams v:0 -show_entries stream=width,height,nb_frames -of csv=p=0 preview.gif` (or `identify preview.gif`) and confirm `width * height * frames <= 120000000`; size `ls -lh preview.gif` ≤ 50 MB. Embed `![Omarchy Dive preview](preview.gif)` near README top.

- [ ] **Step 3: Harden CI and verify**

Update `.github/workflows/ci.yml`/`release.yml` validation staging to validate clean checkout with `omarchy plugin validate .` (or staged clean archive) and ensure new tests run. Run locally: `bun run typecheck && bun run lint && bun run format:check && bun test`.
Expected: PASS. Run `bun run scripts/validate-plugin.ts .` and clean archive `omarchy plugin validate`. Commit.

```bash
git add preview.gif README.md .github/workflows/ci.yml .github/workflows/release.yml tests/packaging.test.ts
git commit -m "feat(release): add marketplace preview and package checks"
```

---

### Task 9: End-to-end validation, make public, tag v1.0.0, and submit

**Files:**
- Modify: `docs/e2e.md` (sanitized verification record)
- No code changes expected unless live test finds a defect.

**Interfaces:**
- Required checks (all pass before submission):
  - `bun run typecheck`, `bun run lint`, `bun run format:check`, `bun test`
  - `tmp=$(mktemp -d) && git archive HEAD | tar -x -C "$tmp" && omarchy plugin validate "$tmp"; rm -rf "$tmp"`
  - `/usr/lib/qt6/bin/qmllint -I "$OMARCHY_PATH/shell" plugin/Dive.qml plugin/Service.qml`
  - `omarchy-shell shell rescanPlugins && omarchy plugin list --json | jq -e 'any(.[]; .id == "io.github.rh0kzy.omarchy-dive" and .enabled == true)'`
  - install from clean clone:
    ```sh
    omarchy plugin remove io.github.rh0kzy.omarchy-dive --yes 2>/dev/null || true
    omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable --yes
    omarchy restart shell
    ```
    Verify HUD/settings, `omarchy-shell -q dive hold` / `release`, Stop, `quick`, one daemon process (`pgrep -fc "src/cli.ts daemon"` == 1), second `bin/omarchy-dive daemon` exits 0 "already running", plugin remove stops daemon and removes plugin dir or leaves config; reinstall works.
  - clean-account / fresh VM test on Omarchy 4.6 with Bun absent→installed via `omarchy pkg add bun`.
- Submission preparation (requires Aymen's explicit approval before creating issue):
  - Public repo: after Task 7 clean audit and approval, `gh repo edit rh0kzy/omarchy-dive --visibility public --accept-visibility-change-consequences`; verify `gh repo view rh0kzy/omarchy-dive --json visibility,isPrivate` → PUBLIC; push `main` and tag `v1.0.0` (`git tag v1.0.0 && git push origin main v1.0.0`); verify CI green on public main and `preview.gif` served.
  - Create issue from exact template:
    ```
    Title: [Plugin]: Omarchy Dive
    ### Repository URL
    https://github.com/rh0kzy/omarchy-dive
    ### Category
    Productivity
    ### Tags
    ai, hyprland, quickshell
    ### Suggest a missing tag
    _No response_
    ### Maintainer notes
    Self-contained Omarchy shell plugin (panel + service) that supervises a bundled Bun daemon; optional scripts/install.sh only adds desktop integration and never runs during `omarchy plugin add`. Requires Bun (`omarchy pkg add bun`), grim, ydotool, wl-clipboard, Hex, parec; uses user-provided AI provider credentials. Expected baseline capabilities: installer, package-manager, service-management, privilege (ydotool/input-group guidance). Safety: confirmation gate on by default, local redacted audit log, password-manager capture guard, no shell tool. Preview: preview.gif.
    ### Submission checklist
    - [x] The repository is public and contains installation and removal instructions.
    - [x] I have documented the plugin license and any external dependencies.
    - [x] I confirm that I own or have permission to submit this plugin and its preview assets.
    - [x] The plugin does not overwrite user configuration without explicit consent.
    - [x] I understand that approval is for listing and is not a security review.
    ```
  - Command: `gh issue create --repo omacom/omarchy-plugin-marketplace --title "[Plugin]: Omarchy Dive" --body-file /tmp/omarchy-dive-submission.md` (only after approval; keep exact heading order/spacing and all checklist items checked).

- [ ] **Step 1: Run full local validation suite** (commands above). Record outputs.

- [ ] **Step 2: Live plugin-add / ShellIpc / single-instance / removal test**; fix any failures with tests added in relevant task and re-run suite.

- [ ] **Step 3: Fresh-user/VM validation on Omarchy 4.6**; record in sanitized `docs/e2e.md`; commit.

- [ ] **Step 4: Public visibility, push, tag, CI green** — gated on Aymen's explicit approval; verify public repo state.

- [ ] **Step 5: Open submission issue** — gated on Aymen's explicit approval; verify bot validation comment says valid manifest/README/license/preview and security baseline outcome; if `review-required`, confirm reported capabilities match maintainer notes; if `needs-fixes`, fix in a new commit and update issue; never merge around findings.

- [ ] **Step 6: Confirm listing** on plugins.omarchy.org search for `io.github.rh0kzy.omarchy-dive`/Omarchy Dive and verify displayed install command `omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable`; report result.

---

## Self-review notes

- **Spec coverage:** identity/version (Task 1), self-contained plugin install + daemon lifecycle + ShellIpc (Tasks 2, 3), Qt/QML constraints (Task 5), baseline findings and capabilities (Task 4), README/removal/dependencies/checklist (Task 6), PII/public audit (Task 7), preview/CI/version (Task 8), validation/public/tag/submission (Task 9). Every publish-page requirement maps to a task or global constraint.
- **Type/name consistency:** `PLUGIN_ID`, `PLUGIN_VERSION`, `PLUGIN_REPO_URL`, `acquireDaemonLock`, `DaemonAlreadyRunningError`, `backend(args)` are defined once and referenced with the same names in later tasks.
- **Review Focus mapping:** five risk lines each have tests/verification in Tasks 2–4, 6–7, 9.
