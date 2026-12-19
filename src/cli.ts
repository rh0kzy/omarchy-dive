#!/usr/bin/env bun
import { readAudit } from "./audit";
import { loadConfig, ConfigError, getPaths, ProviderName } from "./config";
import { checkProvider } from "./provider";
import { formatProviderList, listProviders, useProvider } from "./provider-cli";
import { formatDoctor, runDoctor } from "./doctor";
import { sendControlCommand } from "./state";
import { createDefaultVoiceCliDeps, runVoiceCli, voiceHelpText } from "./voice-cli";
import type { VoiceCliDeps } from "./voice-cli";

const HELP = [
  "omarchy-dive — open-source real-time voice computer-use assistant for Omarchy",
  "",
  "Commands:",
  "  daemon            Run the Omarchy Dive daemon in the foreground",
  "  listen            Toggle voice dictation to give Omarchy Dive an instruction",
  "  ask <text>        Give Omarchy Dive a typed instruction (same as voice transcript)",
  "  confirm [id]      Approve a pending risky task/action",
  "  deny [id]         Deny a pending risky task/action",
  "  quick [--rewrite] [--raw]  Dictate cleaned text at the cursor (--rewrite rewrites selected/copied text)",
  "  history [--limit N]  Show the local tool-call audit log",
  "  stop              Stop the current task / cancel listening",
  "  status [--json]   Show daemon state",
  "  doctor [--json]   Check required tools and configuration",
  "  mcp               Run the MCP server on stdio (for OpenCode and other MCP clients)",
  "  provider list     List AI providers and detected credentials",
  "  provider use <provider> [model]  Switch provider/model in the config file",
  "  provider test     Check the current provider credentials and /models endpoint",
  "  voice <command>   Manage local voice dictation, models, vocabulary, history and settings",
  "  voice status      Show local voice engine status",
  "  voice dictate     Start, stop, toggle or cancel dictation",
  "  voice transcribe <file>  Transcribe an audio file locally",
  "  help              Show this help",
  "",
].join("\n");

export async function main(
  argv: string[],
  voiceDepsFactory?: () => Promise<VoiceCliDeps> | VoiceCliDeps,
): Promise<number> {
  const [command = "help", ...args] = argv;
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  try {
    if (command === "help" || command === "-h" || (flags.has("--help") && command !== "voice")) {
      console.log(HELP);
      return 0;
    }
    if (command === "doctor") {
      const checks = await runDoctor();
      if (flags.has("--json")) console.log(JSON.stringify(checks, null, 2));
      else console.log(formatDoctor(checks));
      return checks.some((c) => c.required && !c.ok) ? 1 : 0;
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
    if (command === "listen" || command === "stop") {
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
    if (command === "voice") {
      const isVoiceHelp =
        args.length > 0 &&
        (args[0] === "help" ||
          args[0] === "--help" ||
          args[0] === "-h" ||
          args.includes("--help") ||
          args.includes("-h"));
      if (isVoiceHelp) {
        console.log(voiceHelpText());
        return 0;
      }
      const deps = await (voiceDepsFactory ? voiceDepsFactory() : createDefaultVoiceCliDeps());
      return await runVoiceCli(args, deps);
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
