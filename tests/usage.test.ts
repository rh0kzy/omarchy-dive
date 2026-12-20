import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentTiming } from "../src/agent";
import { defaultConfig } from "../src/config";
import {
  buildUsageReport,
  emptyUsageRecord,
  formatUsageReport,
  normalizeUsage,
  readUsage,
  recordModelRequest,
  recordTask,
  resetUsage,
  writeUsage,
} from "../src/usage";

const timing: AgentTiming = {
  steps: 2,
  captureMs: 10,
  settleMs: 5,
  modelMs: 120,
  toolsMs: 7,
  totalMs: 200,
};

describe("normalizeUsage", () => {
  test("normalizes OpenAI-compatible usage and ignores detail subset fields", () => {
    expect(
      normalizeUsage({
        prompt_tokens: 100,
        completion_tokens: 20,
        total_tokens: 120,
        prompt_tokens_details: { cached_tokens: 40 },
        completion_tokens_details: { reasoning_tokens: 5 },
      }),
    ).toEqual({ promptTokens: 100, completionTokens: 20, totalTokens: 120 });
    expect(normalizeUsage({ total_tokens: 10 })).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 10,
    });
  });

  test("normalizes Anthropic usage including cache tokens", () => {
    expect(normalizeUsage({ input_tokens: 7 })).toEqual({
      promptTokens: 7,
      completionTokens: 0,
      totalTokens: 7,
    });
    expect(
      normalizeUsage({
        input_tokens: 10,
        output_tokens: 4,
        cache_creation_input_tokens: 3,
        cache_read_input_tokens: 5,
      }),
    ).toEqual({ promptTokens: 18, completionTokens: 4, totalTokens: 22 });
  });

  test("normalizes OpenCode Go nested usage, string costs and cost objects", () => {
    expect(
      normalizeUsage({
        usage: {
          input_tokens: 50,
          output_tokens: 10,
          total_tokens: 60,
          cost: "0.00125",
        },
      }),
    ).toEqual({ promptTokens: 50, completionTokens: 10, totalTokens: 60, costUsd: 0.00125 });
    expect(
      normalizeUsage({
        prompt_tokens: 5,
        completion_tokens: 3,
        cost_details: { total_cost: 0.002 },
      }),
    ).toEqual({ promptTokens: 5, completionTokens: 3, totalTokens: 8, costUsd: 0.002 });
    expect(normalizeUsage({ cost: { total: 0.5 } })).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costUsd: 0.5,
    });
    expect(normalizeUsage({ cost: 0 })).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costUsd: 0,
    });
  });

  test("returns null for empty or malformed values", () => {
    expect(normalizeUsage(undefined)).toBeNull();
    expect(normalizeUsage(null)).toBeNull();
    expect(normalizeUsage({})).toBeNull();
    expect(normalizeUsage("nope")).toBeNull();
    expect(normalizeUsage({ prompt_tokens: -1 })).toBeNull();
  });
});

describe("usage storage", () => {
  test("records requests and tasks atomically with restrictive modes", () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-usage-"));
    try {
      const path = join(dir, "state", "usage.json");
      expect(readUsage(path)).toEqual(emptyUsageRecord());
      const first = recordModelRequest(path, {
        provider: "opencode",
        model: "m1",
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.001 },
        at: "2026-01-01T00:00:00.000Z",
      });
      expect(first.totals).toMatchObject({
        requests: 1,
        tasks: 0,
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        costUsd: 0.001,
        costReported: true,
      });
      recordModelRequest(path, {
        provider: "opencode",
        model: "m1",
        usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
      });
      // Requests without usage still count.
      recordModelRequest(path, { provider: "opencode", model: "m1", usage: undefined });

      const afterTask = recordTask(path, {
        provider: "opencode",
        model: "m1",
        status: "ok",
        summary: { requests: 3, promptTokens: 12, completionTokens: 8, totalTokens: 20, costUsd: 0.001 },
        timing,
        at: "2026-01-01T00:01:00.000Z",
      });
      expect(afterTask.totals.requests).toBe(3);
      expect(afterTask.totals.tasks).toBe(1);
      expect(afterTask.totals.totalTokens).toBe(20);
      expect(afterTask.totals.costUsd).toBeCloseTo(0.001);
      expect(afterTask.lastTask).toMatchObject({
        provider: "opencode",
        model: "m1",
        status: "ok",
        steps: 2,
        requests: 3,
        totalTokens: 20,
        timing,
      });
      expect(statSync(join(dir, "state")).mode & 0o777).toBe(0o700);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(1);
      expect(readUsage(path)).toEqual(afterTask);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reads corrupt files as empty and reset clears totals", () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-usage-"));
    try {
      const path = join(dir, "usage.json");
      writeFileSync(path, "{not json");
      expect(readUsage(path)).toEqual(emptyUsageRecord());
      recordModelRequest(path, {
        provider: "local",
        model: "m",
        usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
      });
      const reset = resetUsage(path);
      expect(reset.totals).toMatchObject({ requests: 0, tasks: 0, totalTokens: 0, costReported: false });
      expect(readUsage(path).totals.requests).toBe(0);
      writeUsage(path, { ...reset, updatedAt: "2026-01-01T00:00:00.000Z" });
      expect(readUsage(path).updatedAt).toBe("2026-01-01T00:00:00.000Z");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("writeUsage preserves existing dir modes and cleans temp files on failure", () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-usage-"));
    try {
      const existing = join(dir, "existing");
      mkdirSync(existing, { mode: 0o755 });
      chmodSync(existing, 0o755);
      const path = join(existing, "usage.json");
      writeUsage(path, emptyUsageRecord());
      expect(statSync(existing).mode & 0o777).toBe(0o755);
      expect(statSync(path).mode & 0o777).toBe(0o600);

      const created = join(dir, "new-state", "usage.json");
      writeUsage(created, emptyUsageRecord());
      expect(statSync(join(dir, "new-state")).mode & 0o777).toBe(0o700);

      const unwritable = join(dir, "as-directory");
      mkdirSync(unwritable);
      expect(() => writeUsage(unwritable, emptyUsageRecord())).toThrow();
      expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("usage report and CLI", () => {
  test("formats totals, last task timing, provider data flow and cost presence", () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-usage-"));
    try {
      const path = join(dir, "usage.json");
      recordModelRequest(path, {
        provider: "opencode",
        model: "deepseek-v4.1-flash",
        usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16, cost: 0.00042 },
      });
      const record = recordTask(path, {
        provider: "opencode",
        model: "deepseek-v4.1-flash",
        status: "ok",
        summary: { requests: 1, promptTokens: 12, completionTokens: 4, totalTokens: 16, costUsd: 0.00042 },
        timing,
      });
      const report = buildUsageReport(record, defaultConfig(), path);
      expect(report.provider).toMatchObject({ name: "opencode", local: false, dataFlow: "cloud" });
      const text = formatUsageReport(report);
      expect(text).toContain("requests=1 tasks=1 prompt_tokens=12 completion_tokens=4 total_tokens=16");
      expect(text).toContain("estimated_cost=$0.00042 (reported by provider)");
      expect(text).toContain("last_task=");
      expect(text).toContain("last_timing: total=200ms model=120ms capture=10ms settle=5ms tools=7ms");
      expect(text).toContain("(cloud: screenshots, transcripts and quick-write text go to this provider)");

      const local = buildUsageReport(emptyUsageRecord(), {
        ...defaultConfig(),
        provider: "ollama",
        apiBaseUrl: "http://127.0.0.1:11434/v1",
      }, path);
      expect(local.provider).toMatchObject({ local: true, dataFlow: "local" });
      const localText = formatUsageReport(local);
      expect(localText).toContain("estimated_cost=not reported by provider");
      expect(localText).toContain("last_task=none");
      expect(localText).toContain("local: screenshots/transcripts stay on this machine");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("usage CLI prints JSON/text and supports --reset with temp paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "omarchy-dive-usage-cli-"));
    try {
      const usagePath = join(dir, "state", "usage.json");
      const configPath = join(dir, "dive.json");
      writeFileSync(
        configPath,
        JSON.stringify({ provider: "ollama", model: "local-vlm", apiBaseUrl: "http://127.0.0.1:11434/v1" }),
      );
      recordModelRequest(usagePath, {
        provider: "ollama",
        model: "local-vlm",
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      });
      const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
      const env = { ...process.env, OMARCHY_DIVE_CONFIG: configPath, OMARCHY_DIVE_USAGE_PATH: usagePath };
      const json = Bun.spawnSync(["bun", "run", cli, "usage", "--json"], { env, stdout: "pipe", stderr: "pipe" });
      expect(json.exitCode, json.stderr.toString()).toBe(0);
      const parsed = JSON.parse(json.stdout.toString());
      expect(parsed.totals).toMatchObject({ requests: 1, totalTokens: 5 });
      expect(parsed.provider).toMatchObject({ name: "ollama", local: true, dataFlow: "local" });
      expect(parsed.lastTask).toBeNull();

      const text = Bun.spawnSync(["bun", "run", cli, "usage"], { env, stdout: "pipe", stderr: "pipe" });
      expect(text.exitCode).toBe(0);
      expect(text.stdout.toString()).toContain("total_tokens=5");
      expect(text.stdout.toString()).toContain("local: screenshots/transcripts stay on this machine");

      const reset = Bun.spawnSync(["bun", "run", cli, "usage", "--reset"], { env, stdout: "pipe", stderr: "pipe" });
      expect(reset.exitCode).toBe(0);
      expect(reset.stdout.toString()).toContain("Usage reset.");
      expect(readUsage(usagePath).totals.requests).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
