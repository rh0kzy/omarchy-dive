#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
BIN_DIR="$HOME/.local/bin"
UNIT_DIR="$HOME/.config/systemd/user"
DESKTOP_DIR="$HOME/.local/share/applications"
ICON_DIR="$HOME/.local/share/icons/hicolor/scalable/apps"

mkdir -p "$BIN_DIR" "$UNIT_DIR" "$DESKTOP_DIR" "$ICON_DIR"
chmod +x "$REPO_DIR/bin/omarchy-dive" "$REPO_DIR/scripts/install.sh" "$REPO_DIR/scripts/uninstall.sh" 2>/dev/null || true
ln -sf "$REPO_DIR/bin/omarchy-dive" "$BIN_DIR/omarchy-dive"

# Desktop entry + app icon (Skydive-style orb); clicking the dock icon toggles Hex listening.
cp -f "$REPO_DIR/hud/skydive-orb.svg" "$ICON_DIR/omarchy-dive.svg"
cat > "$DESKTOP_DIR/omarchy-dive.desktop" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=Omarchy Dive
GenericName=Voice Computer-Use Assistant
Comment=Voice computer-use assistant for Omarchy
Exec=$BIN_DIR/omarchy-dive listen
Icon=omarchy-dive
Terminal=false
Categories=Utility;Accessibility;
Keywords=voice;assistant;ai;computer-use;
StartupNotify=false
EOF
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
fi
if command -v omarchy-dock >/dev/null 2>&1; then
  omarchy-dock pin omarchy-dive >/dev/null 2>&1 || true
fi

if systemctl --user list-unit-files ydotool.service >/dev/null 2>&1; then
  if systemctl --user enable --now ydotool.service; then
    echo "ydotool.service enabled"
  else
    echo "Warning: could not enable ydotool.service; pointer clicks/typing need it"
  fi
fi

for unit in omarchy-dive.service omarchy-dive-hud.service; do
  sed -e "s|@REPO_DIR@|$REPO_DIR|g" -e "s|@HOME@|$HOME|g" "$REPO_DIR/systemd/$unit.in" > "$UNIT_DIR/$unit"
done

systemctl --user daemon-reload
systemctl --user enable --now omarchy-dive.service omarchy-dive-hud.service
sleep 1

echo
echo "Omarchy Dive installed from $REPO_DIR"
echo "  CLI:  $BIN_DIR/omarchy-dive (scaffold wrapper)"
echo "  App:  $DESKTOP_DIR/omarchy-dive.desktop (pinned to dock when omarchy-dock is available)"
echo "  HUD:  systemctl --user status omarchy-dive-hud.service"
echo "  Daemon: systemctl --user status omarchy-dive.service"
echo
echo "Add these bindings to $HOME/.config/hypr/bindings.lua, then run 'hyprctl reload':"
sed -e 's/^/  /' "$REPO_DIR/scripts/hypr-bindings.lua"
echo
echo "Run: omarchy-dive doctor"
