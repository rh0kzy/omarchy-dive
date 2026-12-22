import { accessSync, constants, existsSync } from "node:fs";
import { Config, DivePaths, getPaths, loadConfig } from "./config";
import { RunCommand, runCommand } from "./exec";
import { PLUGIN_ID } from "./plugin-meta";
import {
  CredentialInspection,
  checkProvider,
  inspectProviderCredentials,
  isLocalApiBaseUrl,
  PROVIDER_PRESETS,
} from "./provider";
import { sendControlCommand } from "./state";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  required: boolean;
  detail: string;
  /** Exact remediation command(s), present only when the check failed. */
  fix?: string;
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
  daemonStatus?: () => Promise<boolean>;
}

const defaultWhich = (cmd: string): string | null => {
  const result = Bun.spawnSync(["sh", "-c", 'command -v "$1"', "sh", cmd]);
  const path = result.stdout.toString().trim();
  return result.exitCode === 0 && path ? path : null;
};

function validEnvName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
}

function exportEnvCommand(name: string): string {
  return "read -rs " + name + " && export " + name;
}

/**
 * Provider remediation: exact executable commands only (no prose or
 * placeholders), tailored to the provider and whether credentials were found.
 */
async function providerRemediation(
  config: Config,
  env: NodeJS.ProcessEnv,
  run: RunCommand,
  ok: boolean,
): Promise<string | undefined> {
  if (ok) return undefined;
  let inspection: CredentialInspection | null = null;
  try {
    inspection = await inspectProviderCredentials(config, { env, run });
  } catch {
    inspection = null;
  }
  const hasCredentials = inspection !== null && (inspection.token !== null || !inspection.required);
  const commands: string[] = [];
  if (!hasCredentials) {
    const envName = config.apiKeyEnv;
    if (config.provider === "opencode") {
      commands.push("opencode auth login");
    } else if (config.provider === "openai-compatible" || config.provider === "ollama") {
      // Custom endpoint/key providers: never suggest keyring or OpenCode auth.
      if (envName && validEnvName(envName)) commands.push(exportEnvCommand(envName));
    } else if (PROVIDER_PRESETS[config.provider]?.keyring) {
      commands.push("omarchy voice brain key " + config.provider);
    } else if (envName && validEnvName(envName)) {
      commands.push(exportEnvCommand(envName));
    }
  }
  commands.push("omarchy-dive provider test");
  return commands.join("; ");
}

export async function runDoctor(deps: DoctorDeps = {}): Promise<DoctorCheck[]> {
  const run = deps.run ?? runCommand;
  const fetchImpl = deps.fetch ?? fetch;
  const which = deps.which ?? defaultWhich;
  const env = deps.env ?? process.env;
  const config = deps.config ?? loadConfig(env);
  const paths = deps.paths ?? getPaths(env);
  const fileExists = deps.fileExists ?? existsSync;
  const daemonStatus =
    deps.daemonStatus ??
    (async () => {
      try {
        await sendControlCommand(paths.controlSocket, "status");
        return true;
      } catch {
        return false;
      }
    });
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
  const add = (name: string, ok: boolean, detail: string, required = true, fix?: string) => {
    const check: DoctorCheck = { name, ok, required, detail };
    if (!ok && fix) check.fix = fix;
    checks.push(check);
  };

  add(
    "bun",
    typeof Bun !== "undefined",
    typeof Bun !== "undefined" ? "Bun " + Bun.version : "Bun runtime not detected",
    true,
    "curl -fsSL https://bun.sh/install | bash",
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
  add(
    "omarchy",
    omarchyOk,
    omarchyDetail,
    true,
    "omarchy update",
  );

  const shellPing = await run("omarchy-shell", ["shell", "ping"], { timeoutMs: 5000 });
  const shellOk = shellPing.code === 0 && !shellPing.timedOut;
  add(
    "omarchy-shell",
    shellOk,
    shellOk ? "shell IPC ok" : "omarchy-shell ping failed: " + (shellPing.stderr.trim() || shellPing.error || "timeout"),
    false,
    "omarchy restart shell",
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
    "omarchy default dictation hex",
  );

  const hexStatus = await run("hex", ["status", "--json"], { timeoutMs: 5000 });
  let hexOk = hexStatus.code === 0 && !hexStatus.timedOut;
  let hexResponded = false;
  let hexPermissionsReady = false;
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
      hexResponded = true;
      hexPermissionsReady = parsed.permissions?.ready === true;
      hexOk = hexPermissionsReady;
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
  add(
    "hex",
    hexOk,
    hexDetail,
    true,
    hexResponded && !hexPermissionsReady ? "hex onboarding; hex status --json" : "omarchy install dictation hex; hex status --json",
  );

  const providerResult = await checkProvider(config, { env, run, fetchImpl });
  const providerFix = await providerRemediation(config, env, run, providerResult.ok);
  add("provider", providerResult.ok, providerResult.detail, true, providerFix);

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
  add("grim", Boolean(grim), grim ? "found " + grim : "grim not found (install grim)", true, "omarchy pkg add grim");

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
  add("hyprland", monOk, monDetail, true, "hyprctl reload");

  const ydotool = which("ydotool");
  const uinputWritable = accessWritable("/dev/uinput");
  const ydoService = await run("systemctl", ["--user", "is-active", "ydotool.service"], { timeoutMs: 5000 });
  const ydoActive = ydoService.code === 0 && ydoService.stdout.trim() === "active";
  const ydoOk = Boolean(ydotool) && uinputWritable && ydoActive;
  const ydoFixes: string[] = [];
  if (!ydotool) ydoFixes.push("omarchy pkg add ydotool");
  if (!uinputWritable) {
    ydoFixes.push(
      'sudo usermod -aG input "$USER"',
      "sudo udevadm control --reload-rules",
      "sudo udevadm trigger /dev/uinput",
    );
  }
  if (!ydoActive) ydoFixes.push("systemctl --user enable --now ydotool.service");
  add(
    "ydotool",
    ydoOk,
    "binary=" +
      (ydotool ? "yes" : "no") +
      ", /dev/uinput writable=" +
      (uinputWritable ? "yes" : "no") +
      ", service=" +
      (ydoService.stdout.trim() || "unknown"),
    true,
    ydoFixes.join("; "),
  );

  const wtype = which("wtype");
  add(
    "wtype",
    Boolean(wtype),
    wtype ? "found " + wtype + " (optional; keys use ydotool)" : "not installed (optional; keys use ydotool)",
    false,
    "omarchy pkg add wtype",
  );
  const wlCopy = which("wl-copy");
  const wlPaste = which("wl-paste");
  add(
    "clipboard",
    Boolean(wlCopy && wlPaste),
    "wl-copy=" + (wlCopy ? "yes" : "no") + ", wl-paste=" + (wlPaste ? "yes" : "no") + " (needed for layout-independent text typing)",
    true,
    "omarchy pkg add wl-clipboard",
  );
  const parec = which("parec");
  add(
    "audio",
    Boolean(parec),
    parec ? "parec found " + parec + " (voice silence auto-stop)" : "parec not found (voice silence auto-stop disabled; install pulseaudio-utils or pipewire-pulse tools)",
    false,
    "omarchy pkg add libpulse",
  );

  const pluginList = await run("omarchy", ["plugin", "list", "--json"], { timeoutMs: 5000 });
  let pluginOk = false;
  let pluginDetail = "";
  if (pluginList.code === 0 && !pluginList.timedOut) {
    try {
      const parsed = JSON.parse(pluginList.stdout) as unknown;
      const entries = Array.isArray(parsed) ? (parsed as Array<{ id?: string; enabled?: boolean }>) : [];
      const entry = entries.find((item) => item?.id === PLUGIN_ID);
      pluginOk = entry?.enabled === true;
      pluginDetail = pluginOk
        ? PLUGIN_ID + " enabled"
        : PLUGIN_ID + " not installed or not enabled (run: omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable)";
    } catch (error) {
      pluginDetail = "Could not parse omarchy plugin list: " + (error instanceof Error ? error.message : String(error));
    }
  } else {
    pluginDetail = "omarchy plugin list failed: " + (pluginList.stderr.trim() || pluginList.error || "timeout");
  }
  add(
    "plugin",
    pluginOk,
    pluginDetail,
    true,
    "omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable; omarchy restart shell",
  );

  const daemonRunning = await daemonStatus();
  add(
    "daemon",
    daemonRunning,
    daemonRunning ? "daemon running" : "daemon not running (started by the plugin service)",
    false,
    "omarchy plugin enable " + PLUGIN_ID + "; omarchy restart shell",
  );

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
  const lines: string[] = [];
  for (const c of checks) {
    lines.push((c.ok ? "ok  " : c.required ? "FAIL" : "warn") + "  " + c.name.padEnd(10) + " " + c.detail);
    if (!c.ok && c.fix) lines.push("      fix: " + c.fix);
  }
  return lines.join("\n");
}
