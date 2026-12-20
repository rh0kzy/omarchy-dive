import { describe, expect, test } from "bun:test";
import { runBinaryCommand } from "../src/exec";
import {
  captureScreen,
  captureSettledScreen,
  findBlockedApp,
  getActiveWindow,
  getActiveWindowInfo,
  getMonitors,
  jpegDimensions,
  pickMonitor,
  pixelToLayout,
  probeScreen,
  SETTLE_POLL_MS,
  SETTLE_QUIET_MS,
  SETTLE_TIMEOUT_MS,
} from "../src/screen";
import type { RunCommand } from "../src/exec";

const monitor = { name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true };
const monitorCfg = { format: "jpeg" as const, quality: 80, mode: "monitor" as const };

function fakeJpeg(width: number, height: number): Buffer {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0xff, 0xd9,
  ]);
}

describe("screen", () => {
  test("converts screenshot pixels to Hyprland layout coordinates", () => {
    expect(pixelToLayout(monitor, 0, 0)).toEqual({ x: 0, y: 0 });
    expect(pixelToLayout(monitor, 960, 540)).toEqual({ x: 768, y: 432 });
    expect(pixelToLayout(monitor, 1919, 1079)).toEqual({ x: 1535, y: 863 });
    expect(pixelToLayout({ ...monitor, x: 1536, y: 0 }, 100, 100)).toEqual({ x: 1616, y: 80 });
    expect(pixelToLayout({ ...monitor, name: "window", x: 768, y: 22, width: 940, height: 1052 }, 100, 100)).toEqual({ x: 848, y: 102 });
  });

  test("parses monitors and picks the focused one or a named one", async () => {
    const run: RunCommand = async () => ({
      code: 0,
      stderr: "",
      timedOut: false,
      stdout: JSON.stringify([
        { name: "HDMI-A-1", width: 2560, height: 1440, scale: 1, x: 1920, y: 0, focused: false },
        { name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true },
      ]),
    });
    const monitors = await getMonitors(run);
    expect(monitors.length).toBe(2);
    expect(monitors[1]).toEqual(monitor);
    expect(pickMonitor(monitors).name).toBe("eDP-1");
    expect(pickMonitor(monitors, "HDMI-A-1").name).toBe("HDMI-A-1");
  });

  test("captureScreen runs grim jpeg with monitor and cleans up", async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const unlinked: string[] = [];
    const run: RunCommand = async (cmd, args) => {
      calls.push({ cmd, args });
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    const shot = await captureScreen({
      config: monitorCfg,
      maxBytes: 1000,
      run,
      monitor,
      tmpDir: "/tmp/opendive-test-shots",
      readFile: () => Buffer.from("fakejpeg"),
      unlink: (p) => unlinked.push(p),
      filePrefix: "shot-",
    });
    expect(calls[0].cmd).toBe("grim");
    expect(calls[0].args.slice(0, 6)).toEqual(["-t", "jpeg", "-q", "80", "-o", "eDP-1"]);
    expect(shot.dataUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(shot.bytes).toBe(8);
    expect(shot.width).toBe(1920);
    expect(unlinked.length).toBe(1);
  });

  test("captureScreen pins a configured monitor by name", async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const run: RunCommand = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "hyprctl") {
        return {
          code: 0,
          stderr: "",
          timedOut: false,
          stdout: JSON.stringify([
            { name: "HDMI-A-1", width: 2560, height: 1440, scale: 1, x: 1920, y: 0, focused: false },
            { name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true },
          ]),
        };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    const shot = await captureScreen({
      config: { format: "jpeg", quality: 80, mode: "monitor", monitor: "HDMI-A-1" },
      maxBytes: 1000,
      run,
      tmpDir: "/tmp/opendive-test-shots",
      readFile: () => Buffer.from("fakejpeg"),
      unlink: () => {},
    });
    expect(calls.find((c) => c.cmd === "grim")?.args.slice(0, 6)).toEqual(["-t", "jpeg", "-q", "80", "-o", "HDMI-A-1"]);
    expect(shot.monitor.name).toBe("HDMI-A-1");
    expect(shot.width).toBe(2560);
    expect(shot.monitor.x).toBe(1920);
  });

  test("window mode captures only the focused window region and maps coordinates", async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const run: RunCommand = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "hyprctl" && args[0] === "monitors") {
        return { code: 0, stdout: JSON.stringify([monitor]), stderr: "", timedOut: false };
      }
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return { code: 0, stdout: JSON.stringify({ at: [768, 22], size: [752, 842] }), stderr: "", timedOut: false };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    const unlinked: string[] = [];
    const shot = await captureScreen({
      config: { format: "jpeg", quality: 80, mode: "window" },
      maxBytes: 5000,
      run,
      tmpDir: "/tmp/opendive-test-shots",
      readFile: () => fakeJpeg(940, 1052),
      unlink: (p) => unlinked.push(p),
    });
    const grim = calls.find((c) => c.cmd === "grim");
    expect(grim?.args.slice(0, 6)).toEqual(["-t", "jpeg", "-q", "80", "-g", "768,22 752x842"]);
    expect(shot.width).toBe(940);
    expect(shot.height).toBe(1052);
    expect(shot.monitor).toMatchObject({ name: "window", x: 768, y: 22, width: 940, height: 1052, scale: 1.25 });
    expect(pixelToLayout(shot.monitor, 0, 0)).toEqual({ x: 768, y: 22 });
    expect(unlinked.length).toBe(1);
  });

  test("getActiveWindow rejects missing geometry", async () => {
    const run: RunCommand = async () => ({ code: 0, stdout: "{}", stderr: "", timedOut: false });
    await expect(getActiveWindow(run)).rejects.toThrow("No focused window");
    expect(jpegDimensions(Buffer.from("notjpeg"))).toBeNull();
    expect(jpegDimensions(fakeJpeg(123, 456))).toEqual({ width: 123, height: 456 });
  });

  test("findBlockedApp matches class/initialClass only, never title", () => {
    expect(
      findBlockedApp(
        { class: "org.keepassxc.KeePassXC", initialClass: "keepassxc", title: "Vault" },
        ["keepassxc"],
      ),
    ).toBe("keepassxc");
    expect(findBlockedApp({ class: "firefox", initialClass: "firefox", title: "1password blog" }, ["1password"])).toBeNull();
  });

  test("getActiveWindowInfo reads class fields from hyprctl activewindow", async () => {
    const run: RunCommand = async () => ({
      code: 0,
      stdout: JSON.stringify({ class: "Bitwarden", initialClass: "bitwarden", title: "Vault" }),
      stderr: "",
      timedOut: false,
    });
    expect(await getActiveWindowInfo(run)).toEqual({ class: "Bitwarden", initialClass: "bitwarden", title: "Vault" });
    const bad: RunCommand = async () => ({ code: 1, stdout: "", stderr: "no wayland", timedOut: false });
    await expect(getActiveWindowInfo(bad)).rejects.toThrow("hyprctl activewindow");
  });

  test("captureScreen refuses when active app is blocked", async () => {
    const calls: string[] = [];
    const run: RunCommand = async (cmd, args) => {
      calls.push([cmd, ...args].join(" "));
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return {
          code: 0,
          stdout: JSON.stringify({ class: "Bitwarden", initialClass: "bitwarden", title: "Vault" }),
          stderr: "",
          timedOut: false,
        };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    await expect(
      captureScreen({
        config: monitorCfg,
        maxBytes: 1000,
        run,
        monitor,
        blockedApps: ["bitwarden"],
        readFile: () => Buffer.from("x"),
        unlink: () => {},
      }),
    ).rejects.toThrow("Capture blocked: active app is a blocked app (bitwarden)");
    expect(calls.some((c) => c.startsWith("grim "))).toBe(false);
  });

  test("captureScreen rejects when grim fails or screenshot is too large", async () => {
    const runFail: RunCommand = async () => ({ code: 1, stdout: "", stderr: "no wayland", timedOut: false });
    await expect(captureScreen({ config: monitorCfg, maxBytes: 1000, run: runFail, monitor, readFile: () => Buffer.from("x"), unlink: () => {} })).rejects.toThrow("no wayland");
    const runOk: RunCommand = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false });
    await expect(captureScreen({ config: monitorCfg, maxBytes: 2, run: runOk, monitor, readFile: () => Buffer.from("toolarge"), unlink: () => {} })).rejects.toThrow("too large");
  });
});

function ppmFrame(width: number, height: number, fill: (x: number, y: number) => number): Buffer {
  const header = Buffer.from("P6\n" + width + " " + height + "\n255\n", "ascii");
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const value = fill(x, y);
      const i = (y * width + x) * 3;
      pixels[i] = value;
      pixels[i + 1] = value;
      pixels[i + 2] = value;
    }
  }
  return Buffer.concat([header, pixels]);
}

const fakeShot = {
  dataUrl: "data:image/jpeg;base64,RkFLRQ==",
  mime: "image/jpeg" as const,
  width: 1920,
  height: 1080,
  bytes: 4,
  monitor,
};

describe("runBinaryCommand", () => {
  test("captures binary stdout and exit code", async () => {
    const ok = await runBinaryCommand(process.execPath, ["-e", "process.stdout.write(Buffer.from([0,255,10,65]))"]);
    expect(ok.code).toBe(0);
    expect(ok.timedOut).toBe(false);
    expect(Array.from(ok.stdout)).toEqual([0, 255, 10, 65]);

    const failed = await runBinaryCommand(process.execPath, ["-e", 'process.stderr.write("boom"); process.exit(3)']);
    expect(failed.code).toBe(3);
    expect(failed.stderr).toContain("boom");
  });

  test("kills an in-flight child when the signal aborts", async () => {
    const controller = new AbortController();
    const started = performance.now();
    const pending = runBinaryCommand(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], {
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 30);
    const result = await pending;
    expect(result.error).toBe("Aborted");
    expect(result.code).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);

    const pre = new AbortController();
    pre.abort();
    const immediate = await runBinaryCommand(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], {
      signal: pre.signal,
    });
    expect(immediate.error).toBe("Aborted");
    expect(immediate.stdout.length).toBe(0);
  });
});

describe("probeScreen", () => {
  test("runs grim ppm to stdout for the target monitor", async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const expected = ppmFrame(2, 2, () => 7);
    const buf = await probeScreen({
      config: monitorCfg,
      monitor,
      runBinary: async (cmd, args) => {
        calls.push({ cmd, args });
        return { code: 0, stdout: expected, stderr: "", timedOut: false };
      },
    });
    expect(calls).toEqual([{ cmd: "grim", args: ["-t", "ppm", "-o", "eDP-1", "-"] }]);
    expect(buf.equals(expected)).toBe(true);
  });

  test("window mode passes active window geometry and marker", async () => {
    const calls: string[][] = [];
    const run: RunCommand = async (cmd, args) => {
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return { code: 0, stdout: JSON.stringify({ class: "firefox", initialClass: "firefox", at: [768, 22], size: [752, 842] }), stderr: "", timedOut: false };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    await probeScreen({
      config: { format: "jpeg", quality: 80, mode: "window" },
      monitor,
      run,
      runBinary: async (_cmd, args) => {
        calls.push(args);
        return { code: 0, stdout: ppmFrame(1, 1, () => 1), stderr: "", timedOut: false };
      },
    });
    expect(calls).toEqual([["-t", "ppm", "-g", "768,22 752x842", "-"]]);
  });

  test("refuses blocked apps before running grim", async () => {
    let grimCalls = 0;
    const run: RunCommand = async (cmd, args) => {
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return { code: 0, stdout: JSON.stringify({ class: "Bitwarden", initialClass: "bitwarden", title: "Vault" }), stderr: "", timedOut: false };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    await expect(
      probeScreen({
        config: monitorCfg,
        monitor,
        blockedApps: ["bitwarden"],
        run,
        runBinary: async () => {
          grimCalls += 1;
          return { code: 0, stdout: Buffer.alloc(0), stderr: "", timedOut: false };
        },
      }),
    ).rejects.toThrow("Capture blocked: active app is a blocked app (bitwarden)");
    expect(grimCalls).toBe(0);
  });

  test("propagates grim errors", async () => {
    await expect(
      probeScreen({
        config: monitorCfg,
        monitor,
        runBinary: async () => ({ code: 1, stdout: Buffer.alloc(0), stderr: "no wayland", timedOut: false }),
      }),
    ).rejects.toThrow("no wayland");
    await expect(
      probeScreen({
        config: monitorCfg,
        monitor,
        runBinary: async () => ({ code: null, stdout: Buffer.alloc(0), stderr: "", timedOut: true }),
      }),
    ).rejects.toThrow("timed out");
    await expect(
      probeScreen({
        config: monitorCfg,
        monitor,
        runBinary: async () => ({ code: 0, stdout: Buffer.alloc(0), stderr: "", timedOut: false }),
      }),
    ).rejects.toThrow("empty output");
  });
});

describe("captureSettledScreen", () => {
  const config = monitorCfg;
  const black = ppmFrame(100, 100, () => 0);
  const changedFrame = ppmFrame(100, 100, (x, y) => (x >= 20 && x < 50 && y >= 20 && y < 50 ? 220 : 0));

  function fakeClock() {
    let t = 0;
    return {
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
    };
  }

  test("returns early once the screen is quiet and uses the normal JPEG capture", async () => {
    const clock = fakeClock();
    let probes = 0;
    let captureCalls = 0;
    const result = await captureSettledScreen({
      config,
      monitor,
      ...clock,
      probe: async () => {
        probes += 1;
        return black;
      },
      capture: async () => {
        captureCalls += 1;
        return fakeShot;
      },
    });
    expect(result.screenshot).toBe(fakeShot);
    expect(result.stillChanging).toBe(false);
    expect(result.settleMs).toBe(SETTLE_QUIET_MS);
    expect(probes).toBe(3);
    expect(captureCalls).toBe(1);
    expect(SETTLE_POLL_MS).toBe(60);
    expect(SETTLE_TIMEOUT_MS).toBe(500);
  });

  test("waits through changing frames and settles after the configured quiet window", async () => {
    const clock = fakeClock();
    const frames = [black, changedFrame, changedFrame, changedFrame];
    const result = await captureSettledScreen({
      config,
      monitor,
      quietMs: 120,
      pollMs: 60,
      ...clock,
      probe: async () => frames.shift() ?? changedFrame,
      capture: async () => fakeShot,
    });
    expect(result.stillChanging).toBe(false);
    expect(result.settleMs).toBe(180);
  });

  test("returns stillChanging on timeout but still captures the JPEG", async () => {
    const clock = fakeClock();
    let probes = 0;
    let captureCalls = 0;
    const result = await captureSettledScreen({
      config,
      monitor,
      ...clock,
      probe: async () => {
        probes += 1;
        return probes % 2 === 1 ? black : changedFrame;
      },
      capture: async () => {
        captureCalls += 1;
        return fakeShot;
      },
    });
    expect(result.stillChanging).toBe(true);
    expect(result.settleMs).toBeGreaterThanOrEqual(SETTLE_TIMEOUT_MS);
    expect(result.screenshot).toBe(fakeShot);
    expect(captureCalls).toBe(1);
  });

  test("abort during polling rejects with AbortError and skips capture", async () => {
    const controller = new AbortController();
    let probes = 0;
    let captures = 0;
    await expect(
      captureSettledScreen({
        config,
        monitor,
        signal: controller.signal,
        now: () => 0,
        sleep: async () => {
          controller.abort();
        },
        probe: async () => {
          probes += 1;
          return black;
        },
        capture: async () => {
          captures += 1;
          return fakeShot;
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(probes).toBe(1);
    expect(captures).toBe(0);
  });
});

describe("captureSettledScreen edge cases", () => {
  const config = monitorCfg;
  const black = ppmFrame(100, 100, () => 0);
  const changedFrame = ppmFrame(100, 100, (x, y) => (x >= 20 && x < 50 && y >= 20 && y < 50 ? 220 : 0));

  test("compares at least two frames when the first probe is slower than quietMs", async () => {
    let t = 0;
    let probes = 0;
    const result = await captureSettledScreen({
      config,
      monitor,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
      probe: async () => {
        probes += 1;
        if (probes === 1) t += 150;
        return black;
      },
      capture: async () => fakeShot,
    });
    expect(result.stillChanging).toBe(false);
    expect(probes).toBe(3);
    expect(result.settleMs).toBe(270);
  });

  test("returns stillChanging without crashing on a malformed probe frame", async () => {
    let t = 0;
    let probes = 0;
    let captures = 0;
    const result = await captureSettledScreen({
      config,
      monitor,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
      probe: async () => {
        probes += 1;
        return Buffer.from("not a ppm");
      },
      capture: async () => {
        captures += 1;
        return fakeShot;
      },
    });
    expect(result.stillChanging).toBe(true);
    expect(result.screenshot).toBe(fakeShot);
    expect(probes).toBe(1);
    expect(captures).toBe(1);
  });

  test("rejects with AbortError when the signal aborts during a probe", async () => {
    const controller = new AbortController();
    let captures = 0;
    await expect(
      captureSettledScreen({
        config,
        monitor,
        signal: controller.signal,
        now: () => 0,
        sleep: async () => {},
        probe: async () => {
          controller.abort();
          return black;
        },
        capture: async () => {
          captures += 1;
          return fakeShot;
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(captures).toBe(0);
  });

  test("rejects with AbortError when the signal aborts during final capture", async () => {
    const controller = new AbortController();
    let t = 0;
    await expect(
      captureSettledScreen({
        config,
        monitor,
        signal: controller.signal,
        now: () => t,
        sleep: async (ms) => {
          t += ms;
        },
        probe: async () => black,
        capture: async () => {
          controller.abort();
          return fakeShot;
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  test("clamps probe timeouts to the settle budget and falls back when a probe times out", async () => {
    let t = 0;
    const timeouts: number[] = [];
    const result = await captureSettledScreen({
      config,
      monitor,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
      probe: async (opts) => {
        const timeout = opts.timeoutMs ?? 0;
        timeouts.push(timeout);
        t += Math.min(150, timeout);
        if (timeout < 150) throw new Error("grim probe timed out");
        return timeouts.length % 2 === 1 ? black : changedFrame;
      },
      capture: async () => fakeShot,
    });
    expect(result.stillChanging).toBe(true);
    expect(result.screenshot).toBe(fakeShot);
    expect(result.settleMs).toBeLessThanOrEqual(SETTLE_TIMEOUT_MS);
    expect(timeouts.length).toBeGreaterThanOrEqual(2);
    expect(timeouts[0]).toBeLessThanOrEqual(SETTLE_TIMEOUT_MS);
    for (let i = 1; i < timeouts.length; i += 1) {
      expect(timeouts[i]).toBeLessThanOrEqual(timeouts[i - 1]);
    }
  });
});

describe("screen capture abort handling", () => {
  test("probeScreen forwards the signal and rejects with AbortError when aborted", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | undefined;
    await expect(
      probeScreen({
        config: monitorCfg,
        monitor,
        signal: controller.signal,
        runBinary: async (_cmd, _args, options) => {
          seenSignal = options?.signal;
          controller.abort();
          return { code: null, stdout: Buffer.alloc(0), stderr: "", timedOut: false, error: "Aborted" };
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(seenSignal).toBe(controller.signal);
  });

  test("captureScreen skips grim for a pre-aborted signal and forwards abort to grim", async () => {
    const pre = new AbortController();
    pre.abort();
    let grimCalls = 0;
    await expect(
      captureScreen({
        config: monitorCfg,
        monitor,
        signal: pre.signal,
        run: async (cmd, args, options) => {
          if (cmd === "grim") grimCalls += 1;
          return { code: 0, stdout: "", stderr: "", timedOut: false };
        },
        readFile: () => Buffer.from("x"),
        unlink: () => {},
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(grimCalls).toBe(0);

    const controller = new AbortController();
    let seenSignal: AbortSignal | undefined;
    let unlinked = 0;
    await expect(
      captureScreen({
        config: monitorCfg,
        monitor,
        signal: controller.signal,
        run: async (cmd, _args, options) => {
          if (cmd === "grim") {
            seenSignal = options?.signal;
            controller.abort();
            return { code: null, stdout: "", stderr: "", timedOut: false, error: "Aborted" };
          }
          return { code: 0, stdout: "", stderr: "", timedOut: false };
        },
        readFile: () => fakeJpeg(10, 10),
        unlink: () => {
          unlinked += 1;
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(seenSignal).toBe(controller.signal);
    expect(unlinked).toBe(1);
  });
});
