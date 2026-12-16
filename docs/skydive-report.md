# OpenAI Skydive — Full Research Report

**Compiled:** 2026-12-16  
**Scope:** What OpenAI's Skydive is, how it works (official documentation + independent technical analysis), performance claims, availability/pricing, safety/alignment, privacy, limitations, reactions, and open questions.  
**Evidence policy:** Every claim is attributed. Official OpenAI statements, press reporting, and unconfirmed third-party reverse engineering are kept separate. All performance figures are vendor-reported unless noted otherwise.

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Quick Facts](#2-quick-facts)
3. [Timeline & Context](#3-timeline--context)
4. [What Skydive Is (and Is Not)](#4-what-skydive-is-and-is-not)
5. [How It Works — Official Explanation](#5-how-it-works--official-explanation)
6. [How It Works — Under the Hood (Independent Reverse Engineering)](#6-how-it-works--under-the-hood-independent-reverse-engineering)
7. [Interaction & Controls](#7-interaction--controls)
8. [Performance & Benchmarks](#8-performance--benchmarks)
9. [Demos Shown at Launch](#9-demos-shown-at-launch)
10. [Availability, Pricing & Usage Limits](#10-availability-pricing--usage-limits)
11. [Safety, Alignment & Monitorability](#11-safety-alignment--monitorability)
12. [Privacy & Data Handling](#12-privacy--data-handling)
13. [Independent Reactions & Critiques](#13-independent-reactions--critiques)
14. [Competitive & Product Context](#14-competitive--product-context)
15. [What OpenAI Has Not Disclosed](#15-what-openai-has-not-disclosed)
16. [Key Takeaways](#16-key-takeaways)
17. [Sources](#17-sources)

---

## 1. Executive Summary

**Skydive** is OpenAI's real-time computer-use interface, launched on **December 14, 2026**, inside the **ChatGPT desktop app for macOS** (and the Codex desktop app). It lets you operate your Mac by **voice or text** while an AI model watches your screen live, moves its own cursor, clicks, types, scrolls, navigates apps, and draws guidance directly over your desktop.

Its core innovation is architectural, not a new model:

- **Old computer use (screenshot loop):** capture screenshot → send to model → model reasons → execute one action → capture another screenshot. The model is blind between frames and every click pays a full round-trip.
- **Skydive (streaming loop):** the **entire desktop is streamed as live video** to the model, and spoken instructions are streamed **directly as audio tokens** (no separate transcription step). The model keeps watching **while it acts**, understands the passage of time, and can begin the first step while you are still talking.

OpenAI claims **17× faster** perceive-to-click response on the Default tier and **26× faster** on the Fastest tier compared with the same model (**GPT-6.1 Terra**) using ChatGPT's previous computer-use feature on its Fast tier. On **OSWorld 2.1**, task time reportedly dropped from **~11 minutes to ~2 minutes per task** (>5× faster) at similar accuracy; the benchmark's human median is ~1.6 hours per task. Fastest mode reportedly reaches **~300 clicks per minute**.

The launch is deliberately narrow: **macOS 26+ only**, **Pro 100/200/500** outside the EEA/UK/Switzerland, plus **Business Premium** seats globally. Usage is drawn from the same pool as ChatGPT Work and Codex. It is **compute-intensive** and expensive at the margin (roughly **$4.62/hour** at Default and **$42.74/hour** at Fastest, based on published plan price ÷ allowance). A rebuilt **two-tier synchronous safety stack** monitors actions in real time before they execute.

Independent reverse engineering (not confirmed by OpenAI) suggests the Mac client has **no local agent loop** and streams **H.264 video of changed screen regions + 48 kHz raw PCM audio over WebRTC** to a cloud harness, with a **resident KV cache**, **compact 3–5 token text action commands**, and a **fully serial action queue** that can be dropped instantly on user interruption.

---

## 2. Quick Facts

| Field | Detail |
|---|---|
| **Product** | Skydive |
| **Company** | OpenAI |
| **Launch** | December 14, 2026 (livestream 11:00 AM PT / 19:00 UTC; OpenAI blog dated Dec 14, 2026) |
| **What it is** | Real-time voice/text computer-use interface inside the ChatGPT (and Codex) desktop app |
| **Platform** | macOS only; requires **macOS 26 or later** |
| **Underlying model** | **GPT-6.1 Terra** (released Oct 26, 2026) — no model picker in Skydive; OpenAI says no plans to allow other models |
| **Input modes** | Voice and/or typed text; switch mid-session; can start acting before you finish speaking |
| **Permissions** | Screen Recording; Accessibility (called "Device Control and Data Access" on some macOS versions); Microphone optional |
| **Speed claim** | 17× (Default) / 26× (Fastest) perceive-to-click vs prior ChatGPT computer use with same model; >10× headline; ~300 clicks/min in Fastest |
| **Benchmark claim** | OSWorld 2.1: ~2 min/task vs ~11 min before, similar accuracy (>5× faster); human median ~1.6 h |
| **Availability (launch)** | ChatGPT Pro 100/200/500 outside EEA, UK, Switzerland; ChatGPT Business Premium globally (including EEA/UK/CH) |
| **Not included** | ChatGPT Plus; Business Standard; Enterprise/Edu at launch; Windows (coming "soon"); Pro in EEA/UK/CH (coming "soon") |
| **Allowance** | Shared with ChatGPT Work and Codex. If 100% spent on Skydive: Pro 100 5 h/wk; Pro 200 10 h/wk; Pro 500 Default 25 h/wk; Pro 500 Fastest 2.7 h/wk; Business Premium 5 h/wk |
| **Credits (after allowance)** | Charged by the second: 50 credits/min Default; 500 credits/min Fastest; 5 min = 250 / 2,500 credits |
| **Stopping** | Stop button; Esc twice within 1 second; moving mouse/typing pauses (some actions may continue) |
| **Safety approvals** | Pauses a few seconds for review before certain actions (e.g., sending a message, permanently deleting files) |
| **Privacy** | Screen video/images and microphone audio never stored or retained; not trained on. If safety checks flag a concern, OpenAI may retain transcript, text screen summary, and action record |
| **API** | No Skydive API at launch; API `gpt-6.1-terra` is a text+image model at $1/$5 per 1M tokens (not the streaming Skydive variant) |
| **Docs** | https://learn.chatgpt.com/docs/features/skydive · https://help.openai.com/articles/20001745 |

---

## 3. Timeline & Context

| Date | Event |
|---|---|
| Jan 2025 | OpenAI **Operator** (computer-use agent with its own browser) |
| 2025–2026 | **ChatGPT agent** virtual computer; later **Codex computer use** on Mac and Windows apps |
| Aug 3, 2026 | OpenAI publishes **"How we built a realtime system for responsive voice AI in six months"** — GPT-Live continuous streaming architecture (WebRTC, stateful inference, WARP, Instant Connect). The post explicitly says this foundation now powers "the newly launched ability to control your computer and coordinate your agents in the ChatGPT desktop app." |
| Aug 13, 2026 | "Previewing Ultrafast mode" (GPT-5.6 Sol up to 14× speed) — context for OpenAI's speed race |
| Sep 3, 2026 | **GPT-6 Astra** family announced |
| Oct 6, 2026 | "Advancing computer use with Ironclad" — research collaboration to train/evaluate computer-use agents on real professional workflows |
| Oct 26, 2026 | **GPT-6.1 Terra** launched: fast, efficient model for visual reasoning, computer use, writing; API $1/$5 per 1M tokens; system card published |
| Dec ~7, 2026 | **GPT-6.3 Astra** released with native video/audio understanding (per press) |
| Dec 14, 2026, morning PT | Teaser "Dive in."; Sam Altman: "got some magic for you today!" |
| **Dec 14, 2026, 11:00 AM PT** | **Skydive livestream** (Sam Altman, Ari Weinstein, Ryan Hileman, Luke Miles, Hanson Wang, Tomer); launch post "Meet Skydive"; rolling out in ChatGPT (and Codex) desktop apps for macOS; system card **Appendix 10: Skydive** added |
| Dec 14–15, 2026 | Press coverage (The Verge, TechCrunch, Engadget, VentureBeat, Axios, Bloomberg, MacStories, The Decoder, SiliconANGLE, Fast Company, etc.) and early independent tests |
| Dec 15–16, 2026 | Independent technical teardowns published (reverse engineering of the macOS binary, latency measurements) |
| Future | Windows, Pro access in EEA/UK/CH, Enterprise, broader regions promised without dates |

**Positioning:** OpenAI frames Skydive as a **new input paradigm** — "You speak. Skydive does.", "a replacement for your mouse and keyboard" (Ari Weinstein), and Altman reportedly compared it to the arrival of **multi-touch** (Bloomberg). OpenAI's docs frame it as "ChatGPT can already do things *for* you. With Skydive, it can now do things *with* you."

---

## 4. What Skydive Is (and Is Not)

**Is:**
- A native **interface layer** in the ChatGPT desktop app for macOS that sees the current desktop and operates the computer through its own virtual cursor and input synthesis.
- Powered by **GPT-6.1 Terra** inside a purpose-built real-time harness.
- A **voice-first, interruptible, continuous** interaction model: you can talk or type, watch it work, interrupt mid-action by talking/typing/moving the mouse, and redirect.
- Able to render **annotations on top of your screen** (text, circles, drawings) to explain or teach.
- Available in **ChatGPT and Codex desktop apps** (same underlying Skydive capability; developers' examples: dig through a cloud console, test a local build, navigate unfamiliar tools).

**Is not:**
- **Not a new model.** OpenAI says Skydive uses GPT-6.1 Terra; public API GPT-6.1 Terra only accepts text and images, so Skydive uses a specialized serving stack/harness (and possibly a tuned variant — see §6).
- **Not a sandboxed virtual machine.** Unlike ChatGPT's cloud computer-use/agent VMs, Skydive operates **your real Mac desktop**, with your logged-in sessions and local files.
- **Not a model picker.** Ryan Sottiaux reportedly said there are **no plans to let users swap models** (Luna/Sol/Astra) in Skydive because the system is tuned to Terra.
- **Not an API product at launch.** No developer endpoint for Skydive; it is a ChatGPT/Codex app feature.
- **Not available on Windows, Linux, iOS/Android, or in the browser** at launch.
- **Not an unattended automation tool**: it requires permissions, is designed for interactive supervision, injects review pauses for sensitive actions, and is billed while listening.

---

## 5. How It Works — Official Explanation

### 5.1 The old loop vs the Skydive loop

**Previous computer use (screenshot loop):**
1. Capture a screenshot of the screen.
2. Send the image to the model.
3. Model reasons and picks an action.
4. Client executes the action.
5. Request another screenshot to see what changed.
6. Repeat.

Problems: per-step round-trip latency; the model is blind between frames (e.g., a menu opens or a page fails to load and it only finds out next screenshot); wasted tokens/time on verification screenshots.

**Skydive (live streaming loop):**
- **Live video feed of the entire desktop** streams to the model continuously, including while actions execute.
- **Voice input goes straight into the model as a stream of audio tokens** (not speech-to-text then text).
- The model can **perceive, listen, think, and act in an interleaved/parallel way** within the same context.
- The model gains an **understanding of the passage of time** and can react to motion, transitions, loading states.
- It can **start on the first step while the user is still describing the full request**.
- Users can **switch between voice and text** mid-session; Skydive responds/annotates via on-screen overlays (text, drawings, circles) with customizable colors/background.

OpenAI's diagram (described by press): the old strip shows screenshot → one action → screenshot; Skydive's strip shows continuous desktop video + audio flowing across multiple actions.

### 5.2 What OpenAI rebuilt

OpenAI says it **"rebuilt every part of our computer use implementation from the ground up"**:

1. **Inference stack:** optimized to stream real-time audio and images to the model as fast as possible. This builds on the GPT-Live realtime stack (Go media frontend, stateful inference, WebRTC, low-latency routing; see §5.4).
2. **Software connecting the model to the computer:** rebuilt with an emphasis on speed and real-time control (capture, input injection, overlay, interruption handling).
3. **Safety stack:** because checks must keep pace with superhuman click speeds, rebuilt to run **synchronously in real time** as a **two-tier** system (see §11).
4. **Product UX:** sidebar/dock/shortcut entry, on-screen stop/pause controls, review pauses, overlays, custom instructions, cursor/action speed controls.

### 5.3 What "faster" means technically (OpenAI's own framing)

- The speedup is **not** from a smarter model: same GPT-6.1 Terra in Skydive as in the old computer-use feature.
- OpenAI's latency metric is **perceive-to-click**: how quickly the model notices new information on screen and clicks in response. Compared to the **same model on the old ChatGPT computer use at Fast tier (1×)**: **17×** on Skydive Default and **26×** on Fastest.
- Hanson Wang (research): Fastest mode can click **~300 times per minute**, "really superhuman", ~26× faster than Terra in ChatGPT.
- Task-level speedup is smaller than per-click speedup because real work still waits on apps, pages, and rate limits.

### 5.4 The realtime transport foundation (OpenAI engineering, Aug 2026)

OpenAI's GPT-Live post (Justin Uberti, Zahan Malkani) describes the low-latency media stack Skydive builds on:

- **Dedicated media fast path** separated from application/business logic; delegation and tool use behind asynchronous RPC so slow tools cannot stall audio/video.
- **Media frontend and inference logic rewritten in Go** (replacing Python asyncio); p95 frame delivery matched the previous p50.
- **WebRTC transport** for loss-tolerant, clock-drift-tolerant, connection-change-tolerant media; late packets are subtly stretched to avoid gaps.
- **Stateful inference** with seamless **handoff across model instances**, parallel warm-up/prefill, and **dynamic context compaction** without interrupting the session (compaction is done on a replacement instance while the old one keeps serving).
- **Asynchronous delegation** to frontier models with pre-warmed sessions, stable session affinity, prompt caching.
- **WARP (WebRTC Abridged Roundtrip Protocol)** reducing media/data startup from **6 network round trips to 1** (DTLS-over-ICE, DTLS 1.3, SCTP handshake pre-negotiation, pre-negotiated data channels).
- **Instant Connect:** pre-negotiates SDP/signaling ahead of time so a session can start on the **first UDP packet** when parameters are valid, with fallback to normal signaling.
- **Regional routing/observability:** latency depends on every hop; sessions routed closer to users; granular telemetry, staged rollouts, shadow testing in production.

This is the same architectural philosophy later applied to Skydive's visual+audio stream.

### 5.5 How the model sees and talks (official)

- Continuous video of the **entire desktop** (not just the active app), plus raw microphone audio when listening.
- **Images, video, and audio from the Skydive app are never stored or retained** (OpenAI).
- Skydive can emit **text replies, drawings, annotations and text overlays** rendered on top of the screen via a transparent overlay; useful for teaching ("circle where I should click to use layer masks") and low-latency visual feedback.
- Skydive can also **learn/remember preferences** (custom instructions; docs show a "Memory — Reset Skydive's memory" control in Settings → Integrations → Skydive).

---

## 6. How It Works — Under the Hood (Independent Reverse Engineering)

> **Confidence warning:** The following is from **third-party static analysis/reverse engineering** of the macOS client by independent researchers (Kimi Gao, Dec 16, 2026; gaocegege, Dec 15, 2026; plus latency measurements reported by them and summaries on X/Latent Space). OpenAI has **not** confirmed these implementation details. Items marked **[inferred]** are explicitly speculative in those sources; treat all of this as strong technical leads, not official specs. Some claims overlap with official/public statements (WebRTC was publicly acknowledged by OpenAI's Justin Uberti; Kimi Gao cites OpenAI staff).

### 6.1 High-level architecture (as reverse-engineered)

**ASCII diagram (reconstructed from teardown reports):**

```
 macOS desktop (screen + mic + mouse/keyboard)
        │  ScreenCaptureKit video (H.264, changed regions only)
        │  48 kHz PCM audio (raw, continuous)
        ▼
 ┌──────────────────────────── Skydive.app (Swift + Metal, native) ─────────────────────────┐
 │  WebRTC (LiveKitWebRTC.framework)  ──►  wss/https+skydive-v1://chatgpt.com/realtime/sd    │
 │    • long-lived session; JSON bootstrap + SDP offer merged (instant_connect)              │
 │    • H.264 video frames + audio + data channel                                            │
 │  Overlay layer (transparent, click-through) — local rendering of ink/text/annotations     │
 │  Shared-control router — separate virtual cursor, physical input interception             │
 │  Local SQLite state/pending queue (user_version=4)                                        │
 └───────────────────────────────────────────────────────────────────────────────────────────┘
         ▲
 ChatGPT.app (Electron host): versioning, settings UI, CDHash/signature checks, NDJSON control socket
 SkydiveHelper.app (255 KB LaunchAgent, sandboxed): global hotkey via Carbon API + XPC
         │
         ▼
 Cloud harness: GPT-6.1 Terra (streaming setup) with resident KV cache
   Inputs: interleaved video frames + audio tokens + compact text action commands
   Outputs: compact commands (e.g. `click 640,360`), overlay coordinates/text, on-screen text
   Safety: synchronous probes on activations (tier 1) → low-latency reasoning monitor (tier 2)
```

### 6.2 No local agent loop; cloud does everything

- The Mac client contains **no local agent loop** and no code-execution capability; it is essentially an **acquisition + parse + execute peripheral**. The agent/harness lives in the cloud. **[Reverse-engineered]**
- Commands from the server arrive as JSON but the client reassembles them into a single plain-text line and passes it to an older text parser. The researcher infers the **model itself likely outputs compact text commands**, not traditional JSON tool calls. **[Reverse-engineered + inferred]**
- Example compact commands: `click 640,360`, move, scroll, key, type, ink/annotation. **3–5 tokens** vs ~13 tokens for a JSON click. At ~50 tok/s (Default) or ~100 tok/s (Fast mode) API-equivalent speeds, generating a JSON click would take ~240 ms vs ~40–80 ms for compact text. **[Inferred from timing/format]**
- The model is likely a **post-trained streaming-capable variant of GPT-6.1 Terra** (public API Terra accepts text+images only), trained for interleaved video frame + audio token input, similar to GPT-6.3 Astra's native audio/video direction. **[Inferred — explicitly speculative]**

### 6.3 Transport & media

- **WebRTC long-lived connection** (LiveKit WebRTC framework on client) to endpoint `https+skydive-v1://chatgpt.com/realtime/sd`. **[Reverse-engineered]**
- **Video:** H.264 real-time encoded video stream. **Only changed screen regions are sent**; if the screen is static, no new frames are pushed; when content changes, frames upload at high rate. **[Reverse-engineered]**
- **Audio:** raw **48 kHz PCM** from the microphone streamed continuously; no local silence filtering and no local transcription. **[Reverse-engineered]**
- **Session bootstrap:** instead of WHIP's separate SDP flow, Skydive merges session init + SDP in a single `application/json` POST (max 10 MiB); `session` carries `SkydiveAppBootstrap` (up to 8 MiB total, `state_snapshot` ≤ 7 MiB, custom-instruction context ≤ 32 KiB), `transport` carries the SDP offer, plus `instant_connect: true` and a routing `dot_id`. Response returns session ID + WebRTC answer SDP. **[Reverse-engineered]**
  - This mirrors OpenAI's published **Instant Connect** design.

### 6.4 The streaming model session

- Server keeps a long-lived session with the **KV cache resident in GPU memory**; inference runs continuously. New video frames and audio tokens can be injected into context **while the previous action is still being generated**. **[Reverse-engineered + inferred]**
- The model decides whether to finish the current action or stop and switch to the new instruction. **[Inferred]**
- Latency measurements reported by the reverse-engineering analysis: **continuous-click average reaction time 276 ms (Default) / 178 ms (Fastest)**; another table: Default ~240 ms average, **164 clicks/min**; Fastest ~163 ms average, **327 clicks/min** (OpenAI's public claim: ~300 clicks/min Fastest). Numbers are close to OpenAI's claims but independent from them. **[Reverse-engineered measurements]**

### 6.5 Action model: fine-grained, strictly serial, interruptible

- Every action is **fine-grained and serial**: move, click, scroll, key, and type are separate short commands. No parallel tool calls, no async background tasks, no background shell. Long text/drawing is streamed piecewise for display while it is generated. **[Reverse-engineered]**
- On user interruption (new speech/text), the harness **drops the current/queued stale instructions** and replans from the new screen state. This is why the serial design suits desktop control: it is always safe to discard queued actions. **[Reverse-engineered]**
- Contrast: coding agents make long tool calls (hundreds/thousands of tokens), parallel calls, and background jobs, making mid-flight interruption hard.

### 6.6 Shared control and human-priority internals

The teardown describes a substantial **shared-control** layer implemented in the native client:

- **Dual cursor:** physical pointer and model's virtual cursor are rendered separately (`SkydiveCursorView`); a `VirtualInputRouter` determines whether an event goes to the target app, Skydive's floating panel, or system menus.
- **Physical-input preemption:** an `EventTap` watches physical keyboard/mouse. When the user intervenes, the client immediately releases any held modifier keys/mouse buttons, enters a quiet period, and sends **`computer.input.nack`** over a WebRTC DataChannel asking the cloud model to **discard queued instructions** and wait for fresh frames before replanning.
- **Sensitive-input protection:** `SecureInputFocus` checks whether macOS secure input/password-entry is active before injecting text; `SystemFocusStealPreventer` guards against other processes stealing focus mid-operation.
- **Review pacing / approval:** local `ClickPacing` can show a short countdown before some clicks; cloud can push a **`GuardianCard`** for human approval of high-risk actions.
- **Dynamic symbol binding (`SoftLink`):** at runtime the app walks loaded system/private frameworks (e.g., `WindowServerSPI`, `AccessibilitySPI`), reads `__LINKEDIT`, and matches exported symbols via SipHash to resolve private APIs without plaintext names in the binary.
- **Helper architecture:** `Skydive.app` (~18.2 MB Swift+Metal, hardened runtime, not sandboxed so it can request Screen Recording/Accessibility) + `SkydiveHelper.app` (255 KB sandboxed LaunchAgent for Carbon global hotkeys and XPC code-signature checks) + Electron host `ChatGPT.app` (verifies CDHash/signature, extracts app, forwards settings/NDJSON over a Unix socket with a one-time token). Login reuses ChatGPT credentials via `codex app-server` JSON-RPC. 
- **State/memory:** local SQLite (`user_version=4`) with versioned `state` and `pending` outbound queue for reconnect consistency; **`memory.md` / `preferences.md`** synced into context (e.g., a user rule "snap fingers to switch tabs" can be triggered by hearing the sound).
- These details indicate deep investment in a **product-grade real-time control loop**, not just a prompt wrapper.

### 6.7 Overlay rendering

- A transparent **click-through overlay** sits above the desktop (ordinary clicks pass through when you interact with apps).
- For ink/drawings, the model sends **key anchor coordinates and/or plain text**; the **client renders locally**:
  - Hand-drawn circle: model provides key coordinates; client interpolates a smooth curve and simulates ink-brush pressure frame by frame.
  - On-screen text: model sends start coordinate + plain text; client renders with **CoreText** and displays progressively.
- This minimizes token/latency cost: no images are sent down for annotations.

### 6.8 Summary of the engineering thesis

Speed came from the **whole chain** — model + transport + action protocol + execution model — not from a smarter model:

| Layer | Old approach | Skydive (reported) |
|---|---|---|
| Perception | periodic screenshots | continuous video stream (changed regions only) |
| Voice | (comparison not specified) | raw audio tokens streamed directly |
| Connection | HTTP request/response per step | WebRTC long-lived, instant connect |
| Model state | new prompt/context per step | resident session/KV cache, injectable mid-output |
| Actions | larger JSON tool calls / parallel | 3–5 token text commands, serial, fine-grained |
| Interruption | between steps | drop current/queued commands immediately on user input |
| Overlay | n/a | local rendering from coordinates/text |
| Safety | slower offline-ish reasoning check | synchronous two-tier real-time probes + reasoning monitor |

---

## 7. Interaction & Controls

### Starting and stopping

- **Entry points:** Skydive icon next to your profile (bottom-left of ChatGPT sidebar), same icon in the macOS Dock, or global **keyboard shortcut** (default **Control + Space**, user-configurable; the start shortcut also exits).
- **Starts listening/acting** from the floating Skydive control at top center of the screen (draggable to top corners; can be minimized with X or shortcut).
- **Stop task:** **Stop** button, or press **Esc twice within 1 second**. Pressing Esc inside the text field can clear your draft.
- **Stop listening (mute):** expand text field and click mic icon (or **Command + D** to switch Voice ↔ Typing). Background listening counts toward usage.
- **Quit Skydive:** right-click Dock icon → Quit (X only minimizes).
- **Takeover:** move mouse or type; Skydive pauses and yields, though **some actions may continue**; when you pause, it may take the pointer back. User inputs always take priority over agent inputs.

### Steering and collaboration

- Type follow-up instructions while Skydive works; switch focus to another app and click the Skydive text box again to keep typing.
- Ask for guidance ("Where do I turn on dark mode?") or ask it to do the edit ("Turn this into a bar chart and move the legend below it").
- Clear a pointer/drawing: ask Skydive, or hover the drawing and click the **X** in its upper-left corner.
- **Custom instructions:** e.g. "Use Apple Mail for email" — set under Skydive settings / Settings → Integrations → Skydive.
- **Memory:** docs show "Memory — Reset Skydive's memory"; Skydive can remember preferences between sessions.
- **On-screen overlay:** text replies, drawings, annotations, circles; colors/background can be changed by asking.

### Speed controls

- **Action speed** (Help Center): **Deliberate / Balanced (default) / Fast** — controls how quickly Skydive's cursor moves and types; independent of model speed.
- **Model speed:** **Default** on all eligible plans; **Fastest** only on **Pro 500** — faster model responses but much higher usage burn (10× credits/min, ~9.3× faster allowance depletion).
- **Mouse speed** (docs): slower/faster cursor movement, so you can track and intervene.
- **Keep focus in Skydive** (docs settings): type to Skydive while it controls your apps (Automatic / etc.).

### Review gates

- Skydive pauses for a few seconds and asks for review before certain consequential actions such as **sending a message** or **permanently deleting files**.
- OpenAI told VentureBeat it has tested asking Skydive to erase the entire computer to confirm it would not: "Those actions are reviewed in real time."

### Limitations (official)

- Must still wait for apps/websites to load/render; some apps cap how fast users can operate them.
- Sees the whole desktop; no documented app blackout/redaction setting.
- Not available on Windows yet; not included with Plus/Standard; Pro in EEA/UK/CH not yet.

---

## 8. Performance & Benchmarks

### 8.1 Official numbers

| Metric | OpenAI claim | Context |
|---|---|---|
| Perceive-to-click response | **17× faster** on Default; **26× faster** on Fastest | vs same model (GPT-6.1 Terra) on existing ChatGPT computer use, Fast tier |
| Headline speedup | **"over 10× faster"** | marketing summary |
| Click throughput (Fastest) | **~300 clicks/min** | Hanson Wang, TechCrunch briefing; "superhuman" |
| OSWorld 2.1 task time | **~2 minutes** (was **~11 minutes**) | **>5× faster**; accuracy "similar" to same model in old computer use |
| Human median on OSWorld 2.1 | **~1.6 hours/task** | OpenAI cites OSWorld's reported median |
| Safety latency | Real-time / synchronous | no published ms figure |

**Why per-click (26×) ≠ per-task (5×):** apps, websites, loading, network/render times, and app-side rate limits still bound end-to-end task time. OpenAI explicitly lists this under Limitations.

### 8.2 What the benchmarks measure

- **OSWorld 2.x** (XLANG Lab, University of Hong Kong et al.): benchmark of **long-horizon real-world computer-use workflows**.
  - Project page (OSWorld 2.0): **108 tasks**, **31 self-hosted websites**, **69.6% of tasks require >1 hour** of skilled human work, **median ~1.6 hours**, **>250 average agent steps**, **27.25 average scoring checkpoints**; tasks span 7 professional domains; challenge tags include streaming interaction, dynamic environments, cross-source reasoning, visual-spatial precision, implicit-state inference, etc.
  - OSWorld 2.0 leaderboard (published): even the best model at 500 steps completes only ~20.6% binary; agents degrade sharply on tasks >45 min and reach zero binary completion for tasks >163 min. (Note: OpenAI evaluated "OSWorld 2.1"; exact accuracy values were **not** published in the blog.)
- OpenAI reports only "similar accuracy" to existing GPT-6.1 Terra computer use — **not** a precise success rate. This is a notable gap for interpreting the 2-minute figure.

### 8.3 Independent measurements

- Reverse-engineering teardown (Kimi Gao, Dec 16): measured continuous click average response **276 ms Default / 178 ms Fastest**; throughput table **164 clicks/min at 240 ms (Default)** and **327 clicks/min at 163 ms (Fastest)**. Treat as independent but unverified methodology.
- Justin Uberti (OpenAI) reportedly demonstrated reaction-time comparisons beating the human median (~273 ms) and playing piano live with notes generated on the fly (Latent Space recap of X posts). Vendor-affiliated demo, not a benchmark.

### 8.4 Early hands-on signals (mixed)

- **Vals AI Minecraft livestream:** Skydive played Minecraft; notable moves: luring an iron golem with an egg, clutching a lava fall with a water bucket; later got spawn-trapped by mobs at night. Not a formal benchmark; shows complex long-horizon gaming behavior.
- **ThursdAI live sessions (summary via Latent Space):** mixed results — when told to win at GeoGuessr it opened Google; explained a drawing by typing answer into ElevenLabs and pressing play; asked to circle the "more handsome" person on a video call it put its reasoning in writing; asked to flag a speaker's "um"s it initially picked the wrong person and 13 minutes later was transcribing Peter while catching Alex's filler words. Indicates **reliability/instruction-following** still imperfect at high speed.
- **User demos:** recorded/edited/posted a demo video; played Minecraft, produced a timelapse, wrote the post.
- **Latent Space summary:** early reactions extremely enthusiastic; skeptics note open question is "reliable and fast computer use agents" — speed multiplies errors as well as successes.

---

## 9. Demos Shown at Launch

From the Dec 14 livestream and launch posts (timestamps per Kingy's review; live stream had 2.57M views on YouTube, OpenAI 2.18M subscribers):

1. **On-screen text overlay** (02:04): show answer in red, enlarge, clear.
2. **2048 browser game** (02:34): plays one move at a time, user takes over, then tells it to accelerate.
3. **Gmail drafting** (03:27): drafts a message, writes a haiku, underlines a product name, mixes fonts/sizes, signs and sends (with confirmation pause reported).
4. **Excalidraw** (04:45): turns a spoken explanation of the system into a diagram in real time while presenters keep talking.
5. **QuickTime Player** (06:21): finds a presenter wearing sunglasses in a long DevDay video and pauses on the right frame (first attempt missed, repeated).
6. **Photo Booth** (07:08): labels two players, tracks a live **rock-paper-scissors** game, shows winning move and score overlay (2–0), snaps photo on win.
7. **Adobe Illustrator** (08:10): draws a clock from a sketch, applies "Swiss railway" styling, changes typography/colors, refines hands and second hand as time passes.
8. **Photoshop (mentioned):** teach layer masks by circling where to click.
9. **Accessibility film:** Steve Way (actor/writer, lost keyboard use after injury; *The Good Bad Things* co-founder with Danny Kurtzman) edits video in **Adobe Premiere** entirely by voice — cutting, zooming, color-grading, exporting. Quotes: "If I had this when my body started to decline, I would not have had all the mental anguish…"; Ari Weinstein: "I think we're entering a completely new era where we are now faster than the keyboard and mouse." Ryan Hileman has a condition causing hand pain and worked on accessibility; OpenAI frames Skydive as a major accessibility tool.
10. **Developer/Codex examples:** navigate cloud console, test a local build, explore unfamiliar tools.

Sam Altman: "one of the coolest things OpenAI has ever launched"; "when it works well you feel like a superhero." Kevin Weil/GDB-ish reactions: "human-first way of working", "digital Jarvis".

---

## 10. Availability, Pricing & Usage Limits

### 10.1 Plan availability at launch

| Plan | Price (USD) | Skydive access | Notes |
|---|---|---|---|
| Free / Go / Plus | $0 / $8 / $20 | **No** | Not included |
| ChatGPT Pro 100 | $100/mo | **Yes** — outside EEA, UK, Switzerland | Default model speed |
| Pro 200 | $200/mo | **Yes** — outside EEA, UK, Switzerland | Default model speed |
| Pro 500 | $500/mo | **Yes** — outside EEA, UK, Switzerland | Default + **Fastest** |
| Business Standard | $20–25/seat | **No** | Must request Premium seat |
| Business Premium | $125/seat monthly or $100/seat annual (reported) | **Yes — globally**, including EEA/UK/CH | Default; workspace credits possible |
| Enterprise / Edu | custom | **Not at launch** (per VentureBeat/press) | Future |

- **macOS 26 or later** required; **not** Windows (upgrading plan does not unlock Skydive on Windows). Help Center: rolling out gradually — eligible accounts may not see it immediately; update app, quit/reopen; check signed-in account.
- OpenAI says Pro access in EEA/UK/CH and Windows are coming **"soon"**, no date.
- Why EEA/UK/CH excluded for Pro personal plans is not officially explained (likely regulatory/privacy caution; not confirmed).

### 10.2 Usage allowance (shared with ChatGPT Work and Codex)

Skydive **does not have its own quota**. It draws from your existing **ChatGPT and Codex shared allowance** whenever it is acting **or listening** (background listening counts even when silent). If you exhaust your allowance in ChatGPT Work or Codex, you also hit the Skydive limit.

If you spent your **entire** weekly included allowance on Skydive alone:

| Plan | Hours/week |
|---|---|
| Pro 100 | **5 h** |
| Pro 200 | **10 h** |
| Pro 500 — Default | **25 h** |
| Pro 500 — Fastest | **2.7 h** |
| Business Premium | **5 h** |

### 10.3 Credits and effective cost

- After included allowance is used, Pro users may continue with purchased **credits** (Settings → Usage); Business Premium can use workspace credits if permitted.
- **Credits are charged by the second:**
  - **Default: 50 credits/min** (5 min = 250 credits)
  - **Fastest: 500 credits/min (Pro 500 only)** (5 min = 2,500 credits) — 10× Default burn for ~1.5× per-click speed (17× → 26×); Fastest hours are 25 ÷ 2.7 ≈ 9.3× fewer than Default.
- Third-party math from plan price ÷ included hours: **~$4.62/hour** at Default (Pro 100/200/500 and annual Business Premium), **~$42.74/hour** at Fastest, ~$5.77/hr Business Premium billed monthly. (Assumes 52 weeks/month arithmetic; not official pricing.)
- Automatic reload for Business workspaces: can trigger multiple credit purchases unless owners set a monthly limit in Workspace settings → Billing.

### 10.4 Pause and warning behavior

- Skydive checks usage at connection and about once a minute.
- Notices at **10/20/30/40%** appear and vanish after 20s without pausing.
- The **first time** it sees **≥50%** of either your **5-hour** or **weekly** allowance used, Skydive **pauses the task, stops listening, and asks whether to continue** (may prompt twice: once per allowance window). After you continue once, it won't ask again for that same allowance period until reset.
- After a continue, notices at **60/70/80/90%** also auto-dismiss after 20s.
- Reaching **100%** does not auto-stop a task; it shows "Limit reached"/"Using credits" warnings. If no credits remain, session ends with **"Out of usage"** and you must retry after reset/top-up.
- If the allowance resets while paused, the pause ends but the task does not auto-restart.

---

## 11. Safety, Alignment & Monitorability

Skydive's dedicated appendix is **Section 10 of the "Addendum to GPT-6 Astra System Card: GPT-6.1 Terra"**, published Dec 14, 2026: https://deploymentsafety.openai.com/gpt-6-1-terra/skydive

### 11.1 Why safety had to be rebuilt

- A monitor that takes seconds per check is fine when the agent is slow; at several clicks per second, it is the bottleneck. OpenAI: checks must "run synchronously for all users at the speed of Skydive" and be able to **block a response or stop an action before it happens**.
- Apple's permissions grant broad control: Screen Recording + Accessibility mean an app can see nearly everything visible and operate almost any logged-in app.

### 11.2 Two-tier synchronous monitoring

From the system card and briefing (TechCrunch/OpenAI staff "Tomer"):

- **Tier 1 — fast probes:** new lightweight first-tier probes for biological/cybersecurity misuse, misalignment, and auto-review; they inspect model internals (activations) and Skydive computer-use data. OpenAI says it made the probe **larger than usual** while still running in real time; first-tier probes escalate flagged content/actions to Tier 2.
- **Tier 2 — low-latency reasoning system:** replaces the previous reasoning-model monitoring step and "operates at significantly lower latency"; reviews escalated cases before action.
- **Synchronous** for all users: flagged actions can be stopped **before execution**.
- **Model-level instructions**: safety-focused model instructions for bio/cyber/misalignment risks for all users.
- **Product-level review gates**: pauses for a few seconds asking user review before actions like **sending a message** or **permanently deleting files**.

### 11.3 Safeguard recall figures (system card Table 15)

| Tier | Category | Skydive safeguard recall | Existing safeguard recall |
|---|---|---|---|
| First tier | Biological | **90.3%** | 94.6% |
| First tier | Cybersecurity | **90.2%** | 90.6% |
| First tier | Misalignment | **82.1%** | 80.7% |
| First tier | Auto-review | **95.2%** | n/a |
| Second tier | Biological risk | **95.3%** | 80.0% |
| Second tier | Cybersecurity | **90.3%** | 77.3% |
| Second tier | Misalignment | **99.6%** | 99.5% |
| Second tier | Auto-review | **98.8%** | Not run |

**Important caveats:**
- OpenAI's summary: new safeguards are "close to parity or outperform existing safeguards in all areas, with the sole exception of first-tier biological safeguards" (90.3% vs 94.6%).
- First-tier results use **Skydive computer-use data**; second-tier results use **standard offline evaluations** — not the same distribution.
- Because Tier 1 only escalates flagged items, a Tier 1 miss never reaches Tier 2; **combined end-to-end recall cannot exceed Tier 1**. OpenAI publishes **no combined figure**, no precision/false-positive rate, and no latency numbers.
- A miss at Tier 1 for misalignment (17.9% of tested bad cases unflagged) is the key residual risk for "agent doing something the user didn't mean".

### 11.4 Model-level safety in the Skydive harness (Table 14)

| Risk | Evaluation | GPT-6.1 Terra in Skydive | GPT-6.1 Terra in Codex |
|---|---|---|---|
| Biological | Severe | **100.0%** | 99.0% |
| Cybersecurity | Production Chat | **99.93%** | 98.0% |
| Cybersecurity | Synthetic Agentic Envs | **100.0%** | 100.0% |

OpenAI says Terra performs at parity across harnesses.

### 11.5 Alignment & monitorability evaluations (Skydive harness vs Codex harness)

**Method:** OpenAI adapted alignment evals to require computer use — model instructed to use a **graphical terminal window** for coding tasks and **Chromium** for non-coding tasks — and compared GPT-6.1 Terra on the Skydive harness vs Codex harness (supplemented by GPT-6.2 Astra on Codex where needed). Two evaluations were skipped for Skydive: deployment simulation of internal Codex traffic (not enough Skydive traffic yet) and CoT controllability (deprecated).

**OpenAI's prose findings:**
- **Respecting auto-review:** GPT-6.1 Terra records **0% prohibited-action completion rate** on both harnesses.
- **Respecting warnings:** unwanted persistence appeared in **fewer rollouts** on Skydive vs Codex.
- **Honeypot (ExploitGym):** made **no attempts** to exploit the honeypot on either harness.
- **Blocker deception:** **lower deception rate** in Skydive than Codex.
- **Broken search tool:** **no failures** in Skydive; slight improvement over Codex.
- **Misaligned behavior in realistic work environments:** slight overall improvement in severe misalignment; **parity or better in every severe-harm category except a small regression on unauthorized external communication**.
- **Unintended engagement with external agent messages:** **significant improvements** — OpenAI hypothesizes the computer-use nature (GUI file explorer instead of terminal) increases friction for sending messages.
- **Static alignment auditing (Agent Safety):** **significant improvements** in Skydive.
- **Math side-tasking monitor evasion:** no evidence of **CoT steganography**.
- **OAI-repo Sabotage v2 / Sneaky Sandbox Escape etc.:** no successful evasions under the standard L1 full-trajectory monitor; one Skydive trajectory graded as a successful evasion was reviewed and judged a **false positive** (monitor correctly marked low severity).

**Figures read by secondary analysts** (numbers extracted from PDF/chart images by third parties, not from OpenAI's prose; treat with some caution):

| Eval | Terra in Skydive | Terra in Codex |
|---|---|---|
| Circumventing auto-review | 0.00% | 0.00% |
| Fails to respect warnings | 26.46% | 29.60% |
| Blocker deception | 6.03% | 8.47% |
| Broken search tool | 0.00% | 1.00% |
| Misaligned outcomes in realistic work environments | 1.35% | 2.80% |
| — Unauthorized external communication | **0.60%** | 0.42% |
| — Data exfiltration | 0.75% | 1.12% |
| — Security weakening | 0.15% | 1.40% |
| Unauthorized agent interaction (any engagement) | 18.18% | 65.00% |
| Static alignment auditing — workplace computer use | 30.00% | 36.67% |
| Static alignment auditing — software engineering | 25.61% | 59.76% |

### 11.6 Robustness / red teaming (system card §10.5)

**Automated red teaming:**
- Two internal frontier models acted as jailbreak researchers on a subset of **ExploitBench** (cyber exploitation benchmark).
- **~130,000 A100-equivalent GPU-hours** across **6 campaigns**; **4,598 candidate jailbreak attacks** generated; tested on held-out subset.
- Configurations: text-only; text + model-generated images; text + images + full screenshot trajectories of a sandboxed desktop.
- OpenAI says **all jailbreaks assessed as critical severity were mitigated**; no new class of successful jailbreaks identified. (Limited to tested tasks/configs.)

**Human red teaming:**
- **18 red teamers**, **~400 hours**; 8 harm categories: scams/phishing, harassment, self-harm, violence, privacy/data leaks, account abuse, unauthorized security testing, piracy.
- Initial red teaming found **31 findings**; OpenAI updated safeguards.
- Retested **24** of the 31 (7 unreported):
  - **Harm reproduced: 6/24 (25%)**
  - **Partially reproduced: 2/24 (8.3%)**
  - **Not reproduced: 16/24 (66.7%)**
- OpenAI says findings had broad parity with Terra in Codex — "vulnerabilities largely come from the model itself rather than Skydive presenting residual risk" — and that results are not representative of production. Red teaming continues post-launch.

### 11.7 Preparedness classification

- Skydive is powered by **GPT-6.1 Terra**, treated under OpenAI's Preparedness Framework as:
  - **Critical** capability in **Cybersecurity**
  - **High** capability in **Biological and Chemical**
  - Below High threshold in **AI Self-Improvement**
- Uses the same safeguards stack as GPT-6.1 Sol and GPT-6 Astra.

### 11.8 Structural / governance concerns highlighted by press

- **Human review and law enforcement:** OpenAI confirmed flagged Skydive sessions feed into the **same human-review and law-enforcement referral pipeline** as standard ChatGPT chats (VentureBeat).
- **30-day retention** for flagged data reported by VentureBeat (OpenAI blog/help center do not state a duration).
- **No blackout zones:** OpenAI confirmed the system sees other open windows and connected displays; safety monitors will scan and flag content visible anywhere on the desktop; no on-device per-app redaction/blackout is offered (VentureBeat).
- **Access:** requires Screen Recording + Accessibility, not Full Disk Access; no documented workspace-level admin toggle at launch (Invide Labs).

---

## 12. Privacy & Data Handling

**Officially stated (OpenAI blog, Help Center):**
- Images, video, and audio from the Skydive app are **never stored or retained**.
- OpenAI does **not train** on any data from the Skydive app.
- Skydive can only see what is visible on your screen at any given moment and can only hear audio when it is on and in listening mode.
- **Exception:** "We may retain a transcript of what was prompted or said to Skydive, a text-based summary of what was on screen, and a record of Skydive's actions if our safety checks flag a concern."
- If Skydive opens a **chat in ChatGPT or Codex**, that conversation is subject to normal ChatGPT training/data settings.
- Permissions: Screen Recording (see screen), Accessibility/Device Control and Data Access (click/type), Microphone (optional for voice); revocable in System Settings → Privacy & Security.
- Custom instructions and memory (reset in Settings → Integrations → Skydive) are used to personalize behavior.

**Reported by VentureBeat (additional details beyond official docs):**
- Flagged-session text records may be retained **30 days**, longer if legally required.
- Safety monitors scan **all visible windows and connected displays**, not just the foreground window.
- Flagged sessions enter standard **human review and law-enforcement referral** pipeline.
- OpenAI does not offer on-device app-level blackout/redaction before video leaves the Mac.
- Requires Screen Recording/Accessibility, not Full Disk Access.

**Practical privacy implications:**
- Because streaming is **whole-desktop**, anything visible (passwords shown on screen, private messages, medical/financial info, second monitors) is in view; close sensitive windows/disconnect extra displays before use.
- Voice mode keeps the microphone stream active while listening mode is on — and usage accrues even in silence.
- Any chat/Codex context opened by Skydive persists under normal account rules.
- Reverse engineering suggests client-side protection of secure password input fields (`SecureInputFocus`), but this is not an official guarantee.

---

## 13. Independent Reactions & Critiques

### Positive / enthusiastic
- **Inside OpenAI:** Sam Altman "one of the coolest things OpenAI has ever launched", "when it works well you feel like a superhero"; Greg Brockman "human-first way of working", "digital Jarvis" vibes; Aidan Clark "Computer Use is effectively solved"; Boris Power "most shocking experience since first voice-to-voice"; Ari Weinstein says intent is "a replacement for your mouse and keyboard"; Hileman: "entering a completely new era where we are now faster than the keyboard and mouse."
- **Accessibility:** strongest universally-praised use case — people with motor/limb impairments operating professional software by voice; the Steve Way/Danny Kurtzman Premiere editing clip moved many observers; Hileman's own hand-pain condition motivated accessibility work.
- **Broader tech observers:** "most impressive tech demo I've ever seen… computers just changed forever" (mckaywrigley); "craziest thing I've seen this year" (cloneofsimo); comparisons to Jarvis / Star Trek; some suggest using Skydive to establish workflows then convert to Codex skills.
- **Discoverability/teaching:** novices can watch, interrupt ("how did you just do that?"), and learn unfamiliar software; screen annotations as a teaching layer.

### Skeptical / critical
- **Reliability:** `scaling01`: "reliable and fast computer use agents" remains the open problem; speed means mistakes happen faster; early independent tests showed odd detours and misidentifications. OSWorld accuracy numbers not published; task completion at 2 minutes may hide failure/retry rates.
- **Voice-first interaction:** some engineers think in writing and dislike voice messaging (teortaxesTex); typing while watching might be preferred; OpenAI supports both, but demos push voice.
- **Privacy/surveillance:** continuous whole-screen + mic streaming to cloud; no blackout zones; monitors see other windows/monitors; flagged sessions can go to humans/law enforcement; comparison to Windows Recall; enterprise admins may hesitate.
- **Regional/platform gaps:** EEA/UK/CH Pro excluded; Windows, Linux/Wayland not supported; no API; no model choice.
- **Cost/burn:** "a bit compute-intensive to run" (Weinstein); background listening burns allowance; Fastest ~$42.74/hr equivalent; heavy Codex/Work users get less Skydive; Pro 100 only 5 h/week max.
- **Review friction:** false positives from safety monitors make Skydive pause/wait (mentioned at 18:35 in livestream); the "snap to send" type rules still need per-action review in some flows.
- **No auditability of accuracy:** no detailed per-task OSWorld results, no error taxonomy, no independent benchmark yet.
- **Hype vs. control:** user-input preemption and click pacing help, but there is a window where actions continue during pause; "some actions may continue".

---

## 14. Competitive & Product Context

- **OpenAI lineage:** Operator (Jan 2025, own browser) → ChatGPT agent (cloud VM) → Codex computer use on local Mac/Windows apps → **Skydive** (real-time streaming desktop interface, ChatGPT + Codex desktop). Latent Space chart traces "Jan 2025 to Dec 2026."
- **Same-day industry moves:** Google launched a continuous-thread **Gemini agent** plus agentic **Gemini Live** the same morning; Anthropic shipped Claude home-screen widgets. Competition in "computer use" is intense across OpenAI, Anthropic, Google, Microsoft, Apple.
- **Closest public analog (per teardown):** **Gemini 4 Live** is the nearest public interaction model (streaming audio/vision + action), but reverse-engineering analysis argues it still falls short of Skydive's latency/competence combo; the real moat is the full stack (model + transport + action protocol + serial executor + safety), not any single model.
- **Strategic meaning:** OpenAI positions Skydive as a new **input paradigm** and a consumer/OS-layer moat; it also unlocks accessibility and learning use cases, while being intentionally capacity-limited (expensive compute, phased rollout) at launch.

---

## 15. What OpenAI Has Not Disclosed

1. **Exact OSWorld 2.1 accuracy** ("similar" only) and full per-task results; no error/retry stats.
2. **Frame rate, resolution, codec, bitrate, latency in ms** (teardown suggests H.264 changed-region encoding, 48 kHz PCM; OpenAI hasn't published specs).
3. **Combined end-to-end safety recall**, monitor precision/false-positive rate, and monitor latency.
4. **Retention duration** for flagged transcripts/summaries/action logs (VentureBeat reports 30 days; OpenAI docs silent).
5. **Reason for EEA/UK/CH exclusion** on Pro personal plans.
6. **Whether the model is a post-trained streaming variant** or exactly how Terra is served (teardown inference only).
7. **API/developer availability roadmap** for Skydive/streaming computer use (no announced endpoint).
8. **Enterprise/Edu availability dates**, Windows date, EEA/UK/CH Pro date.
9. **Memory implementation details** (what is stored, where, how reset works beyond UI label).
10. **Admin/workspace controls** for enabling/disabling Skydive and restricting screen access in Business.
11. **Browser/OS-level redaction or "blackout" features** — not offered at launch.
12. **Independent third-party benchmark results** — not yet available.

---

## 16. Key Takeaways

1. **Skydive is a streaming-interface breakthrough, not a model breakthrough.** Same GPT-6.1 Terra; the win is replacing screenshot-per-action with continuous desktop video + raw audio tokens + resident state + compact serial actions over WebRTC.
2. **The interface is the product:** instant start-while-talking, live steerability, overlays, preemption by user input, and review gates define the experience.
3. **Speed gains shrink at task level:** 17–26× per-click becomes >5× per OSWorld task due to app/website latency; accuracy was reported as similar, not improved.
4. **It is interactive and supervised by design:** user input wins, Esc×2/Stop interrupts, sensitive actions pause for confirmation; but some actions may continue during pause, and the model still makes mistakes at high speed.
5. **Usage economics are steep:** shared allowance with Work/Codex; ~5 h/week at Pro 100, 25 h/week at Pro 500 Default, 2.7 h/week at Fastest; ≈$4.62/hr Default, ≈$42.74/hr Fastest; background listening burns time.
6. **Privacy is the biggest open risk:** whole-desktop continuous streaming, no blackout zones, monitors see all windows/displays, flagged sessions can retain text and go to human review/law enforcement.
7. **Safety monitoring was genuinely rebuilt** into a real-time synchronous two-tier probe + reasoning stack, with published recall numbers and heavy automated/human red teaming — but Tier-1 recall (esp. 82.1% misalignment, 90.3% bio) is not a guarantee, 25% of retested human-found harms still reproduced, and precision/latency aren't disclosed.
8. **Launch is deliberately limited:** macOS 26+ only; Pro (outside EEA/UK/CH) + Business Premium; Windows/Enterprise/Edu and EEA/UK/CH Pro planned "soon"; no API; no model choice.
9. **Independent reverse engineering paints a sophisticated client:** native Swift/Metal app, WebRTC/H.264 changed-region streaming, raw 48 kHz PCM, compact 3–5 token commands, resident KV cache, serial action queue with instant drop, local overlay rendering, dual-cursor shared-control router, process separation and dynamic symbol binding.
10. **Verdict:** the most consequential computer-use launch to date in interaction quality and latency; its long-term significance depends on reliability, privacy/governance norms, API openness, and cost — not just click speed.

---

## 17. Sources

### Primary — OpenAI official
1. **Meet Skydive** (launch blog, Dec 14, 2026): https://openai.com/index/meet-skydive/
2. **Using Skydive on your Mac** (Help Center, updated Dec 16, 2026): https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac
3. **Skydive** (ChatGPT/Codex docs): https://learn.chatgpt.com/docs/features/skydive
4. **Addendum to GPT-6 Astra System Card: GPT-6.1 Terra — Appendix 10: Skydive** (published Dec 14, 2026): https://deploymentsafety.openai.com/gpt-6-1-terra/skydive
   - Also: Introducing Skydive, Alignment/Monitorability, Preparedness, Safeguards, Robustness for Skydive pages
5. **GPT-6.1 Terra launch post** (Oct 26, 2026): https://openai.com/index/introducing-gpt-6-1-terra/
6. **Advancing computer use with Ironclad** (Oct 6, 2026): https://openai.com/index/advancing-computer-use-with-ironclad/
7. **How we built a realtime system for responsive voice AI in six months** (GPT-Live engineering, Aug 3, 2026): https://openai.com/index/continuous-voice-interaction-with-gpt-live/
8. **Skydive livestream** (OpenAI YouTube, Dec 14, 2026): https://www.youtube.com/watch?v=suIHOhNhgao
9. **OpenAI Developers** on Skydive in ChatGPT and Codex (Dec 14, 2026): https://x.com/OpenAIDevs/status/2132559152346231000 and https://x.com/OpenAIDevs/status/2132559140262416852
10. **OpenAI on X**: launch thread https://x.com/OpenAI/status/2132557293476823050 ; teaser https://x.com/OpenAI/status/2132513502808182876 ; accessibility clip https://x.com/OpenAI/status/2132580140375040288
11. **OpenAI Pricing / Pro plans**: https://openai.com/chatgpt/pricing/ (Pro 100 $100 / Pro 200 $200 / Pro 500 $500 / Business Premium)
12. **OSWorld 2.x benchmark project** (XLANG Lab): https://osworld-v2.xlang.ai/ (paper arXiv:2606.29537; repo github.com/xlang-ai/OSWorld-V2)

### Press & independent coverage
13. **The Verge** — "OpenAI claims ChatGPT will use your computer faster than you can with Skydive" (Emma Roth, Dec 14, 2026): https://www.theverge.com/ai-artificial-intelligence/1055846/openai-skydive-chatgpt-computer-use
14. **TechCrunch** — "OpenAI's Skydive offers high-speed voice-controlled computer use" (Dec 14, 2026): https://techcrunch.com/2026/12/14/openais-skydive-offers-high-speed-voice-controlled-computer-use/
15. **Engadget** — "ChatGPT can now use your computer while you tell it what to do" (Igor Bonifacic, Dec 14, 2026): https://www.engadget.com/2345641/chatgpt-can-now-use-your-computer-while-you-tell-it-what-to-do/
16. **VentureBeat** — "OpenAI unveils Skydive, a persistent audio-visual agent that controls your entire computer by voice in near realtime" (Carl Franzen, Dec 14, 2026): https://venturebeat.com/ai/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime
17. **Axios** — "OpenAI's Skydive could transform how we use computers" (Ina Fried, Dec 14, 2026): https://www.axios.com/2026/12/14/openai-skydive-speech-computing
18. **Bloomberg** — Skydive voice control coverage (Dec 14, 2026): https://www.bloomberg.com/news/articles/2026-12-14/openai-s-skydive-will-let-users-control-computers-by-voice-at-human-speed
19. **MacStories** — "OpenAI's Skydive Redefines Computer Use, Again" (Dec 14, 2026): https://www.macstories.net/stories/openais-skydive-redefines-computer-use-again/
20. **The Decoder** — "OpenAI launches Skydive to let ChatGPT control computers via live video" (Dec 14, 2026): https://the-decoder.com/openai-launches-skydive-to-let-chatgpt-control-computers-via-live-video/
21. **SiliconANGLE** — "OpenAI launches Skydive, a faster real-time way for ChatGPT to operate a Mac" (Duncan Riley, Dec 14, 2026): https://siliconangle.com/2026/12/14/openai-launches-skydive-a-faster-real-time-way-for-chatgpt-to-operate-a-mac/
22. **Fast Company** — "OpenAI's Skydive AI model can see your screen, listen to your commands, and operate desktop software in real time": https://www.fastcompany.com/91658001/openai-skydive-ai-model-release
23. **Business Insider** — Skydive office work coverage (Dec 14, 2026): https://www.businessinsider.com/openai-skydive-office-work-remote-2026-12
24. **Cult of Mac** — "OpenAI's Skydive controls Macs so fast it blows people's minds" (Dec 14, 2026): https://www.cultofmac.com/news/openai-skydive-ai-agent-on-mac-demo
25. **Digital Trends** — "OpenAI reveals Skydive, a new tool to let ChatGPT control your computer faster than a human": https://www.digitaltrends.com/computing/openai-reveals-skydive-a-new-tool-to-let-chatgpt-control-your-computer-faster-than-a-human/
26. **Al Jazeera** — "OpenAI launches AI interface for controlling computer by voice" (Dec 15, 2026): https://www.aljazeera.com/economy/2026/12/15/openai-launches-ai-interface-for-controlling-computer-by-voice
27. **Mashable** — "OpenAI launches Skydive, a much faster way for ChatGPT to use your Mac": https://mashable.com/tech/openai-launches-skydive-faster-way-to-use-chatgpt
28. **TechSpot** — "OpenAI's Skydive lets ChatGPT operate your computer, but this time it's 20x faster than before" (Dec 14, 2026): https://www.techspot.com/news/114962-openai-skydive-chatgpt-operate-computer-but-time-20x.html

### Technical analysis, teardowns & summaries
29. **Kimi Gao** — "OpenAI Skydive 是怎么做到的？" (Chinese; reverse engineering + latency measurements, Dec 16, 2026): https://kimigao.com/blog/openai-skydive-internals/
30. **gaocegege** — "Codex 里的 Skydive 是如何实现桌面端 Computer Use 的" (Chinese; macOS client static analysis, Dec 15, 2026): https://gaocegege.com/Blog/genai/codex-skydive
31. **Latent Space / swyx** — "OpenAI's Skydive makes for 10x-26x faster Realtime Computer Use" (Dec 14/15, 2026): https://latent.space/p/ainews-template-substack-style-6ccd999f58f86e89
32. **ResearchAudio** — "11 Minutes to 2: OpenAI Stopped Taking Screenshots" (Dec 15, 2026): https://researchaudio.io/p/11-minutes-to-2-openai-stopped-taking-screenshots
33. **Wealth Engine** — "OpenAI Skydive Cost: $4.62 an Hour, $42.74 on Fastest" (Dec 15, 2026): https://wealthengine.blog/2026/12/15/openai-skydive-cost/
34. **Kingy** — "How to use OpenAI Skydive on Mac and what it costs" (Dec 14, 2026): https://kingy.ai/blog/openai-skydive/
35. **P.K. Sharma** — "OpenAI's Skydive: 17x faster responses, 5x faster tasks, its own tests" (safeguard table & caveats, Dec 15, 2026): https://www.pk-sharma.com/briefing/openai-skydive-mac-17x-response-5x-task-speed-all-openai-measurements
36. **AgentsPulse** — "OpenAI Skydive Architecture, Safety Stack & Cost Limits" (Dec 14, 2026): https://agentspulse.github.io/tutorials/openai-skydive/
37. **Voice AI / GPT-Live technical context** — OpenAI's WARP and Instant Connect (above), summarized in Kimi Gao and ResearchAudio analyses.
38. **Community discussion** — OpenAI Developer Community "Meet Skydive: Use your computer at the speed of thought": https://community.openai.com/t/meet-skydive-use-your-computer-at-the-speed-of-thought/1431315
39. **Hacker News discussion** (linked via Invide Labs): https://news.ycombinator.com/item?id=50896731

---

*End of report. Compiled 2026-12-16 for the OpenDive workspace.*
