import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(import.meta.dir, "../scripts/validate-plugin.ts");
const tempDirs: string[] = [];

function manifest(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: "test.sample",
    name: "Test Sample",
    version: "1.0.0",
    kinds: ["panel"],
    keepLoaded: true,
    entryPoints: { panel: "plugin/Dive.qml" },
  };
}

function makeFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-validate-"));
  tempDirs.push(dir);
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest(), null, 2));
  mkdirSync(join(dir, "plugin", "i18n"), { recursive: true });
  mkdirSync(join(dir, "plugin", "assets"), { recursive: true });
  writeFileSync(join(dir, "plugin", "Dive.qml"), "import QtQuick\nItem {}\n");
  writeFileSync(join(dir, "plugin", "i18n", "en.json"), JSON.stringify({ app: "Test Sample", allow: "Allow" }));
  writeFileSync(join(dir, "plugin", "assets", "mark.svg"), '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n');
  return dir;
}

function editManifest(dir: string, mutate: (value: Record<string, unknown>) => void): void {
  const path = join(dir, "manifest.json");
  const value = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  mutate(value);
  writeFileSync(path, JSON.stringify(value, null, 2));
}

function runValidator(dir: string): { code: number; stdout: string; stderr: string } {
  const result = Bun.spawnSync([process.execPath, SCRIPT, dir], { stdout: "pipe", stderr: "pipe" });
  return { code: result.exitCode ?? -1, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("validate-plugin fallback script", () => {
  test("accepts a valid plugin fixture", () => {
    const fixture = makeFixture();
    const result = runValidator(fixture);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("validate-plugin: OK — test.sample v1.0.0 (panel -> plugin/Dive.qml; 1 assets, 1 locale file(s))");
    expect(result.stderr).toBe("");
  });

  test("rejects an invalid plugin id", () => {
    const fixture = makeFixture();
    editManifest(fixture, (value) => {
      value.id = "bad id";
    });
    const result = runValidator(fixture);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("invalid plugin id 'bad id'");
  });

  test("rejects a reserved omarchy plugin id", () => {
    const fixture = makeFixture();
    editManifest(fixture, (value) => {
      value.id = "omarchy.demo";
    });
    const result = runValidator(fixture);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("reserved omarchy.* namespace");
  });

  test("rejects an unsupported schemaVersion", () => {
    const fixture = makeFixture();
    editManifest(fixture, (value) => {
      value.schemaVersion = 2;
    });
    const result = runValidator(fixture);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("unsupported or missing schemaVersion (expected 1)");
  });

  test("rejects a missing entry point", () => {
    const fixture = makeFixture();
    editManifest(fixture, (value) => {
      value.entryPoints = { panel: "plugin/Missing.qml" };
    });
    const result = runValidator(fixture);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("entry point 'plugin/Missing.qml' not found");
  });

  test("rejects an escaping entry point path", () => {
    const fixture = makeFixture();
    editManifest(fixture, (value) => {
      value.entryPoints = { panel: "../outside.qml" };
    });
    const result = runValidator(fixture);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("may not contain '..'");
  });

  test("rejects symlinks inside plugin/", () => {
    const fixture = makeFixture();
    symlinkSync("Dive.qml", join(fixture, "plugin", "linked.qml"));
    const result = runValidator(fixture);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("symlinks are not allowed inside plugin files");
  });

  test("rejects invalid i18n JSON", () => {
    const fixture = makeFixture();
    writeFileSync(join(fixture, "plugin", "i18n", "en.json"), "{ not json");
    const result = runValidator(fixture);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("plugin/i18n/en.json is not valid JSON");
  });

  test("reports a non-directory plugin/i18n cleanly", () => {
    const fixture = makeFixture();
    const i18nDir = join(fixture, "plugin", "i18n");
    rmSync(i18nDir, { recursive: true, force: true });
    writeFileSync(i18nDir, "not a directory");
    const result = runValidator(fixture);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("plugin/i18n is not a directory");
    expect(result.stderr).not.toContain("ENOTDIR");
    expect(result.stderr).not.toContain("TypeError");
  });

  test("reports a non-directory plugin/assets cleanly", () => {
    const fixture = makeFixture();
    const assetsDir = join(fixture, "plugin", "assets");
    rmSync(assetsDir, { recursive: true, force: true });
    writeFileSync(assetsDir, "not a directory");
    const result = runValidator(fixture);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("plugin/assets is not a directory");
    expect(result.stderr).not.toContain("ENOTDIR");
    expect(result.stderr).not.toContain("TypeError");
  });

  test("reports missing plugin/i18n and plugin/assets cleanly", () => {
    const fixture = makeFixture();
    rmSync(join(fixture, "plugin", "i18n"), { recursive: true, force: true });
    rmSync(join(fixture, "plugin", "assets"), { recursive: true, force: true });
    const result = runValidator(fixture);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("plugin/i18n directory not found");
    expect(result.stderr).toContain("plugin/assets directory not found");
  });
});
