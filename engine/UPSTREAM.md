# Upstream: anomalyco/hex

Omarchy Dive's `engine/` crate adapts the local voice core of
[Hex](https://github.com/anomalyco/hex), pinned to:

- Commit: `13901d721779c2f3f61764520f1e4f24e94a5374`
- Version: `3.9.0`
- License: MIT (Copyright 2026 Christopher Langton; see the repository
  `LICENSE` and `THIRD_PARTY_NOTICES.md` at the repo root)

The snapshot used while porting was a read-only checkout at `/tmp/opencode/hex`.
Hex's model catalog values (ids, filenames, repositories, revisions, byte
counts, SHA-256 digests and language lists) are copied verbatim so existing
model caches and settings round-trip without conversion.

## Module map

| Engine file | Hex source | Notes |
| --- | --- | --- |
| `src/models/definitions.rs` | `src/transcription/definitions.rs` | Model definitions, `ModelRef`, `MODELS`; drops `transcribe-cpp` and custom/labs-coupled methods until their modules return. Architecture vocabulary/language helpers inlined from `src/transcription/readiness.rs`. |
| `src/models/artifacts.rs` | `src/transcription/artifacts.rs` (+ `SPEECH_DETECTOR_ARTIFACT` from `src/transcription/models.rs`) | Pinned model files and shared language lists; Silero VAD v6.2 artifact kept. |
| `src/models/languages.rs` | `src/transcription/languages.rs` | Language names and menu order; tests moved to `catalog.rs`/`config.rs`. |
| `src/models/catalog.rs` | `src/transcription/models.rs` | `TranscriptionModelId`, `definition`, `catalog_models`, artifact accessors and `language_hint`. `AppleSpeech` stays parseable for existing settings but is excluded from the Linux catalog. |
| `src/config.rs` | subset of `src/app_settings.rs`, `src/app_settings/labs.rs`, `src/app_settings/dictation_processing.rs`, `src/dictation/vocabulary.rs`, `src/dictation/text_replacements.rs`, `src/history.rs`, `src/transcription/models.rs` | Supported `dive-voice.json` schema with Hex JSON names/defaults, `DictationStyle`, `HistoryRetention`, and a diagnostic last-good loader that never writes. |
| `src/compat.rs` | engine shim | Lightweight shared types such as `ProcessingObservation` replacing Hex's UI/cross-module wiring. |
| `src/paths.rs` | engine-specific (replaces Hex `app_paths.rs` helpers) | `EnginePaths` resolved from `OMARCHY_DIVE_*`, XDG and home; requires `XDG_RUNTIME_DIR` with no `/tmp` fallback. |

Future tasks add audio, transcription, dictation, transforms, history and the
server modules over this scaffold; the map above is updated as they land.

## Divergence rules

- **Keep attribution:** ported code remains MIT-attributed to Hex. Do not copy
  Hex code into files without keeping the notice trail in this file and
  `THIRD_PARTY_NOTICES.md`.
- **No runtime `hex` dependency:** the engine never spawns, reads state from,
  or requires the `hex` binary or its services. Hex files are only read by the
  separate migration tool for non-destructive import.
- **Linux-first:** omit Hex's macOS/Windows-only branches, Rune/QML UI,
  updater, meetings, Annotate/Screenshots/OCR and desktop control wiring. Keep
  `AppleSpeech` parseable so legacy settings round-trip, but do not list it in
  `catalog_models()`.
- **Preserve the catalog:** new model entries, digests, revisions, languages
  and streaming flags must match Hex (or document the deliberate change here);
  never ship model weights or engine binaries in git.
- **Keep settings wire names:** `dive-voice.json` uses Hex's field names and
  enum spellings for the supported subset, ignores unknown keys on load, and
  is written only by the Bun CLI/daemon, never by the engine.
- **Minimal dependencies:** add third-party crates only as the corresponding
  ported module needs them, pinned like Hex where the build depends on
  `transcribe.cpp` or other upstream patches.
- **Small, reviewable divergence:** keep ported functions structurally close to
  upstream so later fixes can be compared side by side; note intentional
  behavior changes beside the adapted code or in this file.
