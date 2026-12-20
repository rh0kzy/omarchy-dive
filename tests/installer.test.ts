import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");

function writeExec(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

function fakeEnv(base: string): string {
  const bin = join(base, "bin");
  writeExec(
    join(bin, "omarchy"),
    `#!/usr/bin/env bash
case "$1 $2" in
  "plugin validate") exit 0 ;;
  "plugin list") echo '[{"id":"rh0kzy.dive","name":"Omarchy Dive","kinds":["panel"],"enabled":true}]' ;;
  "plugin enable") exit 0 ;;
  *) exit 0 ;;
esac
`,
  );
  writeExec(
    join(bin, "systemctl"),
    `#!/usr/bin/env bash
if [[ -n \${SYSTEMCTL_LOG:-} ]]; then
  printf '%s\\n' "$*" >> "$SYSTEMCTL_LOG"
fi
exit 0
`,
  );
  for (const cmd of ["omarchy-shell", "omarchy-dock", "update-desktop-database", "omarchy-theme-set-icons"]) {
    writeExec(join(bin, cmd), "#!/usr/bin/env bash\nexit 0\n");
  }
  return bin;
}

function isExecutable(path: string): boolean {
  return (statSync(path).mode & 0o111) !== 0;
}

describe("installer migration", () => {
  test("migrates legacy config, removes old units, installs plugin and voice service, and migrates OpenCode MCP command", () => {
    const base = mkdtempSync(join(tmpdir(), "omarchy-dive-install-"));
    try {
      const home = join(base, "home");
      const configHome = join(base, "xdg-config");
      const dataHome = join(base, "xdg-data");
      const bin = fakeEnv(base);
      const systemctlLog = join(base, "systemctl.log");
      const voiceStub = join(base, "stubs", "omarchy-dive-voice");
      writeExec(voiceStub, "#!/usr/bin/env bash\nexit 0\n");
      // Stub bun so the CLI wrapper's migrate-hex call is logged, not executed.
      writeExec(
        join(home, ".local", "bin", "bun"),
        `#!/usr/bin/env bash
if [[ -n \${SYSTEMCTL_LOG:-} ]]; then
  printf 'cli %s\\n' "$*" >> "$SYSTEMCTL_LOG"
fi
exit 0
`,
      );
      mkdirSync(join(configHome, "opendive"), { recursive: true });
      writeFileSync(join(configHome, "opendive", "config.json"), JSON.stringify({ provider: "opencode", maxSteps: 12 }));
      mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
      writeFileSync(join(home, ".config", "systemd", "user", "opendive.service"), "old");
      mkdirSync(join(configHome, "opencode"), { recursive: true });
      const opencodeCfg = join(configHome, "opencode", "opencode.jsonc");
      writeFileSync(
        opencodeCfg,
        '{\n  // comment\n  "mcp": {\n    "servers": {\n      "opendive": { "type": "local", "command": [\n        "opendive",\n        "mcp"\n      ] }\n    }\n  }\n}\n',
      );
      const hexDir = join(dataHome, "hex");
      mkdirSync(hexDir, { recursive: true });
      const hexSettingsPath = join(hexDir, "settings.json");
      const hexSettings = JSON.stringify({ transcription: { model: "parakeet" } });
      writeFileSync(hexSettingsPath, hexSettings);
      const hexHistoryPath = join(hexDir, "history.json");
      const hexHistory = JSON.stringify([{ id: "hex-1", text: "hello", kind: "dictation" }]);
      writeFileSync(hexHistoryPath, hexHistory);
      mkdirSync(join(base, "run"), { recursive: true });
      const result = Bun.spawnSync(["bash", "scripts/install.sh"], {
        cwd: REPO,
        env: {
          ...process.env,
          HOME: home,
          XDG_CONFIG_HOME: configHome,
          XDG_DATA_HOME: dataHome,
          XDG_STATE_HOME: join(base, "state"),
          XDG_CACHE_HOME: join(base, "cache"),
          XDG_RUNTIME_DIR: join(base, "run"),
          OMARCHY_DIVE_VOICE_BIN: voiceStub,
          SYSTEMCTL_LOG: systemctlLog,
          PATH: bin + ":" + (process.env.PATH ?? ""),
        },
      });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      const stdout = result.stdout.toString();
      expect(stdout).toContain("Omarchy Dive sends screenshots + transcripts to your configured AI provider.");
      expect(stdout).toContain("omarchy-dive-voice.service");
      const migrated = JSON.parse(readFileSync(join(configHome, "omarchy", "dive.json"), "utf8"));
      expect(migrated.maxSteps).toBe(12);
      const mcpText = readFileSync(opencodeCfg, "utf8");
      expect(mcpText).toContain('"omarchy-dive"');
      expect(mcpText).toContain('"omarchy-dive": {');
      expect(mcpText).not.toMatch(/"opendive"\s*,\s*"mcp"/);
      expect(mcpText).not.toContain('"opendive"');
      const backups = readdirSync(join(configHome, "opencode")).filter((name) => name.startsWith("opencode.jsonc.bak."));
      expect(backups.length).toBeGreaterThan(0);
      expect(existsSync(join(home, ".config", "systemd", "user", "opendive.service"))).toBe(false);
      expect(existsSync(join(home, ".config", "systemd", "user", "omarchy-dive.service"))).toBe(true);
      const pluginDir = join(configHome, "omarchy", "plugins", "rh0kzy.dive");
      expect(existsSync(join(pluginDir, "manifest.json"))).toBe(true);
      expect(existsSync(join(pluginDir, "plugin", "Dive.qml"))).toBe(true);
      expect(existsSync(join(home, ".local", "bin", "omarchy-dive"))).toBe(true);
      expect(readFileSync(join(home, ".local", "share", "applications", "omarchy-dive.desktop"), "utf8")).toContain(
        "Exec=" + join(home, ".local", "bin", "omarchy-dive") + " listen",
      );
      const iconTemplate = join(home, ".config", "omarchy", "icons", "papercraft", "omarchy-dive.svg.tpl");
      expect(existsSync(iconTemplate)).toBe(true);
      expect(readFileSync(iconTemplate, "utf8")).toContain("{{ icon_main }}");
      expect(readFileSync(iconTemplate, "utf8")).toContain("{{ icon_main_end }}");
      expect(readFileSync(iconTemplate, "utf8")).not.toContain("<rect");
      const iconPath = join(home, ".local", "share", "icons", "hicolor", "scalable", "apps", "omarchy-dive.svg");
      expect(existsSync(iconPath)).toBe(true);
      const fallbackSvg = readFileSync(iconPath, "utf8");
      expect(fallbackSvg).toContain("#7d82d9");
      expect(fallbackSvg).toContain("#a499cc");
      expect(fallbackSvg).not.toContain("<rect");

      const voiceDest = join(home, ".local", "bin", "omarchy-dive-voice");
      expect(existsSync(voiceDest)).toBe(true);
      expect(isExecutable(voiceDest)).toBe(true);
      expect(readFileSync(voiceDest, "utf8")).toBe("#!/usr/bin/env bash\nexit 0\n");
      const voiceUnitPath = join(home, ".config", "systemd", "user", "omarchy-dive-voice.service");
      expect(existsSync(voiceUnitPath)).toBe(true);
      const voiceUnit = readFileSync(voiceUnitPath, "utf8");
      expect(voiceUnit).toContain(`ExecStart=${voiceDest} serve`);
      expect(voiceUnit).toContain(`Environment=HOME=${home}`);
      expect(voiceUnit).toContain(`Environment=XDG_CONFIG_HOME=${configHome}`);
      expect(voiceUnit).toContain(`Environment=XDG_DATA_HOME=${dataHome}`);
      expect(voiceUnit).toContain(`Environment=XDG_RUNTIME_DIR=${join(base, "run")}`);
      expect(voiceUnit).toContain("PartOf=graphical-session.target");
      expect(voiceUnit).toContain("After=graphical-session.target");
      expect(voiceUnit).toContain("Restart=on-failure");
      expect(voiceUnit).toContain("WantedBy=graphical-session.target");
      expect(voiceUnit).not.toContain("@VOICE_BIN@");
      expect(voiceUnit).not.toContain("@HOME@");
      expect(voiceUnit).not.toContain("@XDG_CONFIG_HOME@");
      expect(voiceUnit).not.toContain("@XDG_DATA_HOME@");
      expect(voiceUnit).not.toContain("@XDG_RUNTIME_ENV@");

      const log = readFileSync(systemctlLog, "utf8").split("\n");
      expect(log).toContain("--user daemon-reload");
      const migrate = log.findIndex((line) => line.startsWith("cli ") && line.includes("src/cli.ts voice migrate-hex"));
      const reload = log.indexOf("--user daemon-reload");
      const voiceEnable = log.indexOf("--user enable --now omarchy-dive-voice.service");
      const daemonEnable = log.indexOf("--user enable --now omarchy-dive.service");
      expect(migrate).toBeGreaterThanOrEqual(0);
      expect(reload).toBeGreaterThan(migrate);
      expect(voiceEnable).toBeGreaterThan(reload);
      expect(daemonEnable).toBeGreaterThan(voiceEnable);

      expect(readFileSync(hexSettingsPath, "utf8")).toBe(hexSettings);
      expect(readFileSync(hexHistoryPath, "utf8")).toBe(hexHistory);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("voice unit bakes default XDG config/data homes when XDG variables are unset", () => {
    const base = mkdtempSync(join(tmpdir(), "omarchy-dive-install-default-xdg-"));
    try {
      const home = join(base, "home");
      const bin = fakeEnv(base);
      const systemctlLog = join(base, "systemctl.log");
      const voiceStub = join(base, "stubs", "omarchy-dive-voice");
      writeExec(voiceStub, "#!/usr/bin/env bash\nexit 0\n");
      mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
      writeExec(
        join(home, ".local", "bin", "bun"),
        `#!/usr/bin/env bash
exit 0
`,
      );
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: home,
        OMARCHY_DIVE_VOICE_BIN: voiceStub,
        SYSTEMCTL_LOG: systemctlLog,
        PATH: bin + ":" + (process.env.PATH ?? ""),
      };
      delete env.XDG_CONFIG_HOME;
      delete env.XDG_DATA_HOME;
      delete env.XDG_STATE_HOME;
      delete env.XDG_CACHE_HOME;
      delete env.XDG_RUNTIME_DIR;
      const result = Bun.spawnSync(["bash", "scripts/install.sh"], { cwd: REPO, env });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      const voiceUnit = readFileSync(
        join(home, ".config", "systemd", "user", "omarchy-dive-voice.service"),
        "utf8",
      );
      expect(voiceUnit).toContain(`Environment=XDG_CONFIG_HOME=${join(home, ".config")}`);
      expect(voiceUnit).toContain(`Environment=XDG_DATA_HOME=${join(home, ".local", "share")}`);
      expect(voiceUnit).not.toContain("XDG_RUNTIME_DIR=");
      expect(voiceUnit).not.toContain("@XDG_RUNTIME_ENV@");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("fails clearly when the voice engine binary override is missing", () => {
    const base = mkdtempSync(join(tmpdir(), "omarchy-dive-install-missing-"));
    try {
      const home = join(base, "home");
      const bin = fakeEnv(base);
      mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
      const missingVoice = join(base, "missing-voice");
      const result = Bun.spawnSync(["bash", "scripts/install.sh"], {
        cwd: REPO,
        env: {
          ...process.env,
          HOME: home,
          XDG_CONFIG_HOME: join(base, "xdg-config"),
          XDG_DATA_HOME: join(base, "xdg-data"),
          XDG_STATE_HOME: join(base, "state"),
          XDG_CACHE_HOME: join(base, "cache"),
          OMARCHY_DIVE_VOICE_BIN: missingVoice,
          PATH: bin + ":" + (process.env.PATH ?? ""),
        },
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain("voice engine");
      expect(result.stderr.toString()).toContain(missingVoice);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("uninstall removes plugin, desktop entry, units, voice service/binary, and legacy files while keeping config and data", () => {
    const base = mkdtempSync(join(tmpdir(), "omarchy-dive-uninstall-"));
    try {
      const home = join(base, "home");
      const configHome = join(home, ".config");
      const bin = fakeEnv(base);
      const systemctlLog = join(base, "systemctl.log");
      mkdirSync(join(configHome, "omarchy", "plugins", "rh0kzy.dive"), { recursive: true });
      writeFileSync(join(configHome, "omarchy", "plugins", "rh0kzy.dive", "manifest.json"), "{}");
      mkdirSync(join(home, ".local", "share", "applications"), { recursive: true });
      writeFileSync(join(home, ".local", "share", "applications", "omarchy-dive.desktop"), "old");
      mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
      writeFileSync(join(home, ".config", "systemd", "user", "omarchy-dive.service"), "unit");
      writeFileSync(join(home, ".config", "systemd", "user", "omarchy-dive-voice.service"), "unit");
      writeExec(join(home, ".local", "bin", "omarchy-dive-voice"), "#!/usr/bin/env bash\nexit 0\n");
      mkdirSync(join(configHome, "omarchy"), { recursive: true });
      const voiceConfig = join(configHome, "omarchy", "dive-voice.json");
      writeFileSync(voiceConfig, '{"audio":{}}');
      mkdirSync(join(home, ".local", "share", "omarchy-dive"), { recursive: true });
      const historyPath = join(home, ".local", "share", "omarchy-dive", "history.json");
      writeFileSync(historyPath, "[]");
      mkdirSync(join(home, ".local", "share", "hex"), { recursive: true });
      const hexSettingsPath = join(home, ".local", "share", "hex", "settings.json");
      writeFileSync(hexSettingsPath, "{}");
      const result = Bun.spawnSync(["bash", "scripts/uninstall.sh"], {
        cwd: REPO,
        env: {
          ...process.env,
          HOME: home,
          XDG_CONFIG_HOME: configHome,
          SYSTEMCTL_LOG: systemctlLog,
          PATH: bin + ":" + (process.env.PATH ?? ""),
        },
      });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      expect(existsSync(join(configHome, "omarchy", "plugins", "rh0kzy.dive"))).toBe(false);
      expect(existsSync(join(home, ".local", "share", "applications", "omarchy-dive.desktop"))).toBe(false);
      expect(existsSync(join(home, ".config", "omarchy", "icons", "papercraft", "omarchy-dive.svg.tpl"))).toBe(false);
      expect(existsSync(join(home, ".local", "share", "icons", "hicolor", "scalable", "apps", "omarchy-dive.svg"))).toBe(false);
      expect(existsSync(join(home, ".config", "systemd", "user", "omarchy-dive.service"))).toBe(false);
      expect(existsSync(join(home, ".config", "systemd", "user", "omarchy-dive-voice.service"))).toBe(false);
      expect(existsSync(join(home, ".local", "bin", "omarchy-dive-voice"))).toBe(false);
      expect(existsSync(join(home, ".local", "bin", "omarchy-dive"))).toBe(false);
      expect(existsSync(voiceConfig)).toBe(true);
      expect(readFileSync(voiceConfig, "utf8")).toBe('{"audio":{}}');
      expect(existsSync(historyPath)).toBe(true);
      expect(existsSync(hexSettingsPath)).toBe(true);
      const log = readFileSync(systemctlLog, "utf8").split("\n");
      expect(log.some((line) => line.includes("--user disable --now") && line.includes("omarchy-dive-voice.service"))).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("engine build script", () => {
  function fakeEngineRepo(base: string): { repo: string; cargoLog: string; toolBin: string } {
    const repo = join(base, "fake-repo");
    mkdirSync(join(repo, "scripts"), { recursive: true });
    mkdirSync(join(repo, "engine"), { recursive: true });
    writeFileSync(join(repo, "engine", "Cargo.toml"), '[package]\nname = "omarchy-dive-voice"\n');
    const buildScript = join(repo, "scripts", "build-engine.sh");
    writeFileSync(buildScript, readFileSync(join(REPO, "scripts", "build-engine.sh")));
    chmodSync(buildScript, 0o755);
    const toolBin = join(base, "tool-bin");
    const cargoLog = join(base, "cargo.log");
    writeExec(join(toolBin, "cmake"), "#!/usr/bin/env bash\nexit 0\n");
    writeExec(
      join(toolBin, "cargo"),
      `#!/usr/bin/env bash
{
  printf 'ARGS=%s\\n' "$*"
  printf 'CMAKE_ARGS=%s\\n' "\${CMAKE_ARGS:-}"
  printf 'TRANSCRIBE_CMAKE_ARGS=%s\\n' "\${TRANSCRIBE_CMAKE_ARGS:-}"
} >> "$CARGO_LOG"
manifest=""
prev=""
for arg in "$@"; do
  if [[ "$prev" == "--manifest-path" ]]; then manifest="$arg"; fi
  prev="$arg"
done
if [[ -n "$manifest" ]]; then
  target="$(dirname "$manifest")/target/release"
  mkdir -p "$target"
  printf '#!/usr/bin/env bash\\nexit 0\\n' > "$target/omarchy-dive-voice"
  chmod +x "$target/omarchy-dive-voice"
fi
exit 0
`,
    );
    return { repo, cargoLog, toolBin };
  }

  test("builds with Hex CMake flags, supports CPU-only, skip, and override", () => {
    const base = mkdtempSync(join(tmpdir(), "omarchy-dive-build-"));
    try {
      const { repo, cargoLog, toolBin } = fakeEngineRepo(base);
      const script = join(repo, "scripts", "build-engine.sh");
      const binary = join(repo, "engine", "target", "release", "omarchy-dive-voice");
      const env = { ...process.env, PATH: toolBin + ":" + (process.env.PATH ?? ""), CARGO_LOG: cargoLog };
      delete env.OMARCHY_DIVE_VOICE_BIN;
      delete env.OMARCHY_DIVE_ENGINE_SKIP_BUILD;
      delete env.OMARCHY_DIVE_ENGINE_CPU_ONLY;

      const first = Bun.spawnSync(["bash", script], { cwd: repo, env });
      expect(first.exitCode, first.stderr.toString()).toBe(0);
      expect(first.stdout.toString().trim()).toBe(binary);
      expect(existsSync(binary)).toBe(true);
      const firstLog = readFileSync(cargoLog, "utf8");
      expect(firstLog).toContain(`ARGS=build --release --manifest-path ${join(repo, "engine", "Cargo.toml")}`);
      expect(firstLog).toContain("CMAKE_ARGS=-DGGML_VULKAN_SHADER_TYPES=f32,f16,q8_0,q5_0 -DGGML_VULKAN_MUL_MAT_ID=OFF");
      expect(firstLog).toContain("TRANSCRIBE_CMAKE_ARGS=-DGGML_NATIVE=OFF -DTRANSCRIBE_USE_SYSTEM_BLAS=OFF");
      expect(firstLog).not.toContain("--no-default-features");

      writeFileSync(cargoLog, "");
      const cpuOnly = Bun.spawnSync(["bash", script], {
        cwd: repo,
        env: { ...env, OMARCHY_DIVE_ENGINE_CPU_ONLY: "1" },
      });
      expect(cpuOnly.exitCode, cpuOnly.stderr.toString()).toBe(0);
      expect(readFileSync(cargoLog, "utf8")).toContain("--no-default-features");

      writeFileSync(cargoLog, "");
      const skipped = Bun.spawnSync(["bash", script], {
        cwd: repo,
        env: { ...env, OMARCHY_DIVE_ENGINE_SKIP_BUILD: "1" },
      });
      expect(skipped.exitCode, skipped.stderr.toString()).toBe(0);
      expect(skipped.stdout.toString().trim()).toBe(binary);
      expect(readFileSync(cargoLog, "utf8")).toBe("");

      writeFileSync(cargoLog, "");
      rmSync(binary);
      const forcedBuild = Bun.spawnSync(["bash", script], {
        cwd: repo,
        env: { ...env, OMARCHY_DIVE_ENGINE_SKIP_BUILD: "1" },
      });
      expect(forcedBuild.exitCode, forcedBuild.stderr.toString()).toBe(0);
      expect(readFileSync(cargoLog, "utf8")).not.toBe("");

      const override = join(base, "custom", "voice");
      writeExec(override, "#!/usr/bin/env bash\nexit 0\n");
      writeFileSync(cargoLog, "");
      const overridden = Bun.spawnSync(["bash", script], {
        cwd: repo,
        env: { ...env, OMARCHY_DIVE_VOICE_BIN: override },
      });
      expect(overridden.exitCode, overridden.stderr.toString()).toBe(0);
      expect(overridden.stdout.toString().trim()).toBe(override);
      expect(readFileSync(cargoLog, "utf8")).toBe("");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("prints Arch prerequisites when build tools are missing", () => {
    const base = mkdtempSync(join(tmpdir(), "omarchy-dive-build-missing-"));
    try {
      const { repo } = fakeEngineRepo(base);
      const isolatedBin = join(base, "only-cmake");
      mkdirSync(isolatedBin, { recursive: true });
      writeExec(join(isolatedBin, "cmake"), "#!/usr/bin/env bash\nexit 0\n");
      for (const cmd of ["cat", "dirname", "readlink"]) {
        const resolved = Bun.which(cmd);
        expect(resolved).not.toBeNull();
        symlinkSync(resolved!, join(isolatedBin, cmd));
      }
      const bashPath = Bun.which("bash");
      expect(bashPath).not.toBeNull();
      const env = { ...process.env, PATH: isolatedBin, HOME: base };
      delete env.OMARCHY_DIVE_VOICE_BIN;
      delete env.OMARCHY_DIVE_ENGINE_SKIP_BUILD;
      delete env.OMARCHY_DIVE_ENGINE_CPU_ONLY;
      const result = Bun.spawnSync([bashPath!, join(repo, "scripts", "build-engine.sh")], {
        cwd: repo,
        env,
      });
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain("cargo");
      expect(result.stderr.toString()).toContain("rust");
      expect(result.stderr.toString()).toContain("vulkan-headers");
      expect(result.stderr.toString()).toContain("spirv-headers");
      expect(result.stderr.toString()).toContain("shaderc");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
