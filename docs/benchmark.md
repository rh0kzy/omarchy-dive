# Latency benchmark — 2026-12-20

Local capture and opt-in provider round-trip measurements for Omarchy Dive on the target machine. Reproduce with `scripts/bench-latency.ts`; the script prints Markdown by default or JSON with `--json` and sends no telemetry.

## Environment

- **Machine / display:** eDP-1 1920x1080 @ scale 1.25 (144 Hz, Hyprland/Wayland), single monitor
- **CPU:** AMD Ryzen 7 3750H with Radeon Vega Mobile Gfx
- **GPU:** AMD Radeon RX 5500M (Navi 14, `1002:7340`) + integrated AMD Picasso/Raven 2 Radeon Vega Mobile (`1002:15d8`), `amdgpu`
- **Kernel / runtime:** Linux `7.3.8-4-omarchy`, Bun `1.4.4`
- **Provider benchmark:** OpenCode Go, model `deepseek-v4.1-flash` ("DeepSeek V4.1 Flash 1214"), `reasoningEffort: low` from config, non-streaming chat completions

## Run

```bash
bun run scripts/bench-latency.ts --runs 5 --provider --provider-repeats 2 --provider-timeout-ms 20000
```

Captured 2026-12-20T19:12:15.446Z. `--provider` is opt-in and calls the configured provider with a generated synthetic image; the local capture section never sends anything off the machine.

## Local capture

Command: `captureScreen` (JPEG q80/q50, temp file + cleanup), `grim -t png -o eDP-1 -` (PNG to stdout in memory), `probeScreen` (PPM to stdout in memory), and `captureSettledScreen` (settle probes + final JPEG, capped at 3 repetitions). Five runs per mode unless noted.

| Mode | Runs | Median | Min | Max | Median size |
|---|---:|---:|---:|---:|---:|
| JPEG q80 | 5 | 55.2 ms | 52.0 ms | 68.0 ms | 194.6 KB |
| JPEG q50 | 5 | 60.1 ms | 53.3 ms | 69.3 ms | 139.9 KB |
| PNG | 5 | 179.8 ms | 163.8 ms | 194.6 ms | 259.6 KB |
| PPM probe | 5 | 58.8 ms | 51.4 ms | 63.4 ms | 5.93 MB |
| Settle-aware capture | 3 | 255.0 ms | 254.1 ms | 256.0 ms | 194.7 KB · settle median 184.0 ms |

Settle-aware capture includes PPM probes, any wait for the screen to become quiet, and the final JPEG in its total; the `settle` component is the time spent inside the settle wait.

## Provider round-trip (`--provider`)

Synthetic input: a generated **1920x1080 PNG (204.8 KB)** built in memory (`scripts/bench-latency.ts`); **no real screenshot is read or sent**. Requests are non-streaming, `reasoningEffort` from config (`low`), and each request uses a timeout of 20 s. The text-only scenario sends no image and no tools (`tools: []`); the other scenarios send the synthetic image and the full tool schema. Two runs per scenario:

| Scenario | Runs | Median | Min | Max | Finish | Tool calls |
|---|---:|---:|---:|---:|---|---|
| Text only ("reply ok", `tools: []`) | 2 | 1226.8 ms | 1215.8 ms | 1237.9 ms | `stop` | — |
| Synthetic image + tools ("reply ok") | 2 | 2056.7 ms | 1853.7 ms | 2259.8 ms | `stop` | — |
| Synthetic image + tools, call `finish` | 2 | 2741.0 ms | 2591.0 ms | 2890.9 ms | `tool_calls` | `finish` |

## Interpretation and caveats

- **Capture is a small part of each step; the model round-trip dominates.** In this run JPEG capture is ~55–60 ms and PNG is ~180 ms median, while provider requests are roughly 1.2–2.7 s. A settle-aware capture adds a bounded wait of roughly 0.2–0.3 s so the next screenshot is fresh after an action.
- **Run-to-run variance is real:** an earlier capture-only run the same day measured JPEG q80 ~78 ms median (~202 KB) and JPEG q50 ~86 ms median (~130 KB), and an earlier full run measured PNG ~274 ms median (including a 992.6 ms outlier) with different desktop content; compressed sizes and capture time vary with desktop state. Provider latency also depends on network and provider load; two repeats per scenario are enough to catch gross changes, not to make precise percentile claims.
- **Earlier reference numbers** from [`docs/superpowers/specs/2026-12-20-perception-latency-upgrade-design.md`](superpowers/specs/2026-12-20-perception-latency-upgrade-design.md) (same machine family/desktop, measured during the perception upgrade design):
  - local capture: JPEG q80 43–48 ms (~262 KB), JPEG q50 45 ms (~181 KB), PNG 136 ms (~375 KB), PPM stdout 48–57 ms (6.2 MB);
  - model (OpenCode Go `deepseek-v4.1-flash`, reasoning low, no cache): text only 1.04–1.27 s, screenshot + tools 1.35–1.44 s, screenshot + tools with a real `click` tool call 2.33–2.67 s;
  - streaming the same tool call: first reasoning delta 1.84 s, complete tool args 2.19 s, done 2.35 s.
  These are reference observations, not a controlled comparison: desktop contents, HUD/theme activity, provider load, and prompt/tool payloads differed between runs.
- **What this benchmark is not:** a full task latency measurement. An end-to-end task incurs multiple model calls, screenshots, settles, and tool actions; see `docs/demo-task.md` and the daemon `omarchy-dive timings:` log for per-task phase breakdowns.
- **Synthetic fallback:** if `grim` or `hyprctl` is unavailable (for example on a headless CI runner), `scripts/bench-latency.ts` skips real capture and reports explicitly labelled synthetic PPM parse/diff timings instead of pretending to measure a screen. The provider benchmark only runs with `--provider` and never falls back to real screenshots.
