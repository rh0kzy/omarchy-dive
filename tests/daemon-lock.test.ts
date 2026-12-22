import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireDaemonLock, DaemonAlreadyRunningError } from "../src/daemon-lock";

function tempRuntime(): string {
  return mkdtempSync(join(tmpdir(), "omarchy-dive-lock-"));
}

describe("daemon singleton lock", () => {
  test("acquireDaemonLock creates an owner-only lock and releases it", () => {
    const runtimeDir = tempRuntime();
    try {
      const lock = acquireDaemonLock(runtimeDir);
      expect(lock.lockPath).toBe(join(runtimeDir, "daemon.lock"));
      expect(statSync(lock.lockPath).mode & 0o077).toBe(0);
      expect(readFileSync(lock.lockPath, "utf8").trim()).toBe(String(process.pid));
      lock.release();
      expect(() => statSync(lock.lockPath)).toThrow();
      const again = acquireDaemonLock(runtimeDir);
      again.release();
    } finally {
      rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  test("second acquire in the same runtime dir throws DaemonAlreadyRunningError", () => {
    const runtimeDir = tempRuntime();
    try {
      const lock = acquireDaemonLock(runtimeDir);
      try {
        expect(() => acquireDaemonLock(runtimeDir)).toThrow(DaemonAlreadyRunningError);
      } finally {
        lock.release();
      }
    } finally {
      rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  test("stale lock with dead pid is replaced", () => {
    const runtimeDir = tempRuntime();
    try {
      writeFileSync(join(runtimeDir, "daemon.lock"), "999999999\n");
      const lock = acquireDaemonLock(runtimeDir);
      expect(readFileSync(lock.lockPath, "utf8").trim()).toBe(String(process.pid));
      lock.release();
    } finally {
      rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  test("empty fresh lock is treated as in-progress instead of being unlinked", () => {
    const runtimeDir = tempRuntime();
    try {
      const lockPath = join(runtimeDir, "daemon.lock");
      writeFileSync(lockPath, "");
      expect(() => acquireDaemonLock(runtimeDir)).toThrow(DaemonAlreadyRunningError);
      expect(readFileSync(lockPath, "utf8")).toBe("");
    } finally {
      rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  test("stale empty lock older than the grace period is replaced", () => {
    const runtimeDir = tempRuntime();
    try {
      const lockPath = join(runtimeDir, "daemon.lock");
      writeFileSync(lockPath, "");
      const old = new Date(Date.now() - 60_000);
      utimesSync(lockPath, old, old);
      const lock = acquireDaemonLock(runtimeDir);
      expect(readFileSync(lockPath, "utf8").trim()).toBe(String(process.pid));
      lock.release();
    } finally {
      rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  test("concurrent acquisition lets exactly one process own the lock", async () => {
    const runtimeDir = tempRuntime();
    try {
      const modulePath = join(import.meta.dir, "..", "src", "daemon-lock.ts");
      const script = `import { acquireDaemonLock } from ${JSON.stringify(modulePath)};
try {
  const lock = acquireDaemonLock(process.argv[1]);
  console.log("ok");
  setTimeout(() => { lock.release(); process.exit(0); }, 400);
} catch (error) {
  console.log("busy");
  process.exit(1);
}`;
      const spawn = () =>
        Bun.spawn([process.execPath, "-e", script, runtimeDir], { stdout: "pipe", stderr: "pipe" });
      const [a, b] = [spawn(), spawn()];
      const outputs = await Promise.all([
        Promise.all([a.exited, new Response(a.stdout).text()]),
        Promise.all([b.exited, new Response(b.stdout).text()]),
      ]);
      const results = outputs.map(([, out]) => out.trim()).sort();
      expect(results).toEqual(["busy", "ok"]);
      const codes = outputs.map(([code]) => code).sort();
      expect(codes).toEqual([0, 1]);
    } finally {
      rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  test("release does not unlink another owner's lock", () => {
    const runtimeDir = tempRuntime();
    try {
      const lock = acquireDaemonLock(runtimeDir);
      writeFileSync(lock.lockPath, "999999999\n");
      lock.release();
      expect(readFileSync(lock.lockPath, "utf8").trim()).toBe("999999999");
      rmSync(lock.lockPath, { force: true });
    } finally {
      rmSync(runtimeDir, { recursive: true, force: true });
    }
  });
});
