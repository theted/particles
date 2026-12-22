import fieldCode from './field.wgsl?raw';
import randomCode from './random.wgsl?raw';
import { shaderModule } from '../gpu/device';
import { DENSITY_COLOR, LIGHT_CURSOR, LIGHT_NONE, LIGHT_SUN, type Params } from '../params';

/** Particles deposited at most. Beyond this every n-th one stands for the rest. */
const MAX_DEPOSIT = 1 << 20;
/** The gravity solve adds up every pair of cells once a level is this small. */
const DIRECT_CELLS = 12;
const FLOATS = 20;
const FORMAT: GPUTextureFormat = 'rgba16float';

/** What the settings ask of the field. */
export interface FieldNeeds {
  /** Forces between particles: gravity or pressure. */
  forces: boolean;
  gravity: boolean;
  /** The swarm's mean velocity, for flocking. */
  velocity: boolean;
  /** Shadows or occlusion. */
  shade: boolean;
  /** Any of these, or colouring by density. */
  any: boolean;
}

/** What this frame needs. While paused only the look counts. */
export function fieldNeeds(p: Params, running: boolean): FieldNeeds {
  const gravity = running && p.swarm.gravity !== 0;
  const forces = gravity || (running && p.swarm.pressure !== 0);
  const velocity = running && p.swarm.align > 0;
  const shade = (p.light.mode !== LIGHT_NONE && p.light.shadow > 0) || p.light.occlusion > 0;
  return { forces, gravity, velocity, shade, any: forces || velocity || shade || p.render.colorMode === DENSITY_COLOR };
}

/** The unit direction to the sun, or the lamp's position, with w = 1 for a lamp. */
export function lightVector(p: Params, cursor: ArrayLike<number>): [number, number, number, number] {
  if (p.light.mode === LIGHT_CURSOR) return [cursor[0], cursor[1], cursor[2], 1];
  if (p.light.mode !== LIGHT_SUN) return [0, 0, 0, 1];
  const { x, y, z } = p.light.direction;
  const len = Math.hypot(x, y, z);
  return len > 1e-6 ? [x / len, y / len, z / len, 0] : [0, 1, 0, 0];
}

export interface FieldFrame {
  params: Params;
  needs: FieldNeeds;
  /** The step's dt, which limits how hard the forces may push. */
  dt: number;
  eye: ArrayLike<number>;
  cursor: ArrayLike<number>;
}

interface Particles {
  pos: GPUBuffer;
  vel: GPUBuffer;
  count: number;
  generation: number;
}

interface Pass {
  pipeline: GPUComputePipeline;
  groups: GPUBindGroup[];
  size: [number, number, number];
}

/**
 * The swarm added up on a grid, and what follows from it: forces between particles, their mean
 * velocity, shadows and occlusion (see field.wgsl). Nothing is allocated until a setting needs it.
 */
export class SwarmField {
  /** Bumped when the textures are replaced, so bind groups elsewhere know to rebuild. */
  generation = 0;
  readonly sampler: GPUSampler;
  /** Momentum xyz and density w. */
  smooth: GPUTextureView;
  accel: GPUTextureView;
  /** x: light that arrives, y: light that reaches the eye. */
  shade: GPUTextureView;

  private n = 0;
  private readonly uniform: GPUBuffer;
  private readonly data = new ArrayBuffer(FLOATS * 4);
  private module?: GPUShaderModule;
  private readonly pipelines = new Map<string, GPUComputePipeline>();
  private owned: (GPUTexture | GPUBuffer)[] = [];
  private cells?: GPUBuffer;
  private particleGeneration = -1;
  private depositGroups: GPUBindGroup[] = [];
  private raw?: GPUTextureView;
  private passes!: { gather: Pass[]; soften: Pass; gravity: Pass[]; force: Pass; shade: Pass };

  constructor(private readonly device: GPUDevice) {
    this.uniform = device.createBuffer({
      label: 'field params',
      size: FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.sampler = device.createSampler({ label: 'field', magFilter: 'linear', minFilter: 'linear' });
    const empty = device
      .createTexture({ label: 'no field', size: [1, 1, 1], dimension: '3d', format: FORMAT, usage: GPUTextureUsage.TEXTURE_BINDING })
      .createView();
    this.smooth = this.accel = this.shade = empty;
  }

  private pipeline(entryPoint: string, constants?: Record<string, number>): GPUComputePipeline {
    const key = entryPoint + JSON.stringify(constants ?? '');
    let p = this.pipelines.get(key);
    if (!p) {
      this.module ??= shaderModule(this.device, 'field.wgsl', randomCode + fieldCode);
      p = this.device.createComputePipeline({
        label: `field ${entryPoint}`,
        layout: 'auto',
        compute: { module: this.module, entryPoint, constants },
      });
      this.pipelines.set(key, p);
    }
    return p;
  }

  /** Makes the grid n cells a side, if it isn't already. Call before binding the textures. */
  resize(n: number): void {
    if (n === this.n) return;
    const { device } = this;
    for (const r of this.owned) r.destroy();
    this.owned = [];
    this.n = n;
    this.generation++;
    this.particleGeneration = -1;

    const texture = (label: string, side: number) => {
      const usage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING;
      const t = device.createTexture({ label, size: [side, side, side], dimension: '3d', format: FORMAT, usage });
      this.owned.push(t);
      return t.createView();
    };
    const storage = (label: string, size: number) => {
      const b = device.createBuffer({ label, size, usage: GPUBufferUsage.STORAGE });
      this.owned.push(b);
      return b;
    };
    const shadeN = n / 2;
    this.raw = texture('field raw', n);
    this.smooth = texture('field smooth', n);
    this.accel = texture('field acceleration', n);
    this.shade = texture('field shade', shadeN);
    this.cells = storage('field cells', n ** 3 * 16);

    // The pyramid: each level half the size of the one before, all in one buffer.
    const levels: { n: number; at: number }[] = [];
    let total = 0;
    for (let side = n; ; side /= 2) {
      levels.push({ n: side, at: total });
      total += side ** 3;
      if (side <= DIRECT_CELLS) break;
    }
    const phi = storage('potential', total * 4);
    const rho = storage('density pyramid', total * 4);

    const group = (pipeline: GPUComputePipeline, index: number, entries: [number, GPUBindingResource][]) =>
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(index),
        entries: entries.map(([binding, resource]) => ({ binding, resource })),
      });
    const F: [number, GPUBindingResource] = [0, { buffer: this.uniform }];
    const pyramid: Record<string, [number, GPUBindingResource]> = {
      phi: [4, { buffer: phi }],
      rho: [5, { buffer: rho }],
      smooth: [9, this.smooth],
    };
    const samp: [number, GPUBindingResource] = [12, this.sampler];
    const cube = (side: number, x = 8, y = 8, z = 4): [number, number, number] => [
      Math.ceil(side / x),
      Math.ceil(side / y),
      Math.ceil(side / z),
    ];

    const single = (name: string, entries: [number, GPUBindingResource][], size: [number, number, number], constants?: Record<string, number>): Pass => {
      const pipeline = this.pipeline(name, constants);
      return { pipeline, groups: [group(pipeline, 0, entries)], size };
    };
    /** A pass over pyramid level `l`, with `other` the level it reads. */
    const level = (name: string, l: number, other: number, bind: string[], parity = 0): Pass => {
      const pipeline = this.pipeline(name);
      const u = device.createBuffer({ label: `level ${l}`, size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.owned.push(u);
      const from = levels[other] ?? levels[l];
      device.queue.writeBuffer(u, 0, new Uint32Array([levels[l].n, levels[l].at, from.n, from.at, parity, 0, 0, 0]));
      const entries = bind.map((b) => (b === 'F' ? F : pyramid[b]));
      const side = levels[l].n;
      return {
        pipeline,
        groups: [group(pipeline, 0, entries), group(pipeline, 1, [[0, { buffer: u }]])],
        size: name === 'relax' ? [Math.ceil(side / 16), Math.ceil(side / 8), Math.ceil(side / 4)] : cube(side),
      };
    };

    const last = levels.length - 1;
    const gravity: Pass[] = [level('halve0', 0, 0, ['rho', 'smooth'])];
    for (let l = 1; l <= last; l++) gravity.push(level('halve', l, l - 1, ['rho']));
    gravity.push(level('direct', last, last, ['F', 'phi', 'rho']));
    for (let l = last - 1; l >= 0; l--) {
      gravity.push(level('prolong', l, l + 1, ['F', 'phi', 'rho']));
      const red = level('relax', l, l, ['F', 'phi', 'rho'], 0);
      const black = level('relax', l, l, ['F', 'phi', 'rho'], 1);
      // Coarse sweeps are nearly free, and what they settle the finer levels needn't.
      for (let k = l === 0 ? 4 : 10; k > 0; k--) gravity.push(red, black);
    }

    const cells: [number, GPUBindingResource] = [3, { buffer: this.cells }];
    const gather = (velocity: number) => single('gather', [F, cells, [6, this.raw!]], cube(n), { VELOCITY: velocity });
    this.passes = {
      gather: [gather(0), gather(1)],
      soften: single('soften', [F, [7, this.raw], [8, this.smooth], samp], cube(n)),
      gravity,
      force: single('force', [F, pyramid.phi, pyramid.smooth, [10, this.accel]], cube(n)),
      shade: single('shade', [F, pyramid.smooth, [11, this.shade], samp], cube(shadeN, 4, 4, 4)),
    };
  }

  /** Encodes the passes `needs` asks for. The grid must have been sized with `resize`. */
  encode(pass: GPUComputePassEncoder, particles: Particles, f: FieldFrame): void {
    const { params: p, needs } = f;
    const deposits = [0, 1].map((VELOCITY) => this.pipeline('deposit', { VELOCITY }));
    if (particles.generation !== this.particleGeneration) {
      this.particleGeneration = particles.generation;
      const entries = [this.uniform, particles.pos, particles.vel, this.cells!].map((buffer, binding) => ({ binding, resource: { buffer } }));
      this.depositGroups = deposits.map((d) => this.device.createBindGroup({ layout: d.getBindGroupLayout(0), entries }));
    }

    const stride = Math.max(1, Math.ceil(particles.count / MAX_DEPOSIT));
    const deposited = Math.ceil(particles.count / stride);
    const extent = Math.max(p.swarm.reach, 0.1);
    const cell = (2 * extent) / this.n;
    const lit = p.light.mode !== LIGHT_NONE;
    new Float32Array(this.data, 0, 16).set([
      extent,
      1 / deposited,
      p.swarm.gravity,
      p.swarm.pressure,
      // A push that moves a particle a quarter of a cell in one step is as hard as is stable.
      (0.25 * cell) / Math.max(f.dt, 1 / 240) ** 2,
      lit ? p.light.shadow * 4 : 0,
      p.light.occlusion * 4,
      0,
      ...lightVector(p, f.cursor),
      f.eye[0],
      f.eye[1],
      f.eye[2],
      0,
    ]);
    new Uint32Array(this.data, 64, 4).set([this.n, particles.count, stride, this.n / 2]);
    this.device.queue.writeBuffer(this.uniform, 0, this.data);

    const v = needs.velocity ? 1 : 0;
    pass.setPipeline(deposits[v]);
    pass.setBindGroup(0, this.depositGroups[v]);
    pass.dispatchWorkgroups(Math.ceil(deposited / 256));
    this.run(pass, this.passes.gather[v]);
    this.run(pass, this.passes.soften);
    if (needs.gravity) for (const g of this.passes.gravity) this.run(pass, g);
    if (needs.forces) this.run(pass, this.passes.force);
    if (needs.shade) this.run(pass, this.passes.shade);
  }

  private run(pass: GPUComputePassEncoder, p: Pass): void {
    pass.setPipeline(p.pipeline);
    p.groups.forEach((g, i) => pass.setBindGroup(i, g));
    pass.dispatchWorkgroups(...p.size);
  }
}
