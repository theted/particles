// Places every particle on a seed shape. The shape is also written to `home`, which the
// home spring pulls toward. With homeOnly set, only `home` changes: that is a morph.
// Prepended with random.wgsl.

struct Seed {
  shape: u32,
  count: u32,
  seed: u32,
  homeOnly: u32,
  size: f32,
  spin: f32,
  sampleCount: u32, // points in `samples` (text and image shapes)
  samplePixel: f32, // one source pixel, in sample units: the jitter that fills it
}

@group(0) @binding(0) var<uniform> P: Seed;
@group(0) @binding(1) var<storage, read_write> pos: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> vel: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> home: array<vec4f>;
// xyz position (width about 2), w a packed sRGB colour as bits (see sample.ts).
@group(0) @binding(4) var<storage, read> samples: array<vec4f>;

const SHAPE_TEXT = 19u;
const SHAPE_IMAGE = 20u;

fn galaxy(s: f32) -> vec3f {
  if (rand() < 0.15) {
    return vec3f(gauss(), gauss() * 0.6, gauss()) * s * 0.12;
  }
  let arms = 3.0;
  let t = pow(rand(), 1.3);
  let r = s * (0.06 + 0.94 * t);
  let arm = floor(rand() * arms);
  let a = arm * TAU / arms + t * 3.5 + gauss() * 0.45 / (1.0 + 3.0 * t);
  let y = gauss() * s * (0.015 + 0.05 * (1.0 - t));
  return vec3f(cos(a) * r, y, sin(a) * r) + vec3f(gauss(), 0.0, gauss()) * s * 0.02;
}

// For a shape that starts in motion: its velocity, in place of the plain spin, and in w which
// half of the palette the particle takes (1 or 2; 0: the shape doesn't move).
var<private> launch: vec4f;

// Two disc galaxies, half the swarm's mass each, tilted against each other and falling into a
// near miss. The speeds balance a self-gravity of 1 (they scale with the square root of it):
// inside a disc, the circular speed sqrt(M(r) / r) for the mass M(r) within r.
fn twoGalaxies(s: f32) -> vec3f {
  let side = select(-1.0, 1.0, rand() < 0.5);
  let radius = 0.7 * s;
  let bulge = rand() < 0.15;
  let t = pow(rand(), 1.3);
  let r = radius * (0.05 + 0.95 * t);
  let a = rand() * TAU;
  var p = vec3f(cos(a) * r, gauss() * radius * 0.02, sin(a) * r);
  if (bulge) { p = vec3f(gauss(), gauss() * 0.7, gauss()) * radius * 0.1; }
  let rho = max(length(p.xz), 1e-4);
  let within = 0.5 * (0.15 * (1.0 - exp(-rho * rho / (0.02 * radius * radius))) + 0.85 * pow(clamp((rho / radius - 0.05) / 0.95, 0.0, 1.0), 0.769));
  var v = vec3f(p.z, 0.0, -p.x) / rho * sqrt(within / sqrt(rho * rho + 0.01));
  // A little random motion, or the disc is so cold that it rings.
  v += vec3f(gauss(), gauss() * 0.5, gauss()) * 0.06;
  // Tilt each disc about its own axis in the plane.
  let tilt = select(-0.95, 0.45, side > 0.0);
  let c = cos(tilt);
  let sn = sin(tilt);
  p = vec3f(p.x, c * p.y - sn * p.z, sn * p.y + c * p.z);
  v = vec3f(v.x, c * v.y - sn * v.z, sn * v.y + c * v.z);
  // Falling together at about half the escape speed, off centre, so they swing past each other,
  // fall back and merge.
  launch = vec4f(v + side * vec3f(-0.16, 0.0, 0.17) / sqrt(s), select(1.0, 2.0, side > 0.0));
  return p + side * vec3f(1.15, 0.0, 0.1) * s;
}

fn torus(s: f32) -> vec3f {
  let major = s * 0.7;
  let minor = s * 0.25 * sqrt(rand());
  let u = rand() * TAU;
  let v = rand() * TAU;
  let ring = major + minor * cos(v);
  return vec3f(ring * cos(u), minor * sin(v), ring * sin(u));
}

// Seven flat bands of differing width with gaps between them.
fn rings(s: f32) -> vec3f {
  let band = floor(rand() * 7.0);
  let width = 0.3 + 0.6 * fract(band * 0.618 + 0.3);
  let r = s * (0.35 + 0.65 * (band + rand() * width) / 7.0);
  let a = rand() * TAU;
  return vec3f(cos(a) * r, gauss() * s * 0.004, sin(a) * r);
}

// Two strands winding around the y axis, joined by rungs.
fn helix(s: f32) -> vec3f {
  let strand = floor(rand() * 2.0);
  var t = rand();
  var reach = 1.0;
  if (rand() < 0.3) {
    t = (floor(t * 30.0) + 0.5) / 30.0;
    reach = rand() * 2.0 - 1.0;
  }
  let a = t * 2.5 * TAU + strand * TAU * 0.5;
  let r = s * 0.4 * reach;
  return vec3f(cos(a) * r, (t * 2.0 - 1.0) * s, sin(a) * r) + vec3f(gauss(), gauss(), gauss()) * s * 0.012;
}

fn trefoil(s: f32) -> vec3f {
  let t = rand() * TAU;
  let c = vec3f(sin(t) + 2.0 * sin(2.0 * t), cos(t) - 2.0 * cos(2.0 * t), -sin(3.0 * t));
  return c * s / 3.0 + randDir() * s * 0.07 * sqrt(rand());
}

// A cubic lattice of 9 x 9 x 9 nodes.
fn lattice(s: f32) -> vec3f {
  let cell = floor(vec3f(rand(), rand(), rand()) * 9.0);
  return ((cell + 0.5) / 9.0 * 2.0 - 1.0) * s + vec3f(gauss(), gauss(), gauss()) * s * 0.006;
}

// The chaos game: repeatedly jump halfway to a random corner of a tetrahedron. Wherever it
// starts, the point lands on the Sierpinski tetrahedron within float precision.
fn sierpinski(s: f32) -> vec3f {
  let k = 0.9428090; // sqrt(8) / 3: the corners sit on the unit sphere
  let corners = array<vec3f, 4>(
    vec3f(0.0, 1.0, 0.0),
    vec3f(k, -1.0 / 3.0, 0.0),
    vec3f(-0.5 * k, -1.0 / 3.0, 0.8660254 * k),
    vec3f(-0.5 * k, -1.0 / 3.0, -0.8660254 * k));
  var p = randDir();
  for (var i = 0; i < 24; i++) {
    p = (p + corners[min(u32(rand() * 4.0), 3u)]) * 0.5;
  }
  return p * s * 1.2;
}

// Levels of the Menger sponge drawn: 3^MENGER_LEVELS cells per side.
const MENGER_LEVELS = 2;
const MENGER_SIDE = 9;

// A cell of the sponge is solid unless, at some level, two or more of its base-3 digits are 1
// (the centre and face-centre holes).
fn mengerSolid(c: vec3i) -> bool {
  if (any(c < vec3i(0)) || any(c >= vec3i(MENGER_SIDE))) { return false; }
  var d = c;
  for (var level = 0; level < MENGER_LEVELS; level++) {
    let ones = select(vec3i(0), vec3i(1), d % 3 == vec3i(1));
    if (ones.x + ones.y + ones.z >= 2) { return false; }
    d /= 3;
  }
  return true;
}

// Particles add up their light, so a filled sponge reads as a fuzzy cube. This draws the
// creases of its surface instead: the edges where the surface bends, around every hole and
// along every tunnel. Edges inside a flat stretch of surface are left out.
fn menger(s: f32) -> vec3f {
  let dirs = array<vec3i, 6>(vec3i(1, 0, 0), vec3i(-1, 0, 0), vec3i(0, 1, 0), vec3i(0, -1, 0), vec3i(0, 0, 1), vec3i(0, 0, -1));
  var cell = vec3i(0);
  var dir = dirs[0];
  var k = 0u;
  var side = 1;
  for (var tries = 0; tries < 32; tries++) {
    // A random solid cell: one of the 20 kept sub-cubes at each level.
    cell = vec3i(0);
    for (var level = 0; level < MENGER_LEVELS; level++) {
      var o = vec3i(0);
      for (var t = 0; t < 8; t++) {
        o = vec3i(floor(vec3f(rand(), rand(), rand()) * 3.0));
        let ones = select(vec3i(0), vec3i(1), o == vec3i(1));
        if (ones.x + ones.y + ones.z <= 1) { break; }
      }
      cell = cell * 3 + o;
    }
    // One of its faces that is on the surface...
    dir = dirs[min(u32(rand() * 6.0), 5u)];
    if (mengerSolid(cell + dir)) { continue; }
    // ...and one of that face's four edges, kept if the surface doesn't run on flat past it.
    let axis = u32(dot(abs(vec3f(dir)), vec3f(0.0, 1.0, 2.0)));
    k = (axis + 1u + min(u32(rand() * 2.0), 1u)) % 3u;
    side = select(-1, 1, rand() < 0.5);
    var e = vec3i(0);
    e[k] = side;
    let flat = mengerSolid(cell + e) && !mengerSolid(cell + e + dir);
    if (!flat) { break; }
  }
  let d = vec3f(dir);
  var across = (vec3f(rand(), rand(), rand()) - 0.5) * (1.0 - abs(d));
  across[k] = f32(side) * 0.5;
  let p = vec3f(cell) + 0.5 + d * 0.5 + across;
  return (p / (f32(MENGER_SIDE) * 0.5) - 1.0) * s * 0.85 + randDir() * s * 0.002;
}

// Barnsley's fern with depth: each map also turns its copy about the stem, so the fronds
// spiral instead of lying in one plane.
fn rotY(p: vec3f, a: f32) -> vec3f {
  let c = cos(a);
  let sn = sin(a);
  return vec3f(c * p.x + sn * p.z, p.y, -sn * p.x + c * p.z);
}

fn fern(s: f32) -> vec3f {
  var p = vec3f(0.0);
  for (var i = 0; i < 32; i++) {
    let r = rand();
    if (r < 0.01) {
      p = vec3f(0.0, 0.16 * p.y, 0.0);
    } else if (r < 0.86) {
      p = rotY(vec3f(0.85 * p.x + 0.04 * p.y, -0.04 * p.x + 0.85 * p.y + 1.6, 0.85 * p.z), 0.22);
    } else if (r < 0.93) {
      p = rotY(vec3f(0.2 * p.x - 0.26 * p.y, 0.23 * p.x + 0.22 * p.y + 1.6, 0.22 * p.z), 0.6);
    } else {
      p = rotY(vec3f(-0.15 * p.x + 0.28 * p.y, 0.26 * p.x + 0.24 * p.y + 0.44, 0.24 * p.z), -0.6);
    }
  }
  return (p - vec3f(0.0, 5.0, 0.0)) * s * 0.2;
}

// Fibres of the Hopf map S³ → S²: over each point of the 2-sphere lies a great circle of
// the 3-sphere. Stereographic projection turns those into linked circles in space, which
// fill nested tori. Base points sit on four latitudes, 20 per latitude, so each circle
// stays distinct. Outer latitudes get more particles, as their circles are longer.
fn hopf(s: f32) -> vec3f {
  let u = rand();
  let lat = select(select(select(0.0, 1.0, u > 0.12), 2.0, u > 0.3), 3.0, u > 0.58);
  let eta = 0.5 + lat * 0.36; // polar angle on S²; well below pi, so no circle passes the pole
  let phi = (floor(rand() * 20.0) + 0.5 * lat) * TAU / 20.0;
  let psi = rand() * TAU;
  let c = cos(eta * 0.5);
  let sn = sin(eta * 0.5);
  let x = vec4f(c * cos(psi + phi), c * sin(psi + phi), sn * cos(psi), sn * sin(psi));
  // Projecting from the pole (0, 0, 0, 1). x3 is the axis of symmetry: make it y.
  let p = x.xzy / (1.0 - x.w);
  return p * s * 0.5 + randDir() * s * 0.003;
}

fn mobius(s: f32) -> vec3f {
  let u = rand() * TAU;
  let v = (rand() * 2.0 - 1.0) * 0.38;
  let ring = 1.0 + v * cos(u * 0.5);
  return vec3f(ring * cos(u), v * sin(u * 0.5), ring * sin(u)) * s + randDir() * s * 0.006;
}

// The classic "bottle" immersion of the Klein bottle, for 0 <= u < pi, 0 <= v < 2pi.
fn kleinPoint(u: f32, v: f32) -> vec3f {
  let cu = cos(u);
  let su = sin(u);
  let cv = cos(v);
  let sv = sin(v);
  let c2 = cu * cu;
  let c3 = c2 * cu;
  let c4 = c2 * c2;
  let c5 = c4 * cu;
  let c6 = c4 * c2;
  let c7 = c6 * cu;
  let x = -(2.0 / 15.0) * cu * (3.0 * cv - 30.0 * su + 90.0 * c4 * su - 60.0 * c6 * su + 5.0 * cu * cv * su);
  let y = -(1.0 / 15.0) * su * (3.0 * cv - 3.0 * c2 * cv - 48.0 * c4 * cv + 48.0 * c6 * cv - 60.0 * su
    + 5.0 * cu * cv * su - 5.0 * c3 * cv * su - 80.0 * c5 * cv * su + 80.0 * c7 * cv * su);
  let z = (2.0 / 15.0) * (3.0 + 5.0 * cu * su) * sv;
  return vec3f(x, y, z);
}

// Uniform (u, v) crowds the neck. Rejection by the area element |dP/du x dP/dv| evens it
// out: its maximum is about 4.15 (measured), and six tries accept nearly all particles.
fn klein(s: f32) -> vec3f {
  var p = vec3f(0.0);
  let h = 1e-3;
  for (var tries = 0; tries < 6; tries++) {
    let u = rand() * 3.14159265;
    let v = rand() * TAU;
    p = kleinPoint(u, v);
    let du = (kleinPoint(u + h, v) - p) / h;
    let dv = (kleinPoint(u, v + h) - p) / h;
    if (rand() * 4.15 < length(cross(du, dv))) { break; }
  }
  // Centre it (it spans y 0 to 4.2) and stand it upright.
  return (vec3f(p.x - 0.15, 2.1 - p.y, p.z) / 2.1) * s + randDir() * s * 0.004;
}

// 800 dots spread evenly over a sphere by the golden angle (a Fibonacci lattice).
fn dottedSphere(s: f32) -> vec3f {
  let n = 800.0;
  let k = floor(rand() * n);
  let z = 1.0 - 2.0 * (k + 0.5) / n;
  let r = sqrt(max(0.0, 1.0 - z * z));
  let a = k * 2.3999632;
  let c = vec3f(r * cos(a), z, r * sin(a));
  return (c + vec3f(gauss(), gauss(), gauss()) * 0.012) * s;
}

// A point on an implicit surface f = 0: start at random in the ball and take Newton steps
// along the gradient, p -= f grad / |grad|^2.
fn gyroidF(q: vec3f) -> vec4f {
  let sx = sin(q.x); let cx = cos(q.x);
  let sy = sin(q.y); let cy = cos(q.y);
  let sz = sin(q.z); let cz = cos(q.z);
  let f = sx * cy + sy * cz + sz * cx;
  return vec4f(cx * cy - sz * sx, cy * cz - sx * sy, cz * cx - sy * sz, f);
}

fn schwarzF(q: vec3f) -> vec4f {
  return vec4f(-sin(q), cos(q.x) + cos(q.y) + cos(q.z));
}

fn implicit(s: f32, schwarz: bool) -> vec3f {
  let scale = 7.0;
  var q = randDir() * pow(rand(), 1.0 / 3.0) * scale;
  for (var i = 0; i < 5; i++) {
    var g: vec4f;
    if (schwarz) { g = schwarzF(q); } else { g = gyroidF(q); }
    q -= g.w * g.xyz / max(dot(g.xyz, g.xyz), 0.05);
  }
  return q / scale * s + randDir() * s * 0.004;
}

// A point from the text or image the CPU sampled, jittered across its source pixel.
fn sampled(s: f32) -> vec4f {
  let k = min(u32(rand() * f32(P.sampleCount)), P.sampleCount - 1u);
  let q = samples[k];
  let jitter = vec3f(rand() - 0.5, rand() - 0.5, gauss() * 0.15) * P.samplePixel;
  return vec4f((q.xyz + jitter) * s, q.w);
}

fn shapePoint(shape: u32, s: f32) -> vec3f {
  var p: vec3f;
  switch shape {
    case 0u: { p = randDir() * s * pow(rand(), 1.0 / 3.0); }
    case 1u: { p = randDir() * s * (1.0 + 0.004 * gauss()); }
    case 2u: { p = (vec3f(rand(), rand(), rand()) * 2.0 - 1.0) * s; }
    case 3u: { p = galaxy(s); }
    case 4u: { p = torus(s); }
    case 6u: { p = rings(s); }
    case 7u: { p = helix(s); }
    case 8u: { p = trefoil(s); }
    case 9u: { p = lattice(s); }
    case 10u: { p = sierpinski(s); }
    case 11u: { p = menger(s); }
    case 12u: { p = fern(s); }
    case 13u: { p = hopf(s); }
    case 14u: { p = mobius(s); }
    case 15u: { p = klein(s); }
    case 16u: { p = dottedSphere(s); }
    case 17u: { p = implicit(s, false); }
    case 18u: { p = implicit(s, true); }
    case 21u: { p = twoGalaxies(s); }
    default: { p = vec3f(gauss(), gauss(), gauss()) * s * 0.5; }
  }
  return p;
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
  let i = gid.x + gid.y * nwg.x * 256u;
  if (i >= P.count) { return; }
  rng = pcg(i ^ pcg(P.seed));
  var h = vec4f(0.0);
  if ((P.shape == SHAPE_TEXT || P.shape == SHAPE_IMAGE) && P.sampleCount > 0u) {
    h = sampled(P.size);
  } else {
    h = vec4f(shapePoint(P.shape, P.size), 0.0);
  }
  home[i] = h;
  if (P.homeOnly == 1u) { return; }

  // Spin: a constant tangential speed around the y axis. In a 1/r field that is a stable orbit.
  let p = h.xyz;
  let tangent = cross(vec3f(0.0, 1.0, 0.0), p);
  let axial = length(tangent);
  var v = tangent / max(axial, 1e-6) * P.spin * smoothstep(0.0, 0.05 * P.size, axial);
  var tag = rand();
  if (launch.w > 0.0) {
    v = launch.xyz * P.spin;
    tag = (tag + launch.w - 1.0) * 0.5;
  }
  pos[i] = vec4f(p, tag);
  // w: the particle's age as a fraction of its lifetime. It starts at 0, and step.wgsl staggers
  // it once lifetimes are on: the GPU compresses memory, and zeros move faster than noise.
  vel[i] = vec4f(v, 0.0);
}
