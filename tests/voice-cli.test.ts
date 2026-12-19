import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config, defaultConfig } from "../src/config";
import { RunCommand } from "../src/exec";
import {
  DictationContextLike,
  ModelPrepareEventLike,
  StartOptionsLike,
  VoiceCliClient,
  VoiceCliDeps,
  VoiceEventLike,
  VoiceHealthLike,
  VoiceStopResultLike,
  resolveVoicePaths,
  runVoiceCli,
} from "../src/voice-cli";

const MODELS_RESPONSE = {
  models: [
    {
      id: "parakeet_unified_en",
      name: "Parakeet Unified English",
      languages: ["en"],
      installed: true,
      ready: true,
      sizeBytes: 731357568,
    },
    {
      id: "whisper_large_v3_turbo",
      name: "Whisper Large v3 Turbo",
      languages: ["en", "es"],
      installed: false,
      ready: false,
      sizeBytes: 1620000000,
    },
  ],
  selected: { model: "parakeet_unified_en", language: "en" },
  device: "gpu",
};

const DEFAULT_HEALTH: VoiceHealthLike = {
  status: "ok",
  version: "0.1.0",
  model: { id: "parakeet_unified_en", name: "Parakeet Unified English", ready: true },
  audio: { available: true, microphone: "default" },
  dictation: { state: "idle" },
  cleanup: { installed: true, ready: true, downloading: false },
};

interface HarnessOptions {
  health?: VoiceHealthLike;
  stopResult?: VoiceStopResultLike;
  startResult?: unknown;
  silenceEvents?: VoiceEventLike[];
  models?: unknown;
  devices?: unknown;
  latest?: unknown;
  history?: unknown;
  clearResult?: unknown;
  importResult?: unknown;
  request?: (method: string, path: string, body?: unknown) => Promise<unknown>;
  prepare?: (id: string, language: string | undefined, onEvent: (event: unknown) => void) => Promise<void>;
  config?: Config;
  voiceConfigRaw?: unknown;
  run?: RunCommand;
  spawnTranscribe?: ((args: string[]) => Promise<number>) | null;
  transcribeCode?: number;
  migrateResult?: unknown;
  getContext?: (() => Promise<DictationContextLike>) | null;
  which?: (cmd: string) => string | null;
  env?: NodeJS.ProcessEnv;
  home?: string;
  readFile?: (path: string) => string;
  readStdin?: () => Promise<string>;
  dictationTimeoutMs?: number;
  waitForSignal?: () => Promise<void>;
  migrateHex?: (options?: unknown) => Promise<unknown>;
}

interface Harness {
  dir: string;
  voiceConfigPath: string;
  deps: VoiceCliDeps;
  client: VoiceCliClient;
  requests: Array<{ method: string; path: string; body?: unknown }>;
  startCalls: StartOptionsLike[];
  prepareCalls: Array<{ id: string; language: string | undefined }>;
  runCalls: Array<{ cmd: string; args: string[]; options?: unknown }>;
  spawnCalls: string[][];
  stopCalls: number;
  cancelCalls: number;
  subscribeCalls: number;
  unsubscribeCalls: number;
  migrateCalls: number;
  migrateArguments: unknown[];
  typed: string[];
  out: string;
  err: string;
  rawConfig(): Record<string, unknown>;
  resetOutput(): void;
  dispose(): void;
}

function makeHarness(options: HarnessOptions = {}): Harness {
  const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-voice-cli-"));
  const voiceConfigPath = join(dir, "dive-voice.json");
  if (options.voiceConfigRaw !== undefined) {
    writeFileSync(voiceConfigPath, JSON.stringify(options.voiceConfigRaw));
  }
  const requests: Harness["requests"] = [];
  const startCalls: StartOptionsLike[] = [];
  const prepareCalls: Harness["prepareCalls"] = [];
  const runCalls: Harness["runCalls"] = [];
  const spawnCalls: string[][] = [];
  const typed: string[] = [];
  let out = "";
  let err = "";
  let stopCalls = 0;
  let cancelCalls = 0;
  let subscribeCalls = 0;
  let unsubscribeCalls = 0;
  let migrateCalls = 0;
  const migrateArguments: unknown[] = [];
  const handlers = new Set<(event: VoiceEventLike) => void>();

  const defaultResponse = async (method: string, path: string): Promise<unknown> => {
    if (method === "GET" && path === "/models") return options.models ?? MODELS_RESPONSE;
    if (method === "GET" && path === "/models/devices") {
      return (
        options.devices ?? {
          current: "USB Mic",
          device: "default",
          selected: { model: "parakeet_unified_en", language: "en" },
          devices: [{ id: "default", name: "USB Mic", current: true }],
        }
      );
    }
    if (method === "GET" && path === "/history/latest") return options.latest ?? { entry: null };
    if (method === "GET" && path.startsWith("/history")) return options.history ?? { entries: [] };
    if (method === "DELETE" && path === "/history") return options.clearResult ?? { deleted: 0 };
    if (method === "POST" && path === "/models/import") {
      return options.importResult ?? { model: { id: "imported_model", name: "Imported" } };
    }
    return { ok: true };
  };

  const client: VoiceCliClient = {
    health: async () => options.health ?? DEFAULT_HEALTH,
    request: async (method, path, body) => {
      requests.push({ method, path, body });
      if (options.request) return options.request(method, path, body);
      return defaultResponse(method, path);
    },
    start: async (startOptions) => {
      startCalls.push(startOptions ?? {});
      const events = options.silenceEvents ?? [{ type: "silence", id: "dict-1" }];
      for (const event of events) {
        for (const handler of [...handlers]) handler(event);
      }
      return (options.startResult ?? { id: "dict-1", state: "listening" }) as never;
    },
    stopAndTranscribe: async () => {
      stopCalls += 1;
      return options.stopResult ?? { status: "ok", transcript: "hello world" };
    },
    cancel: async () => {
      cancelCalls += 1;
      return { ok: true };
    },
    subscribe: (handler) => {
      subscribeCalls += 1;
      handlers.add(handler);
      return () => {
        unsubscribeCalls += 1;
        handlers.delete(handler);
      };
    },
    prepareModel: async (id, language, onEvent) => {
      prepareCalls.push({ id, language });
      if (options.prepare) return options.prepare(id, language, onEvent);
      onEvent({ status: "downloading", percent: 50 } satisfies ModelPrepareEventLike);
      onEvent({ status: "ok" });
    },
  };

  const runImpl: RunCommand =
    options.run ??
    (async () => ({ code: 0, stdout: "", stderr: "", timedOut: false }));
  const run: RunCommand = async (cmd, args, runOptions) => {
    runCalls.push({ cmd, args, options: runOptions });
    return runImpl(cmd, args, runOptions);
  };

  const deps: VoiceCliDeps = {
    client,
    paths: { voiceConfigPath, transformsDir: join(dir, "dive") },
    config: options.config ?? defaultConfig(),
    typeText: async (text) => {
      typed.push(text);
    },
    run,
    stdout: (s) => {
      out += s;
    },
    stderr: (s) => {
      err += s;
    },
    ...(options.spawnTranscribe === null
      ? {}
      : {
          spawnTranscribe:
            options.spawnTranscribe ??
            (async (args: string[]) => {
              spawnCalls.push([...args]);
              return options.transcribeCode ?? 0;
            }),
        }),
    migrateHex: async (migrateOptions) => {
      migrateCalls += 1;
      migrateArguments.push(migrateOptions);
      if (options.migrateHex) return options.migrateHex(migrateOptions);
      return options.migrateResult ?? {};
    },
    ...(options.getContext === null
      ? {}
      : {
          getContext:
            options.getContext ??
            (async () => ({ application: "kitty", windowTitle: "zsh", source: "dictation" as const })),
        }),
    waitForSignal: options.waitForSignal ?? (async () => {}),
    ...(options.dictationTimeoutMs !== undefined ? { dictationTimeoutMs: options.dictationTimeoutMs } : {}),
    ...(options.which ? { which: options.which } : {}),
    env: options.env ?? { HOME: dir },
    home: options.home ?? dir,
    ...(options.readFile ? { readFile: options.readFile } : {}),
    ...(options.readStdin ? { readStdin: options.readStdin } : {}),
  };

  return {
    dir,
    voiceConfigPath,
    deps,
    client,
    requests,
    startCalls,
    prepareCalls,
    runCalls,
    spawnCalls,
    get stopCalls() {
      return stopCalls;
    },
    get cancelCalls() {
      return cancelCalls;
    },
    get subscribeCalls() {
      return subscribeCalls;
    },
    get unsubscribeCalls() {
      return unsubscribeCalls;
    },
    get migrateCalls() {
      return migrateCalls;
    },
    migrateArguments,
    typed,
    get out() {
      return out;
    },
    get err() {
      return err;
    },
    rawConfig: () => JSON.parse(readFileSync(voiceConfigPath, "utf8")),
    resetOutput: () => {
      out = "";
      err = "";
    },
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

async function withHarness(
  options: HarnessOptions,
  fn: (harness: Harness) => Promise<void>,
): Promise<void> {
  const harness = makeHarness(options);
  try {
    await fn(harness);
  } finally {
    harness.dispose();
  }
}

describe("voice status", () => {
  test("prints the human status line using health and config language", async () => {
    await withHarness({ voiceConfigRaw: { version: 1, transcription: { model: "x", language: "es" } } }, async (h) => {
      const code = await runVoiceCli(["status"], h.deps);
      expect(code).toBe(0);
      expect(h.out).toBe(
        "voice=ok model=parakeet_unified_en (Parakeet Unified English) language=es dictation=idle\n",
      );
    });
  });

  test("--json prints the health object", async () => {
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["status", "--json"], h.deps);
      expect(code).toBe(0);
      expect(JSON.parse(h.out)).toEqual(DEFAULT_HEALTH);
    });
  });

  test("rejects extra arguments as a usage error", async () => {
    await withHarness({}, async (h) => {
      expect(await runVoiceCli(["status", "extra"], h.deps)).toBe(2);
      expect(h.err).toContain("Usage: omarchy-dive voice status");
    });
  });
});

describe("voice dictate", () => {
  test("start posts raw/print/autoStop/context and stops on silence", async () => {
    const base = defaultConfig();
    const config: Config = {
      ...base,
      voice: { ...base.voice, autoStopOnSilence: true, silenceMs: 1200, speechRmsThreshold: 700, silenceRmsThreshold: 450 },
    };
    await withHarness({ config }, async (h) => {
      const code = await runVoiceCli(["dictate", "start", "--raw", "--print"], h.deps);
      expect(code).toBe(0);
      expect(h.startCalls).toHaveLength(1);
      expect(h.startCalls[0]).toEqual({
        raw: true,
        print: true,
        autoStop: { enabled: true, silenceMs: 1200, speechRmsThreshold: 700, silenceRmsThreshold: 450 },
        context: { application: "kitty", windowTitle: "zsh", source: "dictation" },
      });
      expect(h.stopCalls).toBe(1);
      expect(h.subscribeCalls).toBe(1);
      expect(h.unsubscribeCalls).toBe(1);
      expect(h.out).toBe("hello world\n");
      expect(h.typed).toEqual([]);
    });
  });

  test("start types the transcript unless --print is given", async () => {
    await withHarness({ stopResult: { status: "ok", transcript: "typed result" } }, async (h) => {
      const code = await runVoiceCli(["dictate", "start"], h.deps);
      expect(code).toBe(0);
      expect(h.startCalls[0].raw).toBe(false);
      expect(h.startCalls[0].print).toBe(false);
      expect(h.typed).toEqual(["typed result"]);
      expect(h.out).not.toContain("typed result");
    });
  });

  test("start exits 4 on no-speech and 1 on error result", async () => {
    await withHarness({ stopResult: { status: "no-speech" } }, async (h) => {
      const code = await runVoiceCli(["dictate", "start"], h.deps);
      expect(code).toBe(4);
      expect(h.err).toContain("no speech");
      expect(h.typed).toEqual([]);
    });
    await withHarness({ stopResult: { status: "error", message: "boom" } }, async (h) => {
      const code = await runVoiceCli(["dictate", "start"], h.deps);
      expect(code).toBe(1);
      expect(h.err).toContain("boom");
    });
  });

  test("start does not auto-stop on silence when autoStop is disabled", async () => {
    const base = defaultConfig();
    const config: Config = { ...base, voice: { ...base.voice, autoStopOnSilence: false } };
    await withHarness(
      { config, stopResult: { status: "ok", transcript: "manual stop" } },
      async (h) => {
        const code = await runVoiceCli(["dictate", "start"], h.deps);
        expect(code).toBe(0);
        expect(h.startCalls[0].autoStop).toEqual({
          enabled: false,
          silenceMs: config.voice.silenceMs,
          speechRmsThreshold: config.voice.speechRmsThreshold,
          silenceRmsThreshold: config.voice.silenceRmsThreshold,
        });
        expect(h.stopCalls).toBe(1);
        expect(h.typed).toEqual(["manual stop"]);
      },
    );
  });

  test("start ignores silence events for another dictation id", async () => {
    await withHarness(
      {
        silenceEvents: [
          { type: "silence", id: "other" },
          { type: "silence", id: "dict-1" },
        ],
      },
      async (h) => {
        const code = await runVoiceCli(["dictate", "start"], h.deps);
        expect(code).toBe(0);
        expect(h.stopCalls).toBe(1);
      },
    );
  });

  test("start fails immediately on an engine error event", async () => {
    await withHarness(
      { silenceEvents: [{ type: "error", id: "dict-1", message: "engine exploded" }] },
      async (h) => {
        const code = await runVoiceCli(["dictate", "start"], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("engine exploded");
        expect(h.stopCalls).toBe(0);
        expect(h.unsubscribeCalls).toBe(1);
      },
    );
  });

  test("start completes on engine result and state idle events from a stop phrase", async () => {
    await withHarness(
      {
        silenceEvents: [{ type: "result", id: "dict-1", transcript: "result transcript" }],
        stopResult: { status: "ok", transcript: "cached result" },
      },
      async (h) => {
        const code = await runVoiceCli(["dictate", "start"], h.deps);
        expect(code).toBe(0);
        expect(h.stopCalls).toBe(1);
        expect(h.typed).toEqual(["cached result"]);
        expect(h.cancelCalls).toBe(0);
      },
    );
    await withHarness(
      {
        silenceEvents: [{ type: "state", state: "idle", id: "dict-1" }],
        stopResult: { status: "ok", transcript: "idle transcript" },
      },
      async (h) => {
        const code = await runVoiceCli(["dictate", "start", "--print"], h.deps);
        expect(code).toBe(0);
        expect(h.stopCalls).toBe(1);
        expect(h.out).toBe("idle transcript\n");
      },
    );
  });

  test("start cancels the engine after an error event and a stop error result", async () => {
    await withHarness(
      { silenceEvents: [{ type: "error", id: "dict-1", message: "capture failed" }] },
      async (h) => {
        const code = await runVoiceCli(["dictate", "start"], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("capture failed");
        expect(h.cancelCalls).toBe(1);
      },
    );
    await withHarness(
      {
        silenceEvents: [{ type: "silence", id: "dict-1" }],
        stopResult: { status: "error", message: "timed out" },
      },
      async (h) => {
        const code = await runVoiceCli(["dictate", "start"], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("timed out");
        expect(h.cancelCalls).toBe(1);
      },
    );
  });

  test("start times out when silence never arrives", async () => {
    const base = defaultConfig();
    const config: Config = {
      ...base,
      voice: { ...base.voice, autoStopOnSilence: true },
    };
    await withHarness({ config, silenceEvents: [], dictationTimeoutMs: 25 }, async (h) => {
      const code = await runVoiceCli(["dictate", "start"], h.deps);
      expect(code).toBe(1);
      expect(h.err).toContain("timed out");
      expect(h.stopCalls).toBe(0);
      expect(h.unsubscribeCalls).toBe(1);
    });
  });

  test("start with autoStop disabled still fails on an engine error event", async () => {
    const base = defaultConfig();
    const config: Config = {
      ...base,
      voice: { ...base.voice, autoStopOnSilence: false },
    };
    await withHarness(
      {
        config,
        silenceEvents: [{ type: "error", id: "dict-1", message: "auto off failed" }],
      },
      async (h) => {
        const code = await runVoiceCli(["dictate", "start"], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("auto off failed");
        expect(h.stopCalls).toBe(0);
        expect(h.unsubscribeCalls).toBe(1);
      },
    );
  });

  test("stop types by default and prints with --print", async () => {
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["dictate", "stop"], h.deps);
      expect(code).toBe(0);
      expect(h.stopCalls).toBe(1);
      expect(h.startCalls).toEqual([]);
      expect(h.typed).toEqual(["hello world"]);
    });
    await withHarness({ stopResult: { status: "ok", transcript: "printed words" } }, async (h) => {
      const code = await runVoiceCli(["dictate", "stop", "--print"], h.deps);
      expect(code).toBe(0);
      expect(h.out).toBe("printed words\n");
      expect(h.typed).toEqual([]);
    });
    await withHarness({ stopResult: { status: "no-speech" } }, async (h) => {
      const code = await runVoiceCli(["dictate", "stop"], h.deps);
      expect(code).toBe(4);
      expect(h.err).toContain("no speech");
    });
  });

  test("toggle starts when idle and stops when listening", async () => {
    await withHarness({ health: { ...DEFAULT_HEALTH, dictation: { state: "idle" } } }, async (h) => {
      const code = await runVoiceCli(["dictate", "toggle"], h.deps);
      expect(code).toBe(0);
      expect(h.startCalls).toHaveLength(1);
      expect(h.stopCalls).toBe(1);
    });
    await withHarness(
      { health: { ...DEFAULT_HEALTH, dictation: { state: "listening" } } },
      async (h) => {
        const code = await runVoiceCli(["dictate", "toggle"], h.deps);
        expect(code).toBe(0);
        expect(h.startCalls).toEqual([]);
        expect(h.stopCalls).toBe(1);
        expect(h.typed).toEqual(["hello world"]);
      },
    );
  });

  test("cancel calls the client cancel endpoint", async () => {
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["dictate", "cancel"], h.deps);
      expect(code).toBe(0);
      expect(h.cancelCalls).toBe(1);
      expect(h.out).toContain("cancel");
    });
  });

  test("uses hyprctl active window context when no context provider is injected", async () => {
    const run: RunCommand = async (cmd, args) => {
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return {
          code: 0,
          stdout: JSON.stringify({ class: "firefox", title: "Docs" }),
          stderr: "",
          timedOut: false,
        };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    await withHarness({ getContext: null, run }, async (h) => {
      const code = await runVoiceCli(["dictate", "start"], h.deps);
      expect(code).toBe(0);
      expect(h.runCalls[0].cmd).toBe("hyprctl");
      expect(h.startCalls[0].context).toEqual({
        application: "firefox",
        windowTitle: "Docs",
        source: "dictation",
      });
    });
  });

  test("reports usage for missing or unknown dictate subcommands", async () => {
    await withHarness({}, async (h) => {
      expect(await runVoiceCli(["dictate"], h.deps)).toBe(2);
      expect(h.err).toContain("Usage: omarchy-dive voice dictate");
    });
    await withHarness({}, async (h) => {
      expect(await runVoiceCli(["dictate", "bogus"], h.deps)).toBe(2);
    });
    await withHarness({}, async (h) => {
      expect(await runVoiceCli(["dictate", "start", "--unknown"], h.deps)).toBe(2);
    });
  });
});

describe("voice paste-last", () => {
  test("types the latest final text and prints with --print", async () => {
    const latest = { entry: { id: 4, kind: "dictation", final_text: "last text" } };
    await withHarness({ latest }, async (h) => {
      const code = await runVoiceCli(["paste-last"], h.deps);
      expect(code).toBe(0);
      expect(h.requests).toEqual([{ method: "GET", path: "/history/latest", body: undefined }]);
      expect(h.typed).toEqual(["last text"]);
    });
    await withHarness({ latest }, async (h) => {
      const code = await runVoiceCli(["paste-last", "--print"], h.deps);
      expect(code).toBe(0);
      expect(h.out).toBe("last text\n");
      expect(h.typed).toEqual([]);
    });
  });

  test("errors when there is no history entry", async () => {
    await withHarness({ latest: { entry: null } }, async (h) => {
      const code = await runVoiceCli(["paste-last"], h.deps);
      expect(code).toBe(1);
      expect(h.err).toContain("no history");
      expect(h.typed).toEqual([]);
    });
  });
});

describe("voice transcribe", () => {
  test("invokes the embedded transcriber with flags in order and propagates exit code", async () => {
    await withHarness({ transcribeCode: 4 }, async (h) => {
      const code = await runVoiceCli(
        [
          "transcribe",
          "/tmp/sample.wav",
          "--model",
          "whisper_large",
          "--language",
          "es",
          "--timestamps",
          "word",
          "--json",
        ],
        h.deps,
      );
      expect(code).toBe(4);
      expect(h.spawnCalls).toEqual([
        [
          "transcribe-embedded",
          "--model",
          "whisper_large",
          "--language",
          "es",
          "--timestamps",
          "word",
          "--json",
          "/tmp/sample.wav",
        ],
      ]);
    });
  });

  test("validates arguments and timestamps", async () => {
    await withHarness({}, async (h) => {
      expect(await runVoiceCli(["transcribe"], h.deps)).toBe(2);
      expect(await runVoiceCli(["transcribe", "a.wav", "--timestamps", "char"], h.deps)).toBe(2);
      expect(h.spawnCalls).toEqual([]);
    });
  });

  test("default transcriber looks up the binary and runs it through run()", async () => {
    const run: RunCommand = async () => ({
      code: 7,
      stdout: "out text\n",
      stderr: "warn text\n",
      timedOut: false,
    });
    await withHarness(
      { spawnTranscribe: null, which: (cmd) => (cmd === "omarchy-dive-voice" ? "/opt/voice/omarchy-dive-voice" : null), run },
      async (h) => {
        const code = await runVoiceCli(["transcribe", "file.wav"], h.deps);
        expect(code).toBe(7);
        expect(h.runCalls[0].cmd).toBe("/opt/voice/omarchy-dive-voice");
        expect(h.runCalls[0].args).toEqual(["transcribe-embedded", "file.wav"]);
        expect(h.out).toBe("out text\n");
        expect(h.err).toBe("warn text\n");
      },
    );
  });

  test("default transcriber reports a missing binary", async () => {
    await withHarness({ spawnTranscribe: null, which: () => null }, async (h) => {
      const code = await runVoiceCli(["transcribe", "file.wav"], h.deps);
      expect(code).toBe(1);
      expect(h.err).toContain("omarchy-dive-voice not found");
      expect(h.runCalls).toEqual([]);
    });
  });
});

describe("voice model management", () => {
  test("model list formats rows and supports --json", async () => {
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["model", "list"], h.deps);
      expect(code).toBe(0);
      expect(h.requests[0]).toEqual({ method: "GET", path: "/models", body: undefined });
      expect(h.out).toContain("parakeet_unified_en");
      expect(h.out).toContain("Parakeet Unified English");
      expect(h.out).toContain("languages=en");
      expect(h.out).toContain("installed=yes");
      expect(h.out).toContain("ready=yes");
      expect(h.out).toContain("selected=yes");
      expect(h.out).toContain("whisper_large_v3_turbo");
      expect(h.out).toContain("Whisper Large v3 Turbo");
      expect(h.out).toContain("languages=en,es");
      expect(h.out).toContain("installed=no");
      expect(h.out).toContain("selected=no");
    });
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["model", "list", "--json"], h.deps);
      expect(code).toBe(0);
      expect(JSON.parse(h.out)).toEqual(MODELS_RESPONSE);
    });
  });

  test("model use updates config when installed and preserves unknown keys", async () => {
    const raw = {
      version: 1,
      future_key: { keep: true },
      transcription: { model: "old", language: "en" },
    };
    await withHarness({ voiceConfigRaw: raw }, async (h) => {
      const code = await runVoiceCli(["model", "use", "parakeet_unified_en", "--language", "en"], h.deps);
      expect(code).toBe(0);
      expect(h.requests[0]).toEqual({ method: "GET", path: "/models", body: undefined });
      const saved = h.rawConfig();
      expect(saved.future_key).toEqual({ keep: true });
      expect((saved.transcription as Record<string, unknown>).model).toBe("parakeet_unified_en");
      expect((saved.transcription as Record<string, unknown>).language).toBe("en");
      expect(h.out).toContain("parakeet_unified_en");
    });
  });

  test("model use refuses models that are not installed", async () => {
    await withHarness(
      { voiceConfigRaw: { version: 1, transcription: { model: "keep", language: "en" } } },
      async (h) => {
        const code = await runVoiceCli(["model", "use", "whisper_large_v3_turbo"], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("install");
        expect((h.rawConfig().transcription as Record<string, unknown>).model).toBe("keep");
      },
    );
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["model", "use", "does_not_exist"], h.deps);
      expect(code).toBe(1);
      expect(h.err).toContain("install");
    });
  });

  test("model switch and install consume prepare progress and write config", async () => {
    await withHarness(
      { voiceConfigRaw: { version: 1, transcription: { model: "old", language: "en" } } },
      async (h) => {
        const code = await runVoiceCli(["model", "switch", "whisper_large_v3_turbo", "--language", "es"], h.deps);
        expect(code).toBe(0);
        expect(h.prepareCalls).toEqual([{ id: "whisper_large_v3_turbo", language: "es" }]);
        expect(h.err).toContain("downloading");
        expect(h.err).toContain("50%");
        expect(h.out).toContain("whisper_large_v3_turbo");
        const saved = h.rawConfig();
        expect((saved.transcription as Record<string, unknown>).model).toBe("whisper_large_v3_turbo");
        expect((saved.transcription as Record<string, unknown>).language).toBe("es");
      },
    );
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["model", "install", "whisper_large_v3_turbo"], h.deps);
      expect(code).toBe(0);
      expect(h.prepareCalls).toEqual([{ id: "whisper_large_v3_turbo", language: "en" }]);
      expect(h.out).toContain("installed");
      expect(h.out).toContain("whisper_large_v3_turbo");
      const saved = h.rawConfig();
      expect((saved.transcription as Record<string, unknown>).model).toBe("whisper_large_v3_turbo");
      expect((saved.transcription as Record<string, unknown>).language).toBe("en");
    });
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["model", "install"], h.deps);
      expect(code).toBe(0);
      expect(h.prepareCalls).toEqual([{ id: "parakeet_unified_en", language: "en" }]);
    });
  });

  test("model switch/install fail without writing config when prepare fails", async () => {
    await withHarness(
      {
        voiceConfigRaw: { version: 1, transcription: { model: "keep", language: "en" } },
        prepare: async () => {
          throw new Error("disk full");
        },
      },
      async (h) => {
        const code = await runVoiceCli(["model", "switch", "whisper_large_v3_turbo"], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("disk full");
        expect((h.rawConfig().transcription as Record<string, unknown>).model).toBe("keep");
      },
    );
    await withHarness(
      {
        prepare: async (_id, _language, onEvent) => {
          onEvent({ status: "error", message: "bad download" });
        },
      },
      async (h) => {
        const code = await runVoiceCli(["model", "install", "whisper_large_v3_turbo"], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("bad download");
      },
    );
  });

  test("model switch/install do not select a model when prepare ends without ok", async () => {
    await withHarness(
      {
        voiceConfigRaw: { version: 1, transcription: { model: "keep", language: "en" } },
        prepare: async () => {
          // clean EOF with no terminal ok event
        },
      },
      async (h) => {
        const code = await runVoiceCli(["model", "switch", "whisper_large_v3_turbo"], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("ok event");
        expect((h.rawConfig().transcription as Record<string, unknown>).model).toBe("keep");
      },
    );
  });

  test("model use resolves language from row languages, keeps supported, falls back to English and validates explicit language", async () => {
    const multilingual = {
      models: [
        {
          id: "custom-0123456789abcdef",
          name: "Custom Multilingual",
          languages: ["*", "auto"],
          installed: true,
          ready: true,
          sizeBytes: 10,
        },
        {
          id: "parakeet_unified_en",
          name: "Parakeet Unified English",
          languages: ["en"],
          installed: true,
          ready: true,
          sizeBytes: 10,
        },
      ],
      selected: { model: "custom-0123456789abcdef", language: "de" },
      device: "gpu",
    };
    await withHarness(
      { models: multilingual, voiceConfigRaw: { version: 1, transcription: { model: "x", language: "de" } } },
      async (h) => {
        const keep = await runVoiceCli(["model", "use", "custom-0123456789abcdef"], h.deps);
        expect(keep).toBe(0);
        expect((h.rawConfig().transcription as Record<string, unknown>).language).toBe("de");

        const fallback = await runVoiceCli(["model", "use", "parakeet_unified_en"], h.deps);
        expect(fallback).toBe(0);
        const saved = h.rawConfig().transcription as Record<string, unknown>;
        expect(saved.model).toBe("parakeet_unified_en");
        expect(saved.language).toBe("en");
      },
    );
    await withHarness(
      {
        models: multilingual,
        voiceConfigRaw: { version: 1, transcription: { model: "x", language: "de" } },
      },
      async (h) => {
        const before = JSON.stringify(h.rawConfig());
        const unsupported = await runVoiceCli(
          ["model", "use", "parakeet_unified_en", "--language", "de"],
          h.deps,
        );
        expect(unsupported).toBe(1);
        expect(h.err).toContain("does not support language de");
        expect(JSON.stringify(h.rawConfig())).toBe(before);

        h.resetOutput();
        const unknown = await runVoiceCli(["model", "use", "custom-0123456789abcdef", "--language", "zz"], h.deps);
        expect(unknown).toBe(1);
        expect(h.err).toContain("unknown language zz");
        expect(JSON.stringify(h.rawConfig())).toBe(before);
      },
    );
  });

  test("model use rejects installed but not-ready models", async () => {
    const models = {
      models: [
        {
          id: "parakeet_unified_en",
          name: "Parakeet Unified English",
          languages: ["en"],
          installed: true,
          ready: false,
        },
      ],
      selected: { model: "old", language: "en" },
    };
    await withHarness(
      { models, voiceConfigRaw: { version: 1, transcription: { model: "old", language: "en" } } },
      async (h) => {
        const code = await runVoiceCli(["model", "use", "parakeet_unified_en"], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("not installed or ready");
        expect((h.rawConfig().transcription as Record<string, unknown>).model).toBe("old");
      },
    );
  });

  test("model switch/install resolve language before prepare and reject unsupported explicit languages", async () => {
    await withHarness(
      { voiceConfigRaw: { version: 1, transcription: { model: "other", language: "de" } } },
      async (h) => {
        const code = await runVoiceCli(["model", "switch", "parakeet_unified_en"], h.deps);
        expect(code).toBe(0);
        expect(h.prepareCalls).toEqual([{ id: "parakeet_unified_en", language: "en" }]);
        expect((h.rawConfig().transcription as Record<string, unknown>).language).toBe("en");
      },
    );
    await withHarness(
      { voiceConfigRaw: { version: 1, transcription: { model: "other", language: "de" } } },
      async (h) => {
        const before = JSON.stringify(h.rawConfig());
        const code = await runVoiceCli(
          ["model", "switch", "parakeet_unified_en", "--language", "de"],
          h.deps,
        );
        expect(code).toBe(1);
        expect(h.err).toContain("does not support language de");
        expect(h.prepareCalls).toEqual([]);
        expect(JSON.stringify(h.rawConfig())).toBe(before);
      },
    );
    await withHarness(
      {
        models: {
          models: [
            {
              id: "custom-0123456789abcdef",
              name: "Custom",
              languages: ["es", "fr"],
              installed: false,
              ready: false,
            },
          ],
          selected: { model: "old", language: "de" },
        },
        voiceConfigRaw: { version: 1, transcription: { model: "old", language: "de" } },
      },
      async (h) => {
        const code = await runVoiceCli(["model", "install", "custom-0123456789abcdef"], h.deps);
        expect(code).toBe(0);
        expect(h.prepareCalls).toEqual([{ id: "custom-0123456789abcdef", language: "es" }]);
        const saved = h.rawConfig().transcription as Record<string, unknown>;
        expect(saved.model).toBe("custom-0123456789abcdef");
        expect(saved.language).toBe("es");
      },
    );
  });

  test("model remove refuses the selected model and deletes others", async () => {
    await withHarness(
      { voiceConfigRaw: { version: 1, transcription: { model: "parakeet_unified_en", language: "en" } } },
      async (h) => {
        const code = await runVoiceCli(["model", "remove", "parakeet_unified_en"], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("selected");
        expect(h.requests.filter((r) => r.method === "DELETE")).toEqual([]);
      },
    );
    await withHarness(
      { voiceConfigRaw: { version: 1, transcription: { model: "other_model", language: "en" } } },
      async (h) => {
        const code = await runVoiceCli(["model", "remove", "parakeet_unified_en"], h.deps);
        expect(code).toBe(0);
        expect(h.requests[0]).toEqual({ method: "DELETE", path: "/models/parakeet_unified_en", body: undefined });
        expect(h.out).toContain("parakeet_unified_en");
      },
    );
  });

  test("model import, rename, repair and cancel call the expected endpoints", async () => {
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["model", "import", "/tmp/foo.gguf", "--name", "Foo Model"], h.deps);
      expect(code).toBe(0);
      expect(h.requests).toEqual([
        { method: "POST", path: "/models/import", body: { path: "/tmp/foo.gguf", name: "Foo Model" } },
      ]);
      expect(h.out).toContain("imported_model");
    });
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["model", "rename", "foo", "New Name"], h.deps);
      expect(code).toBe(0);
      expect(h.requests).toEqual([
        { method: "POST", path: "/models/foo/rename", body: { name: "New Name" } },
      ]);
      expect(h.out).toContain("New Name");
    });
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["model", "repair", "foo"], h.deps);
      expect(code).toBe(0);
      expect(h.requests).toEqual([{ method: "POST", path: "/models/foo/repair", body: undefined }]);
      expect(h.out).toContain("foo");
    });
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["model", "cancel"], h.deps);
      expect(code).toBe(0);
      expect(h.requests).toEqual([{ method: "POST", path: "/models/cancel", body: undefined }]);
      expect(h.out).toContain("cancel");
    });
  });

  test("model devices and status use /models/devices", async () => {
    const devicesResponse = {
      current: "USB Mic",
      device: "default",
      selected: { model: "parakeet_unified_en", language: "en" },
      devices: [{ id: "default", name: "USB Mic", current: true }],
    };
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["model", "devices", "--json"], h.deps);
      expect(code).toBe(0);
      expect(h.requests[0].method).toBe("GET");
      expect(h.requests[0].path).toBe("/models/devices");
      expect(JSON.parse(h.out)).toEqual(devicesResponse);
    });
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["model", "status"], h.deps);
      expect(code).toBe(0);
      expect(h.requests[0]).toEqual({ method: "GET", path: "/models/devices", body: undefined });
      expect(h.out).toContain("USB Mic");
    });
  });

  test("reports usage for invalid model commands", async () => {
    await withHarness({}, async (h) => {
      expect(await runVoiceCli(["model"], h.deps)).toBe(2);
      expect(await runVoiceCli(["model", "use"], h.deps)).toBe(2);
      expect(await runVoiceCli(["model", "rename", "only-id"], h.deps)).toBe(2);
      expect(await runVoiceCli(["model", "bogus"], h.deps)).toBe(2);
    });
  });
});

describe("voice vocabulary", () => {
  test("add/list/remove edit dive-voice.json case-insensitively", async () => {
    await withHarness({}, async (h) => {
      let code = await runVoiceCli(
        ["vocabulary", "add", "GitHub", "--sounds-like", "git hub,get hub"],
        h.deps,
      );
      expect(code).toBe(0);
      expect(h.out).toContain("GitHub");
      expect(h.rawConfig().vocabulary).toEqual([
        { term: "GitHub", sounds_like: ["git hub", "get hub"] },
      ]);

      code = await runVoiceCli(["vocabulary", "add", "postgres"], h.deps);
      expect(code).toBe(0);
      expect(h.rawConfig().vocabulary).toEqual([
        { term: "GitHub", sounds_like: ["git hub", "get hub"] },
        "postgres",
      ]);

      code = await runVoiceCli(["vocabulary", "list"], h.deps);
      expect(code).toBe(0);
      expect(h.out).toContain("GitHub");
      expect(h.out).toContain("git hub");
      expect(h.out).toContain("postgres");

      h.resetOutput();
      code = await runVoiceCli(["vocabulary", "list", "--json"], h.deps);
      expect(code).toBe(0);
      expect(JSON.parse(h.out)).toEqual([
        { term: "GitHub", sounds_like: ["git hub", "get hub"] },
        "postgres",
      ]);

      code = await runVoiceCli(["vocabulary", "remove", "GITHUB"], h.deps);
      expect(code).toBe(0);
      expect(h.out).toContain("removed");
      expect(h.rawConfig().vocabulary).toEqual(["postgres"]);
    });
  });

  test("validates input and reports missing terms", async () => {
    await withHarness({}, async (h) => {
      expect(await runVoiceCli(["vocabulary", "add"], h.deps)).toBe(2);
      expect(await runVoiceCli(["vocabulary", "remove", "absent"], h.deps)).toBe(1);
      expect(h.err).toContain("not found");
      expect(await runVoiceCli(["vocabulary", "add", "a".repeat(65)], h.deps)).toBe(1);
      expect(await runVoiceCli(["vocabulary", "bogus"], h.deps)).toBe(2);
    });
  });
});

describe("voice history", () => {
  test("searches with limit and prints entries or JSON", async () => {
    const timestamp = 1700000000000;
    const history = {
      entries: [{ id: 1, kind: "dictation", final_text: "hello there", timestamp_ms: timestamp }],
    };
    await withHarness({ history }, async (h) => {
      const code = await runVoiceCli(["history", "search", "hello", "world", "--limit", "5", "--json"], h.deps);
      expect(code).toBe(0);
      expect(h.requests[0].method).toBe("GET");
      const url = new URL("http://localhost" + h.requests[0].path);
      expect(url.pathname).toBe("/history");
      expect(url.searchParams.get("search")).toBe("hello world");
      expect(url.searchParams.get("limit")).toBe("5");
      expect(JSON.parse(h.out)).toEqual(history);
    });
    await withHarness({ history }, async (h) => {
      const code = await runVoiceCli(["history"], h.deps);
      expect(code).toBe(0);
      expect(h.requests[0].path).toBe("/history");
      expect(h.out).toContain(new Date(timestamp).toISOString());
      expect(h.out).toContain("hello there");
      expect(h.out).toContain("dictation");
    });
  });

  test("clear requires --yes and deletes history with it", async () => {
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["history", "clear"], h.deps);
      expect(code).toBe(2);
      expect(h.err).toContain("--yes");
      expect(h.requests).toEqual([]);
    });
    await withHarness({ clearResult: { deleted: 3 } }, async (h) => {
      const code = await runVoiceCli(["history", "clear", "--yes"], h.deps);
      expect(code).toBe(0);
      expect(h.requests).toEqual([{ method: "DELETE", path: "/history", body: undefined }]);
      expect(h.out).toContain("cleared");
      expect(h.out).toContain("3");
    });
  });

  test("rejects invalid history usage", async () => {
    await withHarness({}, async (h) => {
      expect(await runVoiceCli(["history", "--limit", "0"], h.deps)).toBe(2);
      expect(await runVoiceCli(["history", "search"], h.deps)).toBe(2);
      expect(await runVoiceCli(["history", "oops"], h.deps)).toBe(2);
    });
  });
});

describe("voice settings", () => {
  test("list prints human and JSON views", async () => {
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["settings", "list"], h.deps);
      expect(code).toBe(0);
      expect(h.out).toContain("transcription.model = parakeet_unified_en");
      expect(h.out).toContain("labs.filler_words = false");
    });
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["settings", "list", "--json"], h.deps);
      expect(code).toBe(0);
      const parsed = JSON.parse(h.out);
      expect(parsed["transcription.model"]).toBe("parakeet_unified_en");
      expect(parsed["labs.filler_words"]).toBe(false);
      expect(parsed["audio.microphone"]).toBeNull();
    });
  });

  test("get handles leaf keys and prefixes", async () => {
    await withHarness({}, async (h) => {
      let code = await runVoiceCli(["settings", "get", "transcription.model"], h.deps);
      expect(code).toBe(0);
      expect(h.out).toBe("parakeet_unified_en\n");

      h.resetOutput();
      code = await runVoiceCli(["settings", "get", "transcription", "--json"], h.deps);
      expect(code).toBe(0);
      expect(JSON.parse(h.out)).toEqual({ model: "parakeet_unified_en", language: "en" });

      h.resetOutput();
      code = await runVoiceCli(["settings", "get", "labs.filler_words"], h.deps);
      expect(code).toBe(0);
      expect(h.out).toBe("false\n");

      h.resetOutput();
      code = await runVoiceCli(["settings", "get", "does.not.exist"], h.deps);
      expect(code).toBe(1);
      expect(h.err).toContain("Unknown setting");
    });
  });

  test("set parses JSON values and validates before writing", async () => {
    await withHarness({}, async (h) => {
      let code = await runVoiceCli(["settings", "set", "transcription.language", "es"], h.deps);
      expect(code).toBe(0);
      expect(h.out).toContain("es");
      expect((h.rawConfig().transcription as Record<string, unknown>).language).toBe("es");

      code = await runVoiceCli(["settings", "set", "clean_up_what_i_say", "false"], h.deps);
      expect(code).toBe(0);
      expect(h.rawConfig().clean_up_what_i_say).toBe(false);

      code = await runVoiceCli(["settings", "set", "labs.filler_words", "true"], h.deps);
      expect(code).toBe(0);
      expect((h.rawConfig().labs as Record<string, unknown>).filler_words).toBe(true);

      code = await runVoiceCli(["settings", "set", "audio.microphone", "null"], h.deps);
      expect(code).toBe(0);
      expect((h.rawConfig().audio as Record<string, unknown>).microphone).toBeNull();

      code = await runVoiceCli(
        ["settings", "set", "dictation_processing.default_mode", '{"name":"Code","applications":["kitty"]}'],
        h.deps,
      );
      expect(code).toBe(0);
      const dp = h.rawConfig().dictation_processing as Record<string, Record<string, unknown>>;
      expect(dp.default_mode).toEqual({ name: "Code", applications: ["kitty"] });

      const before = JSON.stringify(h.rawConfig());
      code = await runVoiceCli(["settings", "set", "transcription_device", "quantum"], h.deps);
      expect(code).toBe(1);
      expect(h.err).toContain("transcription_device");
      expect(JSON.stringify(h.rawConfig())).toBe(before);
      code = await runVoiceCli(["settings", "set", "transcription.model", "parakeet_typo"], h.deps);
      expect(code).toBe(1);
      expect(h.err).toContain("known model id");
      expect(JSON.stringify(h.rawConfig())).toBe(before);
    });
  });

  test("apply reads JSON files or stdin all-or-nothing", async () => {
    await withHarness({}, async (h) => {
      const patchPath = join(h.dir, "patch.json");
      writeFileSync(
        patchPath,
        JSON.stringify({
          transcription: { model: "whisper_large_v3_turbo" },
          labs: { filler_words: true },
          audio: { microphone: "USB" },
        }),
      );
      const code = await runVoiceCli(["settings", "apply", patchPath], h.deps);
      expect(code).toBe(0);
      expect(h.out).toContain("applied 3");
      const saved = h.rawConfig();
      expect((saved.transcription as Record<string, unknown>).model).toBe("whisper_large_v3_turbo");
      expect((saved.labs as Record<string, unknown>).filler_words).toBe(true);
      expect((saved.audio as Record<string, unknown>).microphone).toBe("USB");
    });
    await withHarness(
      { voiceConfigRaw: { version: 1, extra: "keep", transcription: { model: "old", language: "en" } } },
      async (h) => {
        const patchPath = join(h.dir, "bad-patch.json");
        writeFileSync(
          patchPath,
          JSON.stringify({ "transcription.language": "es", "transcription_device": "nope" }),
        );
        const before = JSON.stringify(h.rawConfig());
        const code = await runVoiceCli(["settings", "apply", patchPath], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("transcription_device");
        expect(JSON.stringify(h.rawConfig())).toBe(before);
        expect(h.out).not.toContain("applied");
      },
    );
    await withHarness(
      { readStdin: async () => '{"clean_up_what_i_say":false}' },
      async (h) => {
        const code = await runVoiceCli(["settings", "apply", "-"], h.deps);
        expect(code).toBe(0);
        expect(h.rawConfig().clean_up_what_i_say).toBe(false);
      },
    );
  });

  test("rejects invalid settings usage and malformed apply files", async () => {
    await withHarness({}, async (h) => {
      expect(await runVoiceCli(["settings", "set", "transcription.model"], h.deps)).toBe(2);
      expect(await runVoiceCli(["settings", "bogus"], h.deps)).toBe(2);
      const bad = join(h.dir, "broken.json");
      writeFileSync(bad, "{not json");
      expect(await runVoiceCli(["settings", "apply", bad], h.deps)).toBe(1);
      expect(await runVoiceCli(["settings", "apply", join(h.dir, "missing.json")], h.deps)).toBe(1);
    });
  });
});

describe("voice commands", () => {
  test("init, check and trust post to the commands API", async () => {
    for (const sub of ["init", "check", "trust"]) {
      await withHarness({}, async (h) => {
        const code = await runVoiceCli(["commands", sub], h.deps);
        expect(code).toBe(0);
        const expectedBody = sub === "init" ? { paths: [join(h.dir, "dive")] } : {};
        expect(h.requests).toEqual([{ method: "POST", path: "/commands/" + sub, body: expectedBody }]);
        expect(h.out).toContain("commands " + sub);
        expect(h.out).toContain("ok");
      });
    }
    await withHarness({}, async (h) => {
      expect(await runVoiceCli(["commands", "bogus"], h.deps)).toBe(2);
    });
  });

  test("commands check human output shows loaded, error, trust and pending permissions", async () => {
    await withHarness(
      {
        request: async () => ({
          loaded: false,
          error: "config invalid",
          transformations: [],
          pendingPermissions: ["fetch localhost", "run ffmpeg"],
          trusted: false,
        }),
      },
      async (h) => {
        const code = await runVoiceCli(["commands", "check"], h.deps);
        expect(code).toBe(0);
        expect(h.out).toContain("loaded=false");
        expect(h.out).toContain("error=config invalid");
        expect(h.out).toContain("trusted=false");
        expect(h.out).toContain("pendingPermissions=fetch localhost, run ffmpeg");
      },
    );
    await withHarness(
      {
        request: async () => ({
          loaded: true,
          transformations: [],
          pendingPermissions: [],
          trusted: true,
        }),
      },
      async (h) => {
        const code = await runVoiceCli(["commands", "check"], h.deps);
        expect(code).toBe(0);
        expect(h.out).toContain("loaded=true");
        expect(h.out).toContain("trusted=true");
        expect(h.out).toContain("pendingPermissions=none");
      },
    );
  });

  test("reports a failed command check response", async () => {
    await withHarness(
      { request: async () => ({ ok: false, error: "config invalid" }) },
      async (h) => {
        const code = await runVoiceCli(["commands", "check"], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("config invalid");
      },
    );
  });
});

describe("voice migrate-hex", () => {
  test("calls the migration dependency and prints a summary", async () => {
    const result = {
      modelsCopied: ["a"],
      modelsReused: ["b", "c"],
      settingsMigrated: ["transcription.model"],
      settingsSkipped: ["labs.foo"],
      historyImported: 2,
      historySkipped: 1,
      transformsCopied: ["hex.config.ts"],
      backups: ["dive-voice.json.bak.1"],
      warnings: ["bad history skipped"],
    };
    await withHarness({ migrateResult: result }, async (h) => {
      const code = await runVoiceCli(["migrate-hex"], h.deps);
      expect(code).toBe(0);
      expect(h.migrateCalls).toBe(1);
      expect(h.migrateArguments).toHaveLength(1);
      const migrateOptions = h.migrateArguments[0] as {
        paths?: { transformsDir?: string };
        env?: unknown;
        stdout?: unknown;
      };
      expect(migrateOptions.paths?.transformsDir).toBe(join(h.dir, "dive"));
      expect(migrateOptions.env).toBeDefined();
      expect(typeof migrateOptions.stdout).toBe("function");
      expect(h.out).toContain("models");
      expect(h.out).toContain("copied=1");
      expect(h.out).toContain("reused=2");
      expect(h.out).toContain("settings");
      expect(h.out).toContain("migrated=1");
      expect(h.out).toContain("skipped=1");
      expect(h.out).toContain("history");
      expect(h.out).toContain("imported=2");
      expect(h.out).toContain("transforms");
      expect(h.out).toContain("copied=1");
      expect(h.out).toContain("backups");
      expect(h.out).toContain("warning: bad history skipped");
    });
    await withHarness({ migrateResult: result }, async (h) => {
      const code = await runVoiceCli(["migrate-hex", "--json"], h.deps);
      expect(code).toBe(0);
      expect(JSON.parse(h.out)).toEqual(result);
    });
  });
});

describe("voice service", () => {
  test("ensure, restart and stop delegate to systemctl --user", async () => {
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["service", "ensure"], h.deps);
      expect(code).toBe(0);
      expect(h.runCalls[0].cmd).toBe("systemctl");
      expect(h.runCalls[0].args).toEqual(["--user", "start", "omarchy-dive-voice.service"]);
      expect(h.out).toContain("service");
    });
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["service", "restart"], h.deps);
      expect(code).toBe(0);
      expect(h.runCalls[0].args).toEqual(["--user", "restart", "omarchy-dive-voice.service"]);
    });
    await withHarness({}, async (h) => {
      const code = await runVoiceCli(["service", "stop"], h.deps);
      expect(code).toBe(0);
      expect(h.runCalls[0].args).toEqual(["--user", "stop", "omarchy-dive-voice.service"]);
    });
  });

  test("propagates systemctl failure exit code and reports stderr", async () => {
    const run: RunCommand = async () => ({ code: 3, stdout: "", stderr: "no unit", timedOut: false });
    await withHarness({ run }, async (h) => {
      const code = await runVoiceCli(["service", "restart"], h.deps);
      expect(code).toBe(3);
      expect(h.err).toContain("no unit");
    });
    await withHarness({}, async (h) => {
      expect(await runVoiceCli(["service", "bogus"], h.deps)).toBe(2);
      expect(await runVoiceCli(["service"], h.deps)).toBe(2);
    });
  });
});

describe("voice CLI usage and errors", () => {
  test("help exits 0 and unknown or missing commands exit 2", async () => {
    await withHarness({}, async (h) => {
      expect(await runVoiceCli(["help"], h.deps)).toBe(0);
      expect(h.out).toContain("Usage: omarchy-dive voice");
      expect(await runVoiceCli([], h.deps)).toBe(2);
      expect(await runVoiceCli(["bogus"], h.deps)).toBe(2);
      expect(h.err).toContain("Usage: omarchy-dive voice");
    });
  });

  test("maps client request errors to exit 1 with a message", async () => {
    await withHarness(
      {
        request: async () => {
          throw new Error("voice service unreachable");
        },
      },
      async (h) => {
        const code = await runVoiceCli(["history"], h.deps);
        expect(code).toBe(1);
        expect(h.err).toContain("voice service unreachable");
      },
    );
  });
});

describe("voice paths", () => {
  test("resolveVoicePaths honors base directory overrides consistently", () => {
    const paths = resolveVoicePaths(
      {
        HOME: "/home/u",
        XDG_CONFIG_HOME: "/cfg",
        XDG_RUNTIME_DIR: "/run",
        XDG_DATA_HOME: "/data",
        OMARCHY_DIVE_VOICE_CONFIG: "/custom/voice.json",
        OMARCHY_DIVE_VOICE_DISCOVERY: "/custom/voice-discovery.json",
      },
      { configDir: "/base/cfg", runtimeDir: "/base/run" },
    );
    expect(paths.configDir).toBe("/base/cfg");
    expect(paths.configPath).toBe(join("/base/cfg", "dive.json"));
    expect(paths.voiceConfigPath).toBe("/custom/voice.json");
    expect(paths.runtimeDir).toBe("/base/run");
    expect(paths.statePath).toBe(join("/base/run", "state.json"));
    expect(paths.controlSocket).toBe(join("/base/run", "control.sock"));
    expect(paths.voiceDiscovery).toBe("/custom/voice-discovery.json");
    expect(paths.transformsDir).toBe(join("/base/cfg", "dive"));
  });
});
