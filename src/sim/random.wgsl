// Random numbers for the compute shaders: a PCG hash of an index and a seed. Prepended to
// seed.wgsl and step.wgsl. Set `rng` before the first call.

const TAU = 6.283185307;

fn pcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

var<private> rng: u32;

// Uniform in [0, 1). The top 24 bits keep every value exact in f32.
fn rand() -> f32 {
  rng = pcg(rng);
  return f32(rng >> 8u) * (1.0 / 16777216.0);
}

fn gauss() -> f32 {
  let u = max(rand(), 1e-7);
  return sqrt(-2.0 * log(u)) * cos(TAU * rand());
}

fn randDir() -> vec3f {
  let z = rand() * 2.0 - 1.0;
  let a = rand() * TAU;
  let r = sqrt(max(0.0, 1.0 - z * z));
  return vec3f(r * cos(a), z, r * sin(a));
}
