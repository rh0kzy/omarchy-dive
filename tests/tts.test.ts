import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { EspeakTts } from "../src/tts";

class FakeChild extends EventEmitter {
  killed: string[] = [];
  kill(signal?: string): boolean {
    this.killed.push(signal ?? "SIGTERM");
    return true;
  }
}

function fakeSpawn() {
  const calls: Array<{ cmd: string; args: string[] }> = [];
  const children: FakeChild[] = [];
  const spawnImpl = ((cmd: string, args: string[]) => {
    calls.push({ cmd, args });
    const child = new FakeChild();
    children.push(child);
    return child;
  }) as never;
  return { calls, children, spawnImpl };
}

describe("EspeakTts", () => {
  test("speaks non-blocking with espeak-ng and the configured language", () => {
    const fake = fakeSpawn();
    const tts = new EspeakTts({ which: () => "/usr/bin/espeak-ng", spawnImpl: fake.spawnImpl });
    expect(tts.speak("Hello world", "fr")).toBe(true);
    expect(fake.calls.length).toBe(1);
    expect(fake.calls[0].cmd).toBe("/usr/bin/espeak-ng");
    expect(fake.calls[0].args).toEqual(["-v", "fr", "-s", "165", "--", "Hello world"]);
  });

  test("is a silent no-op when espeak-ng is missing and ignores empty text", () => {
    const fake = fakeSpawn();
    const missing = new EspeakTts({ which: () => null, spawnImpl: fake.spawnImpl });
    expect(missing.speak("hello")).toBe(false);
    expect(fake.calls.length).toBe(0);

    const tts = new EspeakTts({ which: () => "/usr/bin/espeak-ng", spawnImpl: fake.spawnImpl });
    expect(tts.speak("   ")).toBe(false);
    expect(fake.calls.length).toBe(0);
  });

  test("stop kills the active child and a new speak cancels the previous one", () => {
    const fake = fakeSpawn();
    const tts = new EspeakTts({ which: () => "/usr/bin/espeak-ng", spawnImpl: fake.spawnImpl });
    tts.speak("first");
    tts.speak("second");
    expect(fake.children[0].killed).toEqual(["SIGKILL"]);
    expect(fake.children[1].killed).toEqual([]);
    tts.stop();
    expect(fake.children[1].killed).toEqual(["SIGKILL"]);
    tts.stop();
    expect(fake.children[1].killed).toEqual(["SIGKILL"]);
  });

  test("sanitizes language, truncates long text, and survives spawn errors", () => {
    const fake = fakeSpawn();
    const tts = new EspeakTts({ which: () => "/usr/bin/espeak-ng", spawnImpl: fake.spawnImpl, maxChars: 10 });
    tts.speak("abcdefghijklmno", "not a language");
    expect(fake.calls[0].args.slice(0, 4)).toEqual(["-v", "en", "-s", "165"]);
    expect(fake.calls[0].args[5].length).toBe(10);
    expect(fake.calls[0].args[5].endsWith("…")).toBe(true);

    const broken = new EspeakTts({
      which: () => "/usr/bin/espeak-ng",
      spawnImpl: (() => {
        throw new Error("spawn failed");
      }) as never,
    });
    expect(broken.speak("hello")).toBe(false);
  });
});
