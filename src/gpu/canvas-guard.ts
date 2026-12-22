/**
 * A guard against a browser bug. Chromium on Linux with Intel Xe2 graphics (Arc 130V/140V;
 * seen in December 2026 with Chromium 152 to 158, Mesa 26.3 and kernel 7.3) shows a WebGPU
 * canvas scrambled at most sizes: blocks of the frame land in the wrong places. It happens
 * when Chromium composites with OpenGL, its default on Linux, and not with
 * --use-angle=vulkan. Which sizes do it depends only on the size, and the page sees the
 * scramble too when it reads the canvas back with drawImage.
 *
 * So for each new canvas size, draw a pattern in which every pixel says where it is, read
 * nine patches of it back, and if they're wrong, shrink the drawing buffer in 0.5% steps,
 * keeping its shape, until they come out right. The browser stretches the smaller buffer
 * over the canvas. The sizes that work come in narrow bands that coarser steps jump over:
 * at 2880×1800 the first one is at 85.5%, at 3840×2160 at 60.5%.
 *
 * Elsewhere the first test passes and nothing changes. The guard runs only on Linux and
 * ChromeOS, and turns itself off where the canvas can't be read back at all.
 */
import { shaderModule } from './device';

const PATTERN = /* wgsl */ `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let corner = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(corner * 2.0 - 1.0, 0.0, 1.0);
}

// Each pixel says where it is: x and y modulo 256 in red and green.
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let q = vec2u(p.xy);
  return vec4f(f32(q.x % 256u) / 255.0, f32(q.y % 256u) / 255.0, 0.5, 1.0);
}`;

/** Patches of this many pixels a side, in a 3 × 3 grid over the canvas. */
const PATCH = 16;
/** Scales tried, in thousandths: from 1000 down to LOWEST in steps of STEP. */
const STEP = 5;
const LOWEST = 500;
/** A new size is tested once it has held this long, so a window being resized isn't tested every frame. */
const SETTLE_MS = 250;

type Verdict = 'intact' | 'scrambled' | 'unreadable';

/**
 * off: not needed here, or the test can't tell. ok: drawing at full size. shrunk: drawing
 * smaller than asked. broken: every size down to half is scrambled, so drawing at full size.
 */
export type GuardState = 'off' | 'ok' | 'shrunk' | 'broken';

interface Choice {
  size: [number, number];
  state: GuardState;
}

export class CanvasGuard {
  private on: boolean;
  private current?: Choice;
  private readonly choices = new Map<string, Choice>();
  private readonly verdicts = new Map<string, Verdict>();
  private pending = '';
  private pendingSince = 0;
  private pipeline?: GPURenderPipeline;
  private reader?: CanvasRenderingContext2D;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly device: GPUDevice,
    private readonly context: GPUCanvasContext,
    private readonly format: GPUTextureFormat,
  ) {
    const ua = navigator.userAgent;
    this.on = /Linux|CrOS/.test(ua) && !/Android/.test(ua);
  }

  get state(): GuardState {
    return this.on ? (this.current?.state ?? 'ok') : 'off';
  }

  /**
   * The drawing-buffer size to use when the canvas wants width × height: that size, or the
   * largest one of the same shape that this browser shows intact. Call it every frame. The
   * first size is tested at once; a later new size once it has held for SETTLE_MS, with the
   * last choice standing until then. Testing draws into the canvas and resizes it.
   */
  size(width: number, height: number): [number, number] {
    if (!this.on) return [width, height];
    const key = `${width}x${height}`;
    let choice = this.choices.get(key);
    if (!choice) {
      const now = performance.now();
      if (this.current) {
        if (key !== this.pending) {
          this.pending = key;
          this.pendingSince = now;
        }
        if (now - this.pendingSince < SETTLE_MS) return this.current.size;
      }
      choice = this.choose(width, height);
      if (!this.on) return [width, height];
      this.choices.set(key, choice);
    }
    this.current = choice;
    return choice.size;
  }

  private choose(width: number, height: number): Choice {
    for (let scale = 1000; scale >= LOWEST; scale -= STEP) {
      const w = Math.max(1, Math.round((width * scale) / 1000));
      const h = Math.max(1, Math.round((height * scale) / 1000));
      const verdict = this.test(w, h);
      if (verdict === 'unreadable') {
        console.info('WebGPU canvas: this browser cannot read the canvas back, so the scramble test is off');
        this.on = false;
        return { size: [width, height], state: 'off' };
      }
      if (verdict === 'intact') {
        if (scale === 1000) return { size: [w, h], state: 'ok' };
        console.info(`WebGPU canvas: this browser scrambles ${width}×${height} frames, so it draws at ${w}×${h} (${scale / 10}%)`);
        return { size: [w, h], state: 'shrunk' };
      }
    }
    console.warn(`WebGPU canvas: this browser scrambles ${width}×${height} frames, and every smaller size down to ${LOWEST / 10}%`);
    return { size: [width, height], state: 'broken' };
  }

  /** Draws the pattern at this size and reads nine patches of it back. */
  private test(width: number, height: number): Verdict {
    const key = `${width}x${height}`;
    const known = this.verdicts.get(key);
    if (known) return known;

    this.canvas.width = width;
    this.canvas.height = height;
    if (!this.pipeline) {
      const module = shaderModule(this.device, 'canvas guard', PATTERN);
      this.pipeline = this.device.createRenderPipeline({
        label: 'canvas guard',
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: this.format }] },
      });
    }
    const encoder = this.device.createCommandEncoder({ label: 'canvas guard' });
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' }],
    });
    pass.setPipeline(this.pipeline);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);

    const size = Math.min(PATCH, width, height);
    this.reader ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    this.reader.canvas.width = this.reader.canvas.height = 3 * size;
    const corners: [number, number][] = [];
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) {
        const x = Math.round(((width - size) * (2 * column + 1)) / 6);
        const y = Math.round(((height - size) * (2 * row + 1)) / 6);
        corners.push([x, y]);
        this.reader.drawImage(this.canvas, x, y, size, size, column * size, row * size, size, size);
      }
    }
    const pixels = this.reader.getImageData(0, 0, 3 * size, 3 * size).data;
    let wrong = 0;
    let pattern = 0;
    corners.forEach(([x0, y0], patch) => {
      const [column, row] = [patch % 3, Math.floor(patch / 3)];
      for (let j = 0; j < size; j++) {
        for (let i = 0; i < size; i++) {
          const at = ((row * size + j) * 3 * size + column * size + i) * 4;
          if (Math.abs(pixels[at + 2] - 128) <= 3 && pixels[at + 3] === 255) pattern++;
          if (Math.abs(pixels[at] - ((x0 + i) % 256)) > 3 || Math.abs(pixels[at + 1] - ((y0 + j) % 256)) > 3) wrong++;
        }
      }
    });
    // A scrambled frame still holds the pattern, only moved. A read-back with none of it
    // means this browser can't read the canvas back, and the test can't tell anything.
    const total = 9 * size * size;
    const verdict: Verdict = pattern < total / 2 ? 'unreadable' : wrong < total * 0.05 ? 'intact' : 'scrambled';
    this.verdicts.set(key, verdict);
    return verdict;
  }
}
