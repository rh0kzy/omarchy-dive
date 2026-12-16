import { describe, expect, test } from "bun:test";
import { detectRiskKeywords } from "../src/safety";

describe("safety", () => {
  test("detects risky task keywords with word boundaries", () => {
    expect(detectRiskKeywords("Send an email to user@example.com")).toEqual(expect.arrayContaining(["send", "email"]));
    expect(detectRiskKeywords("delete the draft and pay the invoice")).toEqual(expect.arrayContaining(["delete", "pay"]));
    expect(detectRiskKeywords("open Gmail in Chrome")).not.toContain("mail");
    expect(detectRiskKeywords("open Gmail in Chrome").length).toBe(0);
    expect(detectRiskKeywords("click the settings button")).toEqual([]);
  });

  test("handles French and Spanish keywords and custom keyword lists", () => {
    expect(detectRiskKeywords("envoyer un email avec mon mot de passe")).toEqual(expect.arrayContaining(["envoyer", "email", "mot de passe"]));
    expect(detectRiskKeywords("pagar la factura")).toContain("pagar");
    expect(detectRiskKeywords("send it", ["send"])).toEqual(["send"]);
    expect(detectRiskKeywords("send it", [])).toEqual([]);
  });
});
