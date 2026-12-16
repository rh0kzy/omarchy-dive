#!/usr/bin/env bash
set -euo pipefail
systemctl --user disable --now opendive.service opendive-hud.service 2>/dev/null || true
rm -f "$HOME/.config/systemd/user/opendive.service" "$HOME/.config/systemd/user/opendive-hud.service"
systemctl --user daemon-reload 2>/dev/null || true
rm -f "$HOME/.local/bin/opendive"
echo "OpenDive user services and CLI symlink removed (project files and config kept)."
