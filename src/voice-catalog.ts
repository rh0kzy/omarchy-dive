// Static mirror of the Hex 3.9.0 model catalog artifacts.
// These values must match `engine/src/models/artifacts.rs` (and the Silero
// speech detector artifact in Hex's `src/transcription/models.rs`). Keep the
// ids in sync with `TranscriptionModelId::as_str` in
// `engine/src/models/definitions.rs`.

export interface VoiceCatalogEntry {
  id: string;
  name: string;
  filename: string;
  storedAs?: string;
  bytes: number;
  sha256: string;
}

export interface CleanupArtifact {
  tag: string;
  asset: string;
  bytes: number;
  sha256: string;
  root: string;
  name: string;
  requiredFiles: string[];
}

export const CLEANUP_V3_ARTIFACT: CleanupArtifact = {
  tag: "model-cleanup-tagger-3",
  asset: "HexCleanupTagger-3-onnx.zip",
  bytes: 26_975_342,
  sha256: "e8e468e3e36b45a0c62f6aab136a49ecb0de451e43690f02bffe5303140c42ce",
  root: "cleanup-v3",
  name: "HexCleanupTagger-3-onnx",
  requiredFiles: ["runtime.json", "tokenizer.json", "cleanup_tagger_v3.int8.onnx"],
};

export const VOICE_CATALOG: VoiceCatalogEntry[] = [
  {
    id: "parakeet_unified_en",
    name: "Parakeet Unified English",
    filename: "parakeet-unified-en-0.6b-Q8_0.gguf",
    bytes: 731_357_568,
    sha256: "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795",
  },
  {
    id: "parakeet_v2",
    name: "Parakeet v2",
    filename: "parakeet-tdt-0.6b-v2-Q8_0.gguf",
    bytes: 729_574_912,
    sha256: "f0d0e99cebb6d3b83f1f7069b82b5d3c2e39a54545b0da039cb4bafd9c4e5caa",
  },
  {
    id: "parakeet_v3",
    name: "Parakeet v3",
    filename: "parakeet-tdt-0.6b-v3-Q8_0.gguf",
    bytes: 739_508_576,
    sha256: "5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7",
  },
  {
    id: "orukeet",
    name: "Orukeet",
    filename: "orukeet-Q8_0.gguf",
    bytes: 739_508_704,
    sha256: "68cd64b2a6c3c747f0a9f109884ed75b277c266c0fb8e5888c5a9f4d824fb9f7",
  },
  {
    id: "fluid_speech_pro",
    name: "Fluid Speech Pro",
    filename: "fluid-speech-pro-Q8_0.gguf",
    bytes: 741_819_456,
    sha256: "c3848e98e1c54add4ff425e183b1f8cdb2a54ba6d576d08b07a07855634d693c",
  },
  {
    id: "whisper_large_v3_turbo",
    name: "Whisper large-v3-turbo",
    filename: "whisper-large-v3-turbo-Q8_0.gguf",
    bytes: 886_381_824,
    sha256: "d5e65f2b0828802ae2c231673d31982cebe3a778c95d9494a9f3efee6bd17448",
  },
  {
    id: "qwen3_asr06_b",
    name: "Qwen3-ASR 0.6B",
    filename: "Qwen3-ASR-0.6B-Q8_0.gguf",
    bytes: 850_423_456,
    sha256: "f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8",
  },
  {
    id: "qwen3_asr_1_7b",
    name: "Qwen3-ASR 1.7B",
    filename: "Qwen3-ASR-1.7B-Q8_0.gguf",
    bytes: 2_185_030_624,
    sha256: "9a0d81792dfea2d5f278b8a63deb3ea6e02139ce42c2301f32ea19c4f77526b7",
  },
  {
    id: "qwencleo_asr_1_7b",
    name: "QwenCleo-ASR 1.7B",
    filename: "QwenCleo-ASR-1.7B-Q8_0.gguf",
    bytes: 2_185_030_816,
    sha256: "43bae9d5d7a26684b4a0faf1abc6e872b5825cc9147dbb7200da9ff4c5d12f87",
  },
  {
    id: "ivrit_whisper_large_v3_turbo",
    name: "ivrit.ai Whisper large-v3-turbo",
    filename: "ivrit-whisper-large-v3-turbo-Q8_0.gguf",
    bytes: 886_381_536,
    sha256: "23756afa3d3c52cd3cb55e259c8373373eba6d19c3858a67531ba2772b7f272f",
  },
  {
    id: "cohere_transcribe",
    name: "Cohere Transcribe",
    filename: "cohere-transcribe-03-2026-Q8_0.gguf",
    bytes: 2_410_655_232,
    sha256: "931916663432fd895423a4291a8400221802b288967ca2d435fc5e3141c9e71e",
  },
  {
    id: "cohere_transcribe_2",
    name: "Cohere Transcribe 2",
    filename: "cohere-transcribe-2.0-Q8_0.gguf",
    bytes: 2_352_361_856,
    sha256: "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca",
  },
  {
    id: "cohere_transcribe_2_nano",
    name: "Cohere Transcribe 2 Nano",
    filename: "cohere-transcribe-2.0-nano-Q8_0.gguf",
    bytes: 527_797_280,
    sha256: "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89",
  },
  {
    id: "underdog_bark_3_pro",
    name: "Underdog Bark 3.0 Pro",
    filename: "underdog-bark-3.0-pro-Q8_0.gguf",
    bytes: 739_508_480,
    sha256: "472d151cc1546bd30629c4c25df3a8e555e8990845843ddafe76800c640e9865",
  },
  {
    id: "underdog_bark_3_clean",
    name: "Underdog Bark 3.0 Clean",
    filename: "underdog-bark-3.0-clean-Q8_0.gguf",
    bytes: 739_508_480,
    sha256: "42ec2f70a3d14842e322391baf5186b2829f271cc7e396aed25580135ae46fae",
  },
  {
    id: "parakeet_ultra",
    name: "Parakeet Ultra",
    filename: "parakeet-ultra-Q8_0.gguf",
    bytes: 740_363_168,
    sha256: "007a59761e9258779f189df396b50d12b83bb5b79e66df4b955c230d2f2a0a59",
  },
  {
    id: "nemotron_3_5_asr",
    name: "Nemotron 3.5 ASR",
    filename: "nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf",
    bytes: 751_094_240,
    sha256: "b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c",
  },
  {
    id: "gigaam_v3",
    name: "GigaAM v3",
    filename: "gigaam-v3-e2e-rnnt-Q8_0.gguf",
    bytes: 273_724_832,
    sha256: "78d63b47723b7f8d78c6113a6ef983b5a86e2a86f6c273e1f5cb6967b1c4467a",
  },
  {
    id: "nb_whisper_medium",
    name: "NB-Whisper Medium",
    filename: "ggml-model-q5_0.bin",
    bytes: 539_212_484,
    sha256: "18733de634af639a43b0f8c5f5a2ea0920de4c5b32a5570ec130981581c0e5e7",
  },
  {
    id: "kb_whisper_medium",
    name: "KB-Whisper Medium",
    filename: "ggml-model-q5_0.bin",
    storedAs: "kb-whisper-medium-q5_0.bin",
    bytes: 539_212_484,
    sha256: "7f8762e0ade9e0073674c0d5acae942a0b1ea98add9baa008ee89c94eaba43d0",
  },
  {
    id: "granite_speech_5",
    name: "Granite Speech 5.0",
    filename: "granite-speech-5.0-470m-turboctc-multilingual-Q8_0.gguf",
    bytes: 505_663_136,
    sha256: "f3efdc05b85b3a764bb5bb7022e69f61cafcecc11605c881c6396a6ed07ec91b",
  },
  {
    id: "silero_vad",
    name: "Silero VAD",
    filename: "silero-vad-v6.2-F32.gguf",
    bytes: 1_241_056,
    sha256: "0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6",
  },
];
