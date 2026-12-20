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
  pickMonitorForActiveWindow,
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

const dualMonitors = [
  { id: 0, name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true },
  { id: 1, name: "HDMI-A-1", width: 2560, height: 1440, scale: 1, x: -2560, y: 0, focused: false },
];

function multiMonitorRun(
  activeWindow: unknown,
  monitors: unknown[] = dualMonitors,
  calls: Array<{ cmd: string; args: string[] }> = [],
): RunCommand {
  return async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "hyprctl" && args[0] === "monitors") {
      return { code: 0, stderr: "", timedOut: false, stdout: JSON.stringify(monitors) };
    }
    if (cmd === "hyprctl" && args[0] === "activewindow") {
      return { code: 0, stderr: "", timedOut: false, stdout: JSON.stringify(activeWindow) };
    }
    return { code: 0, stdout: "", stderr: "", timedOut: false };
  };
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

describe("multi-monitor layout and capture", () => {
  test("pixelToLayout handles arbitrary origins, mixed scales and clamping", () => {
    const left = { name: "HDMI-A-1", width: 2560, height: 1440, scale: 1, x: -2560, y: 0, focused: false };
    expect(pixelToLayout(left, 0, 0)).toEqual({ x: -2560, y: 0 });
    expect(pixelToLayout(left, 1280, 720)).toEqual({ x: -1280, y: 720 });
    expect(pixelToLayout(left, 2559, 1439)).toEqual({ x: -1, y: 1439 });
    expect(pixelToLayout(left, -10, -10)).toEqual({ x: -2560, y: 0 });
    expect(pixelToLayout(left, 99999, 99999)).toEqual({ x: -1, y: 1439 });

    const above = { name: "DP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: -1080, focused: false };
    expect(pixelToLayout(above, 0, 0)).toEqual({ x: 0, y: -1080 });
    expect(pixelToLayout(above, 960, 540)).toEqual({ x: 768, y: -648 });
    expect(pixelToLayout(above, 1919, 1079)).toEqual({ x: 1535, y: -217 });
    expect(pixelToLayout(above, 5000, -50)).toEqual({ x: 1535, y: -1080 });
  });

  test("parses dual monitors with ids and picks pinned, active-window, focused or first monitor", async () => {
    const monitors = await getMonitors(multiMonitorRun({}));
    expect(monitors).toEqual(dualMonitors);
    expect(monitors[1]).toMatchObject({ id: 1, name: "HDMI-A-1", x: -2560, y: 0, scale: 1, focused: false });
    expect(pickMonitor(monitors).name).toBe("eDP-1");
    expect(pickMonitor(monitors, "HDMI-A-1").name).toBe("HDMI-A-1");
    expect(pickMonitor(monitors, undefined, { monitorId: 1, geometry: { at: [-2500, 100], size: [800, 600] } }).name).toBe("HDMI-A-1");
    expect(pickMonitorForActiveWindow(monitors, { geometry: { at: [-2500, 100], size: [800, 600] } })?.name).toBe("HDMI-A-1");
    expect(pickMonitorForActiveWindow(monitors, { geometry: { at: [100, 100], size: [800, 600] } })?.name).toBe("eDP-1");
    expect(pickMonitor(monitors, "eDP-1", { monitorId: 1 }).name).toBe("eDP-1");
    expect(pickMonitorForActiveWindow(monitors, { monitorId: 99, geometry: { at: [4000, 4000], size: [10, 10] } })).toBeNull();
    expect(pickMonitorForActiveWindow(monitors, { monitorId: 99, geometry: { at: [-2500, 100], size: [800, 600] } })?.name).toBe("HDMI-A-1");

    const switched = [{ ...dualMonitors[0], focused: false }, { ...dualMonitors[1], focused: true }];
    expect(pickMonitor(switched).name).toBe("HDMI-A-1");
    expect(pickMonitor(switched, undefined, { geometry: { at: [100, 100], size: [800, 600] } }).name).toBe("eDP-1");
    expect(pickMonitor(switched.map((m) => ({ ...m, focused: false }))).name).toBe("eDP-1");
  });

  test("selects active-window monitor from string monitor names and numeric-string ids", async () => {
    const captureName = async (monitorValue: string) => {
      const run = multiMonitorRun({ at: [-2400, 120], size: [900, 700], monitor: monitorValue }, dualMonitors);
      const shot = await captureScreen({
        config: monitorCfg,
        maxBytes: 100000,
        run,
        tmpDir: "/tmp/opencode/dive-test-shots",
        readFile: () => Buffer.from("fakejpeg"),
        unlink: () => {},
      });
      return shot.monitor.name;
    };
    expect(await captureName("HDMI-A-1")).toBe("HDMI-A-1");
    expect(await captureName("1")).toBe("HDMI-A-1");
  });

  test("blockedApps fails closed when hyprctl activewindow fails", async () => {
    const calls: string[] = [];
    const run: RunCommand = async (cmd, args) => {
      calls.push([cmd, ...args].join(" "));
      if (cmd === "hyprctl" && args[0] === "monitors") {
        return { code: 0, stdout: JSON.stringify(dualMonitors), stderr: "", timedOut: false };
      }
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return { code: 1, stdout: "", stderr: "no active window", timedOut: false };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    await expect(
      captureScreen({
        config: monitorCfg,
        maxBytes: 100000,
        run,
        blockedApps: ["keepassxc"],
        tmpDir: "/tmp/opencode/dive-test-shots",
        readFile: () => Buffer.from("fakejpeg"),
        unlink: () => {},
      }),
    ).rejects.toThrow("hyprctl activewindow failed");
    expect(calls.some((c) => c.startsWith("grim"))).toBe(false);
    expect(calls.some((c) => c.startsWith("hyprctl monitors"))).toBe(false);
  });

  test("monitor capture with blockedApps falls back when activewindow succeeds without geometry", async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const run = multiMonitorRun({ class: "firefox", initialClass: "firefox", title: "Web" }, dualMonitors, calls);
    const shot = await captureScreen({
      config: monitorCfg,
      maxBytes: 100000,
      run,
      blockedApps: ["keepassxc"],
      tmpDir: "/tmp/opencode/dive-test-shots",
      readFile: () => Buffer.from("fakejpeg"),
      unlink: () => {},
    });
    expect(shot.monitor.name).toBe("eDP-1");
    expect(calls.find((c) => c.cmd === "grim")?.args.slice(0, 6)).toEqual(["-t", "jpeg", "-q", "80", "-o", "eDP-1"]);
    expect(calls.filter((c) => c.cmd === "hyprctl" && c.args[0] === "activewindow").length).toBe(1);
  });

  test("captureScreen follows the active window's monitor instead of the focused monitor", async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const run = multiMonitorRun({ at: [-2400, 120], size: [900, 700], monitor: 1, class: "tk", initialClass: "tk", title: "Test" }, dualMonitors, calls);
    const shot = await captureScreen({
      config: monitorCfg,
      maxBytes: 100000,
      run,
      tmpDir: "/tmp/opencode/dive-test-shots",
      readFile: () => Buffer.from("fakejpeg"),
      unlink: () => {},
    });
    const grim = calls.find((c) => c.cmd === "grim");
    expect(grim?.args.slice(0, 6)).toEqual(["-t", "jpeg", "-q", "80", "-o", "HDMI-A-1"]);
    expect(shot.monitor).toMatchObject({ name: "HDMI-A-1", width: 2560, height: 1440, scale: 1, x: -2560, y: 0 });
    expect(shot.width).toBe(2560);
    expect(shot.height).toBe(1440);
    expect(pixelToLayout(shot.monitor, 100, 100)).toEqual({ x: -2460, y: 100 });
    expect(calls.filter((c) => c.cmd === "hyprctl" && c.args[0] === "activewindow").length).toBe(1);
  });

  test("probeScreen targets the active window's monitor", async () => {
    const binaryCalls: string[][] = [];
    const expected = ppmFrame(1, 1, () => 1);
    const run = multiMonitorRun({ at: [-2400, 120], size: [900, 700], monitor: 1 });
    const buf = await probeScreen({
      config: monitorCfg,
      run,
      runBinary: async (_cmd, args) => {
        binaryCalls.push(args);
        return { code: 0, stdout: expected, stderr: "", timedOut: false };
      },
    });
    expect(binaryCalls).toEqual([["-t", "ppm", "-o", "HDMI-A-1", "-"]]);
    expect(buf.equals(expected)).toBe(true);
  });

  test("unknown capture.monitor falls back to active-window monitor then focused/first", async () => {
    const captureWith = async (run: RunCommand) => {
      const calls: Array<{ cmd: string; args: string[] }> = [];
      const wrapped: RunCommand = async (cmd, args) => {
        calls.push({ cmd, args });
        return run(cmd, args);
      };
      const shot = await captureScreen({
        config: { format: "jpeg", quality: 80, mode: "monitor", monitor: "GHOST-1" },
        maxBytes: 100000,
        run: wrapped,
        tmpDir: "/tmp/opencode/dive-test-shots",
        readFile: () => Buffer.from("fakejpeg"),
        unlink: () => {},
      });
      return { shot, calls };
    };

    const activeSecondary = await captureWith(multiMonitorRun({ at: [-2400, 120], size: [900, 700], monitor: 1 }));
    expect(activeSecondary.shot.monitor.name).toBe("HDMI-A-1");
    expect(activeSecondary.calls.find((c) => c.cmd === "grim")?.args.slice(0, 6)).toEqual(["-t", "jpeg", "-q", "80", "-o", "HDMI-A-1"]);
    expect(activeSecondary.calls.filter((c) => c.cmd === "hyprctl" && c.args[0] === "activewindow").length).toBe(1);

    const fallbackFocused = await captureWith(multiMonitorRun(null));
    expect(fallbackFocused.shot.monitor.name).toBe("eDP-1");

    const noFocus = dualMonitors.map((m) => ({ ...m, focused: false }));
    const fallbackFirst = await captureWith(multiMonitorRun({}, noFocus));
    expect(fallbackFirst.shot.monitor.name).toBe("eDP-1");
  });

  test("capture.monitor pinned still wins over an active window on another monitor", async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const run = multiMonitorRun({ at: [-2400, 120], size: [900, 700], monitor: 1 }, dualMonitors, calls);
    const shot = await captureScreen({
      config: { format: "jpeg", quality: 80, mode: "monitor", monitor: "eDP-1" },
      maxBytes: 100000,
      run,
      tmpDir: "/tmp/opencode/dive-test-shots",
      readFile: () => Buffer.from("fakejpeg"),
      unlink: () => {},
    });
    expect(calls.find((c) => c.cmd === "grim")?.args.slice(0, 6)).toEqual(["-t", "jpeg", "-q", "80", "-o", "eDP-1"]);
    expect(shot.monitor.name).toBe("eDP-1");
    expect(calls.some((c) => c.cmd === "hyprctl" && c.args[0] === "activewindow")).toBe(false);
  });

  test("falls back to focused monitor then first monitor when active window is unavailable", async () => {
    const captureWith = async (run: RunCommand) => {
      const calls: Array<{ cmd: string; args: string[] }> = [];
      const wrapped: RunCommand = async (cmd, args) => {
        calls.push({ cmd, args });
        return run(cmd, args);
      };
      const shot = await captureScreen({
        config: monitorCfg,
        maxBytes: 100000,
        run: wrapped,
        tmpDir: "/tmp/opencode/dive-test-shots",
        readFile: () => Buffer.from("fakejpeg"),
        unlink: () => {},
      });
      return { shot, calls };
    };

    const emptyActive = await captureWith(multiMonitorRun(null));
    expect(emptyActive.calls.find((c) => c.cmd === "grim")?.args.slice(0, 6)).toEqual(["-t", "jpeg", "-q", "80", "-o", "eDP-1"]);
    expect(emptyActive.shot.monitor.name).toBe("eDP-1");

    const failingActive: RunCommand = async (cmd, args) => {
      if (cmd === "hyprctl" && args[0] === "monitors") {
        return { code: 0, stderr: "", timedOut: false, stdout: JSON.stringify(dualMonitors) };
      }
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return { code: 1, stderr: "no active window", timedOut: false, stdout: "" };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    const failed = await captureWith(failingActive);
    expect(failed.shot.monitor.name).toBe("eDP-1");

    const noFocus = dualMonitors.map((m) => ({ ...m, focused: false }));
    const first = await captureWith(multiMonitorRun({}, noFocus));
    expect(first.shot.monitor.name).toBe("eDP-1");
  });

  test("window mode geometry uses the active window's monitor scale and negative origin", async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const run = multiMonitorRun({ at: [-2300, 70], size: [1000, 700], monitor: 1, class: "tk", initialClass: "tk", title: "Test" }, dualMonitors, calls);
    const shot = await captureScreen({
      config: { format: "jpeg", quality: 80, mode: "window" },
      maxBytes: 5000,
      run,
      tmpDir: "/tmp/opencode/dive-test-shots",
      readFile: () => fakeJpeg(1000, 700),
      unlink: () => {},
    });
    expect(calls.find((c) => c.cmd === "grim")?.args.slice(0, 6)).toEqual(["-t", "jpeg", "-q", "80", "-g", "-2300,70 1000x700"]);
    expect(shot.monitor).toMatchObject({ name: "window", x: -2300, y: 70, width: 1000, height: 700, scale: 1, focused: true });
    expect(shot.width).toBe(1000);
    expect(shot.height).toBe(700);
    expect(pixelToLayout(shot.monitor, 500, 350)).toEqual({ x: -1800, y: 420 });
    expect(calls.filter((c) => c.cmd === "hyprctl" && c.args[0] === "activewindow").length).toBe(1);
  });

  test("captureSettledScreen probes and captures the same active-window monitor", async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const binaryCalls: string[][] = [];
    const run: RunCommand = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "hyprctl" && args[0] === "monitors") {
        return { code: 0, stderr: "", timedOut: false, stdout: JSON.stringify(dualMonitors) };
      }
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return { code: 0, stderr: "", timedOut: false, stdout: JSON.stringify({ at: [-2400, 120], size: [900, 700], monitor: 1 }) };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    let t = 0;
    const result = await captureSettledScreen({
      config: monitorCfg,
      maxBytes: 100000,
      run,
      runBinary: async (_cmd, args) => {
        binaryCalls.push(args);
        return { code: 0, stdout: ppmFrame(2, 2, () => 0), stderr: "", timedOut: false };
      },
      readFile: () => Buffer.from("fakejpeg"),
      unlink: () => {},
      tmpDir: "/tmp/opencode/dive-test-shots",
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
    });
    expect(result.stillChanging).toBe(false);
    expect(result.screenshot.monitor.name).toBe("HDMI-A-1");
    expect(binaryCalls.length).toBeGreaterThanOrEqual(2);
    for (const args of binaryCalls) expect(args.slice(0, 4)).toEqual(["-t", "ppm", "-o", "HDMI-A-1"]);
    const jpegCalls = calls.filter((c) => c.cmd === "grim");
    expect(jpegCalls.length).toBe(1);
    expect(jpegCalls[0].args.slice(0, 6)).toEqual(["-t", "jpeg", "-q", "80", "-o", "HDMI-A-1"]);
    expect(calls.filter((c) => c.cmd === "hyprctl" && c.args[0] === "activewindow").length).toBe(1);
    expect(calls.filter((c) => c.cmd === "hyprctl" && c.args[0] === "monitors").length).toBe(1);
  });

  test("captureSettledScreen locks window-mode geometry and target for probes and capture", async () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const binaryCalls: string[][] = [];
    let activeCalls = 0;
    const run: RunCommand = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "hyprctl" && args[0] === "monitors") {
        return { code: 0, stderr: "", timedOut: false, stdout: JSON.stringify(dualMonitors) };
      }
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        activeCalls += 1;
        const geometry =
          activeCalls === 1
            ? { at: [-2300, 70], size: [1000, 700], monitor: 1, class: "tk", initialClass: "tk", title: "Test" }
            : { at: [-1000, 200], size: [500, 400], monitor: 1, class: "tk", initialClass: "tk", title: "Test" };
        return { code: 0, stderr: "", timedOut: false, stdout: JSON.stringify(geometry) };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    let t = 0;
    const result = await captureSettledScreen({
      config: { format: "jpeg", quality: 80, mode: "window" },
      maxBytes: 100000,
      run,
      runBinary: async (_cmd, args) => {
        binaryCalls.push(args);
        return { code: 0, stdout: ppmFrame(2, 2, () => 0), stderr: "", timedOut: false };
      },
      readFile: () => fakeJpeg(1000, 700),
      unlink: () => {},
      tmpDir: "/tmp/opencode/dive-test-shots",
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
    });
    expect(result.stillChanging).toBe(false);
    expect(result.screenshot.monitor).toMatchObject({ name: "window", x: -2300, y: 70, width: 1000, height: 700, scale: 1 });
    expect(activeCalls).toBe(1);
    expect(binaryCalls.length).toBeGreaterThanOrEqual(2);
    for (const args of binaryCalls) expect(args.slice(0, 5)).toEqual(["-t", "ppm", "-g", "-2300,70 1000x700", "-"]);
    const jpegCalls = calls.filter((c) => c.cmd === "grim");
    expect(jpegCalls.length).toBe(1);
    expect(jpegCalls[0].args.slice(0, 6)).toEqual(["-t", "jpeg", "-q", "80", "-g", "-2300,70 1000x700"]);
    expect(calls.filter((c) => c.cmd === "hyprctl" && c.args[0] === "activewindow").length).toBe(1);
    expect(calls.filter((c) => c.cmd === "hyprctl" && c.args[0] === "monitors").length).toBe(1);
  });

  test("captureSettledScreen keeps the blocked-app guard before target resolution or capture", async () => {
    const calls: string[] = [];
    const run: RunCommand = async (cmd, args) => {
      calls.push([cmd, ...args].join(" "));
      if (cmd === "hyprctl" && args[0] === "activewindow") {
        return { code: 0, stdout: JSON.stringify({ class: "Bitwarden", initialClass: "bitwarden", title: "Vault" }), stderr: "", timedOut: false };
      }
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };
    await expect(
      captureSettledScreen({
        config: monitorCfg,
        blockedApps: ["bitwarden"],
        run,
        probe: async () => {
          throw new Error("probe should not run");
        },
        capture: async () => {
          throw new Error("capture should not run");
        },
      }),
    ).rejects.toThrow("Capture blocked: active app is a blocked app (bitwarden)");
    expect(calls.some((c) => c.startsWith("hyprctl monitors"))).toBe(false);
    expect(calls.some((c) => c.startsWith("grim"))).toBe(false);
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
