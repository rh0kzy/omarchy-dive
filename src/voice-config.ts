import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class VoiceConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoiceConfigError";
  }
}

export type DictationMode = {
  name?: string;
  [key: string]: unknown;
};

export type VocabularyItem = string | { term: string; sounds_like?: string[] };

export interface VocabularyEntry {
  term: string;
  sounds_like: string[];
}

export type TranscriptionDevice = "auto" | "gpu" | "cpu";
export type VocabularyBoost = "off" | "light" | "normal" | "strong";
export type HistoryRetention = "off" | "day" | "week" | "month" | "forever";
export type DictationStyleChoice = "polished" | "casual" | "notes" | "verbatim";

export interface DictationProcessingConfig {
  default_mode: DictationMode;
  modes: DictationMode[];
  [key: string]: unknown;
}

export interface VoiceEngineConfig {
  version: 1;
  transcription: { model: string; language: string };
  transcription_device: TranscriptionDevice;
  clean_up_what_i_say: boolean;
  vocabulary: VocabularyItem[];
  vocabulary_boost: VocabularyBoost;
  dictation_processing: DictationProcessingConfig;
  history_retention: HistoryRetention;
  labs: Record<string, unknown>;
  audio: Record<string, unknown>;
}

type LabSpec =
  | { kind: "boolean" }
  | { kind: "choice"; values: readonly string[] }
  | { kind: "text" }
  | { kind: "number"; values: readonly number[] };

const MAX_TERM_CHARS = 64;
const MAX_VOCABULARY_ENTRIES = 500;
const MAX_SOUNDS_LIKE = 16;

export const KNOWN_MODEL_IDS: readonly string[] = [
  "parakeet_unified_en",
  "parakeet_v2",
  "parakeet_v3",
  "orukeet",
  "fluid_speech_pro",
  "whisper_large_v3_turbo",
  "qwen3_asr06_b",
  "qwen3_asr_1_7b",
  "qwencleo_asr_1_7b",
  "ivrit_whisper_large_v3_turbo",
  "cohere_transcribe",
  "cohere_transcribe_2",
  "cohere_transcribe_2_nano",
  "underdog_bark_3_pro",
  "underdog_bark_3_clean",
  "parakeet_ultra",
  "nemotron_3_5_asr",
  "gigaam_v3",
  "nb_whisper_medium",
  "kb_whisper_medium",
  "granite_speech_5",
];

const KNOWN_MODEL_ID_SET = new Set(KNOWN_MODEL_IDS);
const CUSTOM_MODEL_ID_PATTERN = /^custom-[0-9a-f]{16}$/;

const DEFAULT_DICTATION_MODE_PROMPT =
  "Rewrite the transcript into clear, natural text while preserving the speaker's intended meaning.";

const LABS_SPECS: Record<string, LabSpec> = {
  spoken_formatting: { kind: "boolean" },
  spoken_symbols: { kind: "boolean" },
  filler_words: { kind: "boolean" },
  tech_words: { kind: "boolean" },
  italian_cleanup: { kind: "boolean" },
  dictation_style: { kind: "boolean" },
  dictation_style_choice: { kind: "choice", values: ["polished", "casual", "notes", "verbatim"] },
  stop_phrase: { kind: "boolean" },
  stop_phrase_text: { kind: "text" },
  skip_short_rewrites: { kind: "boolean" },
  voice_prompt: { kind: "boolean" },
  voice_prompt_phrase: { kind: "text" },
  unload_idle: { kind: "boolean" },
  unload_idle_minutes: { kind: "number", values: [1, 5, 15, 30, 60] },
  keep_microphone_open: { kind: "boolean" },
  keep_microphone_open_seconds: { kind: "number", values: [30, 60, 180, 300, 1800] },
  parakeet_ultra: { kind: "boolean" },
  vocabulary_spellings: { kind: "boolean" },
  sound_alike_vocabulary: { kind: "boolean" },
};

export const DEFAULT_LABS: Record<string, unknown> = {
  spoken_formatting: false,
  spoken_symbols: false,
  filler_words: false,
  tech_words: false,
  italian_cleanup: false,
  dictation_style: false,
  dictation_style_choice: "polished",
  stop_phrase: false,
  stop_phrase_text: "stop dictation",
  skip_short_rewrites: false,
  voice_prompt: false,
  voice_prompt_phrase: "rewrite this",
  unload_idle: false,
  unload_idle_minutes: 15,
  keep_microphone_open: false,
  keep_microphone_open_seconds: 60,
  parakeet_ultra: false,
  vocabulary_spellings: false,
  sound_alike_vocabulary: false,
};

export const DEFAULT_AUDIO: Record<string, unknown> = {
  microphone: null,
  avoid_bluetooth_microphone: true,
  release_microphone_while_idle: false,
};

const AUDIO_KEYS = ["microphone", "avoid_bluetooth_microphone", "release_microphone_while_idle"] as const;

const SIMPLE_SETTING_KEYS = [
  "transcription.model",
  "transcription.language",
  "transcription_device",
  "clean_up_what_i_say",
  "vocabulary_boost",
  "history_retention",
  "dictation_processing",
  "dictation_processing.default_mode",
  "dictation_processing.modes",
  "audio.microphone",
  "audio.avoid_bluetooth_microphone",
  "audio.release_microphone_while_idle",
  ...Object.keys(LABS_SPECS).map((key) => "labs." + key),
];

const ALLOWED_SETTING_KEYS = new Set<string>(SIMPLE_SETTING_KEYS);

export interface SettingsEntry {
  key: string;
  value: unknown;
}

export interface NormalizedSetting {
  key: string;
  value: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function deepClone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => deepClone(item)) as T;
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = deepClone(item);
    return out as T;
  }
  return value;
}

function deepMerge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out = deepClone(base) as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key] as Record<string, unknown>, value);
    } else {
      out[key] = deepClone(value);
    }
  }
  return out;
}

function defaultDictationMode(): DictationMode {
  return {
    name: "Global",
    applications: [],
    browser_hosts: [],
    replacements: [],
    transformations: [],
    post_processing: {
      enabled: false,
      prompt: DEFAULT_DICTATION_MODE_PROMPT,
      model: null,
      variant: null,
      deadline_seconds: 30,
      skip_under_words: 0,
    },
  };
}

function defaultDictationProcessing(): DictationProcessingConfig {
  return {
    default_mode: defaultDictationMode(),
    modes: [],
  };
}

export function defaultVoiceConfig(): VoiceEngineConfig {
  return {
    version: 1,
    transcription: { model: "parakeet_unified_en", language: "en" },
    transcription_device: "auto",
    clean_up_what_i_say: true,
    vocabulary: [],
    vocabulary_boost: "normal",
    dictation_processing: defaultDictationProcessing(),
    history_retention: "week",
    labs: deepClone(DEFAULT_LABS),
    audio: deepClone(DEFAULT_AUDIO),
  };
}

function validateNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string") throw new VoiceConfigError(label + " must be a string");
  const trimmed = value.trim();
  if (!trimmed) throw new VoiceConfigError(label + " must be non-empty");
  return trimmed;
}

function validateModelId(value: unknown, label: string): string {
  const id = validateNonEmptyString(value, label);
  if (KNOWN_MODEL_ID_SET.has(id) || CUSTOM_MODEL_ID_PATTERN.test(id)) return id;
  throw new VoiceConfigError(label + " is not a known model id: " + id);
}

function validateTerm(value: unknown, label: string): string {
  if (typeof value !== "string") throw new VoiceConfigError(label + " must be a string");
  const term = value.trim();
  if (!term) throw new VoiceConfigError(label + " must be non-empty");
  if ([...term].length > MAX_TERM_CHARS) {
    throw new VoiceConfigError(label + " must be at most " + String(MAX_TERM_CHARS) + " characters");
  }
  return term;
}

function validateSoundsLike(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new VoiceConfigError("Vocabulary sounds-like must be an array of strings");
  if (value.length > MAX_SOUNDS_LIKE) {
    throw new VoiceConfigError(
      "Vocabulary entry may have at most " + String(MAX_SOUNDS_LIKE) + " sounds-like spellings",
    );
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const sound = validateTerm(raw, "Vocabulary sounds-like spelling");
    const key = sound.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(sound);
  }
  return result;
}

function mergeSoundsLike(existing: string[], extra: string[]): string[] {
  const result = [...existing];
  const seen = new Set(result.map((sound) => sound.toLowerCase()));
  for (const sound of extra) {
    const key = sound.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(sound);
  }
  if (result.length > MAX_SOUNDS_LIKE) {
    throw new VoiceConfigError(
      "Vocabulary entry may have at most " + String(MAX_SOUNDS_LIKE) + " sounds-like spellings",
    );
  }
  return result;
}

export function parseVocabulary(raw: unknown): VocabularyEntry[] {
  if (!Array.isArray(raw)) throw new VoiceConfigError("vocabulary must be an array");
  if (raw.length > MAX_VOCABULARY_ENTRIES) {
    throw new VoiceConfigError("Vocabulary is limited to " + String(MAX_VOCABULARY_ENTRIES) + " entries");
  }
  const entries: VocabularyEntry[] = [];
  const byTerm = new Map<string, number>();
  for (const item of raw) {
    let term: string;
    let soundsLike: string[];
    if (typeof item === "string") {
      term = validateTerm(item, "Vocabulary term");
      soundsLike = [];
    } else if (isPlainObject(item)) {
      term = validateTerm(item.term, "Vocabulary term");
      soundsLike = validateSoundsLike(item.sounds_like);
    } else {
      throw new VoiceConfigError("Vocabulary entry must be a string or an object with a term");
    }
    const key = term.toLowerCase();
    const existingIndex = byTerm.get(key);
    if (existingIndex !== undefined) {
      const existing = entries[existingIndex] as VocabularyEntry;
      existing.sounds_like = mergeSoundsLike(existing.sounds_like, soundsLike);
      continue;
    }
    if (entries.length >= MAX_VOCABULARY_ENTRIES) {
      throw new VoiceConfigError("Vocabulary is limited to " + String(MAX_VOCABULARY_ENTRIES) + " entries");
    }
    byTerm.set(key, entries.length);
    entries.push({ term, sounds_like: soundsLike });
  }
  return entries;
}

export function serializeVocabulary(entries: VocabularyEntry[]): VocabularyItem[] {
  return entries.map((entry) =>
    entry.sounds_like.length === 0
      ? entry.term
      : { term: entry.term, sounds_like: [...entry.sounds_like] },
  );
}

export function vocabularyEntries(config: VoiceEngineConfig): VocabularyEntry[] {
  return parseVocabulary(config.vocabulary);
}

function cloneConfig(config: VoiceEngineConfig): VoiceEngineConfig {
  return deepClone(config);
}

export function addVocabulary(
  config: VoiceEngineConfig,
  term: string,
  soundsLike: string[] = [],
): VoiceEngineConfig {
  const cleanTerm = validateTerm(term, "Vocabulary term");
  if (!Array.isArray(soundsLike)) throw new VoiceConfigError("Vocabulary sounds-like must be an array of strings");
  const cleanSounds = validateSoundsLike(soundsLike);
  const entries = parseVocabulary(config.vocabulary);
  const key = cleanTerm.toLowerCase();
  const existing = entries.find((entry) => entry.term.toLowerCase() === key);
  if (existing) {
    existing.sounds_like = mergeSoundsLike(existing.sounds_like, cleanSounds);
  } else {
    if (entries.length >= MAX_VOCABULARY_ENTRIES) {
      throw new VoiceConfigError("Vocabulary is limited to " + String(MAX_VOCABULARY_ENTRIES) + " entries");
    }
    entries.push({ term: cleanTerm, sounds_like: cleanSounds });
  }
  const next = cloneConfig(config);
  next.vocabulary = serializeVocabulary(entries);
  return next;
}

export function removeVocabulary(config: VoiceEngineConfig, term: string): VoiceEngineConfig {
  const cleanTerm = validateTerm(term, "Vocabulary term");
  const entries = parseVocabulary(config.vocabulary);
  const key = cleanTerm.toLowerCase();
  const index = entries.findIndex((entry) => entry.term.toLowerCase() === key);
  if (index < 0) throw new VoiceConfigError("Vocabulary term not found: " + cleanTerm);
  entries.splice(index, 1);
  const next = cloneConfig(config);
  next.vocabulary = serializeVocabulary(entries);
  return next;
}

function normalizeDictationMode(raw: unknown, label: string): DictationMode {
  if (!isPlainObject(raw)) throw new VoiceConfigError(label + " must be an object");
  if (raw.name !== undefined && typeof raw.name !== "string") {
    throw new VoiceConfigError(label + ".name must be a string");
  }
  return deepClone(raw) as DictationMode;
}

function validateModeList(raw: unknown, label: string): DictationMode[] {
  if (!Array.isArray(raw)) throw new VoiceConfigError(label + " must be an array of objects");
  return raw.map((item, index) => normalizeDictationMode(item, label + "[" + String(index) + "]"));
}

function normalizeDictationProcessing(raw: unknown, requireComplete: boolean): DictationProcessingConfig {
  if (!isPlainObject(raw)) throw new VoiceConfigError("dictation_processing must be an object");
  if (requireComplete && (!Object.prototype.hasOwnProperty.call(raw, "default_mode") || !Object.prototype.hasOwnProperty.call(raw, "modes"))) {
    throw new VoiceConfigError("dictation_processing must include default_mode and modes");
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) result[key] = deepClone(value);
  result.default_mode =
    raw.default_mode === undefined
      ? defaultDictationMode()
      : normalizeDictationMode(raw.default_mode, "dictation_processing.default_mode");
  result.modes = raw.modes === undefined ? [] : validateModeList(raw.modes, "dictation_processing.modes");
  return result as DictationProcessingConfig;
}

function validateChoice<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new VoiceConfigError(label + " must be one of: " + allowed.join(", "));
  }
  return value as T;
}

function validateLabValue(subKey: string, value: unknown): unknown {
  const key = "labs." + subKey;
  const spec = LABS_SPECS[subKey];
  if (!spec) throw new VoiceConfigError("Unknown setting: " + key);
  if (spec.kind === "boolean") {
    if (typeof value !== "boolean") throw new VoiceConfigError("Setting " + key + " must be a boolean");
    return value;
  }
  if (spec.kind === "choice") {
    return validateChoice(value, spec.values, "Setting " + key);
  }
  if (spec.kind === "text") {
    const text = validateNonEmptyString(value, "Setting " + key);
    if (text.length > 500) throw new VoiceConfigError("Setting " + key + " must be at most 500 characters");
    return text;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || !spec.values.includes(value)) {
    throw new VoiceConfigError("Setting " + key + " must be one of: " + spec.values.join(", "));
  }
  return value;
}

function validateSettingValue(key: string, value: unknown): unknown {
  if (key === "transcription.model") return validateModelId(value, "Setting transcription.model");
  if (key === "transcription.language") return validateNonEmptyString(value, "Setting transcription.language");
  if (key === "transcription_device") {
    return validateChoice(value, ["auto", "gpu", "cpu"], "Setting transcription_device");
  }
  if (key === "clean_up_what_i_say") {
    if (typeof value !== "boolean") throw new VoiceConfigError("Setting clean_up_what_i_say must be a boolean");
    return value;
  }
  if (key === "vocabulary_boost") {
    return validateChoice(value, ["off", "light", "normal", "strong"], "Setting vocabulary_boost");
  }
  if (key === "history_retention") {
    return validateChoice(value, ["off", "day", "week", "month", "forever"], "Setting history_retention");
  }
  if (key === "dictation_processing") {
    return normalizeDictationProcessing(value, true);
  }
  if (key === "dictation_processing.default_mode") {
    return normalizeDictationMode(value, "Setting dictation_processing.default_mode");
  }
  if (key === "dictation_processing.modes") {
    return validateModeList(value, "Setting dictation_processing.modes");
  }
  if (key === "audio.microphone") {
    if (value === null) return null;
    return validateNonEmptyString(value, "Setting audio.microphone");
  }
  if (key === "audio.avoid_bluetooth_microphone") {
    if (typeof value !== "boolean") throw new VoiceConfigError("Setting " + key + " must be a boolean");
    return value;
  }
  if (key === "audio.release_microphone_while_idle") {
    if (typeof value !== "boolean") throw new VoiceConfigError("Setting " + key + " must be a boolean");
    return value;
  }
  if (key.startsWith("labs.")) {
    return validateLabValue(key.slice("labs.".length), value);
  }
  throw new VoiceConfigError("Unknown setting: " + key);
}

function flattenSettingsPatch(patch: Record<string, unknown>): Array<{ key: string; value: unknown }> {
  const result: Array<{ key: string; value: unknown }> = [];
  for (const [rawKey, value] of Object.entries(patch)) {
    const key = rawKey.trim();
    if (!key) throw new VoiceConfigError("Setting key must be non-empty");
    if (key === "transcription" || key === "labs" || key === "audio") {
      if (!isPlainObject(value)) throw new VoiceConfigError("Setting " + key + " must be an object");
      for (const [rawSubKey, subValue] of Object.entries(value)) {
        const subKey = rawSubKey.trim();
        const fullKey = key + "." + subKey;
        if (!ALLOWED_SETTING_KEYS.has(fullKey)) throw new VoiceConfigError("Unknown setting: " + fullKey);
        result.push({ key: fullKey, value: subValue });
      }
      continue;
    }
    if (!ALLOWED_SETTING_KEYS.has(key)) throw new VoiceConfigError("Unknown setting: " + key);
    result.push({ key, value });
  }
  return result;
}

export function validateSettingsPatch(patch: unknown): NormalizedSetting[] {
  if (!isPlainObject(patch)) throw new VoiceConfigError("Settings patch must be a JSON object");
  const flat = flattenSettingsPatch(patch);
  return flat.map(({ key, value }) => ({ key, value: validateSettingValue(key, value) }));
}

function setSettingValue(config: VoiceEngineConfig, key: string, value: unknown): void {
  if (key === "transcription.model") {
    config.transcription = { ...config.transcription, model: value as string };
    return;
  }
  if (key === "transcription.language") {
    config.transcription = { ...config.transcription, language: value as string };
    return;
  }
  if (key === "transcription_device") {
    config.transcription_device = value as TranscriptionDevice;
    return;
  }
  if (key === "clean_up_what_i_say") {
    config.clean_up_what_i_say = value as boolean;
    return;
  }
  if (key === "vocabulary_boost") {
    config.vocabulary_boost = value as VocabularyBoost;
    return;
  }
  if (key === "history_retention") {
    config.history_retention = value as HistoryRetention;
    return;
  }
  if (key === "dictation_processing") {
    config.dictation_processing = value as DictationProcessingConfig;
    return;
  }
  if (key === "dictation_processing.default_mode") {
    config.dictation_processing = {
      ...config.dictation_processing,
      default_mode: value as DictationMode,
    };
    return;
  }
  if (key === "dictation_processing.modes") {
    config.dictation_processing = {
      ...config.dictation_processing,
      modes: value as DictationMode[],
    };
    return;
  }
  if (key.startsWith("audio.")) {
    const subKey = key.slice("audio.".length);
    config.audio = { ...config.audio, [subKey]: value };
    return;
  }
  if (key.startsWith("labs.")) {
    const subKey = key.slice("labs.".length);
    config.labs = { ...config.labs, [subKey]: value };
    return;
  }
  throw new VoiceConfigError("Unknown setting: " + key);
}

export function applySettingsPatch(config: VoiceEngineConfig, patch: unknown): VoiceEngineConfig {
  const normalized = validateSettingsPatch(patch);
  const next = cloneConfig(config);
  for (const entry of normalized) setSettingValue(next, entry.key, deepClone(entry.value));
  return next;
}

export function settingsList(config: VoiceEngineConfig): SettingsEntry[] {
  const entries: SettingsEntry[] = [
    { key: "transcription.model", value: config.transcription.model },
    { key: "transcription.language", value: config.transcription.language },
    { key: "transcription_device", value: config.transcription_device },
    { key: "clean_up_what_i_say", value: config.clean_up_what_i_say },
    { key: "vocabulary_boost", value: config.vocabulary_boost },
    { key: "history_retention", value: config.history_retention },
    { key: "dictation_processing.default_mode", value: deepClone(config.dictation_processing.default_mode) },
    { key: "dictation_processing.modes", value: deepClone(config.dictation_processing.modes) },
  ];
  for (const subKey of Object.keys(LABS_SPECS)) {
    const value = Object.prototype.hasOwnProperty.call(config.labs, subKey)
      ? config.labs[subKey]
      : DEFAULT_LABS[subKey];
    entries.push({ key: "labs." + subKey, value: deepClone(value) });
  }
  for (const subKey of AUDIO_KEYS) {
    const value = Object.prototype.hasOwnProperty.call(config.audio, subKey)
      ? config.audio[subKey]
      : DEFAULT_AUDIO[subKey];
    entries.push({ key: "audio." + subKey, value: deepClone(value) });
  }
  return entries;
}

export function getSettingValue(config: VoiceEngineConfig, rawKey: string): unknown {
  const key = rawKey.trim();
  if (!key) throw new VoiceConfigError("Unknown setting: " + rawKey);
  if (key === "transcription") return deepClone(config.transcription);
  if (key === "labs") return deepClone({ ...DEFAULT_LABS, ...config.labs });
  if (key === "audio") return deepClone({ ...DEFAULT_AUDIO, ...config.audio });
  if (key === "dictation_processing") return deepClone(config.dictation_processing);
  if (key === "dictation_processing.default_mode") return deepClone(config.dictation_processing.default_mode);
  if (key === "dictation_processing.modes") return deepClone(config.dictation_processing.modes);
  if (key === "transcription.model" || key === "transcription.language") {
    return config.transcription[key === "transcription.model" ? "model" : "language"];
  }
  if (key === "transcription_device") return config.transcription_device;
  if (key === "clean_up_what_i_say") return config.clean_up_what_i_say;
  if (key === "vocabulary_boost") return config.vocabulary_boost;
  if (key === "history_retention") return config.history_retention;
  if (key.startsWith("labs.")) {
    const subKey = key.slice("labs.".length);
    if (!Object.prototype.hasOwnProperty.call(LABS_SPECS, subKey)) {
      throw new VoiceConfigError("Unknown setting: " + key);
    }
    const value = Object.prototype.hasOwnProperty.call(config.labs, subKey)
      ? config.labs[subKey]
      : DEFAULT_LABS[subKey];
    return deepClone(value);
  }
  if (key.startsWith("audio.")) {
    const subKey = key.slice("audio.".length);
    if (!(AUDIO_KEYS as readonly string[]).includes(subKey)) {
      throw new VoiceConfigError("Unknown setting: " + key);
    }
    const value = Object.prototype.hasOwnProperty.call(config.audio, subKey)
      ? config.audio[subKey]
      : DEFAULT_AUDIO[subKey];
    return deepClone(value);
  }
  throw new VoiceConfigError("Unknown setting: " + key);
}

export function normalizeVoiceConfig(raw: unknown): VoiceEngineConfig {
  if (!isPlainObject(raw)) throw new VoiceConfigError("Voice config must be a JSON object");
  const config = defaultVoiceConfig();
  if (raw.version !== undefined && raw.version !== 1) {
    throw new VoiceConfigError("Voice config version must be 1");
  }
  if (raw.transcription !== undefined) {
    if (!isPlainObject(raw.transcription)) throw new VoiceConfigError("transcription must be an object");
    if (raw.transcription.model !== undefined) {
      config.transcription.model = validateNonEmptyString(raw.transcription.model, "transcription.model");
    }
    if (raw.transcription.language !== undefined) {
      config.transcription.language = validateNonEmptyString(raw.transcription.language, "transcription.language");
    }
  }
  if (raw.transcription_device !== undefined) {
    config.transcription_device = validateSettingValue(
      "transcription_device",
      raw.transcription_device,
    ) as TranscriptionDevice;
  }
  if (raw.clean_up_what_i_say !== undefined) {
    config.clean_up_what_i_say = validateSettingValue(
      "clean_up_what_i_say",
      raw.clean_up_what_i_say,
    ) as boolean;
  }
  if (raw.vocabulary !== undefined) {
    config.vocabulary = serializeVocabulary(parseVocabulary(raw.vocabulary));
  }
  if (raw.vocabulary_boost !== undefined) {
    config.vocabulary_boost = validateSettingValue("vocabulary_boost", raw.vocabulary_boost) as VocabularyBoost;
  }
  if (raw.dictation_processing !== undefined) {
    config.dictation_processing = normalizeDictationProcessing(raw.dictation_processing, false);
  }
  if (raw.history_retention !== undefined) {
    config.history_retention = validateSettingValue("history_retention", raw.history_retention) as HistoryRetention;
  }
  if (raw.labs !== undefined) {
    if (!isPlainObject(raw.labs)) throw new VoiceConfigError("labs must be an object");
    const labs: Record<string, unknown> = { ...deepClone(DEFAULT_LABS), ...deepClone(raw.labs) };
    for (const subKey of Object.keys(LABS_SPECS)) {
      if (Object.prototype.hasOwnProperty.call(raw.labs, subKey)) {
        labs[subKey] = validateSettingValue("labs." + subKey, raw.labs[subKey]);
      }
    }
    config.labs = labs;
  }
  if (raw.audio !== undefined) {
    if (!isPlainObject(raw.audio)) throw new VoiceConfigError("audio must be an object");
    const audio: Record<string, unknown> = { ...deepClone(DEFAULT_AUDIO), ...deepClone(raw.audio) };
    for (const subKey of AUDIO_KEYS) {
      if (Object.prototype.hasOwnProperty.call(raw.audio, subKey)) {
        audio[subKey] = validateSettingValue("audio." + subKey, raw.audio[subKey]);
      }
    }
    config.audio = audio;
  }
  return config;
}

function readVoiceConfigDocument(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new VoiceConfigError("Could not read " + path + ": " + errorMessage(error));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new VoiceConfigError("Failed to parse " + path + ": " + errorMessage(error));
  }
  if (!isPlainObject(parsed)) throw new VoiceConfigError("Voice config must be a JSON object: " + path);
  return parsed;
}

export function loadVoiceConfig(path: string): VoiceEngineConfig {
  return normalizeVoiceConfig(readVoiceConfigDocument(path));
}

function ensureParentDirectory(path: string): void {
  const dir = dirname(path);
  if (!dir || existsSync(dir)) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // best effort; mkdir mode already applies to newly created directories
  }
}

function writeJsonAtomic(path: string, document: Record<string, unknown>): void {
  ensureParentDirectory(path);
  const content = JSON.stringify(document, null, 2) + "\n";
  const tmp = path + ".tmp-" + String(process.pid) + "-" + Math.random().toString(36).slice(2, 10);
  try {
    writeFileSync(tmp, content, { mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // best effort
    }
    renameSync(tmp, path);
    try {
      chmodSync(path, 0o600);
    } catch {
      // best effort
    }
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

export function saveVoiceConfig(path: string, config: VoiceEngineConfig): VoiceEngineConfig {
  const normalized = normalizeVoiceConfig(config);
  const existing = readVoiceConfigDocument(path);
  const merged = mergeConfigDocument(existing, normalized);
  writeJsonAtomic(path, merged);
  return normalized;
}

function mergeConfigDocument(
  existing: Record<string, unknown>,
  normalized: VoiceEngineConfig,
): Record<string, unknown> {
  const result = deepClone(existing);
  result.version = normalized.version;
  result.transcription_device = normalized.transcription_device;
  result.clean_up_what_i_say = normalized.clean_up_what_i_say;
  result.vocabulary = deepClone(normalized.vocabulary);
  result.vocabulary_boost = normalized.vocabulary_boost;
  result.history_retention = normalized.history_retention;

  const existingTranscription = isPlainObject(existing.transcription) ? existing.transcription : {};
  result.transcription = deepMerge(existingTranscription, normalized.transcription as Record<string, unknown>);
  const existingLabs = isPlainObject(existing.labs) ? existing.labs : {};
  result.labs = deepMerge(existingLabs, normalized.labs);
  const existingAudio = isPlainObject(existing.audio) ? existing.audio : {};
  result.audio = deepMerge(existingAudio, normalized.audio);

  const existingDp = isPlainObject(existing.dictation_processing) ? existing.dictation_processing : {};
  const mergedDp = deepClone(existingDp);
  for (const [key, value] of Object.entries(normalized.dictation_processing)) {
    mergedDp[key] = deepClone(value);
  }
  result.dictation_processing = mergedDp;
  return result;
}

export function updateVoiceConfig(
  path: string,
  updater: (config: VoiceEngineConfig) => VoiceEngineConfig,
): VoiceEngineConfig {
  const current = loadVoiceConfig(path);
  const next = updater(current);
  return saveVoiceConfig(path, next);
}
