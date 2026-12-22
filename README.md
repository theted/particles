# Particles

Millions of glowing particles that you steer through 3D space with the mouse. Pull them into a
gravity well, push them away, spin them into a whirlpool, or pin attractors in space and watch
a galaxy wind itself up.

The simulation and the drawing both run on the GPU with WebGPU compute shaders. The particles
never leave GPU memory: each frame the browser sends a few hundred bytes of settings, and the
GPU does the rest.

![A disc of a million particles winding around a pinned attractor](docs/images/hero.jpg)

## What you can do

- **Steer** with a 3D cursor and four tools: attract, repel, swirl, and a shield that ploughs through the
  swarm. Hold Shift to invert a force.
- **Pin** up to 16 attractors or shields in space. They can orbit, and each pin keeps the tool it was placed with.
- **Shape** the swarm with gravity, drag, divergence-free turbulence, and a spring that pulls every
  particle back to its starting shape. Change the shape and the particles morph across.
- **Look around** with the mouse, the keyboard or touch: orbit, pan and zoom, click the compass to look
  along an axis, follow the swarm, or let the view auto-rotate.
- **Hide everything** with `H` (rings and messages included) for a clean view, and go full screen with
  `Shift` + `F`.
- **Start from** spheres, galaxies and knots, the fractals of the chaos game (a Sierpinski tetrahedron, a
  Menger sponge, a 3D fern), the Hopf fibration, a Möbius strip and Klein bottle, gyroid and Schwarz P
  surfaces, your own words, or a picture, drawn in its own colours.
- **Let them flow** through eight strange attractors (Lorenz, Thomas, Halvorsen, Dadras, Aizawa, Rössler,
  Chen, four-wing), a vortex ring, or a wind tunnel past a sphere.
- **Add physics**: magnetic fields (uniform, dipole, a wire) acting on charged particles, obstacles (a floor,
  a sphere, a torus), and lifetimes. Particles that age out, fall past an event horizon or leave the bounds
  are born again at their home, the cursor or a pin.
- **Let them sense each other**: self-gravity, pressure, flocking and a cruising speed. Galaxies collide and
  merge, clouds collapse into discs, flocks wheel around a roost. The cost hardly grows with the particle count.
- **Light them** with a sun, a star in the middle or a lamp on the cursor. The swarm casts shadows on itself, and
  its near side hides its far side.
- **Film it**: views saved in links, double-click to orbit a point, Z to frame the swarm, a cinematic tour that
  can also walk through the presets, and depth of field.
- **Choose a look**: 1-pixel points, soft sprites or motion streaks, added together in HDR with
  trails, bloom and a filmic tonemap. Colour particles by speed, direction, depth, distance to the
  cursor, density, or a palette.
- **Scale** from 64 thousand to 16 million particles. Brightness is normalized, so more particles
  add detail, not glare.
- **Share** a setup: every setting and the camera view live in the page URL. Copy the link, or save and load
  JSON. A loaded picture is the one thing a link can't carry.
- **Touch** works too: one finger steers, two orbit and pinch, three pan, a long press pins, and a double
  tap focuses.

![Self-gravity, light and flocking](docs/images/swarm.jpg)

<sub>Colliding galaxies, Stellar nursery, Lantern and Murmuration.</sub>

![Nine of the presets](docs/images/presets.jpg)

<sub>Left to right: gravity well, galaxy, curl flow, light painting, sandbox, elastic torus,
whirlpool, nebula, black hole.</sub>

## Run it

You need [Node.js](https://nodejs.org/) 20.19+ or 22.12+ and a browser with WebGPU.

```sh
git clone git@github.com:theted/particles.git
cd particles
npm install
npm run dev
```

Then open http://localhost:5173.

| Command | What it does |
|---|---|
| `npm run dev` | Development server with hot reload |
| `npm run build` | Typecheck, then build a static site into `dist/` |
| `npm run preview` | Serve the built `dist/` locally |
| `npm run typecheck` | Typecheck only |

The build is plain static files, so any static host can serve it.

### Browser support

WebGPU ships in Chrome and Edge 113+ on Windows, macOS and ChromeOS, in Safari 26, and in Firefox 141+
on Windows. If the page says it found no GPU adapter, open `chrome://gpu` and look for
"WebGPU: Hardware accelerated".

**On Linux** Chromium may still need flags. Start a separate window with its own profile (a running
Chromium ignores new flags):

```sh
chromium --user-data-dir="$HOME/.cache/chromium-webgpu" \
  --enable-unsafe-webgpu --enable-features=Vulkan --ignore-gpu-blocklist \
  http://localhost:5173/
```

On Wayland, Chromium logs "'--ozone-platform=wayland' is not compatible with Vulkan". That message is
about its compositor, and WebGPU works regardless.

With Intel Xe2 graphics (Arc 130V/140V, seen with Mesa 26.3), Chromium on Linux can show the canvas
scrambled into blocks at most sizes when it composites with OpenGL, its default. The app tests each
canvas size and, if the frame comes back scrambled, draws at the largest slightly smaller size that
comes out intact. The console says when it does. Starting Chromium with `--use-angle=vulkan
--enable-features=Vulkan` avoids the bug, and the app then draws at full resolution.

## Controls

| Input | Action |
|---|---|
| Left drag, or one finger | Apply the force tool at the 3D cursor. Hold Shift to invert it. |
| Right drag, two fingers, or arrow keys | Orbit the camera |
| Middle drag, Shift + right drag, three fingers, or Shift + arrows | Pan |
| Wheel, pinch, or `+` `−` | Zoom |
| Double-click | Orbit around the point under the cursor |
| Alt + wheel, or `[` `]` | Move the 3D cursor deeper or closer |
| Ctrl + click | Pin the current tool where the cursor is |
| `Q` `W` `E` `D` | Attract, repel, swirl, shield |
| `Space` | Pause or resume |
| `.` | Step one frame (pauses first) |
| `R` / `M` | Reseed / morph to the selected shape |
| `Z` / `F` / `C` | Frame the swarm / follow it / reset the view |
| `V` / `A` | Start or stop the cinematic tour / auto-rotate |
| `Backspace` / `X` | Remove the last pin / clear all pins |
| `N` / `B` / `S` | Next preset / previous / shuffle |
| `1` to `0` | The first ten presets |
| `P` | Save an image |
| `H` / `?` | Hide the whole interface (`H` again or `Esc` brings it back) / the controls card |
| `Shift` + `F` | Full screen |

Arrow keys and `+` `−` act for as long as they are held, and move the camera rather than the scene: the
right arrow walks the camera round to the right. While you steer, a small white dot marks the point the
camera turns and zooms around.

On a touch screen: one finger applies the tool, two fingers orbit and pinch to zoom, three fingers pan. A long
press pins, and a double tap orbits around the point you tapped.

**Where is the 3D cursor?** It sits on a plane that faces the camera and passes through the point
the camera orbits around. The ring under the mouse marks it. Push it deeper or pull it closer with
Alt + wheel, or set it exactly with "depth" in the panel.

The tool dock at the bottom has the same actions as the keys, plus a pin counter: Ctrl+click adds a
pin, and clicking the counter clears them.

**Camera controls** sit beside the panel. The compass shows the world axes as the camera sees them
(x red, y green, z blue; the hollow ones point away). Drag it to orbit, or click an axis to look along
it; clicking the axis you already look along turns round to the other side. Under it: zoom in and out
(hold to keep going), a handle to drag the view across, auto-rotate, and reset.

With the interface hidden the pointer fades after two seconds at rest. Move it to the bottom edge, or tap
there, for a button that brings the interface back. That is also the way back on a phone, where there is
no `H` key.

![The interface: readout, settings panel, controls card and tool dock](docs/images/interface.jpg)

## The settings panel

| Section | What it controls |
|---|---|
| Simulation | Particle count, pause, time scale, substeps per frame |
| Shape | Seed shape, the text for the text shape, "Load image…", size, initial spin and random seed, auto-morph. "Morph on change" keeps the particles where they are and moves only their homes. |
| Cursor tool | Tool, strength, how much a swirl also pulls inward, shield radius, always on (no click needed), cursor depth |
| Pinned attractors | Pin strength, swirl pull, shield radius, orbit speed around the vertical axis |
| Forces | Falloff exponent (1/rᵏ), softening, gravity, drag, max speed, turbulence (strength, scale, speed), home spring |
| Flow field | A strange attractor, vortex ring or flow past a sphere that carries the particles, and its speed |
| Magnetic field | Uniform, dipole or wire; strength, axis, and how charge is shared out (all the same, ±, or a spread) |
| Between particles | Self-gravity (negative pushes apart), pressure, flocking, cruise speed, and the size and detail of the grid they run on |
| Lifetime & emitter | Lifetime (0: forever), where particles are born again (home, cursor, pins), emit speed, direction, outward mix and spread, event horizon radius |
| Bounds & obstacle | None, wrap, bounce in a box or sphere, or respawn outside a sphere; restitution; a floor, sphere or torus obstacle with size and friction |
| Render | Points, sprites or streaks, sprite size, streak length and width, intensity per million particles, exposure, trail length, colour mode (speed, direction, depth, cursor distance, palette, age, image colours, density) and range, palette, resolution scale, cursor rings |
| Bloom | Threshold, intensity, radius |
| Light & shadow | No light, a sun, a star in the centre or a lamp on the cursor; its direction, colour and brightness, ambient light, shadow and occlusion strength |
| Camera | Field of view, auto-rotate, damping, follow the swarm, tour speed and seconds per preset, depth of field aperture and focus offset, frame the swarm |
| Performance | Frame rate graph, frame time, GPU time for the simulation and the drawing |
| Save & share | Copy link, save JSON, load JSON |

Presets reset everything except the particle count and resolution, which depend on your machine, and the tour,
which walks through them. Some presets also move the camera to a view of their own.

## How it works

```
every frame
  ┌─ compute: step.wgsl ──────────────────────────────────────────────┐
  │ for each particle, all substeps in registers:                     │
  │ forces → velocity → position → bounds                             │
  └───────────────────────────────────────────────────────────────────┘
  ┌─ render: particles.wgsl ──────────────────────────────────────────┐
  │ read the same buffers, add light into an HDR texture that still   │
  │ holds the faded previous frame (that's the trails)                │
  └───────────────────────────────────────────────────────────────────┘
  ┌─ render: post.wgsl ───────────────────────────────────────────────┐
  │ bloom: downsample chain, then upsample and add                    │
  │ tonemap to the screen, and write a faded copy for the next frame  │
  └───────────────────────────────────────────────────────────────────┘
  ┌─ render: gizmo.wgsl ── cursor and pin rings ──────────────────────┐
```

| File | Role |
|---|---|
| `src/main.ts` | Start-up, frame loop, actions shared by keys, dock and panel |
| `src/params.ts` | Every setting in one object: defaults, presets, URL hash encoding |
| `src/sim/particles.ts` | GPU buffers, compute pipelines, uniform packing, centroid readback |
| `src/sim/step.wgsl` | Forces, flow fields, magnetism, obstacles, lifetimes and integration |
| `src/sim/field.ts`, `field.wgsl` | The swarm added up on a grid: self-gravity, pressure, flocking, shadows, occlusion |
| `src/sim/seed.wgsl` | Seed shapes and morph targets |
| `src/sim/sample.ts` | Text and images turned into sample points for the seed shader |
| `src/sim/random.wgsl` | PCG random numbers, shared by the seed and step shaders |
| `src/sim/noise.wgsl` | Simplex noise gradient and the divergence-free flow field |
| `src/sim/centroid.wgsl` | Mean position and spread of a sample of particles, for follow and framing |
| `src/render/draw.ts` | Render pipelines, HDR and bloom textures, the pass sequence |
| `src/render/particles.wgsl` | Points, sprites and streaks, plus colouring |
| `src/render/post.wgsl` | Bloom, tonemap, trail fade |
| `src/render/gizmo.wgsl` | Screen-space rings for the cursor and pins |
| `src/camera.ts` | Orbit camera, views and glides, axis views, held-key motion, focus, framing, the tour, and the mouse ray for the 3D cursor |
| `src/input.ts` | Mouse, touch and keyboard mapping |
| `src/navigator.ts` | The camera compass and buttons |
| `src/ui.ts` | The settings panel ([Tweakpane](https://tweakpane.github.io/docs/)) |
| `src/chrome.ts` | Readout, tool dock, controls card, toasts, hiding the interface |
| `src/styles/` | One stylesheet per part of the interface, on the glass design tokens |
| `src/gpu/` | Device set-up, shader error reporting, GPU timestamps |

**Adding a setting:** add it to `makeDefaults()` in `params.ts`, bind it in `ui.ts`, and pack it
into a uniform in `sim/particles.ts` or `render/draw.ts`. Presets and the URL hash pick it up
automatically.

### The math

[docs/math.md](docs/math.md) walks through the equations and why they behave the way they do:
- the integrator and its stability limit
- why a 1/r attractor gives flat rotation curves (and stable galaxies)
- divergence-free "bitangent" noise
- strange attractors as flows, a vortex ring, and potential flow past a sphere with Hill's vortex inside
- the damped spring behind morphing
- obstacles as signed distances, and the Boris push for magnetic fields
- lifetimes and respawning
- particles that sense each other: the grid, the gravity solver, flocking and light
- uniform sampling of shapes, the chaos game, the Hopf fibration, and projecting onto implicit surfaces
- framing the swarm, the camera tour, and thin-lens depth of field
- trail half-lives and the fp16 fade
- bloom and the ACES tonemap
- why the simulation is limited by memory bandwidth

## Performance

GPU time per frame on an Intel Arc 140V (integrated graphics) at 1400×860, measured with timestamp
queries:

| Particles | Points: sim + draw | Sprites: sim + draw |
|---|---|---|
| 1M | 0.8 + 0.7 ms | 0.8 + 2.0 ms |
| 4M | 3.2 + 1.9 ms | 3.3 + 7.1 ms |
| 16M | 13 + 7 ms | 19 + 48 ms |

At 4M particles the simulation moves about 100 GB/s, close to that machine's memory bandwidth. The
math is cheap; reading and writing 64 to 80 bytes per particle per frame is not. For the same reason the
optional physics is nearly free. On the Galaxy preset at 4M, switching on a magnetic field, an obstacle, the
shield, lifetimes and a flow field all at once takes the simulation from 2.7 to 2.9 ms.

What particles know of each other comes from a grid, so its cost is mostly fixed. On Galaxy, self-gravity with
pressure adds 1.7 ms to the simulation at 1M particles and 2.1 ms at 4M. Shadows with occlusion add 1 ms at 1M.
Switched off, they cost nothing.

## Development

- Shader compile errors and GPU validation errors appear on the page, not only in the console.
- In development builds, `window.particles` exposes the params, camera, input, actions, the particle
  system and the canvas guard (`guard.state` says whether it had to shrink the canvas). It also has `step(frames, dt)`, which advances frames without `requestAnimationFrame`. That
  matters for automation tabs, which are often hidden, so rAF never fires there.
- Headless Chromium can drive the real GPU for screenshots:
  `chromium --headless=new --use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist`.
  Load the app from `http://localhost`: WebGPU is only available in secure contexts, so it is missing
  on `about:blank`.

## Credits

- Simplex noise gradient adapted from [webgl-noise](https://github.com/stegu/webgl-noise) by Ian McEwan
  and Stefan Gustavson (MIT).
- Bloom filters after Jorge Jimenez, "Next Generation Post Processing in Call of Duty: Advanced Warfare"
  (SIGGRAPH 2014). ACES fit by Krzysztof Narkowicz. PCG hash after Jarzynski and Olano, "Hash Functions
  for GPU Rendering" (JCGT 2020).
- [Tweakpane](https://tweakpane.github.io/docs/) for the panel, [wgpu-matrix](https://github.com/greggman/wgpu-matrix)
  for the math, [Vite](https://vite.dev/) for the build.
- The interface uses the tokens of [glass-design-system](https://github.com/theted/glass-design-system):
  cobalt glass, with warm light only on what is active.
