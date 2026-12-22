import { Pane, type BladeApi, type BindingParams, type FolderApi } from 'tweakpane';
import {
  BOUNDS,
  CHARGES,
  COLLIDERS,
  COLOR_MODES,
  COUNTS,
  DETAILS,
  EMIT_SOURCES,
  FIELDS,
  LIGHTS,
  MAGNET_MODES,
  paletteName,
  PALETTES,
  RENDER_MODES,
  SHAPE_TEXT,
  SHAPES,
  TOOLS,
  type Params,
} from './params';

export interface UiActions {
  reseed(): void;
  morph(): void;
  loadImage(): void;
  clearPins(): void;
  resetCamera(): void;
  frameSwarm(): void;
  copyLink(): void;
  saveJson(): void;
  loadJson(): void;
  /** Any value in the panel changed. */
  changed(): void;
}

export const stats = { fps: 0, frameMs: 0, simMs: 0, renderMs: 0, pins: 0 };

export const countLabel = (n: number) => (n >= 1 << 20 ? `${n / (1 << 20)}M` : `${n / 1024}k`);

const TABS = ['Motion', 'Tools', 'Look', 'System'];

/** The settings panel: Tweakpane bound directly to the params object, split over tabs. */
export class Ui {
  readonly pane: Pane;
  private readonly state = { palette: 'Ember' };
  private readonly folders: FolderApi[][] = TABS.map(() => []);
  private readonly tabs: HTMLButtonElement[];
  private readonly scroll = document.getElementById('panel-scroll') as HTMLElement;
  private refreshing = false;
  private readonly textInput: BladeApi;

  constructor(private readonly params: Params, maxParticles: number, timestamps: boolean, actions: UiActions) {
    const pane = new Pane({ container: this.scroll });
    this.pane = pane;
    // Change handlers go on each input binding: pane-level 'change' also fires for monitor
    // updates (the fps graph), which would keep the URL-hash debounce from ever settling.
    const bind = <O extends object>(folder: FolderApi, obj: O, key: keyof O & string, opts?: BindingParams) =>
      folder.addBinding(obj, key, opts).on('change', () => {
        if (!this.refreshing) actions.changed();
      });
    // Tweakpane's own tabs can't sit outside the scrolling area, so a tab is a set of folders.
    const folder = (tab: number, title: string, expanded = true) => {
      const f = pane.addFolder({ title, expanded });
      this.folders[tab].push(f);
      return f;
    };

    const sim = folder(0, 'Simulation');
    const counts = COUNTS.filter((n) => n <= maxParticles);
    bind(sim, params.sim, 'count', {
      label: 'particles',
      options: Object.fromEntries(counts.map((n) => [countLabel(n), n])),
    });
    bind(sim, params.sim, 'paused');
    bind(sim, params.sim, 'timeScale', { label: 'time scale', min: 0, max: 4, step: 0.05 });
    bind(sim, params.sim, 'substeps', { min: 1, max: 8, step: 1 });

    const shape = folder(0, 'Shape');
    bind(shape, params.shape, 'shape', { options: SHAPES }).on('change', () => this.updateVisibility());
    this.textInput = bind(shape, params.shape, 'text');
    shape.addButton({ title: 'Load image…' }).on('click', actions.loadImage);
    bind(shape, params.shape, 'size', { min: 0.1, max: 5, step: 0.05 });
    bind(shape, params.shape, 'spin', { min: -5, max: 5, step: 0.05 });
    bind(shape, params.shape, 'seed', { min: 1, max: 999, step: 1 });
    bind(shape, params.shape, 'morph', { label: 'morph on change' });
    bind(shape, params.shape, 'cycle', { label: 'auto morph (s)', min: 0, max: 20, step: 0.5 });
    shape.addButton({ title: 'Reseed (R)' }).on('click', actions.reseed);
    shape.addButton({ title: 'Morph to shape (M)' }).on('click', actions.morph);

    const forces = folder(0, 'Forces');
    bind(forces, params.forces, 'falloff', { label: 'falloff 1/rᵏ', min: 0, max: 3, step: 0.05 });
    bind(forces, params.forces, 'softening', { min: 0.005, max: 1, step: 0.005 });
    bind(forces, params.forces, 'gravity', {
      x: { min: -10, max: 10 },
      y: { min: -10, max: 10 },
      z: { min: -10, max: 10 },
    });
    bind(forces, params.forces, 'drag', { min: 0, max: 5, step: 0.01 });
    bind(forces, params.forces, 'maxSpeed', { label: 'max speed', min: 0.1, max: 50, step: 0.1 });
    bind(forces, params.forces, 'noise', { label: 'turbulence', min: 0, max: 10, step: 0.05 });
    bind(forces, params.forces, 'noiseScale', { label: 'turb. scale', min: 0.05, max: 5, step: 0.05 });
    bind(forces, params.forces, 'noiseSpeed', { label: 'turb. speed', min: 0, max: 2, step: 0.01 });
    bind(forces, params.forces, 'homeSpring', { label: 'home spring', min: 0, max: 20, step: 0.05 });

    const swarm = folder(0, 'Between particles');
    bind(swarm, params.swarm, 'gravity', { label: 'self-gravity', min: -5, max: 5, step: 0.05 });
    bind(swarm, params.swarm, 'pressure', { min: 0, max: 3, step: 0.01 });
    bind(swarm, params.swarm, 'align', { label: 'flocking', min: 0, max: 20, step: 0.1 });
    bind(swarm, params.swarm, 'cruise', { label: 'cruise speed', min: 0, max: 5, step: 0.05 });
    bind(swarm, params.swarm, 'reach', { label: 'grid half size', min: 0.5, max: 10, step: 0.1 });
    bind(swarm, params.swarm, 'detail', { label: 'grid detail', options: DETAILS });

    const field = folder(0, 'Flow field');
    bind(field, params.forces, 'field', { label: 'flow', options: FIELDS });
    bind(field, params.forces, 'fieldSpeed', { label: 'speed', min: 0, max: 4, step: 0.05 });

    const magnet = folder(0, 'Magnetic field', false);
    bind(magnet, params.magnetic, 'mode', { label: 'field', options: MAGNET_MODES });
    bind(magnet, params.magnetic, 'strength', { min: 0, max: 30, step: 0.1 });
    bind(magnet, params.magnetic, 'axis', { x: { min: -1, max: 1 }, y: { min: -1, max: 1 }, z: { min: -1, max: 1 } });
    bind(magnet, params.magnetic, 'charge', { options: CHARGES });

    const emit = folder(0, 'Lifetime & emitter', false);
    bind(emit, params.emit, 'life', { label: 'lifetime (s)', min: 0, max: 20, step: 0.1 });
    bind(emit, params.emit, 'source', { label: 'respawn at', options: EMIT_SOURCES });
    bind(emit, params.emit, 'speed', { label: 'emit speed', min: 0, max: 10, step: 0.05 });
    bind(emit, params.emit, 'direction', { x: { min: -1, max: 1 }, y: { min: -1, max: 1 }, z: { min: -1, max: 1 } });
    bind(emit, params.emit, 'outward', { min: 0, max: 1, step: 0.01 });
    bind(emit, params.emit, 'spread', { min: 0, max: 2, step: 0.01 });
    bind(emit, params.emit, 'horizon', { label: 'event horizon', min: 0, max: 1, step: 0.005 });

    const bounds = folder(0, 'Bounds & obstacle', false);
    bind(bounds, params.bounds, 'mode', { label: 'bounds', options: BOUNDS });
    bind(bounds, params.bounds, 'size', { label: 'half size', min: 0.2, max: 20, step: 0.1 });
    bind(bounds, params.bounds, 'restitution', { min: 0, max: 1, step: 0.01 });
    bind(bounds, params.collider, 'shape', { label: 'obstacle', options: COLLIDERS });
    bind(bounds, params.collider, 'size', { label: 'obstacle size', min: 0.05, max: 5, step: 0.01 });
    bind(bounds, params.collider, 'friction', { min: 0, max: 1, step: 0.01 });

    const cursor = folder(1, 'Cursor tool');
    bind(cursor, params.cursor, 'tool', { options: TOOLS });
    bind(cursor, params.cursor, 'strength', { min: 0, max: 30, step: 0.1 });
    bind(cursor, params.cursor, 'swirlPull', { label: 'swirl pull', min: 0, max: 1, step: 0.01 });
    bind(cursor, params.cursor, 'radius', { label: 'shield radius', min: 0.02, max: 2, step: 0.01 });
    bind(cursor, params.cursor, 'hover', { label: 'always on' });
    bind(cursor, params.cursor, 'depth', { min: -10, max: 10, step: 0.05 });

    const pins = folder(1, 'Pinned attractors');
    pins.addBinding(stats, 'pins', { readonly: true, format: (v) => `${v} (Ctrl+click)` });
    bind(pins, params.pins, 'strength', { min: 0, max: 30, step: 0.1 });
    bind(pins, params.pins, 'swirlPull', { label: 'swirl pull', min: 0, max: 1, step: 0.01 });
    bind(pins, params.pins, 'radius', { label: 'shield radius', min: 0.02, max: 2, step: 0.01 });
    bind(pins, params.pins, 'orbit', { label: 'orbit speed', min: -2, max: 2, step: 0.01 });
    pins.addButton({ title: 'Clear pins (X)' }).on('click', actions.clearPins);

    const render = folder(2, 'Render');
    bind(render, params.render, 'mode', { options: RENDER_MODES });
    bind(render, params.render, 'size', { label: 'sprite size', min: 0.001, max: 0.1, step: 0.001 });
    bind(render, params.render, 'streakLength', { label: 'streak length', min: 0.005, max: 0.5, step: 0.005 });
    bind(render, params.render, 'streakWidth', { label: 'streak width', min: 0.5, max: 6, step: 0.1 });
    bind(render, params.render, 'intensity', { label: 'intensity /1M', min: 0.001, max: 2, step: 0.001 });
    bind(render, params.render, 'exposure', { min: 0.05, max: 8, step: 0.05 });
    bind(render, params.render, 'trail', { min: 0, max: 0.995, step: 0.005 });
    bind(render, params.render, 'clearOnCamera', { label: 'clear on orbit' });
    bind(render, params.render, 'resolution', { label: 'resolution', min: 0.25, max: 1, step: 0.05 });
    bind(render, params.render, 'gizmos');

    const colour = folder(2, 'Colour');
    bind(colour, params.render, 'colorMode', { label: 'color by', options: COLOR_MODES });
    bind(colour, params.render, 'colorRange', { label: 'color range', min: 0.05, max: 20, step: 0.05 });
    const palette = colour
      .addBinding(this.state, 'palette', {
        options: Object.fromEntries(['Custom', ...Object.keys(PALETTES)].map((k) => [k, k])),
      })
      .on('change', (ev) => {
        if (this.refreshing || !(ev.value in PALETTES)) return;
        const [a, b, c] = PALETTES[ev.value];
        Object.assign(params.render.colorA, a);
        Object.assign(params.render.colorB, b);
        Object.assign(params.render.colorC, c);
        this.refresh();
        actions.changed();
      });
    for (const key of ['colorA', 'colorB', 'colorC'] as const) {
      bind(colour, params.render, key, { label: key.replace('color', 'color '), color: { type: 'float' } }).on(
        'change',
        () => {
          if (this.refreshing) return;
          this.refreshing = true;
          this.state.palette = paletteName(params.render);
          palette.refresh();
          this.refreshing = false;
        },
      );
    }

    const light = folder(2, 'Light & shadow');
    bind(light, params.light, 'mode', { label: 'light', options: LIGHTS });
    bind(light, params.light, 'direction', { label: 'sun from', x: { min: -1, max: 1 }, y: { min: -1, max: 1 }, z: { min: -1, max: 1 } });
    bind(light, params.light, 'color', { color: { type: 'float' } });
    bind(light, params.light, 'brightness', { min: 0, max: 10, step: 0.05 });
    bind(light, params.light, 'ambient', { min: 0, max: 1, step: 0.01 });
    bind(light, params.light, 'shadow', { min: 0, max: 10, step: 0.05 });
    bind(light, params.light, 'occlusion', { min: 0, max: 10, step: 0.05 });

    const bloom = folder(2, 'Bloom');
    bind(bloom, params.bloom, 'enabled');
    bind(bloom, params.bloom, 'threshold', { min: 0, max: 5, step: 0.05 });
    bind(bloom, params.bloom, 'intensity', { min: 0, max: 3, step: 0.05 });
    bind(bloom, params.bloom, 'radius', { min: 0.5, max: 3, step: 0.05 });

    const camera = folder(2, 'Camera');
    bind(camera, params.camera, 'fov', { min: 20, max: 110, step: 1 });
    bind(camera, params.camera, 'autoRotate', { label: 'auto rotate (A)', min: -1, max: 1, step: 0.01 });
    bind(camera, params.camera, 'damping', { min: 0, max: 0.5, step: 0.01 });
    bind(camera, params.camera, 'follow', { label: 'follow swarm (F)' });
    bind(camera, params.camera, 'tour', { label: 'tour (V)', min: 0, max: 3, step: 0.05 });
    bind(camera, params.camera, 'tourPresets', { label: 'tour presets (s)', min: 0, max: 120, step: 1 });
    bind(camera, params.camera, 'aperture', { label: 'depth of field', min: 0, max: 0.3, step: 0.002 });
    bind(camera, params.camera, 'focus', { label: 'focus offset', min: -5, max: 5, step: 0.01 });
    camera.addButton({ title: 'Frame the swarm (Z)' }).on('click', actions.frameSwarm);
    camera.addButton({ title: 'Reset view (C)' }).on('click', actions.resetCamera);

    const perf = folder(3, 'Performance');
    perf.addBinding(stats, 'fps', { readonly: true, view: 'graph', min: 0, max: 150, interval: 250 });
    perf.addBinding(stats, 'frameMs', { label: 'frame ms', readonly: true, format: (v) => v.toFixed(2), interval: 250 });
    if (timestamps) {
      perf.addBinding(stats, 'simMs', { label: 'gpu sim ms', readonly: true, format: (v) => v.toFixed(2), interval: 250 });
      perf.addBinding(stats, 'renderMs', { label: 'gpu draw ms', readonly: true, format: (v) => v.toFixed(2), interval: 250 });
    }

    const files = folder(3, 'Save & share');
    files.addButton({ title: 'Copy link' }).on('click', actions.copyLink);
    files.addButton({ title: 'Save JSON' }).on('click', actions.saveJson);
    files.addButton({ title: 'Load JSON' }).on('click', actions.loadJson);

    const tablist = document.getElementById('panel-tabs') as HTMLElement;
    this.tabs = TABS.map((title, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.textContent = title;
      b.addEventListener('click', () => this.setTab(i));
      tablist.append(b);
      return b;
    });
    this.setTab(0);
  }

  setTab(index: number): void {
    this.folders.forEach((list, i) => list.forEach((f) => (f.hidden = i !== index)));
    this.tabs.forEach((b, i) => b.setAttribute('aria-selected', String(i === index)));
    this.scroll.scrollTop = 0;
  }

  /** Re-reads params into the panel without treating it as a user change. */
  refresh(): void {
    this.refreshing = true;
    this.state.palette = paletteName(this.params.render);
    this.pane.refresh();
    this.updateVisibility();
    this.refreshing = false;
  }

  /** Shows the controls that only apply to some settings. */
  private updateVisibility(): void {
    this.textInput.hidden = this.params.shape.shape !== SHAPE_TEXT;
  }
}
