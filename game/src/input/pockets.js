/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Pockets and the merchant's panel (retours 48–50, rules ≥ 31): the HUD side of client/items.js.
//
// - Three pockets under the play area: V, B, N on the keyboard, LB, Y, RB on a gamepad, three round
//   buttons beside the roll button on a touch screen (a tap or a click works everywhere).
// - At the merchant's stall the same three keys buy the object shown just above them (the panel
//   lines up with the pockets); a tap or a click on an object buys it too. The run goes on: one buys
//   while walking past, without stopping (the menu is never modal, so the stick keeps steering).
// - This only queues intents: the next simulated tick carries the action (items.js), the simulation
//   (and the server's replay) decides whether it happens.
import { gamepad } from './gamepad.js';
import { SH } from '../app/study-hooks.js'; // perf study hooks (qx=domLean): one test when off
import { icon } from '../ui/icons.js';
import { t, num } from '../i18n/i18n.js';
import { SHOP_ITEMS, POCKETS, itemByCode, itemById, itemPrice, itemDuration, actUse, actBuy, purseOf, stockLeft } from '../sim/items.js';

// Line icons (24×24, stroke = currentColor), same style as icons.js
const P = {
  seau: '<path d="M5.5 9.5h13l-1.6 10.5H7.1z"/><path d="M7.5 9.5C7.5 5 16.5 5 16.5 9.5"/><path d="M5 9.5c.8-1.8 2.6-2.2 3.8-1.2 1-1.5 3.6-1.6 4.6-.1 1.3-.9 3.2-.5 4.6 1.3"/><path d="M8.5 14h7"/>',
  fusee:
    '<path d="M12 2.5c3 2.2 4.4 5.6 4.4 9.5l-1.9 3h-5l-1.9-3c0-3.9 1.4-7.3 4.4-9.5z"/><circle cx="12" cy="9" r="1.6"/><path d="M7.6 12 5 15.8l3.6.6M16.4 12l2.6 3.8-3.6.6"/><path d="M10.4 18l-.6 3M13.6 18l.6 3M12 18v3.6"/>',
  aimant: '<path d="M6 4v8a6 6 0 0 0 12 0V4"/><path d="M6 4h4v8a2 2 0 0 0 4 0V4h4"/><path d="M6 8h4M14 8h4"/>',
  ressort: '<path d="M6 21h12M6 3h12"/><path d="M8 18.5l8-2-8-2.5 8-2.5-8-2.5 8-2.5-8-1.5"/>',
  roulade: '<path d="M12 12c-2-3-3.5-4.5-5.5-4.5a4.5 4.5 0 0 0 0 9c2 0 3.5-1.5 5.5-4.5s3.5-4.5 5.5-4.5a4.5 4.5 0 0 1 0 9c-2 0-3.5-1.5-5.5-4.5z"/>',
  pierre: '<path d="M3.5 17.5 6 9l5-3.5 6.5 1.5 3.5 6-2 6-8.5 1z"/><path d="M11 5.5 10 11l-5.5 6M10 11l10 2.2M13 20l-1-4.5"/>',
  marchand:
    '<path d="M3.5 9h17l-1.6-4.5H5.1z"/><path d="M3.5 9c0 1.4 1.2 2.5 2.8 2.5S9 10.4 9 9c0 1.4 1.2 2.5 2.8 2.5s2.8-1.1 2.8-2.5c0 1.4 1.2 2.5 2.8 2.5S20.5 10.4 20.5 9"/><path d="M5 11.5V20h14v-8.5"/><path d="M10 20v-5h4v5"/>',
};
export function itemIcon(id, { size = 26 } = {}) {
  return `<svg class="ico" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${P[id] || ''}</svg>`;
}

const KEYS = { KeyV: 0, KeyB: 1, KeyN: 2 };
const PAD = ['LB', 'Y', 'RB'];
const KEY_TXT = ['V', 'B', 'N'];
const NO = { purse: 'shop.noPurse', full: 'shop.full', stock: 'shop.soldOut', far: '' }; // i18n keys
/** An item's name and what it does, in the page's language. */
const nameOf = (it) => t(`item.${it.id}.name`);
const shortOf = (it) => t(`item.${it.id}.short`);
const APPROACH = 3000; // world units (300 m): « Merchant in … m » in the HUD

export class Pockets {
  /** hud: the HUD element; audio: play(name, vol); kind(): last input kind ('touch' | 'keys' | 'mouse' | 'pad'). */
  constructor({ hud, audio, kind }) {
    this.audio = audio;
    this.kind = kind;
    this.enabled = false;
    this.q = null; // { use: slot } or { buy: j }
    this.sig = '';
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('../../styles/pockets.css', import.meta.url).href;
    document.head.append(link);
    this.root = document.createElement('div');
    this.root.className = 'poches';
    this.root.hidden = true;
    this.root.innerHTML = `<div id="shop" class="shop" hidden><div class="shop-h">${itemIcon('marchand', { size: 20 })}<b>${t('shop.merchant')}</b><span class="shop-purse">${icon('flake', { size: 16 })}<b>0</b></span></div><div class="shop-row"></div><div class="shop-msg" aria-live="polite"></div></div><div class="pk-row"></div>`;
    hud.append(this.root);
    this.shopEl = this.root.querySelector('.shop');
    this.row = this.root.querySelector('.pk-row');
    this.row.innerHTML = Array.from(
      { length: POCKETS },
      (_, s) =>
        `<button class="pocket empty" data-s="${s}" aria-label="${t('shop.pocket', { n: s + 1 })}"><span class="pk-ic"></span><i class="pk-time"></i><kbd class="pk-key">${KEY_TXT[s]}</kbd></button>`,
    ).join('');
    this.pockets = [...this.row.querySelectorAll('.pocket')];
    for (const b of this.pockets) {
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.press(Number(b.dataset.s), true);
      });
    }
    this.chip = document.createElement('span');
    this.chip.className = 'chip shop-chip';
    this.chip.hidden = true;
    this.chip.innerHTML = `${itemIcon('marchand', { size: 18 })}<b></b>`;
    hud.querySelector('.hud-loot')?.append(this.chip);
    addEventListener('keydown', (e) => {
      if (!this.enabled || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const s = KEYS[e.code];
      if (s == null) return;
      e.preventDefault();
      this.press(s);
    });
    PAD.forEach((b, s) =>
      gamepad.on(b, () => {
        if (this.enabled) this.press(s);
      }),
    );
  }

  /** A pocket key: at the merchant it buys the object above it, elsewhere it uses the pocket. */
  press(s, direct = false) {
    if (!this.enabled) return;
    const shop = this.shop;
    // a tap on a pocket uses it even at the merchant (his objects have their own buttons)
    this.q = shop && !direct && s < shop.offer.length ? { buy: s } : { use: s };
  }

  /** The action of the next tick (items.js input bits), consumed. */
  takeAction(sim) {
    const q = this.q;
    this.q = null;
    if (!q || !sim?.shops) return 0;
    return q.buy != null ? actBuy(q.buy) : actUse(q.use);
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) this.q = null;
  }

  /** Every frame: pockets, the merchant's panel, the « Merchant in … m » chip. */
  render(sim, playing) {
    if (SH.lean !== null && this.#leanSame(sim, playing)) return; // perf study (qx=domLean): nothing changed, nothing written
    const show = Boolean(playing && sim?.shops);
    this.root.hidden = !show;
    if (!show) {
      this.chip.hidden = true;
      this.shop = null;
      return;
    }
    const p = sim.p;
    const kind = this.kind();
    this.root.dataset.kind = kind;
    const shop = (this.shop = p.dead ? null : sim.shops.at(p.x, p.y));
    const purse = purseOf(sim);
    // pockets
    p.pockets.forEach((code, s) => {
      const b = this.pockets[s];
      const it = itemByCode(code);
      const id = it?.id || '';
      if (b.dataset.id !== id) {
        b.dataset.id = id;
        b.querySelector('.pk-ic').innerHTML = it ? itemIcon(id, { size: kind === 'touch' ? 28 : 26 }) : '';
        b.classList.toggle('empty', !it);
        b.style.setProperty('--c', it?.color || 'transparent');
        b.setAttribute('aria-label', it ? t('shop.itemAria', { name: nameOf(it), short: shortOf(it) }) : t('shop.pocketEmpty', { n: s + 1 }));
        b.title = it ? t('shop.itemTitle', { name: nameOf(it), short: shortOf(it) }) : t('shop.emptyPocket');
      }
      const on = p.using[s] > 0;
      b.classList.toggle('on', on);
      const dur = sim.itemTicks?.[id] || itemDuration(it, sim.rules) || 1;
      b.querySelector('.pk-time').style.width = on ? `${Math.round((p.using[s] / dur) * 100)}%` : '0';
      const key = kind === 'pad' ? PAD[s] : KEY_TXT[s];
      const k = b.querySelector('.pk-key');
      if (k.textContent !== key) k.textContent = key;
    });
    // the merchant's panel (only in his zone)
    this.shopEl.hidden = !shop;
    if (shop) {
      const sig = `${shop.n}|${purse}|${kind}|${shop.offer.map((c, j) => stockLeft(sim, shop, j)).join(',')}|${p.pockets.join(',')}|${p.using.map((u) => (u ? 1 : 0)).join('')}`;
      if (sig !== this.sig) {
        this.sig = sig;
        this.shopEl.querySelector('.shop-purse b').textContent = purse;
        const full = p.pockets.every((c, s) => c || p.using[s]);
        this.shopEl.querySelector('.shop-row').innerHTML = shop.offer
          .map((code, j) => {
            const it = itemByCode(code);
            const price = itemPrice(it, sim.rules);
            const left = stockLeft(sim, shop, j);
            const no = left <= 0 ? 'stock' : purse < price ? 'purse' : full ? 'full' : '';
            const key = kind === 'pad' ? PAD[j] : kind === 'touch' ? '' : KEY_TXT[j];
            return `<button class="shop-it${no ? ' no ' + no : ''}${it.rare ? ' rare' : ''}" data-j="${j}" style="--c:${it.color}" aria-label="${t('shop.buy', { name: nameOf(it), short: shortOf(it), n: price })}" title="${t('shop.itemTitle', { name: nameOf(it), short: shortOf(it) })}">${itemIcon(it.id, { size: 30 })}<b>${nameOf(it)}</b><small>${shortOf(it)}</small><span class="price">${icon('flake', { size: 14 })}${price}</span><span class="stock">${left > 0 ? '×' + left : t('shop.soldOut')}</span>${key ? `<kbd>${key}</kbd>` : ''}</button>`;
          })
          .join('');
        for (const b of this.shopEl.querySelectorAll('.shop-it'))
          b.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (this.enabled) this.q = { buy: Number(b.dataset.j) };
          });
      }
    } else this.sig = '';
    // the next merchant up the map
    const next = shop ? null : sim.shops.ahead(p.y);
    const d = next ? p.y - next.y : Infinity;
    this.chip.hidden = !(d > 0 && d < APPROACH);
    if (!this.chip.hidden) this.chip.querySelector('b').textContent = t('shop.ahead', { dist: num(Math.max(1, Math.round(d / 10))) });
  }

  /** Perf study (qx=domLean): true when nothing render() shows has changed since it last ran in full
   *  (what it reads, in one string). The page's lean generation is in it: a flip writes everything once. */
  #leanSame(sim, playing) {
    let sig = `${SH.lean.gen}|`;
    if (playing && sim?.shops) {
      const p = sim.p;
      const shop = p.dead ? null : sim.shops.at(p.x, p.y);
      const next = shop ? null : sim.shops.ahead(p.y);
      const d = next ? p.y - next.y : Infinity;
      sig += `${this.kind()}|${purseOf(sim)}|${p.pockets.join(',')}|`;
      for (let s = 0; s < p.using.length; s++) {
        const dur = sim.itemTicks?.[itemByCode(p.pockets[s])?.id || ''] || itemDuration(itemByCode(p.pockets[s]), sim.rules) || 1;
        sig += `${p.using[s] > 0 ? Math.round((p.using[s] / dur) * 100) : -1},`;
      }
      sig += shop
        ? `|${shop.n}|${shop.offer.map((c, j) => stockLeft(sim, shop, j)).join(',')}`
        : `|-|${d > 0 && d < APPROACH ? Math.max(1, Math.round(d / 10)) : ''}`;
    }
    if (sig === this.leanSig) return true;
    this.leanSig = sig;
    return false;
  }

  /** Feedback of the simulation's events (the server replays the same). */
  onEvent(e) {
    const a = this.audio;
    if (e.k === 'buy') {
      a.play('coin');
      a.play('power', 0.6);
      this.#flash(this.pockets[e.s], 'got');
      const it = itemById(e.id);
      this.#msg(t('shop.got', { name: it ? nameOf(it) : '' }), 'ok');
    } else if (e.k === 'buyNo') {
      if (!NO[e.why]) return;
      a.play('bump');
      this.#msg(t(NO[e.why]), 'no');
      this.#flash(this.shopEl, 'shake');
    } else if (e.k === 'use') {
      a.play(e.id === 'roulade' ? 'dash' : e.id === 'seau' ? 'snow' : 'power');
      if (e.id === 'pierre') a.play('break', 0.7);
      this.#flash(this.pockets[e.s], 'go');
    } else if (e.k === 'wreck' || e.k === 'derail') {
      a.play('car');
      a.play('break');
      gamepad.rumble(e.k === 'derail' ? 320 : 180, 0.8);
    }
  }

  #flash(el, cls) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  #msg(text, cls) {
    const m = this.shopEl.querySelector('.shop-msg');
    m.textContent = text;
    m.className = 'shop-msg ' + cls;
    clearTimeout(this.msgT);
    this.msgT = setTimeout(() => (m.textContent = ''), 1600);
  }
}

/** The legend (Help screen): the merchant's objects, their price and what they do. */
export function renderShopLegend(el) {
  if (!el) return;
  el.innerHTML = SHOP_ITEMS.map(
    (it) =>
      `<li tabindex="0" class="ob-row"><span class="ob-thumb"><span class="ob-badge" style="--c:${it.color};width:52px;height:52px">${itemIcon(it.id, { size: 29 })}</span></span><div class="ob-body"><div class="ob-name">${nameOf(it)}${it.rare ? ` <small>${t('shop.rare')}</small>` : ''}</div><div class="ob-fx"><span class="ob-ic gold">${icon('flake', { size: 20 })}</span><b class="ob-tx">${it.price}</b></div><div class="ob-text">${shortOf(it)}</div></div></li>`,
  ).join('');
}
