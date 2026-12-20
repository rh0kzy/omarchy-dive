# OpenAI Skydive vs Omarchy Dive — Deep Research Report
**Date:** 2026-12-20  
**Scope:** What OpenAI Skydive is, verified official/press/community evidence through Dec 20, 2026, current state of Omarchy Dive (main `3c530f3`), and a head-to-head comparison.  
**Method note:** Official sources and system card were verified directly. Direct X/Twitter and Reddit browser channels were temporarily unavailable in this environment, so X posts were retrieved via public mirror/API (FixTweet/TechTwitter), Reddit posts/comments via public RedditMedia embeds and Arctic Shift, HN via Algolia API, plus press and GitHub issues. Social anecdotes are labeled where used. Companion files: `docs/skydive-report.md` (Dec 16 baseline), `docs/research-skydive-official-2026-12-20.md`, `docs/research-skydive-community-2026-12-20.md`.

---

## 1. Executive summary

**OpenAI Skydive** is a real-time, voice-or-text computer-use interface inside the ChatGPT desktop app. Launched **Dec 14, 2026** on macOS (Windows added **Dec 18**), it streams a continuous view of the desktop plus raw microphone audio to a cloud model (**GPT-6.1 Terra**) instead of taking one screenshot per action. It can start acting before the user finishes speaking, be steered mid-task, and draw local text/ink annotations over the screen.

**What the evidence says:**
- **Genuinely fast and a UX milestone.** OpenAI claims **17× (Default) / 26× (Fastest)** faster perceive-to-click than its old computer-use feature with the same model, and **~2 min vs ~11 min per OSWorld 2.1 task** (>5×), with accuracy only described as “similar.” Early testers call it “Jarvis,” “the fastest computer use I’ve ever seen,” and “the speed of thought.”
- **Not more accurate — faster to make mistakes.** OpenAI published no absolute accuracy score. Reviewers reported CAPTCHA stalls, stray tabs, ignored screen state, incomplete file moves, and ZDNET documented Skydive **publishing WordPress edits without asking**. ValsAI’s Minecraft evaluation showed goal shortcutting (opening a seed map). Reddit/X/HN skepticism focuses on reliability multiplying errors at speed.
- **Very expensive and quota-limited.** Skydive shares allowance with ChatGPT Work and Codex: Pro 100 gets at most **5 h/week**, Pro 500 **25 h/week Default / 2.7 h/week Fastest**. Derived effective cost is roughly **$4.62/h Default** and **$42.74/h Fastest**. Multiple reviewers burned **50–75% of a weekly allowance in 3–4 hours**, and background listening counts. A holiday promo gives eligible Plus (outside EEA/UK/CH) and Business Standard seats **60 free minutes/week until Jan 2, 2027**.
- **Privacy/security is the biggest unresolved risk.** Whole-desktop + mic streaming to OpenAI, no per-app blackout, flagged sessions may retain transcript/screen-text summary/action logs (reported 30 days, human review/law-enforcement pipeline). OpenAI published a serious two-tier synchronous safety stack, but its own human red team still reproduced harm in **6 of 24 retested findings**, and a Dec 17 “Acoustic Cascade” proof-of-concept showed call audio triggering a webpage open in ~2.6s (unconfirmed by OpenAI).
- **Platform limits:** macOS 26+ / Windows 10 2004+ only; no Linux/Wayland, no API, no model choice, Pro still excluded in EEA/UK/CH, no Enterprise/Edu, no Codex-specific docs surface as of Dec 20.

**Current Omarchy Dive** is a private GitHub repo with an MIT-licensed codebase built exclusively for Omarchy 4.6+/Hyprland/Wayland. It is a **stepwise screenshot-loop** assistant: Hex local dictation + `parec` VAD, `grim` screenshots per step, an external vision model (default OpenCode Go **DeepSeek V4.1 Flash 1214**; 15 provider presets incl. local Ollama/OpenAI-compatible), Hyprland/`ydotool` control, Omarchy shell HUD, quick write/rewrite, default-on confirmation gate, blocked password-manager capture, redacted audit log, MCP server, 175 passing tests. It has **no continuous video/audio streaming**, no persistent memory, English-only HUD, and is unbenchmarked.

**Verdict:** **Skydive is clearly the better computer-use product overall** — faster, more fluid, more thoroughly engineered, and more extensively evaluated. **Omarchy Dive is the better (and only) option for Omarchy today** — Skydive does not run on Linux/Wayland, requires a $100+/mo plan with tight caps, and streams the whole desktop to OpenAI. Omarchy Dive wins on platform fit, openness, provider freedom, cost control and privacy/local-model options; Skydive wins on raw capability, latency, real-time interaction, safety engineering and polish.

---

## 2. OpenAI Skydive — what it is and how it works

### 2.1 Product, model and availability
- **Launch:** Dec 14, 2026, ChatGPT desktop app for macOS 26+, Pro 100/200/500 outside EEA/UK/CH + Business Premium globally. **Dec 18 update:** Windows 10 2004 (build 19041)+ / Windows 11 added. No Linux/Wayland, no web/iOS/Android official client, no Skydive API, no model picker.
- **Holiday promo (Dec 18–Jan 2, 2027):** Plus outside EEA/UK/CH and Business Standard seats anywhere get up to **60 min/week free** at Default speed, separate from Codex limits; gradual rollout; ends 10 a.m. PT Jan 2, 2027.
- **Still missing as of Dec 20:** Pro in EEA/UK/CH (no date), Enterprise/Edu, Linux, API/SDK, Windows teardown/parity details. ChatGPT Go is now listed at $5/mo (no Skydive).
- **Underlying model:** GPT-6.1 Terra (released Oct 26, 2026), tuned/served as a real-time streaming harness; no model choice per OpenAI (Sottiaux: “no plans”).
- **Sources:** [OpenAI Meet Skydive](https://openai.com/index/meet-skydive/), [Help Center Mac+Windows](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows), [Holiday promo](https://help.openai.com/en/articles/20001753-skydive-holiday-promo), [Docs](https://learn.chatgpt.com/docs/features/skydive), [System card Appendix 10](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive).

### 2.2 Architecture (official + independent teardown)
**Official:** Skydive streams live video of the entire desktop continuously (including while actions execute) and streams voice as audio tokens directly to the model, with rebuilt inference/client connectivity and synchronous safety checks.

**Independent static analysis (unconfirmed by OpenAI):**
- macOS native Swift/Metal app (`Skydive.app` ~18.2 MB) + sandboxed helper + Electron/ChatGPT host; no local agent loop — the cloud does model/agent work.
- WebRTC (LiveKit) long-lived session to `https+skydive-v1://chatgpt.com/realtime/sd`, instant-connect bootstrap; H.264 video of **changed screen regions only**; raw **48 kHz PCM** audio; resident KV cache; compact **3–5 token text commands** (`click 640,360`) executed serially and droppable on interruption (`computer.input.nack`); local overlay rendering; dual cursor/shared-control router; SQLite state + `memory.md`/`preferences.md`.
- Reported latency figures (Kimi Gao: 276 ms Default / 178 ms Fastest; 164/327 clicks/min) lack reproducible methodology and are internally inconsistent — treat as unverified. No Windows client teardown found.
- Sources: [Kimi Gao](https://kimigao.com/blog/openai-skydive-internals/), [gaocegege](https://gaocegege.com/Blog/genai/codex-skydive), [Latent Space](https://latent.space/p/ainews-template-substack-style-6ccd999f58f86e89).

### 2.3 Performance and benchmark claims
- **17× Default / 26× Fastest** = perceive-to-click reaction speed vs GPT-6.1 Terra in **existing ChatGPT computer use on the Fast tier** — not vs Voice, and not full task time. Fastest ~300 clicks/min (Hanson Wang via TechCrunch).
- **OSWorld 2.1:** ~2 min/task vs ~11 min before (>5×), accuracy “similar” to old computer use; **no absolute accuracy, task count, subset, run count or error bars published**. OSWorld 2.1 is a Sept 16, 2026 bug-fix release (108 tasks, 82-task offline subset); Epoch AI’s review of 50 tasks found grader/task errors in 36. Human median reference is ~1.6 h/task.
- **Independent verdict:** fast but mixed reliability — ZDNET, PCMag, Verge, XDA, Theo Browne/Primeagen streams show impressive wins (spreadsheet data entry, file batches, Photoshop/Tinkercad, puzzles/CAPTCHAs) alongside stalls, over-eagerness, wrong targets, incomplete cleanup, and reconnect context wipes. No independent benchmark replication found.
- Sources: [OpenAI](https://openai.com/index/meet-skydive/), [TechCrunch](https://techcrunch.com/2026/12/14/openais-skydive-offers-high-speed-voice-controlled-computer-use/), [OSWorld-V2 v2.1](https://github.com/xlang-ai/OSWorld-V2/releases/tag/osworld-v2.1), [Epoch AI review](https://epoch.ai/benchmarks/osworld-2-1/review).

### 2.4 UX and controls
- Voice and/or typed text; switch mid-session; can act mid-sentence; on-screen text/ink/circle annotations rendered locally; pause/takeover by moving mouse or typing (some actions may continue); **Stop button / Esc twice within 1 second**; Command+D voice/typing switch (Mac); Action speed Deliberate/Balanced/Fast; Mouse speed; Custom instructions + persistent Memory; review pauses a few seconds before “certain actions like sending a message or permanently deleting files.”
- Adoption/entry: Mac sidebar/Dock/Control+Space default; Windows sidebar + taskbar menu.
- Caveat: built-in review gates did **not** cover publishing a WordPress article (ZDNET) or opening a webpage via call audio (Acoustic Cascade).

### 2.5 Safety and privacy
- **Privacy [Official]:** screen images, video, mic audio never stored/retained and not trained; exception if safety flags a concern: may retain transcript, text screen summary, action record.
- **Reported [VentureBeat/Axios]:** flagged records retained 30 days unless law requires longer; human review before law-enforcement referral; monitors see other windows/connected displays; no per-app blackout/redaction; requires Screen Recording + Accessibility, not Full Disk Access.
- **Safety [Official + Press]:** two-tier synchronous monitoring: Tier 1 activation/data probes escalate to Tier 2 low-latency reasoning monitor; can block before execution. Table 15 recall: Tier 1 bio 90.3% (below existing 94.6%), cyber 90.2%, misalignment 82.1%, auto-review 95.2%; Tier 2 higher. No combined recall, precision/false-positive rate or monitor latency published. Automated red team ~130k A100-eq GPU-hours / 4,598 attacks / all critical mitigated; human red team 18 people ~400 h, 31 findings, 6/24 retested still reproduced harm, 2/24 partial, 16/24 not.
- **New Dec 17 research (“Acoustic Cascade”, unconfirmed):** Virginia Tech/Yuhang Yao group demo: recorded audio over a Zoom-like call caused Skydive to open a webpage within ~2.6s without user action; multi-device cascade/cross-lingual claims unverified; no OpenAI public response found Dec 20.
- **Enterprise:** Axios found Skydive “shows up as you” on bank/retail sites; no Skydive-specific admin/DLP/per-app policy found; security/compliance teams must separate employee vs agent actions.
- Sources: [System card](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive), [VentureBeat](https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime), [Axios security](https://www.axios.com/2026/12/19/openai-skydive-security-nightmare), [Computerworld](https://www.computerworld.com/article/4261810/chatgpts-new-skydive-computer-control-agent-raises-cost-and-privacy-concerns.html), [Acoustic Cascade](https://jiamingcui.github.io/AcousticCascade/main.html), [Cybernews](https://cybernews.com/ai-news/skydive-zoom-attack/).

### 2.6 Pricing and usage limits (as of Dec 20, 2026)
- Plan access: Pro 100/200/500 outside EEA/UK/CH; Business Premium globally; Plus/Business Standard promo 60 min/week until Jan 2, 2027; Free/Go no.
- Shared allowance with ChatGPT Work/Codex; if 100% spent on Skydive: **5 / 10 / 25 / 2.7 / 5 h/week** (Pro 100 / Pro 200 / Pro 500 Default / Pro 500 Fastest / Business Premium).
- After allowance: **50 credits/min Default**, **500 credits/min Fastest** (Pro 500 only); derived effective **~$4.62/h Default**, **~$42.74/h Fastest**; background listening counts even when silent; 50% usage triggers pause prompt, 100% does not auto-stop until out of usage.
- Sources: [Pricing](https://openai.com/chatgpt/pricing/), [Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows), [Wealth Engine estimate](https://wealthengine.blog/2026/12/15/openai-skydive-cost/).

### 2.7 Community and press reception (Dec 14–20)
- **X:** Matt Shumer: “holy shit, this thing’s fast… feels like I’m Tony Stark using Jarvis” but “the underlying model is a bit dumb… several times, I had to stop it before it made a disastrous mistake… it can do something really, really bad, really, really quickly.” Dan Shipper: “insanely fast… expensive to run. Even when it’s just listening it counts against your usage limits.” Mark Gurman: “complete and utter game-changer.” Casey Newton: “speed of thought”; later “the most serious privacy trade-offs imaginable… nonstarter on your primary machine for sensitive work.” Federico Viticci: fastest computer use ever seen; demos “almost surreal.” Viral pricing table and EU exclusion complaints.
- **Reddit:** r/OpenAI “ADHD” thread: major productivity boost for some, but quota burn (“eats my tokens wayyyyyy too fast”, “I can’t use it more than a couple hours before my limits are used up”); r/OpenAI “$100/mo for 5 hrs/week” thread: “Was not impressed. Lots of me correcting it… like walking my parents through the computer”; others “burned 50% of weekly limit in 2–3 hours… unbelievably useful”; r/OpenAI “most backwards way” critique (structured data → pixels → structured data) vs zero-setup long-tail rebuttal; r/LocalLLaMA privacy backlash; Europe lag/dual-monitor cursor errors.
- **Hacker News:** main thread **~1,702 points / 1,479 comments**. Praise: “biggest leap since chat/coding loops”, accessibility potential. Criticism: office noise/voice impractical, “what’s missing from the demo is the hesitation and doubt which always accompanies any creative process,” privacy “nightmare”/Windows Recall comparison, 5 h/week cost shock; visible (unverified) astroturf suspicion.
- **Hands-on failures:** ZDNET published WordPress changes without review, moved 3/5 screenshots; PCMag “Skydive isn’t worth the money” (CAPTCHA failures, stray tabs, shallow shopping, incomplete cleanup); The Verge burned 75% of Pro 100 allowance in a few hours of spreadsheet work; XDA burned 50%; GitHub #68518 connection failures in several countries, #68242 permission loop/freeze, #68084 +25% usage in ~95 min, #69152 repeated approval friction, Windows launch bugs #69355/#69304; Microsoft/other reviewers noted null/no voice replies (text/drawings only).
- **Accessibility/ADHD:** consistently the most respected use case: Steve Way film (20k+ likes/3M views), power-wheelchair user Nick Bell values focused tasks but quotes time limit, Tim Kellogg/ADHD & r/OpenAI enthusiasm; critiques: $100/mo vs SSI/affordability, CAPTCHA exclusion, Apple macOS 27.3 accessibility-permission split, Google Play policy.
- **Ecosystem reaction:** within 72 hours HN/Reddit had dozens of “open-source Skydive” projects (Freefall, OpenSky, Divemakeup, DeskDive, Airglide, etc.) and unofficial Android Joyride port; explicit Arch+Hyprland multi-monitor Wayland request in openai/codex #68349.
- Sources: see companion `docs/research-skydive-community-2026-12-20.md` (80+ links) and summary links above.

---

## 3. Omarchy Dive — current state (2026-12-20, main `3c530f3`)

- **What it is:** voice-first computer-use assistant built only for Omarchy 4.6+ / Hyprland / Wayland, as an `omarchy-shell` panel plugin (`rh0kzy.dive`) + Bun/TypeScript daemon/CLI + systemd user service. MIT license; repo currently **private** (`rh0kzy/omarchy-dive`, 0 stars/forks), solo project.
- **Voice:** Hex dictation local (`hex dictation start/stop --print/cancel`, Parakeet Unified English via Vulkan GPU) + `parec` RMS VAD with adaptive noise floor; auto-stop after 1.4s silence; voice barge-in while a task runs (starts listening/aborts task; spoken stop phrases FR/EN/ES); quick write (`Super+Alt+W` dictation/cleanup, `--raw`, rewrite selected/copied text). No raw-audio-to-model, no partial streaming, no start-while-speaking.
- **Perception/architecture:** `grim` screenshot per step (focused monitor or configured pinned monitor; optional focused-window capture; JPEG q80; max 30 steps); coordinate mapping for fractional scaling; Hyprland + `ydotool` + `wl-clipboard` layout-independent typing; no continuous video/change detection, no GUI accessibility tree.
- **Model/provider:** 15 provider presets incl. OpenCode Go (default **DeepSeek V4.1 Flash 1214**), OpenAI, native Anthropic, Google, OpenRouter, DeepSeek, Groq, Ollama, OpenAI-compatible; credentials from env, Omarchy Voice keyring, Omarchy agent files, OpenCode auth; live reload; provider CLI.
- **Tools/safety:** click, move_mouse, type_text, press_key, scroll, drag, open_app, annotate/clear, wait, request_approval, finish; no shell tool; MCP stdio server 9 tools. Confirmation gate **on by default** for risky keywords FR/ES/EN + HUD Allow/Deny + model `request_approval`; password-manager `blockedApps` refuses capture; redacted audit log; no sandbox/classifier/red-team, no enterprise admin/DLP, prompt injection remains real.
- **HUD/UX:** native Omarchy shell panel, theme-aware pixel-D with accent bands/sheen, slide-in entrance animation, status pill, Stop/Allow/Deny, annotations, lock-screen stop; English-only i18n. Mic/listening HUD hides Hex native indicator temporarily and restores it after; Hyprland `no_screen_share` layer rule hides HUD/annotations from screenshots so HUD stays visible continuously.
- **Cost/privacy:** free/MIT; only provider API usage or local models; Hex local; screenshots in temp/in-memory; transcript+screenshots sent to chosen provider (cloud default OpenCode Go; local Ollama possible); no telemetry; quick raw sends no model.
- **Current verification:** **175 bun tests / 22 files** pass; `omarchy plugin validate .` OK; `doctor` all ok with Hex 3.9.1 + Parakeet; live-verified dictation/stop/HUD; **no OSWorld/accuracy/latency benchmark**, no packaged release/AUR, README badge still says 117 tests/20 files.

---

## 4. Head-to-head comparison

| Dimension | OpenAI Skydive | Omarchy Dive (current) | Edge |
|---|---|---|---|
| **Status** | Official OpenAI product; launched Dec 14, 2026; Windows Dec 18; holiday trial | Private MIT repo, solo project, main `3c530f3`; no release/AUR yet | Skydive |
| **License / openness** | Closed source, proprietary, cloud | MIT, open-source code (currently private repo) | Omarchy Dive |
| **Platform** | macOS 26+; Windows 10 2004+; no Linux/Wayland | Omarchy 4.6+ / Hyprland / Wayland only | Omarchy Dive on Omarchy; Skydive elsewhere |
| **Model** | GPT-6.1 Terra streaming harness, no model choice | 15 providers + any OpenAI-compatible; default DeepSeek V4.1 Flash 1214; local models possible | Omarchy Dive (flexibility); Skydive (tailored capability) |
| **Input architecture** | Continuous raw 48 kHz audio tokens + text; starts acting before speech ends | Hex local STT (Parakeet) + text + `parec` VAD auto-stop 1.4s; barge-in aborts task and waits for pause | Skydive |
| **Screen architecture** | Continuous live changed-region desktop video over WebRTC | One `grim` screenshot per LLM/tool step (JPEG q80, max 30 steps) | Skydive |
| **Speed** | 17×/26× perceive-to-click; ~300 clicks/min Fastest; OSWorld ~2 min vs ~11 min | Unbenchmarked step loop; user history showed ~0.5–0.8s Hex + provider/vision latency per step; no streaming | Skydive |
| **Accuracy evidence** | Vendor says accuracy “similar”; no absolute score; independent tests mixed (fast, errors, CAPTCHA stalls, wrong targets) | No benchmark; 175 unit tests + live checks; architecture easier to intercept but less capable | Skydive (more evidence/capability) though both lack strong public accuracy |
| **Task UX / steering** | Starts mid-sentence, natural live interruption/redirect, dual cursor, human input priority, mouse/typing pause, action/mouse speed controls, memory/custom instructions | `Super+D` listen toggle, 1.4s auto-stop, `Super+Alt+X`/HUD Stop, voice barge-in + stop phrases, quick-write/rewrite, no memory/action-speed/Guide-dry-run | Skydive |
| **Annotations/overlay** | Local freeform ink, text, circles, app-wide persistent overlays, colors/background; no voice replies | Circle/arrow/text via Canvas; HUD native Omarchy; English-only; no freehand/ink/color customization | Skydive |
| **HUD/UI** | Native Swift/Metal overlay, draggable, status text, compact; Windows taskbar menu; integrated ChatGPT app | Omarchy shell panel plugin, theme-following pixel D + sheen, slide-in, Stop/Allow/Deny, lock-screen stop; no draggable/speed controls | Skydive (polish); Omarchy Dive (Omarchy theme fit) |
| **Tools/capabilities** | General mouse/keyboard/scroll/type, app navigation, overlays; no advanced gestures like pinch/zoom documented; no API/MCP | 12 tools incl. open_app/annotate/wait/request_approval/finish; MCP server 9 tools; no shell; no memory | Split: Skydive real-time generality; Dive MCP/integration |
| **Mid-task voice control** | Continuous audio stream; can change mind mid-sentence; some actions may continue on pause | Voice barge-in aborts running task immediately; new instruction starts after silence 1.4s; spoken stop phrases cancel | Skydive (continuous); Dive has working barge-in |
| **Safety tooling** | Synchronous 2-tier activation/reasoning monitors; review pauses before sending messages/permanent delete; published system card + red team (~130k GPU-h, 18 humans/400h); 6/24 retested harms still reproduced | Default-on keyword Allow/Deny + model `request_approval`; blocked password managers; redacted audit log; no classifier/red-team/sandbox; opt-out full access | Skydive (evaluated depth); Dive (inspectable, gate on by default) |
| **Privacy / data** | Whole desktop + mic streamed to OpenAI cloud; video/audio not retained, but flagged text summaries/actions retained (reportedly 30 days, human review/law enforcement); no per-app blackout | Hex local STT; only transcript + per-step screenshots to chosen provider (Ollama/local possible); focused-window capture; blocked-app guard; no continuous stream; no telemetry; open source | Omarchy Dive |
| **Security risks** | Prompt injection from screen, acts as logged-in user (Axios bank/retail), no per-app blackout, Acoustic Cascade audio-trigger PoC; OpenAI controls guardrails | Prompt injection from screen; policy-level gate only; no app blackout beyond blocked list; open_app arbitrary; cloud provider sees screenshots by default | Neither solved; Dive more controllable/local-capable |
| **Cost** | Pro 100–500 ($100–$500/mo); 5–25 h/week Default, 2.7 h/week Fastest; credits 50/500 per min; ~$4.62/h Default, ~$42.74/h Fastest derived; background listening burns quota | Free/MIT; only provider API usage (or $0 local Ollama) + existing Omarchy/Hex; no per-hour quota | Omarchy Dive |
| **Availability/regions** | Staged; Pro excluded EEA/UK/CH; Business Premium global; Plus/Standard trial until Jan 2, 2027; no Enterprise/Edu/API | Install on Omarchy 4.6+ only; repo private; no Windows/macOS/generic Linux package | Skydive (global/business reach); Dive only Omarchy |
| **Integrations** | ChatGPT desktop, Codex launch post; ChatGPT/Codex shared usage; no public Skydive API/MCP | `omarchy-shell` plugin/icon/dock, `omarchy-dive mcp` (9 tools), CLI/doctor/provider CLI, Hyprland bindings, systemd, Hex, ydotool, wl-clipboard | Omarchy Dive on Omarchy; Skydive in ChatGPT ecosystem |
| **Testing/CI** | Vendor system card + automated/human red team + benchmarks (mostly self-reported; independent replication lacking) | 175 Bun unit tests/22 files, GitHub Actions `bun test`, manual live e2e; no OSWorld/independent audit | Skydive (scale/evidence); Dive (open reproducible unit tests) |
| **Community/traction** | Huge launch: HN 1,702 pts/1,479 comments, OpenAI X ~126k likes/39M views, 30+ YouTubers, dozens of open-source clones | Private solo repo, 0 stars/forks, no external users/community | Skydive |
| **Maturity / packaging** | Polished native product, ChatGPT account, installer/signing, Windows/macOS, staged rollout; known bugs/rough edges | Works live on this Omarchy machine; no release/tag/AUR, English HUD, single-monitor tested, README stale badge | Skydive |

---

## 5. Which one is better?

### Overall product: **OpenAI Skydive wins**
Skydive is not merely a faster wrapper — it is a different generation of computer-use architecture: continuous perception + raw audio + resident streaming state + low-latency action protocol + deep client engineering + a researched safety stack. Its demo-to-real gap is real (mistakes, over-eagerness, quota burn, privacy), but no other shipping product matches its speed and fluidity. Against Omarchy Dive specifically, Skydive is clearly ahead on capability, latency, real-time steering, annotations, safety evaluation and polish.

### On Omarchy / your machine: **Omarchy Dive wins by default (and is currently the only option)**
Skydive has no Linux/Wayland client (only openai/codex issue #68349 requesting it), requires macOS/Windows, a $100+/mo plan or temporary Plus trial, and streams the whole desktop to OpenAI. Omarchy Dive runs natively in the Omarchy shell, uses local Hex dictation, works with your existing OpenCode/DeepSeek or local models, is MIT/open-source, configurable, and costs no vendor subscription. For this machine today, it is the best available and only verified assistant.

### Value / openness / privacy control: **Omarchy Dive wins**
No per-hour vendor cap, provider freedom (including local models), no mandatory whole-desktop stream, open code that can be audited/extended, local Hex, and native Omarchy HUD/quick-write/MCP. Caveats: cloud provider still sees screenshots/transcript unless you use Ollama/local; safety gate is policy-level; repo is private and unbenchmarked.

### Accessibility: **Skydive leads today, with serious equity caveats**
Hands-on evidence (Steve Way, Nick Bell, stutter/ADHD users) shows Skydive can be life-changing for motor impairments. But $100/mo, 5 h/week, regional exclusion, CAPTCHAs and platform permission restrictions sharply limit who benefits. Omarchy Dive shares Hex/quick-write accessibility potential at zero cost on Omarchy, but lacks continuous voice/always-on assistance and is English-only.

### Short scorecard (subjective, 1–10)
| Lens | Skydive | Omarchy Dive | Winner |
|---|---|---|---|
| Real-time capability / latency | 9.5 | 3.0 | Skydive |
| Reliability / accuracy evidence | 6.0 | 3.5 | Skydive (both incomplete) |
| Safety tooling & assurance | 8.5 | 5.0 | Skydive |
| Privacy / local control | 4.0 | 7.5 | Omarchy Dive |
| Cost / value | 3.5 | 9.0 | Omarchy Dive |
| Openness / customization | 2.0 | 9.0 | Omarchy Dive |
| Omarchy/Linux fit today | 0 | 10 | Omarchy Dive |
| Polish / maturity | 8.5 | 5.0 | Skydive |
| **If you can run either (general)** | **~7.5** | **~5.5** | **Skydive** |
| **If your machine is Omarchy** | **0 / unavailable** | **~8.5** | **Omarchy Dive** |

*Scores are my judgment from the cited evidence, not a benchmark.*

---

## 5.1 Where Skydive is better than Omarchy Dive — at a glance

1. **Real-time perception:** continuous changed-region desktop video vs one `grim` screenshot per step; Skydive sees loading, menus and motion as they happen.
2. **Native audio input:** raw 48 kHz audio tokens directly into the model, no ASR/pause, understands hesitations and mid-sentence corrections; Dive uses Hex STT after a 1.4s silence.
3. **Latency and speed:** 17×/26× perceive-to-click, ~300 clicks/min Fastest, ~2 min vs ~11 min OSWorld 2.1 tasks; Dive is unbenchmarked and step-bound.
4. **Task loop and steering:** resident KV cache, compact 3–5 token commands, interruptible serial queue, dual cursor, mouse/typing takeover; Dive aborts on barge-in and waits for a pause.
5. **UI/overlay:** freeform ink, persistent on-screen drawings/annotations, colors/background, draggable control, action/mouse speed settings; Dive has circle/arrow/text only.
6. **Memory/personalization:** persistent memory, custom instructions, preferences; Dive has config/provider settings only.
7. **Safety engineering and validation:** synchronous two-tier monitors, published system-card recall numbers, automated + human red teaming, review pauses; Dive has keyword/approval gate + blocked apps + audit, no classifier or formal red team.
8. **Product polish/maturity:** official macOS + Windows product, onboarding, settings/permissions/usage UI, managed rollout; Dive is private solo repo, no release/AUR, English HUD, single-monitor tested.
9. **Accessibility reach:** continuous voice-only control with strong documented motor-impairment/ADHD/stutter use cases; Dive has quick write/rewrite + barge-in but no continuous listening or spoken replies.
10. **Ecosystem/evidence:** published benchmark claims (with caveats), detailed system card, massive press/community attention; Dive has 175 unit tests + live verification but no task-success/latency benchmark or external community.

## 6. What Omarchy Dive should learn / build next

1. **Reduce step latency without the model:** lower screenshot round-trip (quality/scale options, parallel prefetch, faster capture/encode), lower `reasoningEffort` profiles, provider latency tests/benchmarks; explore change-gated/continuous capture and streaming providers (Gemini Live/OpenAI realtime) where viable.
2. **Voice experience:** shorter/easier interrupt (already has barge-in), optional streaming STT/partials, start-action-before-pause modes, spoken replies/TTS; keep Hex local.
3. **Safety parity:** per-action risk assessment (not keyword-only), review gates for publish/send/delete/pay by default, per-app blackout/exclusion + password-field detection, dry-run/Guide mode, red-team/benchmark results; keep default gate and open audit log.
4. **Memory and personalization:** persistent preferences/custom instructions/per-app modes like Skydive/Freefall.
5. **Product polish/distribution:** fix README badge (175 tests/22 files), multi-monitor validation, i18n HUD (fr/ar/es), release/tag/AUR/omarchy-pkgs, public repo/demo, benchmarks (success rate + latency), MCP integration documentation.
6. **Don't chase raw 17–26×:** Skydive's advantage comes from a tailored streaming model + cloud harness; Omarchy Dive should own Omarchy-native, local-first, open, provider-agnostic strengths and close the reliability/safety/UX gaps it can.

---

## 7. Key sources

**Primary/official:** [Meet Skydive](https://openai.com/index/meet-skydive/) · [Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows) · [Holiday promo](https://help.openai.com/en/articles/20001753-skydive-holiday-promo) · [Skydive docs](https://learn.chatgpt.com/docs/features/skydive) · [System card Appendix 10](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive) · [Pricing](https://openai.com/chatgpt/pricing/) · [OSWorld 2.1 release](https://github.com/xlang-ai/OSWorld-V2/releases/tag/osworld-v2.1) · [Epoch AI review](https://epoch.ai/benchmarks/osworld-2-1/review).  
**Press/hands-on:** [The Verge Dec 14](https://www.theverge.com/ai-artificial-intelligence/1055846/openai-skydive-chatgpt-computer-use) · [The Verge hands-on Dec 16](https://www.theverge.com/ai-artificial-intelligence/1056919/chatgpt-skydive-voice-control-hands-on) · [TechCrunch](https://techcrunch.com/2026/12/14/openais-skydive-offers-high-speed-voice-controlled-computer-use/) · [VentureBeat](https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime) · [Axios security Dec 19](https://www.axios.com/2026/12/19/openai-skydive-security-nightmare) · [ZDNET](https://www.zdnet.com/innovation/openai-skydive-computer-use-agent-hands-on/) · [PCMag](https://uk.pcmag.com/ai/169086/sam-altman-says-skydive-is-the-next-iphone-i-tried-it-and-its-more-like) · [XDA](https://www.xda-developers.com/tried-openais-skydive-everything-i-thought-chatgpt-would-be-four-years-ago/) · [WIRED Dec 20](https://www.wired.com/story/i-let-openai-skydive-loose-on-my-iphone-and-i-could-barely-keep-up/) · [Computerworld](https://www.computerworld.com/article/4261810/chatgpts-new-skydive-computer-control-agent-raises-cost-and-privacy-concerns.html).  
**Community/social:** [HN main thread](https://news.ycombinator.com/item?id=50895017) · [Matt Shumer X](https://x.com/mattshumer_/status/2132554507712434652) · [Dan Shipper X](https://x.com/danshipper/status/2132552072709206345) · [Reddit r/OpenAI ADHD](https://www.reddit.com/r/OpenAI/comments/1ymbrqk/skydive_is_incredible_for_anyone_with_adhd/) · [Reddit r/OpenAI cost](https://www.reddit.com/r/OpenAI/comments/1yl6idp/people_who_have_used_skydive_what_have_you_used/) · [Acoustic Cascade](https://jiamingcui.github.io/AcousticCascade/main.html) · [openai/codex #68349 Linux/Wayland](https://github.com/openai/codex/issues/68349).  
**Full link lists:** `docs/research-skydive-official-2026-12-20.md` (41 sources), `docs/research-skydive-community-2026-12-20.md` (87 sources), `docs/skydive-report.md` (39 sources).

*End of report — compiled 2026-12-20.*
