import QtQuick
import QtQuick.Shapes
import Quickshell
import Quickshell.Hyprland
import Quickshell.Io
import Quickshell.Wayland
import qs.Commons as Commons
import qs.Ui

// Omarchy Dive HUD — panel plugin for omarchy-shell.
// Reads daemon state from $XDG_RUNTIME_DIR/omarchy-dive/state.json (or
// OMARCHY_DIVE_STATE_PATH) and renders the Dive mark, status pill and annotations.
Item {
  id: root

  property var shell: null

  readonly property string statePath: Quickshell.env("OMARCHY_DIVE_STATE_PATH") || ((Quickshell.env("XDG_RUNTIME_DIR") || "/tmp") + "/omarchy-dive/state.json")
  readonly property string pluginDir: decodeURIComponent(String(Qt.resolvedUrl(".")).replace(/^file:\/\//, "")).replace(/\/+$/, "")
  readonly property string repoRoot: {
    var slash = root.pluginDir.lastIndexOf("/")
    return slash > 0 ? root.pluginDir.slice(0, slash) : root.pluginDir
  }
  readonly property string launcher: root.repoRoot + "/bin/omarchy-dive"

  function backend(args) {
    Quickshell.execDetached(["/bin/bash", root.launcher].concat(args))
  }
  readonly property int orbSize: 96
  readonly property int pillTop: 80
  readonly property int pillHeight: 38
  readonly property int contentHeight: 118
  readonly property int maxTextWidth: 620
  readonly property string gearGlyph: "\u2699"
  // Prefer the monitor of the last capture (state.captureMonitor), so pinned
  // capture.monitor and annotations stay aligned. Fall back to the active
  // window's monitor, then the focused monitor.
  function screenForMonitorName(name) {
    if (!name) return null
    var screens = Quickshell.screens || []
    for (var i = 0; i < screens.length; i += 1) {
      if (screens[i] && screens[i].name === name) return screens[i]
    }
    return null
  }
  readonly property var activeHudMonitor: {
    var active = Hyprland.activeToplevel
    if (active && active.monitor) return active.monitor
    return Hyprland.focusedMonitor || null
  }
  readonly property var hudMonitor: {
    var capture = root.captureMonitor
    if (capture && capture.name && root.screenForMonitorName(capture.name)) return capture
    return root.activeHudMonitor
  }
  readonly property var hudScreen: {
    var capture = root.captureMonitor
    if (capture && capture.name) {
      var capturedScreen = root.screenForMonitorName(capture.name)
      if (capturedScreen) return capturedScreen
    }
    var active = root.activeHudMonitor
    if (active && active.name) {
      var activeScreen = root.screenForMonitorName(active.name)
      if (activeScreen) return activeScreen
    }
    var screens = Quickshell.screens || []
    for (var j = 0; j < screens.length; j += 1) {
      var candidate = screens[j]
      if (candidate && candidate.name && candidate.name !== "FALLBACK" && candidate.width > 0 && candidate.height > 0) return candidate
    }
    return screens.length > 0 ? screens[0] : null
  }
  // Annotations are stored in Hyprland layout coordinates; shift them into the
  // overlay surface's local logical coordinates on monitors away from 0,0.
  readonly property real layoutOriginX: root.hudMonitor ? (Number(root.hudMonitor.x) || 0) : 0
  readonly property real layoutOriginY: root.hudMonitor ? (Number(root.hudMonitor.y) || 0) : 0
  readonly property string markPath: "M84 54h96v12h-96zM84 66h120v12h-120zM84 78h36v12h-36zM180 78h36v12h-36zM84 90h36v12h-36zM180 90h36v12h-36zM84 102h36v12h-36zM180 102h36v12h-36zM84 114h36v12h-36zM180 114h36v12h-36zM84 126h36v12h-36zM180 126h36v12h-36zM84 138h36v12h-36zM180 138h36v12h-36zM84 150h36v12h-36zM180 150h36v12h-36zM84 162h36v12h-36zM180 162h36v12h-36zM84 174h36v12h-36zM180 174h36v12h-36zM84 186h36v12h-36zM180 186h36v12h-36zM84 198h36v12h-36zM180 198h36v12h-36zM84 210h36v12h-36zM180 210h36v12h-36zM84 222h120v12h-120zM84 234h96v12h-96z"

  property string phase: "idle"
  property string transcript: ""
  property string message: ""
  property string action: ""
  property string error: ""
  property string confirmationId: ""
  property string confirmationTitle: ""
  property string confirmationDetail: ""
  property var annotations: []
  property var captureMonitor: null
  property bool hideHud: false
  property bool showIdleMessage: false
  property real orbScale: 1.0
  property real sheenT: -170
  property int displayedPillHeight: root.pillHeight
  property bool settingsOpen: false
  property string settingProvider: "opencode"
  property string settingModel: "deepseek-v4.1-flash"
  property string settingCaptureMode: "monitor"
  property bool settingConfirm: true
  property bool settingAutoStop: true
  property bool settingBargeIn: true
  property string settingSpeakReplies: "off"
  property string settingLanguage: "en"
  readonly property string configRoot: Quickshell.env("XDG_CONFIG_HOME") || ((Quickshell.env("HOME") || "") + "/.config")
  readonly property string configPath: Quickshell.env("OMARCHY_DIVE_CONFIG") || (root.configRoot + "/omarchy/dive.json")

  readonly property bool hasConfirmation: root.confirmationId !== ""
  readonly property bool active: root.phase === "listening" || root.phase === "working" || root.phase === "confirming" || root.phase === "error"
  readonly property bool hudVisible: !root.hideHud && (root.active || root.settingsOpen || (root.phase === "idle" && root.showIdleMessage && (root.message !== "" || root.transcript !== "")))
  readonly property bool annotationsVisible: !root.hideHud && root.annotations.length > 0
  // Lock must close any visible HUD surface, including an idle settings popup.
  readonly property bool lockWatchActive: root.active || root.settingsOpen || root.hudVisible

  Commons.Translations {
    id: strings
    directory: Qt.resolvedUrl("i18n")
  }

  function safeText(value, maxLength) {
    if (value === undefined || value === null) return ""
    return String(value).slice(0, maxLength)
  }

  // Approval prompts must render unambiguously: escape everything outside
  // printable ASCII so bidi controls, zero-width and format characters are visible.
  function escapeApprovalText(value) {
    var text = String(value || "")
    var out = ""
    for (var i = 0; i < text.length; i += 1) {
      var code = text.charCodeAt(i)
      if (code >= 32 && code <= 126) {
        out += text.charAt(i)
      } else {
        var hex = code.toString(16)
        while (hex.length < 4) hex = "0" + hex
        out += "\\u" + hex
      }
    }
    return out
  }

  function shadeBands(color) {
    const h = color.hslHue < 0 ? 0 : color.hslHue
    const l = color.hslLightness
    const s = color.hslSaturation
    const mid = Math.max(0.45, Math.min(0.72, l))
    const l0 = Math.min(0.92, mid + (1 - mid) * 0.62)
    const l1 = Math.min(0.84, mid + (1 - mid) * 0.30)
    const l3 = Math.max(0.28, mid * 0.66)
    const l4 = Math.max(0.18, mid * 0.38)
    return [
      Qt.hsla(h, s, l0, 1),
      Qt.hsla(h, s, l1, 1),
      Qt.hsla(h, s, mid, 1),
      Qt.hsla(h, s * 0.65, l3, 1),
      Qt.hsla(h, s * 0.50, l4, 1)
    ]
  }

  readonly property var markBands: shadeBands(Commons.Color.accent)

  function shortLabel(value) {
    var text = String(value || "").replace(/\s+/g, " ").trim()
    if (text.length > 32) return text.slice(0, 31) + "\u2026"
    return text
  }

  function applyConfig(raw) {
    var parsed = null
    try {
      parsed = JSON.parse(String(raw || ""))
    } catch (e) {
      parsed = null
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) parsed = {}
    var capture = parsed.capture && typeof parsed.capture === "object" ? parsed.capture : {}
    var safety = parsed.safety && typeof parsed.safety === "object" ? parsed.safety : {}
    var voice = parsed.voice && typeof parsed.voice === "object" ? parsed.voice : {}
    root.settingProvider = root.safeText(parsed.provider || "opencode", 64)
    root.settingModel = root.safeText(parsed.model || "deepseek-v4.1-flash", 120)
    root.settingCaptureMode = capture.mode === "window" ? "window" : "monitor"
    root.settingConfirm = safety.requireConfirmation !== false
    root.settingAutoStop = voice.autoStopOnSilence !== false
    root.settingBargeIn = voice.bargeIn !== false
    root.settingSpeakReplies = (voice.speakReplies === "final" || voice.speakReplies === "all") ? voice.speakReplies : "off"
    root.settingLanguage = (typeof voice.language === "string" && voice.language.length > 0) ? root.safeText(voice.language, 16) : "en"
  }

  function setSetting(key, value) {
    root.backend(["settings", "set", String(key), String(value)])
  }

  function cycleCaptureMode() {
    var next = root.settingCaptureMode === "window" ? "monitor" : "window"
    root.settingCaptureMode = next
    root.setSetting("capture.mode", next)
  }

  function cycleSpeakReplies() {
    var next = root.settingSpeakReplies === "off" ? "final" : (root.settingSpeakReplies === "final" ? "all" : "off")
    root.settingSpeakReplies = next
    root.setSetting("voice.speakReplies", next)
  }

  function speakRepliesLabel() {
    if (root.settingSpeakReplies === "final") return strings.t("settings.speakReplies.final")
    if (root.settingSpeakReplies === "all") return strings.t("settings.speakReplies.all")
    return strings.t("settings.speakReplies.off")
  }

  function cycleLanguage() {
    var choices = ["en", "fr", "ar", "es"]
    var index = choices.indexOf(root.settingLanguage)
    var next = index < 0 ? choices[0] : choices[(index + 1) % choices.length]
    root.settingLanguage = next
    root.setSetting("voice.language", next)
  }

  function computeStatus() {
    if (root.phase === "listening") return strings.t("listening")
    if (root.phase === "confirming") {
      var detail = root.escapeApprovalText(root.confirmationDetail !== "" ? root.confirmationDetail : root.confirmationTitle)
      return strings.t("allowPrompt") + (detail !== "" ? " " + detail : "")
    }
    if (root.phase === "working") {
      var a = String(root.action || "")
      if (a.indexOf("Running ") === 0) {
        var tool = a.slice(8).replace(/\.+$/, "")
        var keys = {
          click: "tool.click",
          move_mouse: "tool.move_mouse",
          type_text: "tool.type_text",
          press_key: "tool.press_key",
          scroll: "tool.scroll",
          drag: "tool.drag",
          open_app: "tool.open_app",
          request_approval: "tool.request_approval",
          annotate: "tool.annotate",
          clear_annotations: "tool.clear_annotations",
          wait: "tool.wait",
          finish: "tool.finish"
        }
        if (keys[tool]) return strings.t(keys[tool])
        return tool
      }
      if (a.indexOf("Looking at the screen") === 0) return strings.t("looking")
      if (a.indexOf("Deciding") === 0) return strings.t("deciding")
      if (a.indexOf("Transcribing") === 0) return strings.t("transcribing")
      if (a.indexOf("Thinking") === 0) return strings.t("thinking")
      if (a.length > 0) return shortLabel(a.replace(/\.+$/, ""))
      return strings.t("working")
    }
    if (root.phase === "error") return root.error !== "" ? root.error : strings.t("error")
    if (root.message !== "") return root.message
    if (root.transcript !== "") return root.transcript
    return strings.t("app")
  }

  readonly property string statusLabel: computeStatus()

  function resetHud() {
    hideTimer.stop()
    root.phase = "idle"
    root.message = ""
    root.transcript = ""
    root.action = ""
    root.error = ""
    root.confirmationId = ""
    root.confirmationTitle = ""
    root.confirmationDetail = ""
    root.annotations = []
    root.captureMonitor = null
    root.hideHud = false
    root.showIdleMessage = false
    root.settingsOpen = false
  }

  function close() {
    root.resetHud()
  }

  function applyState(raw) {
    var text = String(raw || "").trim()
    if (!text) {
      root.resetHud()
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
    var nextCaptureMonitor = null
    if (parsed.captureMonitor && typeof parsed.captureMonitor === "object") {
      var cm = parsed.captureMonitor
      var cmName = root.safeText(cm.name, 120)
      var cmX = Number(cm.x)
      var cmY = Number(cm.y)
      var cmScale = Number(cm.scale)
      if (cmName !== "" && isFinite(cmX) && isFinite(cmY) && isFinite(cmScale) && cmScale > 0) {
        nextCaptureMonitor = { name: cmName, x: cmX, y: cmY, scale: cmScale }
      }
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
    root.captureMonitor = nextCaptureMonitor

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
    onLoadFailed: root.close()
  }

  FileView {
    id: configFile
    path: root.configPath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: root.applyConfig(text())
    onLoadFailed: root.applyConfig("")
  }

  Timer {
    id: hideTimer
    interval: 6500
    repeat: false
    onTriggered: root.showIdleMessage = false
  }

  SequentialAnimation on orbScale {
    running: root.active && !Commons.Style.reduceMotion
    loops: Animation.Infinite
    onRunningChanged: if (!running) root.orbScale = 1.0
    NumberAnimation { from: 0.975; to: 1.025; duration: Commons.Style.duration(root.phase === "listening" ? 780 : 1500); easing.type: Easing.InOutSine }
    NumberAnimation { from: 1.025; to: 0.975; duration: Commons.Style.duration(root.phase === "listening" ? 780 : 1500); easing.type: Easing.InOutSine }
  }

  // Screensaver/About-inspired sheen: a soft diagonal glint crosses the D while active.
  SequentialAnimation on sheenT {
    running: root.active && !Commons.Style.reduceMotion
    loops: Animation.Infinite
    NumberAnimation { from: -170; to: 110; duration: Commons.Style.duration(1400); easing.type: Easing.InOutQuad }
    PauseAnimation { duration: Commons.Style.duration(2200) }
  }

  Connections {
    target: root.shell
    ignoreUnknownSignals: true
    function onSessionLockedChanged() {
      if (root.shell && root.shell.sessionLocked && root.lockWatchActive) {
        root.close()
        root.backend(["stop"])
      }
    }
  }

  // Third-party panel plugins do not receive the shell's sessionLocked
  // binding, so probe the lock plugin's IPC while the HUD is active.
  Process {
    id: lockProbe
    running: false
    command: ["omarchy-shell", "lock", "isLocked"]
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        if (text.trim() === "true" && root.lockWatchActive) {
          root.close()
          root.backend(["stop"])
        }
      }
    }
  }

  Timer {
    id: lockTimer
    interval: 1000
    repeat: true
    running: root.lockWatchActive
    onTriggered: if (!lockProbe.running) lockProbe.running = true
  }

  Commons.ShellIpc {
    target: "dive"
    function refresh(): string {
      stateFile.reload()
      return "ok"
    }
    function update(payloadJson: string): string {
      root.applyState(payloadJson)
      return "ok"
    }
    function close(): string {
      root.close()
      return "ok"
    }
    function hold(): string {
      root.backend(["hold"])
      return "ok"
    }
    function release(): string {
      root.backend(["release"])
      return "ok"
    }
    function listen(): string {
      root.backend(["listen"])
      return "ok"
    }
    function stop(): string {
      root.backend(["stop"])
      return "ok"
    }
    function quick(): string {
      root.backend(["quick"])
      return "ok"
    }
    function rewrite(): string {
      root.backend(["quick", "--rewrite"])
      return "ok"
    }
    function settings(): string {
      root.settingsOpen = !root.settingsOpen
      if (root.settingsOpen) configFile.reload()
      return "ok"
    }
  }

  OverlayWindow {
    id: hudWindow
    shown: root.hudVisible
    screen: root.hudScreen
    shownKeyboardFocus: WlrKeyboardFocus.None
    WlrLayershell.namespace: "omarchy-dive-hud"
    mask: Region {
      item: pill
      Region { item: root.settingsOpen ? settingsCard : null }
    }

    Item {
      id: hudRoot
      anchors.horizontalCenter: parent.horizontalCenter
      anchors.top: parent.top
      anchors.topMargin: 10
      width: Math.max(root.orbSize, pill.width, root.settingsOpen ? settingsCard.width : 0)
      height: Math.max(root.contentHeight, root.pillTop + root.displayedPillHeight + 4, root.settingsOpen ? root.pillTop + root.displayedPillHeight + 8 + settingsCard.height + 4 : 0)
      opacity: 0
      transform: Translate { id: hudSlide; y: -(hudRoot.height + 24) }

      states: State {
        name: "visible"
        when: root.hudVisible
        PropertyChanges { target: hudRoot; opacity: 1 }
        PropertyChanges { target: hudSlide; y: 0 }
      }

      transitions: Transition {
        to: "visible"
        ParallelAnimation {
          NumberAnimation {
            target: hudRoot
            property: "opacity"
            to: 1
            duration: Commons.Style.duration(160)
            easing.type: Easing.OutCubic
          }
          NumberAnimation {
            target: hudSlide
            property: "y"
            to: 0
            duration: Commons.Style.duration(220)
            easing.type: Easing.OutQuint
          }
        }
      }

      Item {
        id: orbRoot
        width: root.orbSize
        height: root.orbSize
        x: Math.round((hudRoot.width - width) / 2)
        y: 0
        scale: root.orbScale
        transformOrigin: Item.Center

        Item {
          width: 300
          height: 300
          scale: root.orbSize / 300
          transformOrigin: Item.TopLeft

          Shape {
            anchors.fill: parent

            // Five-band accent shading from Omarchy's splash/About logo (Logo.qml).
            ShapePath {
              strokeColor: "transparent"
              fillGradient: LinearGradient {
                x1: 0
                y1: 54
                x2: 0
                y2: 246
                GradientStop { position: 0.0; color: root.markBands[0] }
                GradientStop { position: 0.26; color: root.markBands[1] }
                GradientStop { position: 0.5; color: root.markBands[2] }
                GradientStop { position: 0.74; color: root.markBands[3] }
                GradientStop { position: 1.0; color: root.markBands[4] }
              }
              PathSvg {
                path: root.markPath
              }
            }

            // Moving diagonal sheen like Omarchy's About branding animation.
            ShapePath {
              strokeColor: "transparent"
              fillGradient: LinearGradient {
                x1: root.sheenT
                y1: root.sheenT
                x2: root.sheenT + 360
                y2: root.sheenT + 360
                GradientStop { position: 0.0; color: Qt.rgba(1, 1, 1, 0) }
                GradientStop { position: 0.42; color: Qt.rgba(1, 1, 1, 0) }
                GradientStop { position: 0.5; color: Qt.rgba(1, 1, 1, 0.55) }
                GradientStop { position: 0.58; color: Qt.rgba(1, 1, 1, 0) }
                GradientStop { position: 1.0; color: Qt.rgba(1, 1, 1, 0) }
              }
              PathSvg {
                path: root.markPath
              }
            }
          }
        }
      }

      Rectangle {
        id: pill
        y: root.pillTop
        x: Math.round((hudRoot.width - width) / 2)
        width: label.width + 18 + 12 + (root.hasConfirmation ? 118 : 0) + 36 + 28 + 8
        height: Math.max(root.pillHeight, label.implicitHeight + 16)
        radius: Math.min(height / 2, 22)
        onHeightChanged: root.displayedPillHeight = height
        border.width: 1
        border.color: Commons.Color.popups.border
        color: Commons.Color.popups.background

        TextMetrics {
          id: labelMetrics
          font.family: Commons.Style.font.family
          font.pixelSize: Commons.Style.font.heading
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
          color: Commons.Color.popups.text
          font.family: Commons.Style.font.family
          font.pixelSize: Commons.Style.font.heading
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
          x: stopButton.x - 36 - 118

          Rectangle {
            width: 53
            height: 28
            radius: 14
            color: Commons.Color.accent
            border.width: 1
            border.color: Commons.Color.popups.border

            Text {
              anchors.centerIn: parent
              text: strings.t("allow")
              textFormat: Text.PlainText
              color: Commons.Color.background
              font.family: Commons.Style.font.family
              font.pixelSize: Commons.Style.font.bodySmall
              font.weight: Font.DemiBold
              renderType: Text.NativeRendering
            }

            MouseArea {
              anchors.fill: parent
              cursorShape: Qt.PointingHandCursor
              onClicked: root.backend(["confirm", root.confirmationId])
            }
          }

          Rectangle {
            width: 53
            height: 28
            radius: 14
            color: "transparent"
            border.width: 1
            border.color: Commons.Color.popups.border

            Text {
              anchors.centerIn: parent
              text: strings.t("deny")
              textFormat: Text.PlainText
              color: Commons.Color.popups.text
              font.family: Commons.Style.font.family
              font.pixelSize: Commons.Style.font.bodySmall
              font.weight: Font.DemiBold
              renderType: Text.NativeRendering
            }

            MouseArea {
              anchors.fill: parent
              cursorShape: Qt.PointingHandCursor
              onClicked: root.backend(["deny", root.confirmationId])
            }
          }
        }

        Rectangle {
          id: gearButton
          width: 28
          height: 28
          radius: 14
          color: "transparent"
          border.width: 1
          border.color: Commons.Color.popups.border
          anchors.verticalCenter: parent.verticalCenter
          x: stopButton.x - 8 - width

          Text {
            anchors.centerIn: parent
            text: root.gearGlyph
            textFormat: Text.PlainText
            color: Commons.Color.popups.text
            font.family: Commons.Style.font.family
            font.pixelSize: Commons.Style.font.bodySmall
            renderType: Text.NativeRendering
          }

          MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: {
              root.settingsOpen = !root.settingsOpen
              if (root.settingsOpen) configFile.reload()
            }
          }
        }

        Rectangle {
          id: stopButton
          width: 28
          height: 28
          radius: 14
          color: Commons.Color.popups.text
          anchors.verticalCenter: parent.verticalCenter
          x: parent.width - 8 - width
          scale: stopArea.pressed ? 0.92 : 1.0
          Behavior on scale {
            NumberAnimation {
              duration: Commons.Style.duration(100)
              easing.type: Easing.OutCubic
            }
          }

          Rectangle {
            anchors.centerIn: parent
            width: 10
            height: 10
            radius: 2.5
            color: Commons.Color.popups.background
          }

          MouseArea {
            id: stopArea
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: root.backend(["stop"])
          }
        }
      }

      Rectangle {
        id: settingsCard
        visible: root.settingsOpen
        x: Math.round((hudRoot.width - width) / 2)
        y: root.pillTop + root.displayedPillHeight + 8
        width: 320
        height: settingsColumn.implicitHeight + 20
        radius: 14
        border.width: 1
        border.color: Commons.Color.popups.border
        color: Commons.Color.popups.background

        Column {
          id: settingsColumn
          x: 12
          y: 10
          width: parent.width - 24
          spacing: 2

          Text {
            text: strings.t("settings.title")
            textFormat: Text.PlainText
            color: Commons.Color.popups.text
            font.family: Commons.Style.font.family
            font.pixelSize: Commons.Style.font.heading
            font.weight: Font.DemiBold
            bottomPadding: 4
          }

          SettingRow {
            label: strings.t("settings.provider")
            valueText: root.settingProvider
            interactiveRow: false
          }

          SettingRow {
            label: strings.t("settings.model")
            valueText: root.settingModel
            interactiveRow: false
          }

          SettingRow {
            label: strings.t("settings.capture")
            valueText: root.settingCaptureMode === "window" ? strings.t("settings.capture.window") : strings.t("settings.capture.monitor")
            onActivated: root.cycleCaptureMode()
          }

          SettingToggleRow {
            label: strings.t("settings.confirm")
            checked: root.settingConfirm
            onToggled: {
              root.settingConfirm = !root.settingConfirm
              root.setSetting("safety.requireConfirmation", root.settingConfirm ? "true" : "false")
            }
          }

          SettingToggleRow {
            label: strings.t("settings.autoStop")
            checked: root.settingAutoStop
            onToggled: {
              root.settingAutoStop = !root.settingAutoStop
              root.setSetting("voice.autoStopOnSilence", root.settingAutoStop ? "true" : "false")
            }
          }

          SettingToggleRow {
            label: strings.t("settings.bargeIn")
            checked: root.settingBargeIn
            onToggled: {
              root.settingBargeIn = !root.settingBargeIn
              root.setSetting("voice.bargeIn", root.settingBargeIn ? "true" : "false")
            }
          }

          SettingRow {
            label: strings.t("settings.speakReplies")
            valueText: root.speakRepliesLabel()
            onActivated: root.cycleSpeakReplies()
          }

          SettingRow {
            label: strings.t("settings.language")
            valueText: root.settingLanguage
            onActivated: root.cycleLanguage()
          }
        }
      }
    }
  }

  OverlayWindow {
    id: annotationWindow
    shown: root.annotationsVisible
    screen: root.hudScreen
    shownKeyboardFocus: WlrKeyboardFocus.None
    WlrLayershell.namespace: "omarchy-dive-annotations"
    mask: Region {}

    Canvas {
      id: canvas
      anchors.fill: parent
      Component.onCompleted: requestPaint()
      onVisibleChanged: if (visible) requestPaint()

      Connections {
        target: root
        function onAnnotationsChanged() {
          canvas.requestPaint()
        }
        function onLayoutOriginXChanged() {
          if (canvas.visible) canvas.requestPaint()
        }
        function onLayoutOriginYChanged() {
          if (canvas.visible) canvas.requestPaint()
        }
      }

      function drawArrow(ctx, a, color, offsetX, offsetY) {
        var startX = Number(a.x) - offsetX
        var startY = Number(a.y) - offsetY
        var endX = Number(a.x2 !== undefined ? a.x2 : a.x) - offsetX
        var endY = Number(a.y2 !== undefined ? a.y2 : a.y) - offsetY
        ctx.strokeStyle = color
        ctx.fillStyle = color
        ctx.lineWidth = 5
        ctx.beginPath()
        ctx.moveTo(startX, startY)
        ctx.lineTo(endX, endY)
        ctx.stroke()
        var angle = Math.atan2(endY - startY, endX - startX)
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
        var defaultColor = String(Commons.Color.accent)
        var offsetX = root.layoutOriginX
        var offsetY = root.layoutOriginY
        for (var i = 0; i < root.annotations.length; i++) {
          var a = root.annotations[i]
          var color = a.color || defaultColor
          var ax = Number(a.x) - offsetX
          var ay = Number(a.y) - offsetY
          ctx.save()
          ctx.shadowColor = String(Commons.Color.background)
          ctx.shadowBlur = 10
          ctx.shadowOffsetY = 2
          if (a.type === "circle") {
            var radius = Number(a.radius || 20)
            ctx.strokeStyle = color
            ctx.lineWidth = 5
            ctx.beginPath()
            ctx.arc(ax, ay, radius, 0, Math.PI * 2)
            ctx.stroke()
            ctx.fillStyle = color
            ctx.globalAlpha = 0.14
            ctx.fill()
            ctx.globalAlpha = 1.0
          } else if (a.type === "arrow") {
            drawArrow(ctx, a, color, offsetX, offsetY)
          } else if (a.type === "text") {
            ctx.fillStyle = color
            ctx.font = "600 " + Commons.Style.font.heading + "px " + Commons.Style.font.family
            ctx.fillText(String(a.text || ""), ax, ay - 8)
          }
          ctx.restore()
        }
      }
    }
  }

  component SettingRow: Rectangle {
    id: row
    property string label: ""
    property string valueText: ""
    property bool interactiveRow: true
    signal activated()
    width: parent ? parent.width : 0
    height: 30
    radius: 8
    color: row.interactiveRow && rowMouse.containsMouse ? Commons.Style.hoverFill : "transparent"

    Text {
      anchors.left: parent.left
      anchors.leftMargin: 6
      anchors.right: valueLabel.left
      anchors.rightMargin: 8
      anchors.verticalCenter: parent.verticalCenter
      text: row.label
      textFormat: Text.PlainText
      color: Commons.Color.popups.text
      font.family: Commons.Style.font.family
      font.pixelSize: Commons.Style.font.caption
      elide: Text.ElideRight
    }

    Text {
      id: valueLabel
      anchors.right: parent.right
      anchors.rightMargin: 6
      anchors.verticalCenter: parent.verticalCenter
      width: Math.min(row.width * 0.52, Math.max(1, implicitWidth))
      horizontalAlignment: Text.AlignRight
      text: row.valueText
      textFormat: Text.PlainText
      color: row.interactiveRow ? Commons.Color.accent : Commons.Color.popups.text
      font.family: Commons.Style.font.family
      font.pixelSize: Commons.Style.font.caption
      elide: Text.ElideMiddle
    }

    MouseArea {
      id: rowMouse
      anchors.fill: parent
      hoverEnabled: row.interactiveRow
      enabled: row.interactiveRow
      cursorShape: row.interactiveRow ? Qt.PointingHandCursor : Qt.ArrowCursor
      onClicked: row.activated()
    }
  }

  component SettingToggleRow: Rectangle {
    id: toggleRow
    property string label: ""
    property bool checked: false
    signal toggled()
    width: parent ? parent.width : 0
    height: 32
    radius: 8
    color: toggleMouse.containsMouse ? Commons.Style.hoverFill : "transparent"

    Text {
      anchors.left: parent.left
      anchors.leftMargin: 6
      anchors.right: toggleSwitch.left
      anchors.rightMargin: 8
      anchors.verticalCenter: parent.verticalCenter
      text: toggleRow.label
      textFormat: Text.PlainText
      color: Commons.Color.popups.text
      font.family: Commons.Style.font.family
      font.pixelSize: Commons.Style.font.caption
      elide: Text.ElideRight
    }

    ToggleSwitch {
      id: toggleSwitch
      anchors.right: parent.right
      anchors.rightMargin: 4
      anchors.verticalCenter: parent.verticalCenter
      checked: toggleRow.checked
      interactive: false
      cursorRing: false
      trackHeight: 20
    }

    MouseArea {
      id: toggleMouse
      anchors.fill: parent
      hoverEnabled: true
      cursorShape: Qt.PointingHandCursor
      onClicked: toggleRow.toggled()
    }
  }
}
