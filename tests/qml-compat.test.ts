import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const QML_FILES = ["plugin/Dive.qml", "plugin/Service.qml"];

function readQml(file: string): string {
  return readFileSync(join(REPO, file), "utf8");
}

describe("Qt 6.12 QML compatibility", () => {
  test("QML entries import qs.Commons only as an alias", () => {
    for (const file of QML_FILES) {
      const qml = readQml(file);
      expect(qml).not.toMatch(/^\s*import\s+qs\.Commons\s*$/m);
      if (qml.includes("Commons.")) expect(qml).toMatch(/^\s*import\s+qs\.Commons\s+as\s+Commons\s*$/m);
    }
  });

  test("QML entries use qualified Style and Color references", () => {
    const violations: string[] = [];
    for (const file of QML_FILES) {
      const lines = readQml(file).split("\n");
      lines.forEach((line, index) => {
        const code = line.trim();
        if (code.startsWith("//")) return;
        const withoutStrings = code.replace(/"(?:\\.|[^"\\])*"/g, '""');
        if (/(?<!Commons\.)\bStyle\./.test(withoutStrings)) violations.push(`${file}:${index + 1}: ${code}`);
        if (/(?<!Commons\.)\bColor\./.test(withoutStrings)) violations.push(`${file}:${index + 1}: ${code}`);
      });
    }
    expect(violations).toEqual([]);
  });

  test("QML entries qualify qs.Commons types such as ShellIpc", () => {
    for (const file of QML_FILES) {
      const qml = readQml(file);
      expect(qml).not.toMatch(/(?<!Commons\.)\bShellIpc\s*\{/);
    }
    expect(readQml("plugin/Dive.qml")).toContain("Commons.ShellIpc {");
  });

  test("QML entries use theme tokens and do not access authentication services", () => {
    for (const file of QML_FILES) {
      const qml = readQml(file);
      expect(qml).not.toMatch(/AuthService|omarchy-auth|pluginAuth/);
    }
  });
});
