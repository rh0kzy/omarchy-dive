import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");

function collectFiles(path: string, out: string[] = []): string[] {
  const full = join(REPO, path);
  const info = statSync(full);
  if (info.isDirectory()) {
    for (const entry of readdirSync(full)) collectFiles(join(path, entry), out);
  } else if (info.isFile()) {
    out.push(path);
  }
  return out;
}

function runtimeFiles(): string[] {
  const manifest = JSON.parse(readFileSync(join(REPO, "manifest.json"), "utf8")) as {
    entryPoints?: Record<string, string>;
  };
  const files = new Set<string>(["manifest.json", "package.json", "README.md"]);
  for (const entry of Object.values(manifest.entryPoints ?? {})) files.add(entry);
  for (const dir of ["bin", "src", "scripts"]) {
    for (const file of collectFiles(dir)) files.add(file);
  }
  return [...files].sort();
}

const RULES: Array<{ id: string; pattern: RegExp }> = [
  { id: "curl-pipe-shell", pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:\/bin\/)?(?:ba)?sh\b/i },
  { id: "cargo-git-unpinned", pattern: /cargo\s+install\s+--git\s+\S+(?![^\n]*--rev\s+[0-9a-f]{40})/i },
  { id: "sudoers-dangerous-passwordless-command", pattern: /NOPASSWD\s*:\s*ALL/i },
  { id: "privileged-process-control-from-shared-temp", pattern: /\/tmp\/[^\s"']*pid[^\n]*(?:sudo|pkexec)/i },
];

describe("security baseline", () => {
  test("runtime files contain no deterministic security-baseline findings", () => {
    const matches: string[] = [];
    for (const file of runtimeFiles()) {
      const text = readFileSync(join(REPO, file), "utf8");
      for (const rule of RULES) {
        const found = rule.pattern.exec(text);
        if (found) {
          const line = text.slice(0, found.index).split("\n").length;
          matches.push(`${rule.id} ${relative(REPO, join(REPO, file))}:${line}: ${found[0].trim()}`);
        }
      }
    }
    expect(matches).toEqual([]);
  });
});
