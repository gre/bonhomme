// Just enough of a browser page for the renderer in Node: canvases (2D contexts that accept every call,
// WebGL 2 from fake-webgl.js), a document, a window of a fixed size, storage, an address without flags.
// Installed on globalThis before the renderer is imported (some modules read `location` or `matchMedia`
// when they load).
import { fakeWebGL2 } from './fake-webgl.js';

const noop = () => {};

function context2d(canvas) {
  const target = {
    canvas,
    measureText: (t) => ({ width: String(t).length * 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    createImageData: (w, h) => {
      const W = w?.width ?? w;
      const H = h ?? w?.height;
      return { data: new Uint8ClampedArray(W * H * 4), width: W, height: H };
    },
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createConicGradient: () => ({ addColorStop: noop }),
    createPattern: () => ({}),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    isPointInPath: () => false,
  };
  // any other method: accepted, does nothing; any property: kept
  return new Proxy(target, { get: (t, k) => (k in t ? t[k] : noop), set: (t, k, v) => ((t[k] = v), true) });
}

const element = () => ({
  style: {},
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
  dataset: {},
  appendChild: noop,
  removeChild: noop,
  remove: noop,
  addEventListener: noop,
  removeEventListener: noop,
  setAttribute: noop,
  querySelector: () => null,
  querySelectorAll: () => [],
});

/** Installs the fake page. `width`, `height`: the window (CSS pixels), device pixel ratio 1. */
export function installFakeDom({ width = 600, height = 900 } = {}) {
  class Canvas {
    constructor(w = 300, h = 150) {
      Object.assign(this, element());
      this.width = w;
      this.height = h;
      this.clientWidth = width;
      this.clientHeight = height;
    }
    getBoundingClientRect() {
      return { width, height, left: 0, top: 0, right: width, bottom: height };
    }
    getContext(kind) {
      if (kind === '2d') return (this._ctx2d ||= context2d(this));
      if (kind === 'webgl2') return (this._gl ||= fakeWebGL2(this));
      return null;
    }
    toDataURL() {
      return '';
    }
  }
  const g = globalThis;
  g.document = {
    createElement: (t) => (t === 'canvas' ? new Canvas() : element()),
    createElementNS: (ns, t) => (t === 'canvas' ? new Canvas() : element()),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: noop,
    removeEventListener: noop,
    documentElement: element(),
    body: element(),
    fonts: { ready: Promise.resolve(), load: () => Promise.resolve([]), check: () => true },
    hidden: false,
    visibilityState: 'visible',
  };
  g.OffscreenCanvas = Canvas;
  g.HTMLCanvasElement = Canvas;
  g.Image = class {
    set src(v) {}
  };
  g.window = g;
  g.addEventListener = noop;
  g.removeEventListener = noop;
  const storage = { getItem: () => null, setItem: noop, removeItem: noop };
  g.localStorage = storage;
  g.sessionStorage = storage;
  Object.defineProperty(g, 'navigator', { value: { language: 'fr', languages: ['fr'], userAgent: 'node', hardwareConcurrency: 4 }, configurable: true });
  g.location = { search: '', hash: '', href: 'http://localhost/game/', hostname: 'localhost', pathname: '/game/', origin: 'http://localhost' };
  g.matchMedia = () => ({ matches: false, addEventListener: noop, removeEventListener: noop });
  g.requestAnimationFrame = noop;
  g.innerWidth = width;
  g.innerHeight = height;
  g.devicePixelRatio = 1;
}
