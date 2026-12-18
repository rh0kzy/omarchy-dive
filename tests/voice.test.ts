import { describe, expect, test } from "bun:test";
import { isStopPhrase, STOP_PHRASES } from "../src/voice";

describe("voice stop phrases", () => {
  test("isStopPhrase detects stop intents only", () => {
    for (const phrase of ["stop", "Stop!", "CANCEL that.", "never mind", "Arrête-toi.", "para", "olvídalo"]) {
      expect(isStopPhrase(phrase)).toBe(true);
    }
    for (const phrase of ["", "   ", "stop the music", "cancel my appointment", "delete the draft"]) {
      expect(isStopPhrase(phrase)).toBe(false);
    }
  });

  test("STOP_PHRASES contains the stop intents", () => {
    expect(STOP_PHRASES.has("stop")).toBe(true);
    expect(STOP_PHRASES.has("cancel")).toBe(true);
    expect(STOP_PHRASES.has("never mind")).toBe(true);
  });
});
