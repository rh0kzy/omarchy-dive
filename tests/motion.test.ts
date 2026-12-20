import { describe, expect, test } from "bun:test";
import { MOTION_PIXEL_DELTA, SCREEN_CHANGED_RATIO, frameDiffRatio, parsePpm, type PpmFrame } from "../src/motion";

function makeFrame(width: number, height: number, fill = (x: number, y: number): [number, number, number] => [0, 0, 0]): PpmFrame {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = fill(x, y);
      const i = (y * width + x) * 3;
      pixels[i] = r;
      pixels[i + 1] = g;
      pixels[i + 2] = b;
    }
  }
  return { width, height, pixels };
}

function ppmBytes(frame: PpmFrame, header?: string): Buffer {
  const headerBytes = Buffer.from(header ?? "P6\n" + frame.width + " " + frame.height + "\n255\n", "ascii");
  return Buffer.concat([headerBytes, frame.pixels]);
}

describe("parsePpm", () => {
  test("parses binary P6 with comments and extra whitespace", () => {
    const frame = makeFrame(2, 1, (x) => (x === 0 ? [10, 20, 30] : [40, 50, 60]));
    const bytes = ppmBytes(frame, "P6\n# generated comment\n2 1\n255\n");
    const parsed = parsePpm(bytes);
    expect(parsed).not.toBeNull();
    expect(parsed?.width).toBe(2);
    expect(parsed?.height).toBe(1);
    expect(Array.from(parsed!.pixels)).toEqual([10, 20, 30, 40, 50, 60]);
  });

  test("accepts tabs and multiple spaces between header tokens", () => {
    const frame = makeFrame(1, 1, () => [1, 2, 3]);
    const parsed = parsePpm(ppmBytes(frame, "P6\t# c\n 1\t1 \n255\n"));
    expect(parsed).not.toBeNull();
    expect(Array.from(parsed!.pixels)).toEqual([1, 2, 3]);
  });

  test("rejects malformed or truncated input", () => {
    expect(parsePpm(Buffer.from("P3\n1 1\n255\n\0\0\0"))).toBeNull();
    expect(parsePpm(Buffer.from("P6\n1 1\n65535\n\0"))).toBeNull();
    expect(parsePpm(Buffer.from("P6\n2 2\n255\n\0\0\0"))).toBeNull();
    expect(parsePpm(Buffer.from("P6\nabc 2\n255\n"))).toBeNull();
    expect(parsePpm(Buffer.from("P6\n1 1\n255"))).toBeNull();
    expect(parsePpm(Buffer.alloc(0))).toBeNull();
  });
});

describe("frameDiffRatio", () => {
  test("returns 0 for identical frames and 1 for size changes", () => {
    const a = makeFrame(100, 100, () => [10, 20, 30]);
    const b = makeFrame(100, 100, () => [10, 20, 30]);
    const c = makeFrame(50, 100, () => [10, 20, 30]);
    expect(frameDiffRatio(a, b)).toBe(0);
    expect(frameDiffRatio(a, c)).toBe(1);
  });

  test("ignores small noise below the screen-change threshold", () => {
    const base = makeFrame(100, 100);
    const noisy = makeFrame(100, 100, (x, y) => (x === 0 && y === 0 ? [255, 255, 255] : [0, 0, 0]));
    const ratio = frameDiffRatio(base, noisy);
    expect(ratio).toBeLessThan(SCREEN_CHANGED_RATIO);
    expect(MOTION_PIXEL_DELTA).toBe(30);
  });

  test("detects a localized UI change above the threshold", () => {
    const base = makeFrame(100, 100, () => [20, 20, 20]);
    const changed = makeFrame(100, 100, (x, y) =>
      x >= 20 && x < 50 && y >= 20 && y < 50 ? [220, 220, 220] : [20, 20, 20],
    );
    const ratio = frameDiffRatio(base, changed);
    expect(ratio).toBeGreaterThan(SCREEN_CHANGED_RATIO);
    expect(ratio).toBeLessThan(0.25);
  });

  test("delta below pixel threshold is not counted", () => {
    const base = makeFrame(100, 100, () => [100, 100, 100]);
    const subtle = makeFrame(100, 100, () => [105, 105, 105]);
    expect(frameDiffRatio(base, subtle)).toBe(0);
  });
});
