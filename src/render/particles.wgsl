// Draws particles additively into the HDR accumulation target, reading positions straight
// from the simulation's storage buffers (no vertex buffers).
// WebGPU points are always 1px, so sprites and streaks are instanced quads.

struct Render {
  proj: mat4x4f,
  view: mat4x4f,
  viewport: vec4f, // width px, height px, minimum sprite radius px
  style: vec4f,    // sprite radius (world), intensity, color mode, color range
  colorA: vec4f,
  colorB: vec4f,
  colorC: vec4f,
  cursor: vec4f,   // xyz cursor position
  eye: vec4f,      // xyz camera position, w distance to the orbit target
  streak: vec4f,   // length (seconds of motion), half width px
  extra: vec4f,    // fade with age (0 or 1), depth-of-field aperture (world units), focus distance
}

@group(0) @binding(0) var<uniform> R: Render;
@group(0) @binding(1) var<storage, read> pos: array<vec4f>;
@group(0) @binding(2) var<storage, read> vel: array<vec4f>; // w: age, 0 to 1 over a lifetime
// Read only in the image colour mode: w holds the colour of the pixel a particle was seeded on.
@group(0) @binding(3) var<storage, read> home: array<vec4f>;

struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) color: vec3f,
  @location(1) uv: vec2f,
}

fn ramp(t: f32) -> vec3f {
  let x = clamp(t, 0.0, 1.0) * 2.0;
  if (x < 1.0) { return mix(R.colorA.rgb, R.colorB.rgb, x); }
  return mix(R.colorB.rgb, R.colorC.rgb, x - 1.0);
}

fn colorOf(i: u32, p: vec4f, v4: vec4f) -> vec3f {
  let v = v4.xyz;
  let range = R.style.w;
  var c: vec3f;
  switch u32(R.style.z) {
    case 0u: { c = ramp(length(v) / range); }
    case 1u: {
      let speed = length(v);
      c = select(vec3f(0.5), v / speed * 0.5 + 0.5, speed > 1e-5);
    }
    case 2u: { c = ramp(0.5 + (distance(p.xyz, R.eye.xyz) - R.eye.w) / range); }
    case 3u: { c = ramp(distance(p.xyz, R.cursor.xyz) / range); }
    case 5u: { c = ramp(v4.w); }
    case 6u: {
      // The seed packed an sRGB colour into the bits (sample.ts). Other shapes leave 0 there.
      let bits = bitcast<u32>(home[i].w);
      if (bits == 0u) { c = ramp(p.w); } else { c = pow(unpack4x8unorm(bits).rgb, vec3f(2.2)) * 1.6; }
    }
    default: { c = ramp(p.w); }
  }
  // Fade in at birth and out before death, so respawning particles don't pop.
  var fade = 1.0;
  if (R.extra.x > 0.0) { fade = smoothstep(0.0, 0.1, v4.w) * (1.0 - smoothstep(0.8, 1.0, v4.w)); }
  // p.w is a random tag per particle: a little brightness variation reads as texture.
  return c * (0.6 + 0.8 * p.w) * R.style.y * fade;
}

// Depth of field: the radius, in world units, of the blur disc at view depth z. Rays through a
// lens of radius `aperture` focused at distance f spread to aperture |z - f| / f at depth z.
fn blurRadius(z: f32) -> f32 {
  return R.extra.y * abs(z - R.extra.z) / max(R.extra.z, 1e-3);
}

// Out of focus discs are capped, so a particle at the lens doesn't cover the screen.
const MAX_BLUR_PX = 40.0;

@vertex
fn vs_points(@builtin(vertex_index) i: u32) -> VOut {
  let p = pos[i];
  var o: VOut;
  o.clip = R.proj * (R.view * vec4f(p.xyz, 1.0));
  o.color = colorOf(i, p, vel[i]);
  o.uv = vec2f(0.0);
  return o;
}

@fragment
fn fs_points(in: VOut) -> @location(0) vec4f {
  return vec4f(in.color, 1.0);
}

@vertex
fn vs_sprites(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  var corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));
  let corner = corners[vi];
  let p = pos[ii];
  let vp = R.view * vec4f(p.xyz, 1.0);

  // Sprites smaller than a pixel shimmer. Grow them to the minimum and dim them so the
  // energy they add stays the same.
  let pxPerUnit = R.proj[1][1] * R.viewport.y * 0.5 / max(-vp.z, 1e-4);
  var radius = R.style.x;
  var gain = 1.0;
  let px = radius * pxPerUnit;
  if (radius <= 0.0) {
    // 1px points drawn as sprites, for depth of field. A sprite of radius r adds pi/3 r² times
    // its colour (the integral of its (1 - r²)² profile), so dividing by that matches a point.
    radius = R.viewport.z / pxPerUnit;
    gain = 1.0 / (1.0471976 * R.viewport.z * R.viewport.z);
  } else if (px < R.viewport.z) {
    radius = R.viewport.z / pxPerUnit;
    gain = (px / R.viewport.z) * (px / R.viewport.z);
  }
  if (R.extra.y > 0.0) {
    let blur = min(blurRadius(-vp.z), MAX_BLUR_PX / pxPerUnit);
    if (blur > radius) {
      gain *= (radius / blur) * (radius / blur);
      radius = blur;
    }
  }

  var o: VOut;
  o.clip = R.proj * (vp + vec4f(corner * radius, 0.0, 0.0));
  o.color = colorOf(ii, p, vel[ii]) * gain;
  o.uv = corner;
  return o;
}

@fragment
fn fs_sprites(in: VOut) -> @location(0) vec4f {
  let r2 = dot(in.uv, in.uv);
  if (r2 > 1.0) { discard; }
  let f = 1.0 - r2;
  return vec4f(in.color * f * f, 1.0);
}

@vertex
fn vs_streaks(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VOut {
  // x: 0 at the tail, 1 at the head; y: side of the streak.
  var corners = array<vec2f, 6>(
    vec2f(0.0, -1.0), vec2f(0.0, 1.0), vec2f(1.0, -1.0),
    vec2f(1.0, -1.0), vec2f(0.0, 1.0), vec2f(1.0, 1.0));
  let c = corners[vi];
  let p = pos[ii];
  let v4 = vel[ii];
  let v = v4.xyz;
  let viewHead = R.view * vec4f(p.xyz, 1.0);
  let head = R.proj * viewHead;
  let tail = R.proj * (R.view * vec4f(p.xyz - v * R.streak.x, 1.0));

  var o: VOut;
  if (head.w < 1e-3 || tail.w < 1e-3) {
    o.clip = vec4f(0.0, 0.0, -1.0, 1.0); // behind the camera: outside the clip volume
    return o;
  }

  let half = R.viewport.xy * 0.5;
  let hs = head.xy / head.w * half;
  let ts = tail.xy / tail.w * half;
  let along = hs - ts;
  let len = length(along);
  let dir = select(vec2f(1.0, 0.0), along / len, len > 1e-3);
  let side = vec2f(-dir.y, dir.x);
  var w = R.streak.y;
  // Depth of field widens the streak. Its light is spread over width times length, both of
  // which grow with w, so the gain falls with the square of the widening.
  var gain = 1.0;
  if (R.extra.y > 0.0) {
    let pxPerUnit = R.proj[1][1] * R.viewport.y * 0.5 / max(-viewHead.z, 1e-4);
    let blur = min(blurRadius(-viewHead.z) * pxPerUnit, MAX_BLUR_PX);
    if (blur > w) {
      gain = (w / blur) * (w / blur);
      w = blur;
    }
  }

  // Extend past both ends by the half width, so a slow particle is a round dot.
  let base = select(tail, head, c.x > 0.5);
  let offset = side * c.y * w + dir * (c.x * 2.0 - 1.0) * w;
  o.clip = vec4f(base.xy + offset / half * base.w, base.zw);
  // A streak spreads the particle's light over its length, as motion blur would.
  o.color = colorOf(ii, p, v4) * (2.0 * w / (len + 2.0 * w)) * gain;
  o.uv = c;
  return o;
}

@fragment
fn fs_streaks(in: VOut) -> @location(0) vec4f {
  let across = 1.0 - in.uv.y * in.uv.y;
  let along = mix(0.2, 1.0, in.uv.x);
  return vec4f(in.color * across * along, 1.0);
}
