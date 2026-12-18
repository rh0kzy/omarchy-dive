#!/usr/bin/env bash
set -euo pipefail
systemctl --user disable --now omarchy-dive.service omarchy-dive-hud.service 2>/dev/null || true
rm -f "$HOME/.config/systemd/user/omarchy-dive.service" "$HOME/.config/systemd/user/omarchy-dive-hud.service"
systemctl --user daemon-reload 2>/dev/null || true
rm -f "$HOME/.local/bin/omarchy-dive"
rm -f "$HOME/.local/share/applications/omarchy-dive.desktop"
rm -f "$HOME/.local/share/icons/hicolor/scalable/apps/omarchy-dive.svg"
if command -v omarchy-dock >/dev/null 2>&1; then
  omarchy-dock unpin omarchy-dive >/dev/null 2>&1 || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
fi
echo "Omarchy Dive user services, CLI symlink, desktop entry and dock pin removed (project files and config kept)."
