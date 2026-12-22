#!/usr/bin/env bun
import { join } from "node:path";
import { readAudit } from "./audit";
import { ConfigError, getPaths, loadConfig, ProviderName } from "./config";
import { formatDoctor, runDoctor } from "./doctor";
import { checkProvider } from "./provider";
import { formatProviderList, listProviders, useProvider } from "./provider-cli";
import {
  formatSettingsList,
  formatSettingValue,
  getSetting,
  listSettings,
  runSettingsInteractive,
  setSetting,
} from "./settings";
import { runSetup } from "./setup";
import { sendControlCommand } from "./state";
import { buildUsageReport, formatUsageReport, readUsage, resetUsage } from "./usage";

const HELP = [
  "omarchy-dive — open-source real-time voice computer-use assistant for Omarchy",
  "",
  "Commands:",
  "  daemon            Run the Omarchy Dive daemon in the foreground",
  "  listen            Toggle Hex dictation to give Omarchy Dive an instruction",
  "  hold              Start push-to-talk listening (used on Super+D key press)",
  "  release           Finish push-to-talk listening and run the instruction (Super+D release)",
  "  ask <text>        Give Omarchy Dive a typed instruction (same as voice transcript)",
  "  confirm [id]      Approve a pending risky task/action",
  "  deny [id]         Deny a pending risky task/action",
  "  quick [--rewrite] [--raw]  Dictate cleaned text at the cursor (--rewrite rewrites selected/copied text)",
  "  history [--limit N]  Show the local tool-call audit log",
  "  stop              Stop the current task / cancel listening",
  "  cleanup           Cancel stale Hex dictation and restore its indicator (plugin unload helper)",
  "  status [--json]   Show daemon state",
  "  doctor [--json]   Check required tools and configuration",
  "  setup [--yes] [--no-install]  Guided setup: checks, privacy notice, provider test, optional install",
  "  settings [get <key>|set <key> <value>|list [--json]]  View/change settings (interactive on a TTY)",
  "  usage [--json] [--reset]  Show local token/cost usage totals (no telemetry)",
  "  mcp               Run the MCP server on stdio (for OpenCode and other MCP clients)",
  "  provider list     List AI providers and detected credentials",
  "  provider use <provider> [model]  Switch provider/model in the config file",
  "  provider test     Check the current provider credentials and /models endpoint",
  "  help              Show this help",
  "",
].join("\n");

export async function main(argv: string[]): Promise<number> {
  const [command = "help", ...args] = argv;
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  try {
    if (command === "help" || flags.has("--help") || command === "-h") {
      console.log(HELP);
      return 0;
    }
    if (command === "setup") {
      const result = await runSetup({
        yes: flags.has("--yes"),
        noInstall: flags.has("--no-install"),
      });
      return result.exitCode;
    }
    if (command === "settings") {
      const positional = args.filter((arg) => !arg.startsWith("--"));
      const sub = positional[0];
      if (!sub) {
        if (flags.has("--json")) {
          console.log(JSON.stringify(listSettings(), null, 2));
          return 0;
        }
        if (process.stdin.isTTY && process.stdout.isTTY) {
          return await runSettingsInteractive();
        }
        console.log(formatSettingsList(listSettings()));
        return 0;
      }
      if (sub === "get") {
        const key = positional[1];
        if (!key) {
          console.error("Usage: omarchy-dive settings get <key>");
          return 2;
        }
        const config = loadConfig();
        console.log(formatSettingValue(getSetting(config, key)));
        return 0;
      }
      if (sub === "set") {
        const key = positional[1];
        if (!key || positional.length < 3) {
          console.error("Usage: omarchy-dive settings set <key> <value>");
          return 2;
        }
        const value = positional.slice(2).join(" ");
        const config = setSetting(key, value);
        console.log(key + " = " + formatSettingValue(getSetting(config, key)));
        return 0;
      }
      if (sub === "list") {
        const settings = listSettings();
        if (flags.has("--json")) console.log(JSON.stringify(settings, null, 2));
        else console.log(formatSettingsList(settings));
        return 0;
      }
      console.error("Usage: omarchy-dive settings [get <key> | set <key> <value> | list [--json]]");
      return 2;
    }
    if (command === "usage") {
      const config = loadConfig();
      const paths = getPaths();
      let record = readUsage(paths.usagePath);
      const wasReset = flags.has("--reset");
      if (wasReset) record = resetUsage(paths.usagePath);
      const report = buildUsageReport(record, config, paths.usagePath);
      if (flags.has("--json")) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        if (wasReset) console.log("Usage reset.");
        console.log(formatUsageReport(report));
      }
      return 0;
    }
    if (command === "doctor") {
      const checks = await runDoctor();
      if (flags.has("--json")) console.log(JSON.stringify(checks, null, 2));
      else console.log(formatDoctor(checks));
      return checks.some((c) => c.required && !c.ok) ? 1 : 0;
    }
    if (command === "cleanup") {
      const { HexAdapter } = await import("./hex");
      const config = loadConfig();
      const paths = getPaths();
      const hex = new HexAdapter({ config, statePath: join(paths.runtimeDir, "hex.json") });
      await hex.recoverStale();
      return 0;
    }
    if (command === "status") {
      const paths = getPaths();
      try {
        const result = await sendControlCommand(paths.controlSocket, "status");
        if (flags.has("--json")) console.log(JSON.stringify(result));
        else console.log("phase=" + String((result as { phase?: string }).phase ?? "unknown"));
        return 0;
      } catch {
        console.error("Omarchy Dive daemon is not running");
        return 1;
      }
    }
    if (command === "listen" || command === "hold" || command === "release" || command === "stop") {
      const paths = getPaths();
      try {
        const result = await sendControlCommand(paths.controlSocket, command);
        if (flags.has("--json")) console.log(JSON.stringify(result));
        else console.log((result as { message?: string }).message ?? command + ": ok");
        return 0;
      } catch (error) {
        console.error("Could not reach Omarchy Dive daemon: " + (error instanceof Error ? error.message : String(error)));
        return 1;
      }
    }
    if (command === "confirm" || command === "deny") {
      const id = args.find((a) => !a.startsWith("--"));
      const paths = getPaths();
      try {
        const result = await sendControlCommand(paths.controlSocket, id ? { cmd: command, id } : command);
        if (flags.has("--json")) console.log(JSON.stringify(result));
        if (!result.ok) {
          console.error(result.error ?? command + " failed");
          return 1;
        }
        if (!flags.has("--json")) console.log(result.message ?? command + ": ok");
        return 0;
      } catch (error) {
        console.error("Could not reach Omarchy Dive daemon: " + (error instanceof Error ? error.message : String(error)));
        return 1;
      }
    }
    if (command === "ask") {
      const text = args.filter((a) => !a.startsWith("--")).join(" ").trim();
      if (!text) {
        console.error("Usage: omarchy-dive ask <text>");
        return 2;
      }
      const paths = getPaths();
      try {
        const result = await sendControlCommand(paths.controlSocket, { cmd: "ask", text });
        if (!result.ok) {
          console.error(result.error ?? "ask failed");
          return 1;
        }
        console.log(result.message ?? "Thinking...");
        return 0;
      } catch (error) {
        console.error("Could not reach Omarchy Dive daemon: " + (error instanceof Error ? error.message : String(error)));
        return 1;
      }
    }
    if (command === "quick") {
      const paths = getPaths();
      const mode: "dictate" | "rewrite" = flags.has("--rewrite") ? "rewrite" : "dictate";
      const raw = flags.has("--raw");
      try {
        const result = await sendControlCommand(paths.controlSocket, { cmd: "quick", mode, raw });
        if (flags.has("--json")) console.log(JSON.stringify(result));
        if (!result.ok) {
          console.error(result.error ?? "quick failed");
          return 1;
        }
        if (!flags.has("--json")) console.log(result.message ?? "Quick write...");
        return 0;
      } catch (error) {
        console.error("Could not reach Omarchy Dive daemon: " + (error instanceof Error ? error.message : String(error)));
        return 1;
      }
    }
    if (command === "history") {
      const limitArg = args.find((a) => !a.startsWith("--"));
      let limit = 20;
      if (limitArg !== undefined) {
        const parsed = Number(limitArg);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
          console.error("Usage: omarchy-dive history [--limit N] [--json]");
          return 2;
        }
        limit = parsed;
      }
      const paths = getPaths();
      const entries = readAudit(paths.auditPath, limit);
      if (flags.has("--json")) console.log(JSON.stringify(entries, null, 2));
      else {
        for (const entry of entries) {
          console.log(entry.time + " " + entry.name + (entry.detail ? " " + entry.detail : ""));
        }
      }
      return 0;
    }
    if (command === "provider") {
      const [sub = "list", ...rest] = args;
      if (sub === "list") {
        const statuses = await listProviders(loadConfig());
        if (flags.has("--json")) console.log(JSON.stringify(statuses, null, 2));
        else console.log(formatProviderList(statuses));
        return 0;
      }
      if (sub === "use") {
        const positionals = rest.filter((arg) => !arg.startsWith("--"));
        const provider = positionals[0];
        const model = positionals[1];
        if (!provider) {
          console.error("Usage: omarchy-dive provider use <provider> [model]");
          return 2;
        }
        const path = process.env.OMARCHY_DIVE_CONFIG || getPaths().configPath;
        const config = await useProvider(path, provider as ProviderName, model);
        console.log("provider set to " + config.provider + (config.model ? " (" + config.model + ")" : ""));
        return 0;
      }
      if (sub === "test") {
        const result = await checkProvider(loadConfig());
        if (flags.has("--json")) console.log(JSON.stringify(result, null, 2));
        else console.log((result.ok ? "ok  " : "FAIL") + " provider " + result.detail);
        return result.ok ? 0 : 1;
      }
      console.error("Usage: omarchy-dive provider <list|use|test> [args]");
      return 2;
    }
    if (command === "mcp") {
      const { runMcpServer } = await import("./mcp");
      await runMcpServer();
      return 0;
    }
    if (command === "daemon") {
      const { runDaemon } = await import("./daemon");
      const config = loadConfig();
      await runDaemon({ config });
      return 0;
    }
    console.error("Unknown command: " + command);
    console.error(HELP);
    return 2;
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error("Config error: " + error.message);
      return 2;
    }
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
