# The math behind Particles

Notes on the equations the shaders actually run, and why they look the way they do.
Symbols: $\mathbf p$ is a particle's position, $\mathbf v$ its velocity, $\mathbf a$ its acceleration
and $\Delta t$ the length of one substep. File references point at the code that implements each part.

- [Integration](#integration)
- [Attractors: the force law](#attractors-the-force-law)
- [Orbits and the galaxy presets](#orbits-and-the-galaxy-presets)
- [Swirl](#swirl)
- [Turbulence: divergence-free noise](#turbulence-divergence-free-noise)
- [Flow fields: strange attractors and fluids](#flow-fields-strange-attractors-and-fluids)
- [Home spring and drag: a damped oscillator](#home-spring-and-drag-a-damped-oscillator)
- [Bounds](#bounds)
- [Obstacles: signed distances](#obstacles-signed-distances)
- [Magnetic fields: the Boris push](#magnetic-fields-the-boris-push)
- [Lifetimes and emitters](#lifetimes-and-emitters)
- [Particles that sense each other](#particles-that-sense-each-other)
- [Seed shapes: sampling](#seed-shapes-sampling)
- [Camera and the 3D cursor](#camera-and-the-3d-cursor)
- [Drawing particles](#drawing-particles)
- [Light, shadow and occlusion](#light-shadow-and-occlusion)
- [Depth of field](#depth-of-field)
- [Trails](#trails)
- [Bloom and tonemapping](#bloom-and-tonemapping)
- [Why the simulation is memory-bound](#why-the-simulation-is-memory-bound)

## Integration

`src/sim/step.wgsl`

Each frame advances the simulation by $\min(\text{frame time}, 1/30\,\text{s}) \times \text{time scale}$,
split into $n$ substeps of length $\Delta t$. Every substep does a **semi-implicit (symplectic) Euler** step,
followed by exponential drag:

$$
\mathbf v \leftarrow (\mathbf v + \mathbf a\,\Delta t)\,e^{-c\,\Delta t},
\qquad
\mathbf p \leftarrow \mathbf p + \mathbf v\,\Delta t
$$

The position update uses the *new* velocity, and that one detail matters for orbits. Explicit Euler, which
updates the position with the old velocity, adds a little energy every step: orbits spiral outward and springs
ring louder over time. The semi-implicit variant is symplectic. It keeps a slightly perturbed energy bounded
forever, so a particle orbiting an attractor stays in orbit indefinitely.

The drag factor $e^{-c\Delta t}$ is the exact solution of $\dot{\mathbf v} = -c\,\mathbf v$ over one step. It
behaves the same at any frame rate, and it can never overshoot and reverse a particle the way
$\mathbf v(1 - c\Delta t)$ can when $c\Delta t > 1$.

In the shader the velocity update is split into two half kicks, $\mathbf v \leftarrow \mathbf v + \mathbf a\,\Delta t/2$
twice. With no magnetic field that is the same update. With one, the magnetic rotation goes between the halves
(see [the Boris push](#magnetic-fields-the-boris-push)).

Speed is clamped to $|\mathbf v| \le v_{max}$ after the update. That is a safety valve for the near-singular
centre of an attractor (see stability below), not physics.

Substeps loop inside the shader, in registers: each particle is read once and written once per frame, however
many substeps run. That is possible because particles never read each other's state.

## Attractors: the force law

`pull()` in `src/sim/step.wgsl`

The cursor and every pinned attractor apply the same softened power law. With $\mathbf d = \mathbf c - \mathbf p$
the vector from the particle to the attractor, $s$ the strength, $k$ the falloff exponent and $\varepsilon$ the
softening length:

$$
\mathbf a = s\,\frac{\mathbf d}{\left(|\mathbf d|^2 + \varepsilon^2\right)^{(k+1)/2}}
$$

Far from the attractor, $|\mathbf d| \gg \varepsilon$, the magnitude is $s/|\mathbf d|^k$:

| $k$ | Field | Feel |
|---|---|---|
| 0 | constant pull | everything falls in at the same rate, wherever it is |
| 1 | $1/r$, like an infinite line mass in 2D | the default: long reach, soft core |
| 2 | $1/r^2$, Newtonian gravity | a tight core and a weak reach |

Softening (Plummer softening in N-body codes) removes the singularity at $\mathbf d = 0$. Inside
$|\mathbf d| \lesssim \varepsilon$ the force grows linearly with distance, so the core is a harmonic well:

$$
\mathbf a \approx -\frac{s}{\varepsilon^{k+1}}\,(\mathbf p - \mathbf c)
\quad\Rightarrow\quad
\omega_{core}^2 = \frac{s}{\varepsilon^{k+1}}
$$

**Stability.** Symplectic Euler on a harmonic oscillator is stable only when $\omega\,\Delta t < 2$. A
particle falling through the core therefore stays well-behaved when

$$
\varepsilon > \left(\frac{s\,\Delta t^2}{4}\right)^{1/(k+1)}
$$

With the defaults ($s = 3$, $k = 1$, two substeps at 60 fps, so $\Delta t = 1/120$) this needs
$\varepsilon > 0.007$. The default softening of 0.1 is far inside the safe range. If you turn softening right
down and strength right up and particles explode out of the core, this inequality is why. More substeps
(a smaller $\Delta t$) or more softening fix it.

Tools set the signs: attract is $(+s, 0)$, repel $(-s, 0)$, swirl $(\text{pull}\cdot s,\ s)$ as (radial, swirl)
strengths. Holding Shift flips the radial sign for attract and repel, and the swirl direction for swirl.

## Orbits and the galaxy presets

For a circular orbit of radius $r$ the attractor has to supply the centripetal acceleration:

$$
\frac{v^2}{r} = \frac{s}{r^k}
\quad\Rightarrow\quad
v_{circ} = \sqrt{s\,r^{\,1-k}}
$$

At $k = 1$ the radius drops out: $v_{circ} = \sqrt{s}$ at every distance. That is a **flat rotation curve**,
the same shape astronomers measure for real spiral galaxies (where dark matter makes it flat).

So the seed shader's spin is a *constant tangential speed*, not a rigid rotation:

$$
\mathbf v_0 = \text{spin}\cdot\frac{\hat{\mathbf y}\times\mathbf p}{|\hat{\mathbf y}\times\mathbf p|}
$$

(faded to zero within $0.05R$ of the axis, where the direction is undefined). Set spin to $\sqrt{s}$ of a pin at
the origin and the whole disc orbits stably. The Galaxy preset uses $s = 1$, spin $= 1$. Black hole uses
$s = 1.5$, spin $= 1.2 \approx \sqrt{1.5}$, so the disc keeps its shape while it winds up. Softening lowers
the speed near the centre:
$v_{circ}^2 = s\,r^2 / (r^2 + \varepsilon^2)^{(k+1)/2}$. That is why the bulge orbits more slowly and smears
into streaks.

Because $v_{circ}$ doesn't depend on $r$, the angular speed $v/r$ does: inner particles lap outer ones. The
three spiral arms therefore wind up over time (the winding problem of real galaxies), which is most of what
makes these presets fun to watch.

## Swirl

The swirl term is $\mathbf a_{swirl} = w\,(\hat{\mathbf n} \times \mathbf d)\,/\,(|\mathbf d|^2 + \varepsilon^2)^{(k+1)/2}$,
with the same falloff as the pull. Since $|\hat{\mathbf n}\times\mathbf d| = |\mathbf d_\perp|$, the distance
from the axis, it is a vortex around the line through the attractor along $\hat{\mathbf n}$. For the cursor,
$\hat{\mathbf n}$ is the camera's forward direction, so the swirl spins in the screen plane. For pins it is
world up.

A pure vortex only adds tangential speed, and fast tangential motion flings particles outward. The swirl tool
therefore mixes in a radial pull ("swirl pull", 0.3 by default) that bends them back into a whirlpool.

## Turbulence: divergence-free noise

`src/sim/noise.wgsl`

Turbulence is an acceleration field built from simplex noise $n$. Pushing particles along a noise gradient
$\nabla n$ makes them pile up at the noise maxima, because a gradient field has sinks. A field with no sinks
or sources has zero divergence. The cross product of two gradients has exactly that property:

$$
\mathbf f(\mathbf x) = \nabla n_1(\mathbf x) \times \nabla n_2(\mathbf x),
\qquad
\nabla\cdot(\nabla a \times \nabla b) = \nabla b\cdot(\nabla\times\nabla a) - \nabla a\cdot(\nabla\times\nabla b) = 0
$$

since the curl of a gradient is zero. Here $n_2$ is $n_1$ sampled at an offset position. This is "bitangent
noise". It costs two noise gradients where classic curl noise needs three, and the flow it produces is
incompressible: particles stream and fold like smoke instead of clumping.

The gradient is analytic, not finite-differenced. 3D simplex noise is a sum over the four corners of the
simplex containing $\mathbf x$, with $\mathbf x_i$ the offset to corner $i$ and $\mathbf g_i$ its pseudo-random
gradient:

$$
n = 105\sum_i m_i^4\,(\mathbf g_i\cdot\mathbf x_i), \qquad m_i = \max(0.5 - |\mathbf x_i|^2,\ 0)
$$

$$
\nabla n = 105\sum_i \left( m_i^4\,\mathbf g_i \;-\; 8\,m_i^3\,(\mathbf g_i\cdot\mathbf x_i)\,\mathbf x_i \right)
$$

The field is sampled at $\mathbf p\cdot f + (0, 0, t\cdot\text{speed})$, so the frequency $f$ sets the eddy
size and the slow drift along $z$ makes the pattern evolve. The offset wraps at 289, the period of the noise's
permutation polynomial, to keep float precision. The result is scaled by 0.35, which brings its typical
magnitude to about 1, so the turbulence slider reads as an acceleration.

The field is sampled once per frame rather than per substep: it changes too slowly for the difference to show.

## Flow fields: strange attractors and fluids

`src/sim/step.wgsl` (`fieldFlow`)

A flow field is a velocity $\mathbf w(\mathbf p)$, not a force. Particles are **carried** by it: the position
update becomes $\mathbf p \leftarrow \mathbf p + (\mathbf v + \mathbf w)\Delta t$, where $\mathbf v$ is the
particle's own velocity, which forces and drag still act on. With inertia instead, particles would overshoot
the attractor's thin sheets and leave. The velocity buffer stores $\mathbf v + \mathbf w$, so streaks and speed
colouring show the motion you see. The next frame subtracts $\mathbf w$ again before integrating.

**Strange attractors** are ODEs $\dot{\mathbf q} = F(\mathbf q)$ in their own units. Each is mapped into the scene
by an affine change of variables, $\mathbf q = k\,\mathbf p + \mathbf c$. That turns its velocity into
$\dot{\mathbf p} = F(\mathbf q)/k$, times a pace factor. $k$ and $\mathbf c$ fit each attractor into a radius of
about 1.5 around the origin, and the pace sets about one unit a second. Systems written with $z$ up are turned
so $z$ maps to the scene's $y$:

| Field | $F(\mathbf q)$ |
|---|---|
| Lorenz | $(10(y - x),\ x(28 - z) - y,\ xy - \tfrac83 z)$ |
| Thomas | $(\sin y - bx,\ \sin z - by,\ \sin x - bz)$, $b = 0.208186$ |
| Halvorsen | $\dot x = -1.4x - 4y - 4z - y^2$, and cyclically |
| Dadras | $(y - 3x + 2.7yz,\ 1.7y - xz + z,\ 2xy - 9z)$ |
| Aizawa | $((z - 0.7)x - 3.5y,\ 3.5x + (z - 0.7)y,\ 0.6 + 0.95z - \tfrac{z^3}{3} - (x^2 + y^2)(1 + 0.25z) + 0.1zx^3)$ |
| Rössler | $(-y - z,\ x + 0.2y,\ 0.2 + z(x - 5.7))$ |
| Chen | $(35(y - x),\ -7x - xz + 28y,\ xy - 3z)$ |
| Four-wing | $(0.2x + yz,\ 0.01x - 0.4y - xz,\ -z - xy)$ |

Far from its basin a polynomial field grows without limit, so $|\mathbf w|$ is capped at the max speed like any
other velocity.

**Vortex ring.** Fluid circulates around a ring of radius 1 in the $xz$ plane. In the meridian plane through a
particle, with $\mathbf d = (\rho - 1, y)$ its offset from the ring's core, the swirl is
$\mathbf d^\perp \cdot 0.9/(|\mathbf d|^2 + 0.04)$: a softened line vortex. A downward stream of 0.45 is added on top,
which is the ring's own drift seen from the ring. Smoke shows the ring as a doughnut with a stem.

**Flow past a sphere.** Outside a sphere of radius $a$, potential flow is a uniform stream plus a doublet:

$$
\mathbf w = U\hat{\mathbf x} - \frac{U a^3}{2 r^3}\left(3(\hat{\mathbf x}\cdot\hat{\mathbf r})\,\hat{\mathbf r} - \hat{\mathbf x}\right)
$$

At $r = a$ the radial part is zero, so nothing crosses the surface. It is fastest at the equator ($\tfrac32 U$),
and stops at the front and back. That formula has no meaning inside the sphere, and carried on there it gathers
every particle inside into one point. That is a disaster for the renderer: a million points added into a few
pixels serialise the blending, and frames take seconds. Inside, the flow is **Hill's spherical vortex** instead:

$$
\mathbf w = -\frac{3U}{2a^2}\left( (a^2 - x^2 - 2\varpi^2)\,\hat{\mathbf x} + x\,\boldsymbol\varpi \right)
$$

Here $\boldsymbol\varpi = (0, y, z)$ is the offset from the axis. At $r = a$ it equals the outside flow exactly, and
like it, it is divergence-free. Particles caught inside circle forever around a ring of radius $a/\sqrt2$,
instead of piling up. When the sphere collider is on, its size sets $a$.

## Home spring and drag: a damped oscillator

Each particle remembers a home position $\mathbf h$ on its seed shape. The home spring is Hooke's law
$\mathbf a = \kappa\,(\mathbf h - \mathbf p)$. Together with drag $c$, each particle is a damped harmonic oscillator:

$$
\ddot{\mathbf x} + c\,\dot{\mathbf x} + \kappa\,\mathbf x = 0,
\qquad \omega_0 = \sqrt{\kappa},\qquad \zeta = \frac{c}{2\sqrt{\kappa}}
$$

- $\zeta < 1$: underdamped. A disturbed shape wobbles back, overshooting with angular frequency
  $\omega_0\sqrt{1-\zeta^2}$.
- $\zeta = 1$: critically damped, the fastest return with no overshoot.
- $\zeta > 1$: overdamped, a slow creep home.

Elastic torus uses $\kappa = 6$, $c = 2.5$, so $\zeta \approx 0.51$. Poke it and it jiggles back with a period
of about 3 s. **Morph** rewrites only the home positions: with the spring on, every particle travels from where
it is to its new home, and that journey is the morph animation.

Drag alone also sets a terminal speed under a constant acceleration $g$: $v_\infty = g/c$. Sandbox's gravity
of 3 with drag 0.2 allows 15 units/s, under the 20 cap.

## Bounds

- **Wrap** (a periodic box of half size $L$): $\ p \leftarrow p - 2L\,\lfloor (p + L)/2L \rfloor$ per axis.
- **Bounce in a box**: clamp to $[-L, L]$, and multiply each velocity component that still points outward by $-e$
  (restitution).
- **Bounce in a sphere**: project onto the sphere and reflect the outward normal component,
  $\mathbf v \leftarrow \mathbf v - (1 + e)(\mathbf v\cdot\hat{\mathbf n})\,\hat{\mathbf n}$ when $\mathbf v\cdot\hat{\mathbf n} > 0$.
- **Respawn (sphere)**: a particle that leaves the sphere is born again at its source (see
  [lifetimes](#lifetimes-and-emitters)).

## Obstacles: signed distances

`src/sim/step.wgsl` (`obstacle`, `collide`)

Each obstacle is a signed distance function $s(\mathbf p)$: negative inside, with outward normal
$\hat{\mathbf n} = \nabla s$:

| Obstacle | $s(\mathbf p)$ |
|---|---|
| Floor at height $-h$ | $y + h$ |
| Sphere of radius $R$ | $|\mathbf p| - R$ |
| Torus, ring radius $R$ in the $xz$ plane, tube $0.3R$ | $\left|\mathbf p - R\,(\hat x_\rho, 0, \hat z_\rho)\right| - 0.3R$ |

After each substep's position update, a particle with $s < 0$ is moved back to the surface,
$\mathbf p \leftarrow \mathbf p - s\,\hat{\mathbf n}$. Then its velocity relative to the surface,
$\mathbf u = \mathbf v - \mathbf v_{surface}$, is split into a normal part $u_n = \mathbf u\cdot\hat{\mathbf n}$
and a tangential part. If $u_n < 0$ (moving in):

$$
\mathbf v \leftarrow \mathbf v_{surface} + (1 - \mu)(\mathbf u - u_n\hat{\mathbf n}) - e\,u_n\,\hat{\mathbf n}
$$

with friction $\mu$ and restitution $e$. Projecting onto the surface means even a fast particle never tunnels
through the floor, which is a half-space. A thin shape can still be crossed in one substep, if the particle
moves further than its thickness.

**The shield** is a sphere around the 3D cursor with $\mathbf v_{surface}$ set to the cursor's velocity. That
velocity is the change in cursor position per frame, smoothed with a 50 ms time constant. A still shield is a
wall, and a moving one shoves particles along with it. **Pinned shields** are the same spheres, standing still.

## Magnetic fields: the Boris push

`src/sim/step.wgsl` (`magneticField`)

A charged particle feels the Lorentz force $\mathbf a = q\,\mathbf v \times \mathbf B$ (charge per mass $q$). It
turns the velocity without changing the speed. Adding $q\,\mathbf v\times\mathbf B\,\Delta t$ the Euler way
lengthens $\mathbf v$ a little every step, so circles turn into outward spirals. The **Boris push**, the
standard integrator in plasma codes, applies the rotation exactly between two half kicks of the other forces:

$$
\mathbf v^- = \mathbf v + \mathbf a\,\tfrac{\Delta t}{2},\qquad
\mathbf t = q\mathbf B\,\tfrac{\Delta t}{2},\qquad
\mathbf v' = \mathbf v^- + \mathbf v^- \times \mathbf t,\qquad
\mathbf v^+ = \mathbf v^- + \mathbf v' \times \frac{2\mathbf t}{1 + |\mathbf t|^2}
$$

then $\mathbf v \leftarrow (\mathbf v^+ + \mathbf a\,\tfrac{\Delta t}{2})\,e^{-c\Delta t}$. The step from
$\mathbf v^-$ to $\mathbf v^+$ is a rotation about $\mathbf B$ by $2\arctan(|\mathbf t|)$, so $|\mathbf v^+| = |\mathbf v^-|$.
With $\mathbf B = 0$ it is the ordinary update.

Fields, with $\mathbf m$ the axis times the strength:

- **Uniform**: $\mathbf B = \mathbf m$. Particles circle the axis at the cyclotron frequency $q|\mathbf B|$,
  and with a velocity along it they trace helices.
- **Dipole** at the origin: $\mathbf B = (3(\mathbf m\cdot\hat{\mathbf r})\hat{\mathbf r} - \mathbf m)/r_s^3$,
  softened as $r_s^2 = r^2 + \epsilon^2$. The field lines converge at the poles, so particles spiralling along
  them get reflected back (a magnetic mirror) and bounce between the poles, the way the Van Allen belts trap
  charge. The Aurora preset puts a sphere obstacle in the middle as the planet.
- **Wire** along the axis through the origin: $\mathbf B = \mathbf m \times \mathbf r_\perp / (|\mathbf r_\perp|^2 + \epsilon^2)$,
  circling it and falling off as $1/r$.

Charge comes from each particle's random tag $u$: all $q = 1$ (same), $q = \pm1$ (mixed, so the two halves
turn opposite ways), or $q = 2u - 1$ (spread, so every radius of gyration appears).

## Lifetimes and emitters

`src/sim/step.wgsl` (end of `main`)

The velocity's spare fourth component holds an **age** that runs from 0 to 1 over the lifetime:
$\text{age} \mathrel{+}= \Delta t_{frame}/T$. At 1 the particle is born again. So is a particle that falls
within the event horizon of an attracting pin or the cursor, or that leaves "respawn" bounds. A respawn:

- seeds the random numbers with the particle index and the frame number, so every rebirth differs;
- places the particle at its source: its home, a small ball around the cursor, or a random pin;
- gives it the seed shape's spin, plus an emit velocity
  $s\cdot\text{normalize}\big(\text{mix}(\hat{\mathbf d}, \hat{\mathbf o}, k) + \sigma\,\hat{\mathbf r}\big)$.
  Here $\hat{\mathbf d}$ is the emit direction, $\hat{\mathbf o}$ points outward from the source, $k$ is the
  "outward" mix, and $\hat{\mathbf r}$ is a random direction scaled by the spread $\sigma$.

Ages start at 0 and stay 0 while lifetimes are off. The first time a lifetime applies, an age of exactly 0 is
replaced by a random one, so particles don't all expire together. Leaving them at 0 is about memory, not maths:
the GPU compresses buffers, and on the test machine random ages in an otherwise constant slot made the whole
step pass about 30% slower for a resting swarm (see [memory-bound](#why-the-simulation-is-memory-bound)).

In the renderer, a particle fades in over the first 10% of its life and out over the last 20%:
$\text{smoothstep}(0, 0.1, \text{age})\,(1 - \text{smoothstep}(0.8, 1, \text{age}))$. Without that, births
and deaths would pop.

## Particles that sense each other

`src/sim/field.wgsl`

A million particles make $5\times10^{11}$ pairs, so particles never look at each other. They are added up on a grid
of $n^3$ cells ($96^3$ by default) around the origin, and read back what the grid knows at their own position.

**Deposit.** Each particle belongs to the 8 cells around it with trilinear weights. Instead of 8 atomic adds, it
makes one, to a cell picked at random with those weights as the odds: right on average, and there are plenty of
particles to average over. The random numbers depend on the particle alone, so a resting swarm doesn't flicker.
Above a million particles, every $k$-th one stands for the rest. A 1-2-1 blur along each axis smooths the result
into a density $\rho$ (the whole swarm weighs 1) and a momentum density $\mathbf m$.

**Gravity** is the gradient of a potential that solves Poisson's equation with open space all around:

$$
\nabla^2\varphi = 4\pi\rho, \qquad \mathbf a = -G\,\nabla\varphi
$$

Relaxing a grid settles short distances quickly and long ones very slowly, so this starts coarse. The density is
halved down to $12^3$ cells, few enough to add up every pair exactly, which also gets the open boundary right. Then
each finer level interpolates the coarse potential and only relaxes its own fine detail, with red-black
Gauss-Seidel sweeps.

Interpolation needs one correction. Every fine centre sits a quarter of the way between coarse ones, where a
straight line misses a curve by $\tfrac12\cdot\tfrac14\cdot\tfrac34\,H^2\varphi''$ along each axis. The three axes
add up to the Laplacian, which is known, so with $H = 2h$ the error is exactly removable:

$$
\varphi_{\text{fine}} = \text{interpolated} - \tfrac38\,h^2\cdot 4\pi\rho
$$

Without it the sweeps spread the error out and gravity comes out 6% too weak. With it, the force of a uniform ball
is within about 2% of the exact answer. Outside the grid, the pull at its edge carries on falling as $1/r^2$.

**Pressure** pushes away from crowded places: $\mathbf a = -K\,\nabla\rho\,\big(1/(\rho + \rho_0) + 1/\rho_1\big)$. The
first term is an isothermal gas, with $\rho_0$ keeping lone particles calm. The second stiffens it at high density,
so a collapse stops before everything lands in a few pixels.

**Flocking** eases a particle toward the mean velocity around it, $\bar{\mathbf v} = \mathbf m / \rho$, and **cruising**
toward a set speed along its own heading. Both use the exact solution over a frame,
$\mathbf v \leftarrow \mathbf v + (\bar{\mathbf v} - \mathbf v)(1 - e^{-kt})$, so no rate is too high to be stable.

**Colliding galaxies** start in balance: at distance $r$ from the centre of its disc a particle moves at
$\sqrt{M(r)/r}$, with $M(r)$ the mass within $r$. The two discs approach at about half their escape speed, so they
swing past each other and fall back.

## Seed shapes: sampling

`src/sim/seed.wgsl`

Random numbers come from a PCG hash of the particle index and seed. Taking the top 24 bits and dividing by
$2^{24}$ keeps every value exactly representable as a float in $[0, 1)$.

- **Uniform direction:** $z = 2u_1 - 1$ and $\varphi = 2\pi u_2$. By Archimedes' hat-box theorem, the area of a
  sphere between two heights is proportional to their difference, so a uniform $z$ is uniform on the sphere.
- **Filled ball:** the volume inside radius $r$ grows as $r^3$, so $r = R\,u^{1/3}$. Using $r = Ru$ would
  crowd the centre.
- **Gaussian cloud:** Box–Muller, $g = \sqrt{-2\ln u_1}\,\cos(2\pi u_2)$, with $\sigma = R/2$.
- **Torus:** the tube cross-section is sampled uniformly in its disc ($\rho = 0.25R\sqrt u$), and both angles
  uniformly. That is not exactly uniform in volume: the true volume element carries a factor
  $(R_{major} + \rho\cos v)$, so the inner side of the ring is slightly denser than it should be. It reads as
  shading, so it stays.
- **Galaxy:** 15% of particles form a Gaussian bulge. The rest sit on three arms at angle
  $\theta = \tfrac{2\pi}{3}\,\text{arm} + 3.5\,t + \text{noise}/(1 + 3t)$, with $t = u^{1.3}$ the radial fraction.
  The angular spread narrows outward, and the disc gets thinner as $t$ grows.

**Fractals by the chaos game.** An iterated function system is a set of contractions $f_i$, and its attractor
is the one set $A = \bigcup_i f_i(A)$. Applying randomly chosen maps to any starting point converges to $A$
geometrically. After $n$ halvings the point is within $2^{-n}$ of the set, so 24 iterations land within float
precision, and each particle runs its own chain.
- **Sierpinski tetrahedron:** four maps $\mathbf p \mapsto (\mathbf p + \mathbf c_i)/2$, with $\mathbf c_i$ the
  corners of a regular tetrahedron on the unit sphere.
- **Fern:** Barnsley's four affine maps, with probabilities 0.01, 0.85, 0.07 and 0.07. Each also turns its copy
  about the stem (0.22, 0.6 and −0.6 rad), so the fronds spiral in 3D instead of lying flat.
- **Menger sponge:** a filled sponge reads as a fuzzy cube, because particles add their light. So particles sit
  on its *creases* instead. A cell of the level-2 sponge (9³ cells) is solid unless two of its base-3 digits are
  1 at some level. A particle picks a random solid cell, one of its faces that is open to the air, and one of
  that face's four edges. It keeps the edge only if the surface bends there: the neighbour along the edge is
  empty, or the surface steps up. Otherwise it tries again.

**Hopf fibration.** The Hopf map sends $S^3 \subset \mathbb C^2$ to $S^2$, and the points over each point of
$S^2$ form a great circle of $S^3$. A point on $S^2$ at polar angle $\eta$ and azimuth $\varphi$ has the fibre

$$
\mathbf x(\psi) = \left(\cos\tfrac\eta2\,e^{i(\psi + \varphi)},\ \sin\tfrac\eta2\,e^{i\psi}\right),\qquad \psi\in[0, 2\pi)
$$

Stereographic projection from $(0, 0, 0, 1)$, $\mathbf p = (x_1, x_2, x_3)/(1 - x_4)$, maps each fibre to a
circle in space, and any two circles are linked. The fibres over one latitude fill a torus, and four latitudes
give four nested tori. Base points are spaced 20 per latitude so each circle stays visible. Outer latitudes have
longer circles, so they get more particles.

**Möbius strip and Klein bottle** are parametric surfaces $\mathbf P(u, v)$. A uniform $(u, v)$ is not uniform on
the surface: the density goes as $1/|\mathbf P_u \times \mathbf P_v|$. On the narrow Möbius strip that factor
barely varies, so uniform parameters are fine there. It does crowd the Klein bottle's narrow neck, and
**rejection** fixes that: accept $(u, v)$ with probability $|\mathbf P_u \times \mathbf P_v|/J_{max}$, estimating
the partial derivatives by finite differences. $J_{max} \approx 4.15$ was measured. Six tries accept nearly every
particle, and the rare particle that fails all six keeps its last sample.

**Dotted sphere:** 800 points on a Fibonacci lattice, $z_k = 1 - (2k + 1)/N$ and $\varphi_k = k\cdot 2.39996$
(the golden angle, $\pi(3 - \sqrt5)$). That spreads them almost evenly with no seams. Each particle picks a
node and a small Gaussian offset from it.

**Implicit surfaces** are level sets $f(\mathbf q) = 0$:
- gyroid: $\sin x\cos y + \sin y\cos z + \sin z\cos x$
- Schwarz P: $\cos x + \cos y + \cos z$

Both are triply periodic minimal surfaces. A particle starts at a random point in a ball of radius 7 (about one
period) and takes five Newton steps along the gradient:

$$
\mathbf q \leftarrow \mathbf q - \frac{f(\mathbf q)\,\nabla f}{\max(|\nabla f|^2, 0.05)}
$$

This converges quadratically to the nearest sheet, and the floor on $|\nabla f|^2$ keeps the rare saddle point
from flinging a particle away. Projected points cluster slightly where sheets lie close together, which reads as
shading.

**Text and images** are sampled on the CPU (`src/sim/sample.ts`):
- Text is drawn with the display font onto a canvas. Every pixel with alpha above one half is a candidate.
- An image is scaled to at most 512 px, and each pixel weighs its luminance squared, so particles gather on
  the light.

Both draw 65 536 samples by inverse-CDF sampling: build the running sum of the weights and look up uniform
random numbers in it with a binary search. The GPU then picks a random sample per particle and jitters it
across its pixel. Each sample carries its pixel's colour packed into the bits of `w`, which the "image colours"
mode unpacks.

## Camera and the 3D cursor

`src/camera.ts`

The orbit camera sits on a sphere around its target, with yaw $\theta$, pitch $\phi$ and distance $d$:

$$
\mathbf e = \mathbf t + d\,(\cos\phi\sin\theta,\ \sin\phi,\ \cos\phi\cos\theta)
$$

Input moves a *goal* pose, and the rendered pose eases toward it with
$x \leftarrow x + (x_{goal} - x)(1 - e^{-\Delta t/\tau})$. That is frame-rate independent exponential
smoothing with time constant $\tau$ (the damping setting). Panning moves the target by
$2d\tan(\text{fov}/2)/H$ world units per pixel, so the point under the mouse stays under the mouse.

**The 3D cursor** is a ray–plane intersection. The mouse's NDC position $(x, y)$ is unprojected through
$(PV)^{-1}$ at the far plane, $z = 1$, then divided by $w$. That gives a ray from the eye with direction
$\hat{\mathbf r}$. The cursor plane faces the camera, $\hat{\mathbf f}$ (forward) is its normal, and it lies at
distance $d + \delta$ from the eye, where $\delta$ is the cursor depth. So:

$$
\mathbf c = \mathbf e + \hat{\mathbf r}\,\frac{d + \delta}{\hat{\mathbf r}\cdot\hat{\mathbf f}}
$$

Because the plane passes through the orbit target, a depth of 0 means "at the centre of what you're looking at",
however far you zoom.

**Views** are poses $(\theta, \phi, d, \mathbf t)$: they're stored in links and presets, and reached by gliding.
A glide temporarily replaces the damping's time constant with its own. Before it starts, the goal yaw is moved by
whole turns to within $\pi$ of the current one, so the camera takes the short way round however long it has
auto-rotated.

**Focus** (double-click) moves the target to the 3D cursor $\mathbf c$ without moving the eye. The new pose is
read off the offset $\mathbf e - \mathbf c$: $d = |\mathbf e - \mathbf c|$,
$\theta = \operatorname{atan2}(e_x - c_x, e_z - c_z)$ and $\phi = \arcsin((e_y - c_y)/d)$. Orbiting then
circles the point you clicked.

**Framing the swarm** (Z) needs its size, so the centroid pass also sums $|\mathbf p|^2$. The RMS radius is
$\sigma = \sqrt{\langle|\mathbf p|^2\rangle - |\langle\mathbf p\rangle|^2}$, and samples are clamped to
$|p_i| \le 100$ so a few escapees can't blow it up. A sphere of radius $r = 1.5\sigma$ just fits a cone of
half-angle $\alpha$ at distance $d = r/\sin\alpha$, with $\alpha$ half the narrower of the two fields of view.

**The tour** adds slow drifts on top of the pose, so input still works:
- yaw turns at $0.12\,s$ rad/s;
- pitch gains $0.32\sin(0.23\,t)$;
- distance is scaled by $e^{0.28\sin(0.17\,t + 1.3)}$.

The two frequencies are unrelated, so the path (a Lissajous figure) takes a long time to repeat. The drift's
strength eases in and out with a 1.5 s time constant, so turning the tour on or off never jumps.

## Drawing particles

`src/render/particles.wgsl`

The vertex shaders read positions and velocities straight from the simulation's storage buffers. There are no
vertex buffers, and nothing is copied.

- **Points** are 1 device pixel each (WebGPU points have no size).
- **Sprites** are camera-facing quads of world radius $r$. Their radius in pixels is
  $r_{px} = r\,P_{11}\,\tfrac{H}{2}\,/\,z_{view}$, where $P_{11} = 1/\tan(\text{fov}/2)$. Below
  $r_{min} = 1.25$ px they would shimmer, so they are grown to $r_{min}$ and dimmed by the area ratio
  $(r_{px}/r_{min})^2$, which keeps the light they add constant. The profile is $(1 - \rho^2)^2$ on the unit disc.
- **Streaks** run from $\mathbf p$ back to $\mathbf p - \mathbf v T$ in screen space, with half width $w$, and
  extend by $w$ past both ends so a slow particle is a round dot. Like motion blur, a streak spreads the
  particle's light over its length: its brightness is scaled by $2w / (L + 2w)$ for a screen length of $L$ pixels.

**Brightness is normalized** so changing the count or the display changes detail, not exposure:

$$
I_{eff} = I \cdot \frac{2^{20}}{N} \cdot s^2 \quad(\text{points only})
$$

Here $s$ is device pixels per CSS pixel. With twice the pixel density, a 1 px point covers a quarter of the
area, so it gets four times the intensity.

Colour comes from a three-stop gradient evaluated at speed $|\mathbf v|/R$, depth
$\tfrac12 + (|\mathbf p - \mathbf e| - d)/R$, cursor distance $|\mathbf p - \mathbf c|/R$, or a per-particle
random tag, with $R$ the colour range. "Direction" maps $\hat{\mathbf v}$ to RGB as $\hat{\mathbf v}/2 + 1/2$.
Every particle's brightness is also scaled by $0.6 + 0.8\,\text{tag}$, which reads as texture.

## Light, shadow and occlusion

`src/sim/field.wgsl` (`shade`), `src/render/particles.wgsl` (`lighting`)

The density grid also says how much swarm lies between two points. By Beer and Lambert's law, the share of light
that gets through is

$$
T = \exp\!\Big(-\sigma \int \rho\,ds\Big)
$$

For each cell of a half-size grid, 24 steps toward the light give the shadow and 24 toward the eye the occlusion.
Particles look both up. Occlusion is what makes a cloud look solid: additive light can't cover anything, but a
particle deep behind others now sends less of its light to the eye, and nothing needs sorting.

A cloud passes on more light than it throws back. The Henyey-Greenstein phase function with $g = 0.35$, scaled to
average 1, makes thin edges glow when the light is behind them:

$$
p(\theta) = \frac{1 - g^2}{(1 + g^2 - 2g\cos\theta)^{3/2}}
$$

A lamp or a star fades as $1.15/(0.15 + r^2)$: an inverse square that stays finite at the source.

## Depth of field

`src/render/particles.wgsl` (`blurRadius`)

A thin lens with aperture $A$, focused at distance $f$, images a point at depth $z$ as a disc. In world units at
the point's own depth, that disc's radius is

$$
r_{coc} = A\,\frac{|z - f|}{f}
$$

Sprites and streaks grow to $\max(r, r_{coc})$, capped at 40 px. A point spread over a larger disc carries the
same light, so its brightness is scaled by $(r/r_{coc})^2$. Out-of-focus particles become faint, wide discs, as
in a photograph. Points can't grow, so with depth of field on they are drawn as sprites at the 1.25 px minimum
radius, divided by that sprite's integrated profile, $\int (1 - \rho^2)^2 = \tfrac\pi3 r^2$. Then switching
depth of field on changes the sharpness but not the brightness: measured mean brightness differs by under 1%.

The focus distance is the camera distance plus the focus offset. So focus follows the orbit target, and a
double-click focuses the camera *and* the lens on the point you clicked.

## Trails

`src/render/post.wgsl`

The image accumulates in a half-float HDR texture. The tonemap pass, while it draws the screen, also writes a
faded copy of the accumulation buffer for the next frame (into a second render target):

$$
A_{n+1} = \max(d\,A_n - \epsilon,\ 0) + \text{particles}_{n+1}
$$

- A particle that stays still converges to brightness $I/(1 - d)$, the geometric series. That is why long
  trails need a lower intensity.
- The trail setting is the decay over a 60th of a second. A frame that took $t$ seconds uses $d^{60t}$, so a
  trail lasts as long on a 144 Hz display as on a 60 Hz one. Its half-life is $\ln\tfrac12 / \ln d$ of those
  60ths: 3 at $d = 0.8$, 23 at 0.97, 46 at 0.985 (0.77 s).
- $\epsilon = 0.0015$ is there because of half precision. fp16 has a 10-bit mantissa, so values are spaced
  about $2^{-10}$ apart relative to their size. When $d$ is close to 1, $d\cdot A$ rounds back to $A$ for small
  $A$, and faint trails would never fade. Subtracting $\epsilon$ guarantees they reach zero.

"Clear on orbit" sets $d = 0$ while the camera moves, because accumulated pixels belong to the old viewpoint.

On its own, a change of $d$ would change the brightness too: at $d = 0.9$ a still picture is ten times brighter than
one frame of it. So each frame's particles are scaled by $(1 - d_{\text{last}})/(1 - d)$, where $d_{\text{last}}$ is the
decay the previous frame really got. That adds what the last frame lost, and the picture settles at $I/(1 - d)$ at
any frame rate, while orbiting too. A frame drawn without trails also gets $\epsilon/(1 - d)$ taken off, which is
what the fade would have cost it by then.

Points and streaks have a width in pixels, while the swarm grows with the window. Their intensity is scaled by the
window height squared (1 at 860 CSS pixels), so a phone isn't blown out and a large monitor isn't dim.

## Bloom and tonemapping

**Prefilter** with a soft threshold $T$ and knee $K = T/2$, on brightness $b = \max(r, g, b)$:

$$
s = \frac{\operatorname{clamp}(b - T + K,\ 0,\ 2K)^2}{4K},
\qquad
\mathbf c' = \mathbf c\cdot\frac{\max(s,\ b - T)}{\max(b,\ 10^{-5})}
$$

The quadratic ramp around $T$ avoids the hard edge a plain `max(b - T, 0)` would draw around bright regions.

**Downsample** with the 13-tap filter from Jimenez, "Next Generation Post Processing in Call of Duty: Advanced
Warfare" (SIGGRAPH 2014). The weights are 0.125 for the centre, 0.125 for each of the four inner diagonal taps,
0.0625 for each outer edge tap and 0.03125 for each outer corner; they sum to 1. It is a cheap, nearly
alias-free box blur. **Upsample** with a 3×3 tent (weights 1-2-1 over 16) and add each level onto the next
larger one, so each mip contributes a wider blur. The final image is $\mathbf c = A + \text{bloom}\cdot I_{bloom}$.

**Tonemap** with Narkowicz's fit of the ACES filmic curve:

$$
f(x) = \frac{x\,(2.51x + 0.03)}{x\,(2.43x + 0.59) + 0.14}
$$

This compresses unbounded HDR values into $[0, 1]$ with a gentle shoulder: dense cores saturate toward white
instead of clipping to flat colour. The result is encoded with the sRGB transfer function
($12.92c$ below $0.0031308$, otherwise $1.055c^{1/2.4} - 0.055$), because the canvas format is not sRGB.
Interleaved gradient noise of up to half a level is added before the screen rounds to 8 bits, so dim glows don't
show as bands.

## Why the simulation is memory-bound

Each particle per frame reads position and velocity (32 bytes), plus home (16) when the spring is on, and writes
position and velocity (32). That is 64–80 bytes. At 4M particles that is 256–320 MB per frame.

On an Intel Arc 140V the measured simulation time at 4M is about 3.2 ms, around 100 GB/s, close to what its
LPDDR5X memory can deliver. The arithmetic (a few attractors, a clamp, a bounds test) is nearly free next to
that traffic. That is why:

- substeps loop in registers instead of running as separate passes,
- the home buffer is read only when the home spring is on,
- optional physics (flow fields, magnetism, obstacles, lifetimes) is compiled into separate pipeline variants
  with WGSL `override` constants, so code that is off doesn't hold registers,
- the next speed-up would be packing state into half precision (`f16`), not cheaper maths.

The bytes moved depend on the data, not only the count. The GPU compresses memory losslessly, so a buffer full
of zeros or repeats moves faster than one full of noise. At 4M particles, a resting swarm steps in about 1.4 ms
and a moving one in about 2.7 ms. Writing random ages into the velocity's spare component, which is otherwise 0,
cost a resting swarm 0.5 ms. That is why ages stay 0 until lifetimes are on.

With the swarm moving, every new physics feature costs little. On the Galaxy preset at 4M:
- every feature off: 2.72 ms;
- a magnetic field, an obstacle, the shield, lifetimes or a flow, each on its own: 2.7–3.0 ms;
- all of them at once: 2.9 ms.

The **follow** mode's centroid uses a strided sample of 16 384 particles. Each workgroup sums its 256 in shared
memory with a tree reduction ($\log_2 256 = 8$ steps), and the CPU adds the 64 partial sums. That is enough to
track the swarm without reading 16M positions back.
