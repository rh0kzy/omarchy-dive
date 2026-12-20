import { accessSync, constants, existsSync } from "node:fs";
import { loadConfig, getPaths, Config, DivePaths } from "./config";
import { runCommand, RunCommand } from "./exec";
import { checkProvider, isLocalApiBaseUrl } from "./provider";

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

  const dict = await run("omarchy", ["default", "dictation"], { timeoutMs: 5000 });
  const dictBackend = dict.code === 0 ? dict.stdout.trim() : "";
  add(
    "dictation",
    dictBackend === "hex",
    dictBackend === "hex"
      ? "backend=hex"
      : "backend=" + (dictBackend || "unknown") + " (Omarchy Dive records transcripts with Hex; set: omarchy default dictation hex)",
    false,
  );

  const hexStatus = await run("hex", ["status", "--json"], { timeoutMs: 5000 });
  let hexOk = hexStatus.code === 0 && !hexStatus.timedOut;
  let hexDetail = hexOk
    ? "hex status ok"
    : "hex status failed (exit " + String(hexStatus.code ?? "?") + ": " + (hexStatus.stderr.trim() || hexStatus.error || "timeout") + ")";
  if (hexOk) {
    try {
      const parsed = JSON.parse(hexStatus.stdout) as {
        app_version?: string;
        status?: string;
        permissions?: { ready?: boolean };
        model?: { name?: string };
      };
      hexOk = parsed.permissions?.ready === true;
      hexDetail =
        "Hex " +
        (parsed.app_version ?? "?") +
        ", permissions " +
        (parsed.permissions?.ready ? "ready" : "not ready") +
        ", model " +
        (parsed.model?.name ?? "?");
    } catch (error) {
      hexOk = false;
      hexDetail = "Could not parse hex status JSON: " + (error instanceof Error ? error.message : String(error));
    }
  }
  add("hex", hexOk, hexDetail);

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
        name?: unknown;
        width?: unknown;
        height?: unknown;
        scale?: unknown;
        x?: unknown;
        y?: unknown;
        focused?: unknown;
      }>;
      monOk = Array.isArray(parsed) && parsed.length > 0;
      if (monOk) {
        const layout = parsed.map((m) => {
          const width = Number(m?.width);
          const height = Number(m?.height);
          const scale = Number(m?.scale);
          const x = Number(m?.x);
          const y = Number(m?.y);
          return (
            (typeof m?.name === "string" && m.name ? m.name : "?") +
            " " +
            (Number.isFinite(width) ? String(width) : "?") +
            "x" +
            (Number.isFinite(height) ? String(height) : "?") +
            " scale " +
            (Number.isFinite(scale) ? String(scale) : "?") +
            " at " +
            (Number.isFinite(x) ? String(x) : "0") +
            "," +
            (Number.isFinite(y) ? String(y) : "0") +
            (m?.focused === true ? " (focused)" : "")
          );
        });
        monDetail = String(parsed.length) + " monitor(s): " + layout.join("; ");
      } else {
        monDetail = "no monitors reported";
      }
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
  const parec = which("parec");
  add(
    "audio",
    Boolean(parec),
    parec ? "parec found " + parec + " (voice silence auto-stop)" : "parec not found (voice silence auto-stop disabled; install pulseaudio-utils or pipewire-pulse tools)",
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
