import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const PLUGIN_ID = "io.github.rh0kzy.omarchy-dive";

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
log() {
  if [[ -n "\${OMARCHY_LOG:-}" ]]; then printf '%s\\n' "$*" >> "$OMARCHY_LOG"; fi
  if [[ -n "\${ORDER_LOG:-}" ]]; then printf 'omarchy %s\\n' "$*" >> "$ORDER_LOG"; fi
}
case "$1 $2" in
  "plugin validate") exit 0 ;;
  "plugin list")
    if [[ -n "\${FAKE_PLUGIN_ADDED_FILE:-}" && -f "$FAKE_PLUGIN_ADDED_FILE" ]]; then
      echo '[{"id":"io.github.rh0kzy.omarchy-dive","name":"Omarchy Dive","kinds":["panel","service"],"enabled":true}]'
    else
      echo '[]'
    fi
    ;;
  "plugin add")
    log "plugin $*"
    [[ -n "\${FAKE_PLUGIN_ADDED_FILE:-}" ]] && touch "$FAKE_PLUGIN_ADDED_FILE"
    exit 0
    ;;
  "plugin enable")
    log "plugin $*"
    exit 0
    ;;
  "plugin remove")
    log "plugin $*"
    exit 0
    ;;
  "plugin disable")
    log "plugin $*"
    exit 0
    ;;
  *) exit 0 ;;
esac
`,
  );
  writeExec(
    join(bin, "systemctl"),
    `#!/usr/bin/env bash
if [[ -n "\${SYSTEMCTL_LOG:-}" ]]; then
  printf '%s\\n' "$*" >> "$SYSTEMCTL_LOG"
fi
if [[ -n "\${ORDER_LOG:-}" ]]; then
  printf 'systemctl %s\\n' "$*" >> "$ORDER_LOG"
fi
exit 0
`,
  );
  for (const cmd of ["omarchy-shell", "omarchy-dock", "update-desktop-database", "omarchy-theme-set-icons"]) {
    writeExec(join(bin, cmd), "#!/usr/bin/env bash\nexit 0\n");
  }
  return bin;
}

function runInstaller(base: string, args: string[] = [], extraEnv: Record<string, string> = {}) {
  const home = join(base, "home");
  const configHome = join(base, "xdg-config");
  const bin = fakeEnv(base);
  return Bun.spawnSync(["bash", "scripts/install.sh", ...args], {
    cwd: REPO,
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: configHome,
      XDG_STATE_HOME: join(base, "state"),
      OMARCHY_LOG: join(base, "omarchy.log"),
      SYSTEMCTL_LOG: join(base, "systemctl.log"),
      ORDER_LOG: join(base, "order.log"),
      FAKE_PLUGIN_ADDED_FILE: join(base, "plugin-added"),
      PATH: bin + ":" + (process.env.PATH ?? ""),
      ...extraEnv,
    },
  });
}

describe("installer", () => {
  test("installs missing plugin via omarchy plugin add, adds desktop integration, cleans legacy, and leaves user config untouched", () => {
    const base = mkdtempSync(join(tmpdir(), "omarchy-dive-install-"));
    try {
      const home = join(base, "home");
      const configHome = join(base, "xdg-config");
      mkdirSync(join(configHome, "opendive"), { recursive: true });
      writeFileSync(join(configHome, "opendive", "config.json"), JSON.stringify({ provider: "opencode", maxSteps: 12 }));
      mkdirSync(join(home, ".config", "omarchy", "icons", "papercraft"), { recursive: true });
      mkdirSync(join(home, ".config", "omarchy", "icons", "arcade"), { recursive: true });
      mkdirSync(join(home, ".config", "systemd", "user", "omarchy-dive-voice.service.d"), { recursive: true });
      writeFileSync(join(home, ".config", "systemd", "user", "omarchy-dive-voice.service"), "face");
      writeFileSync(join(home, ".config", "systemd", "user", "omarchy-dive-voice.service.d", "test.conf"), "[Service]");
      writeFileSync(join(home, ".config", "systemd", "user", "omarchy-dive.service"), "old");
      writeFileSync(join(home, ".config", "systemd", "user", "opendive.service"), "old");
      mkdirSync(join(configHome, "omarchy", "plugins", "rh0kzy.dive"), { recursive: true });
      writeFileSync(join(configHome, "omarchy", "plugins", "rh0kzy.dive", "manifest.json"), "{}");
      mkdirSync(join(home, ".local", "bin"), { recursive: true });
      writeFileSync(join(home, ".local", "bin", "omarchy-dive-voice"), "old");
      mkdirSync(join(configHome, "opencode"), { recursive: true });
      const opencodeCfg = join(configHome, "opencode", "opencode.jsonc");
      const opencodeText =
        '{\n  // comment\n  "mcp": {\n    "servers": {\n      "opendive": { "type": "local", "command": [\n        "opendive",\n        "mcp"\n      ] }\n    }\n  }\n}\n';
      writeFileSync(opencodeCfg, opencodeText);

      const result = runInstaller(base);
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      const stdout = result.stdout.toString();
      expect(stdout).toContain("Omarchy Dive sends screenshots + transcripts to your configured AI provider.");
      expect(stdout).toContain("omarchy-shell -q dive hold");

      const omarchyLog = readFileSync(join(base, "omarchy.log"), "utf8");
      expect(omarchyLog).toContain("plugin add");
      expect(omarchyLog).toContain("--enable");
      expect(omarchyLog).toContain("--yes");

      expect(existsSync(join(configHome, "omarchy", "dive.json"))).toBe(false);
      expect(readFileSync(opencodeCfg, "utf8")).toBe(opencodeText);
      expect(existsSync(join(configHome, "omarchy", "plugins", "rh0kzy.dive"))).toBe(false);
      expect(existsSync(join(configHome, "omarchy", "plugins", PLUGIN_ID))).toBe(false);
      expect(existsSync(join(home, ".config", "systemd", "user", "opendive.service"))).toBe(false);
      expect(existsSync(join(home, ".config", "systemd", "user", "omarchy-dive-voice.service"))).toBe(false);
      expect(existsSync(join(home, ".config", "systemd", "user", "omarchy-dive-voice.service.d"))).toBe(false);
      expect(existsSync(join(home, ".config", "systemd", "user", "omarchy-dive.service"))).toBe(false);
      expect(existsSync(join(home, ".local", "bin", "omarchy-dive-voice"))).toBe(false);

      const systemctlLog = readFileSync(join(base, "systemctl.log"), "utf8");
      expect(systemctlLog).toContain("--user disable --now omarchy-dive-voice.service");
      expect(systemctlLog).toContain("omarchy-dive.service");
      expect(systemctlLog).toContain("ydotool.service");
      const orderLog = readFileSync(join(base, "order.log"), "utf8");
      expect(orderLog).toContain("disable --now");
      expect(orderLog).toContain("ydotool.service");
      // Legacy daemon must be disabled before the plugin is added/enabled and its daemon starts.
      const disableIndex = orderLog.indexOf("disable --now");
      const pluginAddIndex = orderLog.indexOf("plugin add");
      expect(disableIndex).toBeGreaterThanOrEqual(0);
      expect(pluginAddIndex).toBeGreaterThanOrEqual(0);
      expect(disableIndex).toBeLessThan(pluginAddIndex);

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
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("--migrate migrates legacy config and OpenCode MCP command with a backup", () => {
    const base = mkdtempSync(join(tmpdir(), "omarchy-dive-install-migrate-"));
    try {
      const home = join(base, "home");
      const configHome = join(base, "xdg-config");
      mkdirSync(join(configHome, "opendive"), { recursive: true });
      writeFileSync(join(configHome, "opendive", "config.json"), JSON.stringify({ provider: "opencode", maxSteps: 12 }));
      mkdirSync(join(configHome, "opencode"), { recursive: true });
      const opencodeCfg = join(configHome, "opencode", "opencode.jsonc");
      writeFileSync(
        opencodeCfg,
        '{\n  // comment\n  "mcp": {\n    "servers": {\n      "opendive": { "type": "local", "command": [\n        "opendive",\n        "mcp"\n      ] }\n    }\n  }\n}\n',
      );
      mkdirSync(join(base, "plugin-added"), { recursive: true });
      // plugin already installed and enabled for this test
      rmSync(join(base, "plugin-added"), { recursive: true, force: true });
      const run = Bun.spawnSync(["bash", "scripts/install.sh", "--migrate"], {
        cwd: REPO,
        env: {
          ...process.env,
          HOME: home,
          XDG_CONFIG_HOME: configHome,
          XDG_STATE_HOME: join(base, "state"),
          OMARCHY_LOG: join(base, "omarchy.log"),
          SYSTEMCTL_LOG: join(base, "systemctl.log"),
          FAKE_PLUGIN_ADDED_FILE: join(base, "plugin-added"),
          PATH: fakeEnv(base) + ":" + (process.env.PATH ?? ""),
        },
      });
      expect(run.exitCode, run.stderr.toString()).toBe(0);
      const migrated = JSON.parse(readFileSync(join(configHome, "omarchy", "dive.json"), "utf8"));
      expect(migrated.maxSteps).toBe(12);
      const mcpText = readFileSync(opencodeCfg, "utf8");
      expect(mcpText).toContain('"omarchy-dive"');
      expect(mcpText).not.toContain('"opendive"');
      const backups = readdirSync(join(configHome, "opencode")).filter((name) => name.startsWith("opencode.jsonc.bak."));
      expect(backups.length).toBeGreaterThan(0);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("uninstall removes plugin via omarchy plugin remove, desktop entry, units, and legacy files", () => {
    const base = mkdtempSync(join(tmpdir(), "omarchy-dive-uninstall-"));
    try {
      const home = join(base, "home");
      const configHome = join(home, ".config");
      const bin = fakeEnv(base);
      const systemctlLog = join(base, "systemctl.log");
      const omarchyLog = join(base, "omarchy.log");
      mkdirSync(join(configHome, "omarchy", "plugins", PLUGIN_ID), { recursive: true });
      writeFileSync(join(configHome, "omarchy", "plugins", PLUGIN_ID, "manifest.json"), "{}");
      mkdirSync(join(configHome, "omarchy", "plugins", "rh0kzy.dive"), { recursive: true });
      writeFileSync(join(configHome, "omarchy", "plugins", "rh0kzy.dive", "manifest.json"), "{}");
      mkdirSync(join(home, ".local", "share", "applications"), { recursive: true });
      writeFileSync(join(home, ".local", "share", "applications", "omarchy-dive.desktop"), "old");
      mkdirSync(join(home, ".config", "systemd", "user", "omarchy-dive-voice.service.d"), { recursive: true });
      writeFileSync(join(home, ".config", "systemd", "user", "omarchy-dive.service"), "unit");
      writeFileSync(join(home, ".config", "systemd", "user", "omarchy-dive-voice.service"), "face");
      writeFileSync(join(home, ".config", "systemd", "user", "omarchy-dive-voice.service.d", "test.conf"), "[Service]");
      mkdirSync(join(home, ".local", "bin"), { recursive: true });
      writeFileSync(join(home, ".local", "bin", "omarchy-dive-voice"), "old");
      const result = Bun.spawnSync(["bash", "scripts/uninstall.sh"], {
        cwd: REPO,
        env: {
          ...process.env,
          HOME: home,
          XDG_CONFIG_HOME: configHome,
          OMARCHY_LOG: omarchyLog,
          SYSTEMCTL_LOG: systemctlLog,
          PATH: bin + ":" + (process.env.PATH ?? ""),
        },
      });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      expect(existsSync(join(configHome, "omarchy", "plugins", PLUGIN_ID))).toBe(false);
      expect(existsSync(join(configHome, "omarchy", "plugins", "rh0kzy.dive"))).toBe(false);
      expect(readFileSync(omarchyLog, "utf8")).toContain("plugin remove io.github.rh0kzy.omarchy-dive --yes");
      expect(existsSync(join(home, ".local", "share", "applications", "omarchy-dive.desktop"))).toBe(false);
      expect(existsSync(join(home, ".config", "omarchy", "icons", "papercraft", "omarchy-dive.svg.tpl"))).toBe(false);
      expect(existsSync(join(home, ".local", "share", "icons", "hicolor", "scalable", "apps", "omarchy-dive.svg"))).toBe(false);
      expect(existsSync(join(home, ".config", "systemd", "user", "omarchy-dive.service"))).toBe(false);
      expect(existsSync(join(home, ".config", "systemd", "user", "omarchy-dive-voice.service"))).toBe(false);
      expect(existsSync(join(home, ".config", "systemd", "user", "omarchy-dive-voice.service.d"))).toBe(false);
      expect(existsSync(join(home, ".local", "bin", "omarchy-dive-voice"))).toBe(false);
      expect(readFileSync(systemctlLog, "utf8")).toContain("--user disable --now omarchy-dive-voice.service");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
