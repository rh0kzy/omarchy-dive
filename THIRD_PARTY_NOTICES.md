# Third-Party Notices

Omarchy Dive's own source is licensed under the root [`LICENSE`](LICENSE)
(MIT). The `engine/` Rust crate is adapted from Hex under the MIT license
below and keeps Hex's attribution in [`engine/LICENSE.hex`](engine/LICENSE.hex)
and [`engine/UPSTREAM.md`](engine/UPSTREAM.md).

Omarchy Dive does **not** ship or commit model weights, engine binaries, or
native speech-model artifacts. The voice engine downloads models on demand
under their own licenses listed below, and verifies pinned sizes and SHA-256
digests before use. Upstream license metadata is also shown with each model
download.

## Hex (voice engine source)

The local voice engine (`engine/`, binary `omarchy-dive-voice`) is adapted
from Hex, version 3.9.0, commit
`13901d721779c2f3f61764520f1e4f24e94a5374`:
https://github.com/anomalyco/hex (Copyright (c) 2026 Christopher Langton).
A copy of Hex's license is included at `engine/LICENSE.hex`.

```
MIT License

Copyright (c) 2026 Christopher Langton

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

The same MIT terms apply to Omarchy Dive's modifications and adaptations in
`engine/`.

## transcribe.cpp and ggml

- **transcribe.cpp** 0.6.0 (MIT), pinned at
  https://github.com/anomalyco/transcribe.cpp/tree/e5570b1e4584eacfb075d245366dc22a940e0f6e
  (fork of https://github.com/handy-computer/transcribe.cpp), statically
  linked through the `transcribe-cpp` / `transcribe-cpp-sys` crates. It
  vendors **ggml** (MIT), the **Silero VAD runtime code** (MIT), and miniz
  (MIT). Its `THIRD-PARTY-LICENSES.md` is the authority for those terms.
- **ggml** (MIT), the tensor library behind `transcribe.cpp`:
  https://github.com/ggml-org/ggml

The MIT license text above applies to transcribe.cpp, ggml and the vendored
runtime code, with copyright retained by their respective authors.

## Silero VAD v6.2

Silero VAD v6.2 by Silero (`snakers4/silero-vad`,
https://github.com/snakers4/silero-vad), MIT License, converted to GGUF by
handy-computer:
https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/tree/a9b2d61c20ae4ddf3644edb34969e8185a485448

The engine downloads `silero-vad-v6.2-F32.gguf` on demand and does not ship
the weights. License: https://opensource.org/license/mit (MIT text above).

## Cleanup Tagger

Hex's cleanup tagger (`CleanupTaggerV3.1`) is fine-tuned from Answer.AI's
**ModernBERT** (`ModernBERT-base`,
https://huggingface.co/answerdotai/ModernBERT-base), which is licensed under
the Apache License 2.0. The ONNX bundle (`HexCleanupTagger-3-onnx.zip`) is
downloaded on demand from
https://github.com/anomalyco/hex/releases/tag/model-cleanup-tagger-3 (tag
`model-cleanup-tagger-3`) into `cleanup-v3/`; the weights are not shipped in
this repository.

License: Apache-2.0 — https://www.apache.org/licenses/LICENSE-2.0
Licensed under the Apache License, Version 2.0 (the "License"); you may not
use the files except in compliance with the License. You may obtain a copy of
the License at the URL above. Unless required by applicable law or agreed to
in writing, software distributed under the License is distributed on an "AS
IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
implied.

## Downloaded speech models

The engine exposes Hex's GGUF speech-model catalog (21 entries; macOS-only
Apple Speech is excluded). Each model is downloaded on demand from its pinned
Hugging Face repository, verified by size and SHA-256, and never committed or
bundled. Model licenses are the upstream terms listed here and in the model
metadata; consult the upstream repository for full terms and attribution
notices.

| Model family / catalog entries | Origin | License |
|---|---|---|
| Parakeet Unified English (default; `parakeet_unified_en`) | NVIDIA Parakeet Unified English 0.6B, GGUF by handy-computer (`handy-computer/parakeet-unified-en-0.6b-gguf`) | [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/) |
| Parakeet v2 / v3 (`parakeet_v2`, `parakeet_v3`) | NVIDIA Parakeet TDT 0.6B v2 / v3, GGUF by handy-computer (`handy-computer/parakeet-tdt-0.6b-v2-gguf`, `handy-computer/parakeet-tdt-0.6b-v3-gguf`) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode.en) |
| Parakeet Ultra, Fluid Speech Pro | Moondream / FluidVoice derivatives of Parakeet, GGUF by handy-computer / TalkMate | CC BY 4.0 |
| Orukeet | Oruk AI (based on NVIDIA Parakeet TDT 0.6B v3), GGUF by handy-computer | CC BY-SA 4.0 |
| Underdog Bark 3.0 Pro / Clean | Conway Research (Parakeet TDT 0.6B v3 fine-tunes), GGUF by joshthomasdev | CC BY 4.0 |
| Whisper large-v3-turbo, GigaAM v3 | OpenAI / ai-sage, GGUF by handy-computer | MIT |
| Qwen3-ASR 0.6B / 1.7B, QwenCleo-ASR 1.7B | Alibaba Qwen / Mohammed Aly, GGUF conversions | Apache-2.0 |
| ivrit.ai Whisper, Cohere Transcribe, NB/KB-Whisper, Granite Speech | Respective upstream authors, GGUF conversions | Apache-2.0 |
| Nemotron 3.5 ASR | NVIDIA, GGUF by handy-computer | OpenMDW-1.1 |

Full per-model download URLs and notices are reproduced in
[Hex's THIRD_PARTY_NOTICES](https://github.com/anomalyco/hex/blob/13901d721779c2f3f61764520f1e4f24e94a5374/THIRD_PARTY_NOTICES.md);
each downloaded model's upstream repository remains authoritative for its
license and attribution terms.

## Rust crates and native dependencies

The engine's Rust dependencies are pinned in `engine/Cargo.lock` and each
keeps its own license (predominantly MIT/Apache-2.0). MPL-2.0 crates (for
example `symphonia` for audio decoding) are made available in source form via
crates.io in accordance with MPL-2.0 section 3.2. Native audio and ML
libraries pulled in by those crates and by `transcribe.cpp` retain their
upstream notices; see the linked upstream `THIRD-PARTY-LICENSES.md` above.
