import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defaultConfig, type DivePaths } from "../src/config";
import type { DoctorCheck } from "../src/doctor";
import type { ExecResult, RunCommand } from "../src/exec";
import { dataFlowNotice, runSetup, type SetupDeps } from "../src/setup";

function paths(): DivePaths {
  const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-setup-"));
  return {
    configDir: join(dir, "config"),
    configPath: join(dir, "config", "dive.json"),
    runtimeDir: join(dir, "run"),
    statePath: join(dir, "run", "state.json"),
    controlSocket: join(dir, "run", "control.sock"),
    stateDir: join(dir, "state"),
    auditPath: join(dir, "state", "audit.jsonl"),
    usagePath: join(dir, "state", "usage.json"),
  };
}

function check(name: string, ok: boolean, required = true, fix?: string): DoctorCheck {
  return { name, ok, required, detail: name + (ok ? " ok" : " failed"), ...(fix && !ok ? { fix } : {}) };
}

function baseChecks(pluginOk = false): DoctorCheck[] {
  return [
    check("omarchy", true),
    check("hex", true),
    check("provider", true),
    check("grim", true),
    check("hyprland", true),
    check("ydotool", true),
    check("clipboard", true),
    check("plugin", pluginOk, true, "bash scripts/install.sh"),
    check("data-flow", true, false),
  ];
}

function exec(partial: Partial<ExecResult> = {}): ExecResult {
  return { code: 0, stdout: "", stderr: "", timedOut: false, ...partial };
}

describe("runSetup", () => {
  test("prints checks, remediation, privacy notice, provider test and runs installer after interactive confirmation", async () => {
    const dirPaths = paths();
    const lines: string[] = [];
    const calls: string[][] = [];
    let doctorCalls = 0;
    let confirms = 0;
    const deps: SetupDeps = {
      config: defaultConfig(),
      paths: dirPaths,
      isInteractive: true,
      confirm: async (question) => {
        confirms += 1;
        expect(question).toContain("Install");
        return true;
      },
      write: (line) => lines.push(line),
      runDoctor: async () => {
        doctorCalls += 1;
        return baseChecks(doctorCalls > 1);
      },
      checkProvider: async () => ({ ok: true, detail: "provider=opencode, model=deepseek-v4.1-flash" }),
      run: async (cmd, args) => {
        calls.push([cmd, ...args]);
        return exec({ stdout: "Installed plugin\n" });
      },
    };
    try {
      const result = await runSetup({}, deps);
      expect(result.exitCode).toBe(0);
      expect(result.installed).toBe(true);
      expect(result.installAttempted).toBe(true);
      expect(confirms).toBe(1);
      expect(doctorCalls).toBe(2);
      expect(calls.length).toBe(1);
      expect(calls[0][0]).toBe("bash");
      expect(calls[0][1]).toContain("scripts/install.sh");
      const text = lines.join("\n");
      expect(text).toContain("FAIL  plugin");
      expect(text).toContain("fix: bash scripts/install.sh");
      expect(text).toContain("Data flow & privacy:");
      expect(text).toContain("Cloud endpoint: screenshots, transcripts and quick-write text are sent to this provider");
      expect(text).toContain("Provider check:");
      expect(text).toContain("PASS  provider=opencode");
      expect(text).toContain("Setup summary:");
      expect(text).toContain("checks=8/8 required");
      expect(text).toContain("Installed plugin");
      expect(text).toContain("hyprctl reload");
    } finally {
      rmSync(join(dirPaths.configDir, ".."), { recursive: true, force: true });
    }
  });

  test("--yes installs non-interactively and --no-install never calls the installer", async () => {
    const dirPaths = paths();
    const calls: string[][] = [];
    const run: RunCommand = async (cmd, args) => {
      calls.push([cmd, ...args]);
      return exec();
    };
    const base: SetupDeps = {
      config: defaultConfig(),
      paths: dirPaths,
      isInteractive: false,
      runDoctor: async () => baseChecks(false),
      checkProvider: async () => ({ ok: true, detail: "ok" }),
      run,
      write: () => {},
    };
    try {
      const yes = await runSetup({ yes: true }, base);
      expect(yes.installed).toBe(true);
      expect(calls.length).toBe(1);

      calls.length = 0;
      const noInstall = await runSetup({ noInstall: true }, base);
      expect(noInstall.installed).toBe(false);
      expect(noInstall.installAttempted).toBe(false);
      expect(noInstall.skippedReason).toContain("--no-install");
      expect(calls.length).toBe(0);
      expect(noInstall.exitCode).toBe(1);

      calls.length = 0;
      const nonInteractive = await runSetup({}, base);
      expect(nonInteractive.installAttempted).toBe(false);
      expect(nonInteractive.skippedReason).toContain("--yes");
      expect(calls.length).toBe(0);
    } finally {
      rmSync(join(dirPaths.configDir, ".."), { recursive: true, force: true });
    }
  });

  test("declining confirmation skips install and exits non-zero while plugin is failing", async () => {
    const dirPaths = paths();
    const calls: string[][] = [];
    try {
      const result = await runSetup(
        {},
        {
          config: defaultConfig(),
          paths: dirPaths,
          isInteractive: true,
          confirm: async () => false,
          write: () => {},
          runDoctor: async () => baseChecks(false),
          checkProvider: async () => ({ ok: true, detail: "ok" }),
          run: async (cmd, args) => {
            calls.push([cmd, ...args]);
            return exec();
          },
        },
      );
      expect(result.installAttempted).toBe(false);
      expect(result.skippedReason).toBe("declined");
      expect(calls.length).toBe(0);
      expect(result.exitCode).toBe(1);
    } finally {
      rmSync(join(dirPaths.configDir, ".."), { recursive: true, force: true });
    }
  });

  test("does not install when Omarchy check fails or flags conflict", async () => {
    const dirPaths = paths();
    const calls: string[][] = [];
    const run: RunCommand = async (cmd, args) => {
      calls.push([cmd, ...args]);
      return exec();
    };
    try {
      const conflict = await runSetup(
        { yes: true, noInstall: true },
        {
          config: defaultConfig(),
          paths: dirPaths,
          write: () => {},
          runDoctor: async () => baseChecks(false),
          checkProvider: async () => ({ ok: true, detail: "ok" }),
          run,
        },
      );
      expect(conflict.exitCode).toBe(2);
      expect(calls.length).toBe(0);

      const omarchyFail = baseChecks(false).map((c) =>
        c.name === "omarchy" ? check("omarchy", false, true, "omarchy update") : c,
      );
      const failed = await runSetup(
        { yes: true },
        {
          config: defaultConfig(),
          paths: dirPaths,
          write: () => {},
          runDoctor: async () => omarchyFail,
          checkProvider: async () => ({ ok: true, detail: "ok" }),
          run,
        },
      );
      expect(failed.installed).toBe(false);
      expect(failed.skippedReason).toContain("Omarchy");
      expect(calls.length).toBe(0);
      expect(failed.exitCode).toBe(1);
    } finally {
      rmSync(join(dirPaths.configDir, ".."), { recursive: true, force: true });
    }
  });

  test("installer failure and provider test failure keep a non-zero exit code", async () => {
    const dirPaths = paths();
    try {
      const failed = await runSetup(
        { yes: true },
        {
          config: defaultConfig(),
          paths: dirPaths,
          write: () => {},
          runDoctor: async () => baseChecks(false),
          checkProvider: async () => ({ ok: true, detail: "ok" }),
          run: async () => exec({ code: 1, stderr: "install failed" }),
        },
      );
      expect(failed.installed).toBe(false);
      expect(failed.skippedReason).toContain("installer exited with code 1");
      expect(failed.exitCode).toBe(1);

      const providerFail = await runSetup(
        { yes: true },
        {
          config: defaultConfig(),
          paths: dirPaths,
          write: () => {},
          runDoctor: async () => baseChecks(true),
          checkProvider: async () => ({ ok: false, detail: "provider auth failed" }),
          run: async () => exec(),
        },
      );
      expect(providerFail.exitCode).toBe(1);
    } finally {
      rmSync(join(dirPaths.configDir, ".."), { recursive: true, force: true });
    }
  });

  test("skips install when plugin is already enabled", async () => {
    const dirPaths = paths();
    const lines: string[] = [];
    try {
      const result = await runSetup(
        { yes: true },
        {
          config: defaultConfig(),
          paths: dirPaths,
          write: (line) => lines.push(line),
          runDoctor: async () => baseChecks(true),
          checkProvider: async () => ({ ok: true, detail: "ok" }),
          run: async () => {
            throw new Error("should not run installer");
          },
        },
      );
      expect(result.exitCode).toBe(0);
      expect(result.installAttempted).toBe(false);
      expect(lines.join("\n")).toContain("already enabled");
    } finally {
      rmSync(join(dirPaths.configDir, ".."), { recursive: true, force: true });
    }
  });

  test("triggers install when plugin is enabled but the daemon service is inactive", async () => {
    const dirPaths = paths();
    const calls: string[][] = [];
    let doctorCalls = 0;
    try {
      const result = await runSetup(
        { yes: true },
        {
          config: defaultConfig(),
          paths: dirPaths,
          write: () => {},
          runDoctor: async () => {
            doctorCalls += 1;
            if (doctorCalls === 1) {
              return baseChecks(true).concat([
                check("service", false, false, "systemctl --user enable --now omarchy-dive.service"),
              ]);
            }
            return baseChecks(true);
          },
          checkProvider: async () => ({ ok: true, detail: "ok" }),
          run: async (cmd, args) => {
            calls.push([cmd, ...args]);
            return exec();
          },
        },
      );
      expect(result.exitCode).toBe(0);
      expect(result.installed).toBe(true);
      expect(doctorCalls).toBe(2);
      expect(calls.length).toBe(1);
    } finally {
      rmSync(join(dirPaths.configDir, ".."), { recursive: true, force: true });
    }
  });

  test("default doctor/provider checks receive SetupDeps env/config/paths/providerOptions", async () => {
    const dirPaths = paths();
    const lines: string[] = [];
    const seen: string[] = [];
    const fetchStub = (async () =>
      new Response(JSON.stringify({ data: [{ id: "custom-model", name: "Custom" }] }), { status: 200 })) as unknown as typeof fetch;
    const outputs: Record<string, Partial<ExecResult>> = {
      "omarchy version": { stdout: "4.6.0\n" },
      "omarchy-shell shell ping": { stdout: "pong\n" },
      "omarchy default dictation": { stdout: "hex\n" },
      "hex status --json": {
        stdout: JSON.stringify({ app_version: "3.9.1", permissions: { ready: true }, model: { name: "m" } }),
      },
      "hyprctl monitors -j": { stdout: JSON.stringify([{ name: "eDP-1", width: 1920, height: 1080, scale: 1 }]) },
      "systemctl --user is-active ydotool.service": { stdout: "active\n" },
      "systemctl --user is-active omarchy-dive.service": { stdout: "active\n" },
      "omarchy plugin list --json": { stdout: JSON.stringify([{ id: "io.github.rh0kzy.omarchy-dive", enabled: true }]) },
    };
    try {
      const result = await runSetup(
        {},
        {
          env: { HOME: join(dirPaths.configDir, ".."), OPENCODE_API_KEY: "t" },
          config: { ...defaultConfig(), model: "custom-model" },
          paths: dirPaths,
          isInteractive: false,
          write: (line) => lines.push(line),
          doctorDeps: {
            fetch: fetchStub,
            which: () => "/usr/bin/tool",
            accessWritable: () => true,
            fileExists: () => true,
          },
          providerOptions: { fetchImpl: fetchStub },
          run: async (cmd, args) => {
            const key = [cmd, ...args].join(" ");
            seen.push(key);
            return exec(outputs[key]);
          },
        },
      );
      expect(result.exitCode, lines.join("\n")).toBe(0);
      expect(seen.join("\n")).not.toContain("scripts/install.sh");
      const text = lines.join("\n");
      expect(text).toContain("model=custom-model");
      expect(text).toContain("state=" + dirPaths.statePath);
      expect(text).toContain("PASS  provider=opencode, model=custom-model");
    } finally {
      rmSync(join(dirPaths.configDir, ".."), { recursive: true, force: true });
    }
  });

  test("dataFlowNotice distinguishes local and cloud endpoints", () => {
    const cloud = dataFlowNotice(defaultConfig()).join("\n");
    expect(cloud).toContain("opencode (cloud)");
    expect(cloud).toContain("https://opencode.ai/inference/go/openai/v1");
    expect(cloud).toContain("Sent to provider: screenshots, voice transcripts/instructions, and quick-write text");
    const local = dataFlowNotice({
      ...defaultConfig(),
      provider: "ollama",
      apiBaseUrl: "http://127.0.0.1:11434/v1",
    }).join("\n");
    expect(local).toContain("Local endpoint");
    expect(local).toContain("stay on this machine");
  });

  test("setup --yes --no-install CLI returns usage error without installing", () => {
    const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-setup-cli-"));
    try {
      const result = Bun.spawnSync(["bun", "run", cli, "setup", "--yes", "--no-install"], {
        env: { ...process.env, HOME: dir, OMARCHY_DIVE_CONFIG: join(dir, "dive.json") },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(result.exitCode).toBe(2);
      expect(result.stdout.toString()).toContain("Cannot combine --yes and --no-install");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
