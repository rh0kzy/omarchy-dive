import { describe, expect, test } from "bun:test";
import { defaultConfig } from "../src/config";
import { formatDoctor, runDoctor } from "../src/doctor";
import type { ExecResult, RunCommand } from "../src/exec";

function result(partial: Partial<ExecResult> = {}): ExecResult {
  return { code: 0, stdout: "", stderr: "", timedOut: false, ...partial };
}

function stubRun(overrides: Record<string, Partial<ExecResult>> = {}): RunCommand {
  const base: Record<string, Partial<ExecResult>> = {
    "hex status --json": {
      stdout: JSON.stringify({
        app_version: "3.8.1",
        status: "ok",
        permissions: { ready: true },
        model: { name: "test" },
      }),
    },
    "hyprctl monitors -j": {
      stdout: JSON.stringify([{ name: "eDP-1", width: 1920, height: 1080, scale: 1.25 }]),
    },
    "systemctl --user is-active ydotool.service": { stdout: "active\n" },
    "omarchy version": { stdout: "4.6.0.r9510.g94e09f0-1\n" },
    "omarchy-shell shell ping": { stdout: "pong\n" },
    "omarchy default dictation": { stdout: "hex\n" },
    "omarchy plugin list --json": {
      stdout: JSON.stringify([
        {
          id: "rh0kzy.dive",
          name: "Omarchy Dive",
          kinds: ["panel"],
          enabled: true,
          active: true,
          canDisable: true,
          firstParty: false,
          clonedFrom: "",
        },
      ]),
    },
    ...overrides,
  };
  return async (cmd, args) => {
    const key = [cmd, ...(args ?? [])].join(" ");
    return result(base[key]);
  };
}

function doctorEnv(overrides: Record<string, Partial<ExecResult>> = {}) {
  return {
    env: { HOME: "/home/u", OPENCODE_API_KEY: "t" } as NodeJS.ProcessEnv,
    config: defaultConfig(),
    run: stubRun(overrides),
    which: (cmd: string) => "/usr/bin/" + cmd,
    fileExists: () => true,
    accessWritable: () => true,
    fetch: (async () =>
      new Response(JSON.stringify({ data: [{ id: defaultConfig().model, name: "DeepSeek V4.1 Flash 1214" }] }), {
        status: 200,
      })) as unknown as typeof fetch,
  };
}

describe("doctor Omarchy checks", () => {
  test("reports omarchy 4.6+ as ok and old versions as failed", async () => {
    const checks = await runDoctor(doctorEnv());
    const omarchy = checks.find((c) => c.name === "omarchy");
    expect(omarchy).toBeDefined();
    expect(omarchy?.ok).toBe(true);
    expect(omarchy?.required).toBe(true);
    expect(omarchy?.detail).toContain("4.6.0");

    const oldChecks = await runDoctor(doctorEnv({ "omarchy version": { code: 0, stdout: "4.5.9\n" } }));
    expect(oldChecks.find((c) => c.name === "omarchy")?.ok).toBe(false);
  });

  test("reports missing omarchy and non-hex dictation backend", async () => {
    const checks = await runDoctor(
      doctorEnv({
        "omarchy version": { code: 1, stderr: "not found" },
        "omarchy default dictation": { code: 0, stdout: "superwhisper\n" },
      }),
    );
    const omarchy = checks.find((c) => c.name === "omarchy");
    expect(omarchy).toBeDefined();
    expect(omarchy?.ok).toBe(false);
    expect(omarchy?.required).toBe(true);
    const dictation = checks.find((c) => c.name === "dictation");
    expect(dictation).toBeDefined();
    expect(dictation?.ok).toBe(false);
    expect(dictation?.required).toBe(false);
    expect(dictation?.detail).toContain("omarchy default dictation hex");
  });

  test("reports shell ping failure as a non-required warning", async () => {
    const checks = await runDoctor(
      doctorEnv({ "omarchy-shell shell ping": { code: 1, stderr: "shell not running" } }),
    );
    const shell = checks.find((c) => c.name === "omarchy-shell");
    expect(shell).toBeDefined();
    expect(shell?.ok).toBe(false);
    expect(shell?.required).toBe(false);
  });

  test("reports plugin enabled", async () => {
    const checks = await runDoctor(doctorEnv());
    const plugin = checks.find((c) => c.name === "plugin");
    expect(plugin).toBeDefined();
    expect(plugin?.ok).toBe(true);
    expect(plugin?.required).toBe(true);
    expect(plugin?.detail).toContain("rh0kzy.dive");
  });

  test("reports plugin missing or disabled", async () => {
    const checks = await runDoctor(doctorEnv({ "omarchy plugin list --json": { code: 0, stdout: "[]" } }));
    const plugin = checks.find((c) => c.name === "plugin");
    expect(plugin).toBeDefined();
    expect(plugin?.ok).toBe(false);
    expect(plugin?.detail).toContain("scripts/install.sh");
  });
});

test("reports local vs cloud data flow", async () => {
  const cloud = await runDoctor(doctorEnv());
  const cloudCheck = cloud.find((c) => c.name === "data-flow");
  expect(cloudCheck?.ok).toBe(true);
  expect(cloudCheck?.required).toBe(false);
  expect(cloudCheck?.detail).toContain("cloud: screenshots, transcripts and quick-write text go to this provider");
  const local = await runDoctor({
    ...doctorEnv(),
    config: { ...defaultConfig(), provider: "ollama", apiBaseUrl: "http://127.0.0.1:11434/v1" },
  });
  expect(local.find((c) => c.name === "data-flow")?.detail).toContain("local: screenshots/transcripts stay on this machine");
});

test("failing checks include exact remediation fixes and formatDoctor prints them only when failed", async () => {
  const checks = await runDoctor({
    ...doctorEnv({
      "omarchy version": { code: 1, stderr: "not found" },
      "omarchy-shell shell ping": { code: 1, stderr: "shell not running" },
      "omarchy default dictation": { code: 0, stdout: "superwhisper\n" },
      "systemctl --user is-active ydotool.service": { code: 3, stdout: "inactive\n" },
      "omarchy plugin list --json": { code: 0, stdout: "[]" },
      "hex status --json": {
        stdout: JSON.stringify({
          app_version: "3.9.1",
          permissions: { ready: false },
          model: { name: "test" },
        }),
      },
    }),
    which: (cmd: string) => (cmd === "ydotool" || cmd === "grim" || cmd === "wl-copy" || cmd === "wl-paste" || cmd === "parec" ? null : "/usr/bin/" + cmd),
    accessWritable: (path: string) => path !== "/dev/uinput",
  });
  const byName = (name: string) => checks.find((c) => c.name === name)!;

  expect(byName("omarchy").fix).toContain("omarchy update");
  expect(byName("hex").fix).toContain("omarchy install dictation hex");
  expect(byName("hex").fix).toContain("hex status --json");
  expect(byName("grim").fix).toBe("omarchy pkg add grim");
  expect(byName("ydotool").fix).toContain("omarchy pkg add ydotool");
  expect(byName("ydotool").fix).toContain('sudo usermod -aG input "$USER"');
  expect(byName("ydotool").fix).toContain("systemctl --user enable --now ydotool.service");
  expect(byName("clipboard").fix).toBe("omarchy pkg add wl-clipboard");
  expect(byName("audio").fix).toBe("omarchy pkg add libpulse");
  expect(byName("plugin").fix).toContain("scripts/install.sh");
  expect(byName("plugin").fix).toContain("omarchy plugin enable rh0kzy.dive");
  expect(byName("omarchy-shell").fix).toBe("omarchy restart shell");
  expect(byName("dictation").fix).toBe("omarchy default dictation hex");
  expect(byName("plugin").detail).toContain("scripts/install.sh");
  expect(byName("omarchy").fix).toBeDefined();

  const formatted = formatDoctor(checks);
  expect(formatted).toContain("fix: omarchy pkg add grim");
  expect(formatted).toContain("fix: omarchy pkg add ydotool");
  expect(formatted).toContain("systemctl --user enable --now ydotool.service");
  expect(formatted).not.toContain("fix: undefined");

  const okChecks = await runDoctor(doctorEnv());
  expect(okChecks.every((c) => c.fix === undefined)).toBe(true);
  expect(formatDoctor(okChecks)).not.toContain("fix:");
  const json = JSON.parse(JSON.stringify(checks));
  expect(json.find((c: { name: string }) => c.name === "grim").fix).toBe("omarchy pkg add grim");
});

test("provider failure carries auth hint fix", async () => {
  const checks = await runDoctor({
    ...doctorEnv(),
    env: { HOME: "/home/u" } as NodeJS.ProcessEnv,
    fetch: undefined,
  });
  const provider = checks.find((c) => c.name === "provider");
  expect(provider?.ok).toBe(false);
  expect(provider?.fix).toContain("OPENCODE_API_KEY");
  expect(provider?.fix).toContain("omarchy-dive provider test");
});
