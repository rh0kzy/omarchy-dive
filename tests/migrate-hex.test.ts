import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateHex } from "../scripts/migrate-hex";
import type { VoiceCatalogEntry } from "../src/voice-catalog";
import { CLEANUP_V3_ARTIFACT, VOICE_CATALOG } from "../src/voice-catalog";

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

function sha256(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

interface Fixture {
  root: string;
  env: NodeJS.ProcessEnv;
  hexData: string;
  hexConfig: string;
  hexModels: string;
  diveConfigDir: string;
  voiceConfigPath: string;
  diveDataDir: string;
  diveModels: string;
  historyPath: string;
  transformsDir: string;
}

function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "omarchy-dive-migrate-"));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    XDG_DATA_HOME: join(root, "data"),
    XDG_CONFIG_HOME: join(root, "config"),
  };
  const hexData = join(root, "data", "hex");
  const hexConfig = join(root, "config", "hex");
  const hexModels = join(hexData, "models");
  const diveConfigDir = join(root, "config", "omarchy");
  const diveDataDir = join(root, "data", "omarchy-dive");
  return {
    root,
    env,
    hexData,
    hexConfig,
    hexModels,
    diveConfigDir,
    voiceConfigPath: join(diveConfigDir, "dive-voice.json"),
    diveDataDir,
    diveModels: join(diveDataDir, "models"),
    historyPath: join(diveDataDir, "history.json"),
    transformsDir: join(diveConfigDir, "dive"),
  };
}

function write(path: string, data: string | Buffer, mode = 0o644): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, data, { mode });
  chmodSync(path, mode);
}

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

function makeCatalog(): {
  catalog: VoiceCatalogEntry[];
  modelA: Buffer;
  modelB: Buffer;
  modelBad: Buffer;
  modelPartial: Buffer;
} {
  const modelA = Buffer.from("fake parakeet model bytes");
  const modelB = Buffer.from("fake kb whisper model bytes");
  const modelBad = Buffer.from("corrupted model bytes");
  const modelPartial = Buffer.from("partial download");
  const catalog: VoiceCatalogEntry[] = [
    {
      id: "parakeet_unified_en",
      name: "Parakeet Unified English",
      filename: "model-a.gguf",
      bytes: modelA.length,
      sha256: sha256(modelA),
    },
    {
      id: "kb_whisper_medium",
      name: "KB-Whisper Medium",
      filename: "ggml-model-q5_0.bin",
      storedAs: "kb-whisper-medium-q5_0.bin",
      bytes: modelB.length,
      sha256: sha256(modelB),
    },
    {
      id: "parakeet_bad",
      name: "Broken Model",
      filename: "model-bad.gguf",
      bytes: modelBad.length,
      sha256: sha256(Buffer.from("something else entirely")),
    },
    {
      id: "parakeet_partial",
      name: "Partial Model",
      filename: "model-partial.gguf",
      bytes: modelPartial.length,
      sha256: sha256(modelPartial),
    },
  ];
  return { catalog, modelA, modelB, modelBad, modelPartial };
}

function setupCleanup(hexModels: string, overrides?: { pin?: string; skipFile?: string }): void {
  const dir = join(hexModels, CLEANUP_V3_ARTIFACT.root);
  mkdirSync(dir, { recursive: true });
  write(join(dir, ".pin"), overrides?.pin ?? CLEANUP_V3_ARTIFACT.sha256);
  const files: Record<string, string> = {
    "runtime.json": "{\"schema\":3}",
    "tokenizer.json": "{}",
    "cleanup_tagger_v3.int8.onnx": "fake onnx model",
    "LICENSE": "Apache-2.0",
  };
  for (const [name, data] of Object.entries(files)) {
    if (name === overrides?.skipFile) continue;
    write(join(dir, name), data);
  }
}

function hexSettings(): Record<string, unknown> {
  return {
    transcription: { model: "parakeet_v3", language: "fr" },
    transcription_device: "gpu",
    clean_up_what_i_say: false,
    vocabulary: ["OpenCode", { term: "Aymen", sounds_like: ["Ayman"] }],
    vocabulary_boost: "strong",
    dictation_processing: {
      default_mode: {
        name: "Global",
        applications: [],
        replacements: [{ from: "teh", to: "the" }],
        transformations: ["lowercase"],
        post_processing: { enabled: false, prompt: "clean it", deadline_seconds: 30 },
      },
      modes: [
        {
          name: "Terminal",
          applications: ["kitty"],
          replacements: [],
          transformations: ["spongebob-case"],
          post_processing: { enabled: true, prompt: "rewrite", deadline_seconds: 10 },
        },
      ],
    },
    history_retention: "month",
    microphone: "USB Mic",
    avoid_bluetooth_microphone: false,
    release_microphone_while_idle: true,
    labs: {
      spoken_formatting: true,
      filler_words: true,
      dictation_style: true,
      dictation_style_choice: "casual",
      stop_phrase: true,
      stop_phrase_text: "finish dictation",
      unload_idle: true,
      unload_idle_minutes: 30,
      keep_microphone_open: true,
      keep_microphone_open_seconds: 60,
      voice_prompt: true,
      voice_prompt_phrase: "rewrite this please",
      parakeet_ultra: true,
      vocabulary_spellings: true,
      sound_alike_vocabulary: true,
      skip_short_rewrites: false,
      unsupported_lab: true,
      screenshots: true,
    },
    sound_effects: true,
    dictation_hotkey: { key: "F9" },
  };
}

function hexHistory(): Record<string, unknown> {
  return {
    version: 1,
    next_id: 10,
    entries: [
      {
        cancelled: false,
        id: 3,
        timestamp_ms: 1_700_000_000_100,
        kind: "dictation",
        raw_text: "hello world",
        final_text: "Hello, world.",
        ocr_prompt: "prompt",
        application: "kitty",
        processing: {
          profile: "global",
          latency_ms: 12,
          model: "cleanup-tagger-v3",
          fallback: false,
        },
        audio_ms: 900,
        inference_ms: 120,
        total_ms: 1040,
        recording_bytes: 128,
        model: "Parakeet v3",
        language: "en",
        text_ms: 1_700_000_000_090,
        versions: [
          {
            raw_text: "hello word",
            final_text: "Hello word.",
            timestamp_ms: 1_700_000_000_050,
          },
        ],
      },
      {
        cancelled: true,
        id: 4,
        timestamp_ms: 1_700_000_000_200,
        kind: "raw",
        raw_text: "raw text",
        final_text: "raw text",
        audio_ms: 400,
        inference_ms: 50,
        total_ms: 460,
      },
      {
        id: 5,
        timestamp_ms: 1_700_000_000_300,
        kind: "send",
        raw_text: "send it",
        final_text: "Send it",
        audio_ms: 300,
        inference_ms: 40,
        total_ms: 350,
      },
      {
        id: 6,
        timestamp_ms: 1_700_000_000_400,
        kind: "voice_action",
        raw_text: "action",
        final_text: "action",
        audio_ms: 100,
        inference_ms: 10,
        total_ms: 120,
      },
      {
        id: 7,
        timestamp_ms: 1_700_000_000_500,
        kind: "printed",
        raw_text: "printed",
        final_text: "printed",
        audio_ms: 200,
        inference_ms: 20,
        total_ms: 230,
      },
    ],
  };
}

function setupTransforms(hexConfig: string): void {
  write(
    join(hexConfig, "hex.config.ts"),
    "import { defineHexConfig } from \"@hex/commands\"\nimport { shout } from \"./lib/helpers\"\nexport default defineHexConfig({ transformations: {} })\n",
  );
  write(join(hexConfig, "lib", "helpers.ts"), "export const shout = (text: string): string => text.toUpperCase()\n");
  write(join(hexConfig, "data.json"), "{\"mark\":\"!\"}\n");
  write(join(hexConfig, "personal-commands.json"), "{\"activeGeneration\":1}\n");
  write(join(hexConfig, "transform-trust.json"), "{\"approved\":\"deadbeef\"}\n");
  write(join(hexConfig, "notes", "readme.md"), "helper notes\n");
}

describe("voice catalog", () => {
  test("mirrors 21 GGUF models plus Silero VAD and the cleanup pin", () => {
    expect(VOICE_CATALOG.length).toBe(22);
    const speech = VOICE_CATALOG.filter((entry) => entry.id !== "silero_vad");
    expect(speech.length).toBe(21);
    const ids = new Set(VOICE_CATALOG.map((entry) => entry.id));
    expect(ids.size).toBe(22);
    const localNames = new Set(VOICE_CATALOG.map((entry) => entry.storedAs ?? entry.filename));
    expect(localNames.size).toBe(22);

    const defaultModel = VOICE_CATALOG.find((entry) => entry.id === "parakeet_unified_en");
    expect(defaultModel).toEqual({
      id: "parakeet_unified_en",
      name: "Parakeet Unified English",
      filename: "parakeet-unified-en-0.6b-Q8_0.gguf",
      storedAs: undefined,
      bytes: 731_357_568,
      sha256: "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795",
    });
    const kb = VOICE_CATALOG.find((entry) => entry.id === "kb_whisper_medium");
    expect(kb?.storedAs).toBe("kb-whisper-medium-q5_0.bin");
    expect(kb?.sha256).toBe("7f8762e0ade9e0073674c0d5acae942a0b1ea98add9baa008ee89c94eaba43d0");
    const silero = VOICE_CATALOG.find((entry) => entry.id === "silero_vad");
    expect(silero?.filename).toBe("silero-vad-v6.2-F32.gguf");
    expect(silero?.bytes).toBe(1_241_056);
    expect(silero?.sha256).toBe("0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6");
    expect(CLEANUP_V3_ARTIFACT).toEqual({
      tag: "model-cleanup-tagger-3",
      asset: "HexCleanupTagger-3-onnx.zip",
      bytes: 26_975_342,
      sha256: "e8e468e3e36b45a0c62f6aab136a49ecb0de451e43690f02bffe5303140c42ce",
      root: "cleanup-v3",
      name: "HexCleanupTagger-3-onnx",
      requiredFiles: ["runtime.json", "tokenizer.json", "cleanup_tagger_v3.int8.onnx"],
    });
  });
});

describe("migrateHex", () => {
  test("fresh migration copies verified models and cleanup, settings, history and transforms without touching Hex", async () => {
    const f = makeFixture();
    const { catalog, modelA, modelB, modelBad, modelPartial } = makeCatalog();
    mkdirSync(f.hexModels, { recursive: true });
    write(join(f.hexModels, "model-a.gguf"), modelA);
    write(join(f.hexModels, "kb-whisper-medium-q5_0.bin"), modelB);
    write(join(f.hexModels, "model-bad.gguf"), modelBad);
    write(join(f.hexModels, "model-partial.gguf.partial"), modelPartial);
    setupCleanup(f.hexModels);
    write(join(f.hexData, "settings.json"), JSON.stringify(hexSettings()));
    write(join(f.hexData, "history.json"), JSON.stringify(hexHistory()));
    setupTransforms(f.hexConfig);
    const hexFiles = [
      join(f.hexModels, "model-a.gguf"),
      join(f.hexModels, "kb-whisper-medium-q5_0.bin"),
      join(f.hexModels, CLEANUP_V3_ARTIFACT.root, ".pin"),
      join(f.hexData, "settings.json"),
      join(f.hexData, "history.json"),
      join(f.hexConfig, "hex.config.ts"),
    ];
    const before = new Map(hexFiles.map((path) => {
      const stat = statSync(path, { bigint: true });
      return [path, { content: readFileSync(path), mtimeNs: stat.mtimeNs, mode: stat.mode }];
    }));

    const result = await migrateHex({ env: f.env, now: () => 1_700_000_000_000, catalog });

    expect(result.modelsCopied).toEqual(["parakeet_unified_en", "kb_whisper_medium", "cleanup-v3"]);
    expect(result.modelsReused).toEqual([]);
    expect(result.settingsMigrated).toContain("transcription.model");
    expect(result.settingsMigrated).toContain("transcription.language");
    expect(result.settingsMigrated).toContain("clean_up_what_i_say");
    expect(result.settingsMigrated).toContain("labs.spoken_formatting");
    expect(result.settingsMigrated).not.toContain("labs.unsupported_lab");
    expect(result.settingsSkipped).toContain("sound_effects");
    expect(result.settingsSkipped).toContain("dictation_hotkey");
    expect(result.settingsSkipped).toContain("labs.unsupported_lab");
    expect(result.historyImported).toBe(5);
    expect(result.historySkipped).toBe(0);
    expect(result.transformsCopied).toEqual([
      "data.json",
      "dive.config.ts",
      "lib/helpers.ts",
      "notes/readme.md",
    ]);
    expect(result.backups).toEqual([]);
    expect(result.warnings.some((w) => w.includes("model-bad"))).toBe(true);
    expect(result.warnings.some((w) => w.includes("model-partial"))).toBe(true);

    // Models copied and private; bad and partial files never copied.
    expect(readFileSync(join(f.diveModels, "model-a.gguf"))).toEqual(modelA);
    expect(readFileSync(join(f.diveModels, "kb-whisper-medium-q5_0.bin"))).toEqual(modelB);
    expect(mode(join(f.diveModels, "model-a.gguf"))).toBe(0o600);
    expect(mode(join(f.diveModels, "kb-whisper-medium-q5_0.bin"))).toBe(0o600);
    expect(mode(f.diveModels)).toBe(0o700);
    expect(existsSync(join(f.diveModels, "model-bad.gguf"))).toBe(false);
    expect(existsSync(join(f.diveModels, "model-partial.gguf"))).toBe(false);
    expect(existsSync(join(f.diveModels, "model-partial.gguf.partial"))).toBe(false);

    // Cleanup bundle copied only with matching pin and required files.
    const cleanup = join(f.diveModels, CLEANUP_V3_ARTIFACT.root);
    expect(readFileSync(join(cleanup, ".pin"), "utf8")).toBe(CLEANUP_V3_ARTIFACT.sha256);
    expect(readFileSync(join(cleanup, "cleanup_tagger_v3.int8.onnx"), "utf8")).toBe("fake onnx model");
    expect(existsSync(join(cleanup, "LICENSE"))).toBe(true);
    expect(mode(cleanup)).toBe(0o700);
    expect(mode(join(cleanup, "runtime.json"))).toBe(0o600);

    // Settings mapped into dive-voice.json with 0600.
    expect(mode(f.diveConfigDir)).toBe(0o700);
    expect(mode(f.voiceConfigPath)).toBe(0o600);
    const voice = JSON.parse(readFileSync(f.voiceConfigPath, "utf8")) as Record<string, unknown>;
    expect(voice.version).toBe(1);
    expect(voice.transcription).toEqual({ model: "parakeet_v3", language: "fr" });
    expect(voice.transcription_device).toBe("gpu");
    expect(voice.clean_up_what_i_say).toBe(false);
    expect(voice.vocabulary).toEqual(["OpenCode", { term: "Aymen", sounds_like: ["Ayman"] }]);
    expect(voice.vocabulary_boost).toBe("strong");
    expect(voice.dictation_processing).toEqual(hexSettings().dictation_processing as Record<string, unknown>);
    expect(voice.history_retention).toBe("month");
    expect(voice.audio).toEqual({
      microphone: "USB Mic",
      avoid_bluetooth_microphone: false,
      release_microphone_while_idle: true,
    });
    const labs = voice.labs as Record<string, unknown>;
    expect(labs.spoken_formatting).toBe(true);
    expect(labs.filler_words).toBe(true);
    expect(labs.dictation_style_choice).toBe("casual");
    expect(labs.stop_phrase_text).toBe("finish dictation");
    expect(labs.unload_idle_minutes).toBe(30);
    expect(labs.keep_microphone_open_seconds).toBe(60);
    expect(labs.voice_prompt_phrase).toBe("rewrite this please");
    expect(labs.skip_short_rewrites).toBe(false);
    expect(labs.parakeet_ultra).toBe(true);
    expect(labs.vocabulary_spellings).toBe(true);
    expect(labs.sound_alike_vocabulary).toBe(true);
    expect(labs.unsupported_lab).toBeUndefined();
    expect(labs.screenshots).toBeUndefined();
    expect(voice.sound_effects).toBeUndefined();
    expect(voice.dictation_hotkey).toBeUndefined();

    // History imported preserving every entry field and kind.
    expect(mode(f.diveDataDir)).toBe(0o700);
    expect(mode(f.historyPath)).toBe(0o600);
    const history = JSON.parse(readFileSync(f.historyPath, "utf8")) as {
      version: number;
      next_id: number;
      entries: Array<Record<string, unknown>>;
    };
    expect(history.version).toBe(1);
    expect(history.entries.map((entry) => entry.id)).toEqual([3, 4, 5, 6, 7]);
    expect(history.entries.map((entry) => entry.kind)).toEqual([
      "dictation",
      "raw",
      "send",
      "voice_action",
      "printed",
    ]);
    expect(history.entries[0]).toEqual(hexHistory().entries[0] as Record<string, unknown>);
    expect(history.entries[1].cancelled).toBe(true);
    expect(history.next_id).toBe(10);

    // Transforms copied without trust/status files.
    expect(mode(f.transformsDir)).toBe(0o700);
    expect(mode(join(f.transformsDir, "dive.config.ts"))).toBe(0o600);
    expect(readFileSync(join(f.transformsDir, "dive.config.ts"), "utf8")).toContain("@hex/commands");
    expect(readFileSync(join(f.transformsDir, "lib", "helpers.ts"), "utf8")).toContain("toUpperCase");
    expect(existsSync(join(f.transformsDir, "data.json"))).toBe(true);
    expect(existsSync(join(f.transformsDir, "notes", "readme.md"))).toBe(true);
    expect(existsSync(join(f.transformsDir, "hex.config.ts"))).toBe(false);
    expect(existsSync(join(f.transformsDir, "personal-commands.json"))).toBe(false);
    expect(existsSync(join(f.transformsDir, "transform-trust.json"))).toBe(false);

    // Hex tree completely untouched (content, mtime, mode).
    for (const path of hexFiles) {
      const expected = before.get(path)!;
      const stat = statSync(path, { bigint: true });
      expect(readFileSync(path)).toEqual(expected.content);
      expect(stat.mtimeNs).toBe(expected.mtimeNs);
      expect(stat.mode).toBe(expected.mode);
    }
  });

  test("second run is idempotent with no writes, copies or backups", async () => {
    const f = makeFixture();
    const { catalog, modelA, modelB } = makeCatalog();
    mkdirSync(f.hexModels, { recursive: true });
    write(join(f.hexModels, "model-a.gguf"), modelA);
    write(join(f.hexModels, "kb-whisper-medium-q5_0.bin"), modelB);
    setupCleanup(f.hexModels);
    write(join(f.hexData, "settings.json"), JSON.stringify(hexSettings()));
    write(join(f.hexData, "history.json"), JSON.stringify(hexHistory()));
    setupTransforms(f.hexConfig);

    const first = await migrateHex({ env: f.env, now: () => 1_700_000_000_000, catalog });
    expect(first.modelsCopied.length).toBe(3);

    const tracked = [
      f.voiceConfigPath,
      f.historyPath,
      join(f.diveModels, "model-a.gguf"),
      join(f.diveModels, CLEANUP_V3_ARTIFACT.root, ".pin"),
      join(f.transformsDir, "dive.config.ts"),
      join(f.transformsDir, "lib", "helpers.ts"),
    ];
    const snapshot = new Map(tracked.map((path) => {
      const stat = statSync(path, { bigint: true });
      return [path, { mtimeNs: stat.mtimeNs, content: readFileSync(path) }];
    }));
    const listing = (dir: string): string[] => {
      if (!existsSync(dir)) return [];
      const out: string[] = [];
      for (const name of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, name.name);
        out.push(full);
        if (name.isDirectory()) out.push(...listing(full));
      }
      return out.sort();
    };
    const beforeListing = [
      ...listing(f.diveDataDir),
      ...listing(f.transformsDir),
      ...listing(f.diveConfigDir),
    ];

    const second = await migrateHex({ env: f.env, now: () => 1_700_000_000_500, catalog });
    expect(second.modelsCopied).toEqual([]);
    expect(second.modelsReused).toEqual(["parakeet_unified_en", "kb_whisper_medium", "cleanup-v3"]);
    expect(second.settingsMigrated).toEqual([]);
    expect(second.settingsSkipped).toContain("sound_effects");
    expect(second.historyImported).toBe(0);
    expect(second.historySkipped).toBe(5);
    expect(second.transformsCopied).toEqual([]);
    expect(second.backups).toEqual([]);
    expect(second.warnings.some((w) => w.toLowerCase().includes("transform"))).toBe(true);

    for (const path of tracked) {
      const expected = snapshot.get(path)!;
      const stat = statSync(path, { bigint: true });
      expect(stat.mtimeNs).toBe(expected.mtimeNs);
      expect(readFileSync(path)).toEqual(expected.content);
    }
    const afterListing = [
      ...listing(f.diveDataDir),
      ...listing(f.transformsDir),
      ...listing(f.diveConfigDir),
    ];
    expect(afterListing).toEqual(beforeListing);
  });

  test("migration writes engine-compatible verification receipts and reuses them on rerun", async () => {
    const f = makeFixture();
    const { catalog, modelA, modelB } = makeCatalog();
    mkdirSync(f.hexModels, { recursive: true });
    write(join(f.hexModels, "model-a.gguf"), modelA);
    write(join(f.hexModels, "kb-whisper-medium-q5_0.bin"), modelB);
    const result = await migrateHex({ env: f.env, catalog });
    expect(result.modelsCopied).toContain("parakeet_unified_en");
    expect(result.modelsCopied).toContain("kb_whisper_medium");

    const checks: Array<{ file: string; receipt: string; bytes: number; sha256: string }> = [
      {
        file: join(f.diveModels, "model-a.gguf"),
        receipt: join(f.diveModels, "model-a.gguf.verified.json"),
        bytes: modelA.length,
        sha256: sha256(modelA),
      },
      {
        file: join(f.diveModels, "kb-whisper-medium-q5_0.bin"),
        receipt: join(f.diveModels, "kb-whisper-medium-q5_0.gguf.verified.json"),
        bytes: modelB.length,
        sha256: sha256(modelB),
      },
    ];
    for (const check of checks) {
      expect(existsSync(check.receipt)).toBe(true);
      expect(mode(check.receipt)).toBe(0o600);
      const raw = readFileSync(check.receipt, "utf8");
      const parsed = JSON.parse(raw) as { bytes?: number; sha256?: string; modified_ns?: number };
      const stat = statSync(check.file, { bigint: true });
      expect(parsed.bytes).toBe(check.bytes);
      expect(parsed.sha256).toBe(check.sha256);
      expect(raw).toContain('"modified_ns":' + stat.mtimeNs.toString());
      expect(parsed.modified_ns).toBe(Number(stat.mtimeNs));
      expect(statSync(check.receipt, { bigint: true }).mtimeNs).toBeGreaterThan(0n);
    }

    const receiptPath = checks[0].receipt;
    const receiptSnapshot = statSync(receiptPath, { bigint: true });
    const rerun = await migrateHex({ env: f.env, catalog });
    expect(rerun.modelsCopied).toEqual([]);
    expect(rerun.modelsReused).toContain("parakeet_unified_en");
    expect(statSync(receiptPath, { bigint: true }).mtimeNs).toBe(receiptSnapshot.mtimeNs);

    // A valid own copy without a receipt gets one written when reused.
    rmSync(receiptPath);
    const repaired = await migrateHex({ env: f.env, catalog });
    expect(repaired.modelsReused).toContain("parakeet_unified_en");
    expect(existsSync(receiptPath)).toBe(true);
  });

  test(".bin model partial downloads warn for the engine's .gguf.partial name", async () => {
    const f = makeFixture();
    const { catalog, modelB } = makeCatalog();
    const kb = catalog.find((entry) => entry.id === "kb_whisper_medium")!;
    mkdirSync(f.hexModels, { recursive: true });
    write(join(f.hexModels, "kb-whisper-medium-q5_0.gguf.partial"), modelB);
    const result = await migrateHex({ env: f.env, catalog: [kb] });
    expect(result.modelsCopied).toEqual([]);
    expect(
      result.warnings.some((warning) =>
        warning.includes("kb-whisper-medium-q5_0.gguf.partial"),
      ),
    ).toBe(true);
  });

  test("non-ENOENT stat errors in model migration surface a warning", async () => {
    const f = makeFixture();
    const { catalog, modelA } = makeCatalog();
    mkdirSync(f.hexData, { recursive: true });
    write(join(f.hexData, "models"), "not a directory", 0o600);
    const result = await migrateHex({ env: f.env, catalog: [catalog[0]] });
    expect(result.modelsCopied).toEqual([]);
    expect(
      result.warnings.some(
        (warning) => warning.includes("could not inspect") && warning.includes("model-a.gguf"),
      ),
    ).toBe(true);
  });

  test("transforms copy a top-level symlinked config and warn on skipped symlinks", async () => {
    const f = makeFixture();
    const realConfig = join(f.root, "real-hex.config.ts");
    const configText =
      'import { defineHexConfig } from "@hex/commands"\nexport default defineHexConfig({ transformations: {} })\n';
    write(realConfig, configText);
    mkdirSync(join(f.hexConfig, "lib"), { recursive: true });
    write(join(f.hexConfig, "lib", "helpers.ts"), "export const x = 1;\n");
    symlinkSync(realConfig, join(f.hexConfig, "hex.config.ts"));
    symlinkSync(
      join(f.hexConfig, "lib", "helpers.ts"),
      join(f.hexConfig, "lib", "linked.ts"),
    );
    const result = await migrateHex({ env: f.env, catalog: [] });
    expect(result.transformsCopied).toContain("dive.config.ts");
    expect(readFileSync(join(f.transformsDir, "dive.config.ts"), "utf8")).toBe(configText);
    expect(existsSync(join(f.transformsDir, "lib", "helpers.ts"))).toBe(true);
    expect(existsSync(join(f.transformsDir, "lib", "linked.ts"))).toBe(false);
    expect(
      result.warnings.some(
        (warning) => warning.includes("symbolic link") && warning.includes("lib/linked.ts"),
      ),
    ).toBe(true);
  });

  test("cleanup copy failure restores the previous bundle backup", async () => {
    const f = makeFixture();
    setupCleanup(f.hexModels);
    const targetDir = join(f.diveModels, CLEANUP_V3_ARTIFACT.root);
    mkdirSync(targetDir, { recursive: true });
    write(join(targetDir, "marker.txt"), "old cleanup bundle\n", 0o600);
    const locked = join(f.hexModels, CLEANUP_V3_ARTIFACT.root, "locked");
    mkdirSync(locked, { recursive: true });
    write(join(locked, "inside.txt"), "x");
    chmodSync(locked, 0o000);
    try {
      const result = await migrateHex({
        env: f.env,
        now: () => 1_700_000_000_777,
        catalog: [],
      });
      expect(result.modelsCopied).toEqual([]);
      expect(
        result.warnings.some(
          (warning) =>
            warning.includes("restored the previous bundle") &&
            warning.includes("cleanup-v3"),
        ),
      ).toBe(true);
      expect(existsSync(targetDir)).toBe(true);
      expect(readFileSync(join(targetDir, "marker.txt"), "utf8")).toBe("old cleanup bundle\n");
      expect(result.backups).toEqual([]);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  test("settings deep-merge keeps existing Dive keys, backs up before writing and ignores malformed values", async () => {
    const f = makeFixture();
    mkdirSync(f.hexData, { recursive: true });
    write(join(f.hexData, "settings.json"), JSON.stringify(hexSettings()));
    const original = JSON.stringify({
      version: 1,
      customTop: "keep-me",
      transcription: { model: "existing_model", language: "en" },
      clean_up_what_i_say: true,
      labs: { spoken_formatting: false },
      audio: { microphone: "Existing Mic" },
    }) + "\n";
    write(f.voiceConfigPath, original, 0o600);

    const result = await migrateHex({
      env: f.env,
      now: () => 1_700_000_000_123,
      catalog: [],
    });

    expect(result.settingsMigrated).toContain("transcription_device");
    expect(result.settingsMigrated).not.toContain("clean_up_what_i_say");
    expect(result.settingsMigrated).toContain("labs.filler_words");
    expect(result.settingsMigrated).toContain("audio.avoid_bluetooth_microphone");
    expect(result.settingsMigrated).not.toContain("labs.spoken_formatting");
    expect(result.settingsMigrated).not.toContain("audio.microphone");
    expect(result.settingsMigrated).not.toContain("transcription.model");
    expect(result.settingsMigrated).not.toContain("transcription.language");
    const backup = f.voiceConfigPath + ".bak.1700000000123";
    expect(result.backups).toContain(backup);
    expect(existsSync(backup)).toBe(true);
    expect(readFileSync(backup, "utf8")).toBe(original);
    expect(mode(backup)).toBe(0o600);
    expect(mode(f.voiceConfigPath)).toBe(0o600);

    const voice = JSON.parse(readFileSync(f.voiceConfigPath, "utf8")) as Record<string, unknown>;
    expect(voice.customTop).toBe("keep-me");
    expect(voice.transcription).toEqual({ model: "existing_model", language: "en" });
    expect(voice.clean_up_what_i_say).toBe(true);
    expect((voice.labs as Record<string, unknown>).spoken_formatting).toBe(false);
    expect((voice.labs as Record<string, unknown>).filler_words).toBe(true);
    expect((voice.audio as Record<string, unknown>).microphone).toBe("Existing Mic");
    expect((voice.audio as Record<string, unknown>).avoid_bluetooth_microphone).toBe(false);
    expect(voice.transcription_device).toBe("gpu");
  });

  test("missing Hex directories and missing settings file yield an empty result without errors", async () => {
    const f = makeFixture();
    const result = await migrateHex({ env: f.env, catalog: [] });
    expect(result.modelsCopied).toEqual([]);
    expect(result.modelsReused).toEqual([]);
    expect(result.settingsMigrated).toEqual([]);
    expect(result.settingsSkipped).toEqual([]);
    expect(result.historyImported).toBe(0);
    expect(result.historySkipped).toBe(0);
    expect(result.transformsCopied).toEqual([]);
    expect(result.backups).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(existsSync(f.voiceConfigPath)).toBe(false);
    expect(existsSync(f.historyPath)).toBe(false);
    expect(existsSync(f.transformsDir)).toBe(false);

    mkdirSync(f.hexData, { recursive: true });
    const again = await migrateHex({ env: f.env, catalog: [] });
    expect(again.settingsMigrated).toEqual([]);
    expect(again.historyImported).toBe(0);
    expect(existsSync(f.voiceConfigPath)).toBe(false);
  });

  test("malformed or oversized settings and history files warn and are skipped", async () => {
    const f = makeFixture();
    mkdirSync(f.hexData, { recursive: true });
    write(join(f.hexData, "settings.json"), "{not json");
    write(join(f.hexData, "history.json"), "{\"version\":1,\"entries\":\"nope\"}");
    const result = await migrateHex({ env: f.env, now: () => 111, catalog: [] });
    expect(result.settingsMigrated).toEqual([]);
    expect(result.historyImported).toBe(0);
    expect(result.warnings.some((w) => w.toLowerCase().includes("settings"))).toBe(true);
    expect(result.warnings.some((w) => w.toLowerCase().includes("history"))).toBe(true);
    expect(existsSync(f.voiceConfigPath)).toBe(false);
    expect(existsSync(f.historyPath)).toBe(false);

    write(join(f.hexData, "settings.json"), Buffer.alloc(4 * 1024 * 1024 + 1, 0x20));
    write(join(f.hexData, "history.json"), JSON.stringify({ version: 1, next_id: 1, entries: [] }));
    const oversized = await migrateHex({ env: f.env, now: () => 112, catalog: [] });
    expect(oversized.settingsMigrated).toEqual([]);
    expect(oversized.warnings.some((w) => w.toLowerCase().includes("settings") && w.toLowerCase().includes("size"))).toBe(true);
    expect(oversized.historyImported).toBe(0);
    expect(existsSync(f.voiceConfigPath)).toBe(false);
  });

  test("dryRun reports planned work without creating or modifying any files", async () => {
    const f = makeFixture();
    const { catalog, modelA } = makeCatalog();
    mkdirSync(f.hexModels, { recursive: true });
    write(join(f.hexModels, "model-a.gguf"), modelA);
    setupCleanup(f.hexModels);
    write(join(f.hexData, "settings.json"), JSON.stringify(hexSettings()));
    write(join(f.hexData, "history.json"), JSON.stringify(hexHistory()));
    setupTransforms(f.hexConfig);

    const result = await migrateHex({
      env: f.env,
      now: () => 1_700_000_000_000,
      dryRun: true,
      catalog,
    });

    expect(result.modelsCopied).toEqual(["parakeet_unified_en", "cleanup-v3"]);
    expect(result.settingsMigrated.length).toBeGreaterThan(0);
    expect(result.historyImported).toBe(5);
    expect(result.transformsCopied).toContain("dive.config.ts");
    expect(result.backups).toEqual([]);
    expect(existsSync(f.diveModels)).toBe(false);
    expect(existsSync(f.voiceConfigPath)).toBe(false);
    expect(existsSync(f.historyPath)).toBe(false);
    expect(existsSync(f.transformsDir)).toBe(false);
    expect(existsSync(f.diveConfigDir)).toBe(false);
  });

  test("history merge dedupes by time and text, reassigns colliding ids in order and backs up existing history", async () => {
    const f = makeFixture();
    mkdirSync(f.hexData, { recursive: true });
    const existingEntries = [
      {
        id: 1,
        timestamp_ms: 100,
        kind: "dictation",
        raw_text: "hello",
        final_text: "Hello",
        audio_ms: 10,
        inference_ms: 2,
        total_ms: 12,
      },
      {
        id: 4,
        timestamp_ms: 200,
        kind: "raw",
        raw_text: "raw",
        final_text: "raw",
        audio_ms: 10,
        inference_ms: 2,
        total_ms: 12,
      },
    ];
    const existingText = JSON.stringify({ version: 1, next_id: 5, entries: existingEntries });
    mkdirSync(f.diveDataDir, { recursive: true });
    write(f.historyPath, existingText, 0o600);
    write(
      join(f.hexData, "history.json"),
      JSON.stringify({
        version: 1,
        next_id: 3,
        entries: [
          existingEntries[0],
          {
            id: 1,
            timestamp_ms: 300,
            kind: "send",
            raw_text: "collision",
            final_text: "Collision",
            audio_ms: 5,
            inference_ms: 1,
            total_ms: 7,
            model: "Parakeet v3",
          },
          {
            id: 2,
            timestamp_ms: 400,
            kind: "voice_action",
            raw_text: "action",
            final_text: "Action",
            audio_ms: 5,
            inference_ms: 1,
            total_ms: 7,
          },
        ],
      }),
    );

    const result = await migrateHex({ env: f.env, now: () => 1_700_000_000_777, catalog: [] });
    expect(result.historyImported).toBe(2);
    expect(result.historySkipped).toBe(1);
    const backup = f.historyPath + ".bak.1700000000777";
    expect(result.backups).toContain(backup);
    expect(readFileSync(backup, "utf8")).toBe(existingText);
    expect(mode(backup)).toBe(0o600);
    expect(mode(f.historyPath)).toBe(0o600);

    const merged = JSON.parse(readFileSync(f.historyPath, "utf8")) as {
      version: number;
      next_id: number;
      entries: Array<Record<string, unknown>>;
    };
    expect(merged.version).toBe(1);
    expect(merged.entries.map((entry) => entry.id)).toEqual([1, 4, 5, 2]);
    expect(merged.entries.map((entry) => entry.final_text)).toEqual([
      "Hello",
      "raw",
      "Collision",
      "Action",
    ]);
    expect(merged.next_id).toBe(6);

    // Re-running sees the reassigned collision as already imported.
    const rerun = await migrateHex({ env: f.env, now: () => 1_700_000_000_888, catalog: [] });
    expect(rerun.historyImported).toBe(0);
    expect(rerun.historySkipped).toBe(3);
    expect(rerun.backups).toEqual([]);
  });

  test("cleanup bundle is skipped when pin or required files are invalid", async () => {
    const f = makeFixture();
    mkdirSync(f.hexModels, { recursive: true });
    setupCleanup(f.hexModels, { pin: "wrong-pin" });
    const badPin = await migrateHex({ env: f.env, catalog: [] });
    expect(badPin.modelsCopied).toEqual([]);
    expect(existsSync(join(f.diveModels, CLEANUP_V3_ARTIFACT.root))).toBe(false);
    expect(badPin.warnings.some((w) => w.toLowerCase().includes("cleanup"))).toBe(true);

    rmSync(join(f.hexModels, CLEANUP_V3_ARTIFACT.root), { recursive: true, force: true });
    setupCleanup(f.hexModels, { skipFile: "cleanup_tagger_v3.int8.onnx" });
    const missingFile = await migrateHex({ env: f.env, catalog: [] });
    expect(missingFile.modelsCopied).toEqual([]);
    expect(existsSync(join(f.diveModels, CLEANUP_V3_ARTIFACT.root))).toBe(false);
    expect(missingFile.warnings.some((w) => w.toLowerCase().includes("cleanup"))).toBe(true);
  });

  test("existing valid model is reused and an invalid existing model is backed up before replacement", async () => {
    const f = makeFixture();
    const { catalog, modelA } = makeCatalog();
    mkdirSync(f.hexModels, { recursive: true });
    write(join(f.hexModels, "model-a.gguf"), modelA);
    mkdirSync(f.diveModels, { recursive: true });
    write(join(f.diveModels, "model-a.gguf"), "corrupt target", 0o600);

    const result = await migrateHex({ env: f.env, now: () => 1_700_000_000_444, catalog });
    expect(result.modelsCopied).toEqual(["parakeet_unified_en"]);
    expect(readFileSync(join(f.diveModels, "model-a.gguf"))).toEqual(modelA);
    const backup = join(f.diveModels, "model-a.gguf.bak.1700000000444");
    expect(result.backups).toContain(backup);
    expect(readFileSync(backup, "utf8")).toBe("corrupt target");
    expect(mode(backup)).toBe(0o600);

    const rerun = await migrateHex({ env: f.env, now: () => 1_700_000_000_555, catalog });
    expect(rerun.modelsCopied).toEqual([]);
    expect(rerun.modelsReused).toEqual(["parakeet_unified_en"]);
    expect(rerun.backups).toEqual([]);
  });

  test("transforms skip when target has a config and back up overwritten helper files", async () => {
    const f = makeFixture();
    setupTransforms(f.hexConfig);
    mkdirSync(f.transformsDir, { recursive: true });
    write(join(f.transformsDir, "dive.config.ts"), "// existing dive config\n", 0o600);
    write(join(f.transformsDir, "personal-commands.json"), "{\"mine\":true}\n", 0o600);
    const skipped = await migrateHex({ env: f.env, now: () => 100, catalog: [] });
    expect(skipped.transformsCopied).toEqual([]);
    expect(skipped.backups).toEqual([]);
    expect(readFileSync(join(f.transformsDir, "dive.config.ts"), "utf8")).toBe("// existing dive config\n");
    expect(existsSync(join(f.transformsDir, "lib", "helpers.ts"))).toBe(false);
    expect(skipped.warnings.some((w) => w.toLowerCase().includes("transform"))).toBe(true);

    rmSync(f.transformsDir, { recursive: true, force: true });
    mkdirSync(join(f.transformsDir, "lib"), { recursive: true });
    write(join(f.transformsDir, "lib", "helpers.ts"), "// old helper\n", 0o600);
    const overwritten = await migrateHex({ env: f.env, now: () => 1_700_000_000_999, catalog: [] });
    expect(overwritten.transformsCopied).toContain("lib/helpers.ts");
    expect(overwritten.transformsCopied).toContain("dive.config.ts");
    const backup = join(f.transformsDir, "lib", "helpers.ts.bak.1700000000999");
    expect(overwritten.backups).toContain(backup);
    expect(readFileSync(backup, "utf8")).toBe("// old helper\n");
    expect(readFileSync(join(f.transformsDir, "lib", "helpers.ts"), "utf8")).toContain("toUpperCase");
  });
});
