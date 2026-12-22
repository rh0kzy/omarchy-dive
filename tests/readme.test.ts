import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const README = readFileSync(join(REPO, "README.md"), "utf8");

describe("marketplace README", () => {
  test("README documents marketplace install, dependencies, usage, and removal", () => {
    expect(README).toContain("omarchy plugin add https://github.com/rh0kzy/omarchy-dive.git --enable");
    expect(README).toContain("io.github.rh0kzy.omarchy-dive");
    expect(README).toContain("omarchy plugin remove io.github.rh0kzy.omarchy-dive");
    for (const dependency of ["bun", "grim", "ydotool", "wl-clipboard", "Hex", "parec"]) {
      expect(README.toLowerCase()).toContain(dependency.toLowerCase());
    }
    for (const heading of ["Install", "Usage", "Removal"]) {
      expect(README).toMatch(new RegExp(`^## .*${heading}\\b`, "m"));
    }
    expect(README).toMatch(/^## .*(Requirements|Dependencies)\b/m);
  });

  test("README does not claim the repository is private or use the stale curl install", () => {
    expect(README).not.toMatch(/currently private/i);
    expect(README).not.toMatch(/curl\s+-fsSL\s+https:\/\/bun\.sh\/install/i);
    expect(README).not.toContain("systemctl --user enable --now omarchy-dive.service");
  });

  test("README uses the marketplace plugin id consistently", () => {
    expect(README).not.toContain("rh0kzy.dive");
  });
});
