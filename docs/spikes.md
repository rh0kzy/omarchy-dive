# Feasibility Spikes — 2026-12-16

Environment: Omarchy 4.6.0, Hyprland 0.57.2 (Wayland), eDP-1 1920x1080 @ scale 1.25 (layout 1536x864), Bun 1.4.4, Hex 3.8.1, Quickshell 0.3.2, ydotool 1.0.4, wtype 0.4, grim 1.5.0.

## 1. OpenCode Go API — PASS

- Model list endpoint works with the stored OpenCode account:
  - GET https://opencode.ai/inference/go/openai/v1/models -> 200, 39 models.
  - Entry: id `deepseek-v4.1-flash`, name **DeepSeek V4.1 Flash 1214**, input text + jpeg/png/gif/webp, output text, tools + structured output, 1M context, 384K output, recommended API chat-completions.
- First chat request without session header failed: HTTP 400 `MissingSessionID: Request is missing x-opencode-session`.
- With header `x-opencode-session: opendive-spike-1`:
  - POST /chat/completions with model `deepseek-v4.1-flash`, a 1920x1080 JPEG screenshot as `image_url` data URL, `tool_choice: "required"`, `reasoning_effort: "low"`, `max_tokens: 300`.
  - HTTP 200 in ~1.85 s; response contained `reasoning_content` and `tool_calls[0].function = {name:"finish", arguments:"{\"message\":\"pong\"}"}`; usage ~1,345 tokens, list cost ~$0.00023.
- Conclusion: implement `x-opencode-session` as a required header (stable session ID per agent task). Auth from `OPENCODE_API_KEY` or active OpenCode account (`opencode auth export`).
- Token expiry: active Personal account expires 2027-01-15; beyond that use `OPENCODE_API_KEY` or re-login.

## 2. Hex dictation — PARTIAL (CLI behavior verified; success path is unit-tested and documented)

- `hex status --json`: app_version 3.8.1, permissions.ready true, model Parakeet Unified English.
- `hex dictation start --json`: returns immediately with `{"version":6,"status":"done","message":"Starting dictation","changed":true}` (exit 0).
- `hex dictation stop --print --json` with silence: exit 4; JSON output `{"code":"no-speech","message":"no speech was recorded; nothing to print"}`. Without `--json`, exit 4 and no transcript (documented in docs/cli.md: prints nothing, never pastes).
- Success path: docs guarantee `stop --print` waits up to 60 s and writes the processed transcript to stdout instead of pasting; implemented in `src/hex.ts`, unit-tested with mocked process results. A real spoken utterance still needs a human/voice test.
- No audio/speech was left pasted into any app by the test.

## 3. Input injection & coordinates — PASS (click/type/key path)

- Enabled ydotool user service: `systemctl --user enable --now ydotool.service` -> active; socket at `/run/user/1000/.ydotool_socket`.
- User is in the `input` group and `/dev/uinput` is group-writable.
- **Pointer move:** `ydotool mousemove --absolute X Y` did not match Hyprland layout coordinates (observed 2x scaling/clamping). `hyprctl cursorpos` is in layout coordinates.
  - **Chosen path:** `hyprctl dispatch 'hl.dsp.cursor.move({x=X, y=Y})'` moves to exact layout coordinates (verified: target 100,100 -> cursorpos 100,100).
  - Conversion from screenshot pixels (1920x1080) to layout (1536x864): logical = round(pixel / scale) + monitor offset; e.g. pixel (960,540) -> layout (768,432).
- **Click:** move with hyprctl, then `ydotool click 0xC0` (left; right 0xC1, middle 0xC2; down 0x40/0x41/0x42, up 0x80/0x81/0x82). Verified clicking a Tk test window button wrote `clicked`.
- **Text/key:** keyboard layout is `es,ara`, so `ydotool type` mapped `@` to quote/curly quote (Shift+2 is quote; @ is AltGr+2 on Spanish layout) and `-f -` produced stray s for long input. Final fix: `Actuator.type` sets the Wayland clipboard with `wl-copy`, sends Ctrl+V via `ydotool key` (Ctrl+Shift+V for terminals), waits, then restores the previous text clipboard. Verified exact `user@example.com` in a focused Tk window. Actuator key sequences via `ydotool key` verified; wtype proved unreliable (Escape) and is optional/unused.
- **Scroll:** implemented as `ydotool mousemove --wheel -x DX -y DY`; syntax taken from `ydotool mousemove --help`, pending smoke verification.

## 4. Screenshot & HUD — PASS

- `grim -t jpeg -q 80 -o eDP-1 /tmp/file.jpg` -> 1920x1080 JPEG, ~306 KB, works with output selector.
- HUD standalone Quickshell config `hud/shell.qml` launched with `qs -p hud`; after fixing a scope error (moved Canvas paint connections inside the Canvas), no QML warnings except harmless xdg portal WARN; screenshot captured with HUD/annotation layer visible (file ~1.9 MB).
- State file is polled every 120 ms + watched to survive atomic renames.
- Hide-during-capture is wired through daemon hooks (hideHud true + 220 ms wait) and verified by screenshot diff.
- HUD redesign (18:20): replaced Omarchy-theme card with OpenAI Skydive-style interface — glossy cyan-blue 8-lobe cloud orb (SVG `hud/skydive-orb.svg`, dark blue play cursor, radial glow/shine), centered top area above a translucent light-cyan glass pill with Inter DemiBold dark-navy status text and a black circular stop button (white rounded square), gentle breathing animation, fixed Skydive palette. Canvas was dropped for the orb because it rendered blank in Quickshell; SVG Image renders reliably. Annotations Canvas verified painting blue glass circle/arrow/text by fixture screenshot.

