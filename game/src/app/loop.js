/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The frame loop. The world runs on the clock: its current tick is (now − epoch) / TICK_MS, and the
// simulation is stepped until it gets there, so the cars and the cannons are where they would be for
// anyone playing this village at this moment.
import { DIR_X, DIR_Y, trainAt, smoothstep } from '../sim/sim.js';
import { audio } from '../audio/audio.js';
import { app, ctx, inRunMode } from './state.js';
import { $ } from './dom.js';
import { menuSim, menuBg, bgPaint, bgMeasure, bgWait, paintedScreen, paintStill, stepCamera, camPoint, camAtStart, BG_FPS } from './menu-bg.js';
import { stepRun, resumeCountdown } from './run.js';
import { updateHud, renderLoot, dangerTick } from './hud.js';
import { renderSettings, renderQualityBtn, renderClock, renderHome } from './screens.js';
import { adaptFrame, applyPending, qualityPending } from './quality.js';
import { echoes, worldCarrots, worldBoard, worldLines, lerpAngle } from './world-view.js';
import { renderNetInfo } from './online-ui.js';
import { mySkin } from '../local/outfit.js';
import { renderEmoteBtn } from './emotes.js';
import { STUDY } from '../render3d/study.js';
import { SH, PRE } from './study-hooks.js'; // perf study hooks: each one test when off

// ?fige=N (perf study): the run stops stepping after its tick N (the world, the snowman and the world clock
// stand still, the rendering goes on): the same picture to measure before and after a change. Infinity: never.
const FIGE = STUDY.fige;

let last = performance.now();
let clockAt = 0;
let bellAt = 0;

/** A run is going on (to the end of the death animation): no change of quality then. */
const busy = () => inRunMode() || (app.mode === 'dead' && app.screen !== 'dead');

/** Blizzard wind level in the run: sheltered among houses or trees, a bit stronger when going fast. */
const WIND_SHELTER = { village: 0.55, workshop: 0.55, forest: 0.75 };
function windLevel(sim, p) {
  let shelter = 1;
  for (const cw of sim.active.values()) {
    const z = cw.chunk.zone;
    if (z && WIND_SHELTER[z.kind] && p.y > z.y0 - 60 && p.y < z.y1 + 60) shelter = WIND_SHELTER[z.kind];
  }
  const speed = Math.min(1, Math.hypot(p.vx || 0, p.vy || 0) / 0.6); // walk 0.25, roll ~0.78 px/ms
  return shelter * (0.85 + 0.3 * speed);
}

/** Railway crossings near the snowman: the bell rings while a train is announced. */
function trainBell(now) {
  const sim = app.sim;
  if (sim.rules < 4 || now - bellAt < 520 || !inRunMode()) return;
  for (const cw of sim.active.values()) {
    const z = cw.chunk.zone;
    if (z?.kind === 'train' && Math.abs(z.y0 - sim.p.y) < 700 && trainAt(z, sim.t).warn) {
      bellAt = now;
      audio.play('bell');
      return;
    }
  }
}

const SWAP_MS = 450; // the snowy veil over the menu while the next village is built
let swapping = false;

/** The village may have changed now (the Daily / Hourly switch): checked at the next frame. */
export const villageChanged = () => void (clockAt = 0);

/** Every second: the countdown on the home screen, and a new village when the period turns or the player
 *  picks the other one (in the menu; a run goes on in the village it started in). A veil hides the rebuild. */
function tickClock(now) {
  if (now - clockAt < 1000 || swapping) return;
  clockAt = now;
  renderNetInfo();
  if (app.mode !== 'menu') return;
  const v = ctx.backend.village();
  if (v.key === app.village?.key) return void (app.screen === 'home' && renderClock());
  swapping = true;
  document.body.classList.add('village-swap');
  setTimeout(() => {
    if (app.mode === 'menu') {
      app.village = ctx.backend.village(); // read again: the period may have been switched meanwhile
      menuSim(true);
      if (app.screen === 'home') renderHome();
    }
    // two frames on the new village under the veil, then it lifts
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document.body.classList.remove('village-swap');
        swapping = false;
      }),
    );
  }, SWAP_MS);
}

/** Music, wind, cars and danger. Silent when standing still, louder with danger (as in 2014). */
function sounds(sim, p) {
  if (app.mode !== 'playing') {
    audio.updateCars([], null, false);
    audio.setWind(0.6); // menus and pauses: the blizzard a little further away
    audio.updateMusic({ active: false, level: 0 });
    return;
  }
  let danger = 0;
  for (const c of sim.cars) {
    const d = Math.hypot(c.x - p.x, c.y - p.y);
    const s = Math.max(0, Math.min(1, (300 - d) / 250));
    danger += s * s * (3 - 2 * s) * 0.6;
    if (d < 80 && !app.whooshed.has(c.key)) {
      app.whooshed.add(c.key);
      audio.play('whoosh', 0.4);
    }
  }
  audio.updateCars(sim.cars, p, true);
  audio.honks(sim.cars, p, sim.hitCars);
  const moving = p.vx || p.vy;
  // the music fades in once the run really starts (50 m → 100 m)
  const ramp = Math.max(0, Math.min(1, ((sim.score || 0) - 50) / 50));
  if (ramp > 0)
    audio.updateMusic({
      active: true,
      desiredMood: p.lava || danger > 1.2 ? 'intense' : 'normal',
      still: !moving,
      level: ramp * (moving ? 0.36 + Math.min(0.64, danger / 3) : 0.16),
    });
  else audio.updateMusic({ active: false, level: 0 });
  audio.setWind(windLevel(sim, p));
}

/** Facing, walk cycle and footprints of our snowman. */
function cosmetics(p, dt, now) {
  const r = ctx.renderer;
  if (app.mode === 'playing' && p.dir && (p.vx || p.vy) && !p.dead) {
    app.face = lerpAngle(app.face, Math.atan2(DIR_Y[p.dir], DIR_X[p.dir]), 1 - Math.pow(0.8, dt / 16.7));
    app.walk += dt * 0.018;
    app.footAcc += dt;
    app.stepAcc += dt;
    if (app.footAcc > (r.footEvery || 130)) {
      app.footAcc = 0;
      app.footSide = -app.footSide;
      r.foot(p.x, p.y, app.face, app.footSide, p.w * 0.25);
    }
    if (app.stepAcc > 290) {
      app.stepAcc = 0;
      audio.play('step');
    }
  }
  app.squash = Math.max(0, app.squash - dt * 0.004);
  if (app.mode === 'playing' && p.lava && now - (app.sizzleAt || 0) > 520) {
    app.sizzleAt = now; // he keeps sizzling on the lava
    audio.play('sizzle', 0.45);
  }
}

/** In a run, the other players fade out as I cross them (2014's curve: from 40 units + my width away, down
 *  to 10 % when they overlap me), so that they never hide what is in front of me. */
/** The other players: always a little see-through (OTHERS_ALPHA), and fading out as I cross them, in a run. */
const OTHERS_ALPHA = 0.9;
function crossFade(others, p) {
  const crossing = inRunMode() && !p.dead;
  for (const o of others) o.alpha = OTHERS_ALPHA * (crossing ? 1 - 0.9 * smoothstep(40 + p.w, p.w / 2, Math.hypot(o.x - p.x, o.y - p.y)) : 1);
  return others;
}

function frame(now) {
  requestAnimationFrame(frame);
  if (SH.cap !== null && SH.cap(now)) return; // perf study (qx=cap:<fps>): a steady cap, the world clock goes on
  if (SH.frame !== null) SH.frame(now); // perf study (?rejoue=, qx=hitch, qx=preSplit)
  const P = SH.pre; // perf study (qx=preSplit): the parts of this callback timed; null when off
  const r = ctx.renderer;
  if (applyPending(busy())) renderSettings(); // between two runs only
  // menus: 30 fps (live) or 10 fps (still); pause and end screens on high quality: a live painting, 30 fps
  const bg = menuBg();
  const cap = bg ? BG_FPS[bg] : paintedScreen() ? 30 : 0;
  if (cap && r.ready !== false && now - last < 1000 / cap - 4) return;
  const raw = now - last;
  const dt = Math.min(100, raw);
  last = now;
  const pending = qualityPending();
  if (!cap && SH.cap === null && adaptFrame(raw, { inRun: busy(), mode: app.mode, sim: app.sim })) renderSettings(); // capped frames would look slow
  else if (qualityPending() !== pending) renderQualityBtn(); // a step now waits for the end of the run (or not anymore)
  if (bg && r.ready === false) bgWait(now);
  else if (bg && bgMeasure(raw, bg)) renderSettings();
  tickClock(now);
  if (!app.sim) menuSim();
  const sim0 = app.sim;
  if (!sim0) return;
  if (P !== null) P.mark(PRE.head);

  // follow the world clock
  const target = Math.floor(ctx.backend.worldTick(app.epoch));
  if (inRunMode()) {
    let n = 0;
    while (app.sim.w < target && app.sim.tick < FIGE && inRunMode() && n++ < 600) {
      stepRun();
      resumeCountdown();
    }
    resumeCountdown();
  } else if (bg === 'live') stepCamera(target);
  else if (bg === 'still') {
    if (!camAtStart()) menuSim(true); // the world stands still behind the menu
  } else if (app.mode === 'menu' && target - app.sim.w > 600) menuSim(true);

  const sim = app.sim;
  const p = sim.p;
  if (P !== null) P.mark(PRE.loop);
  cosmetics(p, dt, now);
  if (P !== null) P.mark(PRE.cos);
  sounds(sim, p);
  if (P !== null) P.mark(PRE.snd);
  r.update(dt);
  if (P !== null) P.mark(PRE.upd);
  const hud = SH.noHud === 0; // perf study (qx=noHud): the frame's HUD writes left out
  if ((app.lootN = (app.lootN || 0) + 1) % 6 === 0 && hud) (renderLoot(), renderEmoteBtn());
  if (hud) ctx.pockets.render(sim, inRunMode());
  if (P !== null) P.mark(PRE.hud);
  trainBell(now);
  if (P !== null) P.mark(PRE.snd);
  if (app.mode === 'menu') r.follow(camPoint(), dt);
  else if (app.mode !== 'dead' || now - app.deadAt < 3000) r.follow(p, dt, false, app.mode === 'dead' && app.screen !== 'dead');
  if (P !== null) P.mark(PRE.cam);
  // menus and pause: the build jobs of the coming pieces get more time per frame
  r.idle = app.mode === 'menu' || app.mode === 'paused';
  const view = {
    sim,
    time: now,
    wtime: sim.t, // the world clock: what moves in the world moves the same on every device
    serverNow: ctx.backend.now(),
    fans: ctx.backend.fans(),
    me:
      app.mode === 'menu'
        ? null
        : {
            face: app.face,
            walk: app.walk,
            skin: mySkin(),
            squash: app.squash,
            frozen: app.mode === 'paused' || app.mode === 'resuming',
            path: app.framePath,
            dashPath: app.frameDash,
            emote: ctx.backend.myEmote?.() || null,
          },
    others: [...echoes(), ...crossFade(ctx.backend.others(), p)], // in the menu too: the players of my room in their runs
    carrots: worldCarrots(),
    lines: worldLines(),
    board: worldBoard(),
    monthBest: inRunMode() ? app.bestAtStart : 0, // confetti when passing the hour's best (in a run)
    playing: app.mode !== 'menu', // the crowd's placards stay as they are during a run
    village: (app.mode === 'menu' ? app.village : app.run?.village || app.village)?.name || '',
    danger: dangerTick(),
    moment: app.mode === 'paused' ? 'pause' : app.mode === 'dead' && app.screen === 'dead' ? 'fin' : bgPaint(bg) ? 'menu' : null, // painted looks (high)
    still: paintStill(),
  };
  if (P !== null) P.mark(PRE.view);
  r.draw(view);
  if (P !== null) P.mark(PRE.draw);
  if (hud) {
    const stick = app.mode === 'playing' ? ctx.input.joystick() : null;
    if (SH.lean !== null) SH.lean.stick(stick); // perf study (qx=domLean)
    else {
      const stickEl = $('stick');
      stickEl.hidden = !stick;
      if (stick) {
        stickEl.style.transform = `translate(${stick.x - stick.r}px, ${stick.y - stick.r}px)`;
        stickEl.style.width = stickEl.style.height = `${stick.r * 2}px`;
        stickEl.firstElementChild.style.transform = `translate(${stick.kx * stick.r}px, ${stick.ky * stick.r}px)`;
      }
    }
  }
  app.framePath = [];
  app.frameDash = [];
  if (hud && inRunMode()) updateHud();
  if (P !== null) P.mark(PRE.post);
  if (SH.frameEnd !== null) SH.frameEnd(); // perf study (qx=hitch)
}

export const startLoop = () => requestAnimationFrame(frame);
