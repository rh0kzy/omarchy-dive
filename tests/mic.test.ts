import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { ParecMicWatcher } from "../src/mic";

function frame(amplitude: number): Buffer {
  const buffer = Buffer.alloc(1600);
  for (let i = 0; i < 800; i++) buffer.writeInt16LE(amplitude, i * 2);
  return buffer;
}

describe("ParecMicWatcher", () => {
  test("spawns parec, detects silence after speech and stops the process", () => {
    const stdout = new EventEmitter();
    const child: any = new EventEmitter();
    child.stdout = stdout;
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      return true;
    };
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const spawnFn = ((cmd: string, args: string[]) => {
      calls.push({ cmd, args });
      return child;
    }) as any;
    const voice = { autoStopOnSilence: true, bargeIn: true, silenceMs: 100, speechRmsThreshold: 700, silenceRmsThreshold: 450, speakReplies: "off" as const, language: "en" };
    const watcher = new ParecMicWatcher(voice, { spawnFn });
    let silenced = 0;
    let speechStarts = 0;
    watcher.start(
      () => {
        silenced += 1;
      },
      () => {
        speechStarts += 1;
      },
    );
    expect(calls[0]).toEqual({
      cmd: "parec",
      args: ["--format=s16le", "--rate=16000", "--channels=1", "--latency-msec=50"],
    });
    stdout.emit("data", frame(2000));
    stdout.emit("data", frame(2000));
    expect(speechStarts).toBe(1);
    expect(silenced).toBe(0);
    stdout.emit("data", frame(300));
    expect(silenced).toBe(0);
    stdout.emit("data", frame(300));
    expect(silenced).toBe(1);
    expect(child.killed).toBe(true);
    expect(() => watcher.stop()).not.toThrow();
  });

  test("does nothing when autoStopOnSilence is false or stopped", () => {
    let spawned = 0;
    const spawnFn = (() => {
      spawned += 1;
      return new EventEmitter();
    }) as any;
    const voice = { autoStopOnSilence: false, bargeIn: true, silenceMs: 100, speechRmsThreshold: 700, silenceRmsThreshold: 450, speakReplies: "off" as const, language: "en" };
    const watcher = new ParecMicWatcher(voice, { spawnFn });
    watcher.start(() => {});
    expect(spawned).toBe(0);
    watcher.stop();
  });
});
