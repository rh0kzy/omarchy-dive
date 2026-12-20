import { describe, expect, test } from "bun:test";
import { isStopPhrase, SilenceDetector } from "../src/voice";

function frame(amplitude: number, samples = 800): Buffer {
  const buffer = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) buffer.writeInt16LE(amplitude, i * 2);
  return buffer;
}

const base = {
  silenceMs: 200,
  speechRmsThreshold: 700,
  silenceRmsThreshold: 450,
};

describe("SilenceDetector", () => {
  test("leading ambient silence never auto-stops", () => {
    const detector = new SilenceDetector(base);
    let triggered = false;
    for (let i = 0; i < 60; i++) triggered = detector.feed(frame(320)) || triggered;
    expect(triggered).toBe(false);
    expect(detector.isSpeaking).toBe(false);
  });

  test("speech followed by silenceMs of quiet triggers once", () => {
    const detector = new SilenceDetector(base);
    for (let i = 0; i < 10; i++) expect(detector.feed(frame(320))).toBe(false);
    expect(detector.feed(frame(2000))).toBe(false);
    expect(detector.feed(frame(2000))).toBe(false);
    expect(detector.isSpeaking).toBe(true);
    // 4 frames of quiet = 200ms
    expect(detector.feed(frame(300))).toBe(false);
    expect(detector.feed(frame(300))).toBe(false);
    expect(detector.feed(frame(300))).toBe(false);
    expect(detector.feed(frame(300))).toBe(true);
    // latched: no second trigger
    expect(detector.feed(frame(300))).toBe(false);
  });

  test("calls onSpeechStart once when speech begins", () => {
    let starts = 0;
    const detector = new SilenceDetector({
      ...base,
      onSpeechStart: () => {
        starts += 1;
      },
    });
    detector.feed(frame(2000));
    expect(starts).toBe(0);
    detector.feed(frame(2000));
    expect(starts).toBe(1);
    detector.feed(frame(2000));
    detector.feed(frame(2000));
    expect(starts).toBe(1);
    let triggered = false;
    for (let i = 0; i < 4; i++) triggered = detector.feed(frame(300)) || triggered;
    expect(triggered).toBe(true);
  });

  test("speech resuming resets the silence timer", () => {
    const detector = new SilenceDetector(base);
    detector.feed(frame(2000));
    detector.feed(frame(2000));
    detector.feed(frame(300));
    detector.feed(frame(300));
    detector.feed(frame(300));
    expect(detector.isSpeaking).toBe(true);
    detector.feed(frame(2000));
    for (let i = 0; i < 3; i++) expect(detector.feed(frame(300))).toBe(false);
    expect(detector.feed(frame(300))).toBe(true);
  });

  test("single loud click does not start speech detection", () => {
    const detector = new SilenceDetector(base);
    detector.feed(frame(2000));
    expect(detector.isSpeaking).toBe(false);
    for (let i = 0; i < 10; i++) expect(detector.feed(frame(320))).toBe(false);
    expect(detector.isSpeaking).toBe(false);
  });

  test("autoStopOnSilence false never triggers", () => {
    const detector = new SilenceDetector({ ...base, autoStopOnSilence: false });
    for (let i = 0; i < 4; i++) detector.feed(frame(2000));
    let triggered = false;
    for (let i = 0; i < 20; i++) triggered = detector.feed(frame(300)) || triggered;
    expect(triggered).toBe(false);
  });

  test("isStopPhrase detects stop intents only", () => {
    for (const phrase of ["stop", "Stop!", "CANCEL that.", "never mind", "Arrête-toi.", "para", "olvídalo"]) {
      expect(isStopPhrase(phrase)).toBe(true);
    }
    for (const phrase of ["", "   ", "stop the music", "cancel my appointment", "delete the draft"]) {
      expect(isStopPhrase(phrase)).toBe(false);
    }
  });

  test("handles arbitrary chunk boundaries", () => {
    const detector = new SilenceDetector(base);
    const stream = Buffer.concat([...Array(4).fill(frame(2000)), ...Array(4).fill(frame(300))]);
    let triggered = false;
    for (let i = 0; i < stream.length; i += 333) {
      triggered = detector.feed(stream.subarray(i, Math.min(stream.length, i + 333))) || triggered;
    }
    expect(triggered).toBe(true);
  });
});
