import QtQuick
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

  property int failures: 0
  property double startedAt: 0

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
        if (line) console.warn("omarchy-dive:", line)
      }
    }
    onStarted: root.startedAt = Date.now()
    onExited: function(code) {
      if (Date.now() - root.startedAt >= 30000) root.failures = 0
      if (code !== 0 && root.failures < 5) {
        root.failures += 1
        restartTimer.restart()
      }
    }
  }

  Timer {
    id: restartTimer
    interval: 2000
    repeat: false
    onTriggered: backend.running = true
  }
}
