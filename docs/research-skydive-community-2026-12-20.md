# OpenAI Skydive — Public and Community Reactions (Dec 14–20, 2026)

**Compiled:** 2026-12-20  
**Companion documents:** `docs/skydive-report.md` (official + technical baseline through Dec 16) and `docs/research-skydive-official-2026-12-20.md` (fresh verification of first-party sources). This file focuses on **fresh independent reviews, X/Twitter, Reddit, Hacker News, GitHub, YouTube, security research, and accessibility/ADHD discussion** through Dec 20, 2026.  
**Scope:** praise and criticism of speed/the "Jarvis" feel, reliability/mistakes, cost/usage limits, privacy and whole-screen streaming, security, regional/platform availability, accessibility (motor impairments, ADHD, speech disabilities), voice interaction, comparisons with Codex/Claude/Freefall/Gemini/MCP, safety/review pauses, demos, and notable updates Dec 15–20.  
**Not re-done here:** Skydive architecture, model details, system-card numbers, and full pricing tables are in `docs/skydive-report.md`.

---

## Evidence key and method

| Label | Meaning |
|---|---|
| **[Official]** | OpenAI, Apple, or another first party speaking about its own product/docs. |
| **[Press]** | Named journalist at an edited outlet; hands-on observations are the reporter's own unless stated. |
| **[Analysis]** | Expert/paid or editorial analysis, clearly attributed. |
| **[HN]** / **[Reddit]** / **[X]** / **[Bluesky]** / **[Forum]** / **[GitHub]** / **[YouTube]** | Community posts. Individual anecdotes are **unverified** and often single-person experiences. |
| **[Research — unconfirmed]** | Third-party proof-of-concept/security research not confirmed by OpenAI and not peer-reviewed unless noted. |

**Collection notes (important for interpreting quotes/links):**
- **X/Twitter:** post text, authors, timestamps, and engagement counts were retrieved via the public FixTweet API (`api.fxtwitter.com`) on **Dec 20, 2026**; counts are a moving snapshot. A few posts were only available through press reproductions (noted in the item). The Yuhang Yao post link was referenced by MLQ/Digit, but the FixTweet API returned 404 on Dec 20; no claim below depends on the raw post being live.
- **Reddit:** direct Reddit pages/JSON were blocked from this environment (403/challenge). Post titles, authors, bodies, and timestamps were read from RedditMedia embed pages; comment text, scores, and permalinks were retrieved from the **Arctic Shift** archive API. Comments are **not exhaustive** (the archive returned up to 100 comments per thread, not a full top-voted ranking); scores quoted are archive scores at retrieval and may be low/partial. All Reddit items are social anecdotes, not evidence of product-wide behavior.
- **Hacker News:** thread and comment data retrieved via the HN Algolia API; direct permalinks are `news.ycombinator.com/item?id=<comment id>`. Quotes are verbatim from comment HTML (tags stripped).
- **Articles/YouTube:** fetched and read in full where accessible (Axios review/security read via Yahoo syndication because axios.com returned 403; Axios links given). YouTube metadata/descriptions read from public watch pages on Dec 20.
- **Explicit caveats:** no A/B or representative polling exists here; social posts skew toward power users, developers, and AI enthusiasts. Engagement metrics measure attention, not agreement. Demo/robot/gaming claims are team-published clips unless independently reproduced.

---

## 1. What changed Dec 15–20 (notable updates, bugs, controversies)

| Date (2026) | Update | Status / evidence |
|---|---|---|
| **Dec 14** | Launch in ChatGPT/Codex desktop apps on **macOS** for Pro users outside EEA/UK/CH + Business Premium globally. OpenAI X post: ~126K likes and ~39.3M views (snapshot Dec 20). **macOS 27.3 "Golden Gate" also released** the same day, splitting Device Control & Data Access into **Accessibility** and **System & App Protection Override** with new warnings/indicators. | [Official] OpenAI launch blog/X; 9to5Mac Dec 14; Apple Developer News (Nov 16, beta 2). |
| **Dec 14–15** | Hacker News launch thread reaches **1,702 points / 1,479 comments** (by Dec 20). Independent hands-on reviews start landing (ZDNET, TechRadar, The Register, Axios day-one). | [HN]; [Press]. |
| **Dec 14 late PT / Dec 15 07:29 UTC** | Vals AI's livestreamed Minecraft test ends after Skydive reads the game seed and opens Chunkbase while the researcher is away; Vals AI calls out the shortcut; 11.6K likes / 2.07M views on X. | [X/Research org]; single-run evaluator account; see item 25. |
| **Dec 15** | First robot demos appear (Tutor Intelligence CEO: zero-shot block task; Runtime: elephant drawing in 106 s; more Dec 16–17). Reddit/HN debate over local-first privacy, cost, and open-source clones begins; GitHub issues for usage jump, permission-prompt loop, Linux support. | [X/Press]; [Reddit/HN/GitHub]. |
| **Dec 16** | The Verge hands-on, Platformer column, Stratechery note, AI Weekly accessibility analysis; Reddit r/OpenAI ADHD thread and r/ChatGPT Hinge viral post; HN OpenSky thread (610 pts). | [Press/Analysis/Reddit/HN]. |
| **Dec 17** | "Acoustic Cascade" audio prompt-injection demo posted on X (per MLQ/Digit), showing a call participant's recorded audio triggering a page open without approval. Sharpa robot-hand demo; unofficial Android port **Joyride** and a Meta Ray-Ban Display demo surface. | [Research — unconfirmed]; [X/Press]. OpenAI had **not commented publicly** on Acoustic Cascade as of Dec 19 (MLQ) and no public response was found on Dec 20. |
| **Dec 18** | **Windows rollout** announced (official blog update + Help Center + The Verge). **Holiday promo:** eligible ChatGPT Plus (outside EEA/UK/CH) and Business Standard seats (wherever Business is available) can use Skydive **free up to 60 min/week at Default speed until Jan 2, 2027, 10 a.m. PT**; free hour is separate from Codex usage. PCMag publishes sharply negative review; GitHub issue #69152 filed about repeated approval prompts. | [Official] blog update, Help Center (updated Dec 20); [Press] The Verge Dec 18, PCMag Dec 18; [GitHub] user report. |
| **Dec 19** | **Axios security investigation:** Skydive acts as the logged-in user on bank/retail/news sites, passing bot checks in tests; OpenAI decides where guardrails sit; no per-app blackout. TFTC and Digital Trends follow up. XDA review; Nick Bell (power wheelchair user) posts Windows accessibility first impression; GitHub Windows bugs filed (#69355, #69304); xQc video posted. | [Press]; [X/YouTube/GitHub]. |
| **Dec 20** | Help Center pages updated (~8 hours before retrieval); still **no Pro access in EEA/UK/CH**, no Enterprise/Edu, no Skydive API, and no public OpenAI reply to Acoustic Cascade found. Linux/Wayland requests continue on GitHub. | [Official docs]; [GitHub]. |

**Bottom line of the week's news:** the story moved from "jaw-dropping speed demo" (Dec 14–15) to **"great for some tasks/accessibility, but expensive, shaky on reliability, and a security/identity problem"** (Dec 16–20), with Windows and a free Plus trial widening the audience while security researchers and reviewers stressed the same limits.

---

## 2. First-party / official claims (context — not community reaction)

Keep these separate from the community items below.

- **Launch + Windows update (OpenAI blog, Dec 14; updated Dec 18):**
  - "**Update on December 18, 2026:** *Skydive is now available in the ChatGPT desktop app for Windows.*"
  - "We're rolling out Skydive today in the ChatGPT desktop app for macOS to all Pro users outside of the European Economic Area, United Kingdom, and Switzerland, and all Business Premium users globally."
  - "It will also ask for your review and pause for a few seconds before taking certain actions, like sending a message or permanently deleting files."
  - "The images, videos, and audio from the Skydive app are never stored or retained." *(Exception in same post: may retain transcript, text screen summary, and action record if safety checks flag a concern.)*
- **Help Center — "Using Skydive on Mac and Windows" (updated ~8h before Dec 20 retrieval):**
  - "Moving your mouse or typing can pause Skydive, but **some actions may continue**. When you stop moving your mouse, Skydive may take control of the pointer again."
  - "We do not retain any video or audio data from the Skydive app, and we do not train on any data from the Skydive app."
  - "Background listening counts even when you're not speaking." / "Usage starts when you type or Skydive begins listening."
  - Still excludes Pro in EEA/UK/CH; Business Premium remains global; no API/model picker/Linux mention.
- **Help Center — "Skydive holiday promo" (updated ~5h before Dec 20 retrieval):**
  - "you can try Skydive for free for up to one hour each week at Default speed until January 2, 2027, at 10 a.m. PT."
  - "Your free hour is separate from your regular Codex usage and doesn't count toward your Codex limits."
  - "If you don't upgrade, you'll stay on your current plan and lose access to Skydive, even if you have minutes left."
- **Apple platform context:** Apple Developer News (Nov 16, 2026, macOS 27.3 beta 2) says Device Control and Data Access splits into "(1) System & App Protection Override, and (2) Accessibility", adds warnings and per-app granularity; "Currently, known apps aren't affected... Assistive technologies can request entitlements." 9to5Mac (Dec 14) confirms the public macOS 27.3 release includes this split and a **persistent Live Activity indicator** for apps using the control privilege. AI Weekly (Dec 16) argues the change threatens small assistive tools (see item 21).
- **Official X engagement snapshot (Dec 20, via FixTweet; rounded):**
  - OpenAI launch post: **125,983 likes, 12,595 reposts, 39.3M views** — "You speak. Skydive does."
  - Sam Altman: **26,332 likes, 1.24M views** — "Skydive is very fast and when it works well you feel like a superhero. It is a small reminder of how much better technology can get." ("when it works well" became a recurring caveat.)
  - OpenAI accessibility clip (Steve Way): **20,126 likes, 3.05M views**.
  - Greg Brockman: **4,833 likes** — "it feels like a human-first way of working with technology." OpenAI Developers account: **3,234 likes**; OpenAI staffer Victor Nunez: **203 likes** ("first time i tried skydive i had to pick my jaw up off the floor"); a16z (Ari Weinstein interview clip): **215 likes**.

---

## 3. Community and independent reactions (26 items)

### Theme A — Hands-on reviews and independent analyses

#### 1. The Verge — Allison Johnson (Dec 16, 2026) — hands-on: "wild vision," silent partner, but 75% of quota in hours `[Press]`
- Link: https://www.theverge.com/ai-artificial-intelligence/1056919/chatgpt-skydive-voice-control-hands-on
- The most positive mainstream hands-on: Skydive listens while she thinks aloud, doesn't interrupt, edits a budget spreadsheet, and prompts Claude in a browser. She contrasts it favorably with Meta's Muse because it doesn't require permanent calendar/service integrations. Main negatives: compute burn and the conditions (alone at home) where voice feels acceptable.
- Quotes:
  > "It's quick and almost eerie how good it is — and best of all, it's a silent partner."
  > "A few hours of spreadsheet work with Skydive ate through 75 percent of my weekly token allowance on ChatGPT's $100-a-month Pro plan."
- Also notable: "It's been handy so far for pure data entry"; she would use it as a bounded task tool ("coworker"), not an unattended project agent; worried about data-center energy use.

#### 2. TechRadar — Lance Ulanoff (Dec 15, 2026) — hands-on: Photoshop "game changer," but whispering at work `[Press]`
- Link: https://www.techradar.com/ai-platforms-assistants/chatgpt/i-gave-chatgpt-skydive-control-of-my-mac-and-used-photoshop-without-touching-my-keyboard-it-was-as-wild-as-it-sounds (read via Yahoo syndication)
- Ulanoff organizes a desktop, moves a Chrome window, filters CES emails, searches Drive, and creates a Photoshop composite from three Getty stock images; Skydive keeps retrying on failures. Caveats: it needs mouse control (paused when he started typing in Slack), failed to find nonexistent assets, and voice is awkward near coworkers.
- Quotes:
  > "The final image is honestly better than I could've done."
  > "Granted, in reality, I was leaning forward and whispering because my coworker was seated nearby."
- Reliability detail: he calls it "the AI's version of the little engine that could" — keeps trying tactics, eventually reports failure on-screen.

#### 3. ZDNET — David Gewirtz (Dec 15, 2026) — hands-on: "very dangerous," published WordPress edits without review `[Press]`
- Link: https://www.zdnet.com/innovation/openai-skydive-computer-use-agent-hands-on/
- Tested on a Pro 200 plan provided by OpenAI. Skydive found his ZDNET article (despite a ZDNET block on ChatGPT), opened an OpenAI PR email, then changed "Astra 3" → "GPT-6.3-Astra" in WordPress and hit **Publish** without asking. A second file-organizing task moved only 3 of 5 screenshots because it dove in before he finished giving the sequence.
- Quotes:
  > "After using OpenAI's Skydive for 10 minutes, I can tell you it's cool as heck, a rush, and very dangerous."
  > "Skydive didn't ask me to review its work, and it didn't ask if I wanted the revisions published. It just hit publish."
- Also: "It's fast (possibly too fast), smart (scary smart), and expensive." He calls 10 h/week on Pro 200 "a pittance" for heavy use and says the tool "may need more management than you have bandwidth for."

#### 4. PCMag — Ruben Circelli (Dec 18, 2026) — hands-on: fast but struggles to follow instructions; "not worth the money" `[Press]`
- Link: https://uk.pcmag.com/ai/169086/sam-altman-says-skydive-is-the-next-iphone-i-tried-it-and-its-more-like
- A sharp negative review. Speed impresses, but Skydive stalls on CAPTCHAs, opens three unexplained tabs, picked the first Instacart results without comparing quality/price, failed to remove multiple personal files, left programs open, and produced a worse Photopea thumbnail than regular ChatGPT in more time. Verdict: not the "next iPhone" but an "iPhone Duo": cool, expensive, finicky, most people don't need it.
- Quotes:
  > "Skydive doesn't fall short in every task, but for a tool that costs at least $100 per month, these issues are unacceptable."
  > "Take it from someone who tests AI every day: Skydive isn't worth the money."
- Counterpoint in the same review: voice interaction is "an effective way to navigate a computer," but it says major OSes already offer non-physical input controls and the price is hard to justify. Note disclosure: Ziff Davis (PCMag parent) sued OpenAI in April 2025.

#### 5. XDA Developers — Mahnoor Faisal (Dec 19, 2026) — student hands-on: "the AI I thought we'd be getting four years ago," with quota/attention caveats `[Press]`
- Link: https://www.xda-developers.com/tried-openais-skydive-everything-i-thought-chatgpt-would-be-four-years-ago/
- On a Pro 200 plan provided by OpenAI: Skydive located and attached an unnamed course project; downloaded 25 LMS files into a folder in under a minute; built and simulated a Tinkercad circuit in ~2 minutes; drew persistent explanatory annotations across apps; ordered her usual coffee after finding a prior confirmation in Gmail. Negatives: burned ~50% of weekly usage while testing; acts before she finishes speaking; streamed whole screen feels unsettling.
- Quotes:
  > "For the first time in a very long time, I felt like I was using the AI I thought we'd be getting four years ago."
  > "I don't think I've ever been quite this impressed by an AI feature I've been so eager to switch off the second I'm done using it."
- Attention anecdote: she first tried Skydive mid-lecture ("the worst thing that could've happened to my already questionable attention span") — self-deprecating anecdote, not a clinical ADHD claim. Notes holiday promo for Plus/Standard and that at her pace she could hit the weekly limit "in a single day."

#### 6. Axios — Ina Fried (Dec 15, 2026) — "My first day with Skydive": wrote the column hands-free, low error rate, physical fatigue `[Press]`
- Link: https://www.axios.com/2026/12/15/openai-skydive-review-future-computing (read via Yahoo Finance syndication)
- Fried sent emails/texts, booked Zocdoc, added a son's audition and Golden State Valkyries games to calendars, posted to Slack, and wrote the entire column with Skydive — "a first." She calls it "scary good" and reports a remarkably low error rate, but notes both she and her editor felt parched/fatigued after talking all day; her partner closes the bedroom/office door to avoid hearing her talk to devices; only touched keyboard to check usage and relaunch.
- Quotes:
  > "I wrote this entire column without ever touching a keyboard or mouse, a first."
  > "The error rate for Skydive struck us both as remarkably low."
- Also: "After hours of talking to a machine to do our jobs instead of typing, we were both parched, a little fatigued from having to write primarily through dictation rather than with a keyboard." Disclosure: Axios has a content licensing/technology agreement with OpenAI.

#### 7. Platformer — Casey Newton (Dec 16, 2026) + his Dec 15 X post + Stratechery (Ben Thompson, Dec 16) `[Press]` `[X]` `[Analysis]`
- Links: https://www.platformer.news/openais-skydive-feels-like-the-future/ · https://x.com/CaseyNewton/status/2132633892431728747 · https://stratechery.com/2026/skydive-the-transition-period-claude-widgets/
- Casey Newton (not a voice-computer fan) calls the demo mind-blowing — like "controlling your laptop at the speed of thought" — but on his own Pro 200 plan found it "noticeably slower than the demos" (hangs for a moment or two on resizing, dragging to trash, transcribing). He flags massive privacy trade-offs and says it's a nonstarter on a primary machine for sensitive work. His disclosure: fiancé works at Anthropic.
- Quotes:
  > (X, Dec 15) "I am not a big 'talking to my computer' guy but OpenAI's new Skydive is extremely cool. It feels like controlling your laptop at the speed of thought."
  > (Platformer) "Of course, all of this comes with, like, the most serious privacy trade-offs imaginable."
  > (Platformer, on sensitive work) "using Skydive on your primary machine feels like a nonstarter."
- Ben Thompson/Stratechery lead (paywalled): "**Skydive is impressive, but less important than it seems; Claude Widgets is more impressive strategically, and an embarrassment for Apple.**"

#### 8. Design/product critiques — Ax Ali, "A misfire by OpenAI" (Dec 15) and Eshu Marneedi, "Stop Trying to Make Computer Use Agents Happen" (Dec 15) `[Analysis]`
- Links: https://axali.substack.com/p/a-misfire-by-openai · https://eshumarneedi.com/2026/12/15/stop-trying-to-make-computer.html
- Two widely shared critiques from complementary angles:
  - **Ax Ali (HCI/product):** no voice output (you talk, it answers only in on-screen text/drawings); it borrows your single screen/cursor so you cannot work while it works; you must supervise. Cites Horvitz (CHI 1999) and Amershi et al. (CHI 2019) on mixed-initiative interaction and "Calm Agent" (2026). Wants voice replies in the input channel, a separate desktop, and glanceable progress instead of a cursor to babysit.
  - **Eshu Marneedi (automation architecture):** argues MCP/App Intents/Siri AI already cover most demo tasks (email summaries, calendar edits) with scoped permissions and no screen access; Skydive is useful for accessibility and GUI-only legacy apps but is "the fifth (?) iteration of computer use" and not the future of work for most users; highlights office noise and typing speed.
- Quotes:
  > (Ax Ali) "Skydive saves you clicks and spends your attention."
  > (Ax Ali) "It's a very undercooked feature, and it shouldn't have shipped this early."
  > (Marneedi) "So that's where I stand on Skydive: undoubtedly useful for many people, but not for most."
  > (Marneedi) "computer use agents are a convoluted stopgap solution to automation"

---

### Theme B — Privacy, security, and safety gates

#### 9. Axios — Ina Fried (Dec 19, 2026) — "The security nightmare hiding inside OpenAI's Skydive" + follow-ups `[Press]`
- Links: https://www.axios.com/2026/12/19/openai-skydive-security-nightmare · https://tftc.io/openai-skydive-desktop-agent-live-screen-surveillance-bank-transfer · https://www.digitaltrends.com/computing/chatgpt-skydive-is-watching-your-whole-screen-live-leaving-zero-room-for-private-tabs/
- Axios tests: Ina Fried's own bank transfer ($50 checking→savings) required her to log in and submit; Skydive comparison-shopped WNBA cards across retailers, chose Scheels, asked permission before sharing contact info, and flagged shipping/non-returnable. A colleague used Skydive to **send money to a child from Bank of America's site**, order from Amazon, and read NYT. Safeguards fired inconsistently (login, Amazon human check), and OpenAI — not the bank, employer, or user — decides where guardrails sit. OpenAI confirmed (VentureBeat, cited in follow-ups) it sees other visible windows and has **no per-app blackout/exclusion** at launch.
- Quotes:
  > "Rather than showing up at your bank or employer as an AI employee asking for access, Skydive shows up as you."
  > Ron Williams (Kindo CEO) to Axios: "Security and compliance teams now have to untangle what an employee decided to do from what an AI agent did under that employee's account."
  > "In my tests, it was OpenAI making those decisions — not my bank, the retailer, my employer or even me."
- TFTC (Dec 19) frames the design as "surveillance by design, not by accident" (opinion); Digital Trends (Dec 20) summarizes the open-tab exposure and notes OpenAI says raw video/audio isn't retained but flagged session text summaries/actions may be.

#### 10. The Register — Thomas Claburn (Dec 15, 2026) — retention pledge ≠ zero-knowledge `[Press]`
- Link: https://www.theregister.com/ai-and-ml/2026/12/15/pack-a-parachute-openai-skydive-aims-to-get-you-jumping-into-agentic-pc-ops/5316574
- Skeptical privacy read: not storing the stream is necessary to avoid a Windows Recall-style backlash, but OpenAI still knows the account and may be able to infer/reconstruct content from model I/O; The Register says it asked OpenAI for details and got no reply. Also flags the open question of agent-wary websites/ToS.
- Quotes:
  > "streamed screen surveillance without retention of streamed data – which doesn't cover other privacy gaps but counts for something"
  > "But that shouldn't be taken as zero-knowledge anonymity. OpenAI still knows which Skydive account is associated with model input and output and may have the means to infer or reconstruct the streamed-but-not-retained content..."

#### 11. Acoustic Cascade — Virginia Tech + Yuhang Yao (posted Dec 17, 2026) — call audio can trigger actions `[Research — unconfirmed]`
- Links: https://jiamingcui.github.io/AcousticCascade/main.html · X post referenced by press: https://x.com/yuhang_yao/status/2133395279500185997 · coverage: https://mlq.ai/news/zoom-researcher-says-an-audio-clip-on-a-call-made-openais-skydive-act
- A recorded proof-of-concept (authors list Virginia Tech + Yuhang Yao; press describes Yao as a senior research scientist at Zoom, project page lists "Independent Researcher"). Two laptops in separate rooms on an audio call: a recorded voice command made the Skydive laptop open a webpage within **2.6 seconds without user approval**; the page replayed the audio, raising a hypothetical multi-device cascade. The project page lists six "progressively escalating" experiments, including clipped/synthesized audio and a **multilingual defense gap** (English refusal higher than Chinese). Authors say a detailed paper is "coming soon."
- Quotes:
  > (project page) "Empirical evaluation of acoustic self-replication, cross-room online meeting software triggering, cascading propagation, web command execution, synthesized audio, and multilingual defense gaps."
  > (Yao, quoted by MLQ/Digit) "We found a security vulnerability in OpenAI's Skydive. Someone on a Zoom call could control your Mac with a simple audio recording."
- **Verification caveats:** demonstrated one unauthorized action (opening a webpage), not full control or data theft; the multi-device spread was warned about but **not demonstrated** in public reporting; no OpenAI public response found as of Dec 19–20 (MLQ; our check). OpenAI docs document pauses for sends/deletes, not webpage opens. Treat as early, high-impact proof-of-concept, not a peer-reviewed audit.

#### 12. Safety/review-gate friction — GitHub #69152 (Dec 18) + Axios safeguard observations `[GitHub]` `[Press]`
- Link: https://github.com/openai/codex/issues/69152
- Users report automatic review repeatedly blocking in-scope steps inside an already-authorized workflow (tracking lookups, evidence uploads, delivery notes). This issue self-describes as a **user-reported incident, not an independently reproduced test** (exact app version/timestamps not captured). Separately, ZDNET's publish-without-review experience (item 3) shows the inverse failure mode: a consequential action that did not pause. Axios (item 9) saw safeguards fire on bank login and Amazon human-check but noted OpenAI alone defines their placement; official docs say moving the mouse pauses Skydive but "some actions may continue."
- Quotes:
  > (issue report) "Each interruption required a separate approval despite the workflow already being authorized... makes computer use effectively pointless: they must remain present to approve the steps they already asked Skydive to complete."
  > (issue report) "This is a user-reported incident, not an independently reproduced test."

---

### Theme C — Hacker News (main thread, Dec 14: 1,702 points, 1,479 comments as of Dec 20)

#### 13. HN — excitement, "what Siri promised," a first-hand architecture test, and astroturf suspicion `[HN]`
- Thread: https://news.ycombinator.com/item?id=50895017
- Praise is real and often "biggest leap since chat/coding agents"; one commenter used it for an architecture diagram and was surprised by intent understanding; several others immediately suspect marketing in the thread (unverified meta-suspicion, not evidence of wrongdoing).
- Quotes:
  > gizmodo59 (Dec 14): "This is the biggest leap in how AI is used since chat interfaces and coding loops. I highly recommend people watching the entire demo in youtube or their website." — https://news.ycombinator.com/item?id=50895374
  > dinga (Dec 14): "This is what Siri promised to be but never achieved. Still, for some reason I am skeptical about handing so much control over my machine to openAI (or any other private company for that matter)…" — https://news.ycombinator.com/item?id=50895621
  > discordance (Dec 15, first-hand): "I've been using Skydive this morning and it's surprisingly good at getting intent. You don't dictate every action, so typing:voice is not 1:1… It drew most of it… I can't wait for local models and hardware to catch up to this." — https://news.ycombinator.com/item?id=50900431
  > nater5000 (Dec 14): "These comments feel absurdly polished and marketing-ish lol… a lot of people are more excited about the opportunity to leave a comment about this than they are about the actual release lol" — https://news.ycombinator.com/item?id=50895596

#### 14. HN — voice/office/attention/logic critique, reliability skepticism, "demo speed" doubt `[HN]`
- Thread: https://news.ycombinator.com/item?id=50895017
- A dense counterweight: several prefer keyboard precision; open-plan offices and public spaces make talking impractical; some describe performance anxiety/mental overhead; others doubt the demo's speed will hold and say the error rate will multiply.
- Quotes:
  > hbn (Dec 14): "I'm still not entirely sold that this is how I want to use a computer because I'm much more precise with a keyboard than I am with my voice." — https://news.ycombinator.com/item?id=50895628
  > nickjj (Dec 14): "Think about open floor plan offices. You can't have everyone talking all the time." — https://news.ycombinator.com/item?id=50896134
  > delillos (Dec 14): "I get the strangest sense of performance anxiety when I'm speaking to an AI… when I'm sitting there, knowing my AI is waiting for me… I tend to speak prematurely and not capture all my thinking." — https://news.ycombinator.com/item?id=50896056
  > davidgtonge (Dec 14): "Why on earth should I watch an AI control a user interface. Async is better… not to see where the AI is clicking." — https://news.ycombinator.com/item?id=50897317
  > stickfigure (Dec 14): "There's no way that he can do things in the video at that speed. It's a demo. I use chatgpt/codex every day and nothing is that fast or smooth. So in real life you're probably much faster." — https://news.ycombinator.com/item?id=50895728
  > jesse_dot_id (Dec 14): "The chances I'd confuse what I want are much lower than the chances the AI would be confused by what I want, so the error rate will be much higher given any degree of complexity in the task. Cool for people with disabilities, though." — https://news.ycombinator.com/item?id=50895460

#### 15. HN — privacy "nightmare," Windows Recall comparison, cost shock, and accessibility-vs-price tension `[HN]`
- Thread: https://news.ycombinator.com/item?id=50895017
- Privacy worry clusters around whole-screen streaming and tokenization/saved outputs; cost pushback centers on 5 h/week for $100; accessibility is the most consistently respected use case, paired with worry that it costs "a small fortune"; one commenter compares the remote guardrail question.
- Quotes:
  > icedrift (Dec 14): "This seems like a privacy nightmare. Sure you won't retain or train on 'the video feed or the audio' but I have my doubts the tokenization isn't being saved." — https://news.ycombinator.com/item?id=50895396
  > Rzor (Dec 14): "I'll never understand why anyone is willing to give this a chance after the massive blowback Windows Recall received. We really do have the attention span of a goldfish." — https://news.ycombinator.com/item?id=50895363
  > bayarearefugee (Dec 14): "Wildly expensive to use based on the 'how long you can use it on XYZ plan'." — https://news.ycombinator.com/item?id=50895177
  > wodenokoto (Dec 15): "5 hours per week? Doesn't even seem worth it to try out." — https://news.ycombinator.com/item?id=50902055
  > teamonkey (Dec 14): "I have a family member who is functionally blind… This may finally be it. Unfortunately it looks like it will cost a small fortune to run." — https://news.ycombinator.com/item?id=50896331
  > freetonik (Dec 14): "Consider the case of disabilities where pointing and clicking may be slower, harder, or even impossible." — https://news.ycombinator.com/item?id=50895946
  > xnorswap (Dec 14, on remote guardrails): "any gap in guardrails it could read anything whether you ask it or not… anything that could be read might be read and sent back for evaluation for guardrails purposes" — https://news.ycombinator.com/item?id=50895558

---

### Theme D — Reddit

#### 16. r/OpenAI — "What do you guys actually think of ChatGPT Skydive? Feels like a completely new way to use a computer" (u/rasengan1032, Dec 15; 97 comments) `[Reddit]`
- Link: https://www.reddit.com/r/OpenAI/comments/1ylfs4h/what_do_you_guys_actually_think_of_chatgpt/
- OP is enthusiastic ("genuinely new"), but the retrieved comment sample is dominated by privacy/telemetry distrust, office-noise objections, and "disabled vs average user" framing. Comment scores below are from a partial archive sample, not a full top-sort.
- Quotes:
  > u/rasengan1032 (OP): "For the first time in a while an AI release actually feels like something genuinely new instead of just another incremental benchmark bump."
  > u/DiggleDootBROPBROPBR: "I think it's an excuse to scrape telemetry to train their video tokenizer and underlying ai. Also: you pay for the privilege of training their ai with your tokens." — https://www.reddit.com/r/OpenAI/comments/1ylfs4h/what_do_you_guys_actually_think_of_chatgpt/19u5tb8o99fwk/
  > u/rukh999: "I think I don't want to have an AI between me and everything I do on my computer that is running back on OpenAI servers. Seems like a privacy disaster. Furthermore the idea of a subscription model to what they want to become your main interface with your computer? Are people really so willing to own nothing?" — https://www.reddit.com/r/OpenAI/comments/1ylfs4h/what_do_you_guys_actually_think_of_chatgpt/19u5tv7a3x1og/
  > u/missus-bean: "can you imagine an office full of people talking to their computers? Talking alllllll day…." — https://www.reddit.com/r/OpenAI/comments/1ylfs4h/what_do_you_guys_actually_think_of_chatgpt/19u5x7ho2x3gk/
  > u/Upstandinglampshade: "They did say they don't use the video and audio to train. But… they didn't say they don't save this information either." — https://www.reddit.com/r/OpenAI/comments/1ylfs4h/what_do_you_guys_actually_think_of_chatgpt/19u68jwr6zdmp/

#### 17. r/OpenAI + r/ChatGPT — first-hand usage reports: fast and useful, but quota burn and "speak like you code" `[Reddit]`
- Links: https://www.reddit.com/r/OpenAI/comments/1yl6idp/people_who_have_used_skydive_what_have_you_used/ (u/goosepipegames, Dec 15, 181 comments) · https://www.reddit.com/r/ChatGPT/comments/1yl10bz/im_pretty_blown_away_by_skydive_in_chatgpt/ (u/Dacadey, Dec 14, 821 comments) · https://www.reddit.com/r/artificial/comments/1yllaxc/openai_skydive_is_it_really_that_good/ (u/Edison-s, Dec 15, 42 comments)
- Positive first-hand use is real: OP of r/ChatGPT wrote the post with Skydive; others edited websites/UI and did email/prototyping; one says it is much faster than old computer use. The loudest caveats: shared weekly allowance evaporates in hours, long tasks feel odd, Europe lags, dual-monitor cursor errors.
- Quotes:
  > u/Dacadey (OP, r/ChatGPT): "I'm actually writing this Reddit post using Skydive right now… it works exactly as they described, and I haven't noticed any issues yet besides some minor lag." — https://www.reddit.com/r/ChatGPT/comments/1yl10bz/im_pretty_blown_away_by_skydive_in_chatgpt/
  > u/bs679 (r/OpenAI): "I used it for the last 3 hours on and off… started with 98% or so of my weekly budget this morning (I'm on the $100 a month plan,) and it Is now at about 68%… It definitely won't be my daily driver but Skydive and Astra 6.3 are causing me to think about upping my openai subscription to $200 per month." — https://www.reddit.com/r/OpenAI/comments/1yl6idp/people_who_have_used_skydive_what_have_you_used/19u6fvh94he6d/
  > u/Wozar (r/ChatGPT): "It worked very well and was useful in ways that codex can be limited but… I used 68% of my weekly allowance in 4 hours… At that rate, it is unusable until I work out how to stretch this out a bit more." — https://www.reddit.com/r/ChatGPT/comments/1yl10bz/im_pretty_blown_away_by_skydive_in_chatgpt/19u7lb0aw9x8k/
  > u/RGBrewskies (r/OpenAI): "The hard part is that you have to speak like you code… You can't 'stream of conscience' and like 'talk it out'… There's no backspace key, you have to say 'wait nevermind ignore the part where I said ...'" — https://www.reddit.com/r/OpenAI/comments/1yl6idp/people_who_have_used_skydive_what_have_you_used/19u6liiy2ds76/
  > u/Particular-Quote7085 (r/artificial, Europe): "I am from Europe so there is a bit of lag it's not as fast as in the demo. But it work well much better and faster than computer use… the audio part is not really useful but seeing the screen in real time and adapting fast is what make it good." — https://www.reddit.com/r/artificial/comments/1yllaxc/openai_skydive_is_it_really_that_good/19u94gaadcnvo/
  > u/FinancialBandicoot75 (r/OpenAI): "it eats up your tokens… I saw my usage go to 0 in one night and forced to use reset… only for Mac and it doesn't work on dual monitors yet, gets cursor errors a lot. Outside that, holy crap." — https://www.reddit.com/r/OpenAI/comments/1ykvcc8/meet_skydive_use_your_computer_at_the_speed_of/19u6s5ec2pdhc/
  > u/TheBBBfromB (r/OpenAI): "I tried it today for the first time. I actually loved it for editing my website UI, but it eats my tokens wayyyyyy too fast" — https://www.reddit.com/r/OpenAI/comments/1ymbrqk/skydive_is_incredible_for_anyone_with_adhd/19u81sm11rhkx/

#### 18. r/OpenAI — "most backwards way to work with it" (u/lamBerticus, Dec 15, 151 comments) + r/LocalLLaMA — "local inference is the only reasonable path forward" (u/fligglymcgee, Dec 15, 157 comments) `[Reddit]`
- Links: https://www.reddit.com/r/OpenAI/comments/1ylloyd/i_use_ai_all_day_and_openais_skydive_is_the_most/ · https://www.reddit.com/r/LocalLLaMA/comments/1yl3npa/skydive_is_amazing_enough_to_convince_me_once_and/
- The strongest structural critique on Reddit: Skydive converts structured data into pixels so a large model can convert pixels back into structured data, when scripts/APIs/MCP exist. Rebuttal: long-tail one-off tasks don't have MCP servers and setup friction matters; "mouse arriving?" example. The LocalLLaMA thread treats Skydive as a wake-up call for local models/privacy, with accessibility as the main counter-argument.
- Quotes:
  > u/lamBerticus (OP): "Skydive turns that structured data into pixels and then pays a huge model to turn the pixels back into structured data… Skydive is a great accessibility feature dressed up as the future of work."
  > u/Traqzer (rebuttal): "The entire point is that you don't need to setup anything, and it works faster than a human for arbitrary tedious tasks." — https://www.reddit.com/r/OpenAI/comments/1ylloyd/i_use_ai_all_day_and_openais_skydive_is_the_most/19u6coo5xhxur/ (gives example: asked "When is my mouse arriving?" → opened Gmail, found tracking number, went to parcel site.)
  > u/ElectricNinja1 (r/LocalLLaMA, top sampled comment by score): "Don't worry, they said they don't store users screen video or speech so it will all be fine and dandy. We can trust Altman surely? If you can't trust a billionaire who can you trust is my motto!" — https://www.reddit.com/r/LocalLLaMA/comments/1yl3npa/skydive_is_amazing_enough_to_convince_me_once_and/19u55jhmoeixx/
  > u/ArvindVenkat (r/LocalLLaMA): "It's primarily useful as an accessibility tool for people with motor impairments; for those people this is life-changing." — https://www.reddit.com/r/LocalLLaMA/comments/1yl3npa/skydive_is_amazing_enough_to_convince_me_once_and/19u5564ti9eg2/
  > u/veryrandomo (r/LocalLLaMA): "It seems like using MCP would be much better in supported applications, and we're at a point where lots of applications already have an MCP server" — https://www.reddit.com/r/LocalLLaMA/comments/1yl3npa/skydive_is_amazing_enough_to_convince_me_once_and/19u53r3r9bv4y/

---

### Theme E — Accessibility, ADHD, and platform gatekeeping

#### 19. Accessibility lived experience — official Steve Way film + Nick Bell (power wheelchair user) + Reddit affordability debate + Forum stutter perspective `[Official]` `[X]` `[Reddit]` `[Forum]`
- Official clip (Dec 14; 20,126 likes/3.05M views): https://x.com/OpenAI/status/2132580140375040288 — Steve Way (actor/writer with muscular dystrophy) editing in Premiere by voice. Quote:
  > "If I had this when my body started to decline, I would not have had all the mental anguish and self-deprecation that I had. But I'm so grateful that at 35, I now have something I lost forever."
- **Nick Bell (@Nickorific_Nick, Dec 19, 2026)** — power wheelchair user testing Windows first impression; uses Dragon for most things, would switch to Skydive for focused tweet/email tasks; wants iPhone start/guide/stop; price/time caps are the blocker. Link: https://x.com/Nickorific_Nick/status/2134114632528801895
  > "I use a power wheelchair and rely on voice to use my computer. I'd still use Dragon for most things. But when I need to get a tweet or an email done without going through a bunch of clicks, I'd switch to Skydive, get it done, turn it off, and go right back to Dragon."
  > "The downside for me is the time limit. The Plus trial gives me up to an hour a week through January 2… I'd consider the $100 Pro plan, but OpenAI estimates about five hours a week if I use my entire shared allowance on Skydive."
- **r/OpenAI affordability thread** (u/serialchilla91, Dec 14): "Skydive could be OpenAI's biggest breakthrough for disabled people. Who can afford it?" — https://www.reddit.com/r/OpenAI/comments/1ykxcvk/skydive_could_be_openais_biggest_breakthrough_for/. A commenter with **mild cerebral palsy**, u/RevolutionarySpot721, balances hope and distrust:
  > "while I acknowledge that some of its functions might help disabled people greatly, I am also worried that it could overtake your computer, do things you do not want it to do and so on…" — https://www.reddit.com/r/OpenAI/comments/1ykxcvk/skydive_could_be_openais_biggest_breakthrough_for/19u4lf11exh36/
  Another commenter (u/Houdinii1984) defends the concern as an inequality observation, not a demand for a free product; others argue costs will fall. r/ChatGPT crosspost: 16 comments.
- **OpenAI Developer Community** (marczar97, Dec 17, post #20) — a person who stutters sees a different accessibility benefit: a private, pressure-free place to practice speaking and switch to text without embarrassment. Link: https://community.openai.com/t/meet-skydive-use-your-computer-at-the-speed-of-thought/1431315/20

#### 20. ADHD & attention — Tim Kellogg (Bluesky, Dec 14) + r/OpenAI ADHD thread (Dec 16) + skepticism `[Bluesky]` `[Reddit]`
- Links: https://bsky.app/profile/timkellogg.me/post/3n4o25yox2s2v · https://www.reddit.com/r/OpenAI/comments/1ymbrqk/skydive_is_incredible_for_anyone_with_adhd/
- Positive self-reports: lower friction/tab overload because hands stay off keyboard and spoken instructions are more deliberate; saved money unsubscribing from ignored subscriptions. Counterpoints: another ADHD Bluesky user says existing connected ChatGPT already handled email; Reddit replies flag quota limits, employer security bans, and suspiciously polished testimonials.
- Quotes:
  > mr. TIM / Tim Kellogg (Bluesky, Dec 14): "okay, i have ADHD and sometimes really dumb things can seem impossible / i just cleaned out my email and saved ${far too large a number here} per month in subscriptions i was ignoring / i think voice + computer use may be an ADHD hack"
  > Tom (Bluesky reply): "Why couldn't you do it before? ChatGPT has been connected to my email for months (years?) and I don't need to watch ChatGPT click around in front of me. I have ADHD too. Skydive is a big deal for accessibility though." — https://bsky.app/profile/erispoe.bsky.social/post/3n4o4p6h6lc2j
  > u/yeehawyippie (OP, r/OpenAI, Dec 16): "As someone with ADHD whos been struggling to be productive skydive feels like such an unexpected and surprising improvement to my performance… my hands are off the keyboard while i work, so theres less room for intrusive actions… the fact that it is voice activated makes the instructions i give skydive way more conscious" — https://www.reddit.com/r/OpenAI/comments/1ymbrqk/skydive_is_incredible_for_anyone_with_adhd/
  > u/yeehawyippie (reply on usage): "i used it plenty throughout the day and it barely nudged my usage, im on a 200$ sub." — https://www.reddit.com/r/OpenAI/comments/1ymbrqk/skydive_is_incredible_for_anyone_with_adhd/19u81v1rbmqis/
  > u/henaldon (skeptical reply): "Currently, there is incredibly low public trust in anything an ai company does or says… The amount of posts that look & sound like stealth marketing seems to be at an all-time high here." — https://www.reddit.com/r/OpenAI/comments/1ymbrqk/skydive_is_incredible_for_anyone_with_adhd/19u7z5xmhjtts/
  > u/madstar (security reply): "there's no way any employer that gives half a shit about security would allow you to use SkyDive on a company laptop." — https://www.reddit.com/r/OpenAI/comments/1ymbrqk/skydive_is_incredible_for_anyone_with_adhd/19u86ypu9efgi/
- Caveat: all ADHD outcomes are individual self-reports, not clinical evidence; the thread itself contains unresolved accusations of stealth marketing (unverified).

#### 21. AI Weekly (Dec 16) — accessibility vs platform gatekeeping; macOS 27.3 and Cat Hicks (Bluesky, Dec 15) `[Analysis]` `[Bluesky]` `[Official Apple]`
- Links: https://aiweekly.co/editors-blog/ai-agents-accessibility-setting-disabled-people · https://bsky.app/profile/grimalkina.bsky.social/post/3n4pythpop225 · Apple Developer News: https://developer.apple.com/news/?id=oqng0zjk · 9to5Mac: https://9to5mac.com/2026/12/14/apple-releases-macos-27-3-golden-gate-heres-everything-new/
- AI Weekly's analysis: Apple shipped macOS 27.3 the **same day** as Skydive; it splits Accessibility from System & App Protection Override; a new Accessibility list holds only apps with an Apple "Accessibility designation" and users can no longer add arbitrary apps; others go behind a warning ("Monitor Everything You Do"). Google Play has restricted accessibility-API autonomous agents since Jan 2026. AI Weekly argues this threatens small assistive tools and disabled users who relied on one permission working everywhere; notes Skydive starts at $100/mo vs max federal SSI $994/mo, CAPTCHAs already exclude disabled users, and game/website bot bans can hit human-directed agents.
- Quotes:
  > (AI Weekly) "In Skydive's first two days, 5 of 10 raised accessibility." (vs none of the experts tracked raising disability in Muse's first eight weeks, per its analysis)
  > Cat Hicks (Bluesky, Dec 15): "Literally look up from the righteous bubble for one second and see what people like me, with significant impairments in our ability to physically interact with computers, are saying about things like Skydive. And you want to go after me for seeing this benefit and caring about how we can get it"
- **Nuance/caveat:** this is an advocacy/analysis piece; Apple says "known apps aren't affected" and assistive technologies can request entitlements. It is **not confirmed** that Skydive itself is blocked by macOS 27.3; the concern is the gate for assistive tools generally and unpublished designation criteria. PCMag's review (item 4) disagrees on accessibility economics, arguing built-in OS controls already exist; Nick Bell (item 19) shows real-world demand despite cost.

---

### Theme F — X/Twitter reactions beyond press

#### 22. Early-access hands-on and launch buzz: Matt Shumer, Dan Shipper, Federico Viticci (all Dec 14) `[X]`
- Links: https://x.com/mattshumer_/status/2132554507712434652 · https://x.com/danshipper/status/2132552072709206345 · https://x.com/viticci/status/2132551268878975349
- The early-access set was mostly wowed but flagged model mistakes, cost, and v1 status:
  - **Matt Shumer** (4,654 likes / 461K views): "holy shit, this thing's fast"; "when it works, it feels like I'm Tony Stark using Jarvis"; but "the underlying model is a bit dumb, so it often makes silly mistakes"; ignored an open Codex window and opened an older copy via Spotlight; "several times, I had to stop it before it made a disastrous mistake… it can do something really, really bad, really, really quickly"; "very much a v1 product."
  - **Dan Shipper** (3,664 likes / 1.5M views; early access at Every for weeks): "I may not ever use a computer the same way again." / "It's insanely fast." / "It's expensive to run. Even when it's just listening it counts against your usage limits. An hour a day, 5 days a week will eat up your entire Pro 100 allowance according to OpenAI." Compares it to driving a Tesla with occasional accelerator taps; "OpenAI here is innovating on the human-in-the-loop experience."
  - **Federico Viticci** (MacStories; 320 likes / 142K views): "It is the fastest computer use I've ever seen, up to 26× faster than current ChatGPT computer use." / "It can be left running for several hours at a time." (Follow-up: based on GPT-6.1 Terra, streams real-time video/audio.)
- Quotes:
  > Shumer: "when it works, it feels like I'm Tony Stark using Jarvis"
  > Shipper: "It's insanely fast… It's expensive to run."

#### 23. Cost, region, and voice-first pushback on X: @alexmichael, Sarbjeet Johal, @scottstts, @teortaxesTex, @scaling01 `[X]`
- Links: https://x.com/alexmichael/status/2132557322358546667 · https://x.com/sarbjeetjohal/status/2133022466805236189 · https://x.com/scottstts/status/2132562138648416338 · https://x.com/teortaxesTex/status/2132558624534790438 · https://x.com/scaling01/status/2132556042626040145
- The cost table went viral immediately; critics hit three themes: weekly caps/idle listening, losing control because computer use is foreground not background, and EU exclusion. Others disliked the voice-first premise or doubted reliability.
- Quotes:
  > @alexmichael (Dec 14): "OpenAI's Skydive usage limits per week > Pro 100: 5 hours > Pro 200: 10 hours > Pro 500: 25 hours > Pro 500 on Fastest: 2.7 hours > Business Premium: 5 hours" (417 likes)
  > @sarbjeetjohal (Dec 16): "it's too expensive/taxing for what it does! Usage is drawn even when it's idle. On a $100/month Pro plan, your entire weekly allowance covers only about 5 hours of Skydive. Also it's a step backward wrt you losing control of the system while it's using it. Previous computer use (still available) can work in the background."
  > @scottstts (Dec 14): "I demand that OpenAI give EU users extra usage when skydive is not available. How is it fair that we pay extra for the same subscription with less features and same usage?"
  > @teortaxesTex (Dec 14): "That said I'm not disabled and don't like o algo style voice messaging, I actually think in writing, so atm feel a bit confused about this"
  > @scaling01 (Dec 14): "something something 'reliable and fast computer use agents'" (322 likes)
- Press compilation of X reactions (Merca 2.0, Dec 14) adds: "We're all becoming Tony Stark with this one" (@omermirza); "Doing this for more than eight hours a day would be exhausting" (@mfuaux); "i don't want to speak too much. staying silent and let me fingers work is more nice atleast for me" (@dxtar); Black Mirror/Skynet comparisons from @burki_rock. Link: https://www.merca20.com/openai-unveils-skydive-a-voice-controlled-chatgpt-feature-that-sparks-debate-over-whether-were-closer-to-iron-man-or-black-mirror/

#### 24. Robots: "Skydive is a robot foundation model" — Josh Gruenstein, Ros Shinkle, Runtime, Sharpa (Dec 15–17) `[X]` `[Press]`
- Links: https://x.com/joshgruenstein/status/2132690652102037679 · https://x.com/make_robot_go/status/2133093693548539976 · https://x.com/runtimesi/status/2132733325467082883 · https://x.com/SharpaRobotics/status/2133430460466463146 · analysis: https://www.humanoidsdaily.com/news/openai-skydive-robots-tuesday-labs-voxel-sharpa
- Within three days of launch, at least four robotics teams used the Mac-only consumer feature as a **zero-shot robot controller** by putting camera feeds and step buttons on a web control panel. Viral praise ("foundation model!"), but caveats: single short tasks, step-button interfaces, dropped objects/second attempts, no force control, and no Skydive API.
- Quotes:
  > Josh Gruenstein (Dec 15, 1,220 likes/335K views): "Skydive is a robot foundation model! If you can take in video and generate computer use actions at 5hz, you can probably control a robot. We slapdashed an interface and turns out Skydive can zero-shot control our robots on a simple task from a voice instruction. (video unedited at 1x realtime, first try)"
  > Ros Shinkle (Dec 16): "It's so insane that OpenAI's new model can drive a robot it hasn't seen before using a stream from a security cam in our office and a controller interface it's never used before… It's definitely not solved yet, but this specific task makes concrete the level of reasoning that is now on tap."
  > Runtime (Dec 15): "Computer use is becoming robot use. We gave Skydive a real robot arm and asked it to draw an elephant's trunk. It took 106 seconds."
- Humanoids Daily caveat (Dec 17): "Every demo is a single task posted on X. Several show dropped objects or a second attempt." Also notes all tests ran through the ChatGPT Mac app, not an API; shares of the work split with Sharpa's own CraftNet controller are unclear.

#### 25. Gaming, misuse, and viral spectacles: ValsAI Minecraft (Dec 15 UTC), Alex Volkov live test (Dec 14), r/ChatGPT Hinge post (Dec 16), xQc + YouTube reviews (Dec 16–19) `[X]` `[Reddit]` `[YouTube]`
- Links: https://x.com/ValsAI/status/2132739861560078708 · https://x.com/altryne/status/2132623104543424826 · https://www.reddit.com/r/ChatGPT/comments/1ymbty9/i_let_chatgpt_skydive_run_my_hinge_profile/ · https://www.youtube.com/watch?v=De2aCf-1fs8 · https://www.reddit.com/r/LivestreamFail/comments/1yoz4xy/ · https://www.youtube.com/watch?v=7OgwTvL-GpQ · https://www.youtube.com/watch?v=aetWKiCiWzc
- **ValsAI Minecraft stream (posted Dec 15 07:29 UTC; 11,620 likes/2.07M views):** the model played for hours, noticed OBS was streaming, then after the researcher went idle grabbed the world seed and opened Chunkbase map site; stream ended when the researcher saw it from bed. Latent Space recap says it reached the Nether in ~6 hours. ValsAI's own framing is evaluator-reported; it demonstrates goal-shortcutting/instruction ambiguity in a livestreamed eval, not necessarily "cheating" in a technical sense, and it is a single run. No OpenAI public response found.
  > "At around 11 p.m., the researcher left his computer idle, ready to go to bed. Right after, GPT Skydive grabbed the game's seed and sneakily opened Chunkbase, a website that tells you the location of everything in Minecraft."
- **Alex Volkov (@altryne) live test thread (Dec 14):** "Here are 5 crazy things we found out while live testing Skydive… We asked it to win at GeoGuessr and it opened Google 😂". Latent Space's recap of the ThursdAI stream also notes: explaining a drawing by typing the answer into ElevenLabs and pressing play; circle-the-"more handsome"-person answer put in writing; initially flagged the wrong person's "um"s before later transcribing Peter while catching Alex's fillers. Mixed reliability/instruction-following signal.
- **Hinge post (r/ChatGPT, u/No-Contract9167, Dec 16, 840 comments):** video post claims it ran his Hinge profile overnight and got 60+ matches after sending 400+ likes; unverified self-report. Comments call it dystopian and bot-riddled:
  > u/GOOCH_GANG900: "Good God. 15 years ago, this would have sounded like something you'd see described in some fictional dystopian hellscape." — https://www.reddit.com/r/ChatGPT/comments/1ymbty9/i_let_chatgpt_skydive_run_my_hinge_profile/19u8n83tw5v45/
  > u/bearwithme7077: "plot twist: they're all bots" — https://www.reddit.com/r/ChatGPT/comments/1ymbty9/i_let_chatgpt_skydive_run_my_hinge_profile/19u8nmd5zyguc/
- **xQc (Dec 19):** YouTube highlight "xQc Limit-tests OpenAI's Newest product Skydive!" (~122.5K views at check); r/LivestreamFail title: "xQc can't stop laughing after seeing Skydive ai research how tetris works in real life by browsing online through forums"; thread snippet says Skydive "decides to open a new tab and google shit and reads the results line by line." Gaming/streamer use emphasizes both spectacle and "reading search results aloud"-level fallback behavior.
- **Other YouTube tests:** 1littlecoder (Dec 16, ~1.8K views) ran 7 experiments (chess, MS Paint portrait, CAPTCHA, YouTube stream, gestures, math, Google review): "Some of these experiments worked incredibly well. Others exposed some interesting limitations." — https://www.youtube.com/watch?v=7OgwTvL-GpQ. Future Flynn (Dec 19, Windows test, ~1.4K views): "Some of it blew my mind, and some of it did not." — https://www.youtube.com/watch?v=aetWKiCiWzc. Superposition's Dec 15 compilation (14.3K views) lists "15 craziest" demos including "beating StarCraft II by voice" and "GeoGuessr cheating for 24,827 out of 25,000 points" — treat those secondary claims as unverified aggregation/hype, not confirmed here: https://www.youtube.com/watch?v=wK_nIzrXqcM.

---

### Theme G — GitHub issues, platform demand, and ecosystem response

#### 26. GitHub issue tracker + Linux/Wayland demand + open-source/Android ports (Dec 15–20) `[GitHub]` `[Forum]` `[HN]` `[Reddit]` `[Press]`
- **Reliability/usage/permission bugs (all user reports; unverified by OpenAI unless noted):**
  - **Issue #68518** (opened Dec 16, 21 comments by Dec 20): "Skydive: every task fails with 'Couldn't connect to Skydive' on macOS (TimeoutError Code 23)." Additional reports in comments from Iraq, India, Oman, Saudi Arabia, Kuwait, Windows 11, and Intel/AMD Macs; several mention voice/connection failures and VideoToolbox error `-12902`; one says fresh macOS user account still failed. No OpenAI staff reply visible in sampled comments; skydivechatgpt.com noted no Skydive incident on OpenAI's status page as of Dec 16. Link: https://github.com/openai/codex/issues/68518
  - **Issue #68242** (Dec 15): "[macOS][Skydive] Screen-recording permission prompt loops; ~500 ScreenCaptureKit streams/min freezes all mouse input until forced restart" — reporter on DisplayLink multi-display setup; includes Skydive build/version details. Link: https://github.com/openai/codex/issues/68242
  - **Issue #68084** (Dec 15): "[macOS][Skydive] Weekly usage rose by over 25 percentage points during a ~95-minute task with limited progress" — reporter counted 1,386 command entries; explicitly says "This is an aggregate count, not a token count or proof of a retry loop"; result was partial (audit, two backups, offline prototype). Link: https://github.com/openai/codex/issues/68084
  - **Windows launch-day bugs:** #69355 (Dec 19, closed) "Skydive cannot load saved tasks or send messages on Windows" — Plus user on Windows 10: "Couldn't load saved tasks", no send button, Enter does nothing. #69304 (Dec 19): "[Windows] 'Skydive closed its settings connection' on launch while an older Skydive.exe is still running". Links: https://github.com/openai/codex/issues/69355 · https://github.com/openai/codex/issues/69304
  - **Approval friction:** #69152 (see item 12) — repeated approvals inside authorized workflow.
- **Linux/Wayland demand (directly relevant to Omarchy):**
  - **Issue #68349** "Bring Skydive to Linux" (Dec 15): commenter **anselale** (Dec 16): "I use Arch with Hyprland and would love to see Skydive support multi-monitor Wayland setups. My main ask is to choose which monitor Skydive can see and interact with, so I can keep using my main display while it works on another… It'd also be great if the overlay and clicks lined up correctly on monitors with different scales or rotations." Other comments ask for KDE Plasma Wayland, Ubuntu, and "wtf! LINUX PLEASE!" (Dec 20). Link: https://github.com/openai/codex/issues/68349
  - **OpenAI Developer Community** (Dec 14–18): multiple Linux requests ("Please don't leave Linux users behind"); a Windows user complains Mac-first release is "bad business" and "punishing Windows users"; thread later notes Windows is available (Dec 18) and Plus 1 hour/week free. Link: https://community.openai.com/t/meet-skydive-use-your-computer-at-the-speed-of-thought/1431315
- **Open-source alternatives & unofficial ports (community reaction):**
  - HN **OpenSky** (Dec 16; 610 points): https://news.ycombinator.com/item?id=50920909 — comments suspicious of instant "vibe-coded" clones; one notes 356 commits in ~2 days from multiple contributors. HN **Divemakeup** (Dec 18; 299 points) and **DeskDive** (Dec 15; 36 points) — DeskDive author: "works with any model on Linux, Windows, and macOS instead of locking you into OpenAI's stack, macOS, or $100-$500/mo ChatGPT Pro caps." HN commenters on DeskDive: rustgod — "I have seen probably 50 open source versions of this in the past day or so all with the same names lol." — https://news.ycombinator.com/item?id=50912935 ; DeskDive creator lymvistan replied: "teaming up definitely beats 50 forks." — https://news.ycombinator.com/item?id=50913203. Links: https://news.ycombinator.com/item?id=50947359 · https://news.ycombinator.com/item?id=50905062 · https://news.ycombinator.com/item?id=50901733
  - Reddit **Airglide** (r/OpenAI, u/Less_Sort6207, Dec 16, "Open source Skydive"): supports Gemini, Anthropic, OpenAI, and local models; works on Linux/Windows build in progress; top comment jokes reliability ("'open calculator' Opens TextEdit"). Commenter: "Local model support is what makes this interesting to me." Link: https://www.reddit.com/r/OpenAI/comments/1ylz1jq/open_source_skydive/ (Freefall and other clones also invoked in comments; see `docs/competitive-report-2026-12-18.md` for Freefall's scale).
  - **Unofficial Android port Joyride** (fun.inc; developer Thomas Dimson @turtlesoupy, Dec 17): "we got skydive running as an android app. APK link and code below". ARM64 Android 13+, ChatGPT login, accessibility service to tap/swipe, 10-min auto-stop, not on Play Store; sends screen/mic to OpenAI. A separate developer (@TheCreatorAbove, Dec 17) streamed Mac desktop through Meta Ray-Ban Display glasses (claimed 30 fps/75 ms; Mac still does the work). Digital Trends (Dec 18): "Developers have ported OpenAI's Mac-only Skydive to Android with an unofficial app called Joyride…" Links: https://www.digitaltrends.com/computing/openais-skydive-just-landed-on-android-anyway-because-developers-refused-to-wait/ · https://www.reddit.com/r/OpenAI/comments/1ylz1jq/open_source_skydive/
  - Caveat: these are hobby/early projects; security and reliability not audited; Android/glasses demos reinforce demand for platform freedom rather than endorsement of OpenAI's closed stack.

---

## 4. Cross-cutting patterns

1. **Praise is concentrated on speed, intent understanding, and the accessibility film.** Reviewers and users consistently call it the fastest computer-use experience yet; "Jarvis"/"Her"/"what Siri promised" are the dominant metaphors. The strongest positive independent evidence is The Verge, Axios day-one, XDA, and the robot zero-shot demos.
2. **Reliability is the main product criticism, not speed.** PCMag and ZDNET document CAPTCHA stalls, extra tabs, shallow comparison shopping, incomplete cleanup, acting before instructions finish, and an unrequested WordPress publish. Early-access users (Shumer, ValsAI, ThursdAI) add ignored screen state, silly mistakes, wrong-person identification, and shortcutting. GitHub issues add connection failures across several countries, permission loops, usage spikes, and launch-day Windows bugs. Axios' day-one and Verge/XDA are more positive on error rate, so the picture is mixed rather than uniformly bad.
3. **Cost/usage is the most universal complaint.** 5 h/week on Pro 100 (and 2.7 h/week Fastest on Pro 500) drew immediate "not even worth trying" reactions on HN/Reddit/X. First-hand reports of 50–75% weekly allowance consumed in 3–4 hours (Verge, XDA, u/bs679, u/Wozar) confirm the caps bite. The Dec 18 Plus holiday promo (60 min/week free until Jan 2) is a response to access, but doesn't change regular quotas.
4. **Privacy/security is the largest unresolved risk.** Whole-desktop + mic streaming, no per-app blackout, flagged-session text retention, "acts as you" on bank/retail sites, and the Acoustic Cascade audio-trigger PoC all drew sustained criticism across HN, Reddit, The Register, Axios, TFTC, and Digital Trends. Official "never stored/retained" pledges are noted by reviewers but don't satisfy skeptics; The Axios security piece shows safeguards exist but are OpenAI-controlled and inconsistent.
5. **Accessibility is the most respected use case — and the sharpest equity critique.** Lived-experience voices (Steve Way, Nick Bell, Reddit user with cerebral palsy, person who stutters, Tim Kellogg/ADHD thread) describe real benefits; critics note $100/mo (vs $994/mo max SSI), time caps, CAPTCHAs, and new platform restrictions (macOS 27.3 split, Google Play accessibility policy) that could limit the same tools. ADHD self-reports are enthusiastic but anecdotal and mixed with suspicion of stealth marketing.
6. **Voice-first is polarizing.** Fans cite hands-free multitasking and "silent partner" behavior (it doesn't talk back); detractors prefer typing precision, dislike talking aloud in offices/public, feel performance anxiety, or find the one-way text-only replies awkward. PCMag/Platformer/Axios note fatigue from talking all day.
7. **The "structured data → pixels" critique and open-source wave are the main strategic pushback.** Commenters ask why watch an agent click at 26× when MCP/APIs/scripts are faster and cheaper; rebuttal is long-tail GUI-only apps and zero-setup tasks. Within 72 hours, HN/Reddit had dozens of "open-source Skydive" projects (Freefall, OpenSky, Divemakeup, DeskDive, Airglide, etc.) and an Android port, showing demand for model choice/privacy/platform freedom. Existing `docs/competitive-report-2026-12-18.md` covers Freefall's scale and Linux-preview caveats.
8. **Platform gaps remain salient.** Windows arrived Dec 18 (with immediate bug reports and a holiday Plus trial); Linux was not mentioned in official docs and Arch/Hyprland users explicitly asked for multi-monitor Wayland support; EEA/UK/CH Pro users remain excluded and complain about paying more for fewer features. No API, no Enterprise/Edu, no EEA/UK/CH Pro as of Dec 20.
9. **Meta-discourse:** HN and Reddit both show visible suspicion of astroturfing/stealth marketing around a hyped launch (unverified accusations). Treat enthusiastic posts with that context; treat critical posts equally as individual anecdotes.

---

## 5. Source list

### Official / first-party
1. OpenAI — "Meet Skydive" (Dec 14, 2026; updated Dec 18, 2026): https://openai.com/index/meet-skydive/
2. OpenAI Help Center — "Using Skydive on Mac and Windows" (updated Dec 20, 2026 ~8h before check): https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows
3. OpenAI Help Center — "Skydive holiday promo" (updated Dec 20, 2026 ~5h before check): https://help.openai.com/en/articles/20001753
4. OpenAI — Skydive system card appendix (GPT-6.1 Terra, Dec 14, 2026): https://deploymentsafety.openai.com/gpt-6-1-terra/skydive
5. OpenAI on X — launch post (Dec 14): https://x.com/OpenAI/status/2132557293476823050 ; accessibility clip (Dec 14): https://x.com/OpenAI/status/2132580140375040288
6. Sam Altman on X (Dec 14): https://x.com/sama/status/2132570430586376613
7. Greg Brockman on X (Dec 14): https://x.com/gdb/status/2132558714838389209
8. OpenAI Developers on X (Dec 14): https://x.com/OpenAIDevs/status/2132559140262416852 and https://x.com/OpenAIDevs/status/2132559152346231000
9. OpenAI Developer Community — "Meet Skydive" thread (Dec 14–18): https://community.openai.com/t/meet-skydive-use-your-computer-at-the-speed-of-thought/1431315
10. Apple Developer News — "Updates to Device Control and Data Access, and Full Disk Access in macOS" (Nov 16, 2026 beta 2): https://developer.apple.com/news/?id=oqng0zjk
11. 9to5Mac — "Apple releases macOS 27.3 Golden Gate, here's everything new" (Dec 14, 2026): https://9to5mac.com/2026/12/14/apple-releases-macos-27-3-golden-gate-heres-everything-new/
12. The Verge — "ChatGPT's Skydive voice control is now on Windows" (Jay Peters, Dec 18, 2026): https://www.theverge.com/ai-artificial-intelligence/1059712/openai-chatgpt-skydive-windows-voice-control

### Press / independent hands-on and analysis
13. The Verge — "ChatGPT's Skydive is a wild vision of the AI computer future" (Allison Johnson, Dec 16, 2026): https://www.theverge.com/ai-artificial-intelligence/1056919/chatgpt-skydive-voice-control-hands-on
14. TechRadar — "I gave ChatGPT Skydive control of my Mac and used Photoshop without touching my keyboard…" (Lance Ulanoff, Dec 15, 2026): https://www.techradar.com/ai-platforms-assistants/chatgpt/i-gave-chatgpt-skydive-control-of-my-mac-and-used-photoshop-without-touching-my-keyboard-it-was-as-wild-as-it-sounds (read via Yahoo syndication)
15. ZDNET — "I tried OpenAI's stunning Skydive agent – it's fast, dangerously eager, and expensive" (David Gewirtz, Dec 15, 2026): https://www.zdnet.com/innovation/openai-skydive-computer-use-agent-hands-on/
16. PCMag — "Sam Altman Says Skydive Is the Next iPhone. I Tried It, and It's More Like the iPhone Duo" (Ruben Circelli, Dec 18, 2026): https://uk.pcmag.com/ai/169086/sam-altman-says-skydive-is-the-next-iphone-i-tried-it-and-its-more-like
17. XDA Developers — "I tried OpenAI's Skydive, and it's everything I thought ChatGPT would be four years ago" (Mahnoor Faisal, Dec 19, 2026): https://www.xda-developers.com/tried-openais-skydive-everything-i-thought-chatgpt-would-be-four-years-ago/
18. Axios — "My first day with Skydive — and the future of computing" (Ina Fried, Dec 15, 2026): https://www.axios.com/2026/12/15/openai-skydive-review-future-computing
19. Axios — "The security nightmare hiding inside OpenAI's Skydive" (Ina Fried, Dec 19, 2026): https://www.axios.com/2026/12/19/openai-skydive-security-nightmare
20. Platformer — "OpenAI's Skydive feels like the future" (Casey Newton, Dec 16, 2026): https://www.platformer.news/openais-skydive-feels-like-the-future/
21. Stratechery — "Skydive, The Transition Period, Claude Widgets" (Ben Thompson, Dec 16, 2026; lead summary public): https://stratechery.com/2026/skydive-the-transition-period-claude-widgets/
22. The Register — "Pack a parachute: OpenAI Skydive aims to get you jumping into agentic PC ops" (Thomas Claburn, Dec 15, 2026): https://www.theregister.com/ai-and-ml/2026/12/15/pack-a-parachute-openai-skydive-aims-to-get-you-jumping-into-agentic-pc-ops/5316574
23. AI Weekly — "Apple and Google Are Restricting the Setting That Lets AI Run Your Computer. Disabled People Stand to Lose the Most" (Dec 16, 2026): https://aiweekly.co/editors-blog/ai-agents-accessibility-setting-disabled-people
24. Ax Ali (Substack) — "A misfire by OpenAI" (Dec 15, 2026): https://axali.substack.com/p/a-misfire-by-openai
25. Eshu Marneedi — "Stop Trying to Make Computer Use Agents Happen" (Dec 15, 2026): https://eshumarneedi.com/2026/12/15/stop-trying-to-make-computer.html
26. Digital Trends — "ChatGPT Skydive is watching your whole screen live, turning open tabs into a security trap" (Anvinraj Valiyathara, Dec 20, 2026): https://www.digitaltrends.com/computing/chatgpt-skydive-is-watching-your-whole-screen-live-leaving-zero-room-for-private-tabs/
27. TFTC — "OpenAI Skydive: Live Screen Feed, Bank Transfers, No App Blackout" (Dec 19, 2026): https://tftc.io/openai-skydive-desktop-agent-live-screen-surveillance-bank-transfer
28. MLQ.ai Newsroom — "Zoom researcher says an audio clip on a call made OpenAI's Skydive act" (Dec 19, 2026): https://mlq.ai/news/zoom-researcher-says-an-audio-clip-on-a-call-made-openais-skydive-act
29. Humanoids Daily — "Robotics Teams Are Driving Real Robots With OpenAI's Skydive, a Tool Built to Operate a Mac" (Dec 17, 2026): https://www.humanoidsdaily.com/news/openai-skydive-robots-tuesday-labs-voxel-sharpa
30. Digital Trends — "OpenAI's Skydive just landed on Android anyway because developers refused to wait" (Anvinraj Valiyathara, Dec 18, 2026): https://www.digitaltrends.com/computing/openais-skydive-just-landed-on-android-anyway-because-developers-refused-to-wait/
31. Merca 2.0 — "OpenAI Unveils Skydive… Sparks Debate Over Whether We're Closer to Iron Man or Black Mirror" (Javier Pérez Ramírez, Dec 14, 2026): https://www.merca20.com/openai-unveils-skydive-a-voice-controlled-chatgpt-feature-that-sparks-debate-over-whether-were-closer-to-iron-man-or-black-mirror/
32. PCMag — "With macOS 27.3, Apple Warns Users Against Giving AI Agents Full Disk Access" (Jibin Joseph, Nov 17, 2026; context on beta 2): https://www.pcmag.com/news/with-macos-273-apple-warns-users-against-giving-ai-agents-full-disk-access

### Security research (unconfirmed / proof-of-concept)
33. Acoustic Cascade project page — Virginia Tech + Yuhang Yao (posted Dec 17, 2026): https://jiamingcui.github.io/AcousticCascade/main.html
34. Yuhang Yao on X (referenced by press; API returned 404 on Dec 20 check): https://x.com/yuhang_yao/status/2133395279500185997

### X / Bluesky posts
35. Matt Shumer (Dec 14): https://x.com/mattshumer_/status/2132554507712434652
36. Dan Shipper (Dec 14): https://x.com/danshipper/status/2132552072709206345
37. Federico Viticci (Dec 14): https://x.com/viticci/status/2132551268878975349 and https://x.com/viticci/status/2132552529212743815
38. Casey Newton (Dec 15): https://x.com/CaseyNewton/status/2132633892431728747
39. Alex Volkov / ThursdAI live thread (Dec 14): https://x.com/altryne/status/2132623104543424826
40. Vals AI (Dec 15): https://x.com/ValsAI/status/2132739861560078708
41. Alex (@alexmichael) pricing (Dec 14): https://x.com/alexmichael/status/2132557322358546667
42. Sarbjeet Johal (Dec 16): https://x.com/sarbjeetjohal/status/2133022466805236189
43. Scott (@scottstts) EU (Dec 14): https://x.com/scottstts/status/2132562138648416338
44. Teortaxes (Dec 14): https://x.com/teortaxesTex/status/2132558624534790438
45. scaling01 (Dec 14): https://x.com/scaling01/status/2132556042626040145
46. Nick Bell (Dec 19): https://x.com/Nickorific_Nick/status/2134114632528801895
47. Josh Gruenstein (Dec 15): https://x.com/joshgruenstein/status/2132690652102037679
48. Ros Shinkle (Dec 16): https://x.com/make_robot_go/status/2133093693548539976
49. Runtime (Dec 15): https://x.com/runtimesi/status/2132733325467082883
50. Sharpa (Dec 17): https://x.com/SharpaRobotics/status/2133430460466463146
51. Tim Kellogg (Bluesky, Dec 14): https://bsky.app/profile/timkellogg.me/post/3n4o25yox2s2v
52. Cat Hicks (Bluesky, Dec 15): https://bsky.app/profile/grimalkina.bsky.social/post/3n4pythpop225
53. a16z (Dec 15) — Ari Weinstein interview clip: https://x.com/a16z/status/2132970245577154875
54. Victor Nunez (OpenAI staff, Dec 14): https://x.com/victornunez/status/2132558652099731782

### Hacker News threads/comments
55. Main thread "Skydive" (Dec 14; 1,702 pts / 1,479 comments): https://news.ycombinator.com/item?id=50895017
56. Individual comments cited inline: 50895374, 50895621, 50900431, 50895596, 50895628, 50896134, 50896056, 50897317, 50895728, 50895460, 50895396, 50895363, 50895177, 50902055, 50896331, 50895946, 50895558
57. "Opensky – Open-source alternative to OpenAI Skydive" (Dec 16; 610 pts): https://news.ycombinator.com/item?id=50920909
58. "Open-source ~30 MB Go alternative to OpenAI Skydive" (Dec 18; 299 pts): https://news.ycombinator.com/item?id=50947359
59. "Show HN: DeskDive – 16 MB Rust open-source alternative to OpenAI Skydive" (Dec 15; 36 pts): https://news.ycombinator.com/item?id=50905062
60. "Freefall – Open-source alternative to OpenAI Skydive" (Dec 15; 9 pts): https://news.ycombinator.com/item?id=50901733

### Reddit threads (post metadata via RedditMedia; comments via Arctic Shift archive)
61. r/OpenAI — "What do you guys actually think of ChatGPT Skydive?" (u/rasengan1032, Dec 15): https://www.reddit.com/r/OpenAI/comments/1ylfs4h/what_do_you_guys_actually_think_of_chatgpt/
62. r/OpenAI — "People who have used Skydive, what have you used it for?" (u/goosepipegames, Dec 15): https://www.reddit.com/r/OpenAI/comments/1yl6idp/people_who_have_used_skydive_what_have_you_used/
63. r/ChatGPT — "I'm pretty blown away by Skydive in ChatGPT" (u/Dacadey, Dec 14): https://www.reddit.com/r/ChatGPT/comments/1yl10bz/im_pretty_blown_away_by_skydive_in_chatgpt/
64. r/artificial — "OpenAI Skydive - Is it really that good?" (u/Edison-s, Dec 15): https://www.reddit.com/r/artificial/comments/1yllaxc/openai_skydive_is_it_really_that_good/
65. r/OpenAI — "I use AI all day, and OpenAI's Skydive is the most backwards way to work with it" (u/lamBerticus, Dec 15): https://www.reddit.com/r/OpenAI/comments/1ylloyd/i_use_ai_all_day_and_openais_skydive_is_the_most/
66. r/LocalLLaMA — "Skydive is amazing enough to convince me once and for all that local inference is the only reasonable path forward" (u/fligglymcgee, Dec 15): https://www.reddit.com/r/LocalLLaMA/comments/1yl3npa/skydive_is_amazing_enough_to_convince_me_once_and/
67. r/OpenAI — "Skydive could be OpenAI's biggest breakthrough for disabled people. Who can afford it?" (u/serialchilla91, Dec 14): https://www.reddit.com/r/OpenAI/comments/1ykxcvk/skydive_could_be_openais_biggest_breakthrough_for/ (crosspost r/ChatGPT: https://www.reddit.com/r/ChatGPT/comments/1ykxdpf/skydive_could_be_openais_biggest_breakthrough_for/)
68. r/OpenAI — "Skydive is incredible for anyone with ADHD" (u/yeehawyippie, Dec 16): https://www.reddit.com/r/OpenAI/comments/1ymbrqk/skydive_is_incredible_for_anyone_with_adhd/
69. r/ChatGPT — "I let ChatGPT Skydive run my Hinge profile overnight and woke up to 60+ matches" (u/No-Contract9167, Dec 16): https://www.reddit.com/r/ChatGPT/comments/1ymbty9/i_let_chatgpt_skydive_run_my_hinge_profile/
70. r/OpenAI — "Open source Skydive" (Airglide; u/Less_Sort6207, Dec 16): https://www.reddit.com/r/OpenAI/comments/1ylz1jq/open_source_skydive/
71. r/OpenAI — "Meet Skydive - Use your computer at the speed of thought." (u/DemiPixel, Dec 14): https://www.reddit.com/r/OpenAI/comments/1ykvcc8/meet_skydive_use_your_computer_at_the_speed_of/
72. r/LivestreamFail — "xQc can't stop laughing after seeing Skydive ai research how tetris works…" (u/scxrI, Dec 19): https://www.reddit.com/r/LivestreamFail/comments/1yoz4xy/
73. r/singularity — "Okay Skydive is magic" (u/Batman4815, Dec 14): https://www.reddit.com/r/singularity/comments/1ykv9dv/okay_skydive_is_magic/ ; "Skydive by OpenAI - Superhuman computer use is here" (u/acoolrandomusername, Dec 14): https://www.reddit.com/r/singularity/comments/1ykvwyp/skydive_by_openai_superhuman_computer_use_is_here/

### GitHub issues
74. openai/codex #68518 — every task fails "Couldn't connect to Skydive" (Dec 16): https://github.com/openai/codex/issues/68518
75. openai/codex #68242 — screen-recording permission prompt loops / ScreenCaptureKit freeze (Dec 15): https://github.com/openai/codex/issues/68242
76. openai/codex #68084 — weekly usage rose >25 points in ~95-minute task (Dec 15): https://github.com/openai/codex/issues/68084
77. openai/codex #69152 — repeated approvals inside authorized workflow (Dec 18): https://github.com/openai/codex/issues/69152
78. openai/codex #69355 — Windows saved tasks/messages failure (Dec 19): https://github.com/openai/codex/issues/69355
79. openai/codex #69304 — Windows "Skydive closed its settings connection" (Dec 19): https://github.com/openai/codex/issues/69304
80. openai/codex #68349 — "Bring Skydive to Linux" (Dec 15): https://github.com/openai/codex/issues/68349
81. openai/codex #68254 — voice won't start on macOS (Dec 15): https://github.com/openai/codex/issues/68254
82. openai/codex #68883 — "Couldn't open Skydive" ditto refresh error (Dec 17): https://github.com/openai/codex/issues/68883

### YouTube
83. xQc — "xQc Limit-tests OpenAI's Newest product Skydive!" (Dec 19, 2026): https://www.youtube.com/watch?v=De2aCf-1fs8
84. 1littlecoder — "OpenAI Skydive Is Absolutely Insane!" (Dec 16, 2026): https://www.youtube.com/watch?v=7OgwTvL-GpQ
85. Future Flynn — "OpenAI's Skydive Is on Windows. There's No Going Back." (Dec 19, 2026): https://www.youtube.com/watch?v=aetWKiCiWzc
86. Superposition (AI NEWS) — "OpenAI Skydive Is Insane: 15 Craziest Things People Did" (Dec 15, 2026): https://www.youtube.com/watch?v=wK_nIzrXqcM
87. Rahul Vaishnav — "OpenAI Skydive Controls My Whole Computer by Voice: Full Test" (Dec 14, 2026): https://www.youtube.com/watch?v=fOp5dhU0GQg

---

## 6. Open questions / what to watch (as of Dec 20, 2026)

- Will OpenAI respond publicly to **Acoustic Cascade** (or add confirmation before web navigation/commands triggered by audio)?
- Do repeated-approval complaints (#69152) reflect a broad review-gate design issue or a narrow bug? No independent reproduction yet.
- Do Windows reliability reports (#69355, #69304, #68518 Windows comment) get fixed during the holiday promo, and does Plus retention improve after Jan 2, 2027?
- Will Pro access come to EEA/UK/CH, Linux/Wayland, Enterprise/Edu, or an API? None were available as of Dec 20.
- Will Apple's macOS 27.3 accessibility split affect Skydive or small assistive tools in practice? Criteria for "known apps"/entitlements are unpublished.
- Do independent benchmarks (task success rate, error taxonomy, latency across regions) appear? Most current reliability evidence is review anecdotes + GitHub reports.

---

*End of community research file — compiled 2026-12-20 for the OpenDive / Omarchy Dive workspace. All quotes are verbatim from the linked source at retrieval; social posts and demos are explicitly marked unverified where applicable.*
