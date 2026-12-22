// Every tweakable value lives in one params object. The panel binds to it, presets and the
// URL hash are diffs against the defaults, and each frame packs it into GPU uniforms.

import type { View } from './camera';

export interface RGB { r: number; g: number; b: number }
export interface Pin { x: number; y: number; z: number; tool: number }

export const SHAPES = {
  Sphere: 0,
  'Sphere shell': 1,
  Cube: 2,
  Galaxy: 3,
  Torus: 4,
  'Gaussian cloud': 5,
  Rings: 6,
  'Double helix': 7,
  'Trefoil knot': 8,
  Lattice: 9,
  'Sierpinski tetrahedron': 10,
  'Menger sponge': 11,
  Fern: 12,
  'Hopf fibration': 13,
  'Möbius strip': 14,
  'Klein bottle': 15,
  'Dotted sphere': 16,
  Gyroid: 17,
  'Schwarz P': 18,
  Text: 19,
  Image: 20,
  'Two galaxies': 21,
};
export const SHAPE_TEXT = 19;
export const SHAPE_IMAGE = 20;
/** Shapes that auto morph walks through: all but text and image, which need input. */
export const CYCLE_SHAPES = Object.values(SHAPES).filter((s) => s !== SHAPE_TEXT && s !== SHAPE_IMAGE);
export const FIELDS = {
  None: 0,
  Lorenz: 1,
  Thomas: 2,
  Halvorsen: 3,
  Dadras: 4,
  Aizawa: 5,
  Rössler: 6,
  Chen: 7,
  'Four-wing': 8,
  'Vortex ring': 9,
  'Flow past a sphere': 10,
};
export const TOOLS = { Attract: 0, Repel: 1, Swirl: 2, Shield: 3 };
export const TOOL_NAMES = ['Attract', 'Repel', 'Swirl', 'Shield'];
export const SHIELD_TOOL = 3;
export const BOUNDS = { None: 0, 'Wrap (box)': 1, 'Bounce (box)': 2, 'Bounce (sphere)': 3, 'Respawn (sphere)': 4 };
export const COLLIDERS = { None: 0, Floor: 1, Sphere: 2, Torus: 3 };
export const MAGNET_MODES = { None: 0, Uniform: 1, Dipole: 2, Wire: 3 };
export const CHARGES = { Same: 0, Mixed: 1, Spread: 2 };
export const EMIT_SOURCES = { Home: 0, Cursor: 1, Pins: 2 };
export const RENDER_MODES = { 'Points (1px)': 0, Sprites: 1, Streaks: 2 };
export const COLOR_MODES = {
  Speed: 0,
  Direction: 1,
  Depth: 2,
  'Cursor distance': 3,
  'Palette (random)': 4,
  Age: 5,
  'Image colours': 6,
  'Density (log)': 7,
};
export const DENSITY_COLOR = 7;
export const LIGHTS = { None: 0, Sun: 1, 'Star (centre)': 2, 'Lamp (cursor)': 3 };
export const LIGHT_NONE = 0;
export const LIGHT_SUN = 1;
export const LIGHT_CURSOR = 3;
/** Cells per side of the field grid. Each must halve evenly down to 12 or fewer. */
export const DETAILS = { 'Coarse (64³)': 64, 'Normal (96³)': 96, 'Fine (128³)': 128 };
export const MAX_PINS = 16;
export const COUNTS = [1 << 16, 1 << 18, 1 << 19, 1 << 20, 1 << 21, 1 << 22, 1 << 23, 1 << 24];

const rgb = (r: number, g: number, b: number): RGB => ({ r, g, b });

export const PALETTES: Record<string, [RGB, RGB, RGB]> = {
  Ember: [rgb(0.55, 0.06, 0.02), rgb(1.0, 0.45, 0.08), rgb(1.0, 0.92, 0.7)],
  Ice: [rgb(0.03, 0.12, 0.45), rgb(0.2, 0.6, 1.0), rgb(0.85, 0.97, 1.0)],
  Neon: [rgb(0.45, 0.0, 0.85), rgb(1.0, 0.1, 0.55), rgb(0.1, 1.0, 0.85)],
  Aurora: [rgb(0.0, 0.5, 0.35), rgb(0.1, 0.9, 0.5), rgb(0.6, 0.35, 1.0)],
  Galaxy: [rgb(1.0, 0.8, 0.5), rgb(1.0, 0.45, 0.6), rgb(0.35, 0.55, 1.0)],
  Mono: [rgb(0.5, 0.5, 0.5), rgb(0.8, 0.8, 0.8), rgb(1.0, 1.0, 1.0)],
  Sunset: [rgb(0.35, 0.05, 0.5), rgb(1.0, 0.35, 0.3), rgb(1.0, 0.85, 0.55)],
  Lagoon: [rgb(0.0, 0.25, 0.4), rgb(0.05, 0.75, 0.75), rgb(0.8, 1.0, 0.9)],
  Solar: [rgb(0.6, 0.05, 0.0), rgb(1.0, 0.6, 0.05), rgb(1.0, 1.0, 0.85)],
  Dune: [rgb(0.45, 0.25, 0.12), rgb(0.9, 0.68, 0.4), rgb(1.0, 0.95, 0.85)],
  Orchid: [rgb(0.2, 0.1, 0.7), rgb(0.85, 0.2, 0.85), rgb(1.0, 0.75, 0.9)],
  Acid: [rgb(0.0, 0.3, 0.1), rgb(0.5, 1.0, 0.1), rgb(1.0, 1.0, 0.5)],
  Merger: [rgb(1.0, 0.55, 0.2), rgb(0.75, 0.6, 0.75), rgb(0.25, 0.55, 1.0)],
};

/** The palette whose three colours these are, or 'Custom'. */
export function paletteName(render: { colorA: RGB; colorB: RGB; colorC: RGB }): string {
  const same = (a: RGB, b: RGB) => Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) < 1e-3;
  const hit = Object.entries(PALETTES).find(
    ([, [a, b, c]]) => same(a, render.colorA) && same(b, render.colorB) && same(c, render.colorC),
  );
  return hit ? hit[0] : 'Custom';
}

export function makeDefaults() {
  const [colorA, colorB, colorC] = PALETTES.Ember.map((c) => ({ ...c }));
  return {
    sim: { count: 1 << 20, paused: false, timeScale: 1, substeps: 2 },
    shape: { shape: 0, size: 1, spin: 0, seed: 1, morph: false, cycle: 0, text: 'Particles' },
    cursor: { tool: 0, strength: 3, swirlPull: 0.3, hover: false, depth: 0, radius: 0.35 },
    pins: { strength: 2, swirlPull: 0.3, orbit: 0, radius: 0.3, list: [] as Pin[] },
    forces: {
      falloff: 1,
      softening: 0.1,
      gravity: { x: 0, y: 0, z: 0 },
      drag: 0.4,
      maxSpeed: 20,
      noise: 0,
      noiseScale: 1,
      noiseSpeed: 0.2,
      homeSpring: 0,
      field: 0,
      fieldSpeed: 1,
    },
    swarm: { gravity: 0, pressure: 0, align: 0, cruise: 0, reach: 3, detail: 96 },
    bounds: { mode: 0, size: 3, restitution: 0.5 },
    collider: { shape: 0, size: 1, friction: 0 },
    magnetic: { mode: 0, strength: 3, axis: { x: 0, y: 1, z: 0 }, charge: 0 },
    emit: {
      life: 0,
      source: 0,
      speed: 1,
      direction: { x: 0, y: 1, z: 0 },
      outward: 0,
      spread: 0.2,
      horizon: 0,
    },
    render: {
      mode: 0,
      size: 0.006,
      streakLength: 0.05,
      streakWidth: 1,
      intensity: 0.02,
      exposure: 1,
      trail: 0.8,
      clearOnCamera: true,
      colorMode: 0,
      colorRange: 3,
      colorA,
      colorB,
      colorC,
      resolution: 1,
      gizmos: true,
    },
    light: {
      mode: 0,
      direction: { x: 0.6, y: 0.8, z: 0.2 },
      color: rgb(1, 0.95, 0.88),
      brightness: 2,
      ambient: 0.1,
      shadow: 1,
      occlusion: 0,
    },
    bloom: { enabled: true, threshold: 0.8, intensity: 0.6, radius: 1 },
    camera: {
      fov: 50,
      autoRotate: 0,
      damping: 0.08,
      follow: false,
      tour: 0,
      tourPresets: 0,
      aperture: 0,
      focus: 0,
    },
  };
}

export type Params = ReturnType<typeof makeDefaults>;

type DeepPartial<T> = { [K in keyof T]?: T[K] extends (infer U)[] ? U[] : T[K] extends object ? DeepPartial<T[K]> : T[K] };
export type ParamsPatch = DeepPartial<Params>;

const pal = (name: keyof typeof PALETTES) => {
  const [colorA, colorB, colorC] = PALETTES[name];
  return { colorA, colorB, colorC };
};

/** A preset: settings as a patch on the defaults, and the camera view it opens with (default: HOME_VIEW). */
export interface Preset { name: string; group: string; patch: ParamsPatch; view?: View }

// In gallery order. The first ten are on the keys 1 to 9 and 0.
export const PRESETS: Preset[] = [
  { name: 'Gravity well', group: 'Orbits', patch: {} },
  {
    name: 'Galaxy',
    group: 'Orbits',
    patch: {
      shape: { shape: 3, size: 1.6, spin: 1 },
      cursor: { strength: 1.5 },
      pins: { strength: 1, list: [{ x: 0, y: 0, z: 0, tool: 0 }] },
      forces: { drag: 0, softening: 0.15 },
      render: { trail: 0.9, colorMode: 4, intensity: 0.008, ...pal('Galaxy') },
    },
  },
  {
    name: 'Black hole',
    group: 'Orbits',
    patch: {
      shape: { shape: 3, size: 1.8, spin: 1.2 },
      pins: { strength: 1.5, list: [{ x: 0, y: 0, z: 0, tool: 0 }] },
      forces: { drag: 0, falloff: 1, softening: 0.03 },
      render: { mode: 2, streakLength: 0.08, intensity: 0.12, trail: 0.3, colorRange: 4, ...pal('Ember') },
      bloom: { intensity: 1 },
    },
  },
  {
    name: 'Saturn',
    group: 'Orbits',
    patch: {
      shape: { shape: 6, size: 1.7, spin: 1 },
      cursor: { strength: 1.5 },
      pins: { strength: 1, list: [{ x: 0, y: 0, z: 0, tool: 0 }] },
      forces: { drag: 0, softening: 0.05 },
      render: { trail: 0.6, colorMode: 4, intensity: 0.01, ...pal('Dune') },
    },
  },
  {
    name: 'Binary',
    group: 'Orbits',
    patch: {
      shape: { shape: 3, size: 1.6, spin: 0.9 },
      cursor: { strength: 1.5 },
      pins: {
        strength: 1,
        orbit: 0.5,
        list: [
          { x: -0.7, y: 0, z: 0, tool: 0 },
          { x: 0.7, y: 0, z: 0, tool: 0 },
        ],
      },
      forces: { drag: 0.05, softening: 0.12 },
      render: { trail: 0.85, intensity: 0.01, colorRange: 2.5, ...pal('Orchid') },
    },
  },
  {
    name: 'Curl flow',
    group: 'Flows',
    patch: {
      shape: { shape: 5, size: 1.5 },
      forces: { noise: 2, noiseScale: 0.8, noiseSpeed: 0.15, homeSpring: 1.2, drag: 1 },
      render: { mode: 1, size: 0.004, intensity: 0.04, trail: 0.7, colorMode: 1 },
    },
  },
  {
    name: 'Nebula',
    group: 'Flows',
    patch: {
      shape: { shape: 5, size: 2 },
      forces: { noise: 1.5, noiseScale: 0.5, noiseSpeed: 0.05, drag: 1.5, homeSpring: 0.2 },
      render: { mode: 1, size: 0.03, intensity: 0.008, trail: 0, colorMode: 2, colorRange: 4, ...pal('Aurora') },
      bloom: { threshold: 0.5, intensity: 1.2, radius: 1.5 },
    },
  },
  {
    name: 'Whirlpool',
    group: 'Flows',
    patch: {
      shape: { shape: 5, size: 1.2 },
      cursor: { tool: 2, strength: 4, swirlPull: 0.6, hover: true },
      forces: { noise: 0.5, drag: 0.6 },
      render: { mode: 2, intensity: 0.08, trail: 0.6, ...pal('Neon') },
    },
  },
  {
    name: 'Tornado',
    group: 'Flows',
    patch: {
      shape: { shape: 5, size: 1.6 },
      cursor: { tool: 1, strength: 4 },
      pins: {
        strength: 2.5,
        swirlPull: 0.5,
        list: [-1.2, -0.4, 0.4, 1.2].map((y) => ({ x: 0, y, z: 0, tool: 2 })),
      },
      forces: { falloff: 1.5, softening: 0.25, gravity: { x: 0, y: 0.6, z: 0 }, drag: 0.8, noise: 0.8, noiseScale: 0.8 },
      bounds: { mode: 1, size: 2.2 },
      render: { mode: 2, streakLength: 0.04, intensity: 0.05, trail: 0.5, ...pal('Lagoon') },
    },
  },
  {
    name: 'Light painting',
    group: 'Flows',
    patch: {
      shape: { shape: 1 },
      cursor: { strength: 4, hover: true },
      forces: { falloff: 0.5, drag: 1.2, noise: 1.5, noiseScale: 1.5 },
      render: { trail: 0.97, intensity: 0.003, colorMode: 1 },
      bloom: { intensity: 0.4 },
    },
  },
  {
    // Each lattice node keeps emitting from home, so the nodes trace streamlines like smoke
    // wires in a wind tunnel. The cursor is a second obstacle to drag through the flow.
    name: 'Wind tunnel',
    group: 'Flows',
    patch: {
      shape: { shape: 9, size: 1.4 },
      cursor: { tool: 3, radius: 0.3 },
      forces: { field: 10, drag: 1 },
      collider: { shape: 2, size: 0.6 },
      bounds: { mode: 4, size: 2.6 },
      emit: { life: 4, speed: 0, spread: 0 },
      render: { trail: 0.7, intensity: 0.02, colorRange: 1.6, ...pal('Ice') },
    },
    view: [0, 0.2, 6.5, 0, 0, 0],
  },
  {
    name: 'Smoke ring',
    group: 'Flows',
    patch: {
      shape: { shape: 5, size: 1.5 },
      forces: { field: 9, drag: 1 },
      bounds: { mode: 1, size: 2.2 },
      render: { trail: 0.85, intensity: 0.008, colorRange: 2.5, ...pal('Lagoon') },
    },
    view: [0.6, 0.25, 5.5, 0, 0, 0],
  },
  {
    name: 'Elastic torus',
    group: 'Shapes',
    patch: {
      shape: { shape: 4, size: 1.4 },
      cursor: { tool: 1, strength: 4, hover: true },
      forces: { homeSpring: 6, drag: 2.5, falloff: 2, softening: 0.15 },
      render: { trail: 0.6, colorRange: 2, ...pal('Aurora') },
    },
  },
  {
    name: 'Double helix',
    group: 'Shapes',
    patch: {
      shape: { shape: 7, size: 1.3 },
      cursor: { tool: 1, strength: 3, hover: true },
      forces: { homeSpring: 5, drag: 2, falloff: 2, softening: 0.15, noise: 0.5, noiseScale: 1.2 },
      render: { trail: 0.5, intensity: 0.012, colorMode: 2, colorRange: 2.5, ...pal('Lagoon') },
      camera: { autoRotate: 0.25 },
    },
  },
  {
    name: 'Knot',
    group: 'Shapes',
    patch: {
      shape: { shape: 8, size: 1.5 },
      cursor: { tool: 2, strength: 4, swirlPull: 0.4, hover: true },
      forces: { homeSpring: 3, drag: 1.5, noise: 1.2, noiseScale: 1.5, noiseSpeed: 0.3 },
      render: { mode: 2, intensity: 0.06, trail: 0.5, colorRange: 1.5, ...pal('Sunset') },
    },
  },
  {
    name: 'Crystal',
    group: 'Shapes',
    patch: {
      shape: { shape: 9, size: 1.1 },
      cursor: { tool: 1, strength: 5, hover: true },
      forces: { homeSpring: 10, drag: 1.2, falloff: 2, softening: 0.2 },
      render: { trail: 0.6, intensity: 0.006, colorRange: 2, ...pal('Ice') },
    },
  },
  {
    name: 'Shapeshifter',
    group: 'Shapes',
    patch: {
      shape: { shape: 1, size: 1.2, cycle: 3.5 },
      forces: { homeSpring: 5, drag: 2.2, noise: 0.4 },
      render: { trail: 0.6, clearOnCamera: false, intensity: 0.01, colorMode: 1 },
      camera: { autoRotate: 0.15 },
    },
  },
  {
    name: 'Sandbox',
    group: 'Shapes',
    patch: {
      shape: { shape: 2, size: 0.8 },
      cursor: { tool: 1, strength: 6 },
      forces: { gravity: { x: 0, y: -3, z: 0 }, drag: 0.2 },
      bounds: { mode: 2, size: 1.5, restitution: 0.4 },
      render: { trail: 0.5, colorRange: 4, ...pal('Ice') },
    },
  },
  {
    name: 'Sierpinski',
    group: 'Shapes',
    patch: {
      shape: { shape: 10, size: 1.3 },
      cursor: { tool: 1, strength: 4, hover: true },
      forces: { homeSpring: 6, drag: 2.5, falloff: 2, softening: 0.15 },
      render: { trail: 0.6, intensity: 0.008, colorRange: 2, ...pal('Solar') },
    },
  },
  {
    name: 'Menger sponge',
    group: 'Shapes',
    patch: {
      shape: { shape: 11, size: 1.2 },
      cursor: { tool: 1, strength: 5, hover: true },
      forces: { homeSpring: 10, drag: 1.2, falloff: 2, softening: 0.2 },
      render: { trail: 0.6, intensity: 0.006, colorRange: 2, ...pal('Ice') },
    },
  },
  {
    // Sprites with a shallow depth of field: the near and far circles blur.
    name: 'Hopf fibration',
    group: 'Shapes',
    patch: {
      shape: { shape: 13, size: 1.3 },
      cursor: { tool: 2, strength: 4, swirlPull: 0.4, hover: true },
      forces: { homeSpring: 4, drag: 2 },
      render: { mode: 1, size: 0.003, trail: 0.5, intensity: 0.012, colorMode: 2, colorRange: 2.5, ...pal('Orchid') },
      camera: { autoRotate: 0.2, aperture: 0.04 },
    },
  },
  {
    name: 'Gyroid',
    group: 'Shapes',
    patch: {
      shape: { shape: 17, size: 1.4 },
      cursor: { tool: 1, strength: 4, hover: true },
      forces: { homeSpring: 5, drag: 2 },
      render: { trail: 0.5, intensity: 0.006, colorMode: 2, colorRange: 2.5, ...pal('Lagoon') },
    },
  },
  {
    // Type into Shape, then text: the particles morph into the new words. Press to scatter them.
    name: 'Your words',
    group: 'Shapes',
    patch: {
      shape: { shape: 19, size: 1.5, morph: true },
      cursor: { tool: 1, strength: 4 },
      forces: { homeSpring: 6, drag: 2.5, falloff: 2, softening: 0.15 },
      render: { trail: 0.6, intensity: 0.01, colorRange: 2, ...pal('Neon') },
    },
    view: [0, 0, 4, 0, 0, 0],
  },
  {
    name: 'Lorenz',
    group: 'Chaos',
    patch: {
      shape: { shape: 5, size: 1 },
      cursor: { strength: 4 },
      forces: { field: 1, drag: 2 },
      render: { trail: 0.92, intensity: 0.006, colorRange: 2, ...pal('Sunset') },
    },
  },
  {
    name: 'Thomas',
    group: 'Chaos',
    patch: {
      shape: { shape: 2, size: 1.3 },
      cursor: { strength: 4 },
      forces: { field: 2, drag: 2 },
      render: { mode: 2, streakLength: 0.12, intensity: 0.05, trail: 0.5, colorRange: 1.5, ...pal('Lagoon') },
    },
  },
  {
    name: 'Halvorsen',
    group: 'Chaos',
    patch: {
      shape: { shape: 0, size: 0.5 },
      cursor: { strength: 4 },
      forces: { field: 3, drag: 2 },
      // Seeds outside the basin fly off: the sphere keeps them in view.
      bounds: { mode: 3, size: 3 },
      render: { trail: 0.9, intensity: 0.006, ...pal('Solar') },
    },
  },
  {
    name: 'Dadras',
    group: 'Chaos',
    patch: {
      shape: { shape: 0, size: 1 },
      cursor: { strength: 4 },
      forces: { field: 4, drag: 2 },
      render: { trail: 0.85, intensity: 0.006, colorRange: 2, ...pal('Orchid') },
    },
  },
  {
    name: 'Aizawa',
    group: 'Chaos',
    patch: {
      shape: { shape: 5, size: 1 },
      cursor: { strength: 4 },
      forces: { field: 5, drag: 2 },
      render: { trail: 0.9, intensity: 0.006, colorRange: 2, ...pal('Ice') },
    },
  },
  {
    name: 'Rössler',
    group: 'Chaos',
    patch: {
      shape: { shape: 5, size: 1 },
      cursor: { strength: 4 },
      forces: { field: 6, drag: 2 },
      render: { trail: 0.9, intensity: 0.006, colorRange: 2.5 },
    },
  },
  {
    name: 'Chen',
    group: 'Chaos',
    patch: {
      shape: { shape: 5, size: 1 },
      cursor: { strength: 4 },
      forces: { field: 7, drag: 2 },
      render: { trail: 0.9, intensity: 0.006, colorRange: 2, ...pal('Neon') },
    },
  },
  {
    name: 'Four-wing',
    group: 'Chaos',
    patch: {
      shape: { shape: 5, size: 1 },
      cursor: { strength: 4 },
      forces: { field: 8, drag: 2 },
      render: { trail: 0.9, intensity: 0.006, colorRange: 2, ...pal('Aurora') },
    },
  },
  {
    // A dipole field traps charged particles, which bounce between its poles around a planet.
    name: 'Aurora',
    group: 'Fields',
    patch: {
      shape: { shape: 1, size: 1.6, spin: 0.6 },
      forces: { drag: 0 },
      magnetic: { mode: 2, strength: 4 },
      collider: { shape: 2, size: 0.45 },
      render: { trail: 0.9, intensity: 0.01, ...pal('Aurora') },
    },
  },
  {
    // Particles launched along a current-carrying wire curl round in its circling field.
    name: 'Plasma wire',
    group: 'Fields',
    patch: {
      shape: { shape: 6, size: 1.2 },
      forces: { drag: 0 },
      magnetic: { mode: 3, strength: 2 },
      emit: { life: 3, speed: 1.5, spread: 0.05 },
      render: { trail: 0.85, intensity: 0.01, colorMode: 5, colorRange: 1, ...pal('Neon') },
    },
    view: [0.6, 0.2, 5, 0, 0.8, 0],
  },
  {
    name: 'Fountain',
    group: 'Emitters',
    patch: {
      shape: { shape: 0, size: 0.1 },
      forces: { gravity: { x: 0, y: -4, z: 0 }, drag: 0.1 },
      emit: { life: 2.5, speed: 3.2, spread: 0.25 },
      collider: { shape: 1, size: 1.2, friction: 0.2 },
      bounds: { restitution: 0.4 },
      render: { trail: 0.6, colorMode: 5, colorRange: 1, ...pal('Ice') },
    },
    view: [0.6, 0.25, 5, 0, 0, 0],
  },
  {
    // The cursor sheds particles that drift off on the turbulence and fade.
    name: 'Comet',
    group: 'Emitters',
    patch: {
      shape: { shape: 0, size: 0.3 },
      cursor: { strength: 0, hover: true },
      forces: { noise: 1.5, noiseScale: 1.5, drag: 0.8 },
      emit: { life: 2, source: 1, speed: 0.6, outward: 1, spread: 0 },
      render: { trail: 0.85, intensity: 0.008, colorMode: 5, colorRange: 1, ...pal('Solar') },
    },
  },
  {
    // The black hole with an event horizon: what falls in is born again in the disc.
    name: 'Event horizon',
    group: 'Emitters',
    patch: {
      shape: { shape: 3, size: 1.8, spin: 1.2 },
      pins: { strength: 1.5, list: [{ x: 0, y: 0, z: 0, tool: 0 }] },
      forces: { drag: 0, falloff: 1, softening: 0.03 },
      emit: { horizon: 0.1 },
      render: { mode: 2, streakLength: 0.08, intensity: 0.12, trail: 0.3, colorRange: 4, ...pal('Ember') },
      bloom: { intensity: 1 },
    },
  },
  {
    // Two discs held together by nothing but their own gravity. They swing past each other,
    // draw out tidal tails and fall back.
    name: 'Colliding galaxies',
    group: 'Swarm',
    patch: {
      shape: { shape: 21, size: 1.1, spin: 1 },
      swarm: { gravity: 1, pressure: 0.01, reach: 3.5 },
      forces: { drag: 0 },
      render: { trail: 0.7, intensity: 0.006, colorMode: 4, ...pal('Merger') },
    },
    view: [0.5, 0.7, 5, 0, 0, 0],
  },
  {
    // A slowly turning cloud collapses under its own weight, and its spin flattens it to a disc.
    name: 'Star birth',
    group: 'Swarm',
    patch: {
      shape: { shape: 0, size: 1.7, spin: 0.7 },
      swarm: { gravity: 2, pressure: 0.02, reach: 2.5 },
      forces: { drag: 0.12, noise: 0.3, noiseScale: 1.3, noiseSpeed: 0.1 },
      render: { trail: 0.7, intensity: 0.014, colorMode: 7, colorRange: 6, ...pal('Solar') },
    },
    view: [0.6, 0.6, 3.8, 0, 0, 0],
  },
  {
    // Every particle steers with its neighbours, keeps up its speed and is drawn to the roost.
    name: 'Murmuration',
    group: 'Swarm',
    patch: {
      shape: { shape: 5, size: 0.5 },
      cursor: { tool: 1, strength: 5 },
      swarm: { pressure: 0.15, align: 16, cruise: 1.6 },
      forces: { drag: 0, homeSpring: 2.2, noise: 2.5, noiseScale: 0.6, noiseSpeed: 0.3 },
      render: { trail: 0.6, intensity: 0.03, colorRange: 3.2, ...pal('Sunset') },
    },
  },
  {
    name: 'Stellar nursery',
    group: 'Light',
    patch: {
      shape: { shape: 5, size: 2 },
      forces: { noise: 1.5, noiseScale: 0.5, noiseSpeed: 0.05, drag: 1.5, homeSpring: 0.25 },
      light: { mode: 2, brightness: 2.5, ambient: 0.12, shadow: 6, occlusion: 3 },
      render: { mode: 1, size: 0.02, intensity: 0.012, trail: 0, colorMode: 2, colorRange: 4, ...pal('Aurora') },
      bloom: { threshold: 0.5, intensity: 1.2, radius: 1.5 },
    },
  },
  {
    // The cursor is the only light: carry it through the smoke.
    name: 'Lamplight',
    group: 'Light',
    patch: {
      shape: { shape: 5, size: 1.6 },
      forces: { noise: 1.5, noiseScale: 0.7, noiseSpeed: 0.05, drag: 1.5, homeSpring: 0.3 },
      light: { mode: 3, color: { r: 1, g: 0.72, b: 0.42 }, brightness: 3, ambient: 0.05, shadow: 5, occlusion: 2 },
      render: { mode: 1, size: 0.012, intensity: 0.014, trail: 0.4, colorMode: 4, ...pal('Mono') },
    },
  },
  {
    name: 'Lantern',
    group: 'Light',
    patch: {
      shape: { shape: 17, size: 1.4 },
      cursor: { tool: 1, strength: 4, hover: true },
      forces: { homeSpring: 5, drag: 2 },
      light: { mode: 2, brightness: 3, ambient: 0.03, shadow: 3, occlusion: 4 },
      render: { trail: 0.5, intensity: 0.1, colorMode: 4, ...pal('Ember') },
      camera: { autoRotate: 0.1 },
    },
  },
  {
    name: 'Silk',
    group: 'Light',
    patch: {
      shape: { shape: 8, size: 1.5 },
      cursor: { tool: 2, strength: 4, swirlPull: 0.4, hover: true },
      forces: { homeSpring: 5, drag: 2, noise: 1.4, noiseScale: 1.2, noiseSpeed: 0.3 },
      light: { mode: 1, brightness: 2.5, ambient: 0.06, shadow: 2, occlusion: 3 },
      render: { trail: 0.5, intensity: 0.08, colorMode: 4, ...pal('Orchid') },
    },
  },
];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Copies `src` into `target` in place. Nested objects stay the same objects, because the
 * panel holds references to them. Unknown keys and mismatched types are ignored, so an old
 * URL can't break the app.
 */
export function mergeInto(target: Record<string, unknown>, src: unknown): void {
  if (!isObject(src)) return;
  for (const [key, value] of Object.entries(src)) {
    if (!(key in target)) continue;
    const current = target[key];
    if (isObject(current)) mergeInto(current, value);
    else if (Array.isArray(current) && Array.isArray(value)) target[key] = structuredClone(value);
    else if (typeof current === typeof value) target[key] = value;
  }
}

/**
 * Whether two values are the same setting. The panel writes back what it shows: sliders snap
 * to their step in floating point (1.5 becomes 1.5000000000000002) and colours to 1/255.
 */
function same(key: string, a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    const tolerance = key === 'r' || key === 'g' || key === 'b' ? 0.5 / 255 + 1e-9 : 1e-9;
    return Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The values in `current` that differ from `base`, as a nested patch. */
export function diff(current: Record<string, unknown>, base: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(current)) {
    const b = base[key];
    if (isObject(value) && isObject(b)) {
      const d = diff(value, b);
      if (Object.keys(d).length) out[key] = d;
    } else if (!same(key, value, b)) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Resets params to defaults plus the preset, keeping the values that suit this machine and
 * the tour, which walks through presets and must survive the walk.
 */
export function applyPreset(params: Params, patch: ParamsPatch): void {
  const { tour, tourPresets } = params.camera;
  const keep = { count: params.sim.count, resolution: params.render.resolution };
  params.pins.list = [];
  mergeInto(params, makeDefaults());
  mergeInto(params, patch);
  sanitize(params);
  if (patch.sim?.count === undefined) params.sim.count = keep.count;
  params.render.resolution = keep.resolution;
  Object.assign(params.camera, { tour, tourPresets });
}

/** Index of the preset these params are exactly, or -1. Ignores what a preset leaves alone. */
export function matchPreset(params: Params): number {
  return PRESETS.findIndex(({ patch }) => {
    const p = makeDefaults();
    p.sim.count = params.sim.count;
    p.render.resolution = params.render.resolution;
    applyPreset(p, patch);
    p.sim.paused = params.sim.paused;
    p.camera.tour = params.camera.tour;
    p.camera.tourPresets = params.camera.tourPresets;
    return Object.keys(diff(params, p)).length === 0 && Object.keys(diff(p, params)).length === 0;
  });
}

const isView = (v: unknown): v is View =>
  Array.isArray(v) && v.length === 6 && v.every((x) => typeof x === 'number' && Number.isFinite(x));

/** A CSS gradient that stands for a preset's colours in the gallery. */
export function presetSwatch(patch: ParamsPatch): string {
  // Colour by direction ignores the palette: x, y and z map to red, green and blue.
  if (patch.render?.colorMode === 1) return 'conic-gradient(#f66, #fd6, #6e8, #6cf, #a7f, #f66)';
  const css = (colour: Partial<RGB> | undefined, i: number) => {
    const { r, g, b } = { ...PALETTES.Ember[i], ...colour };
    return `rgb(${[r, g, b].map((v) => Math.round(v * 255)).join(' ')})`;
  };
  const r = patch.render;
  return `linear-gradient(135deg, ${css(r?.colorA, 0)}, ${css(r?.colorB, 1)} 55%, ${css(r?.colorC, 2)})`;
}

/**
 * The settings that differ from the defaults, plus the camera view unless it is `defaultView`.
 * The view sits under a `view` key, which params doesn't have, so mergeInto skips it.
 */
export function toHash(params: Params, view?: View, defaultView?: View): string {
  const d = diff(params, makeDefaults());
  if (view && !(defaultView && view.every((x, i) => Math.abs(x - defaultView[i]) < 1e-3))) d.view = view;
  if (!Object.keys(d).length) return '';
  // Six significant digits drop the panel's float noise. UTF-8 first: btoa takes only Latin-1,
  // and the text shape can be any text. Older, ASCII-only links decode the same either way.
  const json = JSON.stringify(d, (_, v) => (typeof v === 'number' ? Number(v.toPrecision(6)) : v));
  const bytes = new TextEncoder().encode(json);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Whether a pin from a link or a file is one the app can use. */
const isPin = (v: unknown): v is Pin =>
  isObject(v) && [v.x, v.y, v.z].every(Number.isFinite) && Object.values(TOOLS).includes(v.tool as number);

/**
 * Brings settings from a link or a file into the range the app can run. mergeInto checks types
 * only, and a bad pin would stop the frame loop while a huge number of substeps hangs the GPU
 * (particles.ts caps those).
 */
export function sanitize(params: Params): void {
  params.pins.list = params.pins.list.filter(isPin).slice(0, MAX_PINS);
  if (!Object.values(DETAILS).includes(params.swarm.detail)) params.swarm.detail = DETAILS['Normal (96³)'];
}

/** Reads a hash into params, and returns the camera view it carries, if any. */
export function fromHash(params: Params, hash: string): View | undefined {
  const s = hash.replace(/^#/, '');
  if (!s) return undefined;
  try {
    const bytes = Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const data = JSON.parse(new TextDecoder().decode(bytes));
    mergeInto(params, data);
    sanitize(params);
    return viewOf(data);
  } catch {
    console.warn('Ignoring an unreadable URL hash');
    return undefined;
  }
}

/** The camera view saved alongside settings (in a hash or a JSON file), if there is a valid one. */
export function viewOf(data: unknown): View | undefined {
  const view = (data as { view?: unknown } | null)?.view;
  return isView(view) ? view : undefined;
}
