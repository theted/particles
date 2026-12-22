// Turns text or an image into a list of points for the seed shader to place particles on.
// Each point is xyz (the shape about 2.4 wide, centred, facing +z) and a packed colour in w.

import { MAX_SAMPLES } from './particles';

export interface Samples {
  points: Float32Array;
  /** The size of one source pixel in point units. */
  pixel: number;
}

const FONT_FAMILY = '"Funnel Display", system-ui, sans-serif';
const WIDTH = 2.4;

/**
 * Packs an sRGB colour into the bits of a float. The top byte is 0x3f, which keeps the float
 * normal (never NaN or a denormal), so it survives being copied around as an f32 on the GPU.
 */
const packColor = (r: number, g: number, b: number) => (0x3f << 24) | (b << 16) | (g << 8) | r;

function canvas2d(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('No 2D canvas');
  return ctx;
}

/** Draws `count` pixel indices with probability proportional to `weight` (inverse CDF). */
function drawPixels(weight: Float32Array, count: number): Uint32Array {
  const cdf = new Float64Array(weight.length);
  let total = 0;
  for (let i = 0; i < weight.length; i++) cdf[i] = total += weight[i];
  const out = new Uint32Array(count);
  if (total <= 0) return out;
  for (let k = 0; k < count; k++) {
    const target = Math.random() * total;
    let lo = 0;
    let hi = cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] <= target) lo = mid + 1;
      else hi = mid;
    }
    out[k] = lo;
  }
  return out;
}

/** Points for the pixels drawn from `weight`, centred and scaled to WIDTH, y up. */
function toSamples(weight: Float32Array, rgba: Uint8ClampedArray | null, w: number, h: number): Samples {
  // The bounding box of everything with weight, so empty margins don't shrink the shape.
  let x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (weight[y * w + x] <= 0) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  if (x1 < x0) return { points: new Float32Array(0), pixel: 0 };
  const scale = WIDTH / Math.max(x1 - x0 + 1, (y1 - y0 + 1) * 1.6);
  const cx = (x0 + x1 + 1) / 2;
  const cy = (y0 + y1 + 1) / 2;

  const picks = drawPixels(weight, MAX_SAMPLES);
  const points = new Float32Array(picks.length * 4);
  const bits = new Uint32Array(points.buffer);
  picks.forEach((i, k) => {
    const x = i % w;
    const y = (i / w) | 0;
    points[k * 4] = (x + 0.5 - cx) * scale;
    points[k * 4 + 1] = (cy - y - 0.5) * scale;
    points[k * 4 + 2] = 0;
    bits[k * 4 + 3] = rgba ? packColor(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]) : 0;
  });
  return { points, pixel: scale };
}

/** Waits for the display font, so the first text isn't drawn in a fallback face. */
export async function loadTextFont(): Promise<void> {
  try {
    await document.fonts.load(`700 100px ${FONT_FAMILY}`);
  } catch {
    // A fallback font is fine.
  }
}

export function textSamples(text: string): Samples {
  const size = 160;
  const font = `700 ${size}px ${FONT_FAMILY}`;
  const label = text.trim() || ' ';
  const measure = canvas2d(1, 1);
  measure.font = font;
  const w = Math.min(4096, Math.ceil(measure.measureText(label).width + size * 0.5));
  const h = Math.ceil(size * 1.5);
  const ctx = canvas2d(w, h);
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.fillText(label, w / 2, h / 2);
  const { data } = ctx.getImageData(0, 0, w, h);
  const weight = new Float32Array(w * h);
  for (let i = 0; i < weight.length; i++) weight[i] = data[i * 4 + 3] > 127 ? 1 : 0;
  return toSamples(weight, null, w, h);
}

/**
 * Samples an image by brightness: particles add light, so dark pixels get few of them and
 * a black background none. Colours ride along for the "Image" colour mode.
 */
export function imageSamples(image: ImageBitmap): Samples {
  const fit = Math.min(1, 512 / Math.max(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * fit));
  const h = Math.max(1, Math.round(image.height * fit));
  const ctx = canvas2d(w, h);
  ctx.drawImage(image, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const weight = new Float32Array(w * h);
  for (let i = 0; i < weight.length; i++) {
    const lum = (0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]) / 255;
    // Squared, so mid-greys don't wash the shape out; a floor drops near-black noise.
    weight[i] = lum > 0.04 ? lum * lum * (data[i * 4 + 3] / 255) : 0;
  }
  return toSamples(weight, data, w, h);
}
