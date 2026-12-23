import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { PLUGIN_ID, PLUGIN_REPO_URL, PLUGIN_VERSION } from "../src/plugin-meta";

const REPO = resolve(import.meta.dir, "..");

interface Manifest {
  schemaVersion?: unknown;
  id?: unknown;
  name?: unknown;
  version?: unknown;
  author?: unknown;
  license?: unknown;
  description?: unknown;
  repository?: unknown;
  kinds?: unknown;
  entryPoints?: Record<string, unknown>;
}

function readManifest(): Manifest {
  return JSON.parse(readFileSync(join(REPO, "manifest.json"), "utf8")) as Manifest;
}

describe("marketplace packaging metadata", () => {
  test("manifest, package metadata, and plugin-meta constants match marketplace requirements", () => {
    const manifest = readManifest();
    const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { version?: unknown };

    expect(manifest.schemaVersion).toBe(1);
    expect(PLUGIN_ID).toBe("io.github.rh0kzy.omarchy-dive");
    expect(PLUGIN_VERSION).toBe("1.0.1");
    expect(PLUGIN_REPO_URL).toBe("https://github.com/rh0kzy/omarchy-dive");
    expect(manifest.id).toBe(PLUGIN_ID);
    expect(manifest.version).toBe(PLUGIN_VERSION);
    expect(pkg.version).toBe(PLUGIN_VERSION);
    expect(manifest.repository).toBe(PLUGIN_REPO_URL);
    expect(manifest.license).toBe("MIT");

    for (const field of ["name", "author", "description"] as const) {
      expect(typeof manifest[field]).toBe("string");
      expect(String(manifest[field]).trim().length).toBeGreaterThan(0);
    }
    const id = String(manifest.id);
    expect(id).toMatch(/^[a-z0-9][a-z0-9._-]*$/);
    expect(id.startsWith("omarchy.")).toBe(false);

    const entryPoints = manifest.entryPoints ?? {};
    expect(Object.keys(entryPoints).length).toBeGreaterThan(0);
    for (const entry of Object.values(entryPoints)) {
      expect(typeof entry).toBe("string");
      const path = String(entry);
      expect(isAbsolute(path)).toBe(false);
      expect(path.includes("..")).toBe(false);
      const full = join(REPO, path);
      expect(existsSync(full)).toBe(true);
      expect(statSync(full).isFile()).toBe(true);
    }
  });

  test("root preview exists and matches marketplace limits", () => {
    const preview = readdirSync(REPO).find((name) => /^preview\.(png|jpe?g|webp|avif|gif)$/i.test(name));
    expect(preview).toBeDefined();
    const full = join(REPO, String(preview));
    expect(lstatSync(full).isSymbolicLink()).toBe(false);
    expect(statSync(full).isFile()).toBe(true);
    expect(statSync(full).size).toBeLessThanOrEqual(50 * 1024 * 1024);
  });
});
