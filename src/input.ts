import type { Drive, OrbitCamera } from './camera';

export interface Actions {
  togglePause(): void;
  stepOnce(): void;
  reseed(): void;
  morph(): void;
  toggleUi(): void;
  toggleHelp(): void;
  /** Esc: brings a hidden interface back, or closes the controls card. */
  dismiss(): void;
  toggleFullscreen(): void;
  toggleFollow(): void;
  toggleAutoRotate(): void;
  resetCamera(): void;
  focus(): void;
  frameSwarm(): void;
  toggleTour(): void;
  preset(index: number): void;
  stepPreset(direction: number): void;
  shuffle(): void;
  photo(): void;
  toggleList(): void;
  togglePanel(): void;
  setTool(tool: number): void;
  nudgeDepth(direction: number): void;
  pin(invert: boolean): void;
  removePin(): void;
  clearPins(): void;
}

/** A camera control that acts for as long as it is held: arrow keys, +/− and the zoom buttons. */
export type Hold = 'left' | 'right' | 'up' | 'down' | 'in' | 'out';

const HOLD_KEYS: Record<string, Hold> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
  '+': 'in',
  '=': 'in',
  '-': 'out',
  _: 'out',
};

const LONG_PRESS_MS = 450;
const TAP_SLOP_PX = 8;
const DOUBLE_TAP_MS = 320;

interface Point {
  x: number;
  y: number;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/**
 * Mouse, touch and keyboard. Camera and forces never share an input:
 * - left button: the force tool (Shift inverts it; Ctrl+click pins an attractor)
 * - right button: orbit (Shift+right or the middle button: pan)
 * - wheel: zoom (Alt+wheel: cursor depth)
 * - double-click: orbit around the point under the cursor
 * - one finger: the force tool; long press pins, double tap focuses
 * - two fingers: orbit, and pinch to zoom; three fingers: pan
 * - arrow keys orbit (with Shift: pan), + and − zoom
 */
export class Input {
  ndcX = 0;
  ndcY = 0;
  hovering = false;
  forceHeld = false;
  shift = false;

  private drag: 'orbit' | 'pan' | null = null;
  private lastX = 0;
  private lastY = 0;
  /** Held camera controls, keyed by what holds them (a key code or a button). */
  private readonly held = new Map<string, Hold>();
  private readonly touches = new Map<number, Point>();
  /** Centre and spread of the fingers when a multi-finger gesture last changed. */
  private gesture: { x: number; y: number; spread: number; count: number } | null = null;
  /** After a multi-finger gesture, the last finger left down does nothing until it lifts. */
  private touchSpent = false;
  private press: Point | null = null;
  private pressTimer = 0;
  private lastTap = { time: 0, x: 0, y: 0 };
  private lastPointerType = 'mouse';

  constructor(private readonly canvas: HTMLCanvasElement, private readonly camera: OrbitCamera, actions: Actions) {
    const track = (e: PointerEvent) => {
      if (!e.isPrimary) return;
      const rect = canvas.getBoundingClientRect();
      this.ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.ndcY = 1 - ((e.clientY - rect.top) / rect.height) * 2;
      this.shift = e.shiftKey;
    };
    const cancelPress = () => {
      clearTimeout(this.pressTimer);
      this.press = null;
    };

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerenter', (e) => (this.hovering = e.pointerType !== 'touch'));
    canvas.addEventListener('pointerleave', () => (this.hovering = false));

    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      this.lastPointerType = e.pointerType;
      if (e.pointerType === 'touch') {
        this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.touches.size === 1) {
          track(e);
          this.touchSpent = false;
          this.forceHeld = true;
          this.press = { x: e.clientX, y: e.clientY };
          this.pressTimer = window.setTimeout(() => {
            if (!this.press || this.touches.size !== 1) return;
            this.forceHeld = false;
            this.touchSpent = true;
            this.press = null;
            actions.pin(false);
            navigator.vibrate?.(12);
          }, LONG_PRESS_MS);
        } else {
          this.forceHeld = false;
          this.touchSpent = true;
          cancelPress();
          this.gesture = this.measureTouches();
        }
        return;
      }
      track(e);
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.hovering = true;
      if (e.button === 0) {
        if (e.ctrlKey || e.metaKey) actions.pin(e.shiftKey);
        else this.forceHeld = true;
      } else if (e.button === 2) {
        this.drag = e.shiftKey ? 'pan' : 'orbit';
      } else if (e.button === 1) {
        e.preventDefault();
        this.drag = 'pan';
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') {
        const t = this.touches.get(e.pointerId);
        if (!t) return;
        t.x = e.clientX;
        t.y = e.clientY;
        if (this.touches.size === 1) {
          if (!this.touchSpent) track(e);
          if (this.press && Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > TAP_SLOP_PX) cancelPress();
        } else {
          this.moveGesture();
        }
        return;
      }
      track(e);
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      if (this.drag === 'orbit') camera.orbit(dx, dy);
      else if (this.drag === 'pan') camera.pan(dx, dy, canvas.clientHeight);
    });

    const release = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        const wasTap = this.press !== null && this.touches.size === 1 && e.type === 'pointerup';
        this.touches.delete(e.pointerId);
        cancelPress();
        if (wasTap) {
          const now = performance.now();
          const near = Math.hypot(e.clientX - this.lastTap.x, e.clientY - this.lastTap.y) < 24;
          if (now - this.lastTap.time < DOUBLE_TAP_MS && near) {
            actions.focus();
            this.lastTap.time = 0;
          } else {
            this.lastTap = { time: now, x: e.clientX, y: e.clientY };
          }
        }
        if (this.touches.size === 0) {
          this.forceHeld = false;
          this.gesture = null;
        } else {
          // The fingers changed: start the gesture again from here, so nothing jumps.
          this.gesture = this.touches.size > 1 ? this.measureTouches() : null;
        }
        return;
      }
      if (e.button === 0) this.forceHeld = false;
      else this.drag = null;
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', (e) => {
      if (e.pointerType === 'touch') {
        this.touches.delete(e.pointerId);
        cancelPress();
        if (this.touches.size === 0) this.gesture = null;
      }
      this.forceHeld = false;
      this.drag = null;
    });

    // Touch double taps are handled above; browsers may send a dblclick for them too.
    canvas.addEventListener('dblclick', () => {
      if (this.lastPointerType !== 'touch') actions.focus();
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        // Firefox reports mouse wheels in lines: about 100px a notch, as elsewhere.
        const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? canvas.clientHeight : 1;
        const delta = (e.deltaY || e.deltaX) * unit;
        if (e.altKey) actions.nudgeDepth(-Math.sign(delta));
        // Trackpad pinches arrive as Ctrl+wheel with small deltas.
        else camera.zoom(clamp(e.ctrlKey ? delta * 6 : delta, -150, 150));
      },
      { passive: false },
    );

    window.addEventListener('keyup', (e) => {
      if (e.key === 'Shift') this.shift = false;
      this.held.delete(e.code);
    });
    // Keys released while another window has focus never send keyup.
    window.addEventListener('blur', () => {
      this.held.clear();
      this.shift = false;
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Shift') this.shift = true;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      // A focused button handles its own Space and Enter.
      if (t?.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const hold = HOLD_KEYS[e.key];
      // In the panel, arrow keys belong to the focused slider.
      if (hold && !t?.closest('#panel')) {
        this.held.set(e.code, hold);
        e.preventDefault();
        return;
      }
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const handled = (() => {
        switch (key) {
          case ' ': actions.togglePause(); return true;
          case '.': actions.stepOnce(); return true;
          case 'r': actions.reseed(); return true;
          case 'm': actions.morph(); return true;
          case 'h': actions.toggleUi(); return true;
          case '?': actions.toggleHelp(); return true;
          case 'Escape': actions.dismiss(); return true;
          case 'f': if (e.shiftKey) actions.toggleFullscreen(); else actions.toggleFollow(); return true;
          case 'a': actions.toggleAutoRotate(); return true;
          case 'c': actions.resetCamera(); return true;
          case 'z': actions.frameSwarm(); return true;
          case 'v': actions.toggleTour(); return true;
          case 'q': actions.setTool(0); return true;
          case 'w': actions.setTool(1); return true;
          case 'e': actions.setTool(2); return true;
          case 'd': actions.setTool(3); return true;
          case '[': actions.nudgeDepth(-1); return true;
          case ']': actions.nudgeDepth(1); return true;
          case 'x': actions.clearPins(); return true;
          case 'n': actions.stepPreset(1); return true;
          case 'b': actions.stepPreset(-1); return true;
          case 's': actions.shuffle(); return true;
          case 'p': actions.photo(); return true;
          case 'g': actions.toggleList(); return true;
          case 't': actions.togglePanel(); return true;
          case 'Backspace': actions.removePin(); return true;
        }
        if (key >= '0' && key <= '9') {
          actions.preset((Number(key) + 9) % 10);
          return true;
        }
        return false;
      })();
      if (handled) e.preventDefault();
    });
  }

  /** Holds a camera control down from somewhere other than a key, such as a button. */
  hold(source: string, control: Hold | null): void {
    if (control) this.held.set(source, control);
    else this.held.delete(source);
  }

  /** The camera motion held down right now. Shift turns orbiting into panning. */
  drive(): Drive {
    const on = new Set(this.held.values());
    const axis = (plus: Hold, minus: Hold) => Number(on.has(plus)) - Number(on.has(minus));
    return { x: axis('right', 'left'), y: axis('up', 'down'), zoom: axis('in', 'out'), pan: this.shift };
  }

  private measureTouches() {
    const list = [...this.touches.values()];
    const x = list.reduce((s, t) => s + t.x, 0) / list.length;
    const y = list.reduce((s, t) => s + t.y, 0) / list.length;
    const spread = list.reduce((s, t) => s + Math.hypot(t.x - x, t.y - y), 0) / list.length;
    return { x, y, spread, count: list.length };
  }

  /** Two fingers orbit and pinch to zoom; three or more pan. */
  private moveGesture(): void {
    const now = this.measureTouches();
    const was = this.gesture;
    this.gesture = now;
    if (!was || was.count !== now.count) return;
    const dx = now.x - was.x;
    const dy = now.y - was.y;
    if (now.count >= 3) {
      this.camera.pan(dx, dy, this.canvas.clientHeight);
      return;
    }
    this.camera.orbit(dx, dy);
    if (was.spread > 1 && now.spread > 1) this.camera.zoomBy(was.spread / now.spread);
  }
}
