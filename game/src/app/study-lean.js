/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Perf study (study branch only, docs/STUDY.md): qx=domLean, the page written only where something changed.
// What a run writes on the page at every tick and every frame whatever happened (run.js stepRun, hud.js,
// loop.js, input/pockets.js), each behind a value kept from the last write:
//   - the three class toggles of the touch buttons (per tick): written when one changes;
//   - the controls help and the coach: every 6th tick (the coach at once on a jump or a roll: run.js);
//   - the roll hint: its sessionStorage read once, not at every tick (hud.js rollHintDue);
//   - the HUD (per frame): distance, rank, size, gauge and its two classes each written when it changes, the
//     distance as a text node (not innerHTML), the gauge in whole percents;
//   - the loot chips (every 6th frame), the pockets and the merchant chip (per frame): nothing written when
//     what they show is the same; the joystick's `hidden` when it changes;
//   - the gamepad poll (input/gamepad.js): no array, set or closure per frame.
// The hooks call `SH.lean` (study-hooks.js); this module is loaded only with ?qx=.
// (no import of the app's own modules: they need the page when loaded, this one is also loaded by the tests)
import { dashMin, powerTicks } from '../sim/sim.js';

const $ = (id) => document.getElementById(id);

let gen = 0;
let c = {}; // the values last written (emptied at each flip: everything is written once again)

export const lean = {
  get gen() {
    return gen;
  },
  /** run.js stepRun: the touch buttons' classes. */
  tick(p, sim) {
    if (c.sim !== sim) c = { sim }; // a new run: the page may have been reset
    const cool = p.dashCd > 0;
    const small = p.life <= dashMin(sim.rules);
    const air = p.air > 0 || p.jumpCd > 0;
    if (cool !== c.cool) $('btn-dash').classList.toggle('cool', (c.cool = cool));
    if (small !== c.small) $('btn-dash').classList.toggle('too-small', (c.small = small));
    if (air !== c.air) $('btn-jump').classList.toggle('cool', (c.air = air));
  },
  /** hud.js updateHud: distance, rank, size, gauge (`fmt`: a whole number in the page's language). */
  hud(score, size, rank, life, fmt) {
    if (score !== c.score) {
      c.score = score;
      const text = fmt(score);
      const el = $('hud-dist');
      if (c.dist && c.dist.parentNode === el) c.dist.nodeValue = text;
      else {
        el.innerHTML = `${text}<small> m</small>`;
        c.dist = el.firstChild?.nodeType === 3 ? el.firstChild : null;
      }
    }
    if (rank !== c.rank) $('hud-rank').textContent = c.rank = rank;
    if (size !== c.size) $('hud-size').textContent = (c.size = size).toFixed(1);
    const w = Math.round(Math.max(3, Math.min(100, (life / 500) * 100)));
    if (w !== c.w) $('hud-bar').style.width = `${(c.w = w)}%`;
    const low = life < 150;
    const crit = life < 60;
    if (low !== c.low || crit !== c.crit) {
      const el = document.querySelector('.hud-size');
      el.classList.toggle('low', (c.low = low));
      el.classList.toggle('crit', (c.crit = crit));
    }
  },
  /** hud.js renderLoot: true when its chips would show the same (nothing to write). */
  loot(sim, won) {
    const p = sim.p;
    const kind = p.scarf > 0 ? 'scarf' : p.magnet > 0 ? 'magnet' : p.cocoa > 0 ? 'cocoa' : '';
    const key = `${won}|${sim.runStats.gold}|${kind}|${kind ? Math.round((p[kind] / powerTicks(kind, sim.rules)) * 100) : ''}`;
    if (key === c.loot) return true;
    c.loot = key;
    return false;
  },
  /** loop.js: the touch joystick. */
  stick(stick) {
    const el = $('stick');
    const hidden = !stick;
    if (hidden !== c.stick) el.hidden = c.stick = hidden;
    if (!stick) return;
    el.style.transform = `translate(${stick.x - stick.r}px, ${stick.y - stick.r}px)`;
    el.style.width = el.style.height = `${stick.r * 2}px`;
    el.firstElementChild.style.transform = `translate(${stick.kx * stick.r}px, ${stick.ky * stick.r}px)`;
  },
};

/** On / off (the toggle's set). */
export function setLean(SH, on) {
  gen++;
  c = {};
  SH.lean = on ? lean : null;
}
