# Revert Omarchy Dive to Direct Hex Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Omarchy Dive use the installed Hex dictation command directly again, removing the absorbed Rust voice engine, its duplicate configs/models/history, and its service from the runtime and repository.

**Architecture:** Restore the pre-absorption Hex integration baseline (`3c00c09`): `HexAdapter` (`hex dictation start/stop --print/cancel`), `ParecMicWatcher` + `SilenceDetector`, and the old daemon/config/CLI/doctor/quick wiring. Delete the `engine/` crate and all absorbed voice modules. Restore old installer/docs/tests and add explicit retirement of any installed `omarchy-dive-voice` service/binary so existing machines stop running both stacks. Hex remains the single owner of dictation settings, models, cleanup, history, and vocabulary.

**Tech Stack:** Bun 1.4.4 + TypeScript (zero runtime deps), Bash installer/systemd user units, Hex CLI 3.9.x, PipeWire `parec` VAD, git history baseline `3c00c09`.

**Spec:** `docs/superpowers/specs/2026-12-18-omarchy-dive-design.md` (pre-absorption design, where Hex is the dictation backend) plus the decisions below.

## Decisions

- **Chosen approach:** restore the old Hex CLI + `parec` integration exactly (baseline `3c00c09`) and remove the absorbed engine. Lowest risk, matches the user's "old config" request, and deletes duplicate code/config/models/services.
- **Rejected:** keeping the engine behind a flag — still duplicates config, models, history, and build maintenance.
- **Rejected for now:** a new adapter over Hex's local API/events (`/dictations`, SSE events). It would avoid `parec` double capture and could improve barge-in, but is new work outside this revert; can be a later separate project.
- **Single config source:** `~/.config/omarchy/dive.json` keeps only Omarchy Dive settings (`provider`, `safety`, `capture`, `voice` thresholds, `hexStartTimeoutMs`, `hexStopTimeoutMs`, `quick.cleanup`). `dive-voice.json`, the voice model catalog/cache, cleanup bundle, and voice history are retired.
- **Non-destructive where possible:** never touch `~/.local/share/hex` or `~/.config/hex`; only remove Omarchy Dive's duplicated engine files after a backup in Task 4.

## Global Constraints

- Baseline to restore from: commit `3c00c09` (`feat(bindings): rebind Omarchy Dive listen to Super+D`).
- Do not reintroduce any `engine/` Rust code, `omarchy-dive-voice.service`, `voice` CLI subcommands, or `dive-voice.json` path.
- Keep Hex as an explicit required dependency: doctor checks `hex` binary/status/permissions, `omarchy default dictation` == `hex`, and `parec`.
- No new npm/runtime dependencies; `bun test` must pass after every task.
- Commit and push each task; update the Obsidian session note/description and run `bash ~/.local/bin/obsidian-sync.sh` after completion.
- Existing installed `omarchy-dive-voice.service`, its drop-in directory, and `~/.local/bin/omarchy-dive-voice` must be disabled/removed by install and uninstall.

## Review Focus

- Hex missing, stopped, or permissions not ready when `listen`/`quick` is pressed: daemon must enter `error` phase with a readable message, never stay stuck in `listening` or spawn a fallback engine.
- `parec` missing: silence auto-stop is disabled with a doctor warning; manual `listen`/stop and quick write still work, no crash.
- Empty/no-speech transcript from Hex (exit 4) and transcript whitespace: maps to `no-speech`/`No speech detected.`, not an error or pasted blank text.
- Legacy `omarchy-dive-voice.service` still enabled during upgrade: installer disables/removes unit, drop-in dir, and binary; daemon uses Hex only.
- Duplicate engine data cleanup: only `~/.config/omarchy/dive-voice.json` and `~/.local/share/omarchy-dive` (backed up first) are removed; Hex's own `~/.local/share/hex` and `~/.config/hex` stay byte-for-byte untouched.

---

### Task 1: Restore Hex Adapter, Mic Watcher, and VAD Modules

**Files:**
- Create (restore from `3c00c09`): `src/hex.ts`, `src/mic.ts`
- Modify (restore from `3c00c09`): `src/voice.ts` (restores `SilenceDetector` alongside `isStopPhrase`)
- Create (restore from `3c00c09`): `tests/hex.test.ts`, `tests/mic.test.ts`, `tests/voice.test.ts`

**Interfaces:**
- Consumes: `Config["voice"]`, `RunCommand` from `src/exec.ts`
- Produces: `HexAdapter` with `start(): Promise<void>`, `stopAndTranscribe(): Promise<HexStopResult>`, `cancel(): Promise<void>`; `HexStopResult = {status:"ok";transcript:string} | {status:"no-speech"} | {status:"error";message:string}`; `ParecMicWatcher` implementing `MicWatcher`; `SilenceDetector`; `isStopPhrase(transcript: string): boolean`

- [ ] **Step 1: Restore the pre-absorption modules and their tests**

```bash
git checkout 3c00c09 -- src/hex.ts src/mic.ts src/voice.ts tests/hex.test.ts tests/mic.test.ts tests/voice.test.ts
```

- [ ] **Step 2: Run the focused tests**

Run: `bun test tests/hex.test.ts tests/mic.test.ts tests/voice.test.ts`
Expected: PASS (covers `hex dictation` argv/rc 4/timeout/errors, `parec` watcher lifecycle, silence detection, stop phrases).

- [ ] **Step 3: Commit**

```bash
git add src/hex.ts src/mic.ts src/voice.ts tests/hex.test.ts tests/mic.test.ts tests/voice.test.ts
git commit -m "revert(voice): restore Hex adapter and parec VAD watcher"
```

---

### Task 2: Restore Hex Daemon, Config, CLI, Doctor, and Quick Write

**Files:**
- Modify (restore from `3c00c09`): `src/config.ts`, `src/cli.ts`, `src/daemon.ts`, `src/doctor.ts`, `src/quick.ts`
- Modify (restore from `3c00c09`): `tests/config.test.ts`, `tests/daemon.test.ts`, `tests/doctor.test.ts`, `tests/quick.test.ts`
- Delete absorbed runtime modules/tests: `src/context.ts`, `src/voice-catalog.ts`, `src/voice-cli.ts`, `src/voice-config.ts`, `src/voice-engine.ts`, `src/voice-rewrite.ts`, `tests/cli.test.ts`, `tests/context.test.ts`, `tests/docs.test.ts`, `tests/migrate-hex.test.ts`, `tests/voice-cli.test.ts`, `tests/voice-config.test.ts`, `tests/voice-engine.test.ts`, `tests/voice-rewrite.test.ts`

**Interfaces:**
- Consumes: `HexAdapter`, `HexStopResult`, `ParecMicWatcher`, `MicWatcher` from Task 1; `cleanDictation`, `rewriteDictation`, `readSelectionText` from restored `src/quick.ts`
- Produces: `Config` with `hexStartTimeoutMs: number`, `hexStopTimeoutMs: number` and `voice` without engine timeouts; `DivePaths` without voice discovery/engine paths; `DiveDaemon` options `hex?: HexLike`, `createMicWatcher?: (config: Config) => MicWatcher`; `HexLike = {start():Promise<void>; stopAndTranscribe():Promise<HexStopResult>; cancel():Promise<void>}`; CLI without `voice` subcommand; doctor checks `hex status --json`, `omarchy default dictation` == `hex`, `parec`

- [ ] **Step 1: Restore the Hex runtime wiring and old tests**

```bash
git checkout 3c00c09 -- src/config.ts src/cli.ts src/daemon.ts src/doctor.ts src/quick.ts \
  tests/config.test.ts tests/daemon.test.ts tests/doctor.test.ts tests/quick.test.ts
```

- [ ] **Step 2: Delete the absorbed voice runtime modules and tests**

```bash
rm -f src/context.ts src/voice-catalog.ts src/voice-cli.ts src/voice-config.ts src/voice-engine.ts src/voice-rewrite.ts \
  tests/cli.test.ts tests/context.test.ts tests/docs.test.ts tests/migrate-hex.test.ts \
  tests/voice-cli.test.ts tests/voice-config.test.ts tests/voice-engine.test.ts tests/voice-rewrite.test.ts
```

- [ ] **Step 3: Verify the full Bun suite is green**

Run: `bun test`
Expected: PASS; all Hex-era daemon/config/quick/doctor tests pass; no test file imports deleted voice modules.

- [ ] **Step 4: Commit**

```bash
git add -A src tests
git commit -m "revert(daemon): restore direct Hex dictation integration"
```

---

### Task 3: Remove Engine Packaging and Restore Installer, Docs, and Tests

**Files:**
- Modify (restore from `3c00c09`): `.gitignore`, `package.json`, `scripts/install.sh`, `scripts/uninstall.sh`, `tests/installer.test.ts`
- Modify (restore from `3c00c09`): `README.md`, `docs/e2e.md`, `docs/omarchy-guide.md`, `docs/upstream-pitch.md`
- Delete absorbed engine/docs/packaging: `engine/` (tracked files via `git rm -r engine`, then `rm -rf engine` for ignored `target/`), `scripts/build-engine.sh`, `scripts/migrate-hex.ts`, `systemd/omarchy-dive-voice.service.in`, `THIRD_PARTY_NOTICES.md`, `docs/superpowers/plans/2026-12-18-absorb-hex-voice.md`, `docs/superpowers/specs/2026-12-18-absorb-hex-voice-design.md`

**Interfaces:**
- Consumes: GitHub/Omarchy CLI/systemd, fake test env from `tests/installer.test.ts`
- Produces: `scripts/install.sh` and `scripts/uninstall.sh` that remove legacy `omarchy-dive-voice.service`, its drop-in directory `omarchy-dive-voice.service.d`, and `~/.local/bin/omarchy-dive-voice`; `package.json` without `test:engine`/`engine:build`; README/docs describing Hex + `parec` requirements

- [ ] **Step 1: Restore old packaging/docs/tests and remove engine files**

```bash
git checkout 3c00c09 -- .gitignore package.json scripts/install.sh scripts/uninstall.sh \
  README.md docs/e2e.md docs/omarchy-guide.md docs/upstream-pitch.md tests/installer.test.ts
git rm -r engine scripts/build-engine.sh scripts/migrate-hex.ts systemd/omarchy-dive-voice.service.in \
  THIRD_PARTY_NOTICES.md docs/superpowers/plans/2026-12-18-absorb-hex-voice.md \
  docs/superpowers/specs/2026-12-18-absorb-hex-voice-design.md
rm -rf engine
```

- [ ] **Step 2: Add legacy voice-service retirement to `scripts/install.sh`**

In the legacy service-removal block near `opendive.service`, add:

```bash
# Retire the absorbed voice engine service if present.
systemctl --user disable --now omarchy-dive-voice.service >/dev/null 2>&1 || true
rm -f "$UNIT_DIR/omarchy-dive-voice.service" "$BIN_DIR/omarchy-dive-voice"
rm -rf "$UNIT_DIR/omarchy-dive-voice.service.d"
```

Update the final installer echo to mention Hex is used directly and that `~/.config/omarchy/dive-voice.json` / `~/.local/share/omarchy-dive` are no longer used (data left in place; manual cleanup optional).

- [ ] **Step 3: Add legacy voice-service removal to `scripts/uninstall.sh`**

Include `omarchy-dive-voice.service` in the disable command and unit `rm -f` list, remove `omarchy-dive-voice.service.d` and `~/.local/bin/omarchy-dive-voice`, and update the final echo text accordingly.

- [ ] **Step 4: Extend installer/uninstaller tests for retirement**

In restored `tests/installer.test.ts`, make fake `systemctl` append its args to `$SYSTEMCTL_LOG`, seed a fake installed engine in both cases:
- install test: create `$HOME/.config/systemd/user/omarchy-dive-voice.service`, `$HOME/.config/systemd/user/omarchy-dive-voice.service.d/test.conf`, `$HOME/.local/bin/omarchy-dive-voice`; assert all three are gone after install and `$SYSTEMCTL_LOG` contains `--user disable --now omarchy-dive-voice.service`.
- uninstall test: same seeds; assert all three are removed after uninstall and `$SYSTEMCTL_LOG` contains `--user disable --now omarchy-dive-voice.service`.

- [ ] **Step 5: Run the full suite**

Run: `bun test`
Expected: PASS; installer tests verify Hex-era install plus legacy engine removal; README/docs contain Hex and `parec` requirements.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "revert(install): restore Hex installer and retire voice engine service"
```

---

### Task 4: Deploy on the Live Machine and Remove Duplicate Engine Data

**Files:** none in repo (live system + Obsidian note)

**Interfaces:**
- Consumes: restored `scripts/install.sh`, `scripts/uninstall.sh`, Hex installation at `~/.local/share/hex` / `~/.config/hex`
- Produces: active `omarchy-dive.service` using Hex; no `omarchy-dive-voice.service`/binary; duplicate engine files backed up and removed; clean doctor output

- [ ] **Step 1: Run install and restart the daemon**

Run:
```bash
bash scripts/install.sh
systemctl --user restart omarchy-dive.service
systemctl --user is-active omarchy-dive.service
systemctl --user is-active omarchy-dive-voice.service || true
test ! -e "$HOME/.local/bin/omarchy-dive-voice" && echo "legacy engine binary removed"
```
Expected: install exits 0; `omarchy-dive.service` active; voice service inactive/not found; legacy binary removed.

- [ ] **Step 2: Verify health and Hex dependency**

Run:
```bash
bun test
omarchy-dive doctor
hex status --json
omarchy default dictation
```
Expected: tests pass; doctor reports `hex` ok, `dictation backend=hex`, `audio` parec found/warn only if missing; Hex permissions ready.

- [ ] **Step 3: Smoke-test with the real microphone**

Run `omarchy-dive listen`, speak a short instruction, pause ~1.4 s; verify HUD shows listening → working and the transcript comes from Hex. Then run `omarchy-dive quick --raw`, speak, verify text is typed via Hex + `parec`. (Manual test is required because virtual Loopback capture was unreliable in the previous session.)

- [ ] **Step 4: Back up and remove duplicate engine-only data**

After confirming Hex's own data is intact and the user approves removal:
```bash
mkdir -p "$HOME/backups"
tar -czf "$HOME/backups/omarchy-dive-engine-data-$(date +%Y%m%d-%H%M%S).tgz" \
  "$HOME/.config/omarchy/dive-voice.json" "$HOME/.local/share/omarchy-dive" 2>/dev/null || true
rm -f "$HOME/.config/omarchy/dive-voice.json"
rm -rf "$HOME/.local/share/omarchy-dive"
```
Verify `~/.config/omarchy/dive.json` (Omarchy Dive settings), `~/.local/share/hex`, and `~/.config/hex` remain untouched; check `/run/user/$UID/omarchy-dive/voice.json` is gone.

- [ ] **Step 5: Update Obsidian tracking and sync**

Update the session note `debug-delai-vulkan.md` (or new session note) with revert execution/verification and add it to `description.md` if a new note is created; run:
```bash
bash ~/.local/bin/obsidian-sync.sh "Docs: revert Omarchy Dive to direct Hex integration"
```
