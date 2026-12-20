import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");

function readRepoFile(relativePath: string): string {
  const path = join(REPO, relativePath);
  expect(existsSync(path), relativePath + " should exist").toBe(true);
  return readFileSync(path, "utf8");
}

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...sourceFiles(path));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(path);
    }
  }
  return files;
}

function fencedBlocks(markdown: string, language: string): string[] {
  const blocks: string[] = [];
  const pattern = new RegExp("```" + language + "\\n([\\s\\S]*?)\\n```", "g");
  let match: RegExpExecArray | null = pattern.exec(markdown);
  while (match !== null) {
    blocks.push(match[1]);
    match = pattern.exec(markdown);
  }
  return blocks;
}

const OLD_COMMAND_REQUIREMENTS = [
  /\bhex\s+dictation\b/i,
  /\bhex\s+status\b/i,
  /\bhex\s+transcribe\b/i,
  /omarchy default dictation/,
];

describe("voice engine documentation", () => {
  test("README documents the local voice engine and no longer requires Hex or parec", () => {
    const readme = readRepoFile("README.md");
    for (const pattern of OLD_COMMAND_REQUIREMENTS) {
      expect(readme, "README should not contain " + String(pattern)).not.toMatch(pattern);
    }
    expect(readme).not.toContain("**parec**");
    expect(readme).not.toContain("pulseaudio-utils");
    expect(readme).not.toContain("set as Omarchy dictation backend");
    expect(readme).toContain("local voice engine");
    expect(readme).toContain("omarchy-dive-voice");
    expect(readme).toContain("omarchy-dive voice");
    expect(readme).toContain("scripts/build-engine.sh");
    expect(readme).toContain("OMARCHY_DIVE_VOICE_BIN");
    expect(readme).toContain("dive-voice.json");
    expect(readme).toContain("migrate-hex");
    expect(readme).toContain("THIRD_PARTY_NOTICES.md");
    expect(readme).toContain("engine/");
    expect(readme).toContain("vulkan-headers");
    expect(readme).toContain("spirv-headers");
    expect(readme).toContain("shaderc");
    expect(readme).toContain("Meetings");
    expect(readme).toContain("Annotate");
    expect(readme).toContain("macOS");
    expect(readme).toContain("Windows");
    expect(readme).toContain("app/window");
    expect(readme).toContain("Silero VAD");
    expect(readme).toContain("Cleanup Tagger");
    expect(readme).toContain("Parakeet");
  });

  test("user-facing guidance and docs describe the local voice engine accurately", () => {
    const cli = readRepoFile("src/cli.ts");
    expect(cli).not.toMatch(/\bHex dictation\b/i);
    expect(cli).toContain("Toggle voice dictation");

    const install = readRepoFile("scripts/install.sh");
    expect(install).not.toMatch(/\bHex listening\b/i);

    const doctor = readRepoFile("src/doctor.ts");
    expect(doctor).not.toMatch(/cleanup model not installed \(run omarchy-dive voice model install/);
    expect(doctor).toContain("/models/cleanup-v3/prepare");

    const transcriber = readRepoFile("engine/src/transcription/local_transcriber.rs");
    expect(transcriber).not.toContain("cargo run -- model install");
    expect(transcriber).toContain("omarchy-dive voice model install");

    const installRust = readRepoFile("engine/src/models/install.rs");
    expect(installRust).not.toContain("Open Settings");
    expect(installRust).toContain("omarchy-dive voice model install");

    const readme = readRepoFile("README.md");
    expect(readme).not.toContain("copies or hardlinks");
    expect(readme).toContain("apply <file\\|->");
    expect(readme).toContain("`spoken_symbols`");
  });

  test("installer script has no Hex or parec runtime requirement", () => {
    const install = readRepoFile("scripts/install.sh");
    for (const pattern of OLD_COMMAND_REQUIREMENTS) {
      expect(install, "scripts/install.sh should not contain " + String(pattern)).not.toMatch(pattern);
    }
    expect(install).not.toMatch(/\b(?:command\s+-v|which|pgrep|pkill)\s+parec\b/);
  });

  test("README JSON examples parse and the dive-voice example uses mode objects", () => {
    const readme = readRepoFile("README.md");
    const blocks = fencedBlocks(readme, "json");
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    const parsed = blocks.map((block) => JSON.parse(block) as Record<string, unknown>);
    const voice = parsed.find((entry) => Object.prototype.hasOwnProperty.call(entry, "dictation_processing"));
    expect(voice).toBeDefined();
    const processing = voice?.dictation_processing as { default_mode?: unknown; modes?: unknown };
    expect(processing && typeof processing).toBe("object");
    expect(Array.isArray(processing.modes)).toBe(true);
    expect(processing.default_mode !== null && typeof processing.default_mode).toBe("object");
    const defaultMode = processing.default_mode as { name?: unknown };
    expect(typeof defaultMode.name).toBe("string");
    expect(defaultMode.name).toBe("Global");
    expect(readme).toContain("/models/cleanup-v3/prepare");
  });

  test("THIRD_PARTY_NOTICES covers Hex, transcribe.cpp, Silero, cleanup tagger and model licenses", () => {
    const notices = readRepoFile("THIRD_PARTY_NOTICES.md");
    expect(notices).toContain("Christopher Langton");
    expect(notices).not.toContain("Upstream license metadata is also shown with each model download");
    expect(notices).toContain("upstream repository");
    expect(notices).toContain("MIT License");
    expect(notices).toContain("anomalyco/hex");
    expect(notices).toContain("13901d721779c2f3f61764520f1e4f24e94a5374");
    expect(notices).toContain("transcribe.cpp");
    expect(notices).toContain("ggml");
    expect(notices).toContain("Silero");
    expect(notices).toContain("Cleanup Tagger");
    expect(notices).toContain("Apache-2.0");
    expect(notices).toContain("ModernBERT");
    expect(notices).toContain("NVIDIA Open Model License");
    expect(notices).toContain("CC BY 4.0");
    expect(notices).toContain("downloaded");
    expect(notices).toContain("engine/LICENSE.hex");
  });

  test("engine/UPSTREAM.md records the Hex commit, version, license and divergence rules", () => {
    const upstream = readRepoFile("engine/UPSTREAM.md");
    expect(upstream).toContain("13901d721779c2f3f61764520f1e4f24e94a5374");
    expect(upstream).toContain("3.9.0");
    expect(upstream).toContain("MIT");
    expect(upstream).toContain("anomalyco/hex");
    expect(upstream).toContain("engine/LICENSE.hex");
    expect(upstream).toContain("transcribe.cpp");
  });

  test("engine/LICENSE.hex carries the Hex MIT license and copyright", () => {
    const license = readRepoFile("engine/LICENSE.hex");
    expect(license).toContain("MIT License");
    expect(license).toContain("Copyright (c) 2026 Christopher Langton");
    expect(license).toContain("Permission is hereby granted, free of charge");
  });

  test("package scripts expose engine build and test commands", () => {
    const pkg = JSON.parse(readRepoFile("package.json")) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.test).toBe("bun test");
    expect(pkg.scripts?.doctor).toBe("bun run src/cli.ts doctor");
    expect(pkg.scripts?.daemon).toBe("bun run src/cli.ts daemon");
    expect(pkg.scripts?.["engine:build"]).toBe("bash scripts/build-engine.sh");
    expect(pkg.scripts?.["test:engine"]).toBe("cargo test --manifest-path engine/Cargo.toml");
  });

  test(".gitignore excludes engine build output", () => {
    expect(readRepoFile(".gitignore")).toContain("engine/target/");
  });

  test("operational docs describe the local engine and migration instead of Hex dependency", () => {
    const pitch = readRepoFile("docs/upstream-pitch.md");
    expect(pitch).toContain("local voice engine");
    expect(pitch).toContain("migrat");
    expect(pitch).not.toContain("Hex/parec");

    const guide = readRepoFile("docs/omarchy-guide.md");
    expect(guide).toContain("omarchy-dive-voice");
    expect(guide).toContain("local voice engine");
    expect(guide).not.toContain("keep Hex");
    expect(guide).not.toContain("`parec` VAD auto-stop");

    const e2e = readRepoFile("docs/e2e.md");
    expect(e2e).toContain("omarchy-dive-voice");
    expect(e2e).toContain("local voice engine");
    expect(e2e).toContain("migrate-hex");
  });

  test("approved design spec stays marked approved", () => {
    const spec = readRepoFile("docs/superpowers/specs/2026-12-18-absorb-hex-voice-design.md");
    expect(spec).toMatch(/^Status: approved/m);
  });

  test("once removed, daemon sources no longer import the Hex or mic adapters", () => {
    if (existsSync(join(REPO, "src", "hex.ts")) || existsSync(join(REPO, "src", "mic.ts"))) return;
    for (const file of sourceFiles(join(REPO, "src"))) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/from\s+["']\.\/(?:hex|mic)["']/);
    }
  });
});
