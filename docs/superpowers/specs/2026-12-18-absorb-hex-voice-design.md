# Absorb Hex voice stack into Omarchy Dive — design

Date: 2026-12-18
Status: approved — 2026-12-18 (approved with plan execution; browser v1 and source-build choices settled)
Author: OpenCode session (DeepSeek V4.1 Flash 1214) + Aymen
Research: `/tmp/opencode/hex` (anomalyco/hex commit `13901d721779c2f3f61764520f1e4f24e94a5374`, v3.9.0, MIT)

## Intent

Omarchy Dive must stop calling the external `hex` binary while keeping (and owning) the local voice capabilities Dive relies on. Hex is a complete local voice appliance (native Rust, ~590k lines, 144 MB Linux binary) built on `transcribe.cpp`, Silero VAD and the Cleanup Tagger v3 ONNX model. Omarchy Dive currently uses only a thin slice of it: `hex dictation start|stop --print|cancel`, `hex status --json`, and the Omarchy `dictation` default check, plus its own `parec` RMS watcher and a cloud cleanup call for quick write.

The user chose (2026-12-18) to absorb **the voice core plus full Hex dictation parity** (not Meetings, Annotate/Screenshots, Hex UI/mobile/updater), with a **slim Rust engine extracted from Hex + the Bun daemon**, and to **reuse the local Hex models and migrate Hex settings, vocabulary and history**. Follow-up choices: **v1 supports global + per-application/window modes only** (callers may supply optional browser context; no automatic browser URL lookup), and **packaging is a local source build first** (Rust/CMake/Vulkan prerequisites, with binary override for dev/tests; prebuilt releases/AUR are later).

## Goals

1. **No runtime dependency on `hex`**: no `hex` command invocation, no `hex` status/permissions checks, no Omarchy `dictation == hex` requirement, no separate `parec` VAD watcher.
2. **Own the voice stack locally**: microphone capture, Silero VAD, streaming/offline STT via `transcribe-cpp`, model catalog/download/verification, Cleanup Tagger v3, output pipeline, vocabulary, history, transforms and local API.
3. **Full Hex Linux dictation parity**:
   - audio capture with device selection and levels, pre-roll/release tail/resampling, digital-silence handling, plus Dive's auto-stop-on-silence and barge-in events;
   - 21 GGUF speech models (default Parakeet Unified English, streaming) with languages, Auto, GPU/CPU device selection, custom GGUF import, model management commands;
   - Parakeet streaming partials, offline fallback, timestamps (none/segment/word where supported), WAV/audio-file transcription (`transcribe <file>`, same media formats as Hex);
   - full output pipeline: spoken formatting/symbols, filler words, Italian cleanup, numbers, English casing, tech terms, global and per-mode replacements (per-application/window modes; optional browser context accepted from callers), cleanup tagger, dictation styles, vocabulary (shared + per-mode, sounds-like, boost), AI rewrite through Dive's provider layer, user transforms;
   - searchable bounded history (Off/24h/7d/30d/Forever, raw/final/processing metadata; Hex kinds `dictation|raw|printed|send|voice_action` preserved), `paste-last`, history clear;
   - authenticated local HTTP API compatible where practical with Hex (`/health`, `/capabilities`, `/models`, `/models/{id}/prepare`, `/transcriptions`, `/processing`, `/streams`, `/dictations`) plus dictation control/events for Dive;
   - CLI parity under `omarchy-dive voice …` (`dictate start|stop|toggle|cancel`, `transcribe`, `paste-last`, `model`, `vocabulary`, `history`, `settings`, `commands`, `service`/status).
4. **Zero regressions in Omarchy Dive**: existing HUD/plugin, Super+D binding, daemon state machine, providers, MCP, safety/audit, quick write and tests keep working; quick-write cleanup becomes local.
5. **Non-destructive migration**: reuse Hex's verified models (~1 GB already on disk) and migrate Hex vocabulary, modes, replacements, history and transform config with backups; never delete or alter Hex's files.
6. **Honest packaging**: engine source is MIT-attributed; build via Cargo or use a prebuilt binary; model weights are downloaded on demand under their own licenses, never committed.

## Non-goals

- Hex's Rune desktop UI, updater/release service, iOS/Android apps, macOS/Windows-specific code (Apple Speech/CoreML/Apple Intelligence/EventKit/Windows hosts), trays/onboarding.
- Meetings (recording, diarization, notes, calendar, transcript MCP), Annotate/Screenshots/OCR and Hex's global-shortcut portal, sound effects and live input-method typing. These are separate programs if ever wanted.
- Replacing Omarchy's system dictation backend (`omarchy default dictation`) or editing `/usr/share/omarchy`. Omarchy Dive's voice stack is self-contained; an upstream adapter can be proposed later.
- Automatic browser URL/host extraction on Hyprland (browser extension, remote debugging or AT-SPI integration). v1 matches Browsers as applications/window titles; API callers may pass `browserHost`/`browserUrl` optionally. Website-only modes are a separate later enhancement, not dead code in v1.
- Prebuilt engine release artifacts, installer downloads or AUR packaging: v1 builds from source with documented prerequisites; release pipeline is later.
- Implementing Hex's OpenCode service discovery/rewrite client: AI rewrite uses Omarchy Dive's existing provider adapters and credentials.
- Shipping model weights in the repo or depending on `hex`/the `hex` GitHub release downloader at runtime (model URLs remain pinned `handy-computer` Hugging Face repos and Hex's `model-cleanup-tagger-3` release; see Risks).
- Copying Hex's `control`, `linux`, `desktop`, `rune_ui`, `meeting`, `capture_host`, `app_settings` UI or `local_api` desktop wiring into the engine. Port only the needed logic and add small engine compatibility shims.

## Anti-goals (failure even if it works)

- Any runtime call to `hex`, `hex status`, or requiring `omarchy default dictation == hex`.
- Losing model warmth/streaming or hanging/duplicating microphone capture while daemon and engine both read audio.
- Breaking offline/unit tests: engine tests run without microphone, model downloads or network; Bun tests run with a fake voice client.
- Migrating Hex data lossily or deleting Hex's data/model cache.
- Sending audio, transcripts, typed text or credentials to logs/argv/cloud by accident; local STT must keep audio on-machine.
- Depending on a Rust toolchain at runtime for installed users, or failing install without a clear build/prebuilt path.

## Constraints

- Omarchy 4.6+, Hyprland/Wayland, Bun 1.4.4 + TypeScript zero npm runtime deps, flat `src/`, existing conventions (double quotes, semicolons, `+` concatenation).
- Hex 3.9.0 Linux stack pins: `transcribe-cpp = "=0.6.0"` patched to `https://github.com/anomalyco/transcribe.cpp` rev `e5570b1e4584eacfb075d245366dc22a940e0f6e` (features `vulkan` on Linux); CMake args `-DGGML_NATIVE=OFF -DTRANSCRIBE_USE_SYSTEM_BLAS=OFF` and `-DGGML_VULKAN_SHADER_TYPES=f32,f16,q8_0,q5_0 -DGGML_VULKAN_MUL_MAT_ID=OFF`; x86-64-v3 CPU floor for portable builds.
- Model catalog and artifacts copied from Hex: 21 GGUF models + macOS-only Apple Speech; Parakeet Unified English Q8_0 (731,357,568 bytes, sha256 `4b50b6dd…f38795`) is the default streaming model; Silero VAD v6.2 F32 GGUF for speech detection.
- Cleanup Tagger v3.1 ONNX archive: `https://github.com/anomalyco/hex/releases/download/model-cleanup-tagger-3/HexCleanupTagger-3-onnx.zip` (26,975,342 bytes, sha256 `e8e468e3…42ce`), uses `tract-onnx` on Linux (already in Hex deps) and `runtime.json` schema 3.
- Licenses: Hex code MIT (Copyright 2026 Christopher Langton); transcribe.cpp/ggml MIT; Silero VAD MIT; Cleanup Tagger Apache-2.0 (ModernBERT base Apache-2.0); downloaded speech models carry their own licenses (e.g. Parakeet Unified English NVIDIA Open Model License; Parakeet v2/v3 CC-BY-4.0). Add `THIRD_PARTY_NOTICES` and `engine/UPSTREAM.md`.
- Bun daemon currently has `voice` config (`autoStopOnSilence`, `bargeIn`, `silenceMs: 1400`, `speechRmsThreshold: 700`, `silenceRmsThreshold: 450`) and `hex*TimeoutMs`; these drive Dive behavior and the engine's auto-stop.
- Live service restarts, real microphone captures and installing/enabling systemd units require explicit user approval during verification; offline tests are mandatory.
- Source build path: Arch prerequisites documented as `rust`, `cmake`, `clang`/C++ compiler, `vulkan-headers`, `shaderc` (glslc), plus git fetch of the pinned `transcribe.cpp`; CPU-only build supported via cargo feature/flag without Vulkan. No prebuilt downloads in v1; `OMARCHY_DIVE_VOICE_BIN` overrides the binary for dev/tests.
- Extraction boundary: Hex's dictation/transcription modules reference `crate::control`, `crate::linux`, macOS/Windows/accessibility/desktop code (~156 references in dictation). Port by copying a focused file set into `engine/` and adding `engine/src/compat.rs` shims for settings/labs/observations/context, stripping desktop/control/macOS/Windows branches; write the engine HTTP server new on top of reused auth/SSE/body-limit helpers rather than copying `local_api.rs` wholesale.

## Approaches considered

1. **Slim Rust engine extracted from Hex + Bun daemon (chosen).** New `engine/` crate (`omarchy-dive-voice`) reusing/adapting Hex's Rust modules for models, audio, STT, VAD, cleanup, output pipeline, transforms, history and local API; runs as an Omarchy Dive user service; Bun daemon/CLI talk to it over a local authenticated API. Keeps Hex fidelity and test fixtures while excluding Rune/UI/mobile/updater deps and keeping Bun as the agent/HUD/provider brain.
2. **Fork/vendor the Linux subset of Hex.** Maximum fidelity but brings a ~590k-line tree, heavy Rune/wgpu/wayland dependencies, slow builds and hard upstream divergence. Rejected.
3. **TypeScript rewrite + minimal native STT binary.** Smallest native surface, but a multi-month rewrite and parity gaps in streaming Parakeet, local cleanup, vocabulary biasing, timestamps and transforms. Rejected.

## Design

### Process architecture

```
Hyprland / Omarchy shell plugin (HUD)          OpenCode MCP / CLI
                │                                     │
        Bun daemon  omarchy-dive.service ── HTTP ─┐   │
        (agent loop, providers, quick, HUD,       │   │
         safety, config dive.json,                │   │
         src/voice-rewrite.ts callback server)    │   │
                │  local authenticated HTTP       ▼   ▼
                ├──────────────────────► omarchy-dive-voice.service (Rust engine)
                │  rewrite callback ◄───  (audio capture, VAD, models, STT,
                │                         cleanup/pipeline, history, API)
                └──────────────────────► CLI `omarchy-dive voice …`
```

- New Rust binary `omarchy-dive-voice` runs as user unit `omarchy-dive-voice.service` (`Restart=on-failure`, `PartOf=graphical-session.target`), owning microphone, warm model, model downloads, cleanup tagger, transform runtime, history store and its config.
- It binds `127.0.0.1:<ephemeral>` and writes an owner-only discovery file `$XDG_RUNTIME_DIR/omarchy-dive/voice.json` (`{ "port", "token", "apiVersion": "1", "pid" }`, mode 0600). Every request requires `Authorization: Bearer <token>` and a loopback Host; constant-time token comparison; no CORS. Runtime dir is created 0700.
- Bun daemon, CLI and tests use `src/voice-engine.ts` reading that discovery file. The daemon no longer spawns or watches `hex`/`parec`.
- If the service is not running, read-only file commands still work where possible; `omarchy-dive voice transcribe <file>` may run `omarchy-dive-voice transcribe-embedded` as a short-lived child (stdin lease like Hex's `service --embedded`), while listening/dictation commands report that the voice service is not running with the `systemctl --user start omarchy-dive-voice.service` hint.

### Configuration and paths

| Thing | Path | Notes |
| --- | --- | --- |
| Dive agent/provider/HUD config | `~/.config/omarchy/dive.json` | Existing; `voice` timing/barge-in stays; old `hexStartTimeoutMs`/`hexStopTimeoutMs` accepted as fallback for new `voice.startTimeoutMs`/`voice.stopTimeoutMs`; `quick.cleanup` stays |
| Voice engine config | `~/.config/omarchy/dive-voice.json` | New, 0600, modeled on the supported subset of Hex `settings.json` (transcription selection/device, cleanup, vocabulary + boost, `dictation_processing` modes, history retention, audio/listener options, supported `labs` flags). Hex's source is `$XDG_DATA_HOME/hex/settings.json` (default `~/.local/share/hex/settings.json`), not `~/.config/hex`; migration tolerates its absence |
| Models | `$XDG_DATA_HOME/omarchy-dive/models` (default `~/.local/share/omarchy-dive/models`) | Same flat layout and `.verified.json` receipts as Hex; cleanup bundle in `cleanup-v3/`. Hex's source is `~/.local/share/hex/models/` including `cleanup-v3/` inside it |
| History | `$XDG_DATA_HOME/omarchy-dive/history.json` | Engine-owned, atomic writes 0600; migrated Hex entries |
| Transform config | `~/.config/omarchy/dive/` (`dive.config.ts`/`.js`, `dive.d.ts`, `AGENTS.md`, `tsconfig.json`) | Accepts `@dive/commands` and legacy `@hex/commands` import alias; trust decisions in `~/.config/omarchy/dive/` |
| Runtime/discovery | `$XDG_RUNTIME_DIR/omarchy-dive/voice.json` | Owner-only; also `rewrite.json` for daemon rewrite callback |
| State/audit (unchanged) | `~/.local/state/omarchy-dive/audit.jsonl` | Agent tool audit stays in daemon |

Settings writes: CLI/daemon update `dive-voice.json` atomically (temp + rename, preserving unknown keys); the engine watches it and reloads safely between jobs (last good config on parse error). The engine never rewrites `dive-voice.json`; it writes only models/receipts/history.

`audio` listener options in `dive-voice.json` cover microphone choice, `avoid_bluetooth_microphone`, `clean_up_what_i_say`, listener behavior. Dive's silence auto-stop parameters are sent with each dictation start from `dive.json` `voice`; the engine's VAD/silence detector emits `speech-start`/`silence` events, and the selecting client (daemon or CLI) owns calling `POST /dictation/stop` — the engine never auto-stops/transcribes by itself, so there is a single stop owner.

**Supported `labs` switches** in `dive-voice.json` (Hex names/defaults; all other Hex labs keys are ignored on load and preserved on migration): `spoken_formatting`, `filler_words`, `tech_words`, `italian_cleanup`, `dictation_style` (+ `dictation_style_choice`), `stop_phrase` (+ `stop_phrase_text`), `skip_short_rewrites`, `voice_prompt` (+ `voice_prompt_phrase`), `unload_idle` (+ `unload_idle_minutes`), `keep_microphone_open` (+ `keep_microphone_open_seconds`), `parakeet_ultra`, `vocabulary_spellings`, `sound_alike_vocabulary`. macOS/Windows-only and Meetings/Annotate/Shortcuts labs are not ported. API output processing (`/processing`) is always enabled (no `api_processing` lab gate; `capabilities.output_processing` is `true`).

### Engine responsibilities and API

The Rust crate `engine/` (`omarchy-dive-voice`, edition 2024) adapts Hex modules into a slim dependency set (no Rune/wgpu/tokio/mobile/updater; accepts context from caller instead of Wayland/AT-SPI). Core modules and origin:

- `models/`: catalog (`TranscriptionModelId`, `MODELS`, 21 GGUF entries + languages + streaming/vocabulary flags), pinned artifacts, download/resume/verify/receipts, custom GGUF import/rename/remove/repair, preparation progress, model path resolution with legacy reuse.
- `transcription/`: `LocalTranscriber`/GGUF session on `transcribe-cpp`, `TranscriptionEngine` thread ownership, streaming + offline fallback, pause chunks, Silero speech detector (`speech_detector`), language handling, transcript/timestamps, file decoding (symphonia/opuscule) for `transcribe <file>`.
- `audio/`: cpal/ALSA capture (PipeWire via ALSA compatibility), device listing/selection, resampling (`rubato`), pre-roll/release tail, levels, digital silence/near-silent checks, microphone recovery fallback, and speech/silence detection (`speech-start`/`silence` events only; no auto-stop timer action) built on Silero VAD + RMS thresholds.
- `dictation/`: dictation control (start/stop/cancel, print/raw, partials, stop-phrase detector, single-active-dictation slot, queue/serialization), output pipeline (`processor` order): transcript preparation (spoken formatting/symbols, filler words, Italian cleanup), global + mode replacements, Cleanup Tagger v3 (`cleanup/v2` v3 schema-3 decoder + `tract-onnx`), English casing, tech words, vocabulary biasing/corrections, modes by application/window context (optional caller-supplied browser host/url), AI rewrite stage, dictation style, user transformations, processing observations/fallbacks. macOS-only Apple Speech/Apple Intelligence/CoreML branches dropped. Add `engine/src/compat.rs` shims for settings/labs/observations instead of porting Hex `control`/`linux`/`desktop` modules.
- `transforms/`: Hex `personal_commands` QuickJS (`rquickjs`) + TypeScript type stripping (`oxc` deps), built-ins `lowercase`/`spongebob-case`/`no-trailing-punctuation`, fetch/child_process trust hashed approvals, config reload/retry limits; no UI pane, trust via CLI.
- `history/`: retained, bounded, atomic/owner-only store, retention choices, search, latest entry; recording audio retention off by default (out of scope).
- `server/`: local HTTP API (auth, bounded bodies, streaming SSE), model prep SSE, `/transcriptions`, `/processing`, `/streams`, `/dictations` (external host-pushed audio), plus Dive's microphone dictation control and event stream.

Endpoints (names pinned for implementation; request/response shapes follow Hex contracts where one exists):

- `GET /health` → `{ status, version, model: { id, name, ready }, audio: { available, microphone }, dictation: { state, id? }, cleanup: { installed, ready, downloading } }`.
- `GET /capabilities` → `{ audio_formats: ["audio/wav"], partial_transcripts: false, service_capture: true, dictation_partials: true, streams: true, output_processing: true, timestamps: true, control: false, developer_control: false }` (Hex field names; unsupported Hex desktop features report false).
- `GET /models` → catalog + installed/ready/selected info + device; `POST /models/{id}/prepare` SSE progress (`downloading`/`verifying`/`loading`/`ok`/`error`) with optional `language`; `POST /models/cancel`, `POST /models/import`, `POST /models/{id}/rename`, `POST /models/{id}/repair`, `DELETE /models/{id}`, `GET /models/devices`, `POST /models/cleanup-v3/prepare`.
- `POST /transcriptions?model=&language=&timestamps=&process=global` with `audio/wav` body → `{ transcript, durationMs, processed?, segments?, words? }`.
- `POST /processing` (`process=global` required) JSON `{ text }` + optional `language`/`context` → `{ text, processed }`.
- `POST /streams` + `/streams/{id}/audio|events|finish|heartbeat|cancel` (pushed 16 kHz mono audio, SSE partials/segments/final, leases, dictation-first scheduling; same limits as Hex).
- `POST /dictations` + `/dictations/{id}/audio|levels|partials|finish|cancel|heartbeat` for external clients supplying audio (Hex SDK parity). Microphone dictations and pushed-audio `/dictations` share one active dictation slot (second start → `409 dictation-busy`, matching Hex's one-capture rule); `/streams` is separate and yields to dictation-first scheduling as Hex.
- Microphone dictation control for Dive (single stop owner = client): `POST /dictation/start` body `{ raw?, print?, autoStop?, context? }` → `{ id, state: "listening" }`; `POST /dictation/stop` body `{ print?, timeoutMs? }` waits for processed result `{ status: "ok", transcript, rawTranscript?, durationMs, entryId?, processing? }` or `{ status: "no-speech" }`; `POST /dictation/cancel`; `GET /dictation/status` → `{ state, id? }`; and `GET /events` SSE (`state`, `partial`, `level`, `speech-start`, `silence`, `result`, `error`) with event `id` and no replay of old dictations. The engine's VAD/silence detector only emits `speech-start`/`silence`; the client (daemon for barge-in/HUD, CLI for `voice dictate`) calls `/dictation/stop` on `silence` when it wants auto-stop. Leading silence never emits `speech-start`/`silence`.
- History/vocabulary/config helpers through CLI; history endpoints `GET /history?limit=&search=`, `GET /history/latest`, `DELETE /history` (requires `--yes` on CLI); commands endpoints `GET /commands/status`, `POST /commands/init`, `POST /commands/check`, `POST /commands/trust`. `paste-last` obtains latest final text (PasteReuse rules from Hex: printed/raw excluded where Hex excludes them) and Dive's actuator types it.

AI rewrite callback: mode `post_processing.enabled` is not sent to OpenCode. The Bun daemon runs its own minimal authenticated loopback HTTP server (`src/voice-rewrite.ts`), binds `127.0.0.1:<ephemeral>`, writes `$XDG_RUNTIME_DIR/omarchy-dive/rewrite.json` (`{ url, token }`, 0600) at daemon start and removes it at close. When the engine pipeline reaches the rewrite stage it reads that file and calls `POST /rewrite` `{ prompt, model?, deadlineMs }` → `{ text }` (engine builds the full Hex-style prompt with profile instructions, vocabulary, context and raw transcript; daemon forwards `prompt` to `chatCompletion` with `tools: []`, `maxTokens: 2048`, honoring deadline/abort). The daemon resolves the configured Dive provider/model, or a mode `provider/model` override when the prefix is a known provider preset (provider base URL/env defaults + existing credential resolution), and returns `{ error }` on failure/empty output. On failure/unavailable the engine keeps the corrected transcript and records the fallback observation, matching Hex's fail-open behavior. `voice` commands run without the daemon still work; AI rewrite simply falls back. Service unavailable means voice input fails with a clear error — never a cloud STT/cleanup fallback.

Context for per-app modes is sent by the caller (daemon or CLI) with each dictation/processing request: `{ application?, browserHost?, browserUrl?, windowTitle?, source: "dictation"|"typed-text" }`. In v1 the caller reads the active window class/title via `hyprctl activewindow -j` (bounded timeout); browsers match as applications/titles. `browserHost`/`browserUrl` fields are accepted by the API for future/caller use but are not populated automatically on Hyprland in v1 (no Wayland/AT-SPI/browser-extension dependency in the engine).

### Omarchy Dive daemon and CLI integration

- `src/voice-engine.ts` (new): discovery reader, typed HTTP client, SSE consumer, error mapping (`VoiceEngineError`/status codes), timeouts. No new npm dependency (uses global `fetch`).
- `src/hex.ts` removed; `src/daemon.ts` `HexLike` → `VoiceLike` with `start()`, `stopAndTranscribe()`, `cancel()`; daemon's promise queue stays (or engine serializes and daemon awaits); barge-in subscribes to engine `events` (`speech-start` triggers `interruptForVoice()`, `silence` calls `transcribeListening()`), removing `MicWatcher` (`src/mic.ts` removed, `isStopPhrase` stays in `src/voice.ts`; `SilenceDetector` removed). Daemon sends `autoStop` config and active-window context with start; stop returns engine processed text; stop-phrase check unchanged.
- `src/quick.ts`: `cleanDictation` cloud call is removed; quick dictation uses the engine-processed dictation result (local cleanup tagger + replacements/formatting) instead; `--raw` starts the engine raw and skips processing; `--rewrite` (rewrite selected/copied text by spoken instruction) stays provider-backed via `chatCompletion`; rewrite errors keep existing behavior. `quick.cleanup: true` runs fully offline once cleanup model is installed; if the cleanup model is missing/late/fails the engine keeps the corrected transcript (fail-open, no cloud cleanup fallback) and doctor warns. If the voice service is down, listen/quick fail with a clear error (no cloud STT fallback); `voice transcribe` may use embedded engine.
- `src/doctor.ts`: remove `hex status`, `omarchy default dictation`, `parec` checks; add required checks for engine binary, `omarchy-dive-voice.service`/`/health`, model installed/ready; non-required warnings for audio availability and cleanup model status (missing/downloading); keep Omarchy/shell/plugin/provider checks. Report Hex installed/selected only as informational migration note, never failure. Service down makes engine/health/model checks fail with systemctl/install hints.
- `src/cli.ts` adds `voice <subcommand>` delegating to `src/voice-cli.ts`:
  - `voice status [--json]`, `voice service start|restart|stop` (systemd), `voice dictate start|stop|toggle|cancel [--print] [--raw]` (stop pastes via existing `Actuator.type` unless `--print`), `voice paste-last [--print]`, `voice transcribe <file> [--model --language --timestamps --json]`;
  - `voice model list|use|switch|install|cancel|import|rename|repair|remove|status|devices` (mirrors Hex's `hex model`);
  - `voice vocabulary list|add|remove`; `voice history [search <q>] [--limit N] [--json]`, `voice history clear --yes`; `voice settings list|get|set|apply`;
  - `voice commands init|check|trust` (config validation/trust for transforms).
  - Existing top-level commands (`listen`, `quick`, `ask`, `stop`, `status`, `doctor`, `provider`, `mcp`, `history` audit log) keep their names/meaning; dictation history lives under `voice history`.
- `src/config.ts`: replace hex timeouts with `voice.startTimeoutMs`/`voice.stopTimeoutMs` (defaults 10000/65000); keep legacy `hexStartTimeoutMs`/`hexStopTimeoutMs` read compatibility; add `voice.service`/paths as needed but no new required config for users.
- HUD: unchanged plugin contract/state machine; optional `state.partial` may be added for live partial text later (not required for parity); existing `message`/phase transitions remain.

### Build, install and migration

- `engine/Cargo.toml` + `engine/Cargo.lock` committed. Build script `scripts/build-engine.sh` runs `cargo build --release --manifest-path engine/Cargo.toml` with Hex's CMake flags; `vulkan` feature enabled by default on Linux with documented `OMARCHY_DIVE_ENGINE_CPU_ONLY=1`/Cargo feature alternative for CPU-only builds. Build prerequisites documented (Rust, C/C++ toolchain, cmake, `vulkan-headers`, `shaderc`/glslc on Arch; CPU-only path skips Vulkan).
- `scripts/install.sh`:
  1. Resolve engine binary in order: `$OMARCHY_DIVE_VOICE_BIN` override (dev/tests), existing `engine/target/release/omarchy-dive-voice`, else build via `scripts/build-engine.sh`; if Cargo/CMake/prerequisites are missing, fail with exact install guidance (no prebuilt download in v1). Copy the binary to `~/.local/bin/omarchy-dive-voice`.
  2. Install/enable `systemd/omarchy-dive-voice.service` template (ExecStart uses unit placeholder for binary path; user unit in `~/.config/systemd/user`), then existing `omarchy-dive.service`; reload daemon.
  3. Run idempotent migration (`scripts/migrate-hex.ts`, also `omarchy-dive voice migrate-hex`):
     - models: scan `$XDG_DATA_HOME/hex/models` (default `~/.local/share/hex/models`, including `cleanup-v3/` inside it); for each expected artifact whose size/sha256 verifies, copy or hardlink into `$XDG_DATA_HOME/omarchy-dive/models` (never move/delete Hex files); reuse if already present/valid;
     - settings: read `$XDG_DATA_HOME/hex/settings.json` (size-bounded; tolerate missing file) and map supported fields into `dive-voice.json` with backup; skip unsupported/unknown fields without failing;
     - history: read `$XDG_DATA_HOME/hex/history.json` entries, preserve Hex kinds (`dictation|raw|printed|send|voice_action`) and fields in engine schema, write with backup (dedupe by id/time/text); no Hex file modified;
     - transforms: copy `~/.config/hex/hex.config.ts` (and imported folder files) into `~/.config/omarchy/dive/`, keeping `@hex/commands` working via alias or rewriting to `@dive/commands`; do not copy trust approvals (re-approve via `voice commands trust`).
  4. Keep Hex installed/unchanged; print that Hex files were left in place and how to remove later manually.
- `scripts/uninstall.sh` disables/removes `omarchy-dive-voice.service` and installed engine binary alongside existing cleanup; leaves user models/config/history unless explicitly removed.
- `systemd/omarchy-dive-voice.service.in` added; existing `systemd/omarchy-dive.service.in` unchanged except ordering/dependency if needed (`After=omarchy-dive-voice.service` optional).

### Licensing and upstream hygiene

- Add `engine/UPSTREAM.md` recording Hex commit `13901d7…` and v3.9.0, list of adapted modules, and our divergence rules (keep Hex code MIT header/NOTICE; no runtime `hex` dependency).
- Add `THIRD_PARTY_NOTICES.md` (or extend existing) with Hex MIT text, transcribe.cpp/ggml MIT, Silero VAD MIT, Cleanup Tagger Apache-2.0 attribution, and a pointer to model licenses shown by model download metadata/README. Keep `LICENSE` MIT.
- No model weights or engine binaries committed to git. `engine/` source only. Pin all git dependencies by exact rev like Hex.

### Verification and acceptance

- Rust: `cargo test --manifest-path engine/Cargo.toml` — ported Hex unit tests for catalog/custom models, cleanup tagger fixtures/tokenizer/runtime, output pipeline/replacements/vocabulary/styles/English casing, history store/retention, stream scheduling/leases, auth/body limits, file transcribe decoding; server/engine tests use a fake transcriber and temporary dirs; no real microphone/network/model required by default (real-model test opt-in via env/fixture WAV).
- Bun: `bun test` stays green; existing daemon tests run against fake `VoiceLike`; new tests for `voice-engine` discovery/auth/SSE/error mapping, daemon barge-in via engine events, quick local cleanup, doctor without `hex`, CLI `voice` parsing/output, `migrate-hex` fixture (settings/history/models/transforms), installer sandbox updated with engine unit/migration.
- Static: `omarchy plugin validate .`, `bun run` CLI smoke, `cargo clippy`/fmt for engine as practical.
- Live (requires explicit user approval): `scripts/install.sh` builds/installs engine, migration finds existing Parakeet/Silero/cleanup models without re-download; `omarchy-dive doctor` all ok with `hex` hidden from PATH; `omarchy-dive quick` dictates locally cleaned text; `omarchy-dive listen` starts agent flow; barge-in interrupts task on speech; stop phrase cancels; model switch/download; vocabulary/history/transcribe commands.
- Acceptance: on a machine with `hex` uninstalled/not on PATH, Omarchy Dive voice input, quick write, barge-in, local cleanup, models, vocabulary, history and CLI/API all work; migrated Hex data present; existing tests and plugin validation pass; no runtime references to `hex` remain outside attribution/migration docs.

## What is left to the builder

Exact module extraction list and patch shims for Hex modules that reference `app_settings`/`labs`/`control`; precise HTTP request/response schemas and error codes for new `/dictation/*` and `/events`; exact `dive-voice.json` schema and CLI formatting; `scripts/migrate-hex.ts` field mapping and history conversion; systemd unit environment/session setup for microphone access (user service vs daemon environment); AUR/prebuilt release workflow later; browser-host context lookup later; real-model build/test verification on this machine. These are implementation decisions for the plan, not open product questions.
