#!/usr/bin/env bun
import { loadConfig, ConfigError, getPaths } from "./config";
import { formatDoctor, runDoctor } from "./doctor";
import { sendControlCommand } from "./state";

const HELP = [
  "omarchy-dive — open-source real-time voice computer-use assistant for Omarchy",
  "",
  "Commands:",
  "  daemon            Run the Omarchy Dive daemon in the foreground",
  "  listen            Toggle Hex dictation to give Omarchy Dive an instruction",
  "  ask <text>        Give Omarchy Dive a typed instruction (same as voice transcript)",
  "  confirm [id]      Approve a pending risky task/action",
  "  deny [id]         Deny a pending risky task/action",
  "  stop              Stop the current task / cancel listening",
  "  status [--json]   Show daemon state",
  "  doctor [--json]   Check required tools and configuration",
  "  mcp               Run the MCP server on stdio (for OpenCode and other MCP clients)",
  "  help              Show this help",
  "",
].join("\n");

async function main(argv: string[]): Promise<number> {
  const [command = "help", ...args] = argv;
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  try {
    if (command === "help" || flags.has("--help") || command === "-h") {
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
