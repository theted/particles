import centroidCode from './centroid.wgsl?raw';
import noiseCode from './noise.wgsl?raw';
import randomCode from './random.wgsl?raw';
import seedCode from './seed.wgsl?raw';
import stepCode from './step.wgsl?raw';
import { shaderModule } from '../gpu/device';
import { SwarmField, type FieldFrame, type FieldNeeds } from './field';
import { MAX_PINS, type Params, type Pin } from '../params';

const WORKGROUP = 256;
const CENTROID_GROUPS = 64;
const SIM_VEC4S = 15;
const SIM_FLOATS = SIM_VEC4S * 4 + 32 * 4;
const SHIELD = 3;
const MAX_SUBSTEPS = 8;
const ALL_FEATURES = '11111';
/** Most points a text or image shape is sampled from (1 MiB). */
export const MAX_SAMPLES = 1 << 16;

/** Workgroup counts for `count` threads, split over y once x hits its 65535 limit. */
export function dispatchSize(count: number): [number, number] {
  const groups = Math.ceil(count / WORKGROUP);
  const x = Math.min(groups, 65535);
  return [x, Math.ceil(groups / x)];
}

/**
 * Radial and swirl strength for a force tool. Inverting turns pull into push and reverses a
 * swirl. The shield is an obstacle, not a force.
 */
export function toolForce(tool: number, strength: number, swirlPull: number, invert: boolean): [number, number] {
  const sign = invert ? -1 : 1;
  if (tool === SHIELD) return [0, 0];
  if (tool === 1) return [-strength * sign, 0];
  if (tool === 2) return [strength * swirlPull, strength * sign];
  return [strength * sign, 0];
}

export interface SimFrame {
  dt: number;
  time: number;
  cursor: ArrayLike<number>;
  cursorOn: boolean;
  /** How fast the cursor moves, so a shield can shove particles along. */
  cursorVel: ArrayLike<number>;
  invert: boolean;
  /** Swirl axis for the cursor: the camera's forward direction. */
  axis: ArrayLike<number>;
  /** Pins at their current (possibly orbiting) positions. */
  pins: Pin[];
  /** Counts frames, to vary the random numbers of respawning particles. */
  frame: number;
  /** What the settings ask of the swarm's field. */
  needs: FieldNeeds;
}

const unit = (v: { x: number; y: number; z: number }, scale = 1): [number, number, number] => {
  const len = Math.hypot(v.x, v.y, v.z);
  return len > 1e-9 ? [(v.x / len) * scale, (v.y / len) * scale, (v.z / len) * scale] : [0, 0, 0];
};

/** Particle state on the GPU (positions, velocities, home shape) and the compute passes on it. */
export class ParticleSystem {
  count = 0;
  pos!: GPUBuffer;
  vel!: GPUBuffer;
  home!: GPUBuffer;
  /** Bumped whenever the buffers are reallocated, so bind groups elsewhere know to rebuild. */
  generation = 0;
  /** Mean position of a sample of particles, refreshed while the camera follows the swarm. */
  centroid: [number, number, number] | null = null;
  /** RMS distance of that sample from its mean. */
  spread = 0;
  /** The swarm summed up on a grid: what particles know of each other. */
  readonly field: SwarmField;
  /** Counts completed centroid readbacks, so a caller can wait for a fresh one. */
  measurements = 0;

  private readonly sim = new Float32Array(SIM_FLOATS);
  private readonly simUniform: GPUBuffer;
  private readonly seedUniform: GPUBuffer;
  private readonly centroidUniform: GPUBuffer;
  private readonly partial: GPUBuffer;
  private readonly partialRead: GPUBuffer;
  private readonly stepModule: GPUShaderModule;
  private readonly stepGroupLayout: GPUBindGroupLayout;
  private readonly stepLayout: GPUPipelineLayout;
  /** The step pass with every feature compiled in: used while a leaner variant compiles. */
  private readonly stepAll: GPUComputePipeline;
  /** Step variants by feature key (see `stepDescriptor`); null while one is compiling. */
  private readonly stepVariants = new Map<string, GPUComputePipeline | null>();
  private stepKey = ALL_FEATURES;
  private readonly seedPipeline: GPUComputePipeline;
  private readonly centroidPipeline: GPUComputePipeline;
  private stepGroup?: GPUBindGroup;
  private stepGroupFor = '';
  private seedGroup!: GPUBindGroup;
  private centroidGroup!: GPUBindGroup;
  private centroidPending = false;
  private centroidCopied = false;
  private readonly samples: GPUBuffer;
  private sampleCount = 0;
  private samplePixel = 0;

  constructor(private readonly device: GPUDevice, count: number) {
    this.field = new SwarmField(device);
    const uniform = (label: string, size: number) =>
      device.createBuffer({ label, size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.simUniform = uniform('sim params', SIM_FLOATS * 4);
    this.seedUniform = uniform('seed params', 32);
    this.centroidUniform = uniform('centroid params', 16);
    this.partial = device.createBuffer({
      label: 'centroid partial sums',
      size: CENTROID_GROUPS * 32,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    this.partialRead = device.createBuffer({
      label: 'centroid readback',
      size: CENTROID_GROUPS * 32,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });

    const compute = (label: string, code: string) =>
      device.createComputePipeline({
        label,
        layout: 'auto',
        compute: { module: shaderModule(device, label, code), entryPoint: 'main' },
      });
    this.samples = device.createBuffer({
      label: 'shape samples',
      size: MAX_SAMPLES * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.stepModule = shaderModule(device, 'step.wgsl', randomCode + noiseCode + stepCode);
    // An explicit layout, so one bind group fits every variant of the step pipeline.
    const storage = (binding: number, type: GPUBufferBindingType): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: GPUShaderStage.COMPUTE,
      buffer: { type },
    });
    this.stepGroupLayout = device.createBindGroupLayout({
      label: 'step',
      entries: [
        storage(0, 'uniform'),
        storage(1, 'storage'),
        storage(2, 'storage'),
        storage(3, 'read-only-storage'),
        { binding: 4, visibility: GPUShaderStage.COMPUTE, texture: { viewDimension: '3d' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, texture: { viewDimension: '3d' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, sampler: {} },
      ],
    });
    this.stepLayout = device.createPipelineLayout({ bindGroupLayouts: [this.stepGroupLayout] });
    this.stepAll = device.createComputePipeline(this.stepDescriptor(ALL_FEATURES));
    this.stepVariants.set(ALL_FEATURES, this.stepAll);
    this.seedPipeline = compute('seed.wgsl', randomCode + seedCode);
    this.centroidPipeline = compute('centroid.wgsl', centroidCode);
    this.allocate(count);
  }

  allocate(count: number): void {
    for (const b of [this.pos, this.vel, this.home]) b?.destroy();
    const storage = (label: string) =>
      this.device.createBuffer({ label, size: count * 16, usage: GPUBufferUsage.STORAGE });
    this.pos = storage('positions');
    this.vel = storage('velocities');
    this.home = storage('home positions');
    this.count = count;
    this.generation++;
    this.centroid = null;

    const group = (layout: GPUBindGroupLayout, buffers: GPUBuffer[]) =>
      this.device.createBindGroup({
        layout,
        entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
      });
    this.seedGroup = group(this.seedPipeline.getBindGroupLayout(0), [
      this.seedUniform,
      this.pos,
      this.vel,
      this.home,
      this.samples,
    ]);
    this.centroidGroup = group(this.centroidPipeline.getBindGroupLayout(0), [this.pos, this.partial, this.centroidUniform]);
  }

  /** A step pipeline with the features in `key` (FLOW, MAGNETIC, OBSTACLES, RESPAWN, SWARM as 0/1). */
  private stepDescriptor(key: string): GPUComputePipelineDescriptor {
    const [FLOW, MAGNETIC, OBSTACLES, RESPAWN, SWARM] = [...key].map(Number);
    return {
      label: `step ${key}`,
      layout: this.stepLayout,
      compute: { module: this.stepModule, entryPoint: 'main', constants: { FLOW, MAGNETIC, OBSTACLES, RESPAWN, SWARM } },
    };
  }

  /** The step pipeline for the features in use. A new combination compiles in the background. */
  private stepPipeline(): GPUComputePipeline {
    const key = this.stepKey;
    const ready = this.stepVariants.get(key);
    if (ready) return ready;
    if (ready === undefined) {
      this.stepVariants.set(key, null);
      this.device.createComputePipelineAsync(this.stepDescriptor(key)).then(
        (pipeline) => this.stepVariants.set(key, pipeline),
        () => this.stepVariants.set(key, this.stepAll),
      );
    }
    return this.stepAll;
  }

  /** Lays particles out on the seed shape. With homeOnly, moves only their homes (a morph). */
  seed(shape: Params['shape'], homeOnly: boolean): void {
    const data = new ArrayBuffer(32);
    new Uint32Array(data, 0, 4).set([shape.shape, this.count, shape.seed, homeOnly ? 1 : 0]);
    new Float32Array(data, 16, 2).set([shape.size, shape.spin]);
    new Uint32Array(data, 24, 1).set([this.sampleCount]);
    new Float32Array(data, 28, 1).set([this.samplePixel]);
    this.device.queue.writeBuffer(this.seedUniform, 0, data);
    const encoder = this.device.createCommandEncoder({ label: 'seed' });
    this.dispatch(encoder, this.seedPipeline, this.seedGroup, 'seed');
    this.device.queue.submit([encoder.finish()]);
  }

  /**
   * Points for the text and image shapes: xyz plus a packed colour in w (see sample.ts).
   * `pixel` is the size of one source pixel in the same units, which seeding jitters across.
   */
  setSamples(points: Float32Array, pixel: number): void {
    const n = Math.min(points.length / 4, MAX_SAMPLES);
    this.device.queue.writeBuffer(this.samples, 0, points, 0, n * 4);
    this.sampleCount = n;
    this.samplePixel = pixel;
  }

  /** Packs the frame's params into the sim uniform. */
  update(p: Params, f: SimFrame): void {
    const s = this.sim;
    const [radial, swirl] = toolForce(p.cursor.tool, p.cursor.strength, p.cursor.swirlPull, f.invert);
    const shield = p.cursor.tool === SHIELD ? p.cursor.radius : 0;
    const substeps = Math.min(Math.max(1, Math.round(p.sim.substeps)), MAX_SUBSTEPS);
    const pins = f.pins.slice(0, MAX_PINS);
    const { emit, magnetic, collider } = p;
    // One vec4 per line, in the order of struct Sim in step.wgsl.
    s.set([f.cursor[0], f.cursor[1], f.cursor[2], f.cursorOn ? 1 : 0], 0);
    s.set([f.axis[0], f.axis[1], f.axis[2], 0], 4);
    s.set([radial, swirl, shield, 0], 8);
    s.set([f.cursorVel[0], f.cursorVel[1], f.cursorVel[2], 0], 12);
    s.set([p.forces.softening ** 2, p.forces.falloff, p.forces.field, p.forces.fieldSpeed], 16);
    s.set([p.forces.gravity.x, p.forces.gravity.y, p.forces.gravity.z, p.forces.drag], 20);
    s.set([p.forces.noise, p.forces.noiseScale, (f.time * p.forces.noiseSpeed) % 289, p.forces.homeSpring], 24);
    s.set([p.bounds.mode, p.bounds.size, p.bounds.restitution, p.forces.maxSpeed], 28);
    s.set([collider.shape, collider.size, collider.friction, 0], 32);
    s.set([...unit(magnetic.axis, magnetic.strength), magnetic.strength === 0 ? 0 : magnetic.mode], 36);
    s.set([emit.life > 0 ? 1 / emit.life : 0, emit.source, emit.speed, emit.spread], 40);
    s.set([...unit(emit.direction), emit.outward], 44);
    s.set([magnetic.charge, f.frame % (1 << 24), emit.horizon, p.shape.spin], 48);
    s.set([f.dt / substeps, substeps, this.count, pins.length], 52);
    s.set([f.needs.forces ? 1 : 0, p.swarm.align, p.swarm.cruise, Math.max(p.swarm.reach, 0.1)], 56);
    pins.forEach((pin, j) => {
      const [pr, ps] = toolForce(pin.tool, p.pins.strength, p.pins.swirlPull, false);
      s.set([pin.x, pin.y, pin.z, pin.tool === SHIELD ? p.pins.radius : 0, pr, ps, 0, 0], SIM_VEC4S * 4 + j * 8);
    });

    const flow = p.forces.field !== 0;
    const magnet = magnetic.mode !== 0 && magnetic.strength !== 0;
    const obstacles = collider.shape !== 0 || shield > 0 || pins.some((pin) => pin.tool === SHIELD);
    const respawn = emit.life > 0 || emit.horizon > 0 || p.bounds.mode === 4;
    const swarm = f.needs.forces || p.swarm.align > 0 || p.swarm.cruise > 0;
    this.stepKey = [flow, magnet, obstacles, respawn, swarm].map(Number).join('');
  }

  /** The step's bindings, rebuilt when the particle buffers or the field's textures change. */
  private stepBindings(): GPUBindGroup {
    const key = `${this.generation} ${this.field.generation}`;
    if (!this.stepGroup || this.stepGroupFor !== key) {
      this.stepGroupFor = key;
      const buffers = [this.simUniform, this.pos, this.vel, this.home].map((buffer) => ({ buffer }));
      this.stepGroup = this.device.createBindGroup({
        layout: this.stepGroupLayout,
        entries: [...buffers, this.field.accel, this.field.smooth, this.field.sampler].map((resource, binding) => ({ binding, resource })),
      });
    }
    return this.stepGroup;
  }

  /** The frame's compute work: the field, if given one, then the step, if the simulation runs. */
  compute(encoder: GPUCommandEncoder, field: FieldFrame | null, step: boolean, timestampWrites?: GPUComputePassTimestampWrites): void {
    if (field) this.field.resize(field.params.swarm.detail);
    const pass = encoder.beginComputePass({ label: 'simulate', timestampWrites });
    if (field) this.field.encode(pass, this, field);
    if (step) {
      this.device.queue.writeBuffer(this.simUniform, 0, this.sim);
      pass.setPipeline(this.stepPipeline());
      pass.setBindGroup(0, this.stepBindings());
      pass.dispatchWorkgroups(...dispatchSize(this.count));
    }
    pass.end();
  }

  /** Encodes a centroid measurement unless one is already being read back. */
  requestCentroid(encoder: GPUCommandEncoder): void {
    if (this.centroidPending) return;
    const stride = Math.max(1, Math.floor(this.count / (CENTROID_GROUPS * WORKGROUP)));
    this.device.queue.writeBuffer(this.centroidUniform, 0, new Uint32Array([this.count, stride, 0, 0]));
    const pass = encoder.beginComputePass({ label: 'centroid' });
    pass.setPipeline(this.centroidPipeline);
    pass.setBindGroup(0, this.centroidGroup);
    pass.dispatchWorkgroups(CENTROID_GROUPS);
    pass.end();
    encoder.copyBufferToBuffer(this.partial, 0, this.partialRead, 0, CENTROID_GROUPS * 32);
    this.centroidCopied = true;
  }

  /** Call after submit: starts the readback of a centroid encoded this frame. */
  collectCentroid(): void {
    if (!this.centroidCopied) return;
    this.centroidCopied = false;
    this.centroidPending = true;
    const generation = this.generation;
    this.partialRead.mapAsync(GPUMapMode.READ).then(() => {
      const sums = new Float32Array(this.partialRead.getMappedRange().slice(0));
      this.partialRead.unmap();
      this.centroidPending = false;
      // Pairs of vec4s per workgroup: (sum of p, count), then (sum of p², -).
      const m = [0, 0, 0, 0];
      const m2 = [0, 0, 0];
      for (let i = 0; i < sums.length; i += 8) {
        for (let k = 0; k < 4; k++) m[k] += sums[i + k];
        for (let k = 0; k < 3; k++) m2[k] += sums[i + 4 + k];
      }
      const n = m[3];
      if (n > 0 && generation === this.generation) {
        this.centroid = [m[0] / n, m[1] / n, m[2] / n];
        // Variance per axis is E[p²] - E[p]²; their sum is the mean squared distance.
        const variance = [0, 1, 2].reduce((s, k) => s + Math.max(m2[k] / n - (m[k] / n) ** 2, 0), 0);
        this.spread = Math.sqrt(variance);
        this.measurements++;
      }
    }, () => (this.centroidPending = false));
  }

  private dispatch(encoder: GPUCommandEncoder, pipeline: GPUComputePipeline, group: GPUBindGroup, label: string): void {
    const pass = encoder.beginComputePass({ label });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(...dispatchSize(this.count));
    pass.end();
  }
}
