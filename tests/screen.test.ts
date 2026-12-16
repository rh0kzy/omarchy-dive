import { describe, expect, test } from "bun:test";
import { captureScreen, getMonitors, pickMonitor, pixelToLayout } from "../src/screen";
import type { RunCommand } from "../src/exec";

const monitor = { name: "eDP-1", width: 1920, height: 1080, scale: 1.25, x: 0, y: 0, focused: true };

describe("screen", () => {
  test("converts screenshot pixels to Hyprland layout coordinates", () => {
    expect(pixelToLayout(monitor, 0, 0)).toEqual({ x: 0, y: 0 });
    expect(pixelToLayout(monitor, 960, 540)).toEqual({ x: 768, y: 432 });
    expect(pixelToLayout(monitor, 1919, 1079)).toEqual({ x: 1535, y: 863 });
    expect(pixelToLayout({ ...monitor, x: 1536, y: 0 }, 100, 100)).toEqual({ x: 1616, y: 80 });
  });

  test("parses monitors and picks the focused one", async () => {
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
      config: { format: "jpeg", quality: 80 },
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

  test("captureScreen rejects when grim fails or screenshot is too large", async () => {
    const runFail: RunCommand = async () => ({ code: 1, stdout: "", stderr: "no wayland", timedOut: false });
    await expect(captureScreen({ config: { format: "jpeg", quality: 80 }, maxBytes: 1000, run: runFail, monitor, readFile: () => Buffer.from("x"), unlink: () => {} })).rejects.toThrow("no wayland");
    const runOk: RunCommand = async () => ({ code: 0, stdout: "", stderr: "", timedOut: false });
    await expect(captureScreen({ config: { format: "jpeg", quality: 80 }, maxBytes: 2, run: runOk, monitor, readFile: () => Buffer.from("toolarge"), unlink: () => {} })).rejects.toThrow("too large");
  });
});
