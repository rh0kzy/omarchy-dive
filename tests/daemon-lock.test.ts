import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
