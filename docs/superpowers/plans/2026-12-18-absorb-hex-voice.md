# Absorb Hex voice stack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Omarchy Dive's external `hex` binary with a self-contained local voice stack: a slim Rust voice service extracted from Hex (models, audio, VAD, STT, cleanup, output pipeline, transforms, history, local API) plus Bun daemon/CLI integration, migration of Hex models/settings/history, and packaging.

**Architecture:** `engine/` builds `omarchy-dive-voice`, a user service owning microphone capture, `transcribe-cpp` models, Silero VAD, Cleanup Tagger v3, Hex's dictation output pipeline/history/transforms and an authenticated loopback HTTP API. The Bun daemon/CLI (`src/voice-engine.ts`, `src/daemon.ts`, `src/quick.ts`, `src/voice-cli.ts`) talk to that API; AI rewrite calls back into the daemon's provider layer. Hex source is adapted from anomalyco/hex commit `13901d7` (v3.9.0, MIT).

**Tech Stack:** Rust 2024 + `transcribe-cpp` (pinned git rev `e5570b1`), cpal/ALSA, `rubato`, `tract-onnx`, `rquickjs`, `oxc`, `symphonia`; Bun 1.4.4 + TypeScript (zero npm deps); systemd user units; Omarchy 4.6+/Hyprland.

**Spec:** `docs/superpowers/specs/2026-12-18-absorb-hex-voice-design.md`

**Porting source:** clone Hex once during execution: `git clone https://github.com/anomalyco/hex /tmp/opencode/hex && git -C /tmp/opencode/hex checkout 13901d721779c2f3f61764520f1e4f24e94a5374`. Every "port from" path below is relative to that checkout; copy the file and its tests, then adapt imports/settings/macOS branches as stated. Keep Hex's MIT headers/comments where copied.

## Global Constraints

- Omarchy 4.6+ only; Hyprland/Wayland; Bun 1.4.4 + TypeScript, zero runtime npm dependencies; flat `src/`, double quotes, semicolons, explicit types, `+` string concatenation.
- No runtime call to `hex`, `hex status`, or `parec`; `omarchy default dictation` is never required by Dive.
- Offline tests only: `bun test` uses fake voice clients; `cargo test --manifest-path engine/Cargo.toml` uses fake transcriber/capture and temp dirs. No real microphone, network, or model download in automated tests; live checks need explicit user approval.
- Secrets/privacy: discovery files/tokens/config/history owner-only 0600; bearer auth + loopback Host check; never log audio, transcripts, typed text, or credentials; no audio retention by default; transform fetch/exec requires explicit trust.
- Non-destructive migration: never modify/delete `~/.local/share/hex/**` or `~/.config/hex/**`; back up any file overwritten in Omarchy Dive paths; migration is idempotent.
- Keep existing Omarchy Dive behavior/tests/plugin validation: HUD plugin `rh0kzy.dive`, Super+D binding, daemon state machine, providers, MCP, audit/safety. Live service restarts/mic tests are approval-gated.
- License hygiene: MIT attribution to Hex; `transcribe.cpp`/ggml MIT; Silero MIT; Cleanup Tagger Apache-2.0; model weights are downloaded, never committed/bundled.
- Conventional commits; at least one commit per task; commit and push after each step/task.
- Extraction boundary: never copy Hex `control`/`linux`/`desktop`/`rune_ui`/`meeting`/`capture_host`/`app_settings` UI/`local_api` desktop wiring. Add `engine/src/compat.rs` shims for settings/labs/observations where needed; write the engine server new using reused auth/SSE helpers. Inventory external `crate::` references before porting each module and strip macOS/Windows branches.
- v1 decisions: modes are global + per-application/window (optional caller-supplied `browserHost`/`browserUrl` accepted but not auto-detected); packaging is a local source build with documented prerequisites (`OMARCHY_DIVE_VOICE_BIN` override for dev/tests), no prebuilt downloads/AUR in this plan.

## Review Focus

- **No duplicate or orphaned microphone capture:** engine owns capture; daemon must not start/keep a `parec` watcher, must not leave recording after stop/cancel/close, and stale async starts must not overwrite newer state. Pinned by Tasks 6, 10, 11 tests.
- **Barge-in and silence are event-driven:** `speech-start` only interrupts while a task is working and barge-in armed; `silence` only transcribes while listening; leading silence never auto-stops. Pinned by Tasks 6, 9, 10 tests.
- **Migration cannot destroy Hex data or leak secrets:** models verified by sha/size before reuse, existing Dive files backed up, unsupported Hex settings skipped without failure, re-running is a no-op; trust approvals are not copied. Pinned by Task 14 tests.
- **Fail-open local pipeline:** cleanup model missing/late/fails or rewrite callback unavailable keeps corrected transcript, never empty/error; no-speech returns distinct status and never types empty text. Pinned by Tasks 3, 4, 7, 11 tests.
- **Auth and body limits:** missing/wrong bearer → 401, non-loopback Host → 403, oversized/malformed bodies rejected with Hex's bounds; discovery files 0600 and never embedded in logs. Pinned by Task 7 tests.
- **Prebuilt/build path:** install/doctor work without Rust at runtime; when no engine binary exists installer either builds with clear prerequisites or fails with actionable message, never silently succeeds with Hex fallback. Pinned by Tasks 13, 15 tests.

---

## Phase A — Rust voice engine (`engine/`)

### Task 1: Engine crate scaffold, config schema, and model catalog

**Files:**
- Create: `engine/Cargo.toml`, `engine/Cargo.lock` (generated), `engine/UPSTREAM.md`, `engine/src/main.rs`, `engine/src/lib.rs`, `engine/src/config.rs`, `engine/src/paths.rs`, `engine/src/compat.rs` (small settings/labs/observation shims as porting needs them)
- Create: `engine/src/models/mod.rs`, `definitions.rs`, `artifacts.rs`, `languages.rs`, `catalog.rs`
- Test: module `#[cfg(test)]` inside `engine/src/models/catalog.rs`, `engine/src/config.rs`
- Modify: `.gitignore` (add `engine/target/`)

**Interfaces:**
- `engine` crate package `omarchy-dive-voice`, edition 2024, binary `omarchy-dive-voice` + lib for tests.
- `EnginePaths { config: PathBuf, data_dir: PathBuf, models_dir: PathBuf, history: PathBuf, runtime_dir: PathBuf, discovery: PathBuf, transforms_dir: PathBuf }` resolved from env: `OMARCHY_DIVE_VOICE_CONFIG`, `OMARCHY_DIVE_DATA_DIR`, `OMARCHY_DIVE_VOICE_DISCOVERY`, else XDG (`XDG_CONFIG_HOME`/`~/.config`, `XDG_DATA_HOME`/`~/.local/share`, `XDG_RUNTIME_DIR`), defaults `~/.config/omarchy/dive-voice.json`, `~/.local/share/omarchy-dive`, `$XDG_RUNTIME_DIR/omarchy-dive/voice.json`, `~/.config/omarchy/dive`.
- `EngineConfig` serde `#[serde(default)]` with fields matching Hex `AppSettings` subset: `transcription: TranscriptionSelection` (model default `ParakeetUnifiedEnglish`, language `"en"`), `transcription_device: "auto"`, `clean_up_what_i_say: true`, `vocabulary: Vec<VocabularyEntry>`, `vocabulary_boost`, `dictation_processing: DictationProcessingSettings`, `history_retention`, `labs`, `audio` (microphone, avoid_bluetooth_microphone, release_microphone_while_idle). `DictationStyle` enum (Polished default, Casual, Notes, Verbatim; serde snake_case) is defined in `config.rs` and reused by style/cleanup/processor. `compat.rs` holds shared lightweight types such as `ProcessingObservation` (profile, latency_ms, model, fallback) for cleanup/processor. Supported `labs` keys/defaults from Hex: `spoken_formatting`, `filler_words`, `tech_words`, `italian_cleanup`, `dictation_style`, `dictation_style_choice`, `stop_phrase`, `stop_phrase_text` (default `"stop dictation"`), `skip_short_rewrites`, `voice_prompt`, `voice_prompt_phrase`, `unload_idle`, `unload_idle_minutes`, `keep_microphone_open`, `keep_microphone_open_seconds`, `parakeet_ultra`, `vocabulary_spellings`, `sound_alike_vocabulary`; unknown labs keys ignored. Loader returns last-good config with `ConfigError` for diagnostics; no writes.
- `TranscriptionModelId` with `as_str`/`FromStr`, `MODELS` (port `definitions.rs`, `artifacts.rs`, `languages.rs` from `/tmp/opencode/hex/src/transcription/{definitions,artifacts,models,languages}.rs`), `definition(id)`, `catalog_models()` filtering out macOS-only `AppleSpeech`; default model `parakeet_unified_en`.
- `engine/UPSTREAM.md` records Hex commit/version/MIT, module map and divergence rules.

- [ ] **Step 1: Write failing catalog/config tests**

In `catalog.rs` tests assert:
```rust
assert_eq!(catalog_models().len(), 21);
let default = definition(TranscriptionModelId::default());
assert_eq!(default.id.as_str(), "parakeet_unified_en");
assert_eq!(default.name, "Parakeet Unified English");
assert!(default.streams);
assert_eq!(default.languages.as_ref(), ["en"]);
assert_eq!(artifact_bytes(&default), 731_357_568);
assert_eq!(artifact_sha256(&default), "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795");
assert!("whisper_large_v3_turbo".parse::<TranscriptionModelId>().is_ok());
assert!("unknown".parse::<TranscriptionModelId>().is_err());
```
Config tests: empty file yields defaults; unknown keys ignored; malformed JSON returns error; env overrides resolve expected paths; missing env `XDG_RUNTIME_DIR` yields `/tmp/...`-free error (caller must supply runtime dir).

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path engine/Cargo.toml catalog config`
Expected: FAIL (crate/modules absent).

- [ ] **Step 3: Implement scaffold, paths, config, catalog**

Copy the Hex catalog files; remove macOS/Apple Speech references from catalog listing (keep enum variant `AppleSpeech` parseable but excluded from `catalog_models()` so existing names round-trip); add `serde` structs in `config.rs` importing minimal field types from modules as they land (use own definitions when porting pipeline types later; avoid pulling Rune/UI). `main.rs` prints version/help for now.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path engine/Cargo.toml catalog config`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .gitignore engine/Cargo.toml engine/Cargo.lock engine/UPSTREAM.md engine/src
git commit -m "feat(engine): scaffold voice engine crate with config and model catalog"
git push
```

---

### Task 2: Model artifacts, download/verify/import, cleanup artifact install

**Files:**
- Create: `engine/src/models/{download.rs,verify.rs,custom.rs,install.rs}`, `engine/src/net.rs` (or use `ureq` wrapper)
- Create: `engine/src/dictation/cleanup/model.rs`, `archive.rs` (artifact URLs/limits from Hex; decoder comes Task 5)
- Test: `engine/src/models/{install.rs,custom.rs}` tests + `engine/src/dictation/cleanup/model.rs` tests

**Interfaces:**
- `pub fn model_path(paths: &EnginePaths, model: &ModelDefinition) -> PathBuf` → `models_dir/local_name()`.
- `pub fn installed(paths: &EnginePaths, model: &ModelDefinition) -> bool` checks size + `.verified.json` receipt (port Hex `validate`/receipt logic; rehash only for repair/explicit verification).
- `pub fn download_and_install(paths, model, canceled: &AtomicBool, progress: impl FnMut(u64,u64)) -> Result<PathBuf>`: resume partial, verify byte length + sha256, atomic rename, write receipt; never leaves partial as installed.
- `pub fn import_custom(paths, source: &Path, name: Option<&str>) -> Result<TranscriptionModelId>` validates GGUF architecture/variant against Hex accepted set, copies into models dir atomically, returns `custom-<16 hex>` id; supports rename/remove/repair from Hex `custom_models.rs` subset.
- Legacy reuse: `resolve_model_file(paths, model)` checks own path then `~/.local/share/hex/models/<local_name>` (when its size/sha matches); read-only reuse is allowed before migration.
- Cleanup artifact constants: `TAGGER_V3_ONNX` URL/sha/bytes as design; `install_cleanup_bundle(models_dir, archive_path, ...)` unpacks zip (port `cleanup/archive.rs` zip spec) into `cleanup-v3/` with `.pin`, rejects traversal/oversize.

- [ ] **Step 1: Write failing tests** (temp dir + small synthetic artifact helpers; do not download real models)
  - sizes/sha mismatch rejected and partial removed; matching file installed with `.verified.json`;
  - legacy Hex path resolved when valid and not when size differs;
  - custom import rejects wrong GGUF magic/oversized/missing file, accepts a fixture header matching catalog architecture/variant, rename/remove works and selected model cannot be removed (caller checks; helper rejects removal of catalog id);
  - cleanup archive unpack rejects `../` and >limits; valid tar/zip fixture from Hex test helper extracts only root `cleanup-v3`.
  Port relevant unit tests from Hex `models.rs` and `custom_models.rs`, `cleanup/model.rs`, `cleanup/archive.rs`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path engine/Cargo.toml models cleanup::model`
Expected: FAIL.

- [ ] **Step 3: Implement download/verify/import/archive**

Adapt Hex `net` download behavior to `ureq` with `HF_ENDPOINT` https validation + pin; use `sha2`, `fs2` locks, owner-only writes; keep progress callback for SSE preparation. Use `zip`/archive crate already used by Hex or port its unpacker.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path engine/Cargo.toml models cleanup::model`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine/src/models engine/src/net.rs engine/src/dictation/cleanup/model.rs engine/src/dictation/cleanup/archive.rs
git commit -m "feat(engine): verify, download, import speech models and cleanup bundle"
git push
```

---

### Task 3: Output text modules — replacements, vocabulary, speech preparation, styles

**Files:**
- Create/port under `engine/src/dictation/`: `text_replacements.rs`, `vocabulary.rs`, `vocabulary/csv.rs`, `sound_alike.rs`, `short_terms.rs`, `spoken_formatting.rs`, `spoken_symbols.rs`, `filler_words.rs`, `italian_cleanup.rs`, `numbers.rs`, `english_casing.rs`, `tech_words.rs`, `style.rs`, `style/{spacing,notes,cjk}.rs`, `cleanup/guard.rs`
- Test: ported `#[cfg(test)]` tests and `sound_alike_tests.rs`/`tech_words_tests.rs`

**Interfaces:**
- `TextReplacement { matched_phrase, output }`, `ReplacementSet::new/protecting/replace` (Hex `dictation/text_replacements.rs`).
- `VocabularyEntry { term, sounds_like }`, `VocabularyBoost` (`off|light|normal|strong`), `entries`, `merged`, `apply(entries, boost)` for biasing, `correct_sounds_like`, validation limits (`MAX_TERM_CHARS=64`, `MAX_ENTRIES=500`, `MAX_SOUNDS_LIKE=16`), parse/serialize Hex JSON (plain string or `{term,sounds_like}`).
- Same public behavior as Hex modules for `prepare_transcript` stages: `spoken_formatting::apply/apply_paired_quotes`, `spoken_symbols::apply`, `filler_words::strip_if`, `italian_cleanup::apply_if`, `numbers::numbers_only`, `english_casing::apply_if`, `tech_words::apply_if`, `style::format_dictation`; keep language gates identical (English-only steps, Italian step, etc.). Remove macOS/Apple-specific branches only where they don't affect Linux behavior.

- [ ] **Step 1: Write failing tests** — copy Hex's test modules for these files and adapt imports; ensure key cases exist:
  - replacement longest-match/case/sentence capitalization/protection from `text_replacements.rs` tests;
  - vocabulary JSON round-trip, sounds-like correction, boost values, limits;
  - spoken formatting/symbols/filler/numbers/English casing/tech words/Italian cleanup tests from Hex files;
  - style formatting tests for prose/casual/notes/verbatim.
  Add regression test: `numbers_only("forty two")` true, filler only stripped for English fixed language.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path engine/Cargo.toml dictation::text_replacements dictation::vocabulary dictation::spoken dictation::filler dictation::italian dictation::numbers dictation::english_casing dictation::tech_words dictation::style`
Expected: FAIL (modules missing).

- [ ] **Step 3: Port/adapt modules and tests**

Copy files from `/tmp/opencode/hex/src/dictation/` (listed above), replace `crate::app_settings`/`crate::labs` calls with parameters/structs from `config.rs`, drop macOS-only code, keep pure functions and tests. Add `regex`, `unicode-normalization`, `serde`, `serde_json` deps if not already.

- [ ] **Step 4: Run tests to verify they pass**

Run same command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine/Cargo.toml engine/Cargo.lock engine/src/dictation
git commit -m "feat(engine): port Hex text replacements, vocabulary and speech preparation"
git push
```

---

### Task 4: Cleanup Tagger v3 ONNX pipeline (tokenizer, decoder, guard)

**Files:**
- Create: `engine/src/dictation/cleanup/mod.rs`, `stage.rs`, `guard.rs`, `tagger.rs`, `model.rs` (constants already), `v2/mod.rs`, `atoms.rs`, `bpe.rs`, `budget.rs`, `clock.rs`, `crf.rs`, `decode.rs`, `itn.rs`, `itn/{code,time}.rs`, `live.rs`, `onnx.rs`, `onnx/model.rs`, `pipeline.rs`, `post.rs`, `post/dev_itn.rs`, `render.rs`, `runtime.rs`, `safety.rs`, `v3.rs`, `v3/config.rs`, `v3/render.rs`, `v3/runtime.rs`, fixtures from Hex `cleanup/v2/fixtures/`
- Test: ported Hex tests (`parity_tests`, `itn_tests`, `real_model_tests` gated on env/model; `TokenizerParity` fixtures offline)

**Interfaces:**
- `cleanup::stage(enabled, text, &Dictation) -> (String, Option<ProcessingObservation>)`; `applies_to(language)`, `applies_to_heard`, `wanted`, `is_installed(folder)`, `warm/release/is_loaded`; background install via `start_install` when `clean_up_what_i_say` on and English configured; failure fallback returns original text with observation fallback reason, never errors dictation. Use `DictationStyle` from `config.rs` and `ProcessingObservation` from `compat.rs` (Task 1); if absent, add the lightweight struct to `compat.rs` rather than referencing `processor.rs` (Task 5 reuses it).
- Tokenizer/decoder behavior exact per Hex `docs/cleanup-v3-runtime.md`: schema-3 structural decoder, permanent safety, prefix tokens `<asr:qwen3|parakeet|apple>` / `<style:...>`, 256-token windows overlap 16, ITN spans, punctuation edits/case, protected vocabulary/screen terms. Use `tract-onnx` + `tract-linalg` exact versions from Hex `Cargo.toml`; port `onnx/model.rs` weight folding. No Core ML/macOS branch.

- [ ] **Step 1: Write failing tests** — copy Hex cleanup tests; explicitly keep:
  - atomization roundtrip (`So—um—the` cores/separators byte-identical);
  - schema parsing rejects bad `expected_folded_matmuls`/missing heads;
  - tokenizer parity fixture test and runtime fixture test (no model weights required);
  - `stage` tests with a `TAGGERS` stand-in: disabled/verbatim/numbers-only/non-English/empty/cancelled leave text unchanged; missing model returns unchanged + fallback `NotInstalled`; cleanup output applies protected terms.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path engine/Cargo.toml dictation::cleanup`
Expected: FAIL.

- [ ] **Step 3: Port modules and adapt to engine config/types**

Copy cleanup tree from Hex; replace `crate::app_settings::DictationStyle`/`labs` reads with parameters supplied by processor/config; remove macOS Core ML path (`apple_cleanup` not ported); keep `restrict_to_owner`/atomic installs.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path engine/Cargo.toml dictation::cleanup`
Expected: PASS (real-model tests ignored without `OMARCHY_DIVE_CLEANUP_MODEL_DIR`).

- [ ] **Step 5: Commit**

```bash
git add engine/Cargo.toml engine/Cargo.lock engine/src/dictation/cleanup
git commit -m "feat(engine): port Hex cleanup tagger v3 ONNX pipeline"
git push
```

---

### Task 5: Output processor, modes, context, rewrite callback and history

**Files:**
- Create: `engine/src/dictation/{processor.rs,context.rs,modes.rs,voice_prompt.rs,stop_phrase.rs,neutral_voice.rs,prompt_rewrite.rs,caret_prompt.rs,short_terms.rs?}` (only modules referenced by processor; drop `screen_vocabulary`/OCR/caret text unless needed; keep `caret_prompt` stubbed for Linux), `engine/src/rewrite.rs` (HTTP client for daemon callback), `engine/src/history/{mod.rs,store.rs,persistence.rs,usage.rs}` (subset of Hex `history.rs` + `history/{worker,persistence,usage,stats}.rs`, drop annotations/captures/recordings/playback)
- Test: ported processor tests, context/modes tests, history tests; new rewrite client tests with local mock server

**Interfaces:**
- `ContextSnapshot { transcription_model: Option<TranscriptionModelId>, heard_language: Option<String>, application: Option<String>, browser_host: Option<String>, browser_url: Option<String>, window_title: Option<String>, source: Source }` (parse from API JSON; canonicalize host like Hex).
- `Profiles::from_config(&DictationProcessingSettings, &Dictionary)`, `process_cancellable(transcript, language, &ContextSnapshot, &AtomicBool, Source, &PipelineDeps) -> Processed`; `Processed { text, nothing, observation: Option<ProcessingObservation>, transformations: Vec<String> }` (reuse `ProcessingObservation` from `compat.rs`); preserve Hex stage order: `prepare_transcript` → global+mode replacements → cleanup tagger (if enabled) → English casing → voice prompt / neutral / prompt rewrite where Linux-supported → AI rewrite callback → dictation style → tech terms → selected transformations; numbers-only/short-rewrite/verbatim gates preserved; missing/failed rewrite callback falls back to corrected text and records fallback observation. Transformation application goes through a small trait/stub in `compat.rs`/processor (no-op default); Task 7 implements it with the QuickJS host and wires it in, so Task 5 compiles before Task 7.
- `RewriteClient { endpoint: Option<(String,String)> }` reads `$XDG_RUNTIME_DIR/omarchy-dive/rewrite.json` `{url,token}` at request time; `POST {url}/rewrite` `{prompt, model?, deadlineMs}` Bearer token; returns text or error; caller enforces deadline/cancel.
- `History`: port Hex `History`/`HistoryStore`/retention/search/latest subset: owner-only 0600 atomic JSON `{version:1,next_id,entries}`; `HistoryEntry` fields used by Hex (id,timestamp_ms,kind,raw_text,final_text,application,processing,audio_ms,inference_ms,total_ms,latency? etc. match Hex serialization), `HistoryKind::{Dictation,Send,VoiceAction,Printed,Raw}` (all five variants preserved from Hex/migration), `HistoryRetention::{Off,Day,Week,Month,Forever}`, `record`, `search`, `recent`, `final_text` (PasteReuse rules match Hex; printed excluded), `clear`, `flush`; max 10k entries/16 MiB total/16 KiB text.

- [ ] **Step 1: Write failing tests**
  - Port Hex `processor.rs` tests relevant to Linux: global before mode replacements; app mode substring match; mode vocabulary; numbers-only skip; cleanup + replacements; transformations fallback; rewrite failure fallback preserves corrected text; verbatim/style/tech words; API `process=global` without dictation style.
  - New test: rewrite client with local HTTP server returning `{text:"rewritten"}` updates processed text; timeout/500 keeps corrected text and records fallback.
  - Port history tests: retention cutoff, hard caps, printed/raw not eligible for paste-last, search case-insensitive, owner-only file mode, clear + reload.
  - Modes/context: `ContextSelector::BrowserHost`/`ApplicationSubstring` matching case-insensitive.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path engine/Cargo.toml dictation::processor dictation::modes dictation::context rewrite history`
Expected: FAIL.

- [ ] **Step 3: Implement processor/modes/rewrite/history**

Port Hex `processor.rs` subset; replace OpenCode generation module with `RewriteClient` callback (remove `generation.rs`/`load_model_catalog`, keep `PROTOCOL_PROMPT`/prompt construction/vocabulary lines); keep `Request/Response` fallback semantics; port `context.rs` matching only (drop macOS/OS capture); port history store/worker subset and adapt app paths/clock; keep Hex tests.

- [ ] **Step 4: Run tests to verify they pass**

Run same command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine/src/dictation engine/src/rewrite.rs engine/src/history.rs engine/src/history
git commit -m "feat(engine): port Hex output processor, modes, rewrite callback and history"
git push
```

---

### Task 6: Transcription engine, local GGUF transcriber and streaming

**Files:**
- Create/port under `engine/src/transcription/`: `mod.rs`, `models` integration, `gguf_session.rs`, `local_transcriber.rs`, `engine.rs`, `engine/{streaming.rs,slot.rs,pause_chunks.rs,pause_seams.rs,pause_casing.rs,held_model.rs,yielding.rs}`, `stream.rs`, `stream_tuning.rs`, `speech_detector.rs`, `pause_segmenter.rs`, `transcript.rs`, `pieces/{mod.rs,media.rs}`, `file_transcript.rs`, `streaming_resampler` in dictation? (port `dictation/streaming_resampler.rs`), `gpu_health.rs` minimal Linux (cache/fallback), `cuda?` no
- Add deps to `engine/Cargo.toml`: `transcribe-cpp = "=0.6.0"` patched via `[patch.crates-io]` git rev `e5570b1`; feature `vulkan = ["transcribe-cpp/vulkan"]` default on Linux; `cpal`, `rubato`, `symphonia`, `opuscule`, `tracing`; CMake env flags in `engine/.cargo/config.toml` or `scripts/build-engine.sh`.
- Test: ported engine/stream/transcript/speech-detector tests with fake transcriber; file decode tests with small WAV fixture; real-model tests gated env.

**Interfaces:**
- `LocalTranscriber::load(paths, selection, device, cancel) -> Result<Self>` loads GGUF via transcribe-cpp; `matches_selection`, `transcribe_clip(Vec<f32>) -> Result<String>`, `transcribe_timed(...) -> Transcript`, `stream() -> LiveStream` (when model streams and device supports), `model_id()`, `timestamps()`.
- `TranscriptionEngine::start(transcriber)` / `start_parked(selection)`; commands: `begin_stream(head_ignored, screen_terms)`, `feed(stream_id, &[f32])`, `cancel(stream_id)`, `finish(...)`, `foreground(...)`, `background(...)`, `yielding` streams as Hex; `remove_upload` etc.; returns `Partial { stable, tentative }`, `Heard { text, language }`, timestamps; keep Hex job deadlines/queue ordering/dictation priority; OpenAI/Whisper punctuation fallback preserved.
- `speech_detector`: Silero VAD load via `transcribe-cpp::VadSession` path `models/silero-vad-v6.2-F32.gguf` (fs path `models_dir`); `detect_speech(samples) -> SpeechDetection`; auto-download/verify Silero artifact with speech model prepare; fallback `Unavailable` / digital silence checks; `THRESHOLD=0.4`, `MIN_SPEECH_MS=160`.
- `file_transcript::transcribe_file(path, selection, timestamps) -> Result<Transcript>` decodes media with symphonia/opuscule to 16 kHz mono (port Hex media/pieces), splits ≤30 s WAV pieces for `/transcriptions`, preserves raw/processed split.

- [ ] **Step 1: Write failing tests**
  - Port Hex transcription engine tests using fake `Transcriber` (streaming partials, offline fallback when stream empty/stalled, cancel, dictation priority over yielding/background, pause chunks, timestamps mapping).
  - Port speech detector bound/edge tests with VAD override and digital silence tests.
  - New file decode test: write a 0.25 s 16 kHz mono WAV temp file, `transcribe_file` uses fake engine and returns expected text/calls; unsupported/corrupt file returns error.
- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path engine/Cargo.toml transcription` (first `cargo build` compiles transcribe-cpp; expect several minutes once)
Expected: FAIL.

- [ ] **Step 3: Port and adapt transcription modules**

Copy files from Hex `src/transcription/` listed; strip `crate::dictation::screen_vocabulary`, macOS `WarmTranscriber`/Apple Speech, `labs` global reads → pass config/gates; wire `models` catalog + paths; add `streaming_resampler` from Hex `dictation/streaming_resampler.rs`. Ensure CMake flags match Hex `scripts/build-linux.sh` (`-DGGML_NATIVE=OFF -DTRANSCRIBE_USE_SYSTEM_BLAS=OFF`, Vulkan shader subset flags from `.cargo/config.toml`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path engine/Cargo.toml transcription`
Expected: PASS (ignored real-model tests without model).

- [ ] **Step 5: Commit**

```bash
git add engine engine/Cargo.lock
git commit -m "feat(engine): port Hex transcription engine, streaming and file decoding"
git push
```

---

### Task 7: Transforms QuickJS host (personal commands) + trust

**Files:**
- Port `engine/src/transforms/`: `mod.rs`, `script.rs`, `trust.rs`, `typescript.rs`, `types.rs`? (Hex `personal_commands/{script,trust,typescript,io,process,fetch}.rs` + `personal_commands.rs`), include `hex.d.ts`/`AGENTS.md`/`tsconfig.json`/`hex.config.ts` templates copied from Hex `src/personal_commands/` (rename user-facing docs to dive, keep `@hex/commands` alias)
- Test: ported personal_commands tests (host APIs, trust hashing, reload, timeout, errors)

**Interfaces:**
- `TransformationClient::default()` with `transform(ids, text, &ContextSnapshot, cancelled, source) -> Result<String, String>`; built-ins `lowercase`, `spongebob-case`, `no-trailing-punctuation`; config dir `EnginePaths.transforms_dir`; accepts `@dive/commands` and `@hex/commands`; config reload debounce 350 ms, load timeout 2 s retry schedule; TS type erase via oxc; QuickJS memory 64 MiB; no fs/env/process/require per Hex contract; `fetch`/`child_process` blocked until current content-hash trust approved. Implements the processor's transformation trait/stub left by Task 5 (replace no-op wiring with this client without changing processor stage order).
- Trust APIs: `status() -> TransformStatus { loaded, error?, transformations: Vec<{id,name,description}>, pending_permissions: Vec<String>, trusted: bool }`; `check()` validates current config; `trust()` approves current hash after the CLI has displayed hosts/programs; `init()` writes template files if absent, never overwrites user config (writes managed `dive.d.ts`/`AGENTS.md` if different).

- [ ] **Step 1: Write failing tests** — port Hex `personal_commands/tests/host_apis.rs` and trust/reload tests; add aliases test: config importing `@hex/commands` and `@dive/commands` both load `defineDiveConfig`/`defineHexConfig`; untrusted fetch/exec rejects with permission error; after `trust()` succeeds; init does not overwrite existing config.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path engine/Cargo.toml transforms`
Expected: FAIL.

- [ ] **Step 3: Port modules**

Copy from Hex `personal_commands`; strip UI status JSON file writing? Keep status in memory; adapt app paths to `transforms_dir`; copy template JS/d.ts/AGENTS files (update names, keep API identical). Add `rquickjs`, `oxc_*` deps from Hex.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path engine/Cargo.toml transforms`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine/Cargo.toml engine/Cargo.lock engine/src/transforms
git commit -m "feat(engine): port Hex QuickJS transforms and trust host"
git push
```

---

### Task 8: Audio capture, dictation lifecycle, auto-stop events

**Files:**
- Create/port under `engine/src/audio/`: `mod.rs`, `open.rs`, `stream.rs`, `devices.rs`, `resampler.rs`, `capture.rs` (minimal Linux cpal/ALSA capture; no meetings/loopback/AirPods/ducking/macOS/Windows; use Hex `audio/{open,stream,input_format,devices,transport,silent_stream}` behavior where relevant)
- Create: `engine/src/dictation/{controller.rs,capture.rs,events.rs}`; port `dictation/stop_phrase.rs`, `dictation/voice_prompt.rs` already Task 5; auto-stop detector (module `engine/src/audio/silence.rs`) implementing RMS + Silero VAD speech/silence logic from Dive `src/voice.ts` + Hex speech detector: leading silence ignored, speech starts after 2 loud frames, stops after `silenceMs` of quiet after speech, emits once.
- Test: synthetic PCM tests for resampler/levels/silence auto-stop; controller tests with fake capture + fake transcriber/processor; stop phrase/partials.

**Interfaces:**
- `AudioInput` trait: `start() -> Result<Box<dyn AudioStream>>`, `devices() -> Vec<AudioDevice>`; `AudioStream` yields 16 kHz mono `f32` chunks + `CaptureInstant`/drop handling (recover/mic-loss errors); `CaptureConfig { microphone: Option<String>, avoid_bluetooth_microphone: bool }`; no raw audio persisted.
- `SilenceAutoStop { enabled, silence_ms, speech_rms_threshold, silence_rms_threshold }` fed 16 kHz samples; emits `speech_start` after two loud frames, `silence` after configured quiet duration only after speech; exposes levels.
- `DictationController` owns capture + engine + processor/history + event bus:
  - `start(StartRequest { raw, print, auto_stop, context }) -> Result<StartResponse>`; refuses if any dictation active (`dictation-busy`) — mic `/dictation/*` and pushed-audio `/dictations` share the one active dictation slot; starts capture asynchronously, returns `{id, state:"listening"}`, emits `state`/`level`/`partial`/`speech-start`/`silence` events tagged with `id`; preloads/warms model and cleanup tagger.
  - `stop(timeout) -> Result<DictationOutcome>`: client-triggered only — the controller never stops/transcribes on `silence` by itself; stop capture, resample/finish clip (pre-roll/release tail, near-silent/digital-silence → `NoSpeech`), stream/offline transcribe, process unless raw, record history (`dictation` or `printed`), emit `state`; `DictationOutcome::{Ok { transcript, raw_transcript, duration_ms, entry_id, processing }, NoSpeech, Error { code, message }}`; serializes with cancel/starts; cancel discards and drops history.
  - `cancel()`: best-effort discard; `status() -> {state, id?}`; stop phrase detector may end capture on trailing phrase when engine partials show it (if lab enabled) — it invokes the same completion path and still returns through stop/outcome; `events.subscribe()` receiver/broadcast for SSE.
- `EventBus` bounded broadcast channel; subscribers receive future events only (no replay); events carry `id` where a dictation is active; emitting `VoiceEvent` JSON types from design.

- [ ] **Step 1: Write failing tests**
  - Port Hex `stop_phrase`/`partials` tests;
  - synthetic silence detector tests: 2 loud frames → speech-start once; 1.4 s quiet after speech → silence once; leading quiet never triggers; `enabled=false` no events; DC offset/noisy floor case;
  - controller tests with fake capture/engine: start→stop returns processed transcript and records history; raw skips processor; near-silent returns no-speech and emits no inconsistent result/error; cancel while starting discards; second start while active returns `dictation-busy`; silence event is emitted once after speech but does NOT auto-stop/record until `stop()` is called; stop after speech-start works; event ids match the active dictation; history kind printed vs dictation.
- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path engine/Cargo.toml audio dictation::controller dictation::stop_phrase`
Expected: FAIL.

- [ ] **Step 3: Implement audio/controller**

Port minimal audio capture from Hex (cpal default host, 16 kHz mono resample, device selection, error/lost stream handling); add auto-stop detector; implement controller with synchronization; tie capture format conversion to engine write/stream; emit events via `tokio`-free `std::sync::mpsc`/crossbeam? Use `std::sync::mpsc` + `Arc<Mutex<Vec<Sender>>>`; SSE server task broadcasts.

- [ ] **Step 4: Run tests to verify they pass**

Run same command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine/src/audio engine/src/dictation/controller.rs engine/src/dictation/capture.rs engine/src/dictation/events.rs
git commit -m "feat(engine): add local audio capture, auto-stop and dictation controller"
git push
```

---

### Task 9: Engine HTTP server, auth/discovery, endpoints and embedded CLI

**Files:**
- Create: `engine/src/server/{mod.rs,http.rs,auth.rs,discovery.rs,models.rs,transcriptions.rs,processing.rs,streams.rs,dictations.rs,dictation_api.rs,events.rs,history_api.rs,commands_api.rs}`, `engine/src/service.rs`, `engine/src/embedded.rs`
- Modify: `engine/src/main.rs` (`serve`, `transcribe-embedded`, `--version`, args via clap or manual)
- Test: server tests in `engine/src/server/*` + integration test `engine/tests/server.rs`

**Interfaces:**
- `serve(paths, config)`: bind `127.0.0.1:0`, token 32 random bytes hex, write discovery `{port, token, apiVersion:"1", pid}` mode 0600 atomically in `paths.discovery` parent 0700; remove stale discovery on change; clean up discovery/socket on SIGTERM/SIGINT; watch config file mtime/reload; log only counts/errors (never transcripts/audio).
- HTTP auth: every request requires `Authorization: Bearer <token>` (constant-time), Host loopback check (127.0.0.1/localhost/[::1]) → 403; no CORS; `Content-Length` required for bodies; bounds matching Hex: control/process JSON ≤256 KiB, `/streams` create ≤1 KiB, stream audio ≤256 KiB, `/processing` text ≤256 KiB, `/dictations` source bounded, auth failures 401 empty.
- Endpoints as listed in design + concrete schemas:
  - `GET /health` → `{ status:"ok", version, model:{id,name,ready}, audio:{available,microphone}, dictation:{state}, cleanup:{installed,ready,downloading} }`
  - `GET /capabilities` → `{ audio_formats:["audio/wav"], partial_transcripts:false, service_capture:true, dictation_partials:true, streams:true, output_processing:true, timestamps:true, control:false, developer_control:false }`
  - `GET /models` → `{ models:[{id,name,languages,streams,installed,ready,sizeBytes,wordErrorRate}], selected:{model,language}, device }`; `POST /models/{id}/prepare?language=` SSE `downloading`/`verifying`/`loading`/`ok`/`error` with percent/bytes; `POST /models/cancel`; `POST /models/import` `{path,name?}`; `POST /models/{id}/rename` `{name}`; `POST /models/{id}/repair`; `DELETE /models/{id}`; `GET /models/devices`; `POST /models/cleanup-v3/prepare` SSE.
  - `POST /transcriptions?model=&language=&timestamps=&process=global` requires `audio/wav`, returns `{ transcript, durationMs, processed?, segments?, words? }`; model mismatch/unsupported errors JSON `{code,message?}`.
  - `POST /processing?process=global` only (`process` required = global/true/1; malformed/missing 400) body `{text, language?, context?}` → `{ text, processed }`; cleanup tagger auto-prepare/fallback.
  - `/streams` endpoints per Hex `docs/streams.md` limits/events/leases/scheduling (port `local_api/streams.rs` + `transcription/stream.rs`), `201` create with ownerToken, SSE events `ready/partial/segment/final/error/cancelled`.
  - `/dictations` endpoints per Hex `local_api/dictation.rs` (external pushed audio), SSE/polling levels/partials/finish/cancel/heartbeat; returns raw transcript (no processing unless? match Hex API spec).
  - `POST /dictation/start` body `{ raw?: false, print?: false, autoStop?: {enabled,silenceMs,speechRmsThreshold,silenceRmsThreshold}, context?: DictationContext }` → `200 {id, state:"listening"}`/`409 {code:"dictation-busy"}` (one active dictation slot, also shared with `/dictations`); `POST /dictation/stop` body `{ print?: false, timeoutMs?: 65000 }` → `200 {status:"ok", transcript, rawTranscript, durationMs, entryId, processing?}` or `{status:"no-speech"}`; error JSON `{error:{code,message}}`; `POST /dictation/cancel` → 200 `{ok:true}`; `GET /dictation/status` → `{state, id?}`; `GET /events` SSE events (`state`, `partial`, `level`, `speech-start`, `silence`, `result`, `error`) with active `id`, future events only, auth again.
  - History: `GET /history?limit=&search=` `{entries}`; `GET /history/latest` `{entry: HistoryEntry|null}`; `DELETE /history` `{deleted:n}`.
  - Commands: `GET /commands/status`; `POST /commands/init` `{paths:[...]}`; `POST /commands/check`; `POST /commands/trust`.
- Embedded CLI: `omarchy-dive-voice transcribe-embedded --model <id> --language <lang> --timestamps <none|segment|word> [--json] <file>` loads model paths, decodes file, prints transcript (exit 4 no speech? follow Hex: errors exit 1, output text/JSON); `--model` default config selected; no service needed, no shared discovery.

- [ ] **Step 1: Write failing tests**
  - Auth: no/wrong bearer → 401 empty; Host `evil.example:123` → 403; valid → 200; token/discovery file mode 0600.
  - Health/capabilities/models shape; prepare unknown model 404; prepare busy 409.
  - `/processing` rejects missing/invalid/repeated `process` 400, missing body/size 400/413; success runs processor with fake pipeline; SSE stream events order.
  - `/transcriptions` rejects bad WAV/missing Content-Length/chunked; returns transcript.
  - `/dictation/start`/`stop`/`cancel`/`status` integration with fake controller; second `/dictation/start` while active → 409; `/events` receives speech-start/silence/partial tagged with id; no auto-stop from silence event; auth on events; `/dictations` start during mic dictation → 409.
  - `/streams` lifecycle (create, audio, SSE partials/segment/final, heartbeat expiry/lease, busy second stream, dictation preempts yielding); `/dictations` start/attach audio/levels/partials/finish/cancel/lease.
  - History/commands endpoints; multiple concurrent requests bounded; malformed JSON doesn't panic.
  - Integration `engine/tests/server.rs` spawns built binary with temp `OMARCHY_DIVE_VOICE_CONFIG`/data dirs and an unready/no-model setup, waits for discovery, verifies auth 401/health 200, terminates and verifies discovery removed (no real model/mic required; health audio available false handled).
- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path engine/Cargo.toml server` and `cargo test --manifest-path engine/Cargo.toml --test server`
Expected: FAIL.

- [ ] **Step 3: Implement server/endpoints**

Reuse Hex `local_api.rs` HTTP parsing/auth/SSE/bounds helper patterns but write a new slim server module against engine state types (do not copy `local_api` control/meeting/desktop wiring); write endpoint handlers wiring engine/processor/history/controller/transforms; implement discovery/token, graceful shutdown, config reload; implement embedded CLI. Use `std::net::TcpListener` + threads (no async runtime needed; transcribe-cpp engine thread already separate); enforce read/write deadlines and bounded queues like Hex.

- [ ] **Step 4: Run tests to verify they pass**

Run same commands. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine/src/server engine/src/service.rs engine/src/embedded.rs engine/src/main.rs engine/tests
git commit -m "feat(engine): serve authenticated local voice API and embedded transcribe"
git push
```

---

## Phase B — Bun daemon, CLI and doctor integration

### Task 10: Voice engine client, paths/config updates, daemon integration

**Files:**
- Create: `src/voice-engine.ts` (client), `src/context.ts` (Hyprland active window context, optional browser fields)
- Modify: `src/config.ts`, `src/config` paths addition; `tests/config.test.ts`
- Modify: `src/daemon.ts`, `tests/daemon.test.ts`
- Delete: `src/hex.ts`, `tests/hex.test.ts`, `src/mic.ts`, `tests/mic.test.ts`; trim `src/voice.ts` (remove `SilenceDetector`/`frameRms`/thresholds; keep `isStopPhrase`, `STOP_PHRASES`)
- Create: `tests/voice-engine.test.ts`, `tests/context.test.ts`, `tests/voice.test.ts`

**Interfaces:**
- `getPaths(env)` adds: `voiceConfigPath` (env `OMARCHY_DIVE_VOICE_CONFIG` or `join(configDir,"dive-voice.json")`), `dataDir` (env `OMARCHY_DIVE_DATA_DIR` or `join(env.XDG_DATA_HOME || join(home,".local","share"),"omarchy-dive")`), `modelsDir` (`join(dataDir,"models")`), `historyPath` (`join(dataDir,"history.json")`), `voiceDiscovery` (env `OMARCHY_DIVE_VOICE_DISCOVERY` or `join(runtimeDir,"voice.json")`), `rewriteDiscovery` (`join(runtimeDir,"rewrite.json")`), `transformsDir` (`join(configDir,"dive")`). Keep existing fields/env tests passing.
- `VoiceConfig` adds `startTimeoutMs: number` (default 10000), `stopTimeoutMs: number` (default 65000); remove `Config.hexStartTimeoutMs`/`hexStopTimeoutMs`; `applyConfigFile` accepts legacy top-level `hexStartTimeoutMs`/`hexStopTimeoutMs` as fallback for `voice.startTimeoutMs`/`voice.stopTimeoutMs`, validates positive numbers.
- `src/voice-engine.ts` exports:
```ts
export type VoiceStopResult =
  | { status: "ok"; transcript: string; rawTranscript?: string; durationMs?: number; entryId?: number; processing?: unknown }
  | { status: "no-speech" }
  | { status: "error"; message: string };
export type VoiceEvent =
  | { type: "state"; state: "idle" | "listening" | "transcribing" }
  | { type: "partial"; stable: string; tentative: string }
  | { type: "level"; rmsDb: number; peakDb: number }
  | { type: "speech-start" }
  | { type: "silence" }
  | { type: "error"; message: string };
export interface DictationContext { application?: string; windowTitle?: string; browserHost?: string; browserUrl?: string; source?: "dictation" | "typed-text"; }
export interface StartOptions { raw?: boolean; print?: boolean; autoStop?: { enabled: boolean; silenceMs: number; speechRmsThreshold: number; silenceRmsThreshold: number }; context?: DictationContext; }
export interface VoiceLike {
  start: (options?: StartOptions) => Promise<void>;
  stopAndTranscribe: () => Promise<VoiceStopResult>;
  cancel: () => Promise<void>;
  subscribe?: (handler: (event: VoiceEvent) => void) => () => void;
}
export class VoiceEngineClient implements VoiceLike {
  constructor(options?: { env?: NodeJS.ProcessEnv; paths?: DivePaths; fetch?: typeof fetch; getContext?: () => Promise<DictationContext>; });
  start(options?: StartOptions): Promise<void>;
  stopAndTranscribe(): Promise<VoiceStopResult>;
  cancel(): Promise<void>;
  subscribe(handler: (event: VoiceEvent) => void): () => void;
  health(): Promise<VoiceHealth>;
  request<T>(method: string, path: string, body?: unknown, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<T>;
  transcribeWav(wav: Uint8Array, opts?: { model?: string; language?: string; timestamps?: string; process?: "global" }): Promise<{ transcript: string; processed?: string; durationMs?: number }>;
  processText(text: string, opts?: { language?: string }): Promise<string>;
}
```
- Discovery: read `voiceDiscovery` JSON `{port, token, apiVersion}` (mode check optional warning); URL `http://127.0.0.1:<port>`; headers `Authorization: Bearer <token>`, JSON content-type when body; map fetch failures to `VoiceUnavailableError` with systemctl hint; map `{error:{code,message}}`/`{code,message}` to errors; SSE via `fetch` + ReadableStream parse `data:` lines, ignore keep-alive comments, auto-reconnect/backoff unless closed; `subscribe` starts background loop and calls handler; `close`/unsubscribe stops.
- `src/context.ts`: `activeWindowContext(run = runCommand): Promise<DictationContext>` runs `hyprctl activewindow -j` (timeout 500 ms), maps `class` → application, `title` → windowTitle, failure → `{}`; optional `browserHost` not resolved for now.
- `src/daemon.ts`: remove `HexLike`/`HexAdapter`/`MicWatcher`/`ParecMicWatcher` imports/fields/options (`hex`, `createMicWatcher`); add `voice?: VoiceLike`, `getContext?: () => Promise<DictationContext>`; `DaemonOptions` uses `voice`. `start()` subscribes to `voice.subscribe?.(event => this.onVoiceEvent(event))`, stores unsubscribe, calls on close. `onVoiceEvent`:
  - `speech-start`: if `this.bargeArmed` → `this.interruptForVoice()` (sets seq/abort/listening/state Listening, clears `bargeArmed`; same as before).
  - `silence`: if `this.listening` → `this.transcribeListening()` (daemon is the single stop owner; engine only emits the event; ignored when not listening).
  - `partial`/`level`: ignore for state (optional future HUD; no state writes).
  - `error`: ignore transient engine errors while armed; no direct state write while listening; `stopAndTranscribe` failures surface through the normal finish path (log only error code).
  - Remove `startVoiceWatcher`/`stopVoiceWatcher`/watcher callbacks; `startVoice` calls `this.voice.start({ raw:false, print:true, autoStop: voiceAutoStop(this.config), context: await this.contextProvider() })` (print true for listen/agent; quick passes raw per pending; define helper `voiceAutoStop(config.voice)`). `contextProvider` defaults to `activeWindowContext` from `src/context.ts` (Hyprland class/title only; no browser host lookup in v1). `queueHex` rename to `queueVoice`; tests update.
  - Daemon `close()`: abort tasks, cancel voice, close rewrite callback (Task 11), unsubscribe events, close control server.
  - `transcribeListening` state unchanged; `finishTranscript` uses `voice.stopAndTranscribe()`; no-speech/error handling unchanged.
  - Close/stop/ask/listen/quick flows call `voice.cancel()` where they called `hex.cancel()`; guard pending starts with `voiceStarting`.
  - `src/config.ts` has no `hexStartTimeoutMs`; any usage in daemon/exec removed (client timeouts default from voice config).
- `src/voice.ts`: keep `isStopPhrase` and `STOP_PHRASES`; remove `SilenceDetector`/`SilenceDetectorOptions`/`frameRms`.

- [ ] **Step 1: Write failing tests**
  - `tests/config.test.ts`: defaults `voice.startTimeoutMs=10000`, `voice.stopTimeoutMs=65000`; no top-level hex keys; legacy file `{hexStartTimeoutMs: 5, hexStopTimeoutMs: 9}` loads `voice.startTimeoutMs=5`/`stopTimeoutMs=9`; invalid new timeout errors; paths additions expected for env and overrides.
  - `tests/voice-engine.test.ts`: temp discovery + fake HTTP server (Bun.serve on 127.0.0.1:0): start posts expected path/headers/body (raw/print/autoStop/context, Authorization); stop maps `{status:"ok"...}`, no-speech, error, timeout; cancel posts; 401/connection error mapping; SSE subscribe parses multiple events, auth header, unsubscribe stops; processText/transcribeWav pass query/body; discovery missing error mentions `omarchy-dive-voice.service`.
  - `tests/context.test.ts`: stub `run` returns Hyprland JSON `{class:"kitty",title:"zsh"}` → `{application:"kitty",windowTitle:"zsh"}`; failure/timeout → `{}`; browser fields remain undefined (v1: no auto browser lookup).
  - `tests/voice.test.ts`: keep stop phrase tests; assert `SilenceDetector` no longer exported? (TypeScript compile/test of `isStopPhrase` only.)
  - `tests/daemon.test.ts`: rewrite fake `makeHex` → `makeVoice` with `ops` recording and `emit(event)`; all existing daemon tests adapt: listen/stop/quick assert `voice.ops`; silence/barge-in tests emit `{type:"speech-start"}` / `{type:"silence"}` instead of fake watcher `speech()` / `silence()`; remove `createMicWatcher` usages; tests for "speech-start ignored when not barge-armed", "silence ignored when not listening", "subscribe active from start and unsubscribed on close". Keep start/stop/cancel race tests (stop during in-flight listen/quick etc.).
- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/config.test.ts tests/voice-engine.test.ts tests/context.test.ts tests/daemon.test.ts tests/voice.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement config/paths, voice-engine client, context, daemon wiring**

Implement client with global `fetch`; no npm deps; use recognized error classes. Update daemon; delete `src/hex.ts`, `src/mic.ts` and old tests; update imports/exports. Rename `queueHex`→`queueVoice`, `hexStarting`→`voiceStarting`, `bargeArmed` logic as above. Ensure daemon subscribes in `start()` before writing state; catch subscribe errors (log, keep daemon working).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/config.test.ts tests/voice-engine.test.ts tests/context.test.ts tests/daemon.test.ts tests/voice.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A src tests
git commit -m "feat(daemon): replace Hex adapter and parec watcher with voice engine client and events"
git push
```

---

### Task 11: Quick write local cleanup + AI rewrite callback server

**Files:**
- Create: `src/voice-rewrite.ts` (local callback server/client helper), `tests/voice-rewrite.test.ts`
- Modify: `src/daemon.ts` (quick flow, rewrite server lifecycle, `defaultCreateQuickRunner`), `src/quick.ts` (remove provider `cleanDictation`; keep `rewriteDictation`, `readSelectionText`, helpers), `tests/daemon.test.ts`, `tests/quick.test.ts`
- Test: `tests/voice-rewrite.test.ts`, updated quick/daemon tests

**Interfaces:**
- `startRewriteCallback(options: { config: () => Config; env?: NodeJS.ProcessEnv; discoveryPath: string; resolveToken?: typeof resolveProviderToken; chat?: typeof chatCompletion; sleep?: typeof defaultSleep }) -> Promise<RewriteCallback>`; `RewriteCallback { url, token, close(): Promise<void>, handle(request: Request): Promise<Response> }`; writes `rewrite.json` 0600 `{url,token}` on start, removes on close; serves `POST /rewrite` with Bearer auth, body `{prompt:string, model?:string, deadlineMs:number}` ≤64 KiB; returns `{text:string}` or `{error:string}` with 401/400/500; maps `model` `"provider/model"` to provider config when prefix is a known `ProviderName` (baseUrl/env defaults from `PROVIDER_DEFAULTS`, key resolution via `resolveProviderToken`), else uses configured provider/model; calls `chatCompletion({config, token, messages:[{role:"user",content:prompt}], tools:[], sessionId:"omarchy-dive-rewrite-"+crypto.randomUUID(), signal: AbortSignal.timeout(deadlineMs), maxTokens:2048})`, trims content, rejects empty; `handle` testable without server.
- Daemon: `DaemonOptions` adds `rewriteCallback?: (options) => Promise<RewriteCallback>`? Simpler default `startRewriteCallback` called in `start()` with `paths.rewriteDiscovery`, closed in `close()`; tests inject `createRewriteCallback?: (cfg) => Promise<RewriteCallback>` disabled default in tests (or stub server); ensure daemon tests don't bind/rely unless testing. `defaultCreateQuickRunner`:
  - `mode === "dictate"`: return `request.transcript.trim()` (engine already cleaned when `cleanup` true; raw when false) — no provider token needed.
  - `mode === "rewrite"`: keep `rewriteDictation` provider call.
- `src/quick.ts`: remove `CLEAN_SYSTEM`, `CleanDictationInput`, `cleanDictation`; keep `REWRITE_SYSTEM`, `RewriteDictationInput`, `rewriteDictation`, `readSelectionText`; tests update (remove cleanDictation cloud test; add daemon test that quick dictate does not resolve provider token and types engine transcript).
- Daemon `beginQuick`: compute `raw = request.raw === true ? true : (mode === "dictate" ? !this.config.quick.cleanup : false)`; call `voice.start({ raw, print: mode === "rewrite" ? true : false, autoStop, context })`; on stop result ok, quick pending -> `startQuickTask`; `executeQuick` calls quick runner; for dictate cleanup true engine returned cleaned text; if engine returns raw? Ensure tests set fake voice transcript as cleaned/raw accordingly. Existing `QuickRequest` type can keep `cleanup` for runner semantics but default runner ignores cleanup for dictate (returns transcript.trim()).
- `voice.rewrite` callback path: engine Task 5 reads `rewrite.json`; daemon writes it at start.

- [ ] **Step 1: Write failing tests**
  - `tests/voice-rewrite.test.ts`: `handle` rejects missing/wrong bearer 401; malformed/oversize 400; calls stub `chat` with prompt/messages/model override (config provider opencode/model default; override `openai/gpt-4o-mini` resolves token/request config); returns trimmed `{text}`; empty chat content → 500 error; `startRewriteCallback` writes discovery mode 0600 and removes on close; timeout/abort returns error.
  - `tests/quick.test.ts`: keep rewriteDictation/readSelectionText tests; remove `cleanDictation` tests.
  - `tests/daemon.test.ts`: quick dictate with cleanup true types engine transcript without any provider token/chat call; quick `--raw` sends `raw:true` and types raw transcript; quick rewrite reads selection then sends raw:false/print:true and calls provider rewrite; stop phrase cancels; rewrite callback not required when daemon tests inject disabled/fake; voice service unavailable → listen/quick error state, never provider STT/cleanup fallback; engine returns unfiltered/fallback transcript when cleanup model missing → quick types it (fail-open).
  - Daemon tests inject `createRewriteCallback: async () => null` (or fake) where rewrite server not exercised; default production creates/removes `rewrite.json`.
- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/voice-rewrite.test.ts tests/quick.test.ts tests/daemon.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Add `src/voice-rewrite.ts`; integrate daemon start/close (create rewrite callback after control server start; on close close callback and remove discovery; tests option `createRewriteCallback: async () => null` where provider not exercised); update quick/daemon; remove cloud cleanup code/tests.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/voice-rewrite.test.ts tests/quick.test.ts tests/daemon.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/daemon.ts src/quick.ts src/voice-rewrite.ts tests
git commit -m "feat(quick): use local engine cleanup and provider rewrite callback"
git push
```

---

### Task 12: Voice CLI (`omarchy-dive voice …`) and voice config helpers

**Files:**
- Create: `src/voice-config.ts` (read/validate/atomic write `dive-voice.json`, vocabulary/settings helpers), `src/voice-cli.ts` (command handlers + formatting), `tests/voice-config.test.ts`, `tests/voice-cli.test.ts`
- Modify: `src/cli.ts` (dispatch `voice`), update help, tests for CLI parsing (`tests/cli.test.ts` new)
- Test: helper injectable `runVoiceCli(argv, deps)` with fake client/config paths

**Interfaces:**
- `src/voice-config.ts`:
  - Types: `VoiceEngineConfig` with fields described in design (`version:1`, `transcription:{model,language}`, `transcription_device:"auto"|"gpu"|"cpu"`, `clean_up_what_i_say:boolean`, `vocabulary: Array<string | {term:string;sounds_like?:string[]}>`, `vocabulary_boost:"off"|"light"|"normal"|"strong"`, `dictation_processing:{default_mode:DictationMode;modes:DictationMode[]}` (store generic objects preserving unknown fields), `history_retention:"off"|"day"|"week"|"month"|"forever"`, `labs: Record<string, unknown>`, `audio: Record<string, unknown>`).
  - `defaultVoiceConfig()`, `loadVoiceConfig(path)` (invalid/missing → defaults? For CLI reads missing file use defaults; write creates 0600 dir 0700 file 0600 atomically temp+rename preserving unknown keys when updating via `deepMerge`/set), `saveVoiceConfig(path, config)`.
  - Vocabulary validation: term trim non-empty ≤64 chars; max 500 entries; sounds-like ≤16 each ≤64; dedupe case-insensitively; serializes plain string if no sounds-like; `addVocabulary`, `removeVocabulary`.
  - Settings key allowlist + getters/setters (`settingsList`, `validateSettingsPatch`, `applySettingsPatch` all-or-nothing); supported keys: `transcription.model`, `transcription.language`, `transcription_device`, `clean_up_what_i_say`, `vocabulary_boost`, `history_retention`, `dictation_processing`, `dictation_processing.default_mode`, `dictation_processing.modes`, `labs.*` (JSON booleans/strings where supported), `audio.microphone` (string|null), `audio.avoid_bluetooth_microphone`, `audio.release_microphone_while_idle`; reject unknown/invalid with clear error; `apply` accepts JSON object of key→value for top-level/known nested keys all-or-nothing.
- `src/voice-cli.ts` exports `runVoiceCli(argv: string[], deps: VoiceCliDeps): Promise<number>`; `VoiceCliDeps { client: VoiceEngineClient | VoiceLike & extras; paths; config: Config; typeText: (text)=>Promise<void>; run: RunCommand; stdout:(s)=>void; stderr:(s)=>void; spawnTranscribe?: (args)=>Promise<number>; migrateHex?: ()=>Promise<...> }`.
  Commands and exit codes (match Hex where applicable; usage errors 2, no speech 4):
  - `voice status [--json]`: health + config/status; human `voice=ok model=<id> (<name>) language=<lang> dictation=<state>`; `--json` prints health object.
  - `voice dictate start [--raw] [--print]`: POST start with autoStop from config.voice + activeWindowContext; subscribe to `/events` for this dictation id and, when `autoStop.enabled`, call `client.stopAndTranscribe()` on `silence` (CLI is the single stop owner; no engine auto-stop); wait/print result: if ok and !print → `typeText(transcript)`, if no-speech exit 4. `stop [--print]`: POST stop; `toggle`: status then start/stop; `cancel`: POST cancel; print concise messages; `--json` where useful.
  - `voice paste-last [--print]`: GET history/latest; null → error exit 1; --print prints final_text else types it.
  - `voice transcribe <file> [--model id] [--language lang] [--timestamps none|segment|word] [--json]`: if service reachable use client `request`? Simpler: run `spawnTranscribe([file, ...])` invoking `omarchy-dive-voice transcribe-embedded ...`; default binary lookup `which("omarchy-dive-voice")` or `~/.local/bin/omarchy-dive-voice`; propagate exit code; JSON/file path handling.
  - `voice model list [--json]`: GET /models; format rows id/name/languages/size/installed/ready/selected; `--json` raw. `use <id> [--language L]`: GET /models verify model installed (else exit 1 with install hint), update `dive-voice.json` transcription model/language. `switch <id> [--language L]`: POST prepare SSE progress to stderr/stdout, then update config. `install [id] [--language L]`: prepare then update config (like switch). `cancel`: POST /models/cancel. `import <path> [--name N]`: POST /models/import. `rename <id> <name>`: POST /models/{id}/rename. `repair <id>`: POST /models/{id}/repair. `remove <id>`: DELETE /models/{id} after checking selected model in config (refuse selected with message). `status`/`devices`: GET /models/devices (include current device/model state; `status` can use /health or GET /models `device`). Keep command list concise; tests cover list/use/install/remove/refuse-selected/import args.
  - `voice vocabulary list [--json]`, `add <term> [--sounds-like a,b]`, `remove <term>`: edit `dive-voice.json` via voice-config; case-insensitive remove; print confirmation/error exit 1/2.
  - `voice history [search <q>] [--limit N] [--json]`, `voice history clear --yes`: require service; GET /history or DELETE /history; without `--yes` clear refused exit 2.
  - `voice settings list|get <key|prefix>|set <key> <value>|apply <file|->`: edit config via voice-config; values parse JSON when possible else string, booleans/numbers validated; `apply` reads file/JSON all-or-nothing; `--json` optional.
  - `voice commands init|check|trust`: service API (`POST /commands/init`, `POST /commands/check`, `POST /commands/trust`), print status/error.
  - `voice migrate-hex`: call `migrateHex` dependency (Task 14) or import directly; print summary.
  - `voice service ensure|restart|stop`: systemctl --user hints/commands? Per design, maybe not necessary; implement `voice service ensure` starts `omarchy-dive-voice.service` if inactive? Keep minimal: omit unless cheap; spec mentions `voice service`. Add: `ensure` runs `systemctl --user start omarchy-dive-voice.service` (or error with instructions); `status` via health. We can skip `voice service restart/stop` to avoid complexity? Design CLI list says `voice service ensure|restart|stop` in one place only? Design says CLI parity under voice… service/status in goals; plan implement `voice service start|restart|stop` delegating `systemctl --user`, output code.
- `src/cli.ts`: if `command === "voice"` call `runVoiceCli(args)` and return code; help adds `voice ...`; existing commands unchanged. Config legacy hex timeouts already handled in Task 10.

- [ ] **Step 1: Write failing tests**
  - `voice-config.test.ts`: defaults shape; atomic save mode 0600; preserves unknown top-level keys on update; vocabulary add/remove/limits/dedupe/sounds-like format; settings get/set validation/unknown key/apply all-or-nothing/legacy? no; vocabulary case-insensitive remove.
  - `voice-cli.test.ts` with fake client recording calls + outputs: status human/json; dictate start posts raw/print/autoStop/context; dictate stop ok types text, --print prints, no-speech exit 4; toggle; paste-last types from history/latest; transcribe invokes spawn args/exit; model list output; model use writes config only if installed and updates language; install/switch calls prepare SSE then writes config; remove refuses selected; vocabulary commands; history search/limit/clear --yes; settings commands; commands init/check/trust calls endpoints; service delegates run("systemctl",...); invalid usage exit 2.
- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/voice-config.test.ts tests/voice-cli.test.ts tests/cli.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement voice-config/voice-cli + CLI dispatch**

Implement pure helpers in `src/voice-config.ts`; implement handlers with dependency injection so tests avoid HTTP/global spawns; use existing `runCommand` for systemctl/transcribe; `cli.ts` dispatch before `provider`/unknown; update help. Ensure no secret values printed.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/voice-config.test.ts tests/voice-cli.test.ts tests/cli.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/cli.ts src/voice-config.ts src/voice-cli.ts tests
git commit -m "feat(cli): add omarchy-dive voice commands and voice config helpers"
git push
```

---

### Task 13: Doctor and install/config cleanup without Hex

**Files:**
- Modify: `src/doctor.ts`, `tests/doctor.test.ts`
- Modify: `src/config.ts` if any residual hex keys/checks; `tests/config.test.ts`
- Modify: `README.md`/docs only in Task 16 (not here)

**Interfaces:**
- Doctor checks:
  - keep `bun`, `omarchy`, `omarchy-shell`, `provider`, `data-flow`, `grim`, `hyprland`, `ydotool`, `wtype`, `clipboard`, `plugin`, `config`, `paths`.
  - remove `dictation` (`omarchy default dictation == hex`), `hex` (`hex status --json`), `parec` audio check.
  - add `voice-engine`: check `which("omarchy-dive-voice")` or `fileExists(join(home,".local/bin/omarchy-dive-voice"))`; required; detail `found <path>` or `not found (run scripts/install.sh or build engine)`.
  - add `voice-service`: GET voice discovery + `/health` using voice client or injected fetch/discovery; required; detail `voice service ok, model=<id> (<name>)` or failure with systemctl hint. If discovery missing, required failure.
  - add `voice-model`: derived from health `model.ready`/installed; required; detail `model=<id> (<name>) ready` or `not installed (run omarchy-dive voice model install)`.
  - add `cleanup`: health `cleanup` status (`installed/ready/downloading`) non-required warning if missing/downloading; detail includes hint.
  - add `hex-legacy` informational non-required (ok true) when `which("hex")` or `omarchy default dictation` output is `hex`: detail `Hex is still installed/selected; Omarchy Dive no longer requires it; data can be migrated with omarchy-dive voice migrate-hex`; otherwise omit or `hex not required`.
  - add `voice-audio`: non-required warning from health `audio.available`/microphone detail; `voice-engine`, `voice-service`, `voice-model` are required.
- Doctor deps injection: extend `DoctorDeps` with `fetch`/`paths` already; use `checkVoiceHealth` helper injectable (`voiceHealth?: () => Promise<...>`) and `which`; tests stub discovery file via temp dirs or pass `voiceHealth`; ensure no real HTTP in tests.

- [ ] **Step 1: Write failing tests** in `tests/doctor.test.ts` update stubs:
  - default env yields all ok including `voice-engine`, `voice-service`, `voice-model`, no check named `hex`/`dictation`/`parec`; detail contains model info.
  - missing engine fails required `voice-engine`; missing service/model fails required checks with hints; cleanup missing is non-required warning; legacy hex present is informational ok and never fails; `omarchy default dictation` superwhisper no longer produces failure; shell ping failure still non-required.
  - `data-flow` unchanged; plugin checks unchanged.
- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/doctor.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement doctor changes**

Remove hex/parec/dictation logic; import `VoiceEngineClient`/paths and use injectable health; ensure doctor works offline without service? It will call fetch and fail required with hint; tests inject. `doctorEnv` helper in tests sets `voiceHealth`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/doctor.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/doctor.ts tests/doctor.test.ts
git commit -m "feat(doctor): check Omarchy Dive voice engine instead of Hex and parec"
git push
```

---

### Task 14: Hex data migration (`scripts/migrate-hex.ts`)

**Files:**
- Create: `scripts/migrate-hex.ts`, `src/voice-catalog.ts` (static mirror of Hex model artifact names/sizes/sha256 + cleanup pin), `tests/migrate-hex.test.ts`
- Modify: `src/voice-cli.ts` `voice migrate-hex` handler to call exported `migrateHex`
- Test: fixture dirs with fake Hex settings/history/models/transforms

**Interfaces:**
- `export interface VoiceCatalogEntry { id: string; name: string; filename: string; storedAs?: string; bytes: number; sha256: string; }`
- `export interface MigrateHexOptions { home?: string; env?: NodeJS.ProcessEnv; paths?: DivePaths; dryRun?: boolean; now?: () => number; stdout?: (s:string)=>void; catalog?: VoiceCatalogEntry[]; verifyFile?: (path: string, entry: VoiceCatalogEntry) => Promise<boolean>; }`
- `export interface MigrateHexResult { modelsCopied: string[]; modelsReused: string[]; settingsMigrated: string[]; settingsSkipped: string[]; historyImported: number; historySkipped: number; transformsCopied: string[]; backups: string[]; warnings: string[] }`
- `export async function migrateHex(options?: MigrateHexOptions): Promise<MigrateHexResult>`
- Behavior:
  - Paths: Hex data root `$XDG_DATA_HOME/hex` or `~/.local/share/hex` (contains `settings.json`, `history.json`, `models/` including `cleanup-v3/`); Hex user config root `$XDG_CONFIG_HOME/hex` or `~/.config/hex` (only transforms config like `hex.config.ts`, and not `settings.json`); do not touch either Hex tree. Tolerate any missing files/dirs (a fresh Hex install with defaults has no `settings.json`). Dive paths from `getPaths`.
  - Models: static TS catalog mirror `src/voice-catalog.ts` `{id,name,filename,storedAs?,bytes,sha256}` for the 21 GGUF models + Silero + cleanup pin, with comment "must match `engine/src/models/artifacts.rs`" and a test cross-checking the expected count/values; cleanup archive constants for verification. Copy/hardlink each verified existing model file from Hex `models/` into Dive `modelsDir` (create 0700 dirs; verify size then sha256 streaming via Bun crypto; if own already valid skip; never copy `.partial` or unverified files); cleanup-v3: copy folder from Hex `models/cleanup-v3/` only if `.pin` matches expected sha and required files exist (`runtime.json`, `tokenizer.json`, `cleanup_tagger_v3.int8.onnx`); Silero model `silero-vad-v6.2-F32.gguf` copy if size/sha matches expected (read expected constants from Hex `transcription/models.rs`/artifacts during implementation).
  - Settings: read `$XDG_DATA_HOME/hex/settings.json` ≤4 MiB; if missing report empty/no error; parse and map supported fields into `dive-voice.json` (transcription selection/device, clean_up_what_i_say, vocabulary + boost, dictation_processing modes, history_retention, supported labs, audio fields). Idempotent merge: if `dive-voice.json` missing create it (0600, dir 0700); if exists, merge only mapped fields whose key is not already present (deep merge missing keys), backup existing to `dive-voice.json.bak.<timestamp>` before any change; if no changes, write nothing; unknown/unsupported Hex keys reported in `settingsSkipped` and otherwise ignored. Never fail on unknown/invalid fields (warn/skip).
  - Transforms: copy `hex.config.ts`/`hex.config.js` and sibling relative-import files from Hex config dir into a new `transformsDir`; skip trust/status files (`personal-commands.json` and Hex trust store paths; inspect `personal_commands/trust.rs`), do not copy trust approvals (re-approve via `voice commands trust`); if `transformsDir` already has a config, leave it and report skipped; backup files before overwrite; keep `@hex/commands` import working via engine alias (no rewrite needed).
  - History: read Hex `$XDG_DATA_HOME/hex/history.json` (≤32 MiB) parse `{version:1, entries:[...]}`; preserve Hex `HistoryKind` (`dictation`, `send`, `voice_action`, `printed`, `raw`) and all entry fields in engine schema; merge into Dive `history.json` preserving existing Dive entries, dedupe by id (assign new ids for collisions while keeping order), set `next_id` > max, backup existing, owner-only 0600; malformed/oversized file → warning, skip without failing.
  - Return summary; `dryRun` no writes.
  - Return summary; `dryRun` no writes.
- Tests: temp HOME/XDG dirs; create fake Hex models with small fake artifacts matching a test catalog? Migration verification needs real sha; creating 731MB fake impossible. For testability, inject catalog via options? Add optional `catalog?: VoiceCatalogEntry[]` or make verification helper injectable `verifyFile?: (path, entry)=>Promise<boolean>` default real; tests inject fake catalog entries with small files and hashes. Good interface extension: `MigrateHexOptions.catalog?: CatalogEntry[]`, `hashFile?: (path)=>Promise<string>` optional. Test:
  - fresh migration copies verified model via copy/hardlink, skips mismatched/partial, copies cleanup bundle only with pin, maps settings fields + skips unsupported, copies transform files without trust, imports history deduping and preserving existing Dive history, creates backups, idempotent second run has zero writes/copies, Hex files untouched (check mtimes/content).
  - malformed settings/history warnings no throw; missing Hex dirs empty result; dry run no changes.
- CLI `voice migrate-hex`: call `migrateHex({ paths, env, stdout })`, print summary lines.

- [ ] **Step 1: Write failing tests** as above.
- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/migrate-hex.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement migration + catalog constants**

Read Hex artifacts for sizes/sha including Silero; create `src/voice-catalog.ts`; implement migration with `node:fs` sync/async, atomic writes, backups, modes; wire CLI command.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/migrate-hex.test.ts tests/voice-cli.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/migrate-hex.ts src/voice-catalog.ts src/voice-cli.ts tests/migrate-hex.test.ts
git commit -m "feat(migration): import Hex models, settings, history and transforms"
git push
```

---

### Task 15: Engine build script, voice systemd unit, installer/uninstaller integration

**Files:**
- Create: `scripts/build-engine.sh`, `systemd/omarchy-dive-voice.service.in`
- Modify: `scripts/install.sh`, `scripts/uninstall.sh`, `scripts/hypr-bindings.lua` (optional unchanged; keep existing bindings), `tests/installer.test.ts`
- Create: `tests/migrate-hex.test.ts` already; update install test env with `OMARCHY_DIVE_VOICE_BIN` stub to avoid Rust build

**Interfaces:**
- `scripts/build-engine.sh`: resolve `engine/target/release/omarchy-dive-voice`; if `OMARCHY_DIVE_ENGINE_SKIP_BUILD=1` and binary exists skip; require `cargo` and `cmake`; run `cargo build --release --manifest-path "$REPO_DIR/engine/Cargo.toml"` with `CMAKE_ARGS` shader flags and `TRANSCRIBE_CMAKE_ARGS="-DGGML_NATIVE=OFF -DTRANSCRIBE_USE_SYSTEM_BLAS=OFF"`; support `OMARCHY_DIVE_ENGINE_CPU_ONLY=1` passing `--no-default-features`; print resulting path; any failure exits non-zero with clear prerequisites message (Arch packages: `rust cmake clang vulkan-headers shaderc`).
- `systemd/omarchy-dive-voice.service.in`:
```ini
[Unit]
Description=Omarchy Dive voice service (local dictation engine)
PartOf=graphical-session.target
After=graphical-session.target
[Service]
Type=simple
ExecStart=@VOICE_BIN@ serve --config @VOICE_CONFIG@ --data-dir @DATA_DIR@ --discovery @VOICE_DISCOVERY@
Restart=on-failure
RestartSec=2
Environment=PATH=@HOME@/.local/bin:/usr/local/bin:/usr/bin:/bin
Environment=HOME=@HOME@
[Install]
WantedBy=graphical-session.target
```
(ensure env includes `XDG_RUNTIME_DIR`? systemd user units don't inherit app env; `XDG_RUNTIME_DIR` is set by systemd user; keep default.)
- `install.sh` changes:
  - `VOICE_BIN="${OMARCHY_DIVE_VOICE_BIN:-}"`; if empty and `$REPO_DIR/engine/target/release/omarchy-dive-voice` executable use; else if `OMARCHY_DIVE_SKIP_ENGINE_BUILD`? We use test `OMARCHY_DIVE_VOICE_BIN` pointing to a stub executable in test env; else run `bash scripts/build-engine.sh`; if still missing error with message. Copy/symlink binary to `$BIN_DIR/omarchy-dive-voice` (copy actual binary to avoid repo dependency? Use `install -m755` copy; dev can set override; update on reinstall). Note tests won't have cargo build because stub path given.
  - `chmod +x` build script; write unit with placeholders `@REPO_DIR@`/`@HOME@`/`@VOICE_BIN@` (`$BIN_DIR/omarchy-dive-voice`), `@VOICE_CONFIG@` (`$CONFIG_ROOT/omarchy/dive-voice.json`), `@DATA_DIR@` (`${XDG_DATA_HOME:-$HOME/.local/share}/omarchy-dive`), `@VOICE_DISCOVERY@` (`${XDG_RUNTIME_DIR:-/run/user/...}`? unit env XDG_RUNTIME_DIR may be unset at install; use omitted flags and let engine default from env; better unit `ExecStart=@VOICE_BIN@ serve` relying on defaults; config default path resolves HOME/XDG; simpler. Unit uses only `@VOICE_BIN@ serve` and engine defaults; CLI uses matching env defaults. Remove extra flags; tests verify unit contains ExecStart path.)
  - enable voice unit before daemon: `systemctl --user daemon-reload`, `enable --now omarchy-dive-voice.service`, then existing daemon unit; if voice service fails to start warn (stub systemctl in tests exits 0).
  - run migration after units installed? Before enabling voice so engine starts with migrated config/models? Order: build/install binary, install units, run `bun run scripts/migrate-hex.ts` (or `omarchy-dive voice migrate-hex`? CLI symlink created; call `bun run "$REPO_DIR/scripts/migrate-hex.ts"` from install? Need script execute via bun shebang? Make `scripts/migrate-hex.ts` runnable with bun (`#!/usr/bin/env bun`)? Simpler install.sh calls `bun "$REPO_DIR/scripts/migrate-hex.ts"`? But `bun` may be in mise path not PATH in installer; install.sh currently assumes bun available at runtime via bin wrapper PATH. Use `"$BIN_DIR/omarchy-dive" voice migrate-hex` after symlink creation? That invokes `src/cli.ts` via bin wrapper which prepends mise shims; works. But tests run install.sh with PATH fake env + real bun? Existing installer test runs `Bun.spawnSync(["bash","scripts/install.sh"], cwd, env)` with PATH fakeEnv + process PATH (so bun present). It will run migration via `$BIN_DIR/omarchy-dive voice migrate-hex` -> bin wrapper uses `SCRIPT` path from symlink? Wait `$BIN_DIR/omarchy-dive` is a symlink to repo bin; `readlink -f` resolves repo path; runs bun; migration uses HOME/XDG dirs; no Hex dirs -> fast empty result; works but tests stub systemctl/omarchy only; fine. Or call `bun "$REPO_DIR/scripts/migrate-hex.ts"`; but PATH inside install.sh is inherited env with bun? In test env PATH has fakeEnv + process.env.PATH includes bun? yes bun is in /home/.../mise/... in PATH likely; existing test uses scripts; safer use `"$BIN_DIR/omarchy-dive" voice migrate-hex` since wrapper sets PATH. Add `|| echo warning`? Migration should not abort install on malformed Hex data (migrate catches), but stop if unexpected error? Use `if ! "$BIN_DIR/omarchy-dive" voice migrate-hex; then echo warning...; fi`.
  - update summary output to mention voice engine service and no Hex requirement; keep existing expected string "Omarchy Dive sends screenshots + transcripts..." in installer test.
  - `uninstall.sh`: also `systemctl --user disable --now omarchy-dive-voice.service`, remove unit file and `$HOME/.local/bin/omarchy-dive-voice`; keep user config/data. Update uninstaller test expectations.
- `tests/installer.test.ts`:
  - fakeEnv create stub executable at temp path `voice-bin` (shell script exits 0) and set `OMARCHY_DIVE_VOICE_BIN`; run install; expect exit 0, `$HOME/.local/bin/omarchy-dive-voice` exists executable, unit `omarchy-dive-voice.service` exists with ExecStart containing that path, migration ran/output, existing assertions pass.
  - missing engine binary + no override + fake cargo absent? Running real build script would try cargo; test can set `OMARCHY_DIVE_ENGINE_SKIP_BUILD=1`? `build-engine.sh` skip only if binary exists; to test failure path without build provide PATH with fake tools missing? complicated; add test shell? Simpler test uninstall removes voice unit/binary and keeps config/data. Test install with stub systemctl logging calls to verify voice service enable command ran (fake systemctl writes args to log). Existing fakeEnv systemctl just exit 0; can enhance to log invocations.
  - Unit test `install.sh` migration with Hex fixture? `migrate-hex.test.ts` covers; installer test can create Hex settings/history small fixture and a fake catalog? Migration verification of real model files would skip mismatched; create fake tiny `history.json` and `settings.json` to assert migrated `dive-voice.json` created/history imported; good.

- [ ] **Step 1: Write/update failing tests**
- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/installer.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement build script/unit/install/uninstall updates**

Ensure install script works with `HOME`/`XDG_CONFIG_HOME`/`XDG_DATA_HOME`/`XDG_STATE_HOME` test env; don't write outside temp; quote paths; keep existing migration/plugin steps.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test tests/installer.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/build-engine.sh scripts/install.sh scripts/uninstall.sh systemd/omarchy-dive-voice.service.in tests/installer.test.ts
git commit -m "feat(install): build and install local voice engine service"
git push
```

---

### Task 16: Docs, licensing, Hex cleanup and final verification

**Files:**
- Create: `THIRD_PARTY_NOTICES.md` (or extend docs), `engine/LICENSE.hex` (copy Hex MIT license with copyright), update `engine/UPSTREAM.md`
- Modify: `README.md` (replace Hex requirements/architecture/features/commands/config/privacy/credits with voice engine; state v1 app/window modes and source-build packaging with prerequisites; keep badges/tests updated), `docs/upstream-pitch.md`, `docs/e2e.md`, `docs/omarchy-guide.md` (only Hex dependency references), `docs/superpowers/specs/2026-12-18-absorb-hex-voice-design.md` status approved after user approval, `docs/superpowers/plans/2026-12-18-absorb-hex-voice.md` checkboxes/progress left to executor; Obsidian session notes updated separately per AGENTS.md.
- Modify: `scripts/uninstall.sh` if docs mention; `.gitignore`; `package.json` maybe scripts `build:engine`, `test:engine`? Add scripts helpful: `"engine:build": "bash scripts/build-engine.sh"`, `"test:engine": "cargo test --manifest-path engine/Cargo.toml"`.

**Interfaces:** documentation only; no runtime behavior changes except any stale references.

- [ ] **Step 1: Write failing docs check test** (optional simple grep-based test in `tests/docs.test.ts`):
  - `README.md`, `src/**/*.ts` (excluding migration/comment attribution/tests), `scripts/install.sh` do not require `hex` command or `omarchy default dictation`; `README` mentions voice engine, `omarchy-dive voice`, license attribution; `THIRD_PARTY_NOTICES.md` contains Hex MIT + transcribe.cpp + Silero + Cleanup Tagger; `engine/UPSTREAM.md` contains commit hash.
  - No files under `src/` import `hex.ts`/`mic.ts`.
  Implement test first to fail.
- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test tests/docs.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update docs/licensing/package scripts**

Rewrite README sections: intro ("local voice engine extracted from Hex"), architecture mermaid (engine service ↔ daemon), requirements (remove Hex/parec; add build-time prerequisites/engine binary note), install (engine build/prebuilt, migration), usage (`voice` commands + existing listen/quick), configuration (`dive.json` + `dive-voice.json` + transforms), privacy (local STT/cleanup, models downloaded), limitations (Meetings/Annotate/OCR not included; macOS/Windows absent; browser host context best effort), project layout (`engine/`), credits/licenses (Hex MIT etc.). Update upstream pitch/e2e/omarchy-guide references from Hex dependency to local engine and migration. Add `THIRD_PARTY_NOTICES.md` with license texts/attributions; copy Hex LICENSE; update `package.json` scripts. Mark spec status approved only after user approval (executor should not flip before approval? plan says leave/request).
- [ ] **Step 4: Run full verification**

Run:
```bash
bun test
cargo test --manifest-path engine/Cargo.toml
omarchy plugin validate .
cargo fmt --manifest-path engine/Cargo.toml -- --check
cargo clippy --manifest-path engine/Cargo.toml --all-targets -- -D warnings
```
Expected: all PASS (cargo build may take minutes first time; note any ignored real-model tests). Also simulated doctor without voice service? Tests cover. Update Obsidian session note and sync with `bash ~/.local/bin/obsidian-sync.sh`.
- [ ] **Step 5: Commit**

```bash
git add README.md docs THIRD_PARTY_NOTICES.md engine/UPSTREAM.md engine/LICENSE.hex package.json tests/docs.test.ts
git commit -m "docs: document local voice engine, licenses and migration"
git push
```

---

## Live verification checklist (approval-gated; after Tasks 1–16)

- [ ] Build engine: `bash scripts/build-engine.sh` (or use existing binary) and confirm `engine/target/release/omarchy-dive-voice --version`.
- [ ] `bash scripts/install.sh` (with approval): builds/installs voice binary, installs/enables `omarchy-dive-voice.service` + `omarchy-dive.service`, runs migration, preserves Hex files.
- [ ] Confirm migration summary: Parakeet/Silero/cleanup models reused (no ~1 GB re-download), Hex settings/vocabulary/history/transforms imported with backups.
- [ ] Hide `hex` from PATH / point to nonexistent: `PATH=... omarchy-dive doctor` all required checks ok; cleanup warning absent once installed.
- [ ] Real mic: `omarchy-dive quick` dictates locally cleaned text at cursor; `--raw` bypasses cleanup; `--rewrite` rewrites selected text via provider; stop phrases cancel.
- [ ] `omarchy-dive listen` → engine start → speak → silence auto-stop → agent task runs with processed transcript; barge-in: start speaking during task aborts and listens; HUD states/Stop work.
- [ ] `omarchy-dive voice` commands: status, model list/use/install/switch, vocabulary add/list/remove, history search/clear, paste-last, transcribe a sample file, settings get/set/apply, commands check/trust, service.
- [ ] Local API smoke with discovery token: `/health`, `/models`, `/transcriptions` WAV, `/processing?process=global`, `/streams` SSE, auth 401/403 checks.
- [ ] `systemctl --user status omarchy-dive-voice.service omarchy-dive.service`; restart/logout smoke; `omarchy plugin validate .`; no QML regressions.
