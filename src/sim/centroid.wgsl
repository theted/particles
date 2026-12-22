// Mean position and spread of a strided sample of 16384 particles, for the camera's follow
// and frame-the-swarm. Each workgroup sums 256 samples, as (sum of p, count) and (sum of p²);
// the CPU adds up the 64 pairs of partial sums.

@group(0) @binding(0) var<storage, read> pos: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> partial: array<vec4f, 128>;
@group(0) @binding(2) var<uniform> info: vec4u; // count, stride

var<workgroup> acc: array<vec4f, 256>;
var<workgroup> acc2: array<vec4f, 256>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_index) li: u32, @builtin(workgroup_id) wg: vec3u) {
  let idx = min((wg.x * 256u + li) * info.y, info.x - 1u);
  // Clamped, so a few particles flung far away can't drag the measurement with them.
  let p = clamp(pos[idx].xyz, vec3f(-100.0), vec3f(100.0));
  acc[li] = vec4f(p, 1.0);
  acc2[li] = vec4f(p * p, 0.0);
  workgroupBarrier();
  for (var s = 128u; s > 0u; s >>= 1u) {
    if (li < s) {
      acc[li] += acc[li + s];
      acc2[li] += acc2[li + s];
    }
    workgroupBarrier();
  }
  if (li == 0u) {
    partial[2u * wg.x] = acc[0];
    partial[2u * wg.x + 1u] = acc2[0];
  }
}
