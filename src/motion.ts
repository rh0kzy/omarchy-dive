export interface PpmFrame {
  width: number;
  height: number;
  pixels: Buffer;
}

export const SCREEN_CHANGED_RATIO = 0.004;
export const MOTION_PIXEL_DELTA = 30;
const DIFF_STRIDE = 4;

/**
 * Parses a binary PPM (P6) image into a tightly sized RGB pixel buffer.
 * Tolerates comments and extra whitespace in the header; returns null on
 * malformed input so a bad probe never breaks the task loop.
 */
export function parsePpm(buffer: Buffer): PpmFrame | null {
  let i = 0;
  const length = buffer.length;

  const nextToken = (): string | null => {
    while (i < length) {
      const c = buffer[i];
      if (c === 35) {
        while (i < length && buffer[i] !== 10) i += 1;
        continue;
      }
      if (c === 32 || c === 9 || c === 10 || c === 13) {
        i += 1;
        continue;
      }
      break;
    }
    if (i >= length) return null;
    const start = i;
    while (i < length) {
      const c = buffer[i];
      if (c === 32 || c === 9 || c === 10 || c === 13) break;
      i += 1;
    }
    return buffer.toString("ascii", start, i);
  };

  const magic = nextToken();
  if (magic !== "P6") return null;
  const widthToken = nextToken();
  const heightToken = nextToken();
  const maxvalToken = nextToken();
  if (widthToken === null || heightToken === null || maxvalToken === null) return null;
  if (!/^\d+$/.test(widthToken) || !/^\d+$/.test(heightToken)) return null;
  const width = Number(widthToken);
  const height = Number(heightToken);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return null;
  if (maxvalToken !== "255") return null;
  if (i >= length) return null;
  const separator = buffer[i];
  if (separator !== 32 && separator !== 9 && separator !== 10 && separator !== 13) return null;
  i += 1;
  const expected = width * height * 3;
  if (length - i < expected) return null;
  return { width, height, pixels: buffer.subarray(i, i + expected) };
}

/**
 * Fraction of sampled pixels that changed noticeably between two frames.
 * Samples every 4th pixel in both axes; different dimensions count as fully changed.
 */
export function frameDiffRatio(a: PpmFrame, b: PpmFrame): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  const pa = a.pixels;
  const pb = b.pixels;
  const width = a.width;
  let changed = 0;
  let total = 0;
  for (let y = 0; y < a.height; y += DIFF_STRIDE) {
    for (let x = 0; x < width; x += DIFF_STRIDE) {
      const index = (y * width + x) * 3;
      const delta =
        Math.abs(pa[index] - pb[index]) +
        Math.abs(pa[index + 1] - pb[index + 1]) +
        Math.abs(pa[index + 2] - pb[index + 2]);
      if (delta > MOTION_PIXEL_DELTA) changed += 1;
      total += 1;
    }
  }
  return total === 0 ? 0 : changed / total;
}
