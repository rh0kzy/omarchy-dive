-- Omarchy Dive Hyprland bindings.
-- Add these lines to ~/.config/hypr/bindings.lua (or a Lua file it imports),
-- then run: hyprctl reload && hyprctl configerrors
-- SUPER + D replaces Omarchy's default "Agent dialogue" (omarchy-voice toggle)
-- with push-to-talk: hold it while speaking, release to submit.
hl.unbind("SUPER + D")
o.bind_hold("SUPER + D", "Omarchy Dive listen", "omarchy-shell -q dive hold", "Omarchy Dive submit", "omarchy-shell -q dive release")
o.bind("SUPER + ALT + X", "Omarchy Dive stop", "omarchy-shell -q dive stop")
-- Quick write: dictate / rewrite without screen capture
o.bind("SUPER + ALT + W", "Omarchy Dive dictate", "omarchy-shell -q dive quick")
o.bind("SUPER + ALT + SHIFT + W", "Omarchy Dive rewrite", "omarchy-shell -q dive rewrite")
-- Keep the Dive HUD/annotations visible to you but out of screenshots.
hl.layer_rule({ match = { namespace = "^(omarchy-dive-hud|omarchy-dive-annotations)$" }, no_screen_share = true })
