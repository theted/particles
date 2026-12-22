// One frame of simulation. Particles never read each other, so every invocation runs all
// substeps on its own particle in registers: one read and one write per particle per frame.
// Prepended with random.wgsl and noise.wgsl.

// Feature switches, set per pipeline. The pass is memory-bound, so it runs as fast as the
// number of particles in flight allows, and every register the optional code holds lowers
// that. particles.ts compiles a pipeline for each combination in use, so what is off is gone.
override FLOW: bool = true;      // a flow field carries the particles
override MAGNETIC: bool = true;  // the Lorentz force
override OBSTACLES: bool = true; // collider shapes and shields
override RESPAWN: bool = true;   // lifetimes, event horizons and respawn bounds
override SWARM: bool = true;     // particles pull, push and follow each other, and cruise

struct Sim {
  cursor: vec4f,       // xyz position, w > 0 while the cursor tool is on
  cursorAxis: vec4f,   // xyz swirl axis (camera forward)
  cursorForce: vec4f,  // radial strength (+ attracts), swirl strength, shield radius (0: not a shield)
  cursorVel: vec4f,    // xyz cursor velocity: a shield shoves particles along with it
  attractor: vec4f,    // softening², falloff exponent (shared by cursor and pins), flow field, field speed
  gravity: vec4f,      // xyz constant acceleration, w drag
  noise: vec4f,        // amplitude, frequency, time offset, home spring
  bounds: vec4f,       // mode, half size, restitution, max speed
  collider: vec4f,     // shape, size, friction
  magnet: vec4f,       // xyz field axis times strength, w mode
  emit: vec4f,         // age rate (1 / lifetime; 0: particles don't age), source, speed, spread
  emitDir: vec4f,      // xyz emit direction, w how much to emit outward instead
  extra: vec4f,        // charge mode, frame number, event horizon radius, seed spin
  step: vec4f,         // dt per substep, substeps, particle count, pin count
  swarm: vec4f,        // forces on (0 or 1), alignment rate, cruise speed, half size of the field grid
  pins: array<vec4f, 32>, // pairs: (position xyz, shield radius), (radial strength, swirl strength, -, -)
}

@group(0) @binding(0) var<uniform> S: Sim;
@group(0) @binding(1) var<storage, read_write> pos: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> vel: array<vec4f>;
@group(0) @binding(3) var<storage, read> home: array<vec4f>;
// The swarm summed up on a grid, from field.wgsl.
@group(0) @binding(4) var fieldAccel: texture_3d<f32>;
@group(0) @binding(5) var fieldFlowing: texture_3d<f32>; // momentum xyz, density w
@group(0) @binding(6) var fieldSampler: sampler;

const BOUNDS_WRAP = 1u;
const BOUNDS_BOX = 2u;
const BOUNDS_SPHERE = 3u;
const BOUNDS_RESPAWN = 4u;

// Pull toward c with magnitude 1/r^k (softened), plus a swirl around `axis` through c.
fn pull(p: vec3f, c: vec3f, axis: vec3f, radial: f32, swirl: f32) -> vec3f {
  let d = c - p;
  let inv = inverseSqrt(dot(d, d) + S.attractor.x);
  let s = inv * pow(inv, S.attractor.y);
  return (d * radial + cross(axis, d) * swirl) * s;
}

// World (y up) to a system whose z is up, and back. A rotation, so handedness is kept.
fn zUp(p: vec3f) -> vec3f { return vec3f(p.x, -p.z, p.y); }
fn yUp(d: vec3f) -> vec3f { return vec3f(d.x, d.z, -d.y); }

// Velocity of a flow field at p. The strange attractors are each scaled to a radius of about
// 1.5 and paced to about one unit a second: q = p * scale + centre, w = f(q) * pace / scale.
// Particles are carried by the flow rather than accelerated toward it: with inertia they
// would overshoot and leave the attractor.
fn fieldFlow(p: vec3f) -> vec3f {
  var w = vec3f(0.0);
  switch u32(S.attractor.z) {
    case 1u: { // Lorenz, its z axis up, turned 0.6 rad so the default camera faces the butterfly
      let q = vec3f(0.825 * p.x - 0.565 * p.z, 0.565 * p.x + 0.825 * p.z, p.y) * 16.0 + vec3f(0.0, 0.0, 26.0);
      let d = vec3f(10.0 * (q.y - q.x), q.x * (28.0 - q.z) - q.y, q.x * q.y - 2.6666667 * q.z);
      w = vec3f(0.825 * d.x + 0.565 * d.y, d.z, 0.825 * d.y - 0.565 * d.x) * (0.15 / 16.0);
    }
    case 2u: { // Thomas: scale and pace are both 3 and cancel
      let q = p * 3.0;
      w = sin(q.yzx) - 0.208186 * q;
    }
    case 3u: { // Halvorsen
      let q = p * 6.5 - vec3f(3.5);
      let d = -1.4 * q - 4.0 * (q.yzx + q.zxy) - q.yzx * q.yzx;
      w = d * (0.3 / 6.5);
    }
    case 4u: { // Dadras
      let q = p * 5.5;
      let d = vec3f(q.y - 3.0 * q.x + 2.7 * q.y * q.z, 1.7 * q.y - q.x * q.z + q.z, 2.0 * q.x * q.y - 9.0 * q.z);
      w = d * (0.8 / 5.5);
    }
    case 5u: { // Aizawa: a sphere pierced by a tube along its axis
      let q = zUp(p) + vec3f(0.0, 0.04, 0.74);
      let r2 = q.x * q.x + q.y * q.y;
      let d = vec3f(
        (q.z - 0.7) * q.x - 3.5 * q.y,
        3.5 * q.x + (q.z - 0.7) * q.y,
        0.6 + 0.95 * q.z - q.z * q.z * q.z / 3.0 - r2 * (1.0 + 0.25 * q.z) + 0.1 * q.z * q.x * q.x * q.x);
      w = yUp(d) * 0.4;
    }
    case 6u: { // Rössler: a band that folds over on itself. Centred on its disc, which holds
      // most of it, rather than on the bounding box, which its rare upward spikes stretch.
      let q = zUp(p) * 6.7 + vec3f(1.16, -1.48, 3.0);
      let d = vec3f(-q.y - q.z, q.x + 0.2 * q.y, 0.2 + q.z * (q.x - 5.7));
      w = yUp(d) * (2.0 / 6.7); // brisker than the others: a loop takes 6 time units
    }
    case 7u: { // Chen: Lorenz's faster cousin
      let q = zUp(p) * 17.7 + vec3f(0.09, 0.11, 26.35);
      let d = vec3f(35.0 * (q.y - q.x), -7.0 * q.x - q.x * q.z + 28.0 * q.y, q.x * q.y - 3.0 * q.z);
      w = yUp(d) * (0.15 / 17.7);
    }
    case 8u: { // Four-wing
      let q = zUp(p) * 1.83;
      let d = vec3f(0.2 * q.x + q.y * q.z, 0.01 * q.x - 0.4 * q.y - q.x * q.z, -q.z - q.x * q.y);
      w = yUp(d) * (5.4 / 1.83);
    }
    case 9u: { // Vortex ring of radius 1 in the xz plane, seen from the ring: fluid circulates
      // around its core (up through the middle, down outside) while the far field streams down.
      let rho = length(p.xz);
      let er = select(vec2f(1.0, 0.0), p.xz / rho, rho > 1e-5);
      let d = vec2f(rho - 1.0, p.y); // from the core, in the meridian plane
      let m = vec2f(d.y, -d.x) * (0.9 / (dot(d, d) + 0.04));
      w = vec3f(er.x * m.x, m.y - 0.45, er.y * m.x);
    }
    case 10u: { // Flow past a sphere at the origin, streaming along x. The sphere collider's size
      // sets its radius. Outside: the uniform stream plus a doublet, the potential flow that
      // never crosses the surface. Inside: Hill's spherical vortex, which meets it with the same
      // velocity at the surface. Both are divergence-free, so particles inside circle on closed
      // loops; the doublet's formula carried on inside would pile them into one point instead.
      let a = select(0.6, S.collider.y, u32(S.collider.x) == 2u);
      let r2 = dot(p, p);
      if (r2 >= a * a) {
        let r = sqrt(r2);
        let n = p / r;
        let k = 0.5 * a * a * a / (r2 * r);
        w = vec3f(1.0, 0.0, 0.0) - k * (3.0 * n.x * n - vec3f(1.0, 0.0, 0.0));
      } else {
        let side = vec3f(0.0, p.y, p.z); // from the axis
        w = (vec3f(a * a - p.x * p.x - 2.0 * dot(side, side), 0.0, 0.0) + p.x * side) * (-1.5 / (a * a));
      }
    }
    default: {}
  }
  w *= S.attractor.w;
  // Far outside its basin a flow grows without limit: cap it like any other speed.
  let speed = length(w);
  if (speed > S.bounds.w) { w *= S.bounds.w / speed; }
  return w;
}

// Charge-to-mass ratio from the particle's random tag.
fn chargeOf(tag: f32) -> f32 {
  switch u32(S.extra.x) {
    case 1u: { return select(-1.0, 1.0, tag < 0.5); } // mixed: half positive, half negative
    case 2u: { return tag * 2.0 - 1.0; } // spread: every value from -1 to 1
    default: { return 1.0; }
  }
}

fn magneticField(p: vec3f) -> vec3f {
  let m = S.magnet.xyz;
  switch u32(S.magnet.w) {
    case 1u: { return m; } // uniform
    case 2u: { // dipole at the origin with moment m: (3 (m.n) n - m) / r^3
      let r2 = dot(p, p);
      let n = p * inverseSqrt(max(r2, 1e-8));
      let soft = r2 + S.attractor.x;
      return (3.0 * dot(m, n) * n - m) / (soft * sqrt(soft));
    }
    case 3u: { // a straight wire through the origin along m: field circles it, falling as 1/r
      let axis = m * inverseSqrt(max(dot(m, m), 1e-12));
      let r = p - axis * dot(p, axis);
      return cross(m, r) / (dot(r, r) + S.attractor.x);
    }
    default: { return vec3f(0.0); }
  }
}

// Signed distance to the obstacle (negative inside) in w, and the outward normal in xyz.
fn obstacle(p: vec3f) -> vec4f {
  let size = S.collider.y;
  switch u32(S.collider.x) {
    case 1u: { return vec4f(0.0, 1.0, 0.0, p.y + size); } // floor at y = -size
    case 2u: { // sphere
      let r = length(p);
      return vec4f(select(vec3f(0.0, 1.0, 0.0), p / r, r > 1e-6), r - size);
    }
    case 3u: { // torus in the xz plane: ring radius size, tube radius 0.3 size
      let rho = length(p.xz);
      let ring = select(vec2f(1.0, 0.0), p.xz / rho, rho > 1e-6) * size;
      let d = p - vec3f(ring.x, 0.0, ring.y);
      let len = length(d);
      return vec4f(select(vec3f(0.0, 1.0, 0.0), d / len, len > 1e-6), len - size * 0.3);
    }
    default: { return vec4f(0.0, 1.0, 0.0, 1e9); }
  }
}

// Acceleration from the other particles. Outside the grid the whole swarm is far away, so the
// pull at the edge carries on falling as 1/r².
fn crowdPull(p: vec3f) -> vec3f {
  let e = S.swarm.w;
  let q = clamp(p, vec3f(-e), vec3f(e));
  let a = textureSampleLevel(fieldAccel, fieldSampler, q / e * 0.5 + 0.5, 0.0).xyz;
  let r2 = dot(p, p);
  return a * select(1.0, dot(q, q) / r2, any(q != p));
}

struct Body {
  p: vec3f,
  v: vec3f,
}

// Pushes a particle that is `depth` inside a surface back out along n, then bounces the part
// of its velocity (relative to the surface's own velocity) that points into it.
fn collide(b: Body, n: vec3f, depth: f32, surfaceVel: vec3f) -> Body {
  var o = b;
  o.p = b.p - n * depth;
  let rel = b.v - surfaceVel;
  let vn = dot(rel, n);
  if (vn < 0.0) {
    o.v = surfaceVel + (rel - vn * n) * (1.0 - S.collider.z) - vn * S.bounds.z * n;
  }
  return o;
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
  let i = gid.x + gid.y * nwg.x * 256u;
  if (i >= u32(S.step.z)) { return; }

  let p0 = pos[i];
  let v0 = vel[i];
  var p = p0.xyz;
  var v = v0.xyz;
  // Ages stay 0 while lifetimes are off. The GPU compresses memory, so a buffer of zeros moves
  // faster than one of noise: random ages here cost about 30% of this pass at 4M particles.
  let lifetime = RESPAWN && S.emit.x > 0.0;
  var age = 0.0;
  // The sim is memory-bound: only read home positions when the spring needs them.
  var h = vec3f(0.0);
  if (S.noise.w != 0.0) { h = home[i].xyz; }

  let dt = S.step.x;
  let substeps = u32(S.step.y);
  let pinCount = u32(S.step.w);
  let damp = exp(-S.gravity.w * dt);
  let mode = u32(S.bounds.x);
  let L = S.bounds.y;
  let restitution = S.bounds.z;
  let maxSpeed = S.bounds.w;
  let magnetic = MAGNETIC && u32(S.magnet.w) != 0u;
  let q = chargeOf(p0.w);
  let horizon2 = S.extra.z * S.extra.z;
  let horizon = RESPAWN && horizon2 > 0.0;
  let shield = OBSTACLES && S.cursor.w > 0.0 && S.cursorForce.z > 0.0;
  let hasObstacle = OBSTACLES && u32(S.collider.x) != 0u;
  var respawn = false;

  // vel holds the velocity that is drawn, flow included. Take the flow back out to get
  // the particle's own velocity, which is what forces and drag act on.
  let carried = FLOW && S.attractor.z != 0.0;
  var w = vec3f(0.0);
  if (carried) { v -= fieldFlow(p); }

  // The turbulence barely changes within a frame: sample it once, not per substep.
  // 0.35 brings its typical magnitude to about 1, so the amplitude reads as an acceleration.
  var wind = vec3f(0.0);
  if (S.noise.x != 0.0) {
    wind = flow(p * S.noise.y + vec3f(0.0, 0.0, S.noise.z)) * (S.noise.x * 0.35);
  }

  // So does the pull of the other particles, which comes from a grid built once a frame.
  if (SWARM && S.swarm.x > 0.0) { wind += crowdPull(p); }
  // Flocking and cruising relax toward a target velocity. These are exact solutions over the
  // frame, so no rate is too high for them.
  let frameTime = dt * f32(substeps);
  if (SWARM && S.swarm.y > 0.0) {
    let m = textureSampleLevel(fieldFlowing, fieldSampler, p / S.swarm.w * 0.5 + 0.5, 0.0);
    if (m.w > 1e-5 && all(abs(p) < vec3f(S.swarm.w))) {
      v += (m.xyz / m.w - v0.xyz) * (1.0 - exp(-S.swarm.y * frameTime));
    }
  }
  if (SWARM && S.swarm.z > 0.0) {
    let speed = length(v);
    rng = pcg(i ^ 0x5bd1e995u);
    let heading = select(randDir(), v / max(speed, 1e-6), speed > 1e-3); // from rest: any way
    v += heading * (S.swarm.z - speed) * (1.0 - exp(-2.0 * frameTime));
  }

  for (var s = 0u; s < substeps; s++) {
    var a = S.gravity.xyz + wind;
    if (S.cursor.w > 0.0 && !shield) {
      a += pull(p, S.cursor.xyz, S.cursorAxis.xyz, S.cursorForce.x, S.cursorForce.y);
      if (horizon && S.cursorForce.x > 0.0) {
        let d = p - S.cursor.xyz;
        if (dot(d, d) < horizon2) { respawn = true; }
      }
    }
    for (var j = 0u; j < pinCount; j++) {
      let at = S.pins[2u * j];
      if (at.w > 0.0) { continue; } // a shield pin is an obstacle, not a force
      let f = S.pins[2u * j + 1u];
      a += pull(p, at.xyz, vec3f(0.0, 1.0, 0.0), f.x, f.y);
      if (horizon && f.x > 0.0) {
        let d = p - at.xyz;
        if (dot(d, d) < horizon2) { respawn = true; }
      }
    }
    if (S.noise.w != 0.0) {
      a += (h - p) * S.noise.w;
    }

    // Boris push: half the force, then the magnetic rotation, then the other half. Rotating
    // instead of adding q v x B keeps the speed exact, so orbits in a field neither grow nor
    // decay. With no field it is the same as v += a dt.
    v += a * (0.5 * dt);
    if (magnetic) {
      let t = magneticField(p) * (q * 0.5 * dt);
      let vp = v + cross(v, t);
      v += cross(vp, t * (2.0 / (1.0 + dot(t, t))));
    }
    v = (v + a * (0.5 * dt)) * damp;
    let speed = length(v);
    if (speed > maxSpeed) { v *= maxSpeed / speed; }
    if (carried) { w = fieldFlow(p); }
    p += (v + w) * dt;

    if (mode == BOUNDS_WRAP) {
      p = p - 2.0 * L * floor((p + L) / (2.0 * L));
    } else if (mode == BOUNDS_BOX) {
      let outside = abs(p) > vec3f(L);
      if (any(outside)) {
        p = clamp(p, vec3f(-L), vec3f(L));
        v = select(v, -v * restitution, outside & (sign(v) == sign(p)));
      }
    } else if (mode == BOUNDS_SPHERE) {
      let r = length(p);
      if (r > L) {
        let n = p / r;
        p = n * L;
        let vn = dot(v, n);
        if (vn > 0.0) { v -= (1.0 + restitution) * vn * n; }
      }
    } else if (RESPAWN && mode == BOUNDS_RESPAWN) {
      if (dot(p, p) > L * L) { respawn = true; }
    }

    // Obstacles: the collider shape, the cursor's shield and any pinned shields.
    if (OBSTACLES) {
      var b = Body(p, v);
      if (hasObstacle) {
        let o = obstacle(p);
        if (o.w < 0.0) { b = collide(b, o.xyz, o.w, vec3f(0.0)); }
      }
      if (shield) {
        let d = b.p - S.cursor.xyz;
        let r = length(d);
        if (r < S.cursorForce.z) {
          b = collide(b, select(S.cursorAxis.xyz, d / r, r > 1e-6), r - S.cursorForce.z, S.cursorVel.xyz);
        }
      }
      for (var j = 0u; j < pinCount; j++) {
        let at = S.pins[2u * j];
        if (at.w <= 0.0) { continue; }
        let d = b.p - at.xyz;
        let r = length(d);
        if (r < at.w) {
          b = collide(b, select(vec3f(0.0, 1.0, 0.0), d / r, r > 1e-6), r - at.w, vec3f(0.0));
        }
      }
      p = b.p;
      v = b.v;
    }
    if (RESPAWN && respawn) { break; }
  }

  // Lifetime: age counts from 0 to 1 over the lifetime, then the particle is born again.
  if (lifetime) {
    age = v0.w;
    // An age of exactly 0 has never counted: start it at a random point in its life, so
    // particles don't all expire together after lifetimes come on.
    if (age == 0.0) {
      rng = pcg(i ^ 0x9e3779b9u);
      age = rand();
    }
    age += dt * f32(substeps) * S.emit.x;
    if (age >= 1.0) { respawn = true; }
  }

  if (RESPAWN && respawn) {
    age = fract(age);
    rng = pcg(i ^ pcg(u32(S.extra.y)));
    let source = u32(S.emit.y);
    var out = randDir(); // which way is "outward" from the spawn point
    if (source == 1u) { // at the cursor
      p = S.cursor.xyz + out * (0.04 * pow(rand(), 1.0 / 3.0));
    } else if (source == 2u && pinCount > 0u) { // at a random pin
      let j = min(u32(rand() * f32(pinCount)), pinCount - 1u);
      p = S.pins[2u * j].xyz + out * (0.04 * pow(rand(), 1.0 / 3.0));
    } else { // at home, with the seed's spin
      p = home[i].xyz;
      let r = length(p);
      if (r > 1e-5) { out = p / r; }
    }
    let tangent = cross(vec3f(0.0, 1.0, 0.0), p);
    let axial = length(tangent);
    v = tangent / max(axial, 1e-6) * S.extra.w * smoothstep(0.0, 0.05, axial);
    let aim = mix(S.emitDir.xyz, out, S.emitDir.w) + randDir() * S.emit.w;
    let len = length(aim);
    if (len > 1e-5) { v += aim / len * S.emit.z; }
  }

  if (carried) { v += fieldFlow(p); }
  pos[i] = vec4f(p, p0.w);
  vel[i] = vec4f(v, age);
}
