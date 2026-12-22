#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}"
PLUGIN_ID="io.github.rh0kzy.omarchy-dive"
LEGACY_PLUGIN_ID="rh0kzy.dive"
DEFAULT_REPO_URL="https://github.com/rh0kzy/omarchy-dive.git"
BIN_DIR="$HOME/.local/bin"
UNIT_DIR="$HOME/.config/systemd/user"
DESKTOP_DIR="$HOME/.local/share/applications"
ICON_DIR="$HOME/.local/share/icons/hicolor/scalable/apps"
PLUGIN_DIR="$CONFIG_ROOT/omarchy/plugins/$PLUGIN_ID"
LEGACY_PLUGIN_DIR="$CONFIG_ROOT/omarchy/plugins/$LEGACY_PLUGIN_ID"
OLD_CONFIG="$CONFIG_ROOT/opendive/config.json"
NEW_CONFIG="$CONFIG_ROOT/omarchy/dive.json"

MIGRATE=0
while (( $# > 0 )); do
  case "$1" in
  --yes | -y) shift ;;
  --migrate) MIGRATE=1; shift ;;
  -h | --help)
    echo "Usage: bash scripts/install.sh [--yes] [--migrate]"
    echo "Adds optional Omarchy Dive desktop integration (CLI symlink, icon, launcher, dock pin)."
    echo "The plugin itself is installed with: omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable"
    echo "--migrate also migrates legacy OpenDive config and OpenCode MCP entries."
    exit 0
    ;;
  *) echo "omarchy-dive: unknown option: $1" >&2; exit 2 ;;
  esac
done

if ! command -v omarchy >/dev/null 2>&1; then
  echo "omarchy-dive: Omarchy is required (omarchy CLI not found)" >&2
  exit 1
fi

mkdir -p "$CONFIG_ROOT" "$BIN_DIR" "$UNIT_DIR" "$DESKTOP_DIR" "$ICON_DIR"
chmod +x "$REPO_DIR/bin/omarchy-dive" "$REPO_DIR/scripts/install.sh" "$REPO_DIR/scripts/uninstall.sh" 2>/dev/null || true

# Optional: remove the legacy systemd daemon, old voice engine service and old plugin checkout
# BEFORE enabling the new plugin so a legacy daemon cannot overlap with the supervised one.
if [[ -d $LEGACY_PLUGIN_DIR ]]; then
  omarchy plugin disable "$LEGACY_PLUGIN_ID" >/dev/null 2>&1 || true
  rm -rf "$LEGACY_PLUGIN_DIR"
fi
systemctl --user disable --now omarchy-dive-voice.service omarchy-dive.service opendive.service opendive-hud.service >/dev/null 2>&1 || true
rm -f "$UNIT_DIR/opendive.service" "$UNIT_DIR/opendive-hud.service" "$UNIT_DIR/omarchy-dive-voice.service" "$UNIT_DIR/omarchy-dive.service"
rm -rf "$UNIT_DIR/omarchy-dive-voice.service.d"
rm -f "$BIN_DIR/omarchy-dive-voice" "$BIN_DIR/opendive"
systemctl --user daemon-reload >/dev/null 2>&1 || true

# Install the shell plugin through Omarchy (no plugin files are copied by this script).
plugin_list="$(omarchy plugin list --json 2>/dev/null || printf '[]')"
if printf '%s' "$plugin_list" | jq -e --arg id "$PLUGIN_ID" 'any(.[]; .id == $id and .enabled == true)' >/dev/null 2>&1; then
  echo "Plugin $PLUGIN_ID already enabled"
elif printf '%s' "$plugin_list" | jq -e --arg id "$PLUGIN_ID" 'any(.[]; .id == $id)' >/dev/null 2>&1; then
  if omarchy plugin enable "$PLUGIN_ID" >/dev/null 2>&1; then
    echo "Plugin $PLUGIN_ID enabled"
  else
    echo "Warning: could not enable plugin $PLUGIN_ID; run: omarchy plugin enable $PLUGIN_ID"
  fi
else
  url="$(git -C "$REPO_DIR" remote get-url origin 2>/dev/null || true)"
  [[ -n $url ]] || url="$DEFAULT_REPO_URL"
  omarchy plugin add "$url" --enable --yes
fi
omarchy-shell -q shell rescanPlugins >/dev/null 2>&1 || true
echo "If the HUD does not appear, run: omarchy restart shell"

if (( MIGRATE )); then
  if [[ -f $OLD_CONFIG && ! -f $NEW_CONFIG ]]; then
    mkdir -p "$CONFIG_ROOT/omarchy"
    cp -f "$OLD_CONFIG" "$NEW_CONFIG"
    chmod 600 "$NEW_CONFIG" 2>/dev/null || true
    echo "Migrated config: $OLD_CONFIG -> $NEW_CONFIG"
  fi

  migrate_opencode_mcp() {
    local seen=" " cfg result
    local candidates=(
      "$CONFIG_ROOT/opencode/opencode.jsonc"
      "$CONFIG_ROOT/opencode/opencode.json"
      "$HOME/.config/opencode/opencode.jsonc"
      "$HOME/.config/opencode/opencode.json"
    )
    for cfg in "${candidates[@]}"; do
      case "$seen" in *" $cfg "*) continue ;; esac
      seen="$seen$cfg "
      [[ -f $cfg ]] || continue
      grep -q '"opendive"' "$cfg" || continue
      if ! command -v python3 >/dev/null 2>&1; then
        echo "Warning: update the opendive MCP command in $cfg to use \"omarchy-dive\" mcp"
        continue
      fi
      result=$(python3 - "$cfg" <<'PY'
import datetime, re, shutil, sys
path = sys.argv[1]
with open(path, "r", encoding="utf-8") as handle:
    text = handle.read()
updated = re.sub(r'(\[\s*)"opendive"(\s*,\s*"mcp"\s*\])', r'\1"omarchy-dive"\2', text)
updated = re.sub(r'"opendive"(\s*:\s*\{)', r'"omarchy-dive"\1', updated)
if updated != text:
    shutil.copy2(path, path + ".bak." + datetime.datetime.now().strftime("%Y%m%d-%H%M%S"))
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(updated)
    print("changed")
else:
    print("unchanged")
PY
)
      if [[ $result == changed ]]; then
        echo "Migrated OpenCode MCP command in $cfg to omarchy-dive"
      else
        echo "Note: $cfg still mentions opendive; make sure its MCP command uses [\"omarchy-dive\", \"mcp\"]"
      fi
    done
  }
  migrate_opencode_mcp
fi

# Optional desktop integration: CLI symlink, theme-following icon, launcher, dock pin.
CLI_TARGET="$REPO_DIR/bin/omarchy-dive"
if [[ -f "$PLUGIN_DIR/manifest.json" && -x "$PLUGIN_DIR/bin/omarchy-dive" ]]; then
  CLI_TARGET="$PLUGIN_DIR/bin/omarchy-dive"
fi
ln -sf "$CLI_TARGET" "$BIN_DIR/omarchy-dive"

ICON_TEMPLATE="$REPO_DIR/plugin/assets/omarchy-dive.svg.tpl"
ICON_FALLBACK="$REPO_DIR/plugin/assets/omarchy-dive.svg"
for set in papercraft arcade original; do
  if [[ -d "/usr/share/omarchy/icons/$set" || -d "$HOME/.config/omarchy/icons/$set" || $set == original ]]; then
    mkdir -p "$HOME/.config/omarchy/icons/$set"
    cp -f "$ICON_TEMPLATE" "$HOME/.config/omarchy/icons/$set/omarchy-dive.svg.tpl"
  fi
done
rm -f "$ICON_DIR/omarchy-dive.svg"
if command -v omarchy-theme-set-icons >/dev/null 2>&1; then
  omarchy-theme-set-icons >/dev/null 2>&1 || true
fi
if [[ ! -e $ICON_DIR/omarchy-dive.svg ]]; then
  cp -f "$ICON_FALLBACK" "$ICON_DIR/omarchy-dive.svg"
fi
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
rm -f "$DESKTOP_DIR/opendive.desktop" "$ICON_DIR/opendive.svg"
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
fi
if command -v omarchy-dock >/dev/null 2>&1; then
  omarchy-dock unpin opendive >/dev/null 2>&1 || true
  omarchy-dock pin omarchy-dive >/dev/null 2>&1 || true
fi

if systemctl --user list-unit-files ydotool.service >/dev/null 2>&1; then
  if systemctl --user enable --now ydotool.service; then
    echo "ydotool.service enabled"
  else
    echo "Warning: could not enable ydotool.service; pointer clicks/typing need it"
  fi
fi

echo "Omarchy Dive sends screenshots + transcripts to your configured AI provider."
echo "Use a local provider (ollama / openai-compatible on 127.0.0.1) to keep data on this machine."
echo "Check data flow any time: omarchy-dive doctor"
echo
echo "Omarchy Dive desktop integration installed from $REPO_DIR"
echo "  CLI:    $BIN_DIR/omarchy-dive -> $CLI_TARGET"
echo "  App:    $DESKTOP_DIR/omarchy-dive.desktop (pinned to dock when omarchy-dock is available)"
echo "  Plugin: $PLUGIN_ID inside omarchy-shell (HUD + bundled daemon); restart the shell if it does not appear"
echo
echo "Add these bindings to $HOME/.config/hypr/bindings.lua, then run 'hyprctl reload':"
sed -e 's/^/  /' "$REPO_DIR/scripts/hypr-bindings.lua"
echo
echo "Run: omarchy-dive doctor"
