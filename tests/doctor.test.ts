import { describe, expect, test } from "bun:test";
import { defaultConfig } from "../src/config";
import { runDoctor } from "../src/doctor";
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

test("reports the full Hyprland monitor layout", async () => {
  const checks = await runDoctor(
    doctorEnv({
      "hyprctl monitors -j": {
        stdout: JSON.stringify([
          { name: "HDMI-A-1", width: 2560, height: 1440, scale: 1, x: -2560, y: 0, focused: false },
          { name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true },
        ]),
      },
    }),
  );
  const hyprland = checks.find((c) => c.name === "hyprland");
  expect(hyprland).toBeDefined();
  expect(hyprland?.ok).toBe(true);
  expect(hyprland?.detail).toContain("2 monitor(s)");
  expect(hyprland?.detail).toContain("HDMI-A-1 2560x1440 scale 1 at -2560,0");
  expect(hyprland?.detail).toContain("eDP-1 1920x1080 scale 1.25 at 0,0 (focused)");
});

test("fails the hyprland check when hyprland reports no monitors", async () => {
  const checks = await runDoctor(doctorEnv({ "hyprctl monitors -j": { stdout: "[]" } }));
  const hyprland = checks.find((c) => c.name === "hyprland");
  expect(hyprland?.ok).toBe(false);
  expect(hyprland?.detail).toBe("no monitors reported");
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
