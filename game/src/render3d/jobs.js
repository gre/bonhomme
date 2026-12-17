/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// build jobs: the costly pieces of the 3D view (map pieces, decor chunks with their
// painted signs, fall markers) are built in small steps spread over frames, well before they come
// into view.
//  - a job is a generator: each `yield` ends a small step (one house, one shore of the lava, one slice
//    of a merge, one sign canvas…); its return value is the finished piece;
//  - jobs run nearest first (the piece that comes into view soonest), within a small time budget per
//    frame (`run`, from the renderer's draw) and in the idle time between frames (requestIdleCallback:
//    as much as the frame leaves free);
//  - the piece is only put on the scene once finished (by its owner, which claims `value`);
//  - deadline: a piece about to come into view whose job is not finished is finished at once
//    (`finish`): never half a piece on screen;
//  - a job nobody asked for this frame (its piece scrolled away, quality changed…) is dropped.
const now = () => performance.now();

export class Jobs {
  constructor() {
    this.map = new Map(); // key -> job
    this.frame = 0;
    this.idleOn = false;
    this.idleUntil = 0; // ms budget left to the idle callback of this frame
    // perf study hooks (docs/PERF.md « Study branch only »), each one test when off
    this.noIdle = false; // qx=noIdle: the jobs stepped inside the frames only
    this.onStep = null; // qx=hitch: (job, ms) after each step
  }

  /** Perf study (qx=noIdle): no step from the idle time between frames while on. */
  setNoIdle(on) {
    this.noIdle = Boolean(on);
    if (!on && this.#next()) this.#idle();
  }

  /** The job of `key` (made with `make()` on first ask), asked for this frame. `y`: where its piece
   *  comes into view (the larger, the sooner). */
  want(key, y, label, make) {
    let j = this.map.get(key);
    if (!j) {
      j = { key, y, label, make, it: null, done: false, value: undefined, ms: 0, steps: 0, seen: 0 };
      this.map.set(key, j);
      this.#idle();
    }
    j.y = y;
    j.seen = this.frame;
    return j;
  }

  /** Takes the finished piece of `j` (the job is forgotten). */
  take(j) {
    this.map.delete(j.key);
    return j.value;
  }

  /** Its piece is coming into view: finished now. */
  finish(j) {
    if (j.done) return j.value;
    while (!j.done) this.#step(j);
    return j.value;
  }

  #step(j) {
    const t = now();
    if (!j.it) {
      const made = j.make();
      if (!made || typeof made.next !== 'function') {
        j.done = true;
        j.value = made;
        j.steps++;
        const ms = now() - t;
        j.ms += ms;
        if (this.onStep !== null) this.onStep(j, ms);
        return;
      }
      j.it = made;
    }
    const r = j.it.next();
    j.steps++;
    if (r.done) {
      j.done = true;
      j.value = r.value;
    }
    const ms = now() - t;
    j.ms += ms;
    if (this.onStep !== null) this.onStep(j, ms);
  }

  /** The job to step next: not done, nearest to the view. */
  #next() {
    let best = null;
    for (const j of this.map.values()) if (!j.done && (!best || j.y > best.y)) best = j;
    return best;
  }

  /** Steps jobs for about `ms` (from the draw: after the frame's own work). */
  run(ms) {
    const end = now() + ms;
    let j;
    while (now() < end && (j = this.#next())) this.#step(j);
  }

  /** End of the frame: drops the jobs nobody asked for (their piece is gone), next frame. */
  endFrame() {
    for (const [k, j] of this.map) if (j.seen !== this.frame) (this.map.delete(k), j.it?.return());
    this.frame++;
  }

  /** Drops every job (quality changed: the pieces are built anew). */
  clear() {
    for (const j of this.map.values()) j.it?.return();
    this.map.clear();
  }

  get pending() {
    let n = 0;
    for (const j of this.map.values()) if (!j.done) n++;
    return n;
  }

  /** Idle time between frames: steps the nearest jobs while the browser has time left (at most 8 ms
   *  at once), then asks again as long as there is work. */
  #idle() {
    if (this.idleOn || this.noIdle || typeof requestIdleCallback !== 'function') return;
    this.idleOn = true;
    requestIdleCallback((d) => {
      this.idleOn = false;
      if (this.noIdle) return; // (turned on since this callback was asked for)
      const end = now() + Math.min(8, d.timeRemaining() - 1);
      let j;
      while (now() < end && (j = this.#next())) this.#step(j);
      if (this.#next()) this.#idle();
    });
  }
}
