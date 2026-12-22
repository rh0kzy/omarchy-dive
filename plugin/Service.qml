import QtQuick
import Quickshell
import Quickshell.Io

// Omarchy Dive backend supervisor: keeps the Bun daemon alive while the
// plugin is enabled. The daemon is single-instance (owned by the plugin's
// runtime lock), so an old systemd daemon or a second shell cannot double-run it.
Item {
  id: root
  visible: false

  readonly property string pluginDir: decodeURIComponent(String(Qt.resolvedUrl(".")).replace(/^file:\/\//, "")).replace(/\/+$/, "")
  readonly property string repoRoot: {
    var slash = root.pluginDir.lastIndexOf("/")
    return slash > 0 ? root.pluginDir.slice(0, slash) : root.pluginDir
  }
  readonly property string launcher: root.repoRoot + "/bin/omarchy-dive"
  readonly property string hexStatePath: (Quickshell.env("OMARCHY_DIVE_RUNTIME_DIR") || ((Quickshell.env("XDG_RUNTIME_DIR") || "/tmp") + "/omarchy-dive")) + "/hex.json"
  readonly property string cleanupScript: 'state="$1"; [ -f "$state" ] || exit 0; hex dictation cancel >/dev/null 2>&1 || true; pos=$(cat "$state" 2>/dev/null); if [ -n "$pos" ] && [ "$pos" != "hidden" ]; then hex settings set indicator_position "$pos" >/dev/null 2>&1 || true; fi; rm -f "$state"'

  property int failures: 0
  property double startedAt: 0
  property string lastStderr: ""

  // Best-effort graceful shutdown + Hex cleanup on disable/remove/shell reload.
  // Runs /bin/bash directly (not a script inside the plugin folder) so it still
  // works if the plugin folder is deleted immediately after unload.
  Component.onDestruction: {
    if (backend.running) backend.signal(15)
    Quickshell.execDetached(["/bin/bash", "-c", root.cleanupScript, "omarchy-dive-cleanup", root.hexStatePath])
  }

  Process {
    id: backend
    command: ["/bin/bash", root.launcher, "daemon"]
    running: true

    stdout: SplitParser {
      onRead: function(line) {
        if (line) console.log("omarchy-dive:", line)
      }
    }
    stderr: SplitParser {
      onRead: function(line) {
        if (line) {
          console.warn("omarchy-dive:", line)
          root.lastStderr = line
        }
      }
    }
    onStarted: {
      root.startedAt = Date.now()
      root.lastStderr = ""
    }
    onExited: function(code) {
      if (Date.now() - root.startedAt >= 30000) root.failures = 0
      if (code === 0 && root.lastStderr.indexOf("already running") >= 0) {
        // Another daemon owns the lock: retry later in case it is stopped.
        retryTimer.interval = 30000
        retryTimer.restart()
        return
      }
      if (code !== 0 && root.failures < 5) {
        root.failures += 1
        retryTimer.interval = 2000
        retryTimer.restart()
      }
    }
  }

  Timer {
    id: retryTimer
    interval: 2000
    repeat: false
    onTriggered: backend.running = true
  }
}
