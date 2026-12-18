import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Wayland

ShellRoot {
  id: root

  readonly property string statePath: Quickshell.env("OMARCHY_DIVE_STATE_PATH") || ((Quickshell.env("XDG_RUNTIME_DIR") || "/tmp") + "/omarchy-dive/state.json")
  readonly property string uiFont: "Inter"
  readonly property int orbSize: 96
  readonly property int pillTop: 80
  readonly property int pillHeight: 38
  readonly property int contentHeight: 118
  readonly property int maxTextWidth: 620

  property string phase: "idle"
  property string transcript: ""
  property string message: ""
  property string action: ""
  property string error: ""
  property string confirmationId: ""
  property string confirmationTitle: ""
  property string confirmationDetail: ""
  property var annotations: []
  property bool hideHud: false
  property bool showIdleMessage: false
  property real orbScale: 1.0
  property int displayedPillHeight: root.pillHeight

  readonly property bool hasConfirmation: root.confirmationId !== ""
  readonly property bool active: root.phase === "listening" || root.phase === "working" || root.phase === "confirming" || root.phase === "error"
  readonly property bool hudVisible: !root.hideHud && (root.active || (root.phase === "idle" && root.showIdleMessage && (root.message !== "" || root.transcript !== "")))
  readonly property bool annotationsVisible: !root.hideHud && root.annotations.length > 0

  function safeText(value, maxLength) {
    if (value === undefined || value === null) return ""
    return String(value).slice(0, maxLength)
  }

  function shortLabel(value) {
    var text = String(value || "").replace(/\s+/g, " ").trim()
    if (text.length > 32) return text.slice(0, 31) + "\u2026"
    return text
  }

  function computeStatus() {
    if (root.phase === "listening") return "Listening"
    if (root.phase === "confirming") {
      var detail = root.confirmationDetail !== "" ? root.confirmationDetail : root.confirmationTitle
      return "Allow? " + detail
    }
    if (root.phase === "working") {
      var a = String(root.action || "")
      if (a.indexOf("Running ") === 0) {
        var tool = a.slice(8).replace(/\.+$/, "")
        var names = {
          click: "Clicking",
          move_mouse: "Moving pointer",
          type_text: "Typing",
          press_key: "Pressing keys",
          scroll: "Scrolling",
          drag: "Dragging",
          open_app: "Opening app",
          request_approval: "Asking approval",
          annotate: "Annotating",
          clear_annotations: "Clearing annotations",
          wait: "Waiting",
          finish: "Finishing"
        }
        return names[tool] || tool
      }
      if (a.indexOf("Looking at the screen") === 0) return "Looking at screen"
      if (a.indexOf("Deciding") === 0) return "Deciding"
      if (a.indexOf("Transcribing") === 0) return "Transcribing"
      if (a.indexOf("Thinking") === 0) return "Thinking"
      if (a.length > 0) return shortLabel(a.replace(/\.+$/, ""))
      return "Working"
    }
    if (root.phase === "error") return root.error !== "" ? root.error : "Error"
    if (root.message !== "") return root.message
    if (root.transcript !== "") return root.transcript
    return "Omarchy Dive"
  }

  readonly property string statusLabel: computeStatus()

  function applyState(raw) {
    var text = String(raw || "").trim()
    if (!text) {
      if (root.phase !== "idle") {
        root.phase = "idle"
        root.message = ""
        root.transcript = ""
        root.action = ""
        root.error = ""
        root.confirmationId = ""
        root.confirmationTitle = ""
        root.confirmationDetail = ""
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
    var nextPhase = (parsed.phase === "listening" || parsed.phase === "working" || parsed.phase === "confirming" || parsed.phase === "error" || parsed.phase === "idle") ? parsed.phase : "idle"
    var nextMessage = root.safeText(parsed.message, 8000)
    var nextTranscript = root.safeText(parsed.transcript, 8000)
    var nextAction = root.safeText(parsed.action, 400)
    var nextError = root.safeText(parsed.error, 8000)
    var nextHide = parsed.hideHud === true
    var nextConfId = ""
    var nextConfTitle = ""
    var nextConfDetail = ""
    if (parsed.confirmation && typeof parsed.confirmation === "object") {
      nextConfId = root.safeText(parsed.confirmation.id, 120)
      nextConfTitle = root.safeText(parsed.confirmation.title, 200)
      nextConfDetail = root.safeText(parsed.confirmation.detail, 8000)
    }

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
    root.confirmationId = nextConfId
    root.confirmationTitle = nextConfTitle
    root.confirmationDetail = nextConfDetail
    root.hideHud = nextHide
    root.annotations = clean

    if (nextPhase === "idle" && (nextMessage !== "" || nextTranscript !== "")) {
      if (previousPhase !== "idle" || previousMessage !== nextMessage) {
        root.showIdleMessage = true
        var idleText = nextMessage !== "" ? nextMessage : nextTranscript
        hideTimer.interval = Math.min(20000, Math.max(6500, 4000 + idleText.length * 45))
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

  Timer {
    interval: 120
    repeat: true
    running: true
    onTriggered: stateFile.reload()
  }

  Timer {
    id: hideTimer
    interval: 6500
    repeat: false
    onTriggered: root.showIdleMessage = false
  }

  SequentialAnimation on orbScale {
    running: root.active
    loops: Animation.Infinite
    onRunningChanged: if (!running) root.orbScale = 1.0
    NumberAnimation { from: 0.975; to: 1.025; duration: root.phase === "listening" ? 780 : 1500; easing.type: Easing.InOutSine }
    NumberAnimation { from: 1.025; to: 0.975; duration: root.phase === "listening" ? 780 : 1500; easing.type: Easing.InOutSine }
  }

  Variants {
    model: Quickshell.screens

    PanelWindow {
      id: hudWindow
      required property var modelData
      screen: modelData
      visible: root.hudVisible
      anchors { top: true; left: true; right: true }
      margins { top: 10 }
      implicitHeight: Math.max(140, root.pillTop + root.displayedPillHeight + 22)
      color: "transparent"
      exclusionMode: ExclusionMode.Ignore
      WlrLayershell.layer: WlrLayer.Overlay
      WlrLayershell.namespace: "omarchy-dive-hud"
      WlrLayershell.keyboardFocus: WlrKeyboardFocus.None
      mask: Region { item: pill }

      Item {
        id: hudRoot
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.top: parent.top
        width: Math.max(root.orbSize, pill.width)
        height: Math.max(root.contentHeight, root.pillTop + root.displayedPillHeight + 4)

        Item {
          id: orbRoot
          width: root.orbSize
          height: root.orbSize
          x: Math.round((hudRoot.width - width) / 2)
          y: 0
          scale: root.orbScale
          transformOrigin: Item.Center

          Image {
            id: orbImage
            anchors.fill: parent
            source: "skydive-orb.svg"
            sourceSize: Qt.size(200, 200)
            fillMode: Image.PreserveAspectFit
            smooth: true
            mipmap: true
          }
        }

        Rectangle {
          id: pill
          y: root.pillTop
          x: Math.round((hudRoot.width - width) / 2)
          width: label.width + 18 + 12 + 28 + 8 + (root.hasConfirmation ? 118 : 0)
          height: Math.max(root.pillHeight, label.implicitHeight + 16)
          radius: Math.min(height / 2, 22)
          onHeightChanged: root.displayedPillHeight = height
          border.width: 1
          border.color: Qt.rgba(1, 1, 1, 0.68)
          gradient: Gradient {
            GradientStop { position: 0.0; color: Qt.rgba(0.95, 0.99, 1.0, 0.84) }
            GradientStop { position: 0.55; color: Qt.rgba(0.83, 0.95, 1.0, 0.76) }
            GradientStop { position: 1.0; color: Qt.rgba(0.62, 0.89, 1.0, 0.66) }
          }

          Rectangle {
            anchors.fill: parent
            anchors.topMargin: -1
            anchors.bottomMargin: -1
            anchors.leftMargin: -1
            anchors.rightMargin: -1
            radius: parent.radius + 1
            color: "transparent"
            border.width: 1
            border.color: Qt.rgba(1, 1, 1, 0.28)
            z: -1
          }

          TextMetrics {
            id: labelMetrics
            font.family: root.uiFont
            font.pixelSize: 19
            font.weight: Font.DemiBold
            text: root.statusLabel
          }

          Text {
            id: label
            x: 18
            anchors.verticalCenter: parent.verticalCenter
            width: Math.min(labelMetrics.advanceWidth, root.maxTextWidth)
            wrapMode: Text.Wrap
            text: root.statusLabel
            textFormat: Text.PlainText
            color: "#06152e"
            font.family: root.uiFont
            font.pixelSize: 19
            font.weight: Font.DemiBold
            renderType: Text.NativeRendering
          }

          Row {
            id: confirmButtons
            visible: root.hasConfirmation
            spacing: 6
            width: 112
            height: 28
            anchors.verticalCenter: parent.verticalCenter
            x: stopButton.x - 118

            Rectangle {
              width: 53
              height: 28
              radius: 14
              color: "#06152e"
              border.width: 1
              border.color: Qt.rgba(1, 1, 1, 0.35)

              Text {
                anchors.centerIn: parent
                text: "Allow"
                textFormat: Text.PlainText
                color: "#ffffff"
                font.family: root.uiFont
                font.pixelSize: 12
                font.weight: Font.DemiBold
                renderType: Text.NativeRendering
              }

              MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: Quickshell.execDetached(["omarchy-dive", "confirm", root.confirmationId])
              }
            }

            Rectangle {
              width: 53
              height: 28
              radius: 14
              color: Qt.rgba(0.02, 0.08, 0.18, 0.10)
              border.width: 1
              border.color: Qt.rgba(0.02, 0.08, 0.18, 0.45)

              Text {
                anchors.centerIn: parent
                text: "Deny"
                textFormat: Text.PlainText
                color: "#06152e"
                font.family: root.uiFont
                font.pixelSize: 12
                font.weight: Font.DemiBold
                renderType: Text.NativeRendering
              }

              MouseArea {
                anchors.fill: parent
                cursorShape: Qt.PointingHandCursor
                onClicked: Quickshell.execDetached(["omarchy-dive", "deny", root.confirmationId])
              }
            }
          }

          Rectangle {
            id: stopButton
            width: 28
            height: 28
            radius: 14
            color: "#05070d"
            anchors.verticalCenter: parent.verticalCenter
            x: parent.width - 8 - width
            scale: stopArea.pressed ? 0.92 : 1.0
            Behavior on scale { NumberAnimation { duration: 100; easing.type: Easing.OutCubic } }

            Rectangle {
              anchors.centerIn: parent
              width: 10
              height: 10
              radius: 2.5
              color: "#ffffff"
            }

            MouseArea {
              id: stopArea
              anchors.fill: parent
              cursorShape: Qt.PointingHandCursor
              onClicked: Quickshell.execDetached(["omarchy-dive", "stop"])
            }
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
      WlrLayershell.namespace: "omarchy-dive-annotations"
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
        }

        function drawArrow(ctx, a, color) {
          var endX = Number(a.x2 || a.x)
          var endY = Number(a.y2 || a.y)
          ctx.strokeStyle = color
          ctx.fillStyle = color
          ctx.lineWidth = 5
          ctx.beginPath()
          ctx.moveTo(a.x, a.y)
          ctx.lineTo(endX, endY)
          ctx.stroke()
          var angle = Math.atan2(endY - a.y, endX - a.x)
          var head = 18
          ctx.beginPath()
          ctx.moveTo(endX, endY)
          ctx.lineTo(endX - head * Math.cos(angle - Math.PI / 7), endY - head * Math.sin(angle - Math.PI / 7))
          ctx.lineTo(endX - head * Math.cos(angle + Math.PI / 7), endY - head * Math.sin(angle + Math.PI / 7))
          ctx.closePath()
          ctx.fill()
        }

        onPaint: {
          var ctx = getContext("2d")
          ctx.clearRect(0, 0, width, height)
          for (var i = 0; i < root.annotations.length; i++) {
            var a = root.annotations[i]
            var color = a.color || "#4ecbff"
            ctx.save()
            ctx.shadowColor = "rgba(0, 10, 34, 0.45)"
            ctx.shadowBlur = 10
            ctx.shadowOffsetY = 2
            if (a.type === "circle") {
              var radius = Number(a.radius || 20)
              ctx.strokeStyle = color
              ctx.lineWidth = 5
              ctx.beginPath()
              ctx.arc(a.x, a.y, radius, 0, Math.PI * 2)
              ctx.stroke()
              ctx.fillStyle = color
              ctx.globalAlpha = 0.14
              ctx.fill()
              ctx.globalAlpha = 1.0
            } else if (a.type === "arrow") {
              drawArrow(ctx, a, color)
            } else if (a.type === "text") {
              ctx.fillStyle = color
              ctx.font = "600 18px Inter, sans-serif"
              ctx.fillText(String(a.text || ""), a.x, a.y - 8)
            }
            ctx.restore()
          }
        }
      }
    }
  }
}
