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
//  - jobs run nearest first (the piece that comes into view soonest), within the time the frame has left
//    of its 1/60 s (`share`, from the renderer's draw) and in the idle time between frames
//    (requestIdleCallback: as much as the frame leaves free);
//  - a frame with nothing left does no work while the next piece is far: the work goes to a later frame.
//    The nearer that piece, the more time it gets all the same (a device always late must have its pieces
//    built before they show, not all at once when they do);
//  - the piece is only put on the scene once finished (by its owner, which claims `value`);
//  - deadline: a piece about to come into view whose job is not finished is finished at once
//    (`finish`): never half a piece on screen;
//  - a job nobody asked for this frame (its piece scrolled away, quality changed…) is dropped.
const now = () => performance.now();
const FRAME_MS = 1000 / 60;
const RESERVE_MS = 4; // kept for what follows our JS in a frame (the browser's own work, the GPU process)
const CALM = 1600; // a piece this far from the view can wait for a frame with time left (world units)
const NEAR = 700; // from here on it gets the full NEAR_MS a frame, whatever the frame has left
const NEAR_MS = 2.5;
const LATE_MS = 1; // the same in a frame already over its 1/60 s: not much longer still…
const SOON = 300; // …unless the piece is this close: up to NEAR_MS as it comes to the view

export class Jobs {
  constructor() {
    this.map = new Map(); // key -> job
    this.frame = 0;
    this.idleOn = false;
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
        j.ms += now() - t;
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
    j.ms += now() - t;
  }

  /** The job to step next: not done, nearest to the view. */
  #next() {
    let best = null;
    for (const j of this.map.values()) if (!j.done && (!best || j.y > best.y)) best = j;
    return best;
  }

  /** The jobs' share of a frame already `spent` ms long: what is left of it, at most `most` ms, or what the
   *  nearest piece needs to be ready in time (`edge`: where pieces come into view). */
  share(spent, most, edge) {
    const j = this.#next();
    if (!j) return;
    const far = edge - j.y;
    const near = Math.min(1, Math.max(0, (CALM - far) / (CALM - NEAR)));
    const soon = Math.min(1, Math.max(0, (SOON - far) / SOON));
    const due = Math.max(near * (spent > FRAME_MS ? LATE_MS : NEAR_MS), soon * NEAR_MS);
    const ms = Math.max(Math.min(most, FRAME_MS - RESERVE_MS - spent), due);
    if (ms > 0) this.run(ms);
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
    if (this.idleOn || typeof requestIdleCallback !== 'function') return;
    this.idleOn = true;
    requestIdleCallback((d) => {
      this.idleOn = false;
      const end = now() + Math.min(8, d.timeRemaining() - 1);
      let j;
      while (now() < end && (j = this.#next())) this.#step(j);
      if (this.#next()) this.#idle();
    });
  }
}
