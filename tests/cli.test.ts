import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli";
import { defaultConfig } from "../src/config";
import { VoiceCliDeps } from "../src/voice-cli";

const HEALTH = {
  status: "ok",
  version: "0.1.0",
  model: { id: "parakeet_unified_en", name: "Parakeet Unified English", ready: true },
  audio: { available: true, microphone: "default" },
  dictation: { state: "idle" },
  cleanup: { installed: true, ready: true, downloading: false },
};

function makeDeps(): VoiceCliDeps & { out: string; err: string } {
  const state = { out: "", err: "" };
  const client = {
    health: async () => HEALTH,
    request: async () => ({ entries: [] }),
    start: async () => ({ id: "d1", state: "listening" }),
    stopAndTranscribe: async () => ({ status: "ok" as const, transcript: "hi" }),
    cancel: async () => ({ ok: true }),
    subscribe: () => () => {},
  };
  const deps: VoiceCliDeps & { out: string; err: string } = {
    client,
    paths: { voiceConfigPath: "/tmp/omarchy-dive-voice-cli-test-dive-voice.json" },
    config: defaultConfig(),
    typeText: async () => {},
    run: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false }),
    stdout: (s) => {
      state.out += s;
    },
    stderr: (s) => {
      state.err += s;
    },
    get out() {
      return state.out;
    },
    get err() {
      return state.err;
    },
  };
  return deps;
}

describe("cli", () => {
  test("help lists voice commands", () => {
    const proc = Bun.spawnSync(["bun", join(import.meta.dir, "..", "src", "cli.ts"), "help"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    const output = proc.stdout.toString();
    expect(output).toContain("Commands:");
    expect(output).toContain("voice status");
    expect(output).toContain("voice dictate");
  });

  test("voice help runs before deps creation even with malformed config", () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-cli-"));
    try {
      const badConfig = join(dir, "dive.json");
      writeFileSync(badConfig, "{not json");
      const proc = Bun.spawnSync(
        ["bun", join(import.meta.dir, "..", "src", "cli.ts"), "voice", "help"],
        {
          stdout: "pipe",
          stderr: "pipe",
          env: { ...process.env, OMARCHY_DIVE_CONFIG: badConfig },
        },
      );
      expect(proc.exitCode).toBe(0);
      expect(proc.stdout.toString()).toContain("Usage: omarchy-dive voice");
      expect(proc.stderr.toString()).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("voice help does not invoke a deps factory", async () => {
    const logs: string[] = [];
    const original = console.log;
    console.log = (...parts: unknown[]) => {
      logs.push(parts.map((part) => String(part)).join(" "));
    };
    try {
      const code = await main(["voice", "help"], () => {
        throw new Error("deps factory must not run for help");
      });
      expect(code).toBe(0);
      expect(logs.join("\n")).toContain("Usage: omarchy-dive voice");
    } finally {
      console.log = original;
    }
  });

  test("dispatches voice commands to runVoiceCli with injected deps", async () => {
    const deps = makeDeps();
    const code = await main(["voice", "status", "--json"], async () => deps);
    expect(code).toBe(0);
    expect(JSON.parse(deps.out)).toEqual(HEALTH);
  });

  test("propagates voice usage exit codes", async () => {
    const deps = makeDeps();
    const code = await main(["voice"], async () => deps);
    expect(code).toBe(2);
    expect(deps.err).toContain("Usage: omarchy-dive voice");
  });
});
