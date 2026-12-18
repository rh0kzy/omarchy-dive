import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
  for (const cmd of ["systemctl", "omarchy-shell", "omarchy-dock", "update-desktop-database", "omarchy-theme-set-icons"]) {
    writeExec(join(bin, cmd), "#!/usr/bin/env bash\nexit 0\n");
  }
  return bin;
}

describe("installer migration", () => {
  test("migrates legacy config, removes old units, installs plugin, and migrates OpenCode MCP command", () => {
    const base = mkdtempSync(join(tmpdir(), "omarchy-dive-install-"));
    try {
      const home = join(base, "home");
      const configHome = join(base, "xdg-config");
      const bin = fakeEnv(base);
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
      const result = Bun.spawnSync(["bash", "scripts/install.sh"], {
        cwd: REPO,
        env: {
          ...process.env,
          HOME: home,
          XDG_CONFIG_HOME: configHome,
          XDG_STATE_HOME: join(base, "state"),
          PATH: bin + ":" + (process.env.PATH ?? ""),
        },
      });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      expect(result.stdout.toString()).toContain("Omarchy Dive sends screenshots + transcripts to your configured AI provider.");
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
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("uninstall removes plugin, desktop entry, units, and legacy files", () => {
    const base = mkdtempSync(join(tmpdir(), "omarchy-dive-uninstall-"));
    try {
      const home = join(base, "home");
      const configHome = join(home, ".config");
      const bin = fakeEnv(base);
      mkdirSync(join(configHome, "omarchy", "plugins", "rh0kzy.dive"), { recursive: true });
      writeFileSync(join(configHome, "omarchy", "plugins", "rh0kzy.dive", "manifest.json"), "{}");
      mkdirSync(join(home, ".local", "share", "applications"), { recursive: true });
      writeFileSync(join(home, ".local", "share", "applications", "omarchy-dive.desktop"), "old");
      mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
      writeFileSync(join(home, ".config", "systemd", "user", "omarchy-dive.service"), "unit");
      const result = Bun.spawnSync(["bash", "scripts/uninstall.sh"], {
        cwd: REPO,
        env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, PATH: bin + ":" + (process.env.PATH ?? "") },
      });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      expect(existsSync(join(configHome, "omarchy", "plugins", "rh0kzy.dive"))).toBe(false);
      expect(existsSync(join(home, ".local", "share", "applications", "omarchy-dive.desktop"))).toBe(false);
      expect(existsSync(join(home, ".config", "omarchy", "icons", "papercraft", "omarchy-dive.svg.tpl"))).toBe(false);
      expect(existsSync(join(home, ".local", "share", "icons", "hicolor", "scalable", "apps", "omarchy-dive.svg"))).toBe(false);
      expect(existsSync(join(home, ".config", "systemd", "user", "omarchy-dive.service"))).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
