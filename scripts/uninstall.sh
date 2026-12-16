#!/usr/bin/env bash
set -euo pipefail
systemctl --user disable --now opendive.service opendive-hud.service 2>/dev/null || true
rm -f "$HOME/.config/systemd/user/opendive.service" "$HOME/.config/systemd/user/opendive-hud.service"
systemctl --user daemon-reload 2>/dev/null || true
rm -f "$HOME/.local/bin/opendive"
rm -f "$HOME/.local/share/applications/opendive.desktop"
rm -f "$HOME/.local/share/icons/hicolor/scalable/apps/opendive.svg"
if command -v omarchy-dock >/dev/null 2>&1; then
  omarchy-dock unpin opendive >/dev/null 2>&1 || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
fi
echo "OpenDive user services, CLI symlink, desktop entry and dock pin removed (project files and config kept)."
