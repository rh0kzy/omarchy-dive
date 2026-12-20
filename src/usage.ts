import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type { AgentTiming } from "./agent";
import type { Config, ProviderName } from "./config";
import { isLocalApiBaseUrl } from "./provider";

export interface NormalizedUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd?: number;
}

export interface UsageTotals {
  requests: number;
  tasks: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
  costReported: boolean;
}

export type LastTaskStatus = "ok" | "error" | "stopped";

export interface LastTaskUsage {
  at: string;
  provider: string;
  model: string;
  status: LastTaskStatus;
  steps: number;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd?: number;
  timing?: AgentTiming;
}

export interface UsageRecord {
  version: 1;
  totals: UsageTotals;
  lastTask?: LastTaskUsage;
  updatedAt: string;
}

export interface TaskUsageSummary {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd?: number;
}

export interface TaskUsageInput {
  provider: string;
  model: string;
  status: LastTaskStatus;
  steps?: number;
  summary: TaskUsageSummary;
  timing?: AgentTiming;
  at?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return undefined;
}

function firstNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = numberValue(record[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function extractCost(record: Record<string, unknown>): number | undefined {
  const direct = firstNumber(record, [
    "cost",
    "total_cost",
    "totalCost",
    "cost_usd",
    "costUsd",
    "total_cost_usd",
    "totalCostUsd",
    "estimated_cost",
    "estimatedCost",
    "usage_cost",
  ]);
  if (direct !== undefined) return direct;
  for (const key of ["cost", "cost_details", "costDetails", "usage_cost"]) {
    const nested = record[key];
    if (!isRecord(nested)) continue;
    const value = firstNumber(nested, ["total", "amount", "usd", "cost", "total_cost", "totalCost", "value"]);
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * Normalize provider usage payloads (OpenAI-compatible, Anthropic and
 * OpenCode Go nested/string cost fields) into a single token/cost shape.
 */
export function normalizeUsage(raw: unknown): NormalizedUsage | null {
  if (!isRecord(raw)) return null;
  let source = raw;
  if (isRecord(raw.usage)) {
    source = { ...raw.usage };
    for (const key of ["cost", "total_cost", "cost_usd", "totalCost", "costUsd"]) {
      if (raw[key] !== undefined && source[key] === undefined) source[key] = raw[key];
    }
  }

  let prompt = firstNumber(source, [
    "prompt_tokens",
    "input_tokens",
    "promptTokens",
    "inputTokens",
    "prompt_token_count",
    "input_token_count",
    "total_input_tokens",
  ]);
  const completion = firstNumber(source, [
    "completion_tokens",
    "output_tokens",
    "completionTokens",
    "outputTokens",
    "output_token_count",
    "total_output_tokens",
  ]);
  const explicitTotal = firstNumber(source, [
    "total_tokens",
    "totalTokens",
    "total_token_count",
    "totalTokenCount",
    "total",
  ]);
  const cacheCreate = firstNumber(source, ["cache_creation_input_tokens", "cache_write_tokens", "cacheWriteTokens"]);
  const cacheRead = firstNumber(source, ["cache_read_input_tokens", "cacheReadTokens"]);
  if (prompt === undefined) {
    // Anthropic-style usage may only report cached input tokens.
    prompt = cacheCreate !== undefined || cacheRead !== undefined ? 0 : undefined;
  }
  if (prompt !== undefined) prompt += (cacheCreate ?? 0) + (cacheRead ?? 0);

  const costUsd = extractCost(source);
  const foundTokens = prompt !== undefined || completion !== undefined || explicitTotal !== undefined;
  if (!foundTokens && costUsd === undefined) return null;
  const promptTokens = prompt ?? 0;
  const completionTokens = completion ?? 0;
  const totalTokens = explicitTotal !== undefined ? explicitTotal : promptTokens + completionTokens;
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

export function emptyUsageTotals(): UsageTotals {
  return {
    requests: 0,
    tasks: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    costReported: false,
  };
}

export function emptyUsageRecord(): UsageRecord {
  return { version: 1, totals: emptyUsageTotals(), updatedAt: "" };
}

export function readUsage(path: string): UsageRecord {
  try {
    if (!existsSync(path)) return emptyUsageRecord();
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!isRecord(parsed)) return emptyUsageRecord();
    const totalsRaw = isRecord(parsed.totals) ? parsed.totals : {};
    const totals = emptyUsageTotals();
    totals.requests = numberValue(totalsRaw.requests) ?? 0;
    totals.tasks = numberValue(totalsRaw.tasks) ?? 0;
    totals.promptTokens = numberValue(totalsRaw.promptTokens) ?? 0;
    totals.completionTokens = numberValue(totalsRaw.completionTokens) ?? 0;
    totals.totalTokens = numberValue(totalsRaw.totalTokens) ?? 0;
    totals.costUsd = numberValue(totalsRaw.costUsd) ?? 0;
    totals.costReported = totalsRaw.costReported === true;
    const record: UsageRecord = {
      version: 1,
      totals,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    };
    if (isRecord(parsed.lastTask)) {
      const task = parsed.lastTask;
      if (typeof task.at === "string" && typeof task.provider === "string" && typeof task.model === "string") {
        const status = task.status === "error" || task.status === "stopped" ? task.status : "ok";
        const lastTask: LastTaskUsage = {
          at: task.at,
          provider: task.provider,
          model: task.model,
          status,
          steps: numberValue(task.steps) ?? 0,
          requests: numberValue(task.requests) ?? 0,
          promptTokens: numberValue(task.promptTokens) ?? 0,
          completionTokens: numberValue(task.completionTokens) ?? 0,
          totalTokens: numberValue(task.totalTokens) ?? 0,
        };
        const cost = numberValue(task.costUsd);
        if (cost !== undefined) lastTask.costUsd = cost;
        if (isRecord(task.timing)) {
          const timing = task.timing;
          lastTask.timing = {
            steps: numberValue(timing.steps) ?? 0,
            captureMs: numberValue(timing.captureMs) ?? 0,
            settleMs: numberValue(timing.settleMs) ?? 0,
            modelMs: numberValue(timing.modelMs) ?? 0,
            toolsMs: numberValue(timing.toolsMs) ?? 0,
            totalMs: numberValue(timing.totalMs) ?? 0,
          };
        }
        record.lastTask = lastTask;
      }
    }
    return record;
  } catch {
    return emptyUsageRecord();
  }
}

export function writeUsage(path: string, record: UsageRecord): void {
  const dir = dirname(path);
  if (dir && dir !== ".") {
    const existed = existsSync(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!existed) {
      try {
        chmodSync(dir, 0o700);
      } catch {
        // best effort mode enforcement for the directory we just created
      }
    }
  }
  const tmp = path + "." + randomUUID() + ".tmp";
  const payload: UsageRecord = { ...record, version: 1 };
  try {
    writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // best effort mode enforcement
    }
    renameSync(tmp, path);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // temp file was never created or already removed
    }
    throw error;
  }
}

export interface ModelRequestUsageInput {
  provider: string;
  model: string;
  usage: unknown;
  at?: string;
}

export function recordModelRequest(path: string, input: ModelRequestUsageInput): UsageRecord {
  const record = readUsage(path);
  const normalized = normalizeUsage(input.usage);
  record.totals.requests += 1;
  if (normalized) {
    record.totals.promptTokens += normalized.promptTokens;
    record.totals.completionTokens += normalized.completionTokens;
    record.totals.totalTokens += normalized.totalTokens;
    if (normalized.costUsd !== undefined) {
      record.totals.costUsd += normalized.costUsd;
      record.totals.costReported = true;
    }
  }
  record.updatedAt = input.at ?? new Date().toISOString();
  writeUsage(path, record);
  return record;
}

export function recordTask(path: string, input: TaskUsageInput): UsageRecord {
  const record = readUsage(path);
  const at = input.at ?? new Date().toISOString();
  const timing = input.timing ? { ...input.timing } : undefined;
  const lastTask: LastTaskUsage = {
    at,
    provider: input.provider,
    model: input.model,
    status: input.status,
    steps: input.steps ?? timing?.steps ?? 0,
    requests: input.summary.requests,
    promptTokens: input.summary.promptTokens,
    completionTokens: input.summary.completionTokens,
    totalTokens: input.summary.totalTokens,
  };
  if (input.summary.costUsd !== undefined) lastTask.costUsd = input.summary.costUsd;
  if (timing) lastTask.timing = timing;
  record.totals.tasks += 1;
  record.lastTask = lastTask;
  record.updatedAt = at;
  writeUsage(path, record);
  return record;
}

export function resetUsage(path: string): UsageRecord {
  const record = emptyUsageRecord();
  record.updatedAt = new Date().toISOString();
  writeUsage(path, record);
  return record;
}

export interface UsageReport {
  totals: UsageTotals;
  lastTask: LastTaskUsage | null;
  provider: {
    name: ProviderName;
    model: string;
    apiBaseUrl: string;
    local: boolean;
    dataFlow: "local" | "cloud";
  };
  updatedAt: string | null;
  path: string;
}

export function buildUsageReport(record: UsageRecord, config: Config, path: string): UsageReport {
  const local = isLocalApiBaseUrl(config.apiBaseUrl);
  return {
    totals: record.totals,
    lastTask: record.lastTask ?? null,
    provider: {
      name: config.provider,
      model: config.model,
      apiBaseUrl: config.apiBaseUrl,
      local,
      dataFlow: local ? "local" : "cloud",
    },
    updatedAt: record.updatedAt || null,
    path,
  };
}

function formatUsd(value: number): string {
  if (!Number.isFinite(value) || value === 0) return "$0";
  if (value < 0.0001) {
    return "$" + value.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
  }
  return "$" + value.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
}

export function formatUsageReport(report: UsageReport): string {
  const lines: string[] = [];
  lines.push("Omarchy Dive usage (local only, no telemetry; stored at " + report.path + ")");
  lines.push(
    "requests=" +
      String(report.totals.requests) +
      " tasks=" +
      String(report.totals.tasks) +
      " prompt_tokens=" +
      String(report.totals.promptTokens) +
      " completion_tokens=" +
      String(report.totals.completionTokens) +
      " total_tokens=" +
      String(report.totals.totalTokens),
  );
  lines.push(
    report.totals.costReported
      ? "estimated_cost=" + formatUsd(report.totals.costUsd) + " (reported by provider)"
      : "estimated_cost=not reported by provider",
  );
  if (report.lastTask) {
    const task = report.lastTask;
    lines.push(
      "last_task=" +
        task.at +
        " provider=" +
        task.provider +
        " model=" +
        task.model +
        " status=" +
        task.status +
        " steps=" +
        String(task.steps) +
        " requests=" +
        String(task.requests) +
        " total_tokens=" +
        String(task.totalTokens),
    );
    if (task.timing) {
      lines.push(
        "last_timing: total=" +
          String(Math.round(task.timing.totalMs)) +
          "ms model=" +
          String(Math.round(task.timing.modelMs)) +
          "ms capture=" +
          String(Math.round(task.timing.captureMs)) +
          "ms settle=" +
          String(Math.round(task.timing.settleMs)) +
          "ms tools=" +
          String(Math.round(task.timing.toolsMs)) +
          "ms",
      );
    }
  } else {
    lines.push("last_task=none");
  }
  lines.push(
    "provider=" +
      report.provider.name +
      " model=" +
      report.provider.model +
      " endpoint=" +
      report.provider.apiBaseUrl +
      (report.provider.local
        ? " (local: screenshots/transcripts stay on this machine)"
        : " (cloud: screenshots, transcripts and quick-write text go to this provider)"),
  );
  return lines.join("\n");
}
