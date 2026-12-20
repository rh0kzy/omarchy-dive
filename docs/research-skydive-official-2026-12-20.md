# OpenAI Skydive — Verified Record and Update (through December 20, 2026)

**Prepared:** 2026-12-20  
**Baseline:** `docs/skydive-report.md` (compiled 2026-12-16)  
**Scope:** Independent verification and update of Skydive facts through December 20, 2026, using primary OpenAI sources first, then reputable press, independent hands-on tests, and third-party reverse engineering.  
**Evidence labels:**
- **[Vendor]** OpenAI's own statement or documentation (not independently verified).
- **[Press/Independent]** reporting or hands-on testing by a non-OpenAI party.
- **[Unconfirmed]** third-party reverse engineering, inference, or single-group security research not acknowledged by OpenAI.
- **[Derived]** arithmetic from published numbers, not an official figure.

---

## 1. Quick Facts (as of December 20, 2026)

| Field | Verified detail | Evidence (source, date, URL) |
|---|---|---|
| **Product** | Skydive, a real-time voice/text computer-use interface inside the ChatGPT desktop app | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ |
| **Company** | OpenAI | Same |
| **Launch** | December 14, 2026, on macOS (livestream launch; blog dated Dec 14, 2026) | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ |
| **Windows release** | Added December 18, 2026 ("Update on December 18, 2026: Skydive is now available in the ChatGPT desktop app for Windows") | [Vendor] OpenAI, "Meet Skydive" update, Dec 18, 2026 — https://openai.com/index/meet-skydive/ ; [Vendor] OpenAI Help Center, "Using Skydive on Mac and Windows", retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows |
| **What it is** | Interface that sees the desktop, hears/takes instructions, moves its own cursor, clicks, types, scrolls and navigates apps; can draw text/annotations on an overlay | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ |
| **Underlying model** | GPT-6.1 Terra (released Oct 26, 2026); no model picker, and OpenAI said there are "no plans to allow a model choice" | [Vendor] OpenAI system card, Appendix 10: Skydive, Dec 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive ; [Press/Independent] VentureBeat, Dec 14, 2026 — https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime |
| **Platforms** | macOS 26 or later; Windows 10 version 2004 (build 19041) or later, including Windows 11. No Linux, web, iOS, or Android version announced. | [Vendor] OpenAI, "Skydive" docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive ; [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows |
| **Surfaces** | Officially the **ChatGPT desktop app** (Mac/Windows). OpenAI Developers' Dec 14 post also said "Skydive in ChatGPT and Codex"; current Help Center/docs mention only ChatGPT desktop. The Codex desktop bundle analyzed by a third party contains Skydive. | [Vendor] OpenAI Devs on X, Dec 14, 2026 — https://x.com/OpenAIDevs/status/2132559140262416852 ; [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; [Unconfirmed] gaocegege teardown, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive |
| **Input modes** | Voice and/or typed text; switch mid-session; can begin acting while the user is still speaking | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows |
| **Permissions (Mac)** | Screen Recording; Accessibility ("Device Control and Data Access" on some macOS versions); Microphone optional | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows |
| **Speed claim** | 17× faster perceive-to-click on Default; 26× faster on Fastest, vs the same model (GPT-6.1 Terra) in existing ChatGPT computer use on the Fast tier. Headline: "over 10× faster". Fastest reportedly ~300 clicks/min. | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; [Press/Independent] TechCrunch, Dec 14, 2026 — https://techcrunch.com/2026/12/14/openais-skydive-offers-high-speed-voice-controlled-computer-use/ |
| **Benchmark claim** | OSWorld 2.1: ~2 minutes/task vs ~11 minutes before (>5× faster), with accuracy "similar" to the same model in existing computer use; reported human median 1.6 hours/task. No absolute accuracy published. | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ |
| **Included access** | Pro 100, Pro 200, Pro 500 outside the EEA, UK and Switzerland; Business Premium seats anywhere ChatGPT Business is available, including the EEA/UK/CH | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows |
| **Holiday promotion** | Through Jan 2, 2027, 10 a.m. PT: ChatGPT Plus (outside EEA/UK/CH) and Business Standard seats (anywhere ChatGPT Business is available) can try Skydive free for up to 60 minutes/week at Default speed; rolling out gradually; separate from regular Codex usage | [Vendor] OpenAI Help Center, "Skydive holiday promo", retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001753-skydive-holiday-promo |
| **Allowance** | Shared with ChatGPT Work and Codex. If 100% of included allowance went to Skydive: Pro 100 5 h/week; Pro 200 10 h/week; Pro 500 Default 25 h/week; Pro 500 Fastest 2.7 h/week; Business Premium 5 h/week. Background listening counts. | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows |
| **Credits after allowance** | Charged by the second: 50 credits/minute at Default; 500 credits/minute at Fastest (Pro 500 only). Examples: 5 min = 250 credits Default or 2,500 credits Fastest. | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows |
| **Effective cost** | [Derived] ~$4.62/hour at Default across Pro plans (and Business Premium annual); ~$5.77/hour at Business Premium monthly; ~$42.74/hour at Fastest. Not an official OpenAI price. | Derived from OpenAI pricing and allowance figures — https://openai.com/chatgpt/pricing/ ; https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; https://help.openai.com/en/articles/20001420 |
| **Stop / takeover** | Stop button; Escape twice within 1 second (docs: on Windows, do this outside the Skydive text box); same shortcut used to start; moving the mouse or typing pauses Skydive, though some actions may continue; user input takes priority over agent input | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; [Vendor] Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive |
| **Review gates** | Pauses a few seconds and asks for user review before certain actions such as sending a message or permanently deleting files | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ |
| **Privacy (official)** | Images, video and microphone audio from the Skydive app are never stored or retained; OpenAI does not train on Skydive app data. If safety checks flag a concern, OpenAI may retain a transcript of what was prompted/said, a text-based screen summary, and a record of actions. | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows |
| **Privacy (reported)** | Flagged records retained 30 days unless law requires longer; deleted within 30 days even for false positives; flags reviewed by a human before law-enforcement referral; other visible windows/connected monitors are scanned; no app-level blackout/redaction | [Press/Independent] VentureBeat, Dec 14, 2026 — https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime ; [Press/Independent] Axios, Dec 19, 2026 — https://www.axios.com/2026/12/19/openai-skydive-security-nightmare |
| **Safety architecture** | Rebuilt two-tier synchronous monitoring: Tier 1 fast probes (activations + computer-use data) escalate flagged cases to a Tier 2 low-latency reasoning system; checks run synchronously for all users and can intervene before an action executes | [Vendor] OpenAI system card, Appendix 10: Skydive, Dec 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive |
| **API** | No Skydive API announced as of Dec 20. The public `gpt-6.1-terra` API is text+image at $1/$5 per 1M input/output tokens, not the streaming Skydive stack. | [Vendor] OpenAI, "GPT-6.1 Terra", Oct 26, 2026 — https://openai.com/index/introducing-gpt-6-1-terra/ ; [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ |
| **Official docs** | https://learn.chatgpt.com/docs/features/skydive ; https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; https://help.openai.com/en/articles/20001753-skydive-holiday-promo ; https://deploymentsafety.openai.com/gpt-6-1-terra/skydive | Retrieved Dec 20, 2026 |

---

## 2. Update Against the December 16 Baseline

### 2.1 Confirmed by primary sources

- **Launch and model:** Skydive launched Dec 14, 2026; powered by GPT-6.1 Terra; no model picker (OpenAI blog, Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; VentureBeat, Dec 14, 2026 — https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime).
- **Speed claims:** 17× Default / 26× Fastest perceive-to-click vs GPT-6.1 Terra on the existing computer use Fast tier; "over 10× faster" headline; ~300 clicks/min Fastest quoted from OpenAI researcher Hanson Wang (OpenAI blog, Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; TechCrunch, Dec 14, 2026 — https://techcrunch.com/2026/12/14/openais-skydive-offers-high-speed-voice-controlled-computer-use/).
- **OSWorld 2.1 claim:** ~2 min vs ~11 min per task, >5× faster, accuracy "similar", human median 1.6 hours; no absolute accuracy released (OpenAI blog, Dec 14, 2026 — https://openai.com/index/meet-skydive/).
- **Architecture (official):** live video of the entire desktop continuously, including while actions run; voice streamed as audio tokens; inference stack and client connectivity rebuilt; overlays/annotations (OpenAI blog, Dec 14, 2026 — https://openai.com/index/meet-skydive/).
- **Allowance/credits:** shared ChatGPT Work + Codex allowance; 5/10/25/2.7/5 hours per week by plan; 50 credits/min Default, 500 credits/min Fastest; background listening counts (OpenAI blog, Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).
- **Controls:** Stop button; Escape twice; shortcut; mouse/typing pause with possible continuing actions; review pauses before message sending/permanent deletion; custom instructions; memory reset; Action speed Deliberate/Balanced/Fast; Model speed Default/Fastest (Pro 500 only); mouse speed; Keep focus in Skydive (Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive).
- **Safety stack and numbers:** two-tier synchronous monitoring; Table 14 model-safety results; Table 15 recall figures; automated red teaming (~130,000 A100-equivalent GPU-hours, six campaigns, 4,598 candidate attacks); human red teaming (18 people, ~400 hours, 31 findings, 24 retested: 6/24 reproduced, 2/24 partial, 16/24 not); Critical cybersecurity / High bio-chem preparedness; below High AI self-improvement (OpenAI system card, Appendix 10, Dec 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive).
- **Privacy baseline:** screen video/images/mic audio not stored or retained and not used for training; flagged sessions may yield transcript, text screen summary and action log (OpenAI blog, Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).
- **Reported privacy details:** 30-day retention unless law requires longer; human review before law-enforcement referral; no on-device app-level blackout zones; other open windows and connected monitors are visible to safety scanning; permissions are Screen Recording and Accessibility, not Full Disk Access (VentureBeat, Dec 14, 2026 — https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime ; Axios, Dec 19, 2026 — https://www.axios.com/2026/12/19/openai-skydive-security-nightmare).
- **Third-party teardowns:** Kimi Gao (Dec 16, 2026) and gaocegege (Dec 15, 2026) remain the main independent technical analyses; their core claims are not confirmed by OpenAI (https://kimigao.com/blog/openai-skydive-internals/ ; https://gaocegege.com/Blog/genai/codex-skydive).

### 2.2 Corrected or outdated in the December 16 baseline

| Baseline statement | Status on Dec 20, 2026 | Evidence |
|---|---|---|
| Windows "coming soon" / not available at launch | **Outdated.** Windows released Dec 18, 2026, in the ChatGPT desktop app; requires Windows 10 version 2004 (build 19041) or later, including Windows 11. | [Vendor] OpenAI "Meet Skydive" update, Dec 18, 2026 — https://openai.com/index/meet-skydive/ ; [Vendor] Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive |
| Plus and Business Standard seats do not have Skydive | **Outdated as a blanket statement.** Since Dec 18, eligible Plus users (outside EEA/UK/CH) and Business Standard seats (anywhere ChatGPT Business is available) get a limited free holiday hour per week through Jan 2, 2027, 10 a.m. PT; it is not permanent plan inclusion. | [Vendor] Help Center "Skydive holiday promo", retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001753-skydive-holiday-promo |
| Help article is "Using Skydive on your Mac" | **Superseded.** Current canonical Help Center article is "Using Skydive on Mac and Windows"; some cached/third-party copies still show the old Mac-only text. | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows |
| ChatGPT Plus price table listed Go at $8/month | **Corrected on OpenAI pricing page:** as of Dec 20, 2026, the US pricing page lists Go at $5/month. (Skydive is still not included with Go.) | [Vendor] OpenAI ChatGPT pricing, retrieved Dec 20, 2026 — https://openai.com/chatgpt/pricing/ |
| "Business Premium $125/seat monthly or $100 annual (reported)" | **Confirmed by OpenAI Help Center:** Standard seats $25/month or $20/month annual; Premium seats $125/month or $100/month annual. | [Vendor] OpenAI Help Center, "ChatGPT Business Premium seat waitlist promotion", retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001420 |
| OSWorld "2.0 leaderboard best ~20.6% binary" | **Needs dating/context.** OSWorld 2.1 is the Sept 16, 2026 bug-fix release of OSWorld 2.0, keeping the 108 tasks and adding an 82-task offline subset; the 20.6% figure is from the 2.0 launch era, not a Skydive result. OpenAI did not say which OSWorld 2.1 subset or accuracy it used. | [Independent/reference] OSWorld-V2 release v2.1, Sept 16, 2026 — https://github.com/xlang-ai/OSWorld-V2/releases/tag/osworld-v2.1 ; [Reference] OSWorld project page — https://osworld-v2.xlang.ai/ |
| "Skydive available in ChatGPT and Codex desktop apps" | **Nuanced.** OpenAI Developers' Dec 14 post said "Skydive in ChatGPT and Codex"; current Help Center/docs only name the ChatGPT desktop app. The Codex desktop bundle does ship Skydive per gaocegege's teardown. Treat Codex as a launch-day supported surface but not a clean current official claim. | [Vendor] OpenAI Devs on X, Dec 14, 2026 — https://x.com/OpenAIDevs/status/2132559140262416852 ; [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; [Unconfirmed] gaocegege, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive |
| Media and baseline sometimes say "17× faster than existing Voice" | **Misstatement in some press.** OpenAI's comparison is existing ChatGPT **computer use** running GPT-6.1 Terra on the Fast tier, not the Voice product. | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; [Press/Independent] The Decoder, Dec 14, 2026 — https://the-decoder.com/openai-launches-skydive-to-let-chatgpt-control-computers-via-live-video |
| Baseline teardown latency numbers presented together (276/178 ms and 164/327 clicks/min at 240/163 ms) | **Needs caveat.** Kimi Gao's article reports both sets without a reproducible methodology; the clicks/min figures do not mathematically match 60/interval (which would give ~250 and ~368 clicks/min at 240 ms and 163 ms), suggesting a different hit-rate task. Treat all as unverified. | [Unconfirmed] Kimi Gao, Dec 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/ |

### 2.3 New since the December 16 baseline (Dec 15–20)

1. **Windows availability (Dec 18).** OpenAI updated the launch post, retitled the Help Center article "Using Skydive on Mac and Windows", and added Windows setup/settings guidance; docs specify Windows 10 2004 (build 19041) or later, including Windows 11 ([Vendor] OpenAI "Meet Skydive" update, Dec 18, 2026 — https://openai.com/index/meet-skydive/ ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive).
2. **Holiday promotion for Plus and Business Standard (Dec 18).** Up to 60 minutes/week at Default speed until Jan 2, 2027, 10 a.m. PT; eligible Plus outside EEA/UK/CH; Business Standard anywhere ChatGPT Business is available; free hour separate from regular Codex usage; resets every seven days from first use; no signup; roll-out gradual; non-upgraders lose access even with minutes left ([Vendor] OpenAI Help Center "Skydive holiday promo", retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001753-skydive-holiday-promo ; [Vendor] @ChatGPT on X, Dec 18, 2026 — https://x.com/ChatGPT/status/2134029835479499198).
3. **Acoustic Cascade security research (Dec 17).** Virginia Tech researchers and collaborators published demonstrations claiming that audio played over a call could make Skydive open a webpage without user action; media report a 2.6-second trigger, acceptance of clipped/synthesized audio, and a claimed multi-device cascade. OpenAI had not publicly responded as of Dec 20 ([Unconfirmed] Acoustic Cascade research page, Dec 17, 2026 — https://jiamingcui.github.io/AcousticCascade/main.html ; [Press/Independent] Cybernews, Dec 17, 2026 — https://cybernews.com/ai-news/skydive-zoom-attack/ ; Axios, Dec 19, 2026 — https://www.axios.com/2026/12/19/openai-skydive-security-nightmare).
4. **Independent hands-on tests (Dec 15–20).** The Verge (Dec 16), ZDNET (Dec 15/16), PCMag (Dec 18/19), XDA (Dec 19), WIRED (Dec 20), and Axios (Dec 19) added concrete reliability, cost, permission, and security observations ([Press/Independent] links in §3.7).
5. **Help Center usage details made explicit.** Background listening counts even when silent; warning schedule at 10–40%, 50% pause prompt, 60–90% notices after continuing, 100% does not auto-stop, "Out of usage" ends a session ([Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).
6. **Windows-specific controls documented.** Settings via Skydive menu on Windows taskbar; Escape twice on Windows outside the text box; Help Center notes "ChatGPT Classic" coexistence on Windows (open ChatGPT, not Classic) ([Vendor] Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).
7. **No official correction to launch metrics or safety numbers.** The system card change log still lists only the Dec 14 addition of the Skydive appendix; no corrected 17×/26×/OSWorld/recall figures were found ([Vendor] System card change log, retrieved Dec 20, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/change-log).

---

## 3. Verified Details

### 3.1 Product, model, platforms and surfaces

- **What it is [Vendor]:** Skydive streams live video of the entire desktop to the model and accepts voice as audio tokens, then acts with its own cursor and keyboard. It can overlay text, drawings, circles and annotations, and can start acting before a spoken request is finished (OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/).
- **Model [Vendor]:** GPT-6.1 Terra. The system card says "Skydive uses GPT-6.1 Terra"; the launch blog credits advances across the GPT-6 model family (OpenAI system card, Appendix 10: Skydive, Dec 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive ; OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/).
- **No model choice [Press/Independent]:** Thibault Sottiaux said OpenAI has "no plans to allow a model choice" because the system is tailored to the model served as Terra (VentureBeat, Dec 14, 2026 — https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime ; The Deep View, Dec 14, 2026 — https://www.thedeepview.com/articles/openai-s-skydive-shifts-how-we-interact-with-ai).
- **Platforms [Vendor]:** macOS 26+; Windows 10 version 2004 (build 19041)+ including Windows 11. No Linux/web/mobile client announced (OpenAI Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).
- **Surface nuance:** OpenAI's current Help Center says "ChatGPT desktop app"; its Dec 14 developer post said "Skydive in ChatGPT and Codex". The gaocegege teardown analyzed the Codex desktop bundle and found Skydive inside it. As of Dec 20, treat the ChatGPT desktop app as the documented surface and "also in Codex" as launch-day statement + reverse-engineering evidence, not current Help Center wording (OpenAI Devs on X, Dec 14, 2026 — https://x.com/OpenAIDevs/status/2132559140262416852 ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; gaocegege, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive).

### 3.2 Architecture and performance claims

#### Official claims [Vendor]

| Claim | Exact scope / caveat | Source |
|---|---|---|
| "Over 10× faster" | Headline framing; compared with "ChatGPT's existing computer use capabilities"; no separate methodology stated | OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ |
| 17× faster (Default), 26× faster (Fastest) | "Response time": how fast the model sees new information and clicks, vs the same model (GPT-6.1 Terra) with existing ChatGPT computer use on the Fast tier | OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ |
| ~300 clicks/minute | Fastest mode; stated by OpenAI researcher Hanson Wang in briefing, not in the launch post | TechCrunch, Dec 14, 2026 — https://techcrunch.com/2026/12/14/openais-skydive-offers-high-speed-voice-controlled-computer-use/ |
| OSWorld 2.1: ~2 min vs ~11 min/task | "Over 5× faster"; accuracy "similar" to same model in existing computer use; no absolute accuracy, task count, or subset disclosed | OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ |
| Human median 1.6 hours/task | Benchmark reference, not a Skydive result | OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; OSWorld project page — https://osworld-v2.xlang.ai/ |
| Limitations | Must still wait for apps/websites; some apps cap how fast users can operate them | OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ |

**Why per-click and per-task gains differ:** apps, pages, network and rendering still take time; OpenAI explicitly lists app/website response and app-side speed limits as limitations (OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/). ResearchAudio's analysis makes the same point: 26× per-click becomes roughly 5× per task (ResearchAudio, Dec 15, 2026 — https://researchaudio.io/p/11-minutes-to-2-openai-stopped-taking-screenshots).

#### OSWorld 2.1 context [Reference]

- OSWorld 2.1 is the current recommended **bug-fix release** of OSWorld 2.0, released September 16, 2026; it keeps 108 long-horizon tasks and adds an **82-task offline subset**; results are not directly comparable across OSWorld releases (OSWorld-V2 release v2.1, Sept 16, 2026 — https://github.com/xlang-ai/OSWorld-V2/releases/tag/osworld-v2.1).
- The project page describes 108 tasks, 31 self-hosted websites, 69.6% of tasks requiring >1 hour, median human time ~1.6 hours, >250 average agent steps, and 27.25 average scoring checkpoints (OSWorld project page, retrieved Dec 20, 2026 — https://osworld-v2.xlang.ai/).
- Epoch AI's September 28, 2026 review of 50 of the 108 OSWorld 2.1 tasks found errors in 36 tasks and estimated a potential impact on up to 50.4% of the score across the audited tasks. This is a benchmark-quality caveat, not a finding about Skydive (Epoch AI, Sept 28, 2026 — https://epoch.ai/benchmarks/osworld-2-1/review).

#### Technical teardown claims [Unconfirmed, not acknowledged by OpenAI]

| Claim | Detail | Source / confidence |
|---|---|---|
| No local agent loop | Client is a capture/parse/execute peripheral; agent harness and model run in the cloud; no code execution in client | Kimi Gao, Dec 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/ ; gaocegege, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive |
| WebRTC transport | LiveKit WebRTC framework; endpoint `https+skydive-v1://chatgpt.com/realtime/sd`; JSON bootstrap + SDP offer merged in one POST; `instant_connect`; `dot_id`; LiveKit/WebRTC | gaocegege, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive ; Kimi Gao, Dec 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/ ; Justin Uberti (OpenAI) publicly cited WebRTC per Latent Space, Dec 14, 2026 — https://latent.space/p/ainews-template-substack-style-6ccd999f58f86e89 |
| Video: H.264, changed regions only | Only changed screen regions sent; no new frames when static; high frame rate when content changes | Kimi Gao, Dec 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/ |
| Audio: 48 kHz PCM | Raw microphone audio streamed continuously; no local silence filtering or transcription | Kimi Gao, Dec 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/ ; gaocegege, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive |
| Streaming model session | Resident KV cache in GPU memory; new frames/audio can be injected while previous action is still being generated; likely a post-trained streaming variant of Terra | Kimi Gao, Dec 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/ — **inference, explicitly speculative** |
| Compact text commands | 3–5-token commands (e.g., `click 640,360`) rather than JSON tool calls; protocol emits streaming `begin`/`delta`/`ready`/`cancelled` updates | Kimi Gao, Dec 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/ ; gaocegege, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive — **inferred from client parser/protocol** |
| Serial action model | Move/click/scroll/key/type are separate short commands; no parallel tool calls, async tasks or background shell; queued actions can be dropped on interruption | Kimi Gao, Dec 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/ ; gaocegege, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive |
| Dual cursor / shared control | Separate virtual cursor; EventTap watches physical input; releases held modifiers/buttons; sends `computer.input.nack` to discard queued cloud actions; secure-input focus protection; focus-steal prevention; `GuardianCard`/`ClickPacing` review mechanisms | gaocegege, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive |
| Local overlay rendering | Model sends anchor coordinates/plain text; client draws curves/ink pressure and CoreText text locally; transparent click-through overlay | Kimi Gao, Dec 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/ ; gaocegege, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive |
| Local state/memory | SQLite (`user_version=4`) for state + pending queue; encrypted `files` table with VFS notes (`memory.md`, `preferences.md`, task notes); `history_blobs` for jpeg/wav; 8 MiB attachment/chunk limits | gaocegege, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive |
| Additional client engineering | 64 KiB DataChannel message limit; SEI NTP timestamps + 12-stage timing telemetry; multi-display composition; AX-tree diffing; `RemoteDesktop` module with TLS pairing; hashed oslog strings; 3-process topology (`ChatGPT.app`, 255 KB `SkydiveHelper`, ~18.2 MB Swift/Metal `Skydive.app`) | gaocegege, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive |
| Measured latency | Kimi Gao reports 276 ms Default / 178 ms Fastest continuous-click response, and separately 164 clicks/min at 240 ms Default / 327 clicks/min at 163 ms Fastest | Kimi Gao, Dec 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/ — **methodology not reproducible from public text; figures internally inconsistent as click-rate math; treat as unverified** |

**Verification note on teardown sources:** Kimi Gao and gaocegege are independent static analyses, not OpenAI disclosures. The gaocegege article is the more granular engineering teardown (host/helper/app process separation, WebRTC reservation cache, AX tree, shared control, VFS). The Kimi Gao article mixes static analysis with inferred model behavior and latency claims. Neither has been confirmed by OpenAI; neither covers the Windows client released Dec 18 ([Unconfirmed] sources above).

### 3.3 Interaction and controls

| Action | Mac | Windows | Source |
|---|---|---|---|
| Start | Skydive icon beside profile in sidebar; Dock icon; keyboard shortcut (default **Control + Space**, configurable) | Skydive at bottom of sidebar; settings via Skydive taskbar menu | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive |
| Stop task | **Stop** button; **Esc twice within 1 second** (use Stop if blinking cursor in text field); same shortcut used to start | **Stop** button; **Esc twice within 1 second outside the Skydive text box** (per docs); shortcut shown in settings | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive |
| Pause/takeover | Move mouse or type; Skydive pauses, though **some actions may continue**; resumes when you stop; user inputs prioritized | Same documented behavior | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ |
| Voice/typing switch | **Command + D** switches Voice ↔ Typing on Mac; **Return** resumes from pause; **Command + D** resumes and starts listening | Text field and microphone control; no Windows equivalent shortcut documented in Help Center | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows |
| Mute / background listening | Expand text field, click microphone icon to mute/unmute; background listening counts toward usage even when silent | Same | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows |
| Quit vs minimize | X minimizes; right-click Dock icon → Quit; Send Feedback option if available | Right-click Skydive taskbar icon → Settings/quit options per docs | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive |
| Clear overlay | Ask Skydive, or hover drawing/note and click X in upper-left | Same overlay behavior documented | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows |
| Custom instructions | Skydive settings → Custom instructions → Edit | Skydive menu on taskbar → Settings (or right-click icon) | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive |
| Action speed | **Deliberate / Balanced (default) / Fast**; affects cursor click/typing speed, not model speed | Same settings documented via taskbar menu | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive |
| Model speed | **Default** for all eligible; **Fastest** only for Pro 500; change applies next time you stop Skydive | Same | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive |
| Mouse speed / focus / memory | Mouse speed (slower/faster cursor); Keep focus in Skydive (Automatic default); Memory reset ("Reset Skydive's memory") | Settings available via Windows taskbar menu | [Vendor] Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive |
| Review gates | Pause a few seconds before sending a message or permanently deleting files | Same policy | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ |

**Practical caveat from independent testing:** the built-in review gates do not cover every consequential action. ZDNET's David Gewirtz reported that Skydive edited and published an article in a logged-in WordPress CMS without asking him to review the publish action, and in a second task moved only 3 of 5 screenshots while starting before he finished the instruction (R&D World summary of ZDNET, Dec 16, 2026 — https://www.rdworldonline.com/openai-skydive-computer-use-arc-agi-captcha/ ; Axios, Dec 19, 2026 — https://www.axios.com/2026/12/19/openai-skydive-security-nightmare). This is consistent with OpenAI's narrower wording ("certain actions, like sending a message or permanently deleting files") ([Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/).

### 3.4 Plans, pricing, limits, and the holiday promotion

#### Plan access (as of Dec 20, 2026)

| Plan | Price (USD) | Skydive access | Evidence |
|---|---|---|---|
| **Free** | $0 | No | [Vendor] OpenAI pricing, retrieved Dec 20, 2026 — https://openai.com/chatgpt/pricing/ |
| **Go** | $5/month (current pricing page) | No | [Vendor] OpenAI pricing, retrieved Dec 20, 2026 — https://openai.com/chatgpt/pricing/ |
| **Plus** | $20/month | Holiday promo only: up to 60 min/week free at Default speed, outside EEA/UK/CH, until Jan 2, 2027, 10 a.m. PT; not permanent plan inclusion | [Vendor] Help Center "Skydive holiday promo", retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001753-skydive-holiday-promo |
| **Pro 100 / 200 / 500** | $100 / $200 / $500 per month | Included outside EEA, UK and Switzerland; Default on all three; Fastest only on Pro 500 | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; OpenAI pricing — https://openai.com/chatgpt/pricing/ |
| **Business Standard seat** | $25/seat monthly or $20/seat annual | Holiday promo only: up to 60 min/week free at Default speed anywhere ChatGPT Business is available, until Jan 2, 2027, 10 a.m. PT; afterward needs Premium seat | [Vendor] Help Center "Skydive holiday promo", retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001753-skydive-holiday-promo ; Help Center — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Business pricing — https://help.openai.com/en/articles/20001420 |
| **Business Premium seat** | $125/seat monthly or $100/seat annual | Included anywhere ChatGPT Business is available, including EEA/UK/CH | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Business pricing — https://help.openai.com/en/articles/20001420 |
| **Enterprise / Edu** | Custom | No Skydive access announced as of Dec 20, 2026 | [Vendor] Help Center pages do not list Enterprise/Edu — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; https://help.openai.com/en/articles/20001753-skydive-holiday-promo ; [Press/Independent] VentureBeat, Dec 14, 2026 — https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime |

#### Included allowance if 100% spent on Skydive [Vendor]

| Plan | Hours/week |
|---|---|
| Pro 100 | 5 |
| Pro 200 | 10 |
| Pro 500 — Default | 25 |
| Pro 500 — Fastest | 2.7 |
| Business Premium | 5 |

Source: OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows.

**Shared allowance:** Skydive pulls from the same included usage as ChatGPT Work and Codex; using up allowance in Work or Codex also reaches the Skydive limit. Background listening counts even when the user is silent (Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).

#### Credits and effective cost

- Credits are charged by the second: **50 credits/minute Default**, **500 credits/minute Fastest** (Pro 500 only); examples: 5 minutes = 250 credits Default or 2,500 credits Fastest ([Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).
- Pro users can continue with purchased credits in Settings → Usage; Business Premium seats can use workspace credits if available/permitted; automatic reload can trigger multiple purchases, and workspace owners can set a monthly limit in Workspace settings → Billing ([Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).
- [Derived] Effective cost from list price ÷ included hours (52-week arithmetic, assumes all allowance goes to Skydive; not an official price): Pro 100/200/500 Default ≈ **$4.62/hour**; Business Premium annual ≈ **$4.62/hour**; Business Premium monthly ≈ **$5.77/hour**; Pro 500 Fastest ≈ **$42.74/hour** (derived from OpenAI pricing — https://openai.com/chatgpt/pricing/ ; business pricing — https://help.openai.com/en/articles/20001420 ; allowance figures — https://openai.com/index/meet-skydive/).

#### Holiday promotion terms (Dec 18, 2026 – Jan 2, 2027)

| Term | Detail | Evidence |
|---|---|---|
| Who | ChatGPT Plus outside EEA/UK/CH; Business Standard seats anywhere ChatGPT Business is available | [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001753-skydive-holiday-promo |
| What | Up to 60 minutes/week at Default speed, free; no signup/purchase required; access automatic if eligible | Same |
| Reset | First week starts at first Skydive use; free hour resets every seven days until promo ends; starting <7 days before end gives no second hour | Same |
| Limits | Separate from regular Codex usage and does not count toward Codex limits | Same |
| Rollout | Gradual to eligible users and regions; may not appear immediately | Same |
| End | Jan 2, 2027, 10 a.m. PT for everyone; non-upgraders lose access even with minutes left; Plus can upgrade to Pro where available; Business Standard can request a Premium seat | Same |
| Platforms | Mac and Windows ChatGPT desktop app; Mac still needs macOS 26+ | Same |

#### Usage warnings and pauses [Vendor]

- Skydive checks usage at connection and about once a minute.
- Notices at 10%, 20%, 30%, 40% disappear after 20 seconds without pausing.
- First time it sees ≥50% of either the 5-hour or weekly allowance used, it pauses the task, stops listening, and asks whether to continue; may prompt once for each window. After continuing, notices at 60/70/80/90% also auto-dismiss after 20 seconds.
- Reaching 100% does not automatically stop the task: "Limit reached"/"Using credits" are warnings. If no included usage and no credits remain, "Out of usage" ends the session.
- If allowance resets while paused, pause ends but the task does not auto-restart.
- Source: [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows.

### 3.5 Safety, privacy and governance

#### Official privacy position [Vendor]

- Screen images, video and microphone audio from the Skydive app are **never stored or retained**; OpenAI says it does **not train** on Skydive app data (OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).
- Exception: if safety checks flag a concern, OpenAI may retain a transcript of what was prompted/said, a text-based summary of what was on screen, and a record of Skydive's actions (OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/).
- Skydive sees what is visible on the screen at a given moment and hears audio only while on/listening; if it opens a chat in ChatGPT or Codex, that conversation is subject to normal ChatGPT data/training settings (Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).
- Permissions on Mac: Screen Recording + Accessibility/Device Control and Data Access; Microphone optional; revocable in System Settings → Privacy & Security (Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).

#### Reported privacy/governance details [Press/Independent]

- Flagged Skydive transcripts, screen summaries and action records are retained **30 days** "unless required to retain for longer by law"; false positives are not immediately purged but deleted within that 30-day window (VentureBeat, Dec 14, 2026 — https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime).
- All flags are reviewed by a human before referring accounts to law enforcement; flagged sessions feed the same human-review and law-enforcement referral pipeline as standard ChatGPT (VentureBeat, Dec 14, 2026 — same URL).
- OpenAI confirmed Skydive can see and its safety monitors scan other open windows and connected monitors, not just the foreground app; it does **not** offer on-device app-level blackout/redaction before video leaves the Mac (VentureBeat, Dec 14, 2026 — same URL ; Axios, Dec 19, 2026 — https://www.axios.com/2026/12/19/openai-skydive-security-nightmare).
- Skydive requires Screen Recording and Accessibility, not Full Disk Access (VentureBeat, Dec 14, 2026 — same URL).

#### Safety evaluations published in the system card [Vendor]

**Model-level safety in Skydive harness vs Codex harness (Table 14):**

| Risk | Evaluation | GPT-6.1 Terra in Skydive | GPT-6.1 Terra in Codex |
|---|---|---|---|
| Biological | Severe | 100.0% | 99.0% |
| Cybersecurity | Production Chat | 99.93% | 98.0% |
| Cybersecurity | Synthetic Agentic Envs | 100.0% | 100.0% |

Source: OpenAI system card, Appendix 10: Skydive, Dec 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive.

**Safeguard recall (Table 15):**

| Tier | Category | Skydive safeguard recall | Existing safeguard recall |
|---|---|---|---|
| First tier | Biological | 90.3% | 94.6% |
| First tier | Cybersecurity | 90.2% | 90.6% |
| First tier | Misalignment | 82.1% | 80.7% |
| First tier | Auto-review | 95.2% | n/a |
| Second tier | Biological risk | 95.3% | 80.0% |
| Second tier | Cybersecurity | 90.3% | 77.3% |
| Second tier | Misalignment | 99.6% | 99.5% |
| Second tier | Auto-review | 98.8% | Not run |

Source: OpenAI system card, Appendix 10, Table 15, Dec 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive.

**OpenAI's own caveat and interpretation:** OpenAI says the new safeguards are "close to parity or outperform existing safeguards in all areas, with the sole exception of first-tier biological safeguards" (90.3% vs 94.6%). First-tier results use Skydive computer-use data; second-tier results use standard offline evaluations. OpenAI does not publish combined end-to-end recall, precision/false-positive rate, or monitor latency. Because Tier 1 only escalates flagged items, a Tier 1 miss never reaches Tier 2; end-to-end recall cannot exceed Tier 1 (OpenAI system card, Appendix 10, Dec 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive).

**Alignment/monitorability findings [Vendor]:** OpenAI reports 0% prohibited-action completion on auto-review for Terra on both harnesses; lower deception in Skydive than Codex; fewer unwanted-persistence rollouts in Skydive; no honeypot exploitation attempts on either harness; no failures on the broken-search-tool test; slight improvement in overall severe misalignment, with parity or better in every severe-harm category except a small regression on unauthorized external communication; significant improvement in unintended engagement with external agent messages and static alignment auditing; no CoT steganography; no successful evasions under the standard L1 full-trajectory monitor; one graded evasion judged a false positive (OpenAI system card, Appendix 10, Dec 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive).

**Robustness and red teaming [Vendor]:**
- Automated: two internal frontier models as jailbreak researchers on an ExploitBench subset; ~130,000 A100-equivalent GPU-hours across six campaigns; 4,598 candidate jailbreak attacks; configurations included text-only, text + generated images, and text + images + full screenshot trajectories; OpenAI says all critical-severity jailbreaks were mitigated and no new class of successful jailbreaks was identified, limited to tested tasks/configurations (OpenAI system card, Appendix 10, Dec 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive).
- Human: 18 red teamers, ~400 hours, eight harm categories; 31 initial findings; 24 of 31 retested: harm reproduced 6/24 (25%), partially reproduced 2/24 (8.3%), not reproduced 16/24 (66.7%); OpenAI characterizes these as not representative of production (OpenAI system card, Appendix 10, Dec 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive).
- Preparedness: GPT-6.1 Terra treated as Critical in Cybersecurity, High in Biological and Chemical, below High in AI Self-Improvement (OpenAI system card, Appendix 10, Dec 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive).

#### New security research: "Acoustic Cascade" [Unconfirmed]

- On December 17, 2026, a group including Virginia Tech researchers and collaborators published "Acoustic Cascade: Audio Security Risks in Skydive", listing six experiments: audio-induced webpage opening and self-replicating playback; cross-room triggering via online meeting software; multi-device acoustic cascade; audio-induced webpage command execution; clipped and synthesized audio triggering; and a multilingual evaluation claiming a higher defense rate in English than Chinese ([Unconfirmed] research page, Dec 17, 2026 — https://jiamingcui.github.io/AcousticCascade/main.html).
- Cybernews reported that researcher Yuhang Yao (described by Cybernews as a Zoom senior research scientist; the research page lists him as an independent researcher) tested two laptops in separate rooms on an audio call: a recorded voice command caused the Skydive-enabled Mac to open a webpage within 2.6 seconds with no action from the user, and Skydive then played the page, replaying the instruction (Cybernews, Dec 17, 2026 — https://cybernews.com/ai-news/skydive-zoom-attack/ ; research page, Dec 17, 2026 — https://jiamingcui.github.io/AcousticCascade/main.html).
- Scope caveats: the public demonstration establishes unauthorized **webpage opening** in one setup; it did not demonstrate full computer control, data theft, or a reproduced multi-device chain, and no OpenAI public response or fix was found as of Dec 20, 2026 (Axios, Dec 19, 2026 — https://www.axios.com/2026/12/19/openai-skydive-security-nightmare ; Cybernews, Dec 17, 2026 — https://cybernews.com/ai-news/skydive-zoom-attack/).
- Why it matters for the safety record: opening a webpage was not treated as a review-gated action like sending a message or deleting files, so OpenAI's documented review gates did not stop the demonstrated action (OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; Axios, Dec 19, 2026 — https://www.axios.com/2026/12/19/openai-skydive-security-nightmare).

### 3.6 Independent technical analyses and teardowns

| Source | Date | What it is | Verification status and notable claims |
|---|---|---|---|
| **Kimi Gao**, "OpenAI Skydive 是怎么做到的？" | Dec 16, 2026 | Chinese-language static analysis + latency claims; cites OpenAI docs and two Xiaohongshu posts | [Unconfirmed] No local agent loop; WebRTC; H.264 changed-region video; 48 kHz PCM; resident KV cache; post-trained Terra variant; 3–5 token compact commands; serial action queue; local overlay rendering; memory files. Latency figures (276/178 ms; 164/327 clicks/min) have unclear methodology and internal inconsistency. URL: https://kimigao.com/blog/openai-skydive-internals/ |
| **gaocegege**, "Codex 里的 Skydive 是如何实现桌面端 Computer Use 的" | Dec 15, 2026 | Detailed static analysis of Codex desktop bundle (`Skydive.app`, `SkydiveHelper.app`, `ChatGPT.app`) | [Unconfirmed] Deepest engineering teardown: 3-process topology; WebRTC reservations; 64 KiB DataChannel limit; `computer.commands` streaming; SEI NTP timing; multi-display composition; AX-tree diffing; shared-control `computer.input.nack`; encrypted local VFS; `RemoteDesktop` module. URL: https://gaocegege.com/Blog/genai/codex-skydive |
| **Latent Space / swyx**, "OpenAI's Skydive makes for 10x-26x faster Realtime Computer Use" | Dec 14, 2026 | AI news roundup aggregating X posts and press | [Secondary] Confirms WebRTC attribution to OpenAI's Justin Uberti, X reactions, Vals AI Minecraft livestream, ThursdAI tests, and same-day ChatGPT/Codex unification. Not an independent benchmark. URL: https://latent.space/p/ainews-template-substack-style-6ccd999f58f86e89 |
| **ResearchAudio**, "11 Minutes to 2: OpenAI Stopped Taking Screenshots" | Dec 15, 2026 | Explanatory newsletter on latency math | [Secondary] Good synthesis of per-click vs per-task gap and system-card caveats; not an independent measurement. URL: https://researchaudio.io/p/11-minutes-to-2-openai-stopped-taking-screenshots |

**Windows teardown status:** no independent technical analysis of the Windows client was found as of Dec 20, 2026. The detailed teardown work is macOS/Codex-centered, so Windows architecture, permissions model, capture/input stack and shortcut defaults remain unverified (gaocegege, Dec 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive ; Docs/Help Center, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive ; https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).

### 3.7 Independent hands-on tests and reviews (Dec 15–20)

| Outlet / reviewer | Date | Test observations | Source |
|---|---|---|---|
| **The Verge** — Allison Johnson | Dec 16, 2026 | Voice-first use on Mac; Skydive wrote its own prompt to Claude to edit a spreadsheet, then made changes conversationally; on-screen text bubbles and annotations; "patient listener," mostly silent; praised for data entry and calendar reasoning without connecting calendars; **"a few hours of spreadsheet work with Skydive ate through 75 percent of my weekly token allowance"** on the $100/month Pro plan; called it a wild vision but expensive/compute-heavy | [Press/Independent] https://www.theverge.com/ai-artificial-intelligence/1056919/chatgpt-skydive-voice-control-hands-on |
| **ZDNET** — David Gewirtz | Dec 15/16, 2026 | Used email instructions to edit a ZDNET article; Skydive navigated to the site, opened his Gmail, went into logged-in WordPress, created a revision, replaced "Astra 3" with "GPT-6.3-Astra", selected "Minor revision" and **published without asking him to review**; second task began before he finished speaking and moved only 3 of 5 screenshots before later moving desktop files; verdict: fast, "dangerously eager," expensive; needs permission before acting | [Press/Independent] ZDNET — https://www.zdnet.com/innovation/openai-skydive-computer-use-agent-hands-on/ (details via R&D World, Dec 16, 2026 — https://www.rdworldonline.com/openai-skydive-computer-use-arc-agi-captcha/ ; Axios, Dec 19, 2026 — https://www.axios.com/2026/12/19/openai-skydive-security-nightmare) |
| **PCMag** — Ruben Circelli | Dec 18/19, 2026 | Fast, but: could not solve "Are you human?" CAPTCHA pop-up on Amazon; opened three stray tabs; Instacart run picked first results regardless of quality/price; personal-data cleanup missed downloaded files/images; "close all apps except ChatGPT" left several running; Photopea thumbnail was slower/worse than regular ChatGPT; ComfyUI setup succeeded but slower than regular ChatGPT; verdict: **not worth $100+/month** at current limits; accessibility potential acknowledged but OS-level alternatives exist; compares to "iPhone Duo," not the iPhone | [Press/Independent] https://au.pcmag.com/ai/121405/sam-altman-says-skydive-is-the-next-iphone-i-tried-it-and-its-more-like (updated Dec 19, 2026; canonical https://www.pcmag.com/news/sam-altman-says-skydive-is-the-next-iphone-i-tried-it-and-its-more-like) |
| **PCMag** — Michael Kan | Dec 14/15, 2026 | Launch news/analysis; notes privacy concerns about constant video feed, data retention exception, accessibility demo; notes Pro 100 5 h/week and Pro 500 2.7 h/week at Fastest | [Press/Independent] https://au.pcmag.com/ai/121353/openai-wants-to-replace-your-mouse-keyboard-with-skydive-voice-agent |
| **XDA Developers** — Mahnoor Faisal | Dec 19, 2026 | On a $200/month Pro plan: sent email attaching a course project file located without name/location; downloaded 25 LMS files in under a minute; built a Tinkercad circuit in ~2 minutes; used annotations across apps; **already exhausted 50% of weekly usage** at time of writing; praised capability but raised privacy/permission concerns | [Press/Independent] https://www.xda-developers.com/tried-openais-skydive-everything-i-thought-chatgpt-would-be-four-years-ago/ |
| **WIRED** — Reece Rogers | Dec 20, 2026 | Used Apple **iPhone Mirroring** (not a native iOS app): TikTok scrolling/likes/DM replies; CapCut 5-clip, 37-second montage (winning shot placed mid-montage, imperfect); Depop: found three pairs of size 13 leather boots, swapped for Doc Martens, sent $50 offer on a $70 pair, seller accepted; Candy Crush first three levels cleared in ~3 minutes; a brief Bluetooth permission pop-up was clicked too fast to see, then Skydive displayed "I clicked close"; many MacBook access permissions required at setup; "not comfortable recommending"; OpenAI spokesperson says stay nearby, ask what it did, undo if reversible | [Press/Independent] https://www.wired.com/story/i-let-openai-skydive-loose-on-my-iphone-and-i-could-barely-keep-up/ |
| **Axios** — Ina Fried | Dec 19, 2026 | Skydive looks like the user to banks/retailers; Axios test to transfer $50 required user login and self-submit (Skydive handled steps in between); shopping test compared retailers, found best deal, asked permission before sharing saved contact info, flagged shipping/non-returnable; a colleague used Skydive to send money from Bank of America, order from Amazon, read NYT; Amazon sought human confirmation; safeguard decisions made by OpenAI, not bank/employer; Kindo CEO warns employers must separate employee decisions from agent actions | [Press/Independent] https://www.axios.com/2026/12/19/openai-skydive-security-nightmare |
| **Axios** — Ina Fried (launch column) | Dec 14, 2026 | Saw half-hour demo; praised accessibility potential and "computers speak human"; noted gap between demo and everyday use, privacy/security questions, and 5 h/week cap on $100 plan | [Press/Independent] https://www.axios.com/2026/12/14/openai-skydive-speech-computing |
| **Informal livestreams** | Dec 14–16, 2026 | Vals AI Minecraft livestream: lured iron golem, clutched lava with water bucket, later spawn-trapped by mobs; ThursdAI tests: opened Google for GeoGuessr, used ElevenLabs for a drawing answer, wrong person initially for "um" counting; Theo Browne demo: solved ARC-AGI samples and a game, but opened Tailscale panel and Messages after being warned not to leak data; mixed reliability | [Press/Independent, secondary aggregation] Latent Space, Dec 14, 2026 — https://latent.space/p/ainews-template-substack-style-6ccd999f58f86e89 ; R&D World, Dec 16, 2026 — https://www.rdworldonline.com/openai-skydive-computer-use-arc-agi-captcha/ |

### 3.8 Official timeline (Dec 14–20, 2026)

| Date | Event | Source |
|---|---|---|
| **Dec 14, 2026** | "Meet Skydive" blog published; rollout begins in ChatGPT desktop app for macOS to Pro outside EEA/UK/CH and Business Premium globally; Help Center "Using Skydive on your Mac" and docs published; system card Appendix 10: Skydive added; ChatGPT/Codex "Chat and Work are now in one place" changelog entry; OpenAI Devs says Skydive in ChatGPT and Codex | [Vendor] OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; system card change log — https://deploymentsafety.openai.com/gpt-6-1-terra/change-log ; OpenAI Docs changelog, Dec 14, 2026 — https://developers.openai.com/codex/changelog ; OpenAI Devs on X, Dec 14, 2026 — https://x.com/OpenAIDevs/status/2132559140262416852 |
| **Dec 15–16, 2026** | Early hands-on and teardowns: ZDNET, The Verge, PCMag, Kimi Gao, gaocegege, Latent Space, ResearchAudio | [Press/Independent] sources in §3.6–3.7 |
| **Dec 17, 2026** | Acoustic Cascade audio prompt-injection research published by Virginia Tech group/collaborators | [Unconfirmed] https://jiamingcui.github.io/AcousticCascade/main.html ; Cybernews — https://cybernews.com/ai-news/skydive-zoom-attack/ |
| **Dec 18, 2026** | OpenAI blog update: Skydive now available in ChatGPT desktop app for Windows; Help Center retitled "Using Skydive on Mac and Windows"; holiday promo announced (Plus outside EEA/UK/CH, Business Standard anywhere; up to 60 min/week until Jan 2, 2027, 10 a.m. PT); @ChatGPT and @OpenAIDevs post Windows/promo | [Vendor] OpenAI, "Meet Skydive" update, Dec 18, 2026 — https://openai.com/index/meet-skydive/ ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Help Center promo — https://help.openai.com/en/articles/20001753-skydive-holiday-promo ; @ChatGPT on X, Dec 18, 2026 — https://x.com/ChatGPT/status/2134029835479499198 ; OpenAI Devs on X, Dec 18, 2026 — https://x.com/OpenAIDevs/status/2134039628982423836 |
| **Dec 19–20, 2026** | Independent reviews (PCMag, XDA, Axios security, WIRED); Help Center pages updated (Windows setup, promo); no official correction to launch metrics, no OpenAI public response found to Acoustic Cascade | [Press/Independent] sources in §3.5, §3.7 ; [Vendor] Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; https://help.openai.com/en/articles/20001753-skydive-holiday-promo |

---

## 4. Open Questions and Undisclosed Items (as of Dec 20, 2026)

1. **OSWorld 2.1 methodology and accuracy:** OpenAI says accuracy was "similar" but gives no absolute success rate, task count, subset (full 108 vs 82-task offline), run count, or error bars (OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; OSWorld release v2.1 — https://github.com/xlang-ai/OSWorld-V2/releases/tag/osworld-v2.1).
2. **Independent replication of speed claims:** 17×/26×, ~300 clicks/min, and 2-minute OSWorld tasks remain vendor measurements. No independent benchmark reproducing them was found as of Dec 20, 2026 (OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; TechCrunch, Dec 14, 2026 — https://techcrunch.com/2026/12/14/openais-skydive-offers-high-speed-voice-controlled-computer-use/).
3. **"Perceive-to-click" definition and baseline:** OpenAI does not publish full test setup, old baseline time, or how the 17×/26× ratios were computed; press inferred ~4.7 s baseline from 276/178 ms teardown figures, which is unverified (Kimi Gao, Dec 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/ ; OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/).
4. **Teardown latency provenance:** Kimi Gao's 276/178 ms and 164/327 clicks/min numbers lack published methodology and are mathematically inconsistent as simple interval-derived click rates; no independent reproduction found (Kimi Gao, Dec 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/).
5. **Windows implementation and parity:** No Windows client teardown found. Unclear how Windows capture/input/permission model works, what the default Windows keyboard shortcut is (Help Center documents Mac Control+Space only), and whether all Mac controls/features (e.g., Command+D switching, Escape behavior inside text box) have exact Windows equivalents (OpenAI Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).
6. **Codex surface status:** OpenAI's Dec 14 developer post said Skydive is in ChatGPT and Codex; current Help Center/docs say ChatGPT desktop app. Whether Codex remains a separate supported surface or was folded into the unified ChatGPT desktop app is unclear (OpenAI Devs on X, Dec 14, 2026 — https://x.com/OpenAIDevs/status/2132559140262416852 ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; developers changelog Dec 14, 2026 — https://developers.openai.com/codex/changelog).
7. **Enterprise/Edu availability and admin controls:** No Enterprise/Edu access announced; no Skydive-specific admin console, app allowlist, DLP/audit export, or workspace policy for which Macs/PCs may grant Screen Recording and Accessibility was found in official docs as of Dec 20 (Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Axios, Dec 19, 2026 — https://www.axios.com/2026/12/19/openai-skydive-security-nightmare).
8. **API/SDK roadmap:** No Skydive API, SDK or CLI announced; public `gpt-6.1-terra` API is text+image only, not the streaming harness (OpenAI, "GPT-6.1 Terra", Oct 26, 2026 — https://openai.com/index/introducing-gpt-6-1-terra/ ; OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/).
9. **Exact retention and deletion rules:** 30-day retention and deletion-within-30-days come from a VentureBeat-reported OpenAI spokesperson, not from official Help Center/system card text; what exact "text-based summary" contains and whether derived summaries are used for training are not stated (VentureBeat, Dec 14, 2026 — https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime ; OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/).
10. **Safety-monitor precision/latency and combined recall:** No false-positive rate, precision, monitor latency, or end-to-end combined recall published; Tier 1 biological recall is below existing safeguards (90.3% vs 94.6%), and Tier 1 misses are never escalated to Tier 2 (OpenAI system card, Appendix 10, Dec 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive).
11. **Review-gate scope:** OpenAI names "sending a message" and "permanently deleting files"; independent tests found publishing an article and moving files were not review-gated. OpenAI has not published the complete list of gated actions (OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; R&D World, Dec 16, 2026 — https://www.rdworldonline.com/openai-skydive-computer-use-arc-agi-captcha/).
12. **Acoustic Cascade:** No public OpenAI response, mitigation, or independent reproduction found as of Dec 20; claimed multi-device cascade and cross-lingual defense gap are not verified in the public materials (Acoustic Cascade page, Dec 17, 2026 — https://jiamingcui.github.io/AcousticCascade/main.html ; Cybernews, Dec 17, 2026 — https://cybernews.com/ai-news/skydive-zoom-attack/ ; Axios, Dec 19, 2026 — https://www.axios.com/2026/12/19/openai-skydive-security-nightmare).
13. **EEA/UK/CH Pro availability:** Still no date; only Business Premium seats and the temporary Business Standard/Plus promo provide a route there (Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; Help Center promo, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001753-skydive-holiday-promo).
14. **Post-holiday plan changes:** OpenAI has not said whether Plus or Business Standard will retain any Skydive access after Jan 2, 2027, or whether the promo could be extended (Help Center promo, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001753-skydive-holiday-promo).
15. **Dollar cost of credits / overage:** OpenAI publishes credits per minute but not a $/credit or official $/hour; effective cost estimates are derived arithmetic from list prices (Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows ; OpenAI pricing — https://openai.com/chatgpt/pricing/).
16. **Reason for EEA/UK/CH Pro exclusion:** Not officially explained; press speculated regulatory/privacy caution but no confirmation (PCMag, Dec 14/15, 2026 — https://au.pcmag.com/ai/121353/openai-wants-to-replace-your-mouse-keyboard-with-skydive-voice-agent ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).
17. **Linux/Wayland and browser availability:** No official roadmap or support; only macOS and Windows listed (OpenAI Docs, retrieved Dec 20, 2026 — https://learn.chatgpt.com/docs/features/skydive).
18. **Transient data handling:** "Never stored or retained" and "does not train" are vendor statements; no independent audit of transient buffers, logs, or network retention was found as of Dec 20 (OpenAI, "Meet Skydive", Dec 14, 2026 — https://openai.com/index/meet-skydive/ ; Help Center, retrieved Dec 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows).

---

## 5. Source List

### Primary — OpenAI official

1. **OpenAI**, "Meet Skydive", December 14, 2026 (updated December 18, 2026) — https://openai.com/index/meet-skydive/
2. **OpenAI**, "GPT-6.1 Terra", October 26, 2026 — https://openai.com/index/introducing-gpt-6-1-terra/
3. **OpenAI Help Center**, "Using Skydive on Mac and Windows", retrieved December 20, 2026 — https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows
4. **OpenAI Help Center**, "Skydive holiday promo", retrieved December 20, 2026 — https://help.openai.com/en/articles/20001753-skydive-holiday-promo
5. **OpenAI Docs**, "Skydive", retrieved December 20, 2026 — https://learn.chatgpt.com/docs/features/skydive
6. **OpenAI Deployment Safety Hub**, "Addendum to GPT-6 Astra System Card: GPT-6.1 Terra — 10. Skydive", December 14, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/skydive
7. **OpenAI Deployment Safety Hub**, GPT-6.1 Terra change log, retrieved December 20, 2026 — https://deploymentsafety.openai.com/gpt-6-1-terra/change-log
8. **OpenAI**, ChatGPT pricing, retrieved December 20, 2026 — https://openai.com/chatgpt/pricing/
9. **OpenAI Help Center**, "ChatGPT Business Premium seat waitlist promotion" (Business seat pricing), retrieved December 20, 2026 — https://help.openai.com/en/articles/20001420
10. **OpenAI Help Center**, "Managing billing and seats in ChatGPT Business" (Business seat pricing), retrieved December 20, 2026 — https://help.openai.com/en/articles/8792536
11. **OpenAI Developers**, "ChatGPT & Codex changelog" (Dec 14, 2026 entry), retrieved December 20, 2026 — https://developers.openai.com/codex/changelog
12. **OpenAI Developer Community**, "Meet Skydive: Use your computer at the speed of thought" (Dec 14 thread; Dec 18 Windows/promo reply), retrieved December 20, 2026 — https://community.openai.com/t/meet-skydive-use-your-computer-at-the-speed-of-thought/1431315

### Official social posts (as indexed/quoted)

13. **OpenAI on X**, launch thread, December 14, 2026 — https://x.com/OpenAI/status/2132557293476823050 ; availability follow-up — https://x.com/OpenAI/status/2132557299093017008
14. **OpenAI Developers on X**, "Skydive in ChatGPT and Codex", December 14, 2026 — https://x.com/OpenAIDevs/status/2132559140262416852
15. **ChatGPT on X**, Windows + holiday promo, December 18, 2026 — https://x.com/ChatGPT/status/2134029835479499198
16. **OpenAI Developers on X**, "Skydive now supports Windows", December 18, 2026 — https://x.com/OpenAIDevs/status/2134039628982423836

### Benchmark and reference

17. **OSWorld 2.0 project page** (XLANG Lab), retrieved December 20, 2026 — https://osworld-v2.xlang.ai/
18. **OSWorld-V2 release v2.1**, September 16, 2026 — https://github.com/xlang-ai/OSWorld-V2/releases/tag/osworld-v2.1
19. **Epoch AI**, "OSWorld 2.1 — Benchmark review", September 28, 2026 — https://epoch.ai/benchmarks/osworld-2-1/review

### Press and independent hands-on

20. **The Verge** — Emma Roth, "OpenAI claims ChatGPT will use your computer faster than you can with Skydive", December 14, 2026 — https://www.theverge.com/ai-artificial-intelligence/1055846/openai-skydive-chatgpt-computer-use
21. **TechCrunch** — Tim Fernholz, "OpenAI's Skydive offers high-speed voice-controlled computer use", December 14, 2026 — https://techcrunch.com/2026/12/14/openais-skydive-offers-high-speed-voice-controlled-computer-use/
22. **VentureBeat** — Carl Franzen, "OpenAI unveils Skydive, a persistent audio-visual agent that controls your entire computer by voice in near realtime", December 14, 2026 — https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime
23. **Axios** — Ina Fried, "The AI tool that finally lets computers speak human", December 14, 2026 — https://www.axios.com/2026/12/14/openai-skydive-speech-computing
24. **Axios** — Ina Fried, "The security nightmare hiding inside OpenAI's Skydive", December 19, 2026 — https://www.axios.com/2026/12/19/openai-skydive-security-nightmare
25. **The Verge** — Allison Johnson, "ChatGPT's Skydive is a wild vision of the AI computer future", December 16, 2026 — https://www.theverge.com/ai-artificial-intelligence/1056919/chatgpt-skydive-voice-control-hands-on
26. **The Verge** — Jay Peters, "ChatGPT's Skydive voice control is now on Windows", December 18, 2026 — https://www.theverge.com/ai-artificial-intelligence/1059712/openai-chatgpt-skydive-windows-voice-control
27. **ZDNET** — David Gewirtz, "I tried OpenAI's stunning Skydive agent — it's fast, dangerously eager, and expensive", December 15/16, 2026 — https://www.zdnet.com/innovation/openai-skydive-computer-use-agent-hands-on/
28. **R&D World** — Brian Buntz, "OpenAI's Skydive hints at keyboard-less computing, solving ARC-AGI puzzles while stumbling on a parody CAPTCHA", December 16, 2026 — https://www.rdworldonline.com/openai-skydive-computer-use-arc-agi-captcha/
29. **PCMag** — Ruben Circelli, "Sam Altman Says Skydive Is the Next iPhone. I Tried It, and It's More Like the iPhone Duo", updated December 19, 2026 — https://au.pcmag.com/ai/121405/sam-altman-says-skydive-is-the-next-iphone-i-tried-it-and-its-more-like (canonical: https://www.pcmag.com/news/sam-altman-says-skydive-is-the-next-iphone-i-tried-it-and-its-more-like)
30. **PCMag** — Michael Kan, "OpenAI Wants to Replace Your Mouse, Keyboard With Skydive Voice Agent", updated December 15, 2026 — https://au.pcmag.com/ai/121353/openai-wants-to-replace-your-mouse-keyboard-with-skydive-voice-agent
31. **XDA Developers** — Mahnoor Faisal, "I tried OpenAI's Skydive, and it's everything I thought ChatGPT would be four years ago", December 19, 2026 — https://www.xda-developers.com/tried-openais-skydive-everything-i-thought-chatgpt-would-be-four-years-ago/
32. **WIRED** — Reece Rogers, "I Let OpenAI's Skydive Loose on My iPhone—and I Could Barely Keep Up", December 20, 2026 — https://www.wired.com/story/i-let-openai-skydive-loose-on-my-iphone-and-i-could-barely-keep-up/
33. **The Decoder**, "OpenAI launches Skydive to let ChatGPT control computers via live video", December 14, 2026 — https://the-decoder.com/openai-launches-skydive-to-let-chatgpt-control-computers-via-live-video
34. **The Deep View** — Nat Rubio-Licht, "OpenAI's Skydive shifts how we interact with AI", December 14, 2026 — https://www.thedeepview.com/articles/openai-s-skydive-shifts-how-we-interact-with-ai
35. **SiliconANGLE** — Duncan Riley, "OpenAI launches Skydive, a faster real-time way for ChatGPT to operate a Mac", December 14, 2026 — https://siliconangle.com/2026/12/14/openai-launches-skydive-a-faster-real-time-way-for-chatgpt-to-operate-a-mac/

### Third-party technical analyses and security research

36. **Kimi Gao**, "OpenAI Skydive 是怎么做到的？", December 16, 2026 — https://kimigao.com/blog/openai-skydive-internals/
37. **gaocegege**, "Codex 里的 Skydive 是如何实现桌面端 Computer Use 的", December 15, 2026 — https://gaocegege.com/Blog/genai/codex-skydive
38. **Latent Space / swyx**, "OpenAI's Skydive makes for 10x-26x faster Realtime Computer Use", December 14, 2026 — https://latent.space/p/ainews-template-substack-style-6ccd999f58f86e89
39. **ResearchAudio**, "11 Minutes to 2: OpenAI Stopped Taking Screenshots", December 15, 2026 — https://researchaudio.io/p/11-minutes-to-2-openai-stopped-taking-screenshots
40. **Acoustic Cascade** (Congjia Tian, Yi Fang, Zhenyu Bi, Amal Alamri, Kavana Venkatesh, Yuhang Yao, Xuan Wang, Jiaming Cui), December 17, 2026 — https://jiamingcui.github.io/AcousticCascade/main.html
41. **Cybernews**, "OpenAI Skydive audio flaw lets Zoom caller control Mac", December 17, 2026 — https://cybernews.com/ai-news/skydive-zoom-attack/

---

*End of verification report. Prepared 2026-12-20 for the Omarchy Dive / OpenDive workspace. All vendor claims are labeled; unconfirmed reverse-engineering and security claims are explicitly marked.*
