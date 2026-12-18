# Upstream: Hex voice engine

The Rust crate in `engine/` (`omarchy-dive-voice`) is adapted from Hex's local
voice modules. Keep this file and [`LICENSE.hex`](LICENSE.hex) with the source.

- **Upstream:** [anomalyco/hex](https://github.com/anomalyco/hex)
- **Commit:** `13901d721779c2f3f61764520f1e4f24e94a5374`
- **Version:** `3.9.0` (Linux stack)
- **License:** MIT — Copyright (c) 2026 Christopher Langton; full text in [`engine/LICENSE.hex`](LICENSE.hex)
- **Extraction reference:** `/tmp/opencode/hex` (not committed)

## Adapted modules

Port only the Linux/headless voice core, preserving Hex's MIT headers and
attribution comments where files are copied:

- `models/` — the 21 GGUF speech model catalog, artifact pins, languages,
  download/resume/verify/receipts, custom GGUF import/rename/repair/remove,
  cleanup bundle installation, and verified legacy-model reuse.
- `transcription/` — `transcribe.cpp` GGUF sessions, streaming partials and
  offline fallback, Silero speech detection, language handling, timestamps,
  and audio-file decoding (`transcribe <file>`).
- `audio/` — microphone capture (cpal/ALSA via PipeWire), device selection,
  resampling, pre-roll/release tail, level meters, digital-silence checks, and
  speech/silence detection events.
- `dictation/` — dictation control, output pipeline (spoken formatting and
  symbols, filler words, Italian cleanup, numbers, English casing, tech
  words, replacements, vocabulary), Cleanup Tagger v3 ONNX runtime
  (`tract-onnx`), dictation styles, AI rewrite stage, and per-application /
  per-window modes with optional caller-supplied browser context.
- `transforms/` — user transforms (QuickJS `rquickjs`, TypeScript stripping)
  with explicit trust decisions for fetch/child-process operations.
- `history/` — bounded, atomic, owner-only history store with retention and
  search.
- `server/` — the slim local API/server written against the engine state:
  discovery file, bearer auth, bounded bodies, SSE streams, `/models`,
  `/transcriptions`, `/processing`, `/streams`, `/dictations` and microphone
  dictation control, plus the embedded transcribe CLI.
- `compat.rs` — small compatibility shims (settings/labs/observations) in
  place of Hex desktop/control wiring.

## Divergence rules

- **No runtime `hex` dependency.** The engine never invokes `hex`, `hex
  status`, `omarchy default dictation`, or `parec`. The Bun daemon/CLI talk
  only to `omarchy-dive-voice` over authenticated loopback HTTP/SSE; AI
  rewrite calls back into the daemon's provider layer instead of Hex's
  OpenCode service discovery.
- **Not ported:** Hex's Rune desktop UI, updater/release service,
  `control`/`linux`/`desktop`/`app_settings` UI wiring, mobile apps,
  macOS/Windows hosts, Meetings, Annotate/Screenshots/OCR, live
  input-method typing, sound effects, and automatic browser URL capture.
- **v1 modes:** global + per-application/window only. Callers may pass
  optional `browserHost`/`browserUrl` context; Hyprland auto-lookup is not
  implemented. Website-only modes are later work.
- **Dependencies pinned:** `transcribe-cpp = "=0.6.0"` from the
  `anomalyco/transcribe.cpp` fork at rev
  `e5570b1e4584eacfb075d245366dc22a940e0f6e` (plus ggml, MIT; see
  `THIRD_PARTY_NOTICES.md`). Other crates stay pinned in `engine/Cargo.lock`;
  no Rune/wgpu/tokio/mobile/updater dependency tree.
- **Models and notices:** weights are downloaded on demand and verified by
  pinned size/SHA-256; never commit model files or binaries. License and
  attribution details live in root [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).
- **Packaging:** v1 is a local source build via `scripts/build-engine.sh`
  (Rust, CMake, C/C++ toolchain, `vulkan-headers`, `shaderc`; CPU-only build
  via `OMARCHY_DIVE_ENGINE_CPU_ONLY=1`). `OMARCHY_DIVE_VOICE_BIN` overrides
  the binary for dev/tests. No prebuilt download pipeline yet.
- **Config/paths:** Dive's own config is `~/.config/omarchy/dive-voice.json`,
  data in `$XDG_DATA_HOME/omarchy-dive`, transforms in `~/.config/omarchy/dive/`
  (accepting `@dive/commands` and legacy `@hex/commands` imports). Hex's
  files are migrated non-destructively; Hex's data is never modified or
  deleted.
- **Stop ownership:** the engine emits `speech-start`/`silence` events and
  never auto-stops a dictation by itself; the client (daemon or CLI) calls
  `POST /dictation/stop` when it wants the silence auto-stop.
