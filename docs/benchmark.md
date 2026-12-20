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

Captured 2026-12-20T19:01:09.525Z. `--provider` is opt-in and calls the configured provider with a generated synthetic image; the local capture section never sends anything off the machine.

## Local capture

Command: `captureScreen` (JPEG q80/q50, temp file + cleanup), `grim -t png -o eDP-1 -` (PNG to stdout in memory), `probeScreen` (PPM to stdout in memory), and `captureSettledScreen` (settle probes + final JPEG, capped at 3 repetitions). Five runs per mode unless noted.

| Mode | Runs | Median | Min | Max | Median size |
|---|---:|---:|---:|---:|---:|
| JPEG q80 | 5 | 59.8 ms | 52.3 ms | 68.9 ms | 220.6 KB |
| JPEG q50 | 5 | 72.7 ms | 60.5 ms | 77.7 ms | 131.1 KB |
| PNG | 5 | 273.5 ms | 227.7 ms | 992.6 ms | 182.8 KB |
| PPM probe | 5 | 63.1 ms | 55.1 ms | 63.4 ms | 5.93 MB |
| Settle-aware capture | 3 | 262.7 ms | 229.9 ms | 578.3 ms | 220.5 KB · settle median 188.0 ms |

Settle-aware capture includes PPM probes, any wait for the screen to become quiet, and the final JPEG in its total; the `settle` component is the time spent inside the settle wait.

## Provider round-trip (`--provider`)

Synthetic input: a generated **1920x1080 PNG (204.8 KB)** built in memory (`scripts/bench-latency.ts`); **no real screenshot is read or sent**. Requests are non-streaming, `reasoningEffort` from config (`low`), and each request uses a timeout of 20 s. Two runs per scenario:

| Scenario | Runs | Median | Min | Max | Finish | Tool calls |
|---|---:|---:|---:|---:|---|---|
| Text only ("reply ok") | 2 | 1295.4 ms | 1204.7 ms | 1386.2 ms | `stop` | — |
| Synthetic image + tools ("reply ok") | 2 | 2146.0 ms | 2088.7 ms | 2203.3 ms | `stop` | — |
| Synthetic image + tools, call `finish` | 2 | 2077.1 ms | 2072.1 ms | 2082.1 ms | `tool_calls` | `finish` |

## Interpretation and caveats

- **Capture is a small part of each step; the model round-trip dominates.** In this run JPEG capture is ~60–73 ms and PNG is ~273 ms median (one 992.6 ms outlier), while provider requests are roughly 1.3–2.1 s. A settle-aware capture adds a bounded wait of roughly 0.2–0.6 s so the next screenshot is fresh after an action.
- **Run-to-run variance is real:** an earlier capture-only run the same day measured JPEG q80 ~78 ms median (~202 KB) and JPEG q50 ~86 ms median (~130 KB) on a different desktop state; desktop content changes compressed sizes and capture time. Provider latency also depends on network and provider load; two repeats per scenario are enough to catch gross changes, not to make precise percentile claims.
- **Earlier reference numbers** from [`docs/superpowers/specs/2026-12-20-perception-latency-upgrade-design.md`](superpowers/specs/2026-12-20-perception-latency-upgrade-design.md) (same machine family/desktop, measured during the perception upgrade design):
  - local capture: JPEG q80 43–48 ms (~262 KB), JPEG q50 45 ms (~181 KB), PNG 136 ms (~375 KB), PPM stdout 48–57 ms (6.2 MB);
  - model (OpenCode Go `deepseek-v4.1-flash`, reasoning low, no cache): text only 1.04–1.27 s, screenshot + tools 1.35–1.44 s, screenshot + tools with a real `click` tool call 2.33–2.67 s;
  - streaming the same tool call: first reasoning delta 1.84 s, complete tool args 2.19 s, done 2.35 s.
  These are reference observations, not a controlled comparison: desktop contents, HUD/theme activity, provider load, and prompt/tool payloads differed between runs.
- **What this benchmark is not:** a full task latency measurement. An end-to-end task incurs multiple model calls, screenshots, settles, and tool actions; see `docs/demo-task.md` and the daemon `omarchy-dive timings:` log for per-task phase breakdowns.
- **Synthetic fallback:** if `grim` or `hyprctl` is unavailable (for example on a headless CI runner), `scripts/bench-latency.ts` skips real capture and reports explicitly labelled synthetic PPM parse/diff timings instead of pretending to measure a screen. The provider benchmark only runs with `--provider` and never falls back to real screenshots.
