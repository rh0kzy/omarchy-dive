import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Wayland

ShellRoot {
  id: root

  readonly property string statePath: Quickshell.env("OPENDIVE_STATE_PATH") || ((Quickshell.env("XDG_RUNTIME_DIR") || "/tmp") + "/opendive/state.json")
  readonly property string themePath: Quickshell.env("OPENDIVE_THEME_PATH") || ((Quickshell.env("HOME") || "") + "/.local/state/omarchy/current/theme/colors.toml")

  property var theme: ({
    accent: "#8bcbb1",
    background: "#142620",
    foreground: "#dfede5",
    muted: "#64887b",
    red: "#d88d91",
    dark_background: "#0f1e19",
    lighter_background: "#203b31"
  })
  property string phase: "idle"
  property string transcript: ""
  property string message: ""
  property string action: ""
  property string error: ""
  property var annotations: []
  property bool hideHud: false
  property bool showIdleMessage: false

  readonly property bool active: root.phase === "listening" || root.phase === "working" || root.phase === "error"
  readonly property bool hudVisible: !root.hideHud && (root.active || (root.phase === "idle" && root.showIdleMessage && root.message !== ""))
  readonly property bool annotationsVisible: !root.hideHud && root.annotations.length > 0
  readonly property color accentColor: root.phase === "error" ? String(root.theme.red || "#d88d91") : String(root.theme.accent || "#8bcbb1")

  function safeText(value, maxLength) {
    if (value === undefined || value === null) return ""
    return String(value).slice(0, maxLength)
  }

  function applyTheme(text) {
    var next = {
      accent: root.theme.accent,
      background: root.theme.background,
      foreground: root.theme.foreground,
      muted: root.theme.muted,
      red: root.theme.red,
      dark_background: root.theme.dark_background,
      lighter_background: root.theme.lighter_background
    }
    var lines = String(text || "").split("\n")
    var allowed = ["accent", "background", "foreground", "muted", "red", "dark_background", "lighter_background"]
    for (var i = 0; i < lines.length; i++) {
      var match = lines[i].match(/^\s*([A-Za-z_]+)\s*=\s*"?(#[0-9a-fA-F]{6})"?\s*$/)
      if (match && allowed.indexOf(match[1]) >= 0) next[match[1]] = match[2]
    }
    root.theme = next
  }

  function applyState(raw) {
    var text = String(raw || "").trim()
    if (!text) {
      if (root.phase !== "idle") {
        root.phase = "idle"
        root.message = ""
        root.transcript = ""
        root.action = ""
        root.error = ""
        root.annotations = []
        root.hideHud = false
        root.showIdleMessage = false
      }
      return
    }
    var parsed
    try {
      parsed = JSON.parse(text)
    } catch (e) {
      return
    }
    if (!parsed || typeof parsed !== "object") return

    var previousPhase = root.phase
    var previousMessage = root.message
    var nextPhase = (parsed.phase === "listening" || parsed.phase === "working" || parsed.phase === "error" || parsed.phase === "idle") ? parsed.phase : "idle"
    var nextMessage = root.safeText(parsed.message, 800)
    var nextTranscript = root.safeText(parsed.transcript, 4000)
    var nextAction = root.safeText(parsed.action, 400)
    var nextError = root.safeText(parsed.error, 800)
    var nextHide = parsed.hideHud === true

    var clean = []
    var rawAnnotations = Array.isArray(parsed.annotations) ? parsed.annotations : []
    for (var i = 0; i < rawAnnotations.length && i < 20; i++) {
      var a = rawAnnotations[i]
      if (!a || typeof a !== "object") continue
      var type = String(a.type || "")
      if (type !== "circle" && type !== "arrow" && type !== "text") continue
      var x = Number(a.x)
      var y = Number(a.y)
      if (!isFinite(x) || !isFinite(y)) continue
      var item = { type: type, x: x, y: y }
      if (type === "circle") {
        var radius = Number(a.radius !== undefined ? a.radius : 20)
        item.radius = isFinite(radius) ? Math.max(4, Math.min(2000, radius)) : 20
      }
      if (type === "arrow") {
        var x2 = Number(a.x2)
        var y2 = Number(a.y2)
        if (!isFinite(x2) || !isFinite(y2)) continue
        item.x2 = x2
        item.y2 = y2
      }
      if (type === "text") {
        item.text = root.safeText(a.text, 160)
        if (item.text === "") continue
      }
      if (typeof a.color === "string" && /^#[0-9a-fA-F]{6}$/.test(a.color)) item.color = a.color
      clean.push(item)
    }

    root.phase = nextPhase
    root.message = nextMessage
    root.transcript = nextTranscript
    root.action = nextAction
    root.error = nextError
    root.hideHud = nextHide
    root.annotations = clean

    if (nextPhase === "idle" && nextMessage !== "") {
      if (previousPhase !== "idle" || previousMessage !== nextMessage) {
        root.showIdleMessage = true
        hideTimer.restart()
      }
    } else {
      root.showIdleMessage = false
      hideTimer.stop()
    }
  }

  FileView {
    id: stateFile
    path: root.statePath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: root.applyState(text())
    onLoadFailed: root.applyState("")
  }

  FileView {
    id: themeFile
    path: root.themePath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: root.applyTheme(text())
    onLoadFailed: root.applyTheme("")
  }

  Timer {
    interval: 120
    repeat: true
    running: true
    onTriggered: stateFile.reload()
  }

  Timer {
    interval: 2000
    repeat: true
    running: true
    onTriggered: themeFile.reload()
  }

  Timer {
    id: hideTimer
    interval: 8000
    repeat: false
    onTriggered: root.showIdleMessage = false
  }

  Variants {
    model: Quickshell.screens

    PanelWindow {
      id: hudWindow
      required property var modelData
      screen: modelData
      visible: root.hudVisible
      anchors { top: true; left: true; right: true }
      margins { top: 18 }
      implicitHeight: 92
      color: "transparent"
      exclusionMode: ExclusionMode.Ignore
      WlrLayershell.layer: WlrLayer.Overlay
      WlrLayershell.namespace: "opendive-hud"
      WlrLayershell.keyboardFocus: WlrKeyboardFocus.None
      mask: Region { item: card }

      Rectangle {
        id: card
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.top: parent.top
        width: Math.min(600, parent.width - 32)
        height: 72
        radius: 16
        color: String(root.theme.background || "#142620")
        border.width: 1
        border.color: root.accentColor
        opacity: 0.97

        Rectangle {
          id: statusDot
          x: 18
          y: 30
          width: 12
          height: 12
          radius: 6
          color: root.accentColor
          SequentialAnimation on opacity {
            running: root.phase === "listening" || root.phase === "working"
            loops: Animation.Infinite
            NumberAnimation { from: 1.0; to: 0.35; duration: 650 }
            NumberAnimation { from: 0.35; to: 1.0; duration: 650 }
          }
        }

        Column {
          anchors.left: statusDot.right
          anchors.leftMargin: 14
          anchors.right: stopButton.left
          anchors.rightMargin: 12
          anchors.verticalCenter: parent.verticalCenter
          spacing: 4

          Text {
            width: parent.width
            elide: Text.ElideRight
            textFormat: Text.PlainText
            color: String(root.theme.foreground || "#dfede5")
            font.family: "monospace"
            font.pixelSize: 15
            font.bold: true
            text: root.phase === "listening" ? "OpenDive - listening"
              : root.phase === "working" ? "OpenDive - working"
              : root.phase === "error" ? "OpenDive - error"
              : root.message !== "" ? root.message
              : "OpenDive"
          }

          Text {
            width: parent.width
            elide: Text.ElideRight
            textFormat: Text.PlainText
            color: root.phase === "error" ? String(root.theme.red || "#d88d91") : String(root.theme.muted || "#64887b")
            font.family: "monospace"
            font.pixelSize: 12
            text: root.phase === "error" ? root.error
              : root.phase === "listening" ? (root.message !== "" ? root.message : "Speak, then press the shortcut again")
              : root.phase === "working" ? (root.transcript !== "" ? "\"" + root.transcript + "\"" : (root.action !== "" ? root.action : "Thinking..."))
              : root.transcript !== "" ? root.transcript
              : ""
          }
        }

        Rectangle {
          id: stopButton
          visible: root.phase !== "idle"
          anchors.right: parent.right
          anchors.rightMargin: 14
          anchors.verticalCenter: parent.verticalCenter
          width: 62
          height: 32
          radius: 9
          color: String(root.theme.lighter_background || "#203b31")
          border.width: 1
          border.color: String(root.theme.accent || "#8bcbb1")

          Text {
            anchors.centerIn: parent
            text: "Stop"
            textFormat: Text.PlainText
            color: String(root.theme.foreground || "#dfede5")
            font.family: "monospace"
            font.pixelSize: 12
            font.bold: true
          }

          MouseArea {
            anchors.fill: parent
            onClicked: Quickshell.execDetached(["opendive", "stop"])
          }
        }
      }
    }
  }

  Variants {
    model: Quickshell.screens

    PanelWindow {
      id: annotationWindow
      required property var modelData
      screen: modelData
      visible: root.annotationsVisible
      anchors { top: true; bottom: true; left: true; right: true }
      color: "transparent"
      exclusionMode: ExclusionMode.Ignore
      WlrLayershell.layer: WlrLayer.Overlay
      WlrLayershell.namespace: "opendive-annotations"
      WlrLayershell.keyboardFocus: WlrKeyboardFocus.None
      mask: Region {}

      Canvas {
        id: canvas
        anchors.fill: parent
        Component.onCompleted: requestPaint()
        onVisibleChanged: if (visible) requestPaint()

        Connections {
          target: root
          function onAnnotationsChanged() { canvas.requestPaint() }
          function onThemeChanged() { canvas.requestPaint() }
        }

        function drawArrow(ctx, a, color) {
          var endX = Number(a.x2 || a.x)
          var endY = Number(a.y2 || a.y)
          ctx.strokeStyle = color
          ctx.fillStyle = color
          ctx.lineWidth = 4
          ctx.beginPath()
          ctx.moveTo(a.x, a.y)
          ctx.lineTo(endX, endY)
          ctx.stroke()
          var angle = Math.atan2(endY - a.y, endX - a.x)
          var head = 16
          ctx.beginPath()
          ctx.moveTo(endX, endY)
          ctx.lineTo(endX - head * Math.cos(angle - Math.PI / 7), endY - head * Math.sin(angle - Math.PI / 7))
          ctx.lineTo(endX - head * Math.cos(angle + Math.PI / 7), endY - head * Math.sin(angle + Math.PI / 7))
          ctx.closePath()
          ctx.fill()
        }

        onPaint: {
          var ctx = getContext("2d")
          ctx.reset()
          ctx.clearRect(0, 0, width, height)
          for (var i = 0; i < root.annotations.length; i++) {
            var a = root.annotations[i]
            var color = a.color || String(root.theme.accent || "#8bcbb1")
            if (a.type === "circle") {
              var radius = Number(a.radius || 20)
              ctx.strokeStyle = color
              ctx.lineWidth = 4
              ctx.beginPath()
              ctx.arc(a.x, a.y, radius, 0, Math.PI * 2)
              ctx.stroke()
              ctx.fillStyle = color
              ctx.globalAlpha = 0.12
              ctx.fill()
              ctx.globalAlpha = 1.0
            } else if (a.type === "arrow") {
              drawArrow(ctx, a, color)
            } else if (a.type === "text") {
              ctx.fillStyle = color
              ctx.font = "bold 16px monospace"
              ctx.fillText(String(a.text || ""), a.x, a.y - 8)
            }
          }
        }
      }
    }
  }

}
