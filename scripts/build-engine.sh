#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
BINARY="$REPO_DIR/engine/target/release/omarchy-dive-voice"

print_prerequisites() {
  cat >&2 <<'EOF'
Install the Arch Linux build prerequisites:
  sudo pacman -S --needed rust cmake clang vulkan-headers spirv-headers shaderc
CPU-only build (skips Vulkan): OMARCHY_DIVE_ENGINE_CPU_ONLY=1 scripts/build-engine.sh
Or use an existing binary: OMARCHY_DIVE_VOICE_BIN=/path/to/omarchy-dive-voice bash scripts/install.sh
EOF
}

if [[ -n ${OMARCHY_DIVE_VOICE_BIN:-} ]]; then
  if [[ ! -x $OMARCHY_DIVE_VOICE_BIN ]]; then
    echo "omarchy-dive: OMARCHY_DIVE_VOICE_BIN is not executable: $OMARCHY_DIVE_VOICE_BIN" >&2
    exit 1
  fi
  echo "$OMARCHY_DIVE_VOICE_BIN"
  exit 0
fi

if [[ ${OMARCHY_DIVE_ENGINE_SKIP_BUILD:-} == 1 && -x $BINARY ]]; then
  echo "$BINARY"
  exit 0
fi

missing=()
if ! command -v cargo >/dev/null 2>&1; then
  missing+=(cargo)
fi
if ! command -v cmake >/dev/null 2>&1; then
  missing+=(cmake)
fi
if (( ${#missing[@]} > 0 )); then
  echo "omarchy-dive: missing voice engine build tools: ${missing[*]}" >&2
  print_prerequisites
  exit 1
fi

if [[ ! -f $REPO_DIR/engine/Cargo.toml ]]; then
  echo "omarchy-dive: voice engine source is missing: $REPO_DIR/engine/Cargo.toml" >&2
  exit 1
fi

# Hex's pinned transcribe.cpp / Vulkan shader flags.
export CMAKE_ARGS="-DGGML_VULKAN_SHADER_TYPES=f32,f16,q8_0,q5_0 -DGGML_VULKAN_MUL_MAT_ID=OFF"
export TRANSCRIBE_CMAKE_ARGS="-DGGML_NATIVE=OFF -DTRANSCRIBE_USE_SYSTEM_BLAS=OFF"

cargo_args=(build --release --manifest-path "$REPO_DIR/engine/Cargo.toml")
if [[ ${OMARCHY_DIVE_ENGINE_CPU_ONLY:-} == 1 ]]; then
  cargo_args+=(--no-default-features)
fi

if ! cargo "${cargo_args[@]}"; then
  echo "omarchy-dive: voice engine build failed" >&2
  print_prerequisites
  exit 1
fi

if [[ ! -x $BINARY ]]; then
  echo "omarchy-dive: build finished but binary is missing: $BINARY" >&2
  exit 1
fi

echo "$BINARY"
