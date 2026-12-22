import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Config, DivePaths, getPaths, loadConfig } from "./config";
import { DoctorCheck, DoctorDeps, runDoctor } from "./doctor";
import { RunCommand, runCommand } from "./exec";
import { PLUGIN_ID } from "./plugin-meta";
import { checkProvider, isLocalApiBaseUrl, ProviderAuthOptions, ProviderCheckResult } from "./provider";

export interface SetupOptions {
  yes?: boolean;
  noInstall?: boolean;
}

export interface SetupDeps {
  env?: NodeJS.ProcessEnv;
  config?: Config;
  paths?: DivePaths;
  runDoctor?: (deps?: DoctorDeps) => Promise<DoctorCheck[]>;
  doctorDeps?: DoctorDeps;
  checkProvider?: (
    config: Config,
    options?: ProviderAuthOptions & { fetchImpl?: typeof fetch },
  ) => Promise<ProviderCheckResult>;
  providerOptions?: ProviderAuthOptions & { fetchImpl?: typeof fetch };
  run?: RunCommand;
  isInteractive?: boolean;
  confirm?: (question: string) => Promise<boolean>;
  write?: (line: string) => void;
  scriptPath?: string;
  timeoutMs?: number;
}

export interface SetupResult {
  exitCode: number;
  checks: DoctorCheck[];
  provider: ProviderCheckResult;
  installed: boolean;
  installAttempted: boolean;
  skippedReason?: string;
}

export function dataFlowNotice(config: Config): string[] {
  const local = isLocalApiBaseUrl(config.apiBaseUrl);
  return [
    "Data flow & privacy:",
    "  Provider: " + config.provider + " (" + (local ? "local" : "cloud") + ") -> " + config.apiBaseUrl,
    "  Sent to provider: screenshots, voice transcripts/instructions, and quick-write text (cleanup/rewrite).",
    local
      ? "  Local endpoint: screenshots and transcripts stay on this machine."
      : "  Cloud endpoint: screenshots, transcripts and quick-write text are sent to this provider.",
    "  Kept local: config, audit log, usage counters. No telemetry.",
    "  Local-only option: ollama or openai-compatible on http://127.0.0.1.",
  ];
}

export function formatSetupCheck(check: DoctorCheck): string[] {
  const lines = [
    (check.ok ? "PASS" : check.required ? "FAIL" : "WARN") +
      "  " +
      check.name.padEnd(14) +
      " " +
      check.detail,
  ];
  if (!check.ok && check.fix) lines.push("        fix: " + check.fix);
  return lines;
}

async function defaultConfirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(question)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } catch {
    return false;
  } finally {
    rl.close();
  }
}

function requiredFailures(checks: DoctorCheck[]): DoctorCheck[] {
  return checks.filter((check) => check.required && !check.ok);
}

function summaryLine(checks: DoctorCheck[], provider: ProviderCheckResult, installed: boolean): string {
  const required = checks.filter((check) => check.required);
  const passed = required.filter((check) => check.ok).length;
  const failed = requiredFailures(checks).map((check) => check.name);
  const parts = [
    "checks=" + String(passed) + "/" + String(required.length) + " required",
    "provider=" + (provider.ok ? "PASS" : "FAIL"),
    "install=" + (installed ? "complete" : "not run"),
  ];
  if (failed.length > 0) parts.push("failed=" + failed.join(","));
  return "Setup summary: " + parts.join("  ");
}

export async function runSetup(options: SetupOptions = {}, deps: SetupDeps = {}): Promise<SetupResult> {
  const env = deps.env ?? process.env;
  const config = deps.config ?? loadConfig(env);
  const paths = deps.paths ?? getPaths(env);
  const run = deps.run ?? runCommand;
  const write = deps.write ?? ((line: string) => console.log(line));
  const interactive =
    deps.isInteractive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const doctor =
    deps.runDoctor ??
    ((options?: DoctorDeps) =>
      runDoctor({
        env,
        config,
        paths,
        ...(deps.run ? { run: deps.run } : {}),
        ...(options ?? {}),
      }));
  const providerCheck = deps.checkProvider ?? checkProvider;
  const providerOptions: ProviderAuthOptions & { fetchImpl?: typeof fetch } = {
    env,
    ...(deps.run ? { run: deps.run } : {}),
    ...(deps.providerOptions ?? {}),
  };
  const scriptPath = deps.scriptPath ?? resolve(import.meta.dir, "..", "scripts", "install.sh");

  if (options.yes && options.noInstall) {
    write("Cannot combine --yes and --no-install.");
    return {
      exitCode: 2,
      checks: [],
      provider: { ok: false, detail: "not checked" },
      installed: false,
      installAttempted: false,
      skippedReason: "conflicting flags",
    };
  }

  let checks = await doctor(deps.doctorDeps);
  const providerResult = await providerCheck(config, providerOptions);

  write("Omarchy Dive setup");
  write("");
  write("System checks:");
  for (const check of checks) {
    for (const line of formatSetupCheck(check)) write(line);
  }
  write("");
  for (const line of dataFlowNotice(config)) write(line);
  write("");
  write("Provider check:");
  write(
    "  " +
      (providerResult.ok ? "PASS" : "FAIL") +
      "  " +
      providerResult.detail,
  );
  if (!providerResult.ok) {
    const providerCheckInfo = checks.find((check) => check.name === "provider");
    if (providerCheckInfo?.fix) write("        fix: " + providerCheckInfo.fix);
  }
  write("");

  const pluginCheck = checks.find((check) => check.name === "plugin");
  const serviceCheck = checks.find((check) => check.name === "service");
  const omarchyCheck = checks.find((check) => check.name === "omarchy");
  const needsInstall =
    (pluginCheck ? !pluginCheck.ok : false) || (serviceCheck ? !serviceCheck.ok : false);
  const omarchyOk = omarchyCheck ? omarchyCheck.ok : true;
  let installed = false;
  let installAttempted = false;
  let skippedReason: string | undefined;
  let installFailed = false;

  if (options.noInstall) {
    skippedReason = "disabled by --no-install";
    write("Install: skipped (" + skippedReason + ")");
  } else if (!needsInstall) {
    skippedReason = "plugin already installed";
    write("Install: not needed (" + PLUGIN_ID + " already enabled)");
  } else if (!omarchyOk) {
    skippedReason = "Omarchy check failed";
    write("Install: skipped (" + skippedReason + "; fix Omarchy first)");
  } else {
    let accepted = false;
    if (options.yes) {
      accepted = true;
    } else if (!interactive) {
      skippedReason = "non-interactive shell (use --yes to install, or run: bash scripts/install.sh)";
    } else {
      const confirm = deps.confirm ?? defaultConfirm;
      accepted = await confirm(
        "Install the Omarchy Dive plugin, daemon service and print Hyprland bindings? [y/N] ",
      );
      if (!accepted) skippedReason = "declined";
    }
    if (accepted) {
      installAttempted = true;
      write("Installing plugin, daemon service and Hyprland bindings (scripts/install.sh)...");
      const result = await run("bash", [scriptPath], {
        timeoutMs: deps.timeoutMs ?? 180000,
        env,
      });
      if (result.stdout.trim()) write(result.stdout.trimEnd());
      if (result.stderr.trim()) write(result.stderr.trimEnd());
      if (result.code === 0 && !result.timedOut) {
        installed = true;
        write("Install: complete. Re-running system checks...");
        checks = await doctor(deps.doctorDeps);
        for (const check of checks) {
          for (const line of formatSetupCheck(check)) write(line);
        }
        write("Add the printed Hyprland bindings to ~/.config/hypr/bindings.lua, then run: hyprctl reload");
      } else {
        installFailed = true;
        skippedReason = result.timedOut
          ? "installer timed out"
          : "installer exited with code " + String(result.code ?? "?");
        write("Install: failed (" + skippedReason + ")");
      }
    } else {
      if (skippedReason) write("Install: skipped (" + skippedReason + ")");
    }
  }

  write("");
  write(summaryLine(checks, providerResult, installed));
  const exitCode =
    installFailed || !providerResult.ok || requiredFailures(checks).length > 0 ? 1 : 0;
  return {
    exitCode,
    checks,
    provider: providerResult,
    installed,
    installAttempted,
    ...(skippedReason ? { skippedReason } : {}),
  };
}
