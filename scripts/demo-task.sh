#!/usr/bin/env bash
# Safe task-success demo for Omarchy Dive: opens a terminal window and finishes.
# Does not modify files or configuration. Run docs/demo-task.md for details.
set -euo pipefail

PROMPT="${1:-Open a terminal window and finish with the message: Terminal opened.}"

if [[ $PROMPT == "-h" || $PROMPT == "--help" ]]; then
  cat <<'EOF'
Usage: bash scripts/demo-task.sh [prompt]

Submits a harmless task to the running Omarchy Dive daemon and prints how to
watch it. The default opens a terminal window and finishes with
"Terminal opened." The prompt can be overridden with a custom harmless task.

Watch timings in another terminal:
  journalctl --user -f | grep --line-buffered 'omarchy-dive timings'

Stop at any time:
  omarchy-shell -q dive stop   (or HUD Stop / Super+Alt+X)
EOF
  exit 0
fi

if [[ -n ${OMARCHY_DIVE_BIN:-} ]]; then
  DIVE_BIN="$OMARCHY_DIVE_BIN"
elif command -v omarchy-dive >/dev/null 2>&1; then
  DIVE_BIN="$(command -v omarchy-dive)"
else
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  DIVE_BIN="$SCRIPT_DIR/../bin/omarchy-dive"
fi

if [[ ! -x $DIVE_BIN ]]; then
  echo "demo-task: omarchy-dive not found (set OMARCHY_DIVE_BIN or install Omarchy Dive)" >&2
  exit 1
fi

if ! "$DIVE_BIN" status >/dev/null 2>&1; then
  echo "demo-task: Omarchy Dive daemon is not reachable." >&2
  echo "The plugin service starts it automatically; enable the plugin with: omarchy plugin enable io.github.rh0kzy.omarchy-dive" >&2
  echo "Then check: omarchy-dive status --json" >&2
  exit 1
fi

cat <<EOF
Omarchy Dive task-success demo
  Task:   $PROMPT
  Watch:  journalctl --user -f | grep --line-buffered 'omarchy-dive timings'
  Status: omarchy-dive status --json
  Stop:   omarchy-shell -q dive stop (or HUD Stop / Super+Alt+X)

This sends a desktop screenshot to the configured provider. The task only opens
a terminal window; close it afterwards to clean up.
EOF

"$DIVE_BIN" ask "$PROMPT"

cat <<'EOF'
Task submitted. Wait for a line like:
  omarchy-dive timings: steps=2 total=...ms model=...ms capture=...ms settle=...ms tools=...ms
and for phase "idle" in `omarchy-dive status --json`.
EOF
