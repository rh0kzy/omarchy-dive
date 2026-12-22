import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");

interface Manifest {
  kinds?: string[];
  entryPoints?: Record<string, string>;
}

describe("plugin runtime packaging", () => {
  test("manifest declares panel and service entry points that exist", () => {
    const manifest = JSON.parse(readFileSync(join(REPO, "manifest.json"), "utf8")) as Manifest;
    expect(manifest.kinds).toContain("panel");
    expect(manifest.kinds).toContain("service");
    const servicePath = manifest.entryPoints?.service;
    expect(servicePath).toBe("plugin/Service.qml");
    const service = readFileSync(join(REPO, String(servicePath)), "utf8");
    expect(service).toContain("Process");
    expect(service).toContain("daemon");
  });

  test("QML does not call the global omarchy-dive CLI", () => {
    const qml = readFileSync(join(REPO, "plugin", "Dive.qml"), "utf8");
    expect(qml).not.toMatch(/execDetached\(\[\s*"omarchy-dive"/);
    for (const method of ["hold", "release", "stop", "quick", "rewrite"]) {
      expect(qml).toMatch(new RegExp(`function ${method}\\(`));
    }
    expect(qml).toContain("ShellIpc");
  });

  test("service retries an already-running daemon and cleans up Hex on unload", () => {
    const service = readFileSync(join(REPO, "plugin", "Service.qml"), "utf8");
    expect(service).toContain("already running");
    expect(service).toContain("cleanup");
    expect(service).toMatch(/Component\.onDestruction/);
    const cli = readFileSync(join(REPO, "src", "cli.ts"), "utf8");
    expect(cli).toContain('command === "cleanup"');
  });

  test("hypr bindings use shell IPC", () => {
    const bindings = readFileSync(join(REPO, "scripts", "hypr-bindings.lua"), "utf8");
    expect(bindings).toContain("omarchy-shell -q dive hold");
    expect(bindings).toContain("omarchy-shell -q dive release");
  });

  test("launcher fails with actionable Bun fix when Bun is unavailable", () => {
    const result = Bun.spawnSync(["/bin/bash", join(REPO, "bin", "omarchy-dive"), "status"], {
      cwd: REPO,
      env: { ...process.env, OMARCHY_DIVE_BUN: "/nonexistent/bun" },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(result.exitCode).toBe(127);
    expect(result.stderr.toString()).toContain("omarchy pkg add bun");
  });
});
