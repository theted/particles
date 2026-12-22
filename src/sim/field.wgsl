// How the swarm sees itself. Particles never read each other: they are added up on a grid, the
// grid is turned into smooth fields, and each particle reads those back at its own position.
// That is what gravity between particles, pressure, flocking, shadows and occlusion run on,
// and its cost hardly depends on the particle count. Prepended with random.wgsl.
//
//   deposit   particles -> cells (count and momentum, fixed point)
//   gather    cells -> raw texture, and clears the cells
//   soften    raw -> smooth (momentum xyz, density w)
//   halve     smooth -> density pyramid                      \
//   direct    exact potential on the coarsest level           | gravity only
//   prolong   potential one level finer, by interpolation     |
//   relax     Gauss-Seidel sweeps that settle the fine detail /
//   force     potential and density -> acceleration texture
//   shade     density -> how much light arrives, and how much of it reaches the eye

override VELOCITY: bool = true; // deposit momentum too (only flocking reads it)

struct Field {
  extent: f32,    // half the side of the grid's cube, which is centred on the origin
  mass: f32,      // mass one deposited particle stands for: the whole swarm weighs 1
  gravity: f32,
  pressure: f32,
  maxAccel: f32,
  shadow: f32,    // optical depth per unit of density and length, toward the light
  occlusion: f32, // the same, toward the eye
  pad: f32,
  light: vec4f,   // w = 0: unit direction to the sun. w = 1: position of a lamp
  eye: vec4f,
  n: u32,         // cells per side
  count: u32,
  stride: u32,    // every stride-th particle is deposited
  shadeN: u32,    // cells per side of the shade texture
}

// One level of the density and potential pyramids. Level 0 is the full grid.
struct Level {
  n: u32,
  at: u32,        // where this level starts in `phi` and `rho`
  fromN: u32,     // the level this one is made from: the next finer for halve, coarser for prolong
  fromAt: u32,
  parity: u32,    // which half of the checkerboard relax updates
}

@group(0) @binding(0) var<uniform> F: Field;
@group(0) @binding(1) var<storage, read> pos: array<vec4f>;
@group(0) @binding(2) var<storage, read> vel: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> cells: array<atomic<i32>>; // x, y, z momentum, count
@group(0) @binding(4) var<storage, read_write> phi: array<f32>;
@group(0) @binding(5) var<storage, read_write> rho: array<f32>;
@group(0) @binding(6) var rawOut: texture_storage_3d<rgba16float, write>;
@group(0) @binding(7) var rawIn: texture_3d<f32>;
@group(0) @binding(8) var smoothOut: texture_storage_3d<rgba16float, write>;
@group(0) @binding(9) var smoothIn: texture_3d<f32>;
@group(0) @binding(10) var accelOut: texture_storage_3d<rgba16float, write>;
@group(0) @binding(11) var shadeOut: texture_storage_3d<rgba16float, write>;
@group(0) @binding(12) var samp: sampler;
@group(1) @binding(0) var<uniform> L: Level;

// Momentum in 1/16ths: a million particles at speed 100 in one cell still fit in an i32.
const FIXED = 16.0;
const FOUR_PI = 12.566370614;

fn index(c: vec3u, n: u32) -> u32 { return c.x + n * (c.y + n * c.z); }

@compute @workgroup_size(256)
fn deposit(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
  let i = (gid.x + gid.y * nwg.x * 256u) * F.stride;
  if (i >= F.count) { return; }
  // Sharing a particle between the 8 cells around it (trilinear weights) takes 8 atomic adds a
  // value. Rounding to one of the 8 at random, with those weights as the odds, takes one and is
  // right on average. The dice depend on the particle alone, so a resting swarm doesn't flicker.
  rng = pcg(i);
  let g = (pos[i].xyz / F.extent * 0.5 + 0.5) * f32(F.n) - 0.5;
  let c = vec3i(floor(g + vec3f(rand(), rand(), rand())));
  if (any(c < vec3i(0)) || any(c >= vec3i(i32(F.n)))) { return; }
  let k = 4u * index(vec3u(c), F.n);
  atomicAdd(&cells[k + 3u], 1);
  if (VELOCITY) {
    let m = vec3i(floor(vel[i].xyz * FIXED + rand()));
    atomicAdd(&cells[k], m.x);
    atomicAdd(&cells[k + 1u], m.y);
    atomicAdd(&cells[k + 2u], m.z);
  }
}

@compute @workgroup_size(8, 8, 4)
fn gather(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(F.n))) { return; }
  let k = 4u * index(id, F.n);
  let h = 2.0 * F.extent / f32(F.n);
  let perCell = F.mass / (h * h * h);
  var m = vec3f(0.0);
  if (VELOCITY) {
    m = vec3f(
      f32(atomicExchange(&cells[k], 0)),
      f32(atomicExchange(&cells[k + 1u], 0)),
      f32(atomicExchange(&cells[k + 2u], 0))) / FIXED;
  }
  let count = f32(atomicExchange(&cells[k + 3u], 0));
  textureStore(rawOut, id, vec4f(m, count) * perCell);
}

// A 1-2-1 tent along each axis: 8 bilinear taps, half a cell off centre.
@compute @workgroup_size(8, 8, 4)
fn soften(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(F.n))) { return; }
  let n = f32(F.n);
  let c = (vec3f(id) + 0.5) / n;
  let d = 0.5 / n;
  var s = vec4f(0.0);
  for (var k = 0u; k < 8u; k++) {
    let o = vec3f(vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u)) * 2.0 - 1.0;
    s += textureSampleLevel(rawIn, samp, c + o * d, 0.0);
  }
  textureStore(smoothOut, id, s * 0.125);
}

// ── Gravity ────────────────────────────────────────────────────────────────────
// Solves ∇²φ = 4πρ with open space around the grid. The coarsest level is small enough to add
// up every pair of cells, which gets the long range exactly right, edges included. Each finer
// level starts from the interpolated coarse answer and only has its short-range detail to settle.

@compute @workgroup_size(8, 8, 4)
fn halve0(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(L.n))) { return; }
  rho[L.at + index(id, L.n)] = textureLoad(smoothIn, id, 0).w;
}

@compute @workgroup_size(8, 8, 4)
fn halve(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(L.n))) { return; }
  var s = 0.0;
  for (var k = 0u; k < 8u; k++) {
    s += rho[L.fromAt + index(id * 2u + vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u), L.fromN)];
  }
  rho[L.at + index(id, L.n)] = s * 0.125;
}

@compute @workgroup_size(8, 8, 4)
fn direct(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(L.n))) { return; }
  let h = 2.0 * F.extent / f32(L.n);
  var sum = 0.0;
  for (var z = 0u; z < L.n; z++) {
    for (var y = 0u; y < L.n; y++) {
      for (var x = 0u; x < L.n; x++) {
        let c = vec3u(x, y, z);
        let d = vec3f(c) - vec3f(id);
        let r2 = dot(d, d);
        // 2.38 is the integral of 1/r over a unit cube seen from its own centre.
        sum += rho[L.at + index(c, L.n)] * select(2.3800774, inverseSqrt(max(r2, 1.0)), r2 > 0.5);
      }
    }
  }
  phi[L.at + index(id, L.n)] = -sum * h * h;
}

@compute @workgroup_size(8, 8, 4)
fn prolong(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(L.n))) { return; }
  let g = (vec3f(id) + 0.5) * 0.5 - 0.5;
  // The fine cells at the rim lie outside the outermost coarse centres: t runs past 0 and 1
  // there, which extrapolates.
  let base = clamp(floor(g), vec3f(0.0), vec3f(f32(L.fromN) - 2.0));
  let t = g - base;
  let b = vec3u(base);
  var s = 0.0;
  for (var k = 0u; k < 8u; k++) {
    let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
    let w = select(1.0 - t, t, o == vec3u(1u));
    s += phi[L.fromAt + index(b + o, L.fromN)] * w.x * w.y * w.z;
  }
  // Every fine centre sits a quarter of the way between coarse ones, where linear interpolation
  // overshoots a curved function by 3/32 of its second derivative times the coarse cell squared,
  // along each axis. The three add up to the Laplacian, which is known: 4πρ. Left in, this error
  // spreads as the grid relaxes and weakens gravity by about 6%.
  let h = 2.0 * F.extent / f32(L.n);
  let i = L.at + index(id, L.n);
  phi[i] = s - 0.375 * h * h * FOUR_PI * rho[i];
}

// One half sweep of red-black Gauss-Seidel: cells of one colour read only the other colour, so
// updating in place is safe. The rim keeps its interpolated values as the boundary condition.
@compute @workgroup_size(8, 8, 4)
fn relax(@builtin(global_invocation_id) id: vec3u) {
  let c = vec3u(id.x * 2u + ((id.y + id.z + L.parity) & 1u), id.y, id.z);
  if (any(c == vec3u(0u)) || any(c >= vec3u(L.n - 1u))) { return; }
  let h = 2.0 * F.extent / f32(L.n);
  let i = L.at + index(c, L.n);
  let dy = L.n;
  let dz = L.n * L.n;
  let around = phi[i - 1u] + phi[i + 1u] + phi[i - dy] + phi[i + dy] + phi[i - dz] + phi[i + dz];
  phi[i] = (around - FOUR_PI * h * h * rho[i]) / 6.0;
}

// ── Forces ─────────────────────────────────────────────────────────────────────

fn potential(c: vec3i) -> f32 {
  return phi[index(vec3u(clamp(c, vec3i(0), vec3i(i32(F.n) - 1))), F.n)];
}
fn density(c: vec3i) -> f32 {
  return textureLoad(smoothIn, clamp(c, vec3i(0), vec3i(i32(F.n) - 1)), 0).w;
}

// Below RARE the pressure fades out, so lone particles aren't kicked about by their own noise.
// Above STIFF it stiffens, which stops a collapse before everything lands in a few pixels.
const RARE = 0.05;
const STIFF = 20.0;

@compute @workgroup_size(8, 8, 4)
fn force(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(F.n))) { return; }
  let c = vec3i(id);
  let x = vec3i(1, 0, 0);
  let y = vec3i(0, 1, 0);
  let z = vec3i(0, 0, 1);
  let h = 2.0 * F.extent / f32(F.n);
  // At the rim a clamped neighbour makes the difference one-sided, over one cell.
  let top = i32(F.n) - 1;
  let span = select(vec3f(2.0), vec3f(1.0), (c == vec3i(0)) | (c == vec3i(top))) * h;
  var a = vec3f(0.0);
  if (F.gravity != 0.0) {
    let g = vec3f(potential(c + x) - potential(c - x), potential(c + y) - potential(c - y), potential(c + z) - potential(c - z));
    a -= F.gravity * g / span;
  }
  if (F.pressure != 0.0) {
    let g = vec3f(density(c + x) - density(c - x), density(c + y) - density(c - y), density(c + z) - density(c - z));
    a -= F.pressure * g / span * (1.0 / (density(c) + RARE) + 1.0 / STIFF);
  }
  let len = length(a);
  if (len > F.maxAccel) { a *= F.maxAccel / len; }
  textureStore(accelOut, id, vec4f(a, 0.0));
}

// ── Light ──────────────────────────────────────────────────────────────────────

const MARCH = 24;

// Beer-Lambert: the share of light that survives from p to `reach` along dir.
fn transmittance(p: vec3f, dir: vec3f, reach: f32, sigma: f32) -> f32 {
  // Stop where the ray leaves the grid.
  let wall = (sign(dir) * F.extent - p) / select(dir, vec3f(1e-6), abs(dir) < vec3f(1e-6));
  let far = min(reach, max(min(min(abs(wall.x), abs(wall.y)), abs(wall.z)), 0.0));
  let ds = far / f32(MARCH);
  var sum = 0.0;
  for (var k = 0; k < MARCH; k++) {
    let q = p + dir * (ds * (f32(k) + 0.5));
    sum += textureSampleLevel(smoothIn, samp, q / F.extent * 0.5 + 0.5, 0.0).w;
  }
  return exp(-sum * ds * sigma);
}

@compute @workgroup_size(4, 4, 4)
fn shade(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= vec3u(F.shadeN))) { return; }
  let p = ((vec3f(id) + 0.5) / f32(F.shadeN) * 2.0 - 1.0) * F.extent;
  var arrives = 1.0;
  if (F.shadow > 0.0) {
    if (F.light.w > 0.5) {
      let d = F.light.xyz - p;
      let r = max(length(d), 1e-4);
      arrives = transmittance(p, d / r, r, F.shadow);
    } else {
      arrives = transmittance(p, F.light.xyz, 1e9, F.shadow);
    }
  }
  var seen = 1.0;
  if (F.occlusion > 0.0) {
    let d = F.eye.xyz - p;
    let r = max(length(d), 1e-4);
    seen = transmittance(p, d / r, r, F.occlusion);
  }
  textureStore(shadeOut, id, vec4f(arrives, seen, 0.0, 0.0));
}
