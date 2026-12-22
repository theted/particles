import './styles/index.css';
import { vec3 } from 'wgpu-matrix';
import { FRONT_VIEW, HOME_VIEW, OrbitCamera, type View } from './camera';
import { Chrome } from './chrome';
import { CanvasGuard } from './gpu/canvas-guard';
import { initGpu, showError } from './gpu/device';
import { GpuTimer } from './gpu/timer';
import { Input, type Actions } from './input';
import { Navigator } from './navigator';
import {
  applyPreset,
  COUNTS,
  COLOR_MODES,
  CYCLE_SHAPES,
  fromHash,
  makeDefaults,
  matchPreset,
  MAX_PINS,
  PALETTES,
  PRESETS,
  SHAPE_IMAGE,
  SHAPE_TEXT,
  SHIELD_TOOL,
  toHash,
  TOOL_NAMES,
  viewOf,
  type Pin,
} from './params';
import { Renderer, type Marker } from './render/draw';
import { fieldNeeds } from './sim/field';
import { ParticleSystem } from './sim/particles';
import { imageSamples, loadTextFont, textSamples } from './sim/sample';
import { countLabel, stats, Ui } from './ui';

// sRGB copies of --tool-attract, --tool-repel, --tool-swirl and --tool-shield in styles/tokens.css.
const TOOL_COLORS: [number, number, number][] = [
  [0.572, 0.79, 1.0],
  [0.965, 0.426, 0.402],
  [0.724, 0.585, 0.963],
  [0.408, 0.844, 0.63],
];
const PIVOT_COLOR: [number, number, number] = [0.92, 0.95, 1.0];

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

function rotateY(p: { x: number; y: number; z: number }, angle: number) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: p.x * c + p.z * s, y: p.y, z: -p.x * s + p.z * c };
}

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function main() {
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const gpu = await initGpu(canvas);
  const { device, context } = gpu;

  const counts = COUNTS.filter((n) => n <= gpu.maxParticles);
  const validCount = (n: number) => (counts.includes(n) ? n : counts.filter((c) => c <= n).pop() ?? counts[0]);

  const params = makeDefaults();
  const linkView = fromHash(params, location.hash);
  params.sim.count = validCount(params.sim.count);

  const camera = new OrbitCamera();
  const particles = new ParticleSystem(device, params.sim.count);
  const sampled = (shape: number) => shape === SHAPE_TEXT || shape === SHAPE_IMAGE;
  // An image never travels in a link, so a link to one falls back to the sphere.
  if (params.shape.shape === SHAPE_IMAGE) params.shape.shape = 0;
  if (params.shape.shape === SHAPE_TEXT) {
    await loadTextFont();
    camera.setPose(FRONT_VIEW, 0);
  } else {
    void loadTextFont();
  }
  if (linkView) camera.setPose(linkView, 0);

  /** What the samples buffer holds: 'text:…' or 'image:…'. */
  let samplesKey = '';
  /** Fills the samples buffer for a text shape. False for an image shape with no image loaded. */
  function prepareSamples(shape: number): boolean {
    if (shape === SHAPE_TEXT) {
      const key = `text:${params.shape.text}`;
      if (samplesKey !== key) {
        const s = textSamples(params.shape.text);
        particles.setSamples(s.points, s.pixel);
        samplesKey = key;
      }
    }
    return shape !== SHAPE_IMAGE || samplesKey.startsWith('image:');
  }
  prepareSamples(params.shape.shape);
  particles.seed(params.shape, false);
  const renderer = new Renderer(device, gpu.format);
  const guard = new CanvasGuard(canvas, device, context, gpu.format);
  const timer = gpu.timestamps ? new GpuTimer(device) : undefined;

  const cursor = vec3.create();
  const lastCursor = vec3.create();
  const cursorVel = vec3.create();
  let cursorWasOn = false;
  let frameNumber = 0;
  let simTime = 0;
  let pinAngle = 0;
  let stepOnce = false;
  /** The auto-rotate speed that A turns back on. */
  let spin = params.camera.autoRotate || 0.15;
  /** The renderer's size, which the canvas guard may have made smaller than asked. */
  let bufferWidth = 0;
  let bufferHeight = 0;
  /** Drawing-buffer pixels per CSS pixel: devicePixelRatio times the resolution setting, less any shrink. */
  let pixelScale = 1;
  /** The canvas's shape on the page, which a stretched drawing buffer may not share. */
  let aspect = 1;
  let toldScrambled = false;
  let photo = false;
  /** The preset last loaded, or -1 for settings that came from a link or a file. */
  let presetIndex = -1;
  /** Frame the swarm once this many centroid measurements have completed (0: not waiting). */
  let frameAfter = 0;
  /** The tour speed V turns back on. */
  let lastTour = 1;
  let tourClock = 0;
  let cameraWasMoving = false;

  // The text only matters while the shape is Text: editing it otherwise reseeds nothing.
  const shapeKey = () =>
    JSON.stringify({ ...params.shape, morph: null, cycle: null, text: params.shape.shape === SHAPE_TEXT ? params.shape.text : null });
  let seededShape = shapeKey();
  let seededKind = params.shape.shape;
  // Auto morph walks the homes through the shapes without touching params.
  let morphShape = params.shape.shape;
  let morphClock = 0;

  /** Seeds the shape in params (homes only for a morph). Text and images turn to face the camera. */
  function seedShape(homeOnly: boolean) {
    if (!prepareSamples(params.shape.shape)) {
      params.shape.shape = 0;
      ui.refresh();
      chrome.toast('Load an image first (Shape, Load image). Images are not saved in links.', 3600);
    }
    if (sampled(params.shape.shape) && !sampled(seededKind)) camera.setPose(FRONT_VIEW);
    particles.seed(params.shape, homeOnly);
    seededShape = shapeKey();
    seededKind = params.shape.shape;
    morphShape = params.shape.shape;
    morphClock = 0;
  }

  function reseed() {
    seedShape(false);
  }

  /** Brings the GPU side in line with params: buffer size and seed shape. */
  function sync() {
    params.sim.count = validCount(params.sim.count);
    if (params.sim.count !== particles.count) {
      particles.allocate(params.sim.count);
      reseed();
      chrome.toast(`${countLabel(params.sim.count)} particles`);
    } else if (shapeKey() !== seededShape) {
      seedShape(params.shape.morph);
    }
    stats.pins = params.pins.list.length;
  }

  function markPreset() {
    const match = matchPreset(params);
    if (match >= 0) presetIndex = match;
    chrome.setPreset(presetIndex, match < 0);
  }

  let hashTimer = 0;
  function writeHash() {
    const hash = toHash(params, camera.getPose(), HOME_VIEW);
    history.replaceState(null, '', location.pathname + location.search + (hash ? `#${hash}` : ''));
    markPreset();
  }
  function scheduleHash() {
    clearTimeout(hashTimer);
    hashTimer = window.setTimeout(writeHash, 300);
  }
  function changed() {
    sync();
    scheduleHash();
  }

  /** Loads settings, then glides the camera to `view` if one is given. */
  function loadPatch(patch: unknown, index: number, message: string, tweak?: () => void, view?: View) {
    applyPreset(params, patch as never);
    tweak?.();
    presetIndex = index;
    sync();
    reseed();
    simTime = 0;
    pinAngle = 0;
    if (view) camera.setPose(view, 0.6);
    ui.refresh();
    changed();
    markPreset();
    chrome.toast(message);
  }

  const actions: Actions = {
    togglePause() {
      params.sim.paused = !params.sim.paused;
      ui.refresh();
      changed();
    },
    stepOnce() {
      if (!params.sim.paused) actions.togglePause();
      stepOnce = true;
    },
    reseed,
    morph() {
      seedShape(true);
      if (params.forces.homeSpring === 0) chrome.toast('Morph moves the home shape. Raise the home spring to see particles travel.', 3200);
    },
    toggleUi: () => chrome.setUi(!chrome.uiVisible),
    toggleHelp: () => chrome.setHelp(!chrome.helpVisible),
    dismiss() {
      if (!chrome.uiVisible) chrome.setUi(true);
      else if (chrome.helpVisible) chrome.setHelp(false);
    },
    toggleFullscreen() {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (!document.fullscreenEnabled) chrome.toast('This browser has no full screen for pages');
      else document.documentElement.requestFullscreen().catch(() => chrome.toast('Full screen was refused'));
    },
    toggleFollow() {
      params.camera.follow = !params.camera.follow;
      ui.refresh();
      changed();
    },
    toggleAutoRotate() {
      const c = params.camera;
      if (c.autoRotate) spin = c.autoRotate;
      c.autoRotate = c.autoRotate ? 0 : spin;
      ui.refresh();
      changed();
      chrome.toast(c.autoRotate ? 'Auto-rotate on' : 'Auto-rotate off');
    },
    resetCamera: () => camera.reset(),
    focus() {
      camera.focusOn(cursor);
      scheduleHash();
    },
    frameSwarm() {
      // Measure the swarm (the next readback that completes), then frame it.
      frameAfter = particles.measurements + 1;
    },
    toggleTour() {
      const c = params.camera;
      if (c.tour > 0) [lastTour, c.tour] = [c.tour, 0];
      else c.tour = lastTour;
      ui.refresh();
      changed();
      chrome.toast(c.tour > 0 ? 'Tour on: the camera drifts on its own. V stops it.' : 'Tour off', 2400);
    },
    preset(index) {
      const preset = PRESETS[index];
      if (preset) loadPatch(preset.patch, index, preset.name, undefined, preset.view ?? HOME_VIEW);
    },
    stepPreset(direction) {
      const from = presetIndex < 0 ? (direction > 0 ? -1 : 0) : presetIndex;
      actions.preset((from + direction + PRESETS.length) % PRESETS.length);
    },
    shuffle() {
      let index = Math.floor(Math.random() * (presetIndex < 0 ? PRESETS.length : PRESETS.length - 1));
      if (presetIndex >= 0 && index >= presetIndex) index++;
      const preset = PRESETS[index];
      const names = Object.keys(PALETTES);
      const palette = names[Math.floor(Math.random() * names.length)];
      // Colour by direction ignores the palette, so don't announce one.
      const message = preset.patch.render?.colorMode === 1 ? preset.name : `${preset.name} in ${palette}`;
      const tweak = () => {
        const [a, b, c] = PALETTES[palette];
        Object.assign(params.render.colorA, a);
        Object.assign(params.render.colorB, b);
        Object.assign(params.render.colorC, c);
        params.shape.seed = 1 + Math.floor(Math.random() * 999);
      };
      loadPatch(preset.patch, index, message, tweak, preset.view ?? HOME_VIEW);
    },
    photo() {
      photo = true;
    },
    toggleList: () => chrome.toggleList(),
    togglePanel: () => chrome.togglePanel(),
    setTool(tool) {
      params.cursor.tool = tool;
      ui.refresh();
      changed();
    },
    nudgeDepth(direction) {
      params.cursor.depth = clamp(params.cursor.depth + direction * 0.05 * camera.distance, -10, 10);
      ui.refresh();
      changed();
    },
    pin(invert) {
      if (params.pins.list.length >= MAX_PINS) {
        chrome.toast(`All ${MAX_PINS} pins are in use. Backspace removes the last one.`, 2600);
        return;
      }
      const t = params.cursor.tool;
      const tool = invert && t < 2 ? 1 - t : t;
      const base = rotateY({ x: cursor[0], y: cursor[1], z: cursor[2] }, -pinAngle);
      params.pins.list.push({ ...base, tool });
      changed();
      ui.refresh();
      chrome.toast(`Pinned: ${TOOL_NAMES[tool].toLowerCase()} (${params.pins.list.length} of ${MAX_PINS})`);
    },
    removePin() {
      if (!params.pins.list.length) return;
      params.pins.list.pop();
      changed();
      ui.refresh();
      chrome.toast('Removed the last pin');
    },
    clearPins() {
      const n = params.pins.list.length;
      params.pins.list = [];
      changed();
      ui.refresh();
      chrome.toast(n ? `Cleared ${n} pin${n === 1 ? '' : 's'}` : 'No pins yet. Ctrl+click to pin an attractor.');
    },
  };

  const chrome = new Chrome(actions, gpu.timestamps);
  const ui = new Ui(params, gpu.maxParticles, gpu.timestamps, {
    reseed,
    morph: actions.morph,
    loadImage() {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
          const bitmap = await createImageBitmap(file);
          const s = imageSamples(bitmap);
          bitmap.close();
          if (!s.points.length) return chrome.toast('That image is too dark: particles gather on light pixels.', 3200);
          particles.setSamples(s.points, s.pixel);
          samplesKey = `image:${file.name}`;
          params.shape.shape = SHAPE_IMAGE;
          params.render.colorMode = COLOR_MODES['Image colours'];
          seedShape(params.shape.morph);
          ui.refresh();
          changed();
          chrome.toast(`Loaded ${file.name} in its own colours. Images are not saved in links.`, 3200);
        } catch (e) {
          showError(`Could not load ${file.name}: ${e instanceof Error ? e.message : e}`);
        }
      };
      input.click();
    },
    clearPins: actions.clearPins,
    resetCamera: actions.resetCamera,
    frameSwarm: actions.frameSwarm,
    changed,
    copyLink() {
      writeHash();
      navigator.clipboard?.writeText(location.href).then(
        () => chrome.toast('Link copied'),
        () => chrome.toast('Could not copy. The address bar has the link.'),
      );
    },
    saveJson() {
      const data = JSON.stringify({ ...params, view: camera.getPose() }, null, 2);
      download(new Blob([data], { type: 'application/json' }), 'particles.json');
    },
    loadJson() {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'application/json,.json';
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
          const data = JSON.parse(await file.text());
          loadPatch(data, -1, `Loaded ${file.name}`, undefined, viewOf(data));
        } catch (e) {
          showError(`Could not load ${file.name}: ${e instanceof Error ? e.message : e}`);
        }
      };
      input.click();
    },
  });
  stats.pins = params.pins.list.length;
  ui.refresh();
  markPreset();

  function savePhoto() {
    const name = (PRESETS[presetIndex]?.name ?? 'custom').toLowerCase().replace(/\s+/g, '-');
    canvas.toBlob((blob) => {
      if (!blob) return chrome.toast('Could not save the image');
      download(blob, `particles-${name}.png`);
      chrome.toast('Image saved');
    });
  }

  const input = new Input(canvas, camera, actions);
  const nav = new Navigator(camera, input, actions);
  // The controls card is for the first look; '?' brings it back.
  canvas.addEventListener('pointerdown', () => chrome.setHelp(false), { once: true });

  function resize() {
    const dpr = window.devicePixelRatio * params.render.resolution;
    const max = device.limits.maxTextureDimension2D;
    const wantWidth = clamp(Math.round(canvas.clientWidth * dpr), 1, max);
    const wantHeight = clamp(Math.round(canvas.clientHeight * dpr), 1, max);
    const [w, h] = guard.size(wantWidth, wantHeight);
    aspect = wantWidth / wantHeight;
    pixelScale = (dpr * w) / wantWidth;
    if (!toldScrambled && guard.state === 'broken') {
      toldScrambled = true;
      chrome.toast('This browser scrambles the picture at this size. In Chromium on Linux, --use-angle=vulkan fixes it.', 8000);
    }
    // The guard resizes the canvas while it tests, so check the canvas as well as the renderer.
    if (w !== canvas.width || h !== canvas.height) {
      canvas.width = w;
      canvas.height = h;
    }
    if (w === bufferWidth && h === bufferHeight) return;
    renderer.resize(w, h);
    bufferWidth = w;
    bufferHeight = h;
  }

  /** A shield's radius on screen, in device pixels. */
  function shieldPixels(at: ArrayLike<number>, radius: number): number {
    const depth = vec3.dot(vec3.subtract(at, camera.eye), camera.forward);
    return Math.max(radius * camera.pixelsPerUnit(depth, canvas.height), 4);
  }

  function markers(cursorOn: boolean, pins: Pin[]): Marker[] {
    if (!chrome.uiVisible) return [];
    const scale = pixelScale;
    const out: Marker[] = pins.map((p) => {
      const shield = p.tool === SHIELD_TOOL;
      return {
        pos: [p.x, p.y, p.z],
        radius: shield ? shieldPixels([p.x, p.y, p.z], params.pins.radius) : 6 * scale,
        filled: !shield,
        color: [...TOOL_COLORS[p.tool], shield ? 0.5 : 0.8],
      };
    });
    // While the camera is steered, mark the point it turns and zooms around.
    const pivot = clamp((1.2 - camera.idle) / 0.6, 0, 1);
    if (pivot > 0) {
      out.push({ pos: camera.target, radius: 5 * scale, filled: true, color: [...PIVOT_COLOR, 0.75 * pivot] });
    }
    const t = params.cursor.tool;
    const tool = input.shift && t < 2 ? 1 - t : t;
    out.push({
      pos: cursor,
      radius: tool === SHIELD_TOOL ? shieldPixels(cursor, params.cursor.radius) : 11 * scale,
      filled: cursorOn,
      color: [...TOOL_COLORS[tool], cursorOn ? 0.9 : 0.35],
    });
    return out;
  }

  /** One frame: advance the simulation by dt (unless paused) and draw. */
  function frame(dt: number) {
    resize();
    const p = params;
    camera.drive(input.drive(), dt);
    if (frameAfter && particles.measurements >= frameAfter && particles.centroid) {
      // 1.5 times the RMS radius holds about 95% of a Gaussian cloud and all of a ball.
      camera.frameSphere(particles.centroid, Math.max(particles.spread * 1.5, 0.05));
      frameAfter = 0;
    }
    camera.update(dt, {
      damping: p.camera.damping,
      autoRotate: p.camera.autoRotate,
      tour: p.camera.tour,
      fovDeg: p.camera.fov,
      aspect,
    });
    // Remember the view in the URL once the camera comes to rest.
    if (cameraWasMoving && !camera.moving) scheduleHash();
    cameraWasMoving = camera.moving;
    nav.update(camera, p);
    if (p.camera.follow && particles.centroid) camera.follow(particles.centroid, dt);
    // The tour can also walk through the presets.
    if (p.camera.tour > 0 && p.camera.tourPresets > 0) {
      tourClock += dt;
      if (tourClock >= p.camera.tourPresets) {
        tourClock = 0;
        actions.stepPreset(1);
      }
    } else {
      tourClock = 0;
    }
    camera.cursorPoint(input.ndcX, input.ndcY, p.cursor.depth, cursor);
    const cursorOn = input.forceHeld || (p.cursor.hover && input.hovering);
    // The cursor's velocity, smoothed, so a swept shield carries particles with it. It
    // starts from rest each time the tool comes on, rather than from a jump across the screen.
    if (cursorOn && cursorWasOn && dt > 0) {
      const k = 1 - Math.exp(-dt / 0.05);
      for (let i = 0; i < 3; i++) cursorVel[i] += ((cursor[i] - lastCursor[i]) / dt - cursorVel[i]) * k;
      const speed = vec3.length(cursorVel);
      if (speed > p.forces.maxSpeed) vec3.scale(cursorVel, p.forces.maxSpeed / speed, cursorVel);
    } else {
      vec3.zero(cursorVel);
    }
    vec3.copy(cursor, lastCursor);
    cursorWasOn = cursorOn;

    const running = !p.sim.paused || stepOnce;
    const simDt = (p.sim.paused ? 1 / 60 : Math.min(dt, 1 / 30)) * p.sim.timeScale;
    stepOnce = false;
    if (running) {
      simTime += simDt;
      pinAngle += p.pins.orbit * simDt;
      if (p.shape.cycle > 0 && (morphClock += simDt) >= p.shape.cycle) {
        morphClock = 0;
        morphShape = CYCLE_SHAPES[(CYCLE_SHAPES.indexOf(morphShape) + 1) % CYCLE_SHAPES.length];
        particles.seed({ ...p.shape, shape: morphShape }, true);
      }
    }
    const pins = p.pins.list.map((pin) => ({ ...rotateY(pin, pinAngle), tool: pin.tool }));

    const encoder = device.createCommandEncoder({ label: 'frame' });
    const needs = fieldNeeds(p, running);
    if (running) {
      particles.update(p, {
        dt: simDt,
        time: simTime,
        cursor,
        cursorOn,
        cursorVel,
        invert: input.shift,
        axis: camera.forward,
        pins,
        frame: frameNumber++,
        needs,
      });
    }
    // Shadows and occlusion follow the light and the camera even while paused.
    const field = needs.any ? { params: p, needs, dt: simDt / Math.max(p.sim.substeps, 1), eye: camera.eye, cursor } : null;
    if (field || running) particles.compute(encoder, field, running, timer?.sim);
    if (p.camera.follow || frameAfter) particles.requestCentroid(encoder);
    renderer.render(encoder, context.getCurrentTexture().createView(), particles, {
      params: p,
      camera,
      cursor,
      dt,
      clearTrails: p.render.clearOnCamera && camera.moving,
      markers: photo ? [] : markers(cursorOn, pins),
      pixelScale,
      timer,
    });
    timer?.resolve(encoder);
    device.queue.submit([encoder.finish()]);
    particles.collectCentroid();
    timer?.collect(running || needs.any);
  }

  let hudAge = 0;
  function updateStats(dt: number) {
    chrome.sync(params, input.shift);
    stats.frameMs = stats.frameMs * 0.9 + dt * 1000 * 0.1;
    stats.fps = 1000 / Math.max(stats.frameMs, 1e-3);
    if (timer) {
      stats.simMs = timer.simMs;
      stats.renderMs = timer.renderMs;
    }
    hudAge += dt;
    if (hudAge < 0.25) return;
    hudAge = 0;
    chrome.stats(stats.fps, particles.count, stats.simMs, stats.renderMs);
  }

  let last = performance.now();
  const loop = (now: number) => {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    frame(dt);
    // The canvas only holds this frame until the browser presents it.
    if (photo) {
      photo = false;
      savePhoto();
    }
    updateStats(dt);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  chrome.ready();

  if (import.meta.env.DEV) {
    // Lets scripts drive frames where requestAnimationFrame never fires (hidden automation tabs).
    Object.assign(window, {
      particles: {
        params,
        camera,
        input,
        actions,
        stats,
        guard,
        system: particles,
        step(frames = 60, dt = 1 / 60) {
          for (let i = 0; i < frames; i++) {
            frame(dt);
            updateStats(dt);
          }
          return device.queue.onSubmittedWorkDone();
        },
        get centroid() {
          return particles.centroid;
        },
        sync() {
          changed();
          ui.refresh();
        },
      },
    });
  }
}

main().catch((e) => showError(e instanceof Error ? e.message : String(e)));
