/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// What every object of the map does, shown rather than told:
//  - the legend (the Help screen): each thing drawn as in the game + its effect in pictograms,
//  - a tiny hint bubble the first time a player meets a thing (once on this device),
//  - at pickup, the object flies to its HUD counter.
//  (rules ≥ 31: golden snowflakes only buy objects at the merchant, poches.js; a golden carrot no longer counts as flakes)
// Display only: the simulation (sim.js) decides what each thing does; the numbers below mirror it.
import { icon } from './icons.js';
import { W } from '../sim/sim.js';
import { readJSON, writeJSON } from '../local/storage.js';

const SEEN_KEY = 'bonhomme:v1:seen-hints';

/** Everything the snowman can meet. `fx`: effect pictograms (icon names, or short texts like « +22 »);
 *  `short`: 2–4 words for the hint; `text`: one sentence for the legend; `badge`: icon + colour when
 *  there is no 3D picture (the decor, or the simple 2D renderer). */
export const OBJETS = [
  {
    id: 'flake',
    group: 'pick',
    name: 'Golden snowflake',
    fx: ['arrow', 'Merchant'],
    short: 'For the merchant',
    text: 'Keep them for the merchant: during the run, he trades his items for your snowflakes.',
    badge: ['flake', '#f2a900'],
  },
  {
    id: 'gold',
    group: 'pick',
    name: 'Golden carrot',
    fx: ['carrot', '3'],
    short: 'Find all three',
    text: 'Three hidden in each village, often near a fire cannon.',
    badge: ['carrot', '#f2711c'],
  },
  {
    id: 'mound',
    group: 'pick',
    name: 'Snow pile',
    fx: ['grow', '+22'],
    short: 'Makes you grow',
    text: 'Your snowman grows at once. Only far up, where snow is scarce.',
    badge: ['snow', '#6fa8e8'],
  },
  {
    id: 'scarf',
    group: 'pick',
    name: 'Magic scarf',
    fx: ['noflame', '11 s'],
    short: 'Fire bounces off',
    text: 'For 11 seconds, fireballs bounce off you.',
    badge: ['scarf', '#e63946'],
  },
  {
    id: 'magnet',
    group: 'pick',
    name: 'Snow magnet',
    fx: ['snow', 'pull', '8 s'],
    short: 'Pulls the snow',
    text: 'For 8 seconds, nearby snowballs come to you.',
    badge: ['magnet', '#2f6fdf'],
  },
  {
    id: 'cocoa',
    group: 'pick',
    name: 'Hot cocoa',
    fx: ['fast', '4 s'],
    short: 'Faster!',
    text: 'You go faster for 4 seconds, but the heat melts you a little.',
    badge: ['cup', '#8a4b26'],
  },
  {
    id: 'sled',
    group: 'road',
    name: 'Sled run',
    fx: ['flag', 'grow', '+14'],
    short: 'Go between the flags',
    text: 'The slope pushes you. Go between two flags: your snowman grows.',
    badge: ['flag', '#e63946'],
  },
  {
    id: 'forest',
    group: 'road',
    name: 'Fir trees',
    fx: ['grow', '+12'],
    short: 'Touch the fir trees',
    text: 'Touch a fir tree: its snow falls on you (once per tree).',
    badge: ['tree', '#2a8a4a'],
  },
  {
    id: 'plow',
    group: 'road',
    name: 'Snowplow',
    fx: ['wave', 'grow'],
    short: 'Its wave makes you grow',
    text: 'The wave of snow in front of it and the piles it leaves make you grow. But its blade hurts a lot!',
    badge: ['wave', '#f4a300'],
  },
  {
    id: 'salt',
    group: 'road',
    name: 'Salt truck',
    fx: ['melt', 'melt'],
    short: 'Salt melts you',
    text: 'The truck hurts and leaves salt behind: on it, you melt much faster.',
    badge: ['salt', '#6b7f99'],
  },
  {
    id: 'dog',
    group: 'road',
    name: 'The neighbour’s dog',
    fx: ['melt', '−12'],
    short: 'It steals your snow',
    text: 'It runs after you and bites. You walk faster than it does: run!',
    badge: ['paw', '#8b5a2b'],
  },
  {
    id: 'river',
    group: 'road',
    name: 'River',
    fx: ['melt', 'melt'],
    short: 'Take a bridge',
    text: 'Falling in costs snow, the water melts you fast and the current carries you away. Take a bridge, or jump over.',
    badge: ['water', '#2f8fd8'],
  },
  { id: 'lake', group: 'road', name: 'Frozen lake', fx: ['slide'], short: 'Slippery!', text: 'On the ice you slide: turn early.', badge: ['slide', '#5fb6e0'] },
  {
    id: 'train',
    group: 'road',
    name: 'Train',
    fx: ['train'],
    short: 'Red light: wait',
    text: 'The bell rings and the light is red: a train is coming. Wait for it to pass.',
    badge: ['train', '#c1121f'],
  },
  {
    id: 'workshop',
    group: 'road',
    name: 'Santa’s workshop',
    fx: ['belt', 'arrow'],
    short: 'The belts carry you',
    text: 'Conveyor belts carry you: walk the way they go.',
    badge: ['belt', '#c1121f'],
  },
  {
    id: 'lava',
    group: 'road',
    name: 'Lava',
    fx: ['melt', 'melt', 'melt'],
    short: 'Stay on the rocks',
    text: 'Lava melts you very fast. The rocks are safe; jump or roll over it.',
    badge: ['lava', '#e85d04'],
  },
];
const BY_ID = Object.fromEntries(OBJETS.map((o) => [o.id, o]));
// what still gets a first-time hint: only what the picture does not tell (« on voit bien ce que c'est »).
// No more bubbles for the pickups (they fly to their HUD counter, the power-up pill says what it does),
// the river, the lake, the train, the workshop and the lava (obvious at a glance); the others explain
// themselves on contact (« Salt! », « Woof! »…). The legend (Help) still has everything.
const HINTED = new Set(['sled', 'forest', 'plow']);
const PICTURED = new Set(['flake', 'gold', 'mound', 'scarf', 'magnet', 'cocoa']);

/** Effect pictograms: icons, and short texts (« +22 », « 11 s ») as small bold tokens. */
export function fxHTML(fx, size = 20) {
  return fx.map((t) => (/^[a-z]+$/.test(t) ? `<span class="ob-ic ob-${t}">${icon(t, { size })}</span>` : `<b class="ob-tx">${t}</b>`)).join('');
}

export function createObjets({ renderer, picture, isPlaying, onShown }) {
  /** The object as it looks in the game (3D picture), or its icon in a coloured disc. */
  const thumb = (id, size) => {
    const o = BY_ID[id];
    let url = null;
    try {
      url = PICTURED.has(id) ? picture?.(id) : null;
    } catch {} // no picture (WebGL lost…): the icon disc
    if (url) return `<img class="ob-pic" src="${url}" width="${size}" height="${size}" alt="">`;
    return `<span class="ob-badge" style="--c:${o.badge[1]};width:${size}px;height:${size}px">${icon(o.badge[0], { size: Math.round(size * 0.56) })}</span>`;
  };

  // ── the legend ──
  function renderLegend(listPick, listRoad) {
    for (const [el, group] of [
      [listPick, 'pick'],
      [listRoad, 'road'],
    ]) {
      el.innerHTML = OBJETS.filter((o) => o.group === group)
        .map(
          (o) =>
            `<li tabindex="0" class="ob-row"><span class="ob-thumb">${thumb(o.id, 52)}</span><div class="ob-body"><div class="ob-name">${o.name}</div><div class="ob-fx">${fxHTML(o.fx)}</div><div class="ob-text">${o.short}</div></div></li>`,
        )
        .join('');
    }
  }

  // ── seen hints: on this device ──
  const seen = new Set(readJSON(SEEN_KEY, []));
  const markSeen = (id) => {
    seen.add(id);
    writeJSON(SEEN_KEY, [...seen]);
  };

  // ── the hint bubble ──
  const tip = document.createElement('div');
  tip.id = 'objet-tip';
  tip.hidden = true;
  document.body.appendChild(tip);
  let cur = null; // { id, anchor: () => {x, y} | null, until, takenId }
  let lastEnd = 0;
  let scanN = 0;

  /** Where the first thing of a kind is (field coordinates), among the chunks around the snowman. */
  function candidates(sim) {
    const out = [];
    const p = sim.p;
    for (const cw of sim.active.values()) {
      const c = cw.chunk;
      for (const it of c.pickups || []) if (!sim.taken.has(it.id) && it.y < p.y) out.push({ id: it.kind, x: it.x, y: it.y, pick: it.id });
      const z = c.zone;
      if (z) {
        if (z.kind === 'sled' && z.gates?.length) {
          const g = z.gates.reduce((a, b) => (b.y > a.y ? b : a));
          out.push({ id: 'sled', x: g.x, y: g.y });
        } else if (z.kind === 'forest' && z.solids?.length) {
          const t = z.solids.reduce((a, b) => (b.y > a.y ? b : a));
          out.push({ id: 'forest', x: t.x, y: t.y });
        } else if (BY_ID[z.kind]) out.push({ id: z.kind, x: W / 2, y: z.kind === 'river' || z.kind === 'train' ? (z.y0 + z.y1) / 2 : z.y1 - 20 });
      }
      for (const h of c.hazards || []) if (h.kind === 'plow') out.push({ id: 'plow', x: W / 2, y: h.y });
    }
    return out;
  }

  function showTip(c, now) {
    const o = BY_ID[c.id];
    tip.innerHTML = `<span class="ob-thumb">${thumb(c.id, 34)}</span>${fxHTML(
      o.fx.filter((t) => !/^[+−=]/.test(t) || c.id === 'gold'),
      20,
    )}<span class="ob-short">${o.short}</span><i class="tail"></i>`;
    tip.hidden = false;
    tip.classList.remove('out');
    cur = { id: c.id, x: c.x, y: c.y, pick: c.pick, until: now + 3400 };
    markSeen(c.id);
    onShown?.(c.id);
  }
  function hideTip(now) {
    if (!cur) return;
    cur = null;
    lastEnd = now;
    tip.classList.add('out');
    setTimeout(() => {
      if (!cur) tip.hidden = true;
    }, 220);
  }

  /** Each frame while a run is on screen. */
  function update(sim, now) {
    if (!isPlaying() || !sim) return hideTip(now);
    if (cur) {
      const s = renderer.screenOf(cur.x, cur.y);
      const gone = (cur.pick != null && sim.taken.has(cur.pick)) || s.y > innerHeight * 0.86 || now > cur.until;
      if (gone) return hideTip(now);
      place(s);
      return;
    }
    if (sim.tick < 90 || now - lastEnd < 2500 || scanN++ % 6) return; // not in the first 1.5 s; one at a time
    const H = innerHeight;
    let best = null;
    for (const c of candidates(sim)) {
      if (!HINTED.has(c.id) || seen.has(c.id)) continue;
      const s = renderer.screenOf(c.x, c.y);
      if (s.y < H * 0.14 || s.y > H * 0.6 || s.x < 0 || s.x > innerWidth) continue;
      if (!best || c.y > best.y) best = c; // the nearest one first
    }
    if (best) {
      showTip(best, now);
      place(renderer.screenOf(best.x, best.y));
    }
  }
  function place(s) {
    const w = tip.offsetWidth;
    const x = Math.max(8, Math.min(innerWidth - w - 8, s.x - w / 2));
    const y = Math.max(96, Math.min(innerHeight - 200, s.y + 26)); // just below the thing, between it and the snowman
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    tip.querySelector('.tail').style.left = `${Math.max(14, Math.min(w - 14, s.x - x))}px`;
  }

  // ── pickup: the object flies to its counter ──
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function bump(el) {
    if (!el) return;
    el.classList.remove('bump');
    void el.offsetWidth;
    el.classList.add('bump');
  }
  function fly(html, from, target, { delay = 0, dur = 620, cls = '' } = {}) {
    if (!target || target.hidden) return;
    const r = target.getBoundingClientRect();
    if (!r.width) return;
    if (reduced) return bump(target);
    const el = document.createElement('div');
    el.className = 'ob-fly ' + cls;
    el.innerHTML = html;
    document.body.appendChild(el);
    const tx = r.left + Math.min(r.width / 2, 24) - from.x;
    const ty = r.top + r.height / 2 - from.y;
    el.style.left = `${from.x}px`;
    el.style.top = `${from.y}px`;
    const a = el.animate(
      [
        { transform: 'translate(-50%, -50%) scale(0.6)', opacity: 0 },
        { transform: 'translate(-50%, -70%) scale(1.25)', opacity: 1, offset: 0.22 },
        { transform: `translate(calc(-50% + ${tx}px), calc(-50% + ${ty}px)) scale(0.55)`, opacity: 0.9 },
      ],
      { duration: dur, delay, easing: 'cubic-bezier(.5,0,.75,.4)', fill: 'both' },
    );
    a.onfinish = () => {
      el.remove();
      bump(target);
    };
  }
  /** A pickup event of our snowman (call after the HUD counters are up to date). */
  function picked(e, hud) {
    const from = renderer.screenOf(e.x, e.y, 14);
    if (cur?.pick === e.id) hideTip(performance.now());
    if (!PICTURED.has(e.kind)) return;
    if (e.kind === 'flake') return fly(`<span class="ob-ic gold">${icon('flake', { size: 22 })}</span>`, from, hud.flakes, { dur: 520 });
    if (e.kind === 'gold') {
      fly(thumb('gold', 46), from, hud.gold, { dur: 700 });
      return;
    }
    if (e.kind === 'mound') return fly(`<span class="ob-ic snowy">${icon('grow', { size: 30 })}</span>`, from, hud.size, { dur: 640, cls: 'pill' });
    fly(thumb(e.kind, 44), from, hud.power, { dur: 640 });
  }

  return { renderLegend, update, picked, hide: () => hideTip(performance.now()), thumb };
}
