import { mat4, vec3, type Vec3 } from 'wgpu-matrix';

const UP = vec3.fromValues(0, 1, 0);
const PITCH_LIMIT = 1.54;
/** Radians of orbit per pixel of drag. */
const ORBIT_GAIN = 0.005;

interface Pose {
  target: Vec3;
  yaw: number;
  pitch: number;
  distance: number;
}

/** Camera motion held down on keys or buttons. Each axis is -1, 0 or 1. */
export interface Drive {
  /** Move the camera right (orbit, or slide with `pan`). */
  x: number;
  /** Move the camera up. */
  y: number;
  /** Move in toward the target. */
  zoom: number;
  pan: boolean;
}

/** A saved camera pose: yaw, pitch, distance, then the orbit target's x, y and z. */
export type View = [number, number, number, number, number, number];

export const HOME_VIEW: View = [0.6, 0.35, 4.5, 0, 0, 0];
/** Facing the xy plane straight on, for text and images. */
export const FRONT_VIEW: View = [0, 0, 4, 0, 0, 0];

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
/** An angle wrapped into [-π, π], so easing toward it turns the short way round. */
const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const poseOf = (v: View): Pose => ({
  target: vec3.create(v[3], v[4], v[5]),
  yaw: v[0],
  pitch: clamp(v[1], -PITCH_LIMIT, PITCH_LIMIT),
  distance: clamp(v[2], 0.05, 500),
});

export interface CameraFrame {
  damping: number;
  autoRotate: number;
  /** Cinematic tour speed; 0 is off. */
  tour: number;
  fovDeg: number;
  aspect: number;
}

/**
 * Orbit camera. Input moves a goal pose; the rendered pose eases toward it, so motion is
 * damped. `moving` reports whether the rendered pose changed this frame.
 */
export class OrbitCamera {
  readonly eye = vec3.create();
  readonly forward = vec3.create();
  readonly right = vec3.create();
  readonly up = vec3.create();
  readonly view = mat4.identity();
  readonly proj = mat4.identity();
  readonly viewProj = mat4.identity();
  moving = false;
  /** Seconds since the camera was last steered (follow, auto-rotate and the tour don't count). */
  idle = Infinity;
  /** Distance from the eye to the orbit target, tour drift included. */
  distance = HOME_VIEW[2];

  private pose = poseOf(HOME_VIEW);
  private goal = poseOf(HOME_VIEW);
  private fovY = (50 * Math.PI) / 180;
  private aspect = 1;
  /** While above 0, the time constant of a programmatic move (it replaces the damping). */
  private glide = 0;
  private tourMix = 0;
  private tourTime = 0;
  private readonly invViewProj = mat4.identity();

  /** The point the camera orbits around. */
  get target(): Vec3 {
    return this.pose.target;
  }

  /** Marks the camera as steered by hand, which also ends a glide. */
  private steer(): void {
    this.idle = 0;
    this.glide = 0;
  }

  /** Turns the camera around the target, in radians. */
  rotate(yaw: number, pitch: number): void {
    this.steer();
    this.goal.yaw += yaw;
    this.goal.pitch = clamp(this.goal.pitch + pitch, -PITCH_LIMIT, PITCH_LIMIT);
  }

  /** Orbits by a screen-space drag, turning the scene the way the mouse moves. */
  orbit(dx: number, dy: number): void {
    this.rotate(-dx * ORBIT_GAIN, dy * ORBIT_GAIN);
  }

  /** Moves the target across the view, in view heights. */
  slide(right: number, up: number): void {
    this.steer();
    const height = 2 * this.goal.distance * Math.tan(this.fovY / 2);
    vec3.addScaled(this.goal.target, this.right, right * height, this.goal.target);
    vec3.addScaled(this.goal.target, this.up, up * height, this.goal.target);
  }

  /** Pans by a screen-space drag, so the point under the mouse stays under the mouse. */
  pan(dx: number, dy: number, viewportHeight: number): void {
    this.slide(-dx / viewportHeight, dy / viewportHeight);
  }

  /** Multiplies the distance to the target: below 1 zooms in. */
  zoomBy(factor: number): void {
    this.steer();
    this.goal.distance = clamp(this.goal.distance * factor, 0.05, 500);
  }

  /** Zooms by a wheel delta in pixels. */
  zoom(delta: number): void {
    this.zoomBy(Math.exp(delta * 0.0015));
  }

  /** Applies held-down motion for one frame. */
  drive({ x, y, zoom, pan }: Drive, dt: number): void {
    if (pan) {
      if (x || y) this.slide(x * 0.6 * dt, y * 0.6 * dt);
    } else if (x || y) {
      this.rotate(x * 1.4 * dt, y * 1.0 * dt);
    }
    if (zoom) this.zoomBy(Math.exp(-zoom * 1.2 * dt));
  }

  /**
   * Glides round to look at the target from one side of a world axis (0 = x, 1 = y, 2 = z).
   * Asking for the view it already has turns it round to the opposite side.
   */
  lookFrom(axis: number, sign: number): void {
    const g = this.goal;
    const quarter = Math.PI / 2;
    const view = (s: number) => ({
      // Top and bottom views keep the nearest square-on heading.
      yaw: axis === 0 ? s * quarter : axis === 2 ? (s > 0 ? 0 : Math.PI) : Math.round(g.yaw / quarter) * quarter,
      pitch: axis === 1 ? s * PITCH_LIMIT : 0,
    });
    let v = view(sign);
    if (Math.abs(wrap(v.yaw - g.yaw)) < 1e-3 && Math.abs(v.pitch - g.pitch) < 1e-3) v = view(-sign);
    this.setPose([v.yaw, v.pitch, g.distance, g.target[0], g.target[1], g.target[2]], 0.18);
    this.idle = 0;
  }

  /** Eases the orbit target toward a point (follow mode). */
  follow(point: ArrayLike<number>, dt: number): void {
    vec3.lerp(this.goal.target, point, 1 - Math.exp(-dt * 2), this.goal.target);
  }

  /** The pose the camera is heading to, rounded for a URL. */
  getPose(): View {
    const g = this.goal;
    const r = (x: number) => Math.round(x * 1000) / 1000;
    return [r(wrap(g.yaw)), r(g.pitch), r(g.distance), r(g.target[0]), r(g.target[1]), r(g.target[2])];
  }

  /**
   * Glides to a pose (a glide of 0 jumps there). The yaw takes the short way round, however
   * long auto-rotate has run.
   */
  setPose(view: View, glide = 0.3): void {
    const goal = poseOf(view);
    goal.yaw = this.pose.yaw + wrap(goal.yaw - this.pose.yaw);
    this.goal = goal;
    this.glide = glide;
    if (glide <= 0) this.pose = { ...goal, target: vec3.clone(goal.target) };
  }

  reset(): void {
    this.setPose(HOME_VIEW);
    this.idle = 0;
  }

  /** Orbits around `point` from where the eye is now: the view turns to it, the eye stays. */
  focusOn(point: ArrayLike<number>): void {
    const d = vec3.subtract(this.eye, point);
    const dist = Math.max(vec3.length(d), 0.05);
    this.setPose([
      Math.atan2(d[0], d[2]),
      Math.asin(clamp(d[1] / dist, -1, 1)),
      dist,
      point[0],
      point[1],
      point[2],
    ]);
  }

  /** Centres a sphere in the view and backs off until it fits the narrower field of view. */
  frameSphere(center: ArrayLike<number>, radius: number): void {
    const fovX = 2 * Math.atan(Math.tan(this.fovY / 2) * this.aspect);
    const half = Math.min(this.fovY, fovX) / 2;
    const g = this.goal;
    this.setPose([g.yaw, g.pitch, radius / Math.sin(half), center[0], center[1], center[2]], 0.45);
  }

  update(dt: number, f: CameraFrame): void {
    const p = this.pose;
    const g = this.goal;
    this.idle += dt;
    g.yaw += (f.autoRotate + 0.12 * f.tour) * dt;
    const tau = this.glide > 0 ? this.glide : f.damping;
    const k = tau > 0 ? 1 - Math.exp(-dt / tau) : 1;
    const before = [p.yaw, p.pitch, p.distance, p.target[0], p.target[1], p.target[2]];
    p.yaw += (g.yaw - p.yaw) * k;
    p.pitch += (g.pitch - p.pitch) * k;
    p.distance += (g.distance - p.distance) * k;
    vec3.lerp(p.target, g.target, k, p.target);
    const angular = Math.abs(p.yaw - before[0]) + Math.abs(p.pitch - before[1]);
    const linear = (Math.abs(p.distance - before[2]) + vec3.distance(p.target, before.slice(3))) / p.distance;
    const settling = angular > 1e-4 || linear > 1e-4;
    if (!settling) this.glide = 0;

    // The tour drifts pitch and distance on slow, unrelated sines (a Lissajous path) on top of
    // the pose, so input still works. Its strength eases in and out, so toggling never jumps.
    const tourWas = this.tourMix;
    this.tourMix += ((f.tour > 0 ? 1 : 0) - this.tourMix) * (1 - Math.exp(-dt / 1.5));
    if (this.tourMix < 1e-3 && f.tour <= 0) this.tourMix = 0;
    this.tourTime += dt * Math.max(f.tour, 0.2);
    const t = this.tourTime;
    const pitch = clamp(p.pitch + this.tourMix * 0.32 * Math.sin(0.23 * t), -PITCH_LIMIT, PITCH_LIMIT);
    const distance = p.distance * Math.exp(this.tourMix * 0.28 * Math.sin(0.17 * t + 1.3));
    this.moving = settling || this.tourMix > 0 || tourWas > 0;
    this.distance = distance;

    this.fovY = (f.fovDeg * Math.PI) / 180;
    this.aspect = f.aspect;
    const cp = Math.cos(pitch);
    vec3.set(cp * Math.sin(p.yaw), Math.sin(pitch), cp * Math.cos(p.yaw), this.eye);
    vec3.addScaled(p.target, this.eye, distance, this.eye);
    mat4.lookAt(this.eye, p.target, UP, this.view);
    mat4.perspective(this.fovY, f.aspect, Math.max(distance * 0.002, 1e-3), distance * 50 + 100, this.proj);
    mat4.multiply(this.proj, this.view, this.viewProj);
    mat4.inverse(this.viewProj, this.invViewProj);
    vec3.normalize(vec3.subtract(p.target, this.eye, this.forward), this.forward);
    vec3.normalize(vec3.cross(this.forward, UP, this.right), this.right);
    vec3.cross(this.right, this.forward, this.up);
  }

  /**
   * The 3D cursor: where the mouse ray meets a plane facing the camera, `depth` beyond the
   * orbit target (negative depth is nearer the camera).
   */
  cursorPoint(ndcX: number, ndcY: number, depth: number, out: Vec3): Vec3 {
    const far = vec3.transformMat4([ndcX, ndcY, 1], this.invViewProj);
    const dir = vec3.normalize(vec3.subtract(far, this.eye));
    const along = Math.max(this.distance + depth, this.distance * 0.05);
    const t = along / Math.max(vec3.dot(dir, this.forward), 1e-3);
    return vec3.addScaled(this.eye, dir, t, out);
  }

  /** Pixels per world unit at `depth` along the view direction, for screen-sized markers. */
  pixelsPerUnit(depth: number, viewportHeight: number): number {
    return viewportHeight / (2 * Math.max(depth, 1e-4) * Math.tan(this.fovY / 2));
  }
}
