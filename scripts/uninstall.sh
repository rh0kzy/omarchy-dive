#!/usr/bin/env bash
set -euo pipefail

PLUGIN_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/omarchy/plugins/io.github.rh0kzy.omarchy-dive"

systemctl --user disable --now omarchy-dive-voice.service omarchy-dive.service opendive.service opendive-hud.service 2>/dev/null || true
rm -f "$HOME/.config/systemd/user/omarchy-dive-voice.service" "$HOME/.config/systemd/user/omarchy-dive.service" "$HOME/.config/systemd/user/opendive.service" "$HOME/.config/systemd/user/opendive-hud.service"
rm -rf "$HOME/.config/systemd/user/omarchy-dive-voice.service.d"
systemctl --user daemon-reload 2>/dev/null || true
rm -f "$HOME/.local/bin/omarchy-dive-voice" "$HOME/.local/bin/omarchy-dive" "$HOME/.local/bin/opendive"
rm -f "$HOME/.local/share/applications/omarchy-dive.desktop" "$HOME/.local/share/applications/opendive.desktop"
rm -f "$HOME/.local/share/icons/hicolor/scalable/apps/omarchy-dive.svg" "$HOME/.local/share/icons/hicolor/scalable/apps/opendive.svg"
for set in papercraft arcade original; do
  rm -f "$HOME/.config/omarchy/icons/$set/omarchy-dive.svg.tpl"
  rmdir "$HOME/.config/omarchy/icons/$set" 2>/dev/null || true
done
rmdir "$HOME/.config/omarchy/icons" 2>/dev/null || true
rm -f "$HOME/.local/state/omarchy/current/icons/omarchy-dive.svg"
if command -v omarchy-theme-set-icons >/dev/null 2>&1; then
  omarchy-theme-set-icons >/dev/null 2>&1 || true
fi
if command -v omarchy-dock >/dev/null 2>&1; then
  omarchy-dock unpin omarchy-dive >/dev/null 2>&1 || true
  omarchy-dock unpin opendive >/dev/null 2>&1 || true
fi
rm -rf "$PLUGIN_DIR"
if command -v omarchy-shell >/dev/null 2>&1; then
  omarchy-shell -q shell rescanPlugins >/dev/null 2>&1 || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
fi
echo "Omarchy Dive user services, CLI symlinks, shell plugin, desktop entry and dock pin removed (project files and config kept)."
echo "Legacy voice engine service, drop-in, and binary were removed if present."
