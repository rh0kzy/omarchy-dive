import { describe, expect, test } from "bun:test";
import { defaultConfig } from "../src/config";
import { runDoctor, type DoctorDeps } from "../src/doctor";
import type { ExecResult, RunCommand } from "../src/exec";
import type { VoiceHealth } from "../src/voice-engine";

function result(partial: Partial<ExecResult> = {}): ExecResult {
  return { code: 0, stdout: "", stderr: "", timedOut: false, ...partial };
}

function healthFixture(): VoiceHealth {
  return {
    status: "ok",
    version: "0.1.0",
    model: { id: "parakeet_unified_en", name: "Parakeet Unified English", ready: true },
    audio: { available: true, microphone: "default" },
    dictation: { state: "idle" },
    cleanup: { installed: true, ready: true, downloading: false },
  };
}

function healthWith(partial: {
  model?: Partial<VoiceHealth["model"]>;
  audio?: Partial<NonNullable<VoiceHealth["audio"]>>;
  cleanup?: Partial<NonNullable<VoiceHealth["cleanup"]>>;
}): VoiceHealth {
  const base = healthFixture();
  return {
    ...base,
    ...(partial.model ? { model: { ...base.model, ...partial.model } } : {}),
    ...(partial.audio ? { audio: { ...(base.audio ?? { available: true }), ...partial.audio } } : {}),
    ...(partial.cleanup
      ? { cleanup: { ...(base.cleanup ?? { installed: false, ready: false, downloading: false }), ...partial.cleanup } }
      : {}),
  };
}

function stubRun(overrides: Record<string, Partial<ExecResult>> = {}): RunCommand {
  const base: Record<string, Partial<ExecResult>> = {
    "hyprctl monitors -j": {
      stdout: JSON.stringify([{ name: "eDP-1", width: 1920, height: 1080, scale: 1.25 }]),
    },
    "systemctl --user is-active ydotool.service": { stdout: "active\n" },
    "omarchy version": { stdout: "4.6.0.r9510.g94e09f0-1\n" },
    "omarchy-shell shell ping": { stdout: "pong\n" },
    "omarchy default dictation": { stdout: "superwhisper\n" },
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

function doctorEnv(overrides: Record<string, Partial<ExecResult>> = {}, extras: Partial<DoctorDeps> = {}) {
  return {
    env: { HOME: "/home/u", OPENCODE_API_KEY: "t" } as NodeJS.ProcessEnv,
    config: defaultConfig(),
    run: stubRun(overrides),
    which: (cmd: string) => (cmd === "hex" ? null : "/usr/bin/" + cmd),
    fileExists: (path: string) => true,
    accessWritable: () => true,
    voiceHealth: async () => healthFixture(),
    fetch: (async () =>
      new Response(JSON.stringify({ data: [{ id: defaultConfig().model, name: "DeepSeek V4.1 Flash 1214" }] }), {
        status: 200,
      })) as unknown as typeof fetch,
    ...extras,
  };
}

describe("doctor Omarchy checks", () => {
  test("default env yields all ok including voice engine checks and removes hex/dictation/parec", async () => {
    const checks = await runDoctor(doctorEnv());
    expect(checks.every((check) => check.ok)).toBe(true);
    const names = checks.map((check) => check.name);
    for (const expected of [
      "bun",
      "omarchy",
      "omarchy-shell",
      "provider",
      "data-flow",
      "grim",
      "hyprland",
      "ydotool",
      "wtype",
      "clipboard",
      "plugin",
      "config",
      "paths",
      "voice-engine",
      "voice-service",
      "voice-model",
      "cleanup",
      "voice-audio",
      "hex-legacy",
    ]) {
      expect(names).toContain(expected);
    }
    expect(names).not.toContain("hex");
    expect(names).not.toContain("dictation");
    expect(names).not.toContain("parec");
    expect(names).not.toContain("audio");

    const engine = checks.find((check) => check.name === "voice-engine");
    expect(engine?.required).toBe(true);
    expect(engine?.detail).toContain("/usr/bin/omarchy-dive-voice");

    const service = checks.find((check) => check.name === "voice-service");
    expect(service?.required).toBe(true);
    expect(service?.detail).toContain("voice service ok");
    expect(service?.detail).toContain("parakeet_unified_en");
    expect(service?.detail).toContain("Parakeet Unified English");

    const model = checks.find((check) => check.name === "voice-model");
    expect(model?.required).toBe(true);
    expect(model?.detail).toContain("model=parakeet_unified_en (Parakeet Unified English) ready");

    const cleanup = checks.find((check) => check.name === "cleanup");
    expect(cleanup?.required).toBe(false);
    expect(cleanup?.ok).toBe(true);

    const audio = checks.find((check) => check.name === "voice-audio");
    expect(audio?.required).toBe(false);
    expect(audio?.ok).toBe(true);
    expect(audio?.detail).toContain("default");

    const legacy = checks.find((check) => check.name === "hex-legacy");
    expect(legacy?.ok).toBe(true);
    expect(legacy?.required).toBe(false);
  });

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

  test("reports missing omarchy and superwhisper dictation backend without failure", async () => {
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
    expect(checks.some((check) => check.name === "dictation")).toBe(false);
    expect(checks.filter((check) => check.required && !check.ok).map((check) => check.name)).toEqual(["omarchy"]);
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

  test("reports missing voice engine as a required failure and finds local binary fallback", async () => {
    const missing = await runDoctor(
      doctorEnv({}, {
        which: (cmd: string) => (cmd === "omarchy-dive-voice" ? null : "/usr/bin/" + cmd),
        fileExists: () => false,
      }),
    );
    const engine = missing.find((check) => check.name === "voice-engine");
    expect(engine?.ok).toBe(false);
    expect(engine?.required).toBe(true);
    expect(engine?.detail).toContain("not found");
    expect(engine?.detail).toContain("scripts/install.sh");

    const local = await runDoctor(
      doctorEnv({}, {
        which: (cmd: string) => (cmd === "omarchy-dive-voice" ? null : "/usr/bin/" + cmd),
        fileExists: (path: string) => path === "/home/u/.local/bin/omarchy-dive-voice",
      }),
    );
    const localEngine = local.find((check) => check.name === "voice-engine");
    expect(localEngine?.ok).toBe(true);
    expect(localEngine?.required).toBe(true);
    expect(localEngine?.detail).toContain("/home/u/.local/bin/omarchy-dive-voice");
  });

  test("missing voice service fails required service/model checks with hints and warns cleanup/audio", async () => {
    const checks = await runDoctor(
      doctorEnv({}, {
        voiceHealth: async () => {
          throw new Error("Voice service not running");
        },
      }),
    );
    const service = checks.find((check) => check.name === "voice-service");
    expect(service?.ok).toBe(false);
    expect(service?.required).toBe(true);
    expect(service?.detail).toContain("systemctl --user start omarchy-dive-voice.service");

    const model = checks.find((check) => check.name === "voice-model");
    expect(model?.ok).toBe(false);
    expect(model?.required).toBe(true);
    expect(model?.detail).toContain("omarchy-dive voice model install");

    const cleanup = checks.find((check) => check.name === "cleanup");
    expect(cleanup?.ok).toBe(false);
    expect(cleanup?.required).toBe(false);
    expect(cleanup?.detail).toContain("voice service unavailable");
    expect(cleanup?.detail).not.toContain("omarchy-dive voice model install");

    const audio = checks.find((check) => check.name === "voice-audio");
    expect(audio?.ok).toBe(false);
    expect(audio?.required).toBe(false);
  });

  test("reports not-installed voice model as a required failure", async () => {
    const checks = await runDoctor(
      doctorEnv({}, {
        voiceHealth: async () => healthWith({ model: { id: "whisper_test", name: "Whisper Test", ready: false, installed: false } }),
      }),
    );
    const service = checks.find((check) => check.name === "voice-service");
    expect(service?.ok).toBe(true);
    expect(service?.required).toBe(true);
    const model = checks.find((check) => check.name === "voice-model");
    expect(model?.ok).toBe(false);
    expect(model?.required).toBe(true);
    expect(model?.detail).toContain("not installed");
    expect(model?.detail).toContain("omarchy-dive voice model install");
  });

  test("cleanup missing or downloading is a non-required warning with detail hint", async () => {
    const missing = await runDoctor(
      doctorEnv({}, {
        voiceHealth: async () =>
          healthWith({ cleanup: { installed: false, ready: false, downloading: false } }),
      }),
    );
    const missingCleanup = missing.find((check) => check.name === "cleanup");
    expect(missingCleanup?.ok).toBe(false);
    expect(missingCleanup?.required).toBe(false);
    expect(missingCleanup?.detail).toContain("auto-prepared");
    expect(missingCleanup?.detail).toContain("/models/cleanup-v3/prepare");
    expect(missingCleanup?.detail).not.toContain("omarchy-dive voice model install");

    const downloading = await runDoctor(
      doctorEnv({}, {
        voiceHealth: async () =>
          healthWith({ cleanup: { installed: false, ready: false, downloading: true } }),
      }),
    );
    const downloadingCleanup = downloading.find((check) => check.name === "cleanup");
    expect(downloadingCleanup?.ok).toBe(false);
    expect(downloadingCleanup?.required).toBe(false);
    expect(downloadingCleanup?.detail.toLowerCase()).toContain("downloading");
  });

  test("voice audio unavailable is a non-required warning", async () => {
    const checks = await runDoctor(
      doctorEnv({}, {
        voiceHealth: async () => healthWith({ audio: { available: false, microphone: "none" } }),
      }),
    );
    const audio = checks.find((check) => check.name === "voice-audio");
    expect(audio?.ok).toBe(false);
    expect(audio?.required).toBe(false);
    expect(audio?.detail.toLowerCase()).toContain("audio");
  });

  test("legacy Hex present is informational only and never fails", async () => {
    const checks = await runDoctor(
      doctorEnv(
        { "omarchy default dictation": { stdout: "hex\n" } },
        { which: (cmd: string) => "/usr/bin/" + cmd },
      ),
    );
    const legacy = checks.find((check) => check.name === "hex-legacy");
    expect(legacy?.ok).toBe(true);
    expect(legacy?.required).toBe(false);
    expect(legacy?.detail).toContain("Hex is still installed/selected");
    expect(legacy?.detail).toContain("Omarchy Dive no longer requires it");
    expect(legacy?.detail).toContain("omarchy-dive voice migrate-hex");
    expect(checks.some((check) => check.name === "hex")).toBe(false);
    expect(checks.some((check) => check.name === "dictation")).toBe(false);

    const whichOnly = await runDoctor(
      doctorEnv(
        { "omarchy default dictation": { stdout: "superwhisper\n" } },
        { which: (cmd: string) => "/usr/bin/" + cmd },
      ),
    );
    const legacyFromWhich = whichOnly.find((check) => check.name === "hex-legacy");
    expect(legacyFromWhich?.ok).toBe(true);
    expect(legacyFromWhich?.required).toBe(false);
    expect(legacyFromWhich?.detail).toContain("omarchy-dive voice migrate-hex");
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
