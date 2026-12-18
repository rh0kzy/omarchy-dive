# Competitive Report — Claude Quick Write, OpenAI Skydive, Freefall vs Omarchy Dive

**Date:** 2026-12-18
**Scope:** Claude "quick write" (launched Dec 17, 2026), OpenAI Skydive (Dec 14, 2026), Freefall open-source competitor (current state Dec 18, 2026), compared to this repository (`omarchy-dive`).
**Sources:** Official Claude blog + Help Center; existing `docs/skydive-report.md` (39 sources, compiled Dec 16) + X launch threads; Freefall GitHub README/repo page; local repo code/docs/tests.

---

## 1. Executive summary

| Product | What it really is | Runs on Omarchy/Hyprland? | Threat to Omarchy Dive |
|---|---|---|---|
| **Claude quick write** | System-wide dictation + drafting/rewrite layer inside Claude Desktop (no screenshots, no computer control) | **No** — Linux support is X11 only; Wayland explicitly unsupported | **Low / adjacent** — competes with the *voice input* layer (Hex), not with computer-use |
| **OpenAI Skydive** | Real-time streaming voice/text computer-use inside ChatGPT/Codex desktop apps | **No** — macOS 26+ only, Pro/Business plans only, cloud only, no API | **High as benchmark, none as deployable alternative** |
| **Freefall** | Open-source MIT Skydive alternative: voice + screen agent, any model, cross-platform | **Preview only** — Linux AppImage (X11/Wayland) has no runtime validation, rough edges admitted | **High on features/community, low on Omarchy fit today** |
| **Omarchy Dive** | Voice-first computer-use assistant built into Omarchy shell (Hex voice, `grim` screenshots, Hyprland + `ydotool`, any provider, MCP) | **Yes** — live-verified on this machine (Omarchy 4.6, Hyprland, HUD plugin, 117 tests) | — |

**Verdict:** Omarchy Dive is the **best (and only) verified Omarchy-native computer-use assistant today**. Its advantages are fit, ownership, provider freedom, privacy control and integration. Its weaknesses are architectural (stepwise screenshot loop instead of streaming), safety defaults (full access without gate), reach (private repo, solo, single monitor tested, English-only HUD) and missing convenience features (dictation/draft mode, memory, mid-task interruption). To stay #1 on Omarchy, it must close the streaming/latency gap, ship safer defaults, add a quick-write-style dictation/draft mode, and go public/packaged.

---

## 2. Claude quick write (Anthropic, Dec 17, 2026)

### What launched
- **Quick write** in beta in Claude Desktop: **macOS 14+**, **Windows**, **Linux X11** (Wayland **explicitly not supported**). Plans: Free, Pro, Max, Ultra (not Team/Enterprise yet).
- **Dictate anywhere**: click a text field → hold Right Command (Mac) / Right Ctrl (Win/Linux) → speak → text is typed at the cursor. Optional **Clean up dictation** turns "Let's meet at 3, actually, make it 4" into "Let's meet at 4."
- **Write for me** (Right Cmd + Right Option / Right Ctrl + Right Shift): say "reply that Thursday works" → Claude drafts/edits in place. **Type** shortcut (Right Option / Right Alt) for typed requests.
- **Select text** → ask Claude to shorten/rewrite/answer; replacements are plain text (loses rich formatting).
- Does **not take screenshots**. May ask to read the focused window's text when nothing is selected (per-app/site allow). Blocks terminals, password managers/fields, secure fields, never-type lists, non-text fields; multi-line code results become a Copy button.
- Auto-stops after 2 minutes; Esc cancels.
- **Data:** audio not stored; dictated text not stored unless cleaned up or used in a request; cleaned dictations/requests kept in a Quick write list (source, response, date, app kind, result kind) and full request/cleaned text kept temporarily even after deletion; safety-flagged kept longer; not used for training unless flagged. No screenshots.
- Also launched: dictation in **60 languages** (from 23), voice mode in **50 languages** (from 15), live translation on phone, and task execution in voice mode (slides/docs/spreadsheets) for paid plans.

### Why it is *not* a direct competitor on Omarchy
- **Wayland unsupported** on Linux: on Omarchy/Hyprland it cannot inject system-wide dictation.
- It is a **dictation + writing assistant**, not a computer-use agent: no screen perception, no mouse/keyboard automation, no multi-step tasks.
- It overlaps with **Hex / Omarchy Voice / Handy**, not with Dive's core loop.

### What it still teaches Omarchy Dive
- The **"talk instead of type"** use case is validated by a major vendor and is a natural companion to Dive: users want a fast dictation/rewrite shortcut that doesn't launch an agent.
- Dive currently has no lightweight mode: every transcript is dispatched to the agent (screen + tools). A **Quick-write-like mode** on Omarchy (dictate/clean up/rewrite selected text via the same provider, optional "Run as task" handoff to Dive) would cover this gap, and — unlike Claude — work on **Wayland** via Hex + `wl-clipboard`/`ydotool`.

---

## 3. OpenAI Skydive (Dec 14, 2026)

Full detail in `docs/skydive-report.md` (17 sections, 39 sources). Key points:

### What it is
- Real-time **voice/text computer-use** in the ChatGPT desktop app (and Codex desktop), **macOS 26+ only**, powered by **GPT-6.1 Terra** (no model choice).
- Streams **continuous desktop video** (H.264, changed regions only) + **raw 48 kHz PCM audio tokens** over WebRTC to a cloud harness with a resident KV cache. No local agent loop.
- Model emits compact 3–5 token text commands, executed **serially** and **droppable instantly** when the user intervenes (`computer.input.nack`); client renders annotations/text overlays locally, manages dual cursor and human-priority preemption.
- **Safety rebuilt**: synchronous two-tier monitoring (fast activation probes → low-latency reasoning monitor); pauses for review before sending messages, permanent deletion, etc.
- **Speed claims:** 17× (Default) / 26× (Fastest) perceive-to-click vs same model's old computer use; >5× faster on OSWorld 2.1 (~2 min/task vs ~11 min); ~300 clicks/min in Fastest; accuracy "similar" (not published).
- **Availability/cost:** Pro 100/200/500 outside EEA/UK/CH + Business Premium globally; not Plus/Free/Enterprise/Edu; shared allowance with ChatGPT Work/Codex; 5 h/week (Pro 100) to 25 h/week (Pro 500 Default), 2.7 h/week Fastest; ≈$4.62/h Default, ≈$42.74/h Fastest; background listening burns allowance. No Skydive API; Windows "soon".
- **Privacy:** whole-desktop stream, no blackout/redaction zones, sees other windows/displays; video/audio not stored/traind; exception: flagged sessions may retain transcript, screen summary and action record (reportedly 30 days) and enter human review / law-enforcement referral.

### Relationship to Omarchy Dive
- **Same product category, next-generation architecture:** Dive is screenshot-per-step (`grim` → chat model → tools → repeat, max 30 steps); Skydive is continuous streaming with interruption.
- **Not deployable on Omarchy** (macOS-only, paid, closed, cloud), so it is the **UX/benchmark north star** rather than a direct substitute.

---

## 4. Freefall (competitor, Walid Bou, Dec 15, 2026)

### Current state (Dec 18, 2026)
- Repo: `github.com/walidboulanouar/freefall` — **public, MIT**, site `freefall.run`.
- **29.4k stars, 5.1k forks, 111 watchers, 298 issues, 1.5k PRs, 57 commits**; latest **v0.3.0 (Dec 17, 2026)**.
- Builds: macOS 14+ DMG (Apple silicon only, Intel unsupported, unsigned — needs "Open Anyway"), Windows MSI preview (unsigned), Linux AppImage preview (X11/Wayland). No Developer ID signing/notarization yet (on roadmap).
- Architecture: native SwiftUI app + Python brain; continuous change-gated screen stream, partial voice transcripts, planner writes one command per line executed as it streams; fast **decision model** for bounded judgments (OpenAI Decisions, structured any provider, TypeSafe/jev, Nemotron local, offline local heuristics).
- Features: modes **Dry-run / Background / Drive / Guide**; **Private mode** (one app only, rest black, excludes password fields, `--exclude-app`); safety gate with confirmations before send/delete/pay/credentials/quit/close; Esc×2 stops; user input pauses in Drive; Background keeps pointer free; instant commands without model; local STT (Parakeet/Canary/Whisper ONNX) and local TTS; any model (OpenAI, Anthropic, Gemini, OpenRouter, DeepSeek, Ollama/LM Studio/vLLM/OpenAI-compatible, ChatGPT plan via Codex CLI); realtime (OpenAI Realtime, Gemini Live/Computer Use); **MCP server** (stdio + localhost HTTP with bearer token); brain WebSocket server; six-clock logs/replay/bench; extensive docs/tests/CI; onboarding with Demo/dry-run.
- Limitations: Linux/Windows **preview** — README explicitly says "still need more testing on real machines, expect rough edges"; Wayland portals not runtime-validated in prior review; huge scope and PR backlog (1.5k PRs; maintainer manually ports outside PRs); heavy stack (Swift + Python + optional ONNX models); no Omarchy/Quickshell/Hyprland/Hex integration; no theme-aware native HUD; no Omarchy credential reuse; no Omarchy plugin packaging.

### What this means for Omarchy Dive
- Freefall wins on **scale, features, safety design, docs, community, cross-platform distribution**.
- Omarchy Dive wins on **Omarchy integration and verified "works today" status** for this machine; Freefall's Linux support is explicitly preview-grade and not Omarchy-aware.

---

## 5. Feature comparison

| Dimension | Omarchy Dive | OpenAI Skydive | Claude quick write | Freefall |
|---|---|---|---|---|
| Open source / license | **Yes (MIT)**, currently private repo | No | No | **Yes (MIT)**, public 29.4k★ |
| Platform | **Omarchy 4.6+/Hyprland/Wayland only** (verified) | macOS 26+ | macOS/Win/Linux **X11** (no Wayland) | macOS (Apple silicon) + Win/Linux **preview** |
| Works on Omarchy today | **Yes (live-verified)** | No | No (Wayland unsupported) | Unverified preview |
| Voice input | Hex dictation + `parec` VAD auto-stop after 1.4 s silence | Raw audio tokens, start while speaking | Hold-to-talk dictation + rewrite | Partial transcripts, local STT options |
| Screen perception | `grim` screenshot per step (full monitor or focused window) | **Continuous video stream** (changed regions) | None (may read window text with permission) | **Continuous change-gated stream** |
| Computer control | Hyprland + `ydotool` + `wl-clipboard` | Native cursor/keyboard (Swift/Metal) | Types text only at cursor | macOS native; Linux portals (preview) |
| Mid-task interruption | Stop (Super+Alt+X / HUD / CLI); no speech interrupt | User input/voice immediately preempts & drops queued actions | Esc cancels | Esc×2; input pauses (Drive); Live voice can interrupt |
| Speed model | Stepwise LLM round-trips, screenshot each step | 17–26× perceive-to-click, ~5× OSWorld task | N/A | Streaming commands + fast decision model; measured latencies |
| Providers | **15 presets + OpenAI-compatible + native Anthropic**; keyring/env/agents/OpenCode discovery | OpenAI only | Claude only | **Any major provider + local + realtime** |
| HUD | **Omarchy shell panel plugin**, theme accent, animated sheen, i18n, lock-screen stop | Native overlay UI + annotations/drawings | None (inline) | Native companion overlay |
| Annotations | Yes (circle/arrow/text) | Yes (ink/text/animation) | No | Guide mode (point/circle/arrow/highlight) |
| Safety default | **Full access, no gate** (opt-in keyword + approval) | Review pauses + synchronous 2-tier monitors | Restricted contexts (no terminals/passwords), scoped data | **Safety gate + confirmations on by default**; private mode; dry-run |
| Privacy | Local Hex; screenshots in memory/temp; choose local model | Whole desktop streamed; no blackout; retention exception | Audio not stored; text list/retention; no screen | Consent screen; private one-app mode; no telemetry; keys in Keychain |
| MCP | **Yes (stdio, 9 tools)** | No API | No | Yes (stdio + localhost HTTP) |
| Memory / preferences | No persistent memory | Memory + custom instructions | Saved list/settings | App notes, tasks, custom instructions |
| Packaging | Installer script, systemd, plugin, dock pin; **no release/AUR yet** | Built into paid ChatGPT app | Built into Claude Desktop | DMG/MSI/AppImage + installer + Homebrew pending |
| Tests / CI | 117 offline tests (20 files), GitHub Actions unit CI | Vendor-tested | Vendor-tested | ~2.4k+ tests, multi-OS CI, CodeQL, audits |
| Community / distribution | Private, solo | Massive | Massive | 29.4k★, sponsor, active |

---

## 6. Positives of Omarchy Dive

1. **Only true Omarchy-native solution** — runs as an Omarchy shell `panel` plugin inside `omarchy-shell` (OverlayWindow, `Commons.Color` theme tokens, `Commons.Translations`, `ShellIpc`), no second Quickshell process. HUD is a wordmark-grid pixel D with five accent shade bands + animated diagonal sheen; theme-following icon template via `{{ icon_main }}`/`{{ icon_main_end }}`; dock pin and `.desktop` entry.
2. **Live-verified end-to-end on target hardware** — real click, real Gmail send confirmed, voice silence auto-stop, live Stop (~130 ms abort), live HUD screenshots, installer migration, provider test, lock-screen probe; 117 tests across 20 files including sandboxed installer test (and tests pass right now).
3. **Works on Wayland/Hyprland** — exactly where Claude quick write and Skydive/Freefall macOS don't (or aren't validated). Handles fractional scaling (1920×1080 @1.25), Spanish/Arabic keyboard layout via clipboard-paste typing (restores clipboard, terminal-aware Ctrl+Shift+V), focused-window private capture.
4. **Provider freedom + credential reuse** — 15 presets (OpenCode Go default, OpenAI, Anthropic native Messages, Google, OpenRouter, DeepSeek, Fireworks, MiniMax, Synthetic, Z.ai, Mistral, xAI, Groq, Ollama, openai-compatible); credentials discovered from env / Omarchy Voice keyring / Omarchy agent files / OpenCode auth; `provider list/use/test`; live config reload without daemon restart.
5. **Voice UX that fits Omarchy** — Hex dictation (Omarchy's default backend) + adaptive-noise `parec` RMS VAD: speak, pause 1.4 s, it transcribes and launches; leading silence never false-triggers; no paste step.
6. **Privacy-respecting core** — Hex runs locally; screenshots never written to history (temp file deleted immediately); only transcript + needed screenshots go to chosen provider; local Ollama path possible; credentials never logged; optional focused-window capture.
7. **Zero npm runtime deps, small maintainable codebase** — Bun/TypeScript (~7.2k LOC total incl. tests), hand-rolled HTTP/JSON-RPC/config validation; MIT; no Electron/Python/venv/ONNX bloat.
8. **MCP server** — 9 tools (`screenshot`, `click`, `move_mouse`, `type_text`, `press_key`, `scroll`, `drag`, `open_app`, `wait`) so OpenCode/Claude Code/Codex can drive the desktop through Dive.
9. **Pragmatic defaults + control** — full access works without confirmation friction (30-step cap, emergency Stop everywhere), with an opt-in safety gate (`requireConfirmation`, keyword detection FR/ES/EN, `request_approval`, HUD Allow/Deny) and no shell tool.
10. **Cost/practicality** — uses existing subscriptions/keys (OpenCode Go default), no per-hour vendor markup, no quota pooling; resident daemon + simple state machine.

## 7. Negatives / weaknesses / risks

### Architecture & performance
- **Stepwise screenshot loop**, not streaming: `grim` → full chat completion (with tools) → execute → new screenshot; every step pays a full round-trip and the model is blind between frames (no loading/time awareness, no start-while-talking). This is the central gap vs Skydive (17–26× perceive-to-click, continuous video/audio) and Freefall (change-gated stream + streamed command lines + decision model).
- **No mid-task voice interruption**: while `working`, the mic isn't monitored; only Stop/abort (or new `ask`) cancels. No transcript partials; user must finish speaking + 1.4 s pause before anything happens.
- **No memory / custom instructions / per-app notes** persisted across tasks.
- **Reliability depth**: tool failures return error strings without retry/backoff; only tested single-monitor; drag/scroll are unit-tested only; 30-step hard cap; no benchmark of success rate/latency; no self-verification heuristics beyond next screenshot.

### Safety & privacy
- **Full access by default, no Allow/Deny**: prompt injection from on-screen content can cause unintended clicks/typing/emails; `open_app` launches arbitrary executables; no sandbox, no per-app blackout/exclusion list, no password-field detection, no review pacing. Default capture is the whole focused monitor (focused-window mode exists but isn't default).
- Screenshots/transcript go to a cloud provider by default (OpenCode Go) — user must opt into Ollama/local to keep data local; no on-screen warning/consent equivalent to Freefall/Skydive.

### Voice & UX
- **Hex-only** transcription (Superwhisper/Voxtype unsupported by design); mic thresholds tuned on one local USB mic; fixed 1.4 s silence; no streaming STT; no dictation/cleanup/selection-rewrite mode (the exact gap Claude quick write addresses; Hex itself already provides raw dictation but not "clean up / draft / edit selection").
- **English-only HUD** (`plugin/i18n/en.json`; Omarchy's other 49 locales fall back); no spoken replies/TTS; no Guide/dry-run mode; no task history or queue; no "ask about screen" mode without acting.

### Delivery, reach & maintenance
- **Repo still private**, `main` not pushed, no tag/release, no AUR/`omarchy-pkgs` recipe, not accepted upstream (`rh0kzy.dive` third-party id; `omarchy dive` command doesn't exist yet).
- **Solo project**, 20 offline test files only (no live integration CI), no public demo/benchmarks; no community/contributors; dependency on Omarchy 4.6+ internals/Hex/`ydotool`/uinput permissions.
- **Single-platform by design** (tiny TAM); no Windows/macOS/other distro path; requires Bun 1.4.4+ and Arch tooling.

---

## 8. Is it the best for Omarchy?

**Yes — today, for Omarchy, it is the best option available**, because:
- Skydive does not run on Linux (macOS 26+ only, paid, closed).
- Claude quick write does not support Wayland (X11 only) and is not computer-use anyway.
- Freefall's Linux support is explicitly preview-grade, has no Omarchy/Hyprland/Quickshell/Hex integration, and its Wayland paths aren't runtime-validated.
- Omarchy Dive is the only one built on Omarchy 4.6's actual systems and proven live on this machine with its own provider and theme-aware HUD.

**But "best" is conditional, not dominant:** as a product overall it lags Freefall on breadth/maturity/community and Skydive on real-time architecture/safety research. If Omarchy users need fast, reliable computer-use with strong safety, Dive must close the gaps below.

### Priority roadmap to become (and stay) best
**P0 — quick wins**
1. Go public: push `main`, tag release, add AUR/`omarchy-pkgs` recipe + `omarchy plugin add` flow, fix README/CI badges.
2. Add **Quick-write mode** on Omarchy: plain dictation + "draft/edit selection" via Hex and providers without screenshots; optional handoff "run as Dive task". This makes Dive the Wayland answer to Claude quick write.
3. Safer defaults: per-app exclusion/blackout + password-field guard; confirmation on sensitive actions by default with opt-out; card/consent first run.
4. Translate HUD to Omarchy locales (fr/ar/es at least); validate multi-monitor.

**P1 — architecture**
5. Move closer to streaming: shorter capture/encode cycle, parallel/prefetched capture, change detection, lower `reasoningEffort`/image quality profiles, and **mid-task voice interrupt** (keep `parec` listening while working, VAD to interrupt/redirect).
6. Fast decision model for bounded checks (is step done? risky?) and streamed action parsing — or at minimum an action-level safety classifier instead of keyword-only.
7. Memory/preferences (`memory.md`-style) + per-app notes/custom instructions (Skydive/Freefall parity).
8. Benchmarks + live integration tests in CI (eventually); publish latency/success numbers.

**P2 — ecosystem**
9. Guide/ask-about-screen modes, TTS replies, task history, alternative voice backend (Omarchy Voice / local STT).
10. Leverage `omarchy agent computer` accessibility tree when available (more precise than pixel guessing) as an optional actuator; keep MCP/extend tools.
11. Upstream pitch when ready (`omarchy.dive`), or stay the leading third-party plugin.

---

## 9. Sources
- Claude quick write blog (Dec 17, 2026): https://claude.com/blog/talk-instead-of-type (published as "Talk instead of type with Claude in more apps and languages")
- Claude Help Center — Use quick write in Claude Desktop: https://support.claude.com/en/articles/18981055
- OpenAI Skydive: https://openai.com/index/meet-skydive/ · docs https://learn.chatgpt.com/docs/features/skydive · system card appendix https://deploymentsafety.openai.com/gpt-6-1-terra/skydive
- X threads: OpenAI https://x.com/OpenAI/status/2132557293476823050 · Claude https://x.com/claudeai/status/2133624240683589660 · Walid https://x.com/WalidBou07/status/2132636600739778992
- Freefall repo: https://github.com/walidboulanouar/freefall (README consulted Dec 18, 2026)
- Internal: `docs/skydive-report.md`, `docs/omarchy-guide.md`, `docs/e2e.md`, `src/*.ts`, `plugin/Dive.qml`
