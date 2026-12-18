import { describe, expect, test } from "bun:test";
import { captureScreen, findBlockedApp, getActiveWindow, getActiveWindowInfo, getMonitors, jpegDimensions, pickMonitor, pixelToLayout } from "../src/screen";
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
