#!/usr/bin/env bun
import { arch, cpus, platform, release } from "node:os";
import { deflateSync } from "node:zlib";
import { type ChatMessage, type ChatResult, chatCompletion } from "../src/chat";
import { type Config, loadConfig } from "../src/config";
import { runBinaryCommand } from "../src/exec";
import { frameDiffRatio, parsePpm, type PpmFrame } from "../src/motion";
import { resolveProviderToken } from "../src/provider";
import { captureScreen, captureSettledScreen, getMonitors, type Monitor, pickMonitor, probeScreen, type Screenshot } from "../src/screen";
import { TOOL_SCHEMAS } from "../src/tools";

interface BenchOptions {
  provider: boolean;
  json: boolean;
  runs: number;
  providerRepeats: number;
  providerTimeoutMs: number;
  help: boolean;
}

interface Stats {
  medianMs: number;
  minMs: number;
  maxMs: number;
  meanMs: number;
}

interface CaptureModeResult {
  name: string;
  runs: number;
  medianMs: number | null;
  minMs: number | null;
  maxMs: number | null;
  meanMs: number | null;
  bytesMedian: number | null;
  bytesMin: number | null;
  bytesMax: number | null;
  settleMsMedian?: number | null;
  stillChangingCount?: number;
  error?: string;
}

interface CaptureReport {
  mode: "real" | "synthetic";
  runs: number;
  display?: {
    name: string;
    width: number;
    height: number;
    scale: number;
    x: number;
    y: number;
  };
  modes: CaptureModeResult[];
  reasons?: string[];
  notes: string[];
}

interface ProviderScenarioResult {
  name: string;
  repeats: number;
  medianMs: number | null;
  minMs: number | null;
  maxMs: number | null;
  meanMs: number | null;
  finishReason?: string | null;
  toolCalls?: string[];
  usage?: Record<string, number>;
  error?: string;
}

interface ProviderReport {
  provider: string;
  model: string;
  apiBaseUrl: string;
  timeoutMs: number;
  repeats: number;
  syntheticImage: {
    width: number;
    height: number;
    bytes: number;
  };
  scenarios: ProviderScenarioResult[];
  notes: string[];
}

interface BenchReport {
  tool: "omarchy-dive-bench";
  version: 1;
  date: string;
  runtime: {
    bun: string;
    platform: string;
    arch: string;
    kernel: string;
    cpu: string;
  };
  capture: CaptureReport;
  provider?: ProviderReport;
}

const USAGE = [
  "Usage: bun run scripts/bench-latency.ts [options]",
  "",
  "Options:",
  "  --provider                 Also time provider requests with a synthetic PNG (never screenshots)",
  "  --json                     Print the report as JSON instead of Markdown",
  "  --runs <n>                 Capture repetitions per mode (default: 5, range 1-50)",
  "  --provider-repeats <n>     Provider repetitions per scenario (default: 2, range 1-10)",
  "  --provider-timeout-ms <n>  Per-request provider timeout in ms (default: 15000, range 1000-120000)",
  "  -h, --help                 Show this help",
  "",
  "Local capture modes: JPEG q80, JPEG q50, PNG, PPM probe and settle-aware capture.",
  "If grim/hyprctl are unavailable, no screen is touched and synthetic helper timings are reported.",
].join("\n");

function parsePositiveInt(flag: string, value: string, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(flag + " must be an integer between " + String(min) + " and " + String(max));
  }
  return parsed;
}

function parseArgs(argv: string[]): BenchOptions {
  const options: BenchOptions = {
    provider: false,
    json: false,
    runs: 5,
    providerRepeats: 2,
    providerTimeoutMs: 15000,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      options.help = true;
      continue;
    }
    if (arg === "--provider") {
      options.provider = true;
      continue;
    }
    if (arg === "--json") {
      options.json = true;
      continue;
    }
    const valueFor = (flag: string): string => {
      if (arg === flag) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) throw new Error(flag + " requires a value");
        i += 1;
        return next;
      }
      if (arg.startsWith(flag + "=")) return arg.slice(flag.length + 1);
      throw new Error("unknown option: " + arg);
    };
    if (arg === "--runs" || arg.startsWith("--runs=")) {
      options.runs = parsePositiveInt("--runs", valueFor("--runs"), 1, 50);
      continue;
    }
    if (arg === "--provider-repeats" || arg.startsWith("--provider-repeats=")) {
      options.providerRepeats = parsePositiveInt("--provider-repeats", valueFor("--provider-repeats"), 1, 10);
      continue;
    }
    if (arg === "--provider-timeout-ms" || arg.startsWith("--provider-timeout-ms=")) {
      options.providerTimeoutMs = parsePositiveInt("--provider-timeout-ms", valueFor("--provider-timeout-ms"), 1000, 120000);
      continue;
    }
    throw new Error("unknown option: " + arg);
  }
  return options;
}

function stats(samples: number[]): Stats {
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  return { medianMs: median, minMs: min, maxMs: max, meanMs: mean };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function modeResult(name: string, times: number[], bytes: number[]): CaptureModeResult {
  const timing = stats(times);
  const size = stats(bytes);
  return {
    name,
    runs: times.length,
    medianMs: round2(timing.medianMs),
    minMs: round2(timing.minMs),
    maxMs: round2(timing.maxMs),
    meanMs: round2(timing.meanMs),
    bytesMedian: Math.round(size.medianMs),
    bytesMin: Math.round(size.minMs),
    bytesMax: Math.round(size.maxMs),
  };
}

async function timeCapture(run: () => Promise<Screenshot>): Promise<{ ms: number; bytes: number }> {
  const started = performance.now();
  const screenshot = await run();
  return { ms: performance.now() - started, bytes: screenshot.bytes };
}

async function timeBytes(run: () => Promise<Buffer>): Promise<{ ms: number; bytes: number }> {
  const started = performance.now();
  const bytes = await run();
  return { ms: performance.now() - started, bytes: bytes.length };
}

function syntheticPpm(width: number, height: number): Buffer {
  const header = Buffer.from("P6\n" + String(width) + " " + String(height) + "\n255\n", "ascii");
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 3;
      pixels[index] = (x * 255) / width;
      pixels[index + 1] = (y * 255) / height;
      pixels[index + 2] = (x + y) % 256;
    }
  }
  return Buffer.concat([header, pixels]);
}

function syntheticCaptureReport(reason: string, runs: number): CaptureReport {
  const width = 1920;
  const height = 1080;
  const bufferA = syntheticPpm(width, height);
  const bufferB = Buffer.alloc(bufferA.length);
  bufferA.copy(bufferB, 0, 0, 64);
  const pixelStart = bufferA.length - width * height * 3;
  for (let y = 0; y < 64; y += 1) {
    for (let x = 0; x < 64; x += 1) {
      const index = pixelStart + (y * width + x) * 3;
      bufferB[index] = (bufferA[index] + 90) % 256;
    }
  }
  const parseTimes: number[] = [];
  const diffTimes: number[] = [];
  const parseBytes: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const parseStart = performance.now();
    const parsed = parsePpm(bufferA);
    parseTimes.push(performance.now() - parseStart);
    if (!parsed) throw new Error("synthetic PPM fixture did not parse");
    parseBytes.push(bufferA.length);
  }
  const frameA = parsePpm(bufferA);
  const frameB = parsePpm(bufferB);
  if (!frameA || !frameB) throw new Error("synthetic PPM fixture did not parse");
  for (let i = 0; i < runs; i += 1) {
    const diffStart = performance.now();
    frameDiffRatio(frameA, frameB);
    diffTimes.push(performance.now() - diffStart);
  }
  const diffResult = modeResult("synthetic-frame-diff", diffTimes, parseBytes);
  const parseResult = modeResult("synthetic-ppm-parse", parseTimes, parseBytes);
  return {
    mode: "synthetic",
    runs,
    modes: [parseResult, diffResult],
    reasons: [reason],
    notes: [
      "grim or hyprctl unavailable; no real screen capture was attempted.",
      "These are synthetic helper timings (1920x1080 PPM parse/diff) and are not capture latencies.",
    ],
  };
}

async function runRealCaptureModes(monitor: Monitor, baseConfig: Config, runs: number): Promise<CaptureReport> {
  const modes: CaptureModeResult[] = [];
  const captureQuality = (quality: number) => ({
    ...baseConfig.capture,
    format: "jpeg" as const,
    quality,
    mode: "monitor" as const,
    monitor: monitor.name,
  });
  const blockedApps: string[] = [];

  for (const [name, quality] of [
    ["jpeg-q80", 80],
    ["jpeg-q50", 50],
  ] as const) {
    const times: number[] = [];
    const bytes: number[] = [];
    for (let i = 0; i < runs; i += 1) {
      const result = await timeCapture(() =>
        captureScreen({
          config: captureQuality(quality),
          maxBytes: baseConfig.maxScreenshotBytes,
          monitor,
          blockedApps,
          timeoutMs: 10000,
        })
      );
      times.push(result.ms);
      bytes.push(result.bytes);
    }
    modes.push(modeResult(name, times, bytes));
  }

  const pngTimes: number[] = [];
  const pngBytes: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const result = await timeBytes(async () => {
      const png = await runBinaryCommand("grim", ["-t", "png", "-o", monitor.name, "-"], { timeoutMs: 10000 });
      if (png.timedOut) throw new Error("grim PNG timed out");
      if (png.code !== 0) throw new Error("grim PNG failed: " + (png.stderr.trim() || png.error || String(png.code)));
      if (png.stdout.length === 0) throw new Error("grim PNG produced empty output");
      return png.stdout;
    });
    pngTimes.push(result.ms);
    pngBytes.push(result.bytes);
  }
  modes.push(modeResult("png", pngTimes, pngBytes));

  const ppmTimes: number[] = [];
  const ppmBytes: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const result = await timeBytes(() =>
      probeScreen({
        config: captureQuality(80),
        monitor,
        blockedApps,
        timeoutMs: 10000,
      })
    );
    ppmTimes.push(result.ms);
    ppmBytes.push(result.bytes);
  }
  modes.push(modeResult("ppm-probe", ppmTimes, ppmBytes));

  const settleRuns = Math.max(1, Math.min(runs, 3));
  const settleTimes: number[] = [];
  const settleBytes: number[] = [];
  const settleReported: number[] = [];
  let stillChangingCount = 0;
  for (let i = 0; i < settleRuns; i += 1) {
    const result = await timeCapture(async () => {
      const settled = await captureSettledScreen({
        config: captureQuality(80),
        maxBytes: baseConfig.maxScreenshotBytes,
        monitor,
        blockedApps,
        timeoutMs: 10000,
      });
      settleReported.push(settled.settleMs);
      if (settled.stillChanging) stillChangingCount += 1;
      return settled.screenshot;
    });
    settleTimes.push(result.ms);
    settleBytes.push(result.bytes);
  }
  const settleResult = modeResult("settle-capture", settleTimes, settleBytes);
  settleResult.settleMsMedian = round2(stats(settleReported).medianMs);
  settleResult.stillChangingCount = stillChangingCount;
  modes.push(settleResult);

  return {
    mode: "real",
    runs,
    display: {
      name: monitor.name,
      width: monitor.width,
      height: monitor.height,
      scale: monitor.scale,
      x: monitor.x,
      y: monitor.y,
    },
    modes,
    notes: [
      "JPEG q80/q50 use captureScreen (temp file + cleanup); PNG and PPM are captured to stdout in memory.",
      "settle-capture is measured separately and capped at 3 repetitions; its total includes PPM probes and the final JPEG.",
    ],
  };
}

async function runCaptureBenchmark(config: Config, runs: number): Promise<CaptureReport> {
  if (!Bun.which("grim") || !Bun.which("hyprctl")) {
    return syntheticCaptureReport("grim and/or hyprctl not found", runs);
  }
  let monitor: Monitor;
  try {
    monitor = pickMonitor(await getMonitors());
  } catch (error) {
    return syntheticCaptureReport("could not detect monitor: " + (error instanceof Error ? error.message : String(error)), runs);
  }
  try {
    return await runRealCaptureModes(monitor, config, runs);
  } catch (error) {
    return syntheticCaptureReport("real capture benchmark failed: " + (error instanceof Error ? error.message : String(error)), runs);
  }
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function makeSyntheticPng(width: number, height: number): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 3;
      const checker = ((x >> 5) + (y >> 5)) & 1;
      raw[offset] = Math.floor((x * 255) / width);
      raw[offset + 1] = Math.floor((y * 255) / height);
      raw[offset + 2] = checker ? 220 : 80;
    }
  }
  return Buffer.concat([signature, pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw, { level: 6 })), pngChunk("IEND", Buffer.alloc(0))]);
}

function usageSummary(usage: unknown): Record<string, number> | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const record = usage as Record<string, unknown>;
  const result: Record<string, number> = {};
  for (const key of ["prompt_tokens", "completion_tokens", "total_tokens"]) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) result[key] = value;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

async function runProviderBenchmark(options: BenchOptions, baseConfig: Config): Promise<ProviderReport> {
  const config: Config = { ...baseConfig, modelTimeoutMs: options.providerTimeoutMs };
  const token = await resolveProviderToken(config);
  const image = makeSyntheticPng(1920, 1080);
  const imageUrl = "data:image/png;base64," + image.toString("base64");
  const syntheticImage = { width: 1920, height: 1080, bytes: image.length };

  const userText = "Reply with the single word: ok";
  const imagePart = { type: "image_url" as const, image_url: { url: imageUrl } };
  const scenarios: Array<{ name: string; messages: ChatMessage[]; tools: typeof TOOL_SCHEMAS; maxTokens: number }> = [
    {
      name: "text-only",
      messages: [{ role: "user", content: userText }],
      tools: [],
      maxTokens: 32,
    },
    {
      name: "image-tools",
      messages: [{ role: "user", content: [{ type: "text", text: userText }, imagePart] }],
      tools: TOOL_SCHEMAS,
      maxTokens: 64,
    },
    {
      name: "tool-call",
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "Call the finish tool with the message exactly: ok" }, imagePart],
        },
      ],
      tools: TOOL_SCHEMAS,
      maxTokens: 256,
    },
  ];

  const results: ProviderScenarioResult[] = [];
  const sessionId = "omarchy-dive-bench-" + String(Date.now());
  for (const scenario of scenarios) {
    const times: number[] = [];
    let last: ChatResult | null = null;
    let error: string | undefined;
    for (let i = 0; i < options.providerRepeats; i += 1) {
      const started = performance.now();
      try {
        last = await chatCompletion({
          config,
          token,
          messages: scenario.messages,
          tools: scenario.tools,
          sessionId,
          maxTokens: scenario.maxTokens,
        });
        times.push(performance.now() - started);
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
        break;
      }
    }
    if (times.length === 0) {
      results.push({
        name: scenario.name,
        repeats: 0,
        medianMs: null,
        minMs: null,
        maxMs: null,
        meanMs: null,
        error,
      });
      continue;
    }
    const timing = stats(times);
    results.push({
      name: scenario.name,
      repeats: times.length,
      medianMs: round2(timing.medianMs),
      minMs: round2(timing.minMs),
      maxMs: round2(timing.maxMs),
      meanMs: round2(timing.meanMs),
      finishReason: last?.finishReason ?? null,
      toolCalls: last?.toolCalls.map((call) => call.function.name) ?? [],
      usage: last ? usageSummary(last.usage) : undefined,
      error,
    });
  }

  return {
    provider: config.provider,
    model: config.model,
    apiBaseUrl: config.apiBaseUrl,
    timeoutMs: options.providerTimeoutMs,
    repeats: options.providerRepeats,
    syntheticImage,
    scenarios: results,
    notes: [
      "Provider mode is opt-in; it makes real API calls using the configured provider and credentials.",
      "Image requests use a generated synthetic 1920x1080 PNG; no real screenshot is read or sent.",
      "Text-only requests include no image and no tools (tools: []).",
      "Requests are non-streaming with reasoning_effort from config; latency varies with network and provider load.",
    ],
  };
}

function formatMs(value: number | null): string {
  if (value === null) return "—";
  return value.toFixed(1) + " ms";
}

function formatBytes(value: number | null): string {
  if (value === null) return "—";
  if (value >= 1024 * 1024) return (value / (1024 * 1024)).toFixed(2) + " MB";
  if (value >= 1024) return (value / 1024).toFixed(1) + " KB";
  return String(value) + " B";
}

function formatMarkdown(report: BenchReport): string {
  const lines: string[] = [];
  lines.push("# Omarchy Dive latency benchmark");
  lines.push("");
  lines.push("- Date: " + report.date);
  lines.push("- Runtime: Bun " + report.runtime.bun + " on " + report.runtime.platform + "/" + report.runtime.arch + ", kernel " + report.runtime.kernel);
  lines.push("- CPU: " + report.runtime.cpu);
  lines.push("");
  lines.push("## Local capture");
  lines.push("");
  const capture = report.capture;
  if (capture.mode === "real" && capture.display) {
    lines.push(
      "Display: " +
        capture.display.name +
        " " +
        String(capture.display.width) +
        "x" +
        String(capture.display.height) +
        " @ scale " +
        String(capture.display.scale) +
        " (" +
        String(capture.runs) +
        " runs per mode)"
    );
  } else {
    lines.push("Mode: synthetic fallback (" + String(capture.runs) + " runs per helper)");
    for (const reason of capture.reasons ?? []) lines.push("- Reason: " + reason);
  }
  lines.push("");
  lines.push("| Mode | Runs | Median | Min | Max | Median size |");
  lines.push("|---|---:|---:|---:|---:|---:|");
  for (const mode of capture.modes) {
    const settleNote = mode.settleMsMedian !== undefined ? " · settle " + formatMs(mode.settleMsMedian) : "";
    lines.push(
      "| " +
        mode.name +
        " | " +
        String(mode.runs) +
        " | " +
        formatMs(mode.medianMs) +
        " | " +
        formatMs(mode.minMs) +
        " | " +
        formatMs(mode.maxMs) +
        " | " +
        formatBytes(mode.bytesMedian) +
        settleNote +
        " |"
    );
  }
  for (const note of capture.notes) lines.push("- " + note);

  const provider = report.provider;
  if (provider) {
    lines.push("");
    lines.push("## Provider (`--provider`)");
    lines.push("");
    lines.push(
      "Provider: " +
        provider.provider +
        " · Model: " +
        provider.model +
        " · Synthetic image: " +
        String(provider.syntheticImage.width) +
        "x" +
        String(provider.syntheticImage.height) +
        " PNG (" +
        formatBytes(provider.syntheticImage.bytes) +
        ") · timeout " +
        String(provider.timeoutMs) +
        " ms"
    );
    lines.push("");
    lines.push("| Scenario | Runs | Median | Min | Max | Finish | Tool calls |");
    lines.push("|---|---:|---:|---:|---:|---|---|");
    for (const scenario of provider.scenarios) {
      const finish = scenario.error ? "error: " + scenario.error : (scenario.finishReason ?? "—");
      const toolCalls = scenario.toolCalls && scenario.toolCalls.length > 0 ? scenario.toolCalls.join(", ") : "—";
      lines.push(
        "| " +
          scenario.name +
          " | " +
          String(scenario.repeats) +
          " | " +
          formatMs(scenario.medianMs) +
          " | " +
          formatMs(scenario.minMs) +
          " | " +
          formatMs(scenario.maxMs) +
          " | " +
          finish +
          " | " +
          toolCalls +
          " |"
      );
    }
    for (const note of provider.notes) lines.push("- " + note);
  }
  lines.push("");
  return lines.join("\n");
}

async function main(): Promise<void> {
  let options: BenchOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error("bench-latency: " + (error instanceof Error ? error.message : String(error)));
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const config = loadConfig();
  const report: BenchReport = {
    tool: "omarchy-dive-bench",
    version: 1,
    date: new Date().toISOString(),
    runtime: {
      bun: Bun.version,
      platform: platform(),
      arch: arch(),
      kernel: release(),
      cpu: cpus()[0]?.model ?? "unknown",
    },
    capture: await runCaptureBenchmark(config, options.runs),
  };
  let providerFailed = false;
  if (options.provider) {
    try {
      report.provider = await runProviderBenchmark(options, config);
      providerFailed = report.provider.scenarios.some((scenario) => Boolean(scenario.error));
    } catch (error) {
      console.error("bench-latency: provider benchmark failed: " + (error instanceof Error ? error.message : String(error)));
      providerFailed = true;
    }
  }
  if (options.json) console.log(JSON.stringify(report, null, 2));
  else console.log(formatMarkdown(report));
  if (providerFailed) process.exitCode = 1;
}

await main();
