/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Inputs → one direction per tick (0 = idle, 1..32), from keyboard, pointer joystick
// (touch or mouse drag) and gamepad (left stick or D-pad).
import { gamepad } from './gamepad.js';
import { DIRS } from '../sim/sim.js';

const KEYS = {
  ArrowUp: [0, -1],
  KeyW: [0, -1], // KeyW = Z on AZERTY (physical position)
  ArrowDown: [0, 1],
  KeyS: [0, 1],
  ArrowLeft: [-1, 0],
  KeyA: [-1, 0], // KeyA = Q on AZERTY
  ArrowRight: [1, 0],
  KeyD: [1, 0],
};

export class Input {
  constructor(area) {
    this.held = new Set();
    this.stick = null; // { id, x, y, kx, ky, r }
    this.enabled = false;
    this.last = { x: 0, y: 0 };
    this.dashQ = false;
    this.jumpQ = false;
    addEventListener('keydown', (e) => {
      // small jump: Space (or E) (edge-triggered)
      if ((e.code === 'Space' || e.code === 'KeyE') && this.enabled) {
        if (!e.repeat) this.jumpQ = true;
        e.preventDefault();
        return;
      }
      // dash / roll: C or Shift (edge-triggered)
      if ((e.code === 'KeyC' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') && this.enabled) {
        if (!e.repeat) this.dashQ = true;
        e.preventDefault();
        return;
      }
      if (KEYS[e.code]) {
        this.held.add(e.code);
        if (this.enabled) e.preventDefault();
      }
    });
    addEventListener('keyup', (e) => this.held.delete(e.code));
    addEventListener('blur', () => {
      this.held.clear();
      this.stick = null;
    });
    area.addEventListener('pointerdown', (e) => {
      if (!this.enabled || this.stick) return;
      const r = Math.max(42, Math.min(70, Math.min(innerWidth, innerHeight) * 0.11));
      this.stick = { id: e.pointerId, x: e.clientX, y: e.clientY, kx: 0, ky: 0, r };
      area.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    area.addEventListener('pointermove', (e) => {
      const s = this.stick;
      if (!s || s.id !== e.pointerId) return;
      let dx = (e.clientX - s.x) / s.r;
      let dy = (e.clientY - s.y) / s.r;
      const m = Math.sqrt(dx * dx + dy * dy);
      if (m > 1) {
        // the base follows the finger when dragged too far (comfortable on phones)
        s.x += (dx / m) * (m - 1) * s.r;
        s.y += (dy / m) * (m - 1) * s.r;
        dx /= m;
        dy /= m;
      }
      s.kx = dx;
      s.ky = dy;
    });
    const end = (e) => {
      if (this.stick && this.stick.id === e.pointerId) this.stick = null;
    };
    area.addEventListener('pointerup', end);
    area.addEventListener('pointercancel', end);
  }

  vector() {
    let x = 0;
    let y = 0;
    for (const k of this.held) {
      x += KEYS[k][0];
      y += KEYS[k][1];
    }
    if (this.stick) {
      const m = Math.sqrt(this.stick.kx ** 2 + this.stick.ky ** 2);
      if (m > 0.22) ((x += this.stick.kx), (y += this.stick.ky));
    }
    if (gamepad.connected) {
      const st = gamepad.stick('left');
      if (Number.isFinite(st.x) && Number.isFinite(st.y)) {
        x += st.x;
        y += st.y;
      }
      if (gamepad.held('Up')) y -= 1;
      if (gamepad.held('Down')) y += 1;
      if (gamepad.held('Left')) x -= 1;
      if (gamepad.held('Right')) x += 1;
    }
    this.last = { x, y };
    return this.last;
  }

  /** Quantised direction for the simulation. */
  dir() {
    const { x, y } = this.vector();
    if (x * x + y * y < 0.2 * 0.2) return 0;
    const a = Math.atan2(y, x);
    const i = ((Math.round(a / ((Math.PI * 2) / DIRS)) % DIRS) + DIRS) % DIRS;
    return i + 1;
  }

  reset() {
    this.stick = null;
    this.dashQ = false;
    this.jumpQ = false;
  }

  queueJump() {
    if (this.enabled) this.jumpQ = true;
  }

  takeJump() {
    const j = this.jumpQ;
    this.jumpQ = false;
    return j;
  }

  /** Ask for a dash on the next tick (gamepad A, touch button). */
  queueDash() {
    if (this.enabled) this.dashQ = true;
  }

  /** True once per requested dash (consumed by the next simulated tick). */
  takeDash() {
    const d = this.dashQ;
    this.dashQ = false;
    return d;
  }

  joystick() {
    return this.stick;
  }
}
