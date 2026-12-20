import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const I18N_DIR = join(REPO, "plugin", "i18n");
const QML_PATH = join(REPO, "plugin", "Dive.qml");

function loadCatalog(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(I18N_DIR, file), "utf8"));
}

function localeFiles(): string[] {
  return readdirSync(I18N_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();
}

function qmlSource(): string {
  return readFileSync(QML_PATH, "utf8");
}

function stripQmlComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

const REQUIRED_LOCALES = ["en.json", "fr.json", "ar.json", "es.json"];
const VISIBLE_TEXT_PROPS = ["text", "placeholderText", "toolTipText", "accessibleName"];
const ALLOWED_HARDCODED_TEXT: string[] = [];

describe("i18n", () => {
  test("ships required en, fr, ar and es HUD catalogs", () => {
    const files = localeFiles();
    for (const required of REQUIRED_LOCALES) {
      expect(files).toContain(required);
    }
  });

  test("every locale catalog parses as flat non-empty strings", () => {
    for (const file of localeFiles()) {
      const catalog = loadCatalog(file);
      expect(Array.isArray(catalog)).toBe(false);
      expect(catalog).not.toBeNull();
      expect(typeof catalog).toBe("object");
      for (const [key, value] of Object.entries(catalog)) {
        expect(typeof value).toBe("string");
        expect(typeof value === "string" && value.trim().length > 0).toBe(true);
        expect(key.trim().length > 0).toBe(true);
      }
    }
  });

  test("every locale has exactly the same keys as en.json", () => {
    const enKeys = Object.keys(loadCatalog("en.json")).sort();
    for (const file of localeFiles()) {
      expect(Object.keys(loadCatalog(file)).sort()).toEqual(enKeys);
    }
  });

  test("every QML translation key and tool map key exists in all catalogs", () => {
    const qml = qmlSource();
    const directKeys = Array.from(qml.matchAll(/\bstrings\s*\.\s*t\s*\(\s*["']([^"']+)["']\s*\)/g), (match) => match[1]);
    expect(directKeys).toContain("allow");
    expect(directKeys).toContain("deny");
    expect(directKeys).toContain("listening");
    expect(directKeys).toContain("allowPrompt");

    const toolBlock = qml.match(/\b(?:var|let|const)\s+keys\s*=\s*\{([\s\S]*?)\}/);
    expect(toolBlock).not.toBeNull();
    const toolMap = Object.fromEntries(
      Array.from(toolBlock?.[1].matchAll(/(\w+)\s*:\s*["']([^"']+)["']/g) ?? [], (match) => [match[1], match[2]]),
    );
    expect(toolMap).toEqual({
      click: "tool.click",
      move_mouse: "tool.move_mouse",
      type_text: "tool.type_text",
      press_key: "tool.press_key",
      scroll: "tool.scroll",
      drag: "tool.drag",
      open_app: "tool.open_app",
      request_approval: "tool.request_approval",
      annotate: "tool.annotate",
      clear_annotations: "tool.clear_annotations",
      wait: "tool.wait",
      finish: "tool.finish",
    });
    expect(qml).toMatch(
      /\bif\s*\(\s*keys\s*\[\s*tool\s*\]\s*\)\s*return\s+strings\s*\.\s*t\s*\(\s*keys\s*\[\s*tool\s*\]\s*\)/,
    );

    const usedKeys = new Set([...directKeys, ...Object.values(toolMap)]);
    for (const file of localeFiles()) {
      const catalog = loadCatalog(file);
      for (const key of usedKeys) {
        expect(Object.prototype.hasOwnProperty.call(catalog, key)).toBe(true);
      }
    }
  });

  test("QML has no hardcoded visible text literals", () => {
    const qml = stripQmlComments(qmlSource());
    const propPattern = VISIBLE_TEXT_PROPS.join("|");
    const hardcoded = Array.from(
      qml.matchAll(new RegExp(`\\b(?:${propPattern})\\s*:\\s*(?:"[^"]*"|'[^']*')`, "g")),
      (match) => match[0].trim(),
    ).filter((literal) => !ALLOWED_HARDCODED_TEXT.includes(literal));
    expect(hardcoded).toEqual([]);
  });
});
