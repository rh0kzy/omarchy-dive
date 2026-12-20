# Upstream: anomalyco/hex

Omarchy Dive's `engine/` crate (`omarchy-dive-voice`) adapts the local Linux/headless voice core of [Hex](https://github.com/anomalyco/hex), pinned to:

- Commit: `13901d721779c2f3f61764520f1e4f24e94a5374`
- Version: `3.9.0`
- License: MIT — Copyright (c) 2026 Christopher Langton; full text in `engine/LICENSE.hex` ([`LICENSE.hex`](LICENSE.hex)) and root [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)
- Extraction reference used while porting: `/tmp/opencode/hex` (not committed)

Hex's model catalog values (ids, filenames, repositories, revisions, byte counts, SHA-256 digests and language lists) are copied verbatim so existing model caches and settings round-trip without conversion.

## Adapted modules

Port only the Linux/headless voice core, preserving Hex's MIT headers and attribution comments where files are copied:

- `models/` — the 21 GGUF speech model catalog, artifact pins, languages, download/resume/verify/receipts, custom GGUF import/rename/repair/remove, cleanup bundle installation, and verified legacy-model reuse.
- `transcription/` — `transcribe.cpp` GGUF sessions, streaming partials and offline fallback, Silero speech detection, language handling, timestamps, and audio-file decoding (`transcribe <file>`).
- `audio/` — microphone capture (cpal/ALSA via PipeWire), device selection, resampling, pre-roll/release tail, level meters, digital-silence checks, and speech/silence detection events.
- `dictation/` — dictation control, output pipeline (spoken formatting and symbols, filler words, Italian cleanup, numbers, English casing, tech words, replacements, vocabulary), Cleanup Tagger v3 ONNX runtime (`tract-onnx`), dictation styles, AI rewrite stage, and per-application / per-window modes with optional caller-supplied browser context.
- `transforms/` — user transforms (QuickJS `rquickjs`, TypeScript stripping) with explicit trust decisions for fetch/child-process operations.
- `history/` — bounded, atomic, owner-only history store with retention and search.
- `server/` — the slim local API/server written against the engine state: discovery file, bearer auth, bounded bodies, SSE streams, `/models`, `/transcriptions`, `/processing`, `/streams`, `/dictations` and microphone dictation control, plus the embedded transcribe CLI.
- `compat.rs` — small compatibility shims (settings/labs/observations) in place of Hex desktop/control wiring.

## Module map (initial scaffold)

| Engine file | Hex source | Notes |
| --- | --- | --- |
| `src/models/definitions.rs` | `src/transcription/definitions.rs` | Model definitions, `ModelRef`, `MODELS`; drops `transcribe-cpp` and custom/labs-coupled methods until their modules return. Architecture vocabulary/language helpers inlined from `src/transcription/readiness.rs`. |
| `src/models/artifacts.rs` | `src/transcription/artifacts.rs` (+ `SPEECH_DETECTOR_ARTIFACT` from `src/transcription/models.rs`) | Pinned model files and shared language lists; Silero VAD v6.2 artifact kept. |
| `src/models/languages.rs` | `src/transcription/languages.rs` | Language names and menu order; tests moved to `catalog.rs`/`config.rs`. |
| `src/models/catalog.rs` | `src/transcription/models.rs` | `TranscriptionModelId`, `definition`, `catalog_models`, artifact accessors and `language_hint`. `AppleSpeech` stays parseable for existing settings but is excluded from the Linux catalog. |
| `src/config.rs` | subset of `src/app_settings.rs`, `src/app_settings/labs.rs`, `src/app_settings/dictation_processing.rs`, `src/dictation/vocabulary.rs`, `src/dictation/text_replacements.rs`, `src/history.rs`, `src/transcription/models.rs` | Supported `dive-voice.json` schema with Hex JSON names/defaults, `DictationStyle`, `HistoryRetention`, and a diagnostic last-good loader that never writes. |
| `src/compat.rs` | engine shim | Lightweight shared types such as `ProcessingObservation` replacing Hex's UI/cross-module wiring. |
| `src/paths.rs` | engine-specific (replaces Hex `app_paths.rs` helpers) | `EnginePaths` resolved from `OMARCHY_DIVE_*`, XDG and home; requires `XDG_RUNTIME_DIR` with no `/tmp` fallback. |

## Divergence rules

- **Keep attribution:** ported code remains MIT-attributed to Hex. Do not copy Hex code into files without keeping the notice trail in this file and `THIRD_PARTY_NOTICES.md`.
- **No runtime `hex` dependency:** the engine never spawns, reads state from, or requires `hex`, `hex status`, `omarchy default dictation`, or `parec`. The Bun daemon/CLI talk only to `omarchy-dive-voice` over authenticated loopback HTTP/SSE; AI rewrite calls back into the daemon's provider layer instead of Hex's OpenCode service discovery. Hex files are read only by the separate migration tool for non-destructive import.
- **Not ported:** Hex's Rune desktop UI, updater/release service, `control`/`linux`/`desktop`/`app_settings` UI wiring, mobile apps, macOS/Windows hosts, Meetings, Annotate/Screenshots/OCR, live input-method typing, sound effects, and automatic browser URL capture.
- **Linux-first:** omit macOS/Windows-only branches, Rune/QML UI, updater, meetings, Annotate/Screenshots/OCR and desktop control wiring. Keep `AppleSpeech` parseable so legacy settings round-trip, but do not list it in `catalog_models()`.
- **v1 modes:** global + per-application/window only. Callers may pass optional `browserHost`/`browserUrl` context; Hyprland auto-lookup is not implemented. Website-only modes are later work.
- **Preserve the catalog:** new model entries, digests, revisions, languages and streaming flags must match Hex (or document the deliberate change here); never ship model weights or engine binaries in git.
- **Dependencies pinned:** `transcribe-cpp = "=0.6.0"` from the `anomalyco/transcribe.cpp` fork at rev `e5570b1e4584eacfb075d245366dc22a940e0f6e` (plus ggml, MIT; see `THIRD_PARTY_NOTICES.md`). Other crates stay pinned in `engine/Cargo.lock`; no Rune/wgpu/tokio/mobile/updater dependency tree.
- **Keep settings wire names:** `dive-voice.json` uses Hex's field names and enum spellings for the supported subset, ignores unknown keys on load, and is written only by the Bun CLI/daemon, never by the engine.
- **Packaging:** v1 is a local source build via `scripts/build-engine.sh` (Rust, CMake, C/C++ toolchain, `vulkan-headers`, `spirv-headers`, `shaderc`; CPU-only build via `OMARCHY_DIVE_ENGINE_CPU_ONLY=1`). `OMARCHY_DIVE_VOICE_BIN` overrides the binary for dev/tests. No prebuilt download pipeline yet.
- **Config/paths:** Dive's own config is `~/.config/omarchy/dive-voice.json`, data in `$XDG_DATA_HOME/omarchy-dive`, transforms in `~/.config/omarchy/dive/` (accepting `@dive/commands` and legacy `@hex/commands` imports). Hex's files are migrated non-destructively; Hex's data is never modified or deleted.
- **Stop ownership:** the engine emits `speech-start`/`silence` events and never auto-stops a dictation by itself; the client (daemon or CLI) calls `POST /dictation/stop` when it wants the silence auto-stop.
- **Minimal dependencies:** add third-party crates only as the corresponding ported module needs them, pinned like Hex where the build depends on `transcribe.cpp` or other upstream patches.
- **Small, reviewable divergence:** keep ported functions structurally close to upstream so later fixes can be compared side by side; note intentional behavior changes beside the adapted code or in this file.
