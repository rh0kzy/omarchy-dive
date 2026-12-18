import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  VoiceConfigError,
  addVocabulary,
  applySettingsPatch,
  defaultVoiceConfig,
  getSettingValue,
  loadVoiceConfig,
  removeVocabulary,
  saveVoiceConfig,
  settingsList,
  updateVoiceConfig,
  validateSettingsPatch,
  vocabularyEntries,
} from "../src/voice-config";

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-voice-config-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("voice-config defaults", () => {
  test("defaultVoiceConfig returns a fresh valid shape", () => {
    const first = defaultVoiceConfig();
    expect(first.version).toBe(1);
    expect(first.transcription).toEqual({ model: "parakeet_unified_en", language: "en" });
    expect(first.transcription_device).toBe("auto");
    expect(first.clean_up_what_i_say).toBe(true);
    expect(first.vocabulary).toEqual([]);
    expect(first.vocabulary_boost).toBe("normal");
    expect(first.history_retention).toBe("week");
    expect(first.dictation_processing.default_mode.name).toBe("Global");
    expect(first.dictation_processing.modes).toEqual([]);
    expect(typeof first.labs).toBe("object");
    expect(typeof first.audio).toBe("object");
    expect(first.audio.microphone).toBeNull();
    expect(first.audio.avoid_bluetooth_microphone).toBe(true);
    expect(first.audio.release_microphone_while_idle).toBe(false);
    first.vocabulary.push("Mutated");
    first.labs.filler_words = true;
    first.transcription.model = "changed";
    const second = defaultVoiceConfig();
    expect(second.vocabulary).toEqual([]);
    expect(second.labs.filler_words).toBe(false);
    expect(second.transcription.model).toBe("parakeet_unified_en");
  });

  test("loadVoiceConfig returns defaults for a missing file and validates existing files", () => {
    withTempDir((dir) => {
      const path = join(dir, "nested", "dive-voice.json");
      expect(loadVoiceConfig(path)).toEqual(defaultVoiceConfig());
      mkdirSync(join(dir, "nested"), { recursive: true });
      writeFileSync(path, "{not json");
      expect(() => loadVoiceConfig(path)).toThrow(VoiceConfigError);
      writeFileSync(path, JSON.stringify({ transcription_device: "tpu" }));
      expect(() => loadVoiceConfig(path)).toThrow(VoiceConfigError);
    });
  });
});

describe("voice-config persistence", () => {
  test("saveVoiceConfig writes atomic 0600 file in a 0700 directory", () => {
    withTempDir((dir) => {
      const path = join(dir, "nested", "omarchy", "dive-voice.json");
      const cfg = defaultVoiceConfig();
      saveVoiceConfig(path, cfg);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
      expect(readdirSync(dirname(path))).toEqual(["dive-voice.json"]);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(cfg);
    });
  });

  test("saveVoiceConfig and updateVoiceConfig preserve unknown top-level and nested keys", () => {
    withTempDir((dir) => {
      const path = join(dir, "dive-voice.json");
      writeFileSync(
        path,
        JSON.stringify({
          version: 1,
          future_key: { a: 1 },
          labs: { future_lab: true, spoken_formatting: true },
          transcription: { model: "old_model", language: "es", extra: "keep" },
        }),
      );
      const current = loadVoiceConfig(path);
      expect(current.transcription.model).toBe("old_model");
      saveVoiceConfig(path, {
        ...current,
        transcription: { ...current.transcription, model: "new_model" },
      });
      let raw = JSON.parse(readFileSync(path, "utf8"));
      expect(raw.future_key).toEqual({ a: 1 });
      expect(raw.labs.future_lab).toBe(true);
      expect(raw.labs.spoken_formatting).toBe(true);
      expect(raw.transcription).toEqual({ model: "new_model", language: "es", extra: "keep" });

      const updated = updateVoiceConfig(path, (cfg) => ({
        ...cfg,
        transcription: { ...cfg.transcription, language: "fr" },
      }));
      expect(updated.transcription).toEqual({ model: "new_model", language: "fr" });
      raw = JSON.parse(readFileSync(path, "utf8"));
      expect(raw.future_key).toEqual({ a: 1 });
      expect(raw.transcription.language).toBe("fr");
      expect(raw.transcription.extra).toBe("keep");
      expect(statSync(path).mode & 0o777).toBe(0o600);
    });
  });

  test("saveVoiceConfig rejects malformed existing JSON instead of clobbering it", () => {
    withTempDir((dir) => {
      const path = join(dir, "dive-voice.json");
      writeFileSync(path, "{broken");
      expect(() => saveVoiceConfig(path, defaultVoiceConfig())).toThrow(VoiceConfigError);
      expect(readFileSync(path, "utf8")).toBe("{broken");
    });
  });
});

describe("voice vocabulary helpers", () => {
  test("adds plain terms as strings and terms with sounds-like as objects", () => {
    const base = defaultVoiceConfig();
    const withPlain = addVocabulary(base, "  GitHub  ");
    expect(withPlain.vocabulary).toEqual(["GitHub"]);
    expect(base.vocabulary).toEqual([]);

    const withSounding = addVocabulary(withPlain, "Postgres", ["post gres", "post grass"]);
    expect(withSounding.vocabulary).toEqual([
      "GitHub",
      { term: "Postgres", sounds_like: ["post gres", "post grass"] },
    ]);
    expect(vocabularyEntries(withSounding)).toEqual([
      { term: "GitHub", sounds_like: [] },
      { term: "Postgres", sounds_like: ["post gres", "post grass"] },
    ]);
  });

  test("dedupes terms and sounds-like case-insensitively", () => {
    let cfg = addVocabulary(defaultVoiceConfig(), "GitHub", ["git hub", "Git Hub"]);
    expect(cfg.vocabulary).toEqual([{ term: "GitHub", sounds_like: ["git hub"] }]);
    cfg = addVocabulary(cfg, "github", ["get hub"]);
    expect(cfg.vocabulary).toEqual([{ term: "GitHub", sounds_like: ["git hub", "get hub"] }]);
    expect(vocabularyEntries(cfg)).toHaveLength(1);
  });

  test("enforces term, sounds-like and entry limits", () => {
    let cfg = defaultVoiceConfig();
    expect(() => addVocabulary(cfg, "   ")).toThrow(VoiceConfigError);
    expect(() => addVocabulary(cfg, "a".repeat(65))).toThrow(VoiceConfigError);
    expect(addVocabulary(cfg, "a".repeat(64)).vocabulary).toHaveLength(1);
    expect(() => addVocabulary(cfg, "x", ["a".repeat(65)])).toThrow(VoiceConfigError);
    expect(() => addVocabulary(cfg, "x", ["  "])).toThrow(VoiceConfigError);
    const seventeen = Array.from({ length: 17 }, (_, i) => "sound " + String(i));
    expect(() => addVocabulary(cfg, "x", seventeen)).toThrow(VoiceConfigError);
    const sixteen = seventeen.slice(0, 16);
    expect(addVocabulary(cfg, "x", sixteen).vocabulary).toHaveLength(1);

    const many = Array.from({ length: 500 }, (_, i) => "term" + String(i));
    const full = { ...cfg, vocabulary: many };
    expect(() => addVocabulary(full, "one-too-many")).toThrow(VoiceConfigError);
    // Re-adding an existing term updates it rather than adding a 501st entry.
    const updated = addVocabulary(full, "TERM0", ["term zero"]);
    expect(updated.vocabulary).toHaveLength(500);
    expect(updated.vocabulary[0]).toEqual({ term: "term0", sounds_like: ["term zero"] });
  });

  test("removeVocabulary matches case-insensitively and errors when absent", () => {
    let cfg = addVocabulary(defaultVoiceConfig(), "GitHub");
    cfg = addVocabulary(cfg, "Postgres");
    const removed = removeVocabulary(cfg, "github");
    expect(removed.vocabulary).toEqual(["Postgres"]);
    expect(() => removeVocabulary(removed, "GitHub")).toThrow(VoiceConfigError);
  });
});

describe("voice settings helpers", () => {
  test("settingsList and getSettingValue expose supported keys and prefixes", () => {
    const cfg = defaultVoiceConfig();
    const listed = settingsList(cfg);
    const keys = listed.map((entry) => entry.key);
    expect(keys).toContain("transcription.model");
    expect(keys).toContain("transcription.language");
    expect(keys).toContain("transcription_device");
    expect(keys).toContain("clean_up_what_i_say");
    expect(keys).toContain("vocabulary_boost");
    expect(keys).toContain("history_retention");
    expect(keys).toContain("dictation_processing.default_mode");
    expect(keys).toContain("dictation_processing.modes");
    expect(keys).toContain("labs.filler_words");
    expect(keys).toContain("labs.dictation_style_choice");
    expect(keys).toContain("labs.unload_idle_minutes");
    expect(keys).toContain("audio.microphone");
    expect(keys).toContain("audio.avoid_bluetooth_microphone");
    expect(keys).toContain("audio.release_microphone_while_idle");
    expect(keys).not.toContain("vocabulary");

    expect(getSettingValue(cfg, "transcription_device")).toBe("auto");
    expect(getSettingValue(cfg, "transcription")).toEqual(cfg.transcription);
    expect(getSettingValue(cfg, "labs.spoken_formatting")).toBe(false);
    expect(getSettingValue(cfg, "labs.stop_phrase_text")).toBe("stop dictation");
    expect(getSettingValue(cfg, "audio.microphone")).toBeNull();
    expect(getSettingValue(cfg, "dictation_processing")).toEqual(cfg.dictation_processing);
    expect(() => getSettingValue(cfg, "not.a.key")).toThrow(VoiceConfigError);
  });

  test("validateSettingsPatch accepts dotted and nested keys and normalizes values", () => {
    const normalized = validateSettingsPatch({
      transcription: { model: "  whisper_large_v3_turbo  ", language: "es" },
      labs: { filler_words: true, unload_idle_minutes: 5 },
      audio: { microphone: " USB Mic ", avoid_bluetooth_microphone: false },
      "clean_up_what_i_say": false,
    });
    expect(normalized).toContainEqual({ key: "transcription.model", value: "whisper_large_v3_turbo" });
    expect(normalized).toContainEqual({ key: "transcription.language", value: "es" });
    expect(normalized).toContainEqual({ key: "labs.filler_words", value: true });
    expect(normalized).toContainEqual({ key: "labs.unload_idle_minutes", value: 5 });
    expect(normalized).toContainEqual({ key: "audio.microphone", value: "USB Mic" });
    expect(normalized).toContainEqual({ key: "audio.avoid_bluetooth_microphone", value: false });
    expect(normalized).toContainEqual({ key: "clean_up_what_i_say", value: false });
  });

  test("applySettingsPatch applies known keys without mutating input and preserves unknown fields", () => {
    const cfg = {
      ...defaultVoiceConfig(),
      labs: { future_lab: true },
      audio: { ...defaultVoiceConfig().audio, future_audio: 3 },
    };
    const before = JSON.stringify(cfg);
    const next = applySettingsPatch(cfg, {
      "transcription.model": "whisper_large_v3_turbo",
      "transcription_device": "gpu",
      "vocabulary_boost": "strong",
      "history_retention": "month",
      "audio.microphone": null,
      "audio.release_microphone_while_idle": true,
      "labs.dictation_style": true,
      "labs.dictation_style_choice": "casual",
      "dictation_processing.default_mode": { name: "Code", custom: 1 },
      "dictation_processing.modes": [{ name: "Chat", applications: ["Slack"] }],
    });
    expect(next.transcription.model).toBe("whisper_large_v3_turbo");
    expect(next.transcription_device).toBe("gpu");
    expect(next.vocabulary_boost).toBe("strong");
    expect(next.history_retention).toBe("month");
    expect(next.audio).toEqual({ microphone: null, future_audio: 3, avoid_bluetooth_microphone: true, release_microphone_while_idle: true });
    expect(next.labs).toEqual({ ...cfg.labs, dictation_style: true, dictation_style_choice: "casual" });
    expect(next.dictation_processing.default_mode).toEqual({ name: "Code", custom: 1 });
    expect(next.dictation_processing.modes).toEqual([{ name: "Chat", applications: ["Slack"] }]);
    expect(JSON.stringify(cfg)).toBe(before);
  });

  test("applySettingsPatch replaces dictation_processing as a whole and validates shape", () => {
    const cfg = defaultVoiceConfig();
    const next = applySettingsPatch(cfg, {
      dictation_processing: {
        default_mode: { name: "Global" },
        modes: [{ name: "Work", applications: ["kitty"] }],
        unknown_future: true,
      },
    });
    expect(next.dictation_processing.modes).toEqual([{ name: "Work", applications: ["kitty"] }]);
    expect(next.dictation_processing.unknown_future).toBe(true);
    expect(() => applySettingsPatch(cfg, { dictation_processing: { default_mode: {} } })).toThrow(VoiceConfigError);
    expect(() => applySettingsPatch(cfg, { "dictation_processing.modes": "nope" })).toThrow(VoiceConfigError);
  });

  test("settings patch validation is all-or-nothing and rejects unknown or invalid values", () => {
    const cfg = defaultVoiceConfig();
    const before = JSON.stringify(cfg);
    expect(() =>
      applySettingsPatch(cfg, { "transcription.model": "fine", "transcription_device": "quantum" }),
    ).toThrow(VoiceConfigError);
    expect(JSON.stringify(cfg)).toBe(before);
    expect(() => validateSettingsPatch({ "unknown.key": true })).toThrow(VoiceConfigError);
    expect(() => validateSettingsPatch({ "labs.unknown_lab": true })).toThrow(VoiceConfigError);
    expect(() => validateSettingsPatch({ "transcription.model": "" })).toThrow(VoiceConfigError);
    expect(() => validateSettingsPatch({ "transcription.model": "parakeet_typo" })).toThrow(VoiceConfigError);
    expect(validateSettingsPatch({ "transcription.model": "whisper_large_v3_turbo" })).toContainEqual({
      key: "transcription.model",
      value: "whisper_large_v3_turbo",
    });
    expect(validateSettingsPatch({ "transcription.model": "custom-0123456789abcdef" })).toEqual([
      { key: "transcription.model", value: "custom-0123456789abcdef" },
    ]);
    expect(() => validateSettingsPatch({ "clean_up_what_i_say": "yes" })).toThrow(VoiceConfigError);
    expect(() => validateSettingsPatch({ "vocabulary_boost": "extreme" })).toThrow(VoiceConfigError);
    expect(() => validateSettingsPatch({ "history_retention": "year" })).toThrow(VoiceConfigError);
    expect(() => validateSettingsPatch({ "labs.dictation_style_choice": "formal" })).toThrow(VoiceConfigError);
    expect(() => validateSettingsPatch({ "labs.unload_idle_minutes": 7 })).toThrow(VoiceConfigError);
    expect(() => validateSettingsPatch({ "labs.keep_microphone_open_seconds": 31 })).toThrow(VoiceConfigError);
    expect(() => validateSettingsPatch({ "audio.microphone": 42 })).toThrow(VoiceConfigError);
    expect(() => validateSettingsPatch({ "audio.avoid_bluetooth_microphone": "no" })).toThrow(VoiceConfigError);
    expect(() => validateSettingsPatch({ transcription: { bogus: 1 } })).toThrow(VoiceConfigError);
  });

  test("settings apply updates config on disk through updateVoiceConfig", () => {
    withTempDir((dir) => {
      const path = join(dir, "dive-voice.json");
      mkdirSync(dir, { recursive: true });
      writeFileSync(path, JSON.stringify({ version: 1, unknown_root: "keep" }));
      const next = updateVoiceConfig(path, (cfg) =>
        applySettingsPatch(cfg, { "transcription.language": "de", "labs.tech_words": true }),
      );
      expect(next.transcription.language).toBe("de");
      expect(next.labs.tech_words).toBe(true);
      const raw = JSON.parse(readFileSync(path, "utf8"));
      expect(raw.unknown_root).toBe("keep");
      expect(raw.transcription.language).toBe("de");
      expect(raw.labs.tech_words).toBe(true);
    });
  });
});
