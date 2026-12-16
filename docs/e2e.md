# End-to-End Verification — OpenDive MVP (2026-12-16)

All checks run on the target machine: Omarchy 4.6.0, Hyprland 0.57.2 (Wayland), eDP-1 1920x1080 @ scale 1.25, Bun 1.4.4, Hex 3.8.1, Quickshell 0.3.2, ydotool 1.0.4.

## Unit tests

- `bun test`: **44 pass, 0 fail**, 154 expects, 9 files (config, state, screen, actuator, hex, opencode, tools, agent, daemon).

## Environment / doctor

- `opendive doctor`: all required checks ok — Bun 1.4.4; Hex 3.8.1 permissions ready; OpenCode model `deepseek-v4.1-flash` ("DeepSeek V4.1 Flash 1214"); grim; Hyprland 1 monitor eDP-1 1920x1080 scale 1.25; ydotool binary + /dev/uinput writable + service active; hud qs + theme colors yes; config + paths ok.

## Installer / services

- `bash scripts/install.sh`: symlinked `~/.local/bin/opendive`, enabled `ydotool.service`, installed and started `opendive.service` + `opendive-hud.service`; both active; daemon logs "opendive daemon listening on /run/user/1000/opendive/control.sock"; HUD journal has no QML errors (only harmless xdg portal registration WARN).

## Voice / dictation path

- `opendive listen` -> state `listening` / "Listening..." (Hex `dictation start --json` verified).
- `opendive listen` again with silence -> Hex exit 4 -> state `idle` / "No speech detected."; nothing pasted.
- Human spoken success path depends on Hex `stop --print`; covered by unit tests parsing mocked transcript, not by a recorded human utterance in this run.

## HUD behavior

- HUD launched via `qs -p hud` and via systemd; rendered state card on top center using Omarchy theme colors (background #142620, accent #8bcbb1, foreground #dfede5); Canvas annotation layer compiles.
- Hide during capture: fixture state `hideHud:false` vs `hideHud:true` screenshot comparison over the HUD card region (physical x 585..1335, y 22..112) gave mean RGB diff 106.52 / 96.34 / 94.50 -> HUD disappears when `hideHud` is true.
- Live Stop button: with HUD visible during `opendive listen`, clicked Stop button at logical (1023, 54) via hyprctl cursor.move + ydotool click 0xC0 -> state `idle` / "Stopped.".
- Annotation overlay uses an empty Region mask (click-through) and does not request keyboard focus.

## Model / action loop

- `opendive ask "Call the finish tool with the message exactly: pong"` -> working -> idle message "pong" in ~4s.
- Real click action: launched Tk test window "OpenDiveTest" (large CLICK TARGET button); asked OpenDive "Click the large CLICK TARGET button in it. After clicking, call finish with message clicked." -> 2 model calls, screenshot + coordinate mapping -> button wrote `/tmp/od-click-result.txt = clicked`; final state idle message "clicked" (~7s).
- Abort: `opendive ask "First call the wait tool with ms 3000..."`, after 0.7s `opendive stop` -> state `idle` / "Stopped." in 130 ms; 3.5 s later still idle/Stopped (no delayed continuation).

## Input devices / tools

- Pointer: `hyprctl dispatch 'hl.dsp.cursor.move({x=..., y=...})'` places cursor at exact logical layout coordinates; `ydotool click 0xC0` clicks; verified clicking Tk button wrote clicked result.
- Text: `printf 'hello from opendive' | ydotool type -f -` typed characters into focused Tk window (keysyms logged: h e l l o ... space ...).
- Keys: `ydotool key 28:1 28:0` produced Return; Actuator key sequence for `a`, `Return`, `ctrl+l` logged keysyms `a`, `Return`, `Control_L`, `l`. wtype was observed sending Escape in the XWayland Tk test, so keys were switched to ydotool keycodes and wtype is no longer required.
- Drag/scroll code paths unit-tested; scroll wheel and drag not separately exercised in a live scrollable app during this run.

## Repository / delivery

- Private repo: `gh repo view rh0kzy/OpenDive --json visibility,url` -> PRIVATE, https://github.com/rh0kzy/OpenDive.
- No secrets committed (gitignore excludes .env, .opencode ignored).
- Hyprland bindings snippet added/validated separately (see repo `scripts/hypr-bindings.lua`).
