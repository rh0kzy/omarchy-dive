import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeState, readState, sendControlCommand, startControlServer, writeState } from "../src/state";

describe("state", () => {
  test("writes and reads state atomically", () => {
    const dir = mkdtempSync(join(tmpdir(), "opendive-state-"));
    try {
      const path = join(dir, "state.json");
      writeState(path, makeState("idle"));
      const loaded = readState(path);
      expect(loaded?.phase).toBe("idle");
      expect(loaded?.version).toBe(1);
      expect(JSON.parse(readFileSync(path, "utf8")).phase).toBe("idle");
      writeState(path, makeState("listening", { transcript: "hello" }));
      expect(readState(path)?.transcript).toBe("hello");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("returns null for missing or malformed state", () => {
    const dir = mkdtempSync(join(tmpdir(), "opendive-state-"));
    try {
      expect(readState(join(dir, "nope.json"))).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("persists optional captureMonitor info and stays backward compatible", () => {
    const dir = mkdtempSync(join(tmpdir(), "opendive-state-"));
    try {
      const path = join(dir, "state.json");
      writeState(path, makeState("working", { captureMonitor: { name: "HDMI-A-1", x: -2560, y: 0, scale: 1 } }));
      expect(readState(path)?.captureMonitor).toEqual({ name: "HDMI-A-1", x: -2560, y: 0, scale: 1 });
      writeState(path, makeState("idle"));
      expect(readState(path)?.captureMonitor).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("closing an older control server does not unlink a newer socket", async () => {
    const dir = mkdtempSync(join(tmpdir(), "opendive-sock-race-"));
    const socketPath = join(dir, "control.sock");
    const first = await startControlServer(socketPath, () => ({ ok: true, owner: "first" }));
    const second = await startControlServer(socketPath, () => ({ ok: true, owner: "second" }));
    try {
      await first.close();
      expect(existsSync(socketPath)).toBe(true);
      const response = await sendControlCommand(socketPath, "status");
      expect(response.owner).toBe("second");
    } finally {
      await second.close();
      expect(existsSync(socketPath)).toBe(false);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("control socket roundtrip and invalid command", async () => {
    const dir = mkdtempSync(join(tmpdir(), "opendive-sock-"));
    const socketPath = join(dir, "control.sock");
    const server = await startControlServer(socketPath, (request) => ({ ok: true, phase: "idle", seen: request.cmd }));
    try {
      const response = await sendControlCommand(socketPath, "status");
      expect(response.ok).toBe(true);
      expect(response.seen).toBe("status");
      expect(response.phase).toBe("idle");
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("control server accepts quick requests", async () => {
    const dir = mkdtempSync(join(tmpdir(), "opendive-sock-"));
    const socketPath = join(dir, "control.sock");
    const server = await startControlServer(socketPath, (request) => ({
      ok: true,
      seen: request.cmd,
      mode: request.mode,
      raw: request.raw,
    }));
    try {
      const response = await sendControlCommand(socketPath, { cmd: "quick", mode: "dictate", raw: true });
      expect(response).toMatchObject({ ok: true, seen: "quick", mode: "dictate", raw: true });
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("control server accepts hold and release commands", async () => {
    const dir = mkdtempSync(join(tmpdir(), "opendive-sock-"));
    const socketPath = join(dir, "control.sock");
    const server = await startControlServer(socketPath, (request) => ({ ok: true, seen: request.cmd }));
    try {
      const hold = await sendControlCommand(socketPath, "hold");
      expect(hold).toMatchObject({ ok: true, seen: "hold" });
      const release = await sendControlCommand(socketPath, "release");
      expect(release).toMatchObject({ ok: true, seen: "release" });
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("control server surfaces handler errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "opendive-sock-"));
    const socketPath = join(dir, "control.sock");
    const server = await startControlServer(socketPath, () => {
      throw new Error("boom");
    });
    try {
      const response = await sendControlCommand(socketPath, "stop");
      expect(response.ok).toBe(false);
      expect(response.error).toContain("boom");
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
