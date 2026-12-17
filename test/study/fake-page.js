// A whole fake page for the app in Node (app/main.js: the menu, the frame loop, a run), on top of
// test/lib/fake-dom.js: every element exists (made when first asked, by id or by selector), accepts every
// call, keeps what is written on it and counts the writes (`page.writes`: innerHTML, textContent, hidden,
// className, style, classList, attributes), and keeps its listeners. Used by test/study/replay-check.mjs.
import { installFakeDom } from '../lib/fake-dom.js';

const noop = () => {};

export function installFakePage({ width = 600, height = 900, search = '' } = {}) {
  installFakeDom({ width, height });
  const g = globalThis;
  const page = { writes: 0, byId: new Map(), listeners: new Map(), storageWrites: 0, messages: [] };
  const canvasOf = g.document.createElement;

  const styleOf = () => {
    const s = {};
    return new Proxy(s, {
      get: (t, k) =>
        k === 'setProperty'
          ? (n, v) => (page.writes++, (t[n] = v))
          : k === 'removeProperty'
            ? (n) => delete t[n]
            : k === 'getPropertyValue'
              ? (n) => t[n] ?? ''
              : t[k],
      set: (t, k, v) => (page.writes++, (t[k] = v), true),
    });
  };
  function element(tag = 'div', id = '') {
    const classes = new Set();
    const kids = new Map(); // selector → element
    const many = new Map(); // selector → elements
    const attrs = new Map();
    const children = [];
    const listeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      id,
      style: styleOf(),
      dataset: {},
      children,
      childNodes: children,
      classList: {
        add: (...c) => (page.writes++, c.forEach((x) => classes.add(x))),
        remove: (...c) => (page.writes++, c.forEach((x) => classes.delete(x))),
        toggle: (c, on = !classes.has(c)) => (page.writes++, on ? classes.add(c) : classes.delete(c), Boolean(on)),
        contains: (c) => classes.has(c),
      },
      appendChild: (c) => (page.writes++, children.push(c), c),
      append: (...c) => (page.writes++, void children.push(...c)),
      prepend: (...c) => void children.unshift(...c),
      insertBefore: (c) => (children.push(c), c),
      removeChild: (c) => c,
      replaceChildren: (...c) => (page.writes++, (children.length = 0), void children.push(...c)),
      remove: noop,
      addEventListener: (type, fn) => void (listeners.get(type) || listeners.set(type, []).get(type)).push(fn),
      removeEventListener: noop,
      dispatch: (type, e = {}) => (listeners.get(type) || []).forEach((fn) => fn({ preventDefault: noop, stopPropagation: noop, target: el, ...e })),
      setAttribute: (k, v) => (page.writes++, void attrs.set(k, String(v))),
      getAttribute: (k) => attrs.get(k) ?? null,
      hasAttribute: (k) => attrs.has(k),
      removeAttribute: (k) => (page.writes++, void attrs.delete(k)),
      toggleAttribute: (k, on) => (on ? attrs.set(k, '') : attrs.delete(k)),
      querySelector: (sel) => kids.get(sel) || kids.set(sel, element('span')).get(sel),
      // (a few of each kind: the pockets' buttons, a shop's offers…)
      querySelectorAll: (sel) =>
        many.get(sel) ||
        many
          .set(
            sel,
            Array.from({ length: 3 }, (_, i) => Object.assign(element('span'), { dataset: { s: String(i), j: String(i) } })),
          )
          .get(sel),
      closest: () => null,
      contains: () => false,
      matches: () => false,
      focus: noop,
      blur: noop,
      click: () => el.dispatch('click'),
      scrollIntoView: noop,
      setPointerCapture: noop,
      releasePointerCapture: noop,
      animate: () => ({ finished: Promise.resolve(), cancel: noop, onfinish: null }),
      getBoundingClientRect: () => ({ width: 60, height: 60, left: 0, top: 0, right: 60, bottom: 60, x: 0, y: 0 }),
      getContext: () => null,
      offsetWidth: 60,
      offsetHeight: 60,
      clientWidth: 60,
      clientHeight: 60,
      parentNode: null,
      parentElement: null,
      get firstElementChild() {
        return el.querySelector(':first');
      },
      get lastElementChild() {
        return el.querySelector(':last');
      },
    };
    const written = {
      hidden: false,
      innerHTML: '',
      textContent: '',
      className: '',
      value: '',
      disabled: false,
      title: '',
      src: '',
      href: '',
      rel: '',
      type: '',
    };
    for (const k of Object.keys(written))
      Object.defineProperty(el, k, { get: () => written[k], set: (v) => (page.writes++, void (written[k] = v)), enumerable: true, configurable: true });
    return el;
  }
  const byId = (id) => page.byId.get(id) || page.byId.set(id, id === 'game' ? Object.assign(canvasOf('canvas'), { id }) : element('div', id)).get(id);
  const doc = g.document;
  const body = element('body');
  const selected = new Map();
  Object.assign(doc, {
    createElement: (t) => (t === 'canvas' ? canvasOf('canvas') : element(t)),
    createElementNS: (ns, t) => (t === 'canvas' ? canvasOf('canvas') : element(t)),
    createTextNode: (text) => ({ textContent: text }),
    createDocumentFragment: () => element('fragment'),
    getElementById: byId,
    querySelector: (sel) => selected.get(sel) || selected.set(sel, element('div')).get(sel),
    querySelectorAll: () => [],
    body,
    head: element('head'),
    documentElement: element('html'),
    activeElement: null,
    addEventListener: (type, fn) => void (page.listeners.get('doc:' + type) || page.listeners.set('doc:' + type, []).get('doc:' + type)).push(fn),
    hasFocus: () => true,
    title: '',
  });
  g.addEventListener = (type, fn) => void (page.listeners.get(type) || page.listeners.set(type, []).get(type)).push(fn);
  g.dispatchEvent = noop;
  g.Event = g.Event || class {};
  g.parent = g; // not in an iframe
  g.postMessage = (m) => void page.messages.push(m);
  g.history = { replaceState: noop, pushState: noop };
  g.getComputedStyle = () => ({ getPropertyValue: () => '' });
  for (const k of ['MutationObserver', 'ResizeObserver', 'IntersectionObserver'])
    g[k] = class {
      observe() {}
      disconnect() {}
      unobserve() {}
    };
  const store = () => {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => (page.storageWrites++, void m.set(k, String(v))),
      removeItem: (k) => (page.storageWrites++, void m.delete(k)),
      get length() {
        return m.size;
      },
      map: m,
    };
  };
  g.localStorage = store();
  g.sessionStorage = store();
  g.Storage = function Storage() {};
  g.location = {
    search,
    hash: '',
    href: 'http://localhost/game/' + search,
    hostname: 'localhost',
    pathname: '/game/',
    origin: 'http://localhost',
    protocol: 'http:',
  };
  Object.defineProperty(g, 'navigator', {
    value: { language: 'fr', languages: ['fr'], userAgent: 'node', hardwareConcurrency: 4, getGamepads: () => [], clipboard: null, maxTouchPoints: 0 },
    configurable: true,
  });
  g.fetch = () => Promise.reject(new Error('fake page: no network'));
  g.WebSocket = class {
    constructor() {
      page.sockets = (page.sockets || 0) + 1;
      throw new Error('fake page: no network');
    }
  };
  return page;
}
