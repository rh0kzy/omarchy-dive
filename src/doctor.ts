import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig, getPaths, Config, DivePaths } from "./config";
import { runCommand, RunCommand } from "./exec";
import { checkProvider, isLocalApiBaseUrl } from "./provider";
import { VoiceEngineClient, VoiceHealth } from "./voice-engine";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  required: boolean;
  detail: string;
}

export interface DoctorDeps {
  run?: RunCommand;
  fetch?: typeof fetch;
  which?: (cmd: string) => string | null;
  env?: NodeJS.ProcessEnv;
  config?: Config;
  paths?: DivePaths;
  fileExists?: (path: string) => boolean;
  accessWritable?: (path: string) => boolean;
  voiceHealth?: () => Promise<VoiceHealth>;
}

const defaultWhich = (cmd: string): string | null => {
  const result = Bun.spawnSync(["sh", "-c", 'command -v "$1"', "sh", cmd]);
  const path = result.stdout.toString().trim();
  return result.exitCode === 0 && path ? path : null;
};

export async function runDoctor(deps: DoctorDeps = {}): Promise<DoctorCheck[]> {
  const run = deps.run ?? runCommand;
  const fetchImpl = deps.fetch ?? fetch;
  const which = deps.which ?? defaultWhich;
  const env = deps.env ?? process.env;
  const config = deps.config ?? loadConfig(env);
  const paths = deps.paths ?? getPaths(env);
  const fileExists = deps.fileExists ?? existsSync;
  const accessWritable =
    deps.accessWritable ??
    ((p: string) => {
      try {
        accessSync(p, constants.W_OK);
        return true;
      } catch {
        return false;
      }
    });
  const home = env.HOME || homedir();
  const checkVoiceHealth =
    deps.voiceHealth ??
    (() => new VoiceEngineClient({ env, paths, fetch: fetchImpl }).health());
  let voiceHealthResult: VoiceHealth | null = null;
  let voiceHealthError: string | null = null;
  try {
    voiceHealthResult = await checkVoiceHealth();
  } catch (error) {
    voiceHealthError = error instanceof Error ? error.message : String(error);
  }
  const checks: DoctorCheck[] = [];
  const add = (name: string, ok: boolean, detail: string, required = true) => {
    checks.push({ name, ok, required, detail });
  };

  add(
    "bun",
    typeof Bun !== "undefined",
    typeof Bun !== "undefined" ? "Bun " + Bun.version : "Bun runtime not detected",
  );

  const omarchy = await run("omarchy", ["version"], { timeoutMs: 5000 });
  let omarchyOk = false;
  let omarchyDetail = "";
  if (omarchy.code === 0 && !omarchy.timedOut && omarchy.stdout.trim()) {
    const version = omarchy.stdout.trim().split(/\s+/)[0] ?? "";
    const match = /^(\d+)\.(\d+)/.exec(version);
    if (match) {
      const major = Number(match[1]);
      const minor = Number(match[2]);
      omarchyOk = major > 4 || (major === 4 && minor >= 6);
      omarchyDetail = "Omarchy " + version + (omarchyOk ? "" : " (needs Omarchy 4.6+ with shell plugin support)");
    } else {
      omarchyDetail = "Could not parse omarchy version: " + omarchy.stdout.trim();
    }
  } else {
    omarchyDetail =
      "omarchy CLI not available (Omarchy is required): " + (omarchy.stderr.trim() || omarchy.error || "command failed");
  }
  add("omarchy", omarchyOk, omarchyDetail);

  const shellPing = await run("omarchy-shell", ["shell", "ping"], { timeoutMs: 5000 });
  const shellOk = shellPing.code === 0 && !shellPing.timedOut;
  add(
    "omarchy-shell",
    shellOk,
    shellOk ? "shell IPC ok" : "omarchy-shell ping failed: " + (shellPing.stderr.trim() || shellPing.error || "timeout"),
    false,
  );

  const dictationDefault = await run("omarchy", ["default", "dictation"], { timeoutMs: 5000 });
  const dictationBackend =
    dictationDefault.code === 0 && !dictationDefault.timedOut ? dictationDefault.stdout.trim() : "";

  const providerResult = await checkProvider(config, { env, run, fetchImpl });
  add("provider", providerResult.ok, providerResult.detail);

  const local = isLocalApiBaseUrl(config.apiBaseUrl);
  add(
    "data-flow",
    true,
    "provider=" + config.provider + " -> " + config.apiBaseUrl +
      (local
        ? " (local: screenshots/transcripts stay on this machine)"
        : " (cloud: screenshots, transcripts and quick-write text go to this provider)"),
    false,
  );

  const grim = which("grim");
  add("grim", Boolean(grim), grim ? "found " + grim : "grim not found (install grim)");

  const monitors = await run("hyprctl", ["monitors", "-j"], { timeoutMs: 5000 });
  let monOk = monitors.code === 0 && !monitors.timedOut;
  let monDetail = monOk
    ? "hyprctl monitors ok"
    : "hyprctl monitors failed: " + (monitors.stderr.trim() || monitors.error || "timeout");
  if (monOk) {
    try {
      const parsed = JSON.parse(monitors.stdout) as Array<{
        name?: string;
        width?: number;
        height?: number;
        scale?: number;
      }>;
      monOk = Array.isArray(parsed) && parsed.length > 0;
      const m = parsed[0];
      monDetail = monOk
        ? String(parsed.length) +
          " monitor(s); primary " +
          String(m?.name) +
          " " +
          String(m?.width) +
          "x" +
          String(m?.height) +
          " scale " +
          String(m?.scale)
        : "no monitors reported";
    } catch (error) {
      monOk = false;
      monDetail = "Could not parse hyprctl monitors JSON: " + (error instanceof Error ? error.message : String(error));
    }
  }
  add("hyprland", monOk, monDetail);

  const ydotool = which("ydotool");
  const uinputWritable = accessWritable("/dev/uinput");
  const ydoService = await run("systemctl", ["--user", "is-active", "ydotool.service"], { timeoutMs: 5000 });
  const ydoActive = ydoService.code === 0 && ydoService.stdout.trim() === "active";
  const ydoOk = Boolean(ydotool) && uinputWritable && ydoActive;
  add(
    "ydotool",
    ydoOk,
    "binary=" +
      (ydotool ? "yes" : "no") +
      ", /dev/uinput writable=" +
      (uinputWritable ? "yes" : "no") +
      ", service=" +
      (ydoService.stdout.trim() || "unknown"),
  );

  const wtype = which("wtype");
  add("wtype", Boolean(wtype), wtype ? "found " + wtype + " (optional; keys use ydotool)" : "not installed (optional; keys use ydotool)", false);
  const wlCopy = which("wl-copy");
  const wlPaste = which("wl-paste");
  add("clipboard", Boolean(wlCopy && wlPaste), "wl-copy=" + (wlCopy ? "yes" : "no") + ", wl-paste=" + (wlPaste ? "yes" : "no") + " (needed for layout-independent text typing)");

  const voiceEngineBinary = which("omarchy-dive-voice");
  const localVoiceEngine = join(home, ".local", "bin", "omarchy-dive-voice");
  const voiceEnginePath = voiceEngineBinary ?? (fileExists(localVoiceEngine) ? localVoiceEngine : null);
  add(
    "voice-engine",
    Boolean(voiceEnginePath),
    voiceEnginePath ? "found " + voiceEnginePath : "not found (run scripts/install.sh or build engine)",
  );

  const systemctlHint = "systemctl --user start omarchy-dive-voice.service";
  const voiceServiceOk = voiceHealthResult !== null;
  let voiceServiceDetail: string;
  if (voiceServiceOk) {
    voiceServiceDetail =
      "voice service ok, model=" +
      String(voiceHealthResult?.model?.id ?? "unknown") +
      " (" +
      String(voiceHealthResult?.model?.name ?? "unknown") +
      ")";
  } else {
    const reason = voiceHealthError ?? "not running";
    voiceServiceDetail = reason.includes(systemctlHint)
      ? reason
      : "voice service unavailable: " + reason + " (start it with: " + systemctlHint + ")";
  }
  add("voice-service", voiceServiceOk, voiceServiceDetail);

  const voiceModel = voiceHealthResult?.model;
  const voiceModelReady = Boolean(voiceModel && (voiceModel.ready === true || voiceModel.installed === true));
  add(
    "voice-model",
    voiceModelReady,
    voiceModelReady
      ? "model=" + String(voiceModel?.id ?? "unknown") + " (" + String(voiceModel?.name ?? "unknown") + ") ready"
      : "not installed (run omarchy-dive voice model install)",
  );

  let cleanupOk = false;
  let cleanupDetail: string;
  if (!voiceHealthResult) {
    cleanupDetail = "cleanup model not installed (run omarchy-dive voice model install)";
  } else {
    const cleanup = voiceHealthResult.cleanup;
    if (cleanup?.downloading === true) {
      cleanupDetail = "cleanup model downloading (ready automatically once the download finishes)";
    } else if (cleanup?.ready === true) {
      cleanupOk = true;
      cleanupDetail = "cleanup ready";
    } else if (cleanup?.installed === true) {
      cleanupOk = true;
      cleanupDetail = "cleanup installed";
    } else {
      cleanupDetail =
        "cleanup model not installed (run omarchy-dive voice model install or download cleanup-v3 on first use)";
    }
  }
  add("cleanup", cleanupOk, cleanupDetail, false);

  const voiceAudio = voiceHealthResult?.audio;
  const voiceAudioOk = voiceAudio?.available === true;
  let voiceAudioDetail: string;
  if (!voiceHealthResult) {
    voiceAudioDetail = "audio status unknown (voice service unavailable)";
  } else if (voiceAudioOk) {
    voiceAudioDetail = "audio available" + (voiceAudio?.microphone ? " (microphone=" + voiceAudio.microphone + ")" : "");
  } else {
    voiceAudioDetail =
      "audio unavailable" +
      (voiceAudio?.microphone ? " (microphone=" + voiceAudio.microphone + ")" : "") +
      " (check microphone/PipeWire audio)";
  }
  add("voice-audio", voiceAudioOk, voiceAudioDetail, false);

  const legacyHex = Boolean(which("hex")) || dictationBackend === "hex";
  add(
    "hex-legacy",
    true,
    legacyHex
      ? "Hex is still installed/selected; Omarchy Dive no longer requires it; data can be migrated with omarchy-dive voice migrate-hex"
      : "hex not required",
    false,
  );

  const pluginList = await run("omarchy", ["plugin", "list", "--json"], { timeoutMs: 5000 });
  let pluginOk = false;
  let pluginDetail = "";
  if (pluginList.code === 0 && !pluginList.timedOut) {
    try {
      const parsed = JSON.parse(pluginList.stdout) as unknown;
      const entries = Array.isArray(parsed) ? (parsed as Array<{ id?: string; enabled?: boolean }>) : [];
      const entry = entries.find((item) => item?.id === "rh0kzy.dive");
      pluginOk = entry?.enabled === true;
      pluginDetail = pluginOk
        ? "rh0kzy.dive enabled"
        : "rh0kzy.dive not installed or not enabled (run: bash scripts/install.sh)";
    } catch (error) {
      pluginDetail = "Could not parse omarchy plugin list: " + (error instanceof Error ? error.message : String(error));
    }
  } else {
    pluginDetail = "omarchy plugin list failed: " + (pluginList.stderr.trim() || pluginList.error || "timeout");
  }
  add("plugin", pluginOk, pluginDetail);

  add(
    "config",
    config.model.length > 0,
    "provider=" + config.provider + ", model=" + config.model + ", api=" + config.apiBaseUrl + ", maxSteps=" + String(config.maxSteps) + ", capture=" + config.capture.mode + (config.capture.monitor ? " (" + config.capture.monitor + ")" : "") + ", confirm=" + String(config.safety.requireConfirmation) + ", autoStop=" + String(config.voice.autoStopOnSilence) + " (" + String(config.voice.silenceMs) + "ms)",
    false,
  );

  const runtimeDir = paths.runtimeDir;
  let runtimeOk = true;
  try {
    const parent = runtimeDir.split("/").slice(0, -1).join("/") || "/";
    runtimeOk = fileExists(parent) || true;
  } catch {
    runtimeOk = true;
  }
  add("paths", runtimeOk, "state=" + paths.statePath + ", socket=" + paths.controlSocket, false);

  return checks;
}

export function formatDoctor(checks: DoctorCheck[]): string {
  return checks
    .map((c) => (c.ok ? "ok  " : c.required ? "FAIL" : "warn") + "  " + c.name.padEnd(10) + " " + c.detail)
    .join("\n");
}
