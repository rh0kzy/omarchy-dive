#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
XDG_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_ROOT="$XDG_CONFIG_HOME"
BIN_DIR="$HOME/.local/bin"
UNIT_DIR="$HOME/.config/systemd/user"
DESKTOP_DIR="$HOME/.local/share/applications"
ICON_DIR="$HOME/.local/share/icons/hicolor/scalable/apps"
PLUGIN_DIR="$CONFIG_ROOT/omarchy/plugins/rh0kzy.dive"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/omarchy/dive"

if ! command -v omarchy >/dev/null 2>&1; then
  echo "omarchy-dive: Omarchy is required (omarchy CLI not found)" >&2
  exit 1
fi

mkdir -p "$CONFIG_ROOT" "$BIN_DIR" "$UNIT_DIR" "$DESKTOP_DIR" "$ICON_DIR"
chmod +x "$REPO_DIR/bin/omarchy-dive" "$REPO_DIR/scripts/build-engine.sh" "$REPO_DIR/scripts/install.sh" "$REPO_DIR/scripts/uninstall.sh" 2>/dev/null || true
ln -sf "$REPO_DIR/bin/omarchy-dive" "$BIN_DIR/omarchy-dive"
rm -f "$BIN_DIR/opendive"

# Resolve the local voice engine binary: dev/test override, existing build, or source build.
VOICE_DEST="$BIN_DIR/omarchy-dive-voice"
VOICE_SRC="${OMARCHY_DIVE_VOICE_BIN:-}"
if [[ -z $VOICE_SRC ]]; then
  if [[ -x "$REPO_DIR/engine/target/release/omarchy-dive-voice" ]]; then
    VOICE_SRC="$REPO_DIR/engine/target/release/omarchy-dive-voice"
  else
    bash "$REPO_DIR/scripts/build-engine.sh" >/dev/null
    VOICE_SRC="$REPO_DIR/engine/target/release/omarchy-dive-voice"
  fi
fi
if [[ ! -x $VOICE_SRC ]]; then
  echo "omarchy-dive: voice engine binary not found or not executable: $VOICE_SRC" >&2
  exit 1
fi
if [[ ! -e $VOICE_DEST || ! $VOICE_SRC -ef $VOICE_DEST ]]; then
  install -m 755 "$VOICE_SRC" "$VOICE_DEST"
fi

# Migrate the legacy OpenDive config to the Omarchy-style path.
OLD_CONFIG="$CONFIG_ROOT/opendive/config.json"
NEW_CONFIG="$CONFIG_ROOT/omarchy/dive.json"
if [[ -f $OLD_CONFIG && ! -f $NEW_CONFIG ]]; then
  mkdir -p "$CONFIG_ROOT/omarchy"
  cp -f "$OLD_CONFIG" "$NEW_CONFIG"
  chmod 600 "$NEW_CONFIG" 2>/dev/null || true
  echo "Migrated config: $OLD_CONFIG -> $NEW_CONFIG"
fi

# Migrate OpenCode MCP command ["opendive","mcp"] to ["omarchy-dive","mcp"].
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

# Remove legacy user services.
systemctl --user disable --now opendive.service opendive-hud.service >/dev/null 2>&1 || true
rm -f "$UNIT_DIR/opendive.service" "$UNIT_DIR/opendive-hud.service"

# Desktop entry + theme-following app icon; clicking the dock icon toggles voice dictation.
# Install the Omarchy icon template overlay so omarchy-theme-set-icons draws it
# in the current theme's green, with a transparent background.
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

# Install the Omarchy shell plugin HUD.
if ! omarchy plugin validate "$REPO_DIR"; then
  echo "omarchy-dive: plugin validation failed for $REPO_DIR" >&2
  exit 1
fi
if [[ -d $PLUGIN_DIR ]]; then
  backup="$STATE_DIR/plugin-backup-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$backup"
  cp -R "$PLUGIN_DIR/." "$backup/" 2>/dev/null || true
fi
rm -rf "$PLUGIN_DIR"
mkdir -p "$PLUGIN_DIR"
cp -f "$REPO_DIR/manifest.json" "$PLUGIN_DIR/manifest.json"
cp -R "$REPO_DIR/plugin" "$PLUGIN_DIR/plugin"

omarchy-shell -q shell rescanPlugins >/dev/null 2>&1 || true
discovered=0
for _ in $(seq 1 40); do
  if omarchy plugin list --json 2>/dev/null | jq -e 'any(.[]; .id == "rh0kzy.dive")' >/dev/null 2>&1; then
    discovered=1
    break
  fi
  sleep 0.05
done
if (( discovered == 1 )); then
  if omarchy plugin list --json 2>/dev/null | jq -e 'any(.[]; .id == "rh0kzy.dive" and .enabled == true)' >/dev/null 2>&1; then
    echo "Plugin rh0kzy.dive already enabled"
  elif omarchy plugin enable rh0kzy.dive >/dev/null 2>&1; then
    echo "Plugin rh0kzy.dive enabled"
  else
    echo "Warning: could not enable plugin rh0kzy.dive; run: omarchy plugin enable rh0kzy.dive"
  fi
else
  echo "Warning: plugin rh0kzy.dive was not discovered by the running shell"
fi
echo "If the HUD does not appear, run: omarchy restart shell"

if systemctl --user list-unit-files ydotool.service >/dev/null 2>&1; then
  if systemctl --user enable --now ydotool.service; then
    echo "ydotool.service enabled"
  else
    echo "Warning: could not enable ydotool.service; pointer clicks/typing need it"
  fi
fi

for unit in omarchy-dive.service; do
  sed -e "s|@REPO_DIR@|$REPO_DIR|g" -e "s|@HOME@|$HOME|g" "$REPO_DIR/systemd/$unit.in" > "$UNIT_DIR/$unit"
done
VOICE_RUNTIME_ENV=""
if [[ -n ${XDG_RUNTIME_DIR:-} ]]; then
  VOICE_RUNTIME_ENV="Environment=XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR"
fi
sed \
  -e "s|@VOICE_BIN@|$VOICE_DEST|g" \
  -e "s|@HOME@|$HOME|g" \
  -e "s|@XDG_CONFIG_HOME@|$XDG_CONFIG_HOME|g" \
  -e "s|@XDG_DATA_HOME@|$XDG_DATA_HOME|g" \
  -e "s|@XDG_RUNTIME_ENV@|$VOICE_RUNTIME_ENV|g" \
  "$REPO_DIR/systemd/omarchy-dive-voice.service.in" > "$UNIT_DIR/omarchy-dive-voice.service"

# Import existing Hex settings, vocabulary, history and models before the voice service starts.
if ! "$BIN_DIR/omarchy-dive" voice migrate-hex; then
  echo "Warning: Hex voice migration did not complete; rerun: omarchy-dive voice migrate-hex"
fi

systemctl --user daemon-reload
if systemctl --user enable --now omarchy-dive-voice.service; then
  echo "omarchy-dive-voice.service enabled"
else
  echo "Warning: could not start omarchy-dive-voice.service; run: systemctl --user status omarchy-dive-voice.service"
fi
systemctl --user enable --now omarchy-dive.service
sleep 1

echo "Omarchy Dive sends screenshots + transcripts to your configured AI provider."
echo "Use a local provider (ollama / openai-compatible on 127.0.0.1) to keep data on this machine."
echo "Check data flow any time: omarchy-dive doctor"
echo
echo "Omarchy Dive installed from $REPO_DIR"
echo "  CLI:    $BIN_DIR/omarchy-dive (scaffold wrapper)"
echo "  App:    $DESKTOP_DIR/omarchy-dive.desktop (pinned to dock when omarchy-dock is available)"
echo "  Plugin: $PLUGIN_DIR (HUD inside omarchy-shell; restart the shell if it does not appear)"
echo "  Voice:  $VOICE_DEST (systemctl --user status omarchy-dive-voice.service)"
echo "  Daemon: systemctl --user status omarchy-dive.service"
echo
echo "Hex files and models were left in place; remove Hex manually (uninstall the hex package and ~/.local/share/hex) when you no longer need it."
echo
echo "Add these bindings to $HOME/.config/hypr/bindings.lua, then run 'hyprctl reload':"
sed -e 's/^/  /' "$REPO_DIR/scripts/hypr-bindings.lua"
echo
echo "Run: omarchy-dive doctor"
