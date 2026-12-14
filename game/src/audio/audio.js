/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Sounds: synthesised with WebAudio (no third-party files) + the original game's music loop,
// whose volume follows the danger like in 2014 (silent when the snowman stands still),
// + a light blizzard wind ambience (vent.js) under everything.
import { createWind } from './wind.js';

const MUTE_KEY = 'bonhomme:mute'; // device setting (localStorage is fine for that)
// Two tracks of the original game (2014). Tempo grid measured offline (onset autocorrelation,
// ffmpeg): first beat and bar length in seconds; a phrase = 4 bars. `end` = loop point when the
// file ends in silence (0: the whole file).
const MUSIC_TRACKS = {
  main: { url: 'assets/music/snow_city.mp3', beat0: 0.673, bar: 2.892, end: 0 }, // ~83 BPM
  intense: { url: 'assets/music/icy_heights.mp3', beat0: 0.441, bar: 2, end: 0 }, // 120 BPM
};
const NORMAL_TRACKS = ['main']; // the normal walk (heard in full, then a wind-only pause)
const MUSIC_POS_KEY = 'bonhomme:music-pos'; // where each track was left (device setting)
const OPEN_HZ = 20000; // music low-pass fully open
const STILL_HZ = 1400; // snowman standing still: the music goes soft and far
const HUSH = { gain: 0.5, hz: 900, hold: 24 }; // a track entering quiet and muffled for ~24 s (hush)
const isBuffer = (b) => !!b && b !== 'loading';
// Doppler: a car's pitch bends with its speed toward the snowman (world px/ms). A slow "speed of sound"
// so that the bend is heard, capped to stay musical: a fast car (0.58 px/ms) ~ +3.3 then -2.8 semitones.
const DOPPLER_C = 3;
const DOPPLER_MAX = 4; // semitones, either way
// Horn after a close call: a car going past the snowman less than `gap` px beyond its hit box (car
// half height 22, the snowman's 0.3 h, as in the sim). A rare surprise: `chance` of the close calls
// honk, at most one every `every` s.
export const HORN = { gap: 40, every: 20, chance: 0.15, hitHalf: 22 };

/** 'intense' or 'normal' (the walk). */
export function musicFamily(mood) {
  return mood === 'intense' ? 'intense' : 'normal';
}

/** The walk track after this one (a single one in this version). */
export function nextNormalTrack() {
  return 'main';
}

/** Where to start a track: where it was left, else somewhere random (not in the last 10 %). */
export function musicStartOffset(saved, duration, rnd = Math.random) {
  if (!(duration > 0)) return 0;
  if (Number.isFinite(saved) && saved >= 0) return saved % duration;
  return rnd() * duration * 0.9;
}

/** Current position in a looping track started at ctx time startedAt from offset. */
export function musicPosition(startedAt, offset, now, duration) {
  if (!(duration > 0)) return 0;
  return (offset + Math.max(0, now - startedAt)) % duration;
}

/** Start of the grid unit (bar or phrase) containing pos: tracks enter on a phrase start. */
export function gridStart(pos, beat0, unit) {
  if (!(unit > 0)) return Math.max(0, pos);
  const k = Math.floor((pos - beat0) / unit);
  return Math.max(0, beat0 + k * unit);
}

/** Seconds until the next grid boundary after pos (wrapping at the loop point len). */
export function timeToBoundary(pos, beat0, unit, len) {
  if (!(unit > 0)) return 0;
  let next = beat0 + Math.ceil((pos - beat0 + 1e-6) / unit) * unit;
  if (len > 0 && next > len) next = len; // the loop point is a boundary too
  return Math.max(0, next - pos);
}

/** Equal-power fade value at x in [0,1] (fade in: sin, fade out: cos), from -> to. */
export function equalPower(x, from, to) {
  const k = Math.max(0, Math.min(1, x));
  return to > from ? from + (to - from) * Math.sin((k * Math.PI) / 2) : to + (from - to) * Math.cos((k * Math.PI) / 2);
}

/** Doppler pitch factor of a source at (dx, dy) from the listener, moving at (rvx, rvy) relative to him. */
export function dopplerFactor(dx, dy, rvx, rvy) {
  const dist = Math.max(24, Math.hypot(dx, dy));
  const toward = Math.max(-1.5, Math.min(1.5, -(dx * rvx + dy * rvy) / dist)); // + approaching
  const semis = 12 * Math.log2(DOPPLER_C / (DOPPLER_C - toward));
  return 2 ** (Math.max(-DOPPLER_MAX, Math.min(DOPPLER_MAX, semis)) / 12);
}

/** Where a vehicle is along its heading from the snowman (< 0 coming, >= 0 gone past) and how far aside. */
export function passing(v, p) {
  const vy = v.vy || 0;
  const sp = Math.hypot(v.vx, vy) || 1;
  const dx = v.x - p.x;
  const dy = v.y - p.y;
  return { along: (dx * v.vx + dy * vy) / sp, aside: Math.abs(dx * vy - dy * v.vx) / sp };
}

/** A close call: it just went past him, beside his hit box but not far. */
export function isCloseCall(prevAlong, along, aside, p) {
  const box = (p.h || 40) * 0.3 + HORN.hitHalf; // through him (a roll, a jump over it) is no close call
  return prevAlong < 0 && along >= 0 && aside >= box && aside < box + HORN.gap;
}

class Audio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    try {
      this.muted = localStorage.getItem(MUTE_KEY) === '1';
    } catch {}
    this.musicGain = null;
    this.buffers = new Map(); // mood -> AudioBuffer | 'loading'
    this.activeTrack = null; // { mood, src, gain, ctxStart, offset, duration }
    this.fading = null; // the previous track while it fades out (at most one)
    this.pending = null; // transition waiting for the next bar/phrase: { at, kind, to, fade, fromHz, hush }
    this.quietUntil = 0; // timestamp (ms) until next track may begin (calm breathing pause)
    this.mood = 'main';
    this.normalPick = 'main';
    this._wantFam = 'normal';
    this._wantSince = 0;
    this.positions = {}; // mood -> seconds
    try {
      const saved = JSON.parse(localStorage.getItem(MUSIC_POS_KEY) || '{}');
      for (const m of Object.keys(MUSIC_TRACKS)) if (Number.isFinite(saved?.[m])) this.positions[m] = saved[m];
    } catch {}
    this._lvl = 0;
    this._inactiveSince = 0;
    this.noiseBuf = null;
    this.lastStep = 0;
    this.carVoices = null;
    this.passes = new Map(); // vehicle key -> { along, at }: to hear them go past (horns)
    this.hornAt = -Infinity;
    this.wind = null;
  }

  /** Must be called from a user gesture. */
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended' && !this.hidden) this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
    } catch {
      return;
    }
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.8;
    // near death: everything goes through a low-pass that closes (muffled, as if under the snow)
    this.muffle = this.ctx.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = 20000;
    this.muffle.Q.value = 0.7;
    this.master.connect(this.muffle).connect(this.ctx.destination);
    this.muffleLevel = 0;
    this.musicGain = this.ctx.createGain();
    this.musicGain.gain.value = 0;
    this.musicFilter = this.ctx.createBiquadFilter(); // closes when the snowman stands still
    this.musicFilter.type = 'lowpass';
    this.musicFilter.frequency.value = OPEN_HZ;
    this.musicFilter.Q.value = 0.5;
    this.musicGain.connect(this.musicFilter).connect(this.master);
    const n = this.ctx.sampleRate;
    this.noiseBuf = this.ctx.createBuffer(1, n, n);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    try {
      this.wind = createWind(this.ctx, this.master); // through master: Son off and the muffle apply
    } catch {}
    // Preload the next walk track and the short intense one (music starts at 50 m)
    this.#loadBuffer(this.normalPick);
    this.#loadBuffer('intense');
  }

  #loadBuffer(mood) {
    if (!this.ctx || !MUSIC_TRACKS[mood] || this.buffers.has(mood)) return;
    this.buffers.set(mood, 'loading');
    fetch(MUSIC_TRACKS[mood].url)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((b) => (b ? new Promise((ok, ko) => this.ctx.decodeAudioData(b, ok, ko)) : null))
      .then((buf) => {
        if (buf && this.ctx) this.buffers.set(mood, buf);
        else this.buffers.delete(mood);
      })
      .catch(() => {
        this.buffers.delete(mood);
      });
  }

  /** Remembers where each track was left (session + localStorage: a device setting). */
  #savePositions() {
    const tr = this.activeTrack;
    if (tr && this.ctx) this.positions[tr.mood] = musicPosition(tr.ctxStart, tr.offset, this.ctx.currentTime, tr.loopLen);
    try {
      localStorage.setItem(MUSIC_POS_KEY, JSON.stringify(this.positions));
    } catch {}
  }

  /** Freezes a param where it is now (even mid-ramp) and returns that value. */
  #hold(param, t) {
    const v = param.value;
    if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t);
    else {
      param.cancelScheduledValues(t);
      param.setValueAtTime(v, t);
    }
    return v;
  }

  /** Equal-power gain ramp (sum of powers constant in a crossfade: no dip, no bump). */
  #powerRamp(param, t, to, dur, start = null) {
    // fresh node: start from a known value (its .value still reads the default until rendered)
    let from = start;
    if (start === null) from = this.#hold(param, t);
    else param.setValueAtTime(start, t);
    const n = 12;
    for (let i = 1; i <= n; i++) param.linearRampToValueAtTime(equalPower(i / n, from, to), t + (dur * i) / n);
  }

  /** Filter sweep (exponential: even steps to the ear). */
  #sweep(param, t, hz, dur) {
    this.#hold(param, t);
    param.exponentialRampToValueAtTime(Math.max(40, hz), t + Math.max(0.05, dur));
  }

  /** Fades a track out (equal power + low-pass closing) and stops it; at most one fading track. */
  #release(tr, fade, toHz = 500) {
    const t = this.ctx.currentTime;
    if (this.fading && this.fading !== tr) {
      const old = this.fading; // never more than 2 sources: the older fade finishes quickly
      this.fading = null;
      try {
        this.#powerRamp(old.gain.gain, t, 0, 0.3);
        old.src.stop(t + 0.35);
      } catch {}
    }
    this.fading = tr;
    try {
      this.#powerRamp(tr.gain.gain, t, 0, fade);
      this.#sweep(tr.filter.frequency, t, toHz, fade);
      tr.src.onended = () => {
        if (this.fading === tr) this.fading = null;
        try {
          tr.gain.disconnect();
        } catch {}
      };
      tr.src.stop(t + fade + 0.1);
    } catch {}
  }

  /** Stops the active track (position kept) with a fade. */
  #stopActiveTrack(fade = 0.8, toHz) {
    const tr = this.activeTrack;
    if (!tr || !this.ctx) {
      this.activeTrack = null;
      return;
    }
    this.#savePositions();
    this.activeTrack = null;
    this.#release(tr, fade, toHz);
    // a long walk track we are leaving for the other one: free its decoded buffer (~60-130 MB)
    if (NORMAL_TRACKS.includes(tr.mood) && tr.mood !== this.normalPick) this.buffers.delete(tr.mood);
  }

  /** The normal-walk track changes: load it, free any other long one (memory). */
  #pickNormal(mood) {
    this.normalPick = mood;
    for (const m of NORMAL_TRACKS) {
      if (m !== mood && this.activeTrack?.mood !== m && this.buffers.get(m) !== 'loading') this.buffers.delete(m);
    }
    this.#loadBuffer(mood);
  }

  /**
   * Starts a track on a phrase start near where it was left (first time: somewhere random), looping,
   * with an equal-power fade-in and its low-pass opening from fromHz. hush = calm zone (quiet, muffled).
   */
  #startTrack(mood, { fade = 4, fromHz = 800, hush = false } = {}) {
    if (!this.ctx || !this.musicGain || this.activeTrack) return false;
    const buf = this.buffers.get(mood);
    if (!isBuffer(buf)) {
      this.#loadBuffer(mood);
      return false;
    }
    const meta = MUSIC_TRACKS[mood];
    const loopLen = meta.end > 0 && meta.end < buf.duration ? meta.end : buf.duration;
    const offset = Math.min(loopLen - 0.1, gridStart(musicStartOffset(this.positions[mood], loopLen), meta.beat0, meta.bar * 4));
    const t = this.ctx.currentTime;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.5;
    filter.frequency.value = fromHz;
    filter.frequency.setValueAtTime(fromHz, t);
    filter.frequency.exponentialRampToValueAtTime(hush ? HUSH.hz : OPEN_HZ, t + fade);
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    this.#powerRamp(gain.gain, t, hush ? HUSH.gain : 1, fade, 0);
    filter.connect(gain).connect(this.musicGain);

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true; // started anywhere: looping makes every part of the track reachable
    src.loopStart = 0;
    if (loopLen < buf.duration) src.loopEnd = loopLen; // skip a silent tail
    src.connect(filter);
    src.start(t, offset);

    this.activeTrack = { mood, src, filter, gain, ctxStart: t, offset, loopLen, hushUntil: hush ? t + fade + HUSH.hold : 0 };
    this.mood = mood;
    return true;
  }

  /** End of a calm zone: the track slowly comes up to full volume and brightness. */
  #updateHush(t) {
    const tr = this.activeTrack;
    if (!tr?.hushUntil || t < tr.hushUntil) return;
    tr.hushUntil = 0;
    try {
      this.#powerRamp(tr.gain.gain, t, 1, 8);
      this.#sweep(tr.filter.frequency, t, OPEN_HZ, 8);
    } catch {}
  }

  /** A scheduled transition is due (we are on a bar/phrase boundary of the current track). */
  #runPending(p, fam, nowMs) {
    if (p.kind === 'rest') {
      // a calm moment with the wind only, then the walk track again
      this.#stopActiveTrack(p.fade, 400);
      this.quietUntil = nowMs + p.fade * 1000 + 12000 + Math.random() * 8000;
      return true;
    }
    let { to, fade, fromHz, hush } = p;
    if (p.kind === 'full' && fam === 'intense') ({ to, fade, fromHz, hush } = { to: 'intense', fade: 4, fromHz: 2000, hush: false });
    if (!isBuffer(this.buffers.get(to))) {
      this.#loadBuffer(to);
      return false; // try again on a later boundary
    }
    this.#stopActiveTrack(fade, 600);
    this.#startTrack(to, { fade, fromHz, hush });
    return true;
  }

  /**
   * Music director, a small DJ (the same plan is written in French in the Kanban task):
   * - walk: snow_city, heard in full from where it was left, entering on a phrase start; intense
   *   moments (lava, traffic) play icy_heights.
   * - transitions land on the next phrase (4 bars) of the playing track — the next bar when danger
   *   comes — as long equal-power crossfades (4-8 s) with low-pass sweeps: never a hard cut, never
   *   two tracks at full volume.
   * - calm moments: after snow_city, a wind-only pause (12-20 s) before it comes back; standing
   *   still closes the music low-pass (soft and far).
   */
  updateMusic({ active = false, level = 0, desiredMood = 'normal', still = false } = {}) {
    if (!this.ctx || !this.musicGain) return;
    const nowMs = performance.now();
    const t = this.ctx.currentTime;

    if (!active || level <= 0.005) {
      this.musicGain.gain.setTargetAtTime(0, t, 0.55);
      this._lvl = 0;
      if (!this._inactiveSince) this._inactiveSince = nowMs;
      // After 2.5 s in menu/dead, stop the current track (position kept) and get ready for the next run
      if (nowMs - this._inactiveSince > 2500) {
        this.pending = null;
        const tr = this.activeTrack;
        if (tr) {
          this.#stopActiveTrack(0.8);
          if (tr.mood !== 'intense' && t - tr.ctxStart >= 30) this.#pickNormal(nextNormalTrack(tr.mood));
        }
        this.quietUntil = 0;
      }
      return;
    }

    this._inactiveSince = 0;
    this.musicGain.gain.setTargetAtTime(level * 0.55, t, level > this._lvl ? 0.25 : 0.7);
    this._lvl = level;
    if (still !== this._still) {
      this._still = still;
      this.musicFilter?.frequency.setTargetAtTime(still ? STILL_HZ : OPEN_HZ, t, still ? 1.2 : 0.6);
    }

    const fam = musicFamily(desiredMood);
    if (fam !== this._wantFam) {
      this._wantFam = fam;
      this._wantSince = nowMs;
    }
    const want = fam === 'intense' ? 'intense' : this.normalPick;
    this.#loadBuffer(want);
    this.#updateHush(t);

    const tr = this.activeTrack;
    if (this.pending) {
      const p = this.pending;
      if (p.kind === 'mood' && tr && musicFamily(tr.mood) === fam) this.pending = null; // false alarm
      else if (t >= p.at) {
        if (this.#runPending(p, fam, nowMs)) this.pending = null;
        else if (tr)
          p.at = t + timeToBoundary(musicPosition(tr.ctxStart, tr.offset, t, tr.loopLen), MUSIC_TRACKS[tr.mood].beat0, MUSIC_TRACKS[tr.mood].bar, tr.loopLen);
        else this.pending = null;
      }
      return;
    }

    if (tr) {
      const meta = MUSIC_TRACKS[tr.mood];
      const pos = musicPosition(tr.ctxStart, tr.offset, t, tr.loopLen);
      if (musicFamily(tr.mood) !== fam) {
        // a real mood change (stable a moment): quick into danger, slower back to the walk
        if (nowMs - this._wantSince >= (fam === 'intense' ? 1500 : 5000) && isBuffer(this.buffers.get(want))) {
          const intense = fam === 'intense';
          const unit = intense ? meta.bar : meta.bar * 4;
          this.pending = {
            kind: 'mood',
            at: t + timeToBoundary(pos, meta.beat0, unit, tr.loopLen),
            to: want,
            fade: intense ? 4 : 8,
            fromHz: intense ? 2000 : 700,
            hush: false,
          };
        }
        return;
      }
      if (tr.mood !== 'intense' && t - tr.ctxStart >= tr.loopLen - 12) {
        // heard (almost) in full: hand over on the next phrase
        const next = nextNormalTrack(tr.mood);
        this.#pickNormal(next);
        const at = t + timeToBoundary(pos, meta.beat0, meta.bar * 4, tr.loopLen);
        this.pending = { kind: 'rest', at, fade: 8 }; // a wind-only pause, then the walk track again
      }
      return;
    }

    // No track playing: first start of the run, or the wind-only pause is over (danger does not wait)
    if (nowMs >= this.quietUntil || fam === 'intense') this.#startTrack(want, { fade: 4, fromHz: 800 });
  }

  setMusicMood(mood) {
    if (MUSIC_TRACKS[mood]) this.mood = mood;
  }

  setMuted(m) {
    this.muted = m;
    try {
      localStorage.setItem(MUTE_KEY, m ? '1' : '0');
    } catch {}
    if (this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.05);
  }

  /** 0..1 */
  setMusic(level) {
    if (!this.musicGain) return;
    this.musicGain.gain.setTargetAtTime(level * 0.55, this.ctx.currentTime, level > this._lvl ? 0.15 : 0.6);
    this._lvl = level;
  }

  /** Wind ambience level: about 0.6 in the menus, 1 in an open snowfield, less when sheltered. */
  setWind(level) {
    this.wind?.setLevel(level);
  }

  /** Tab hidden (another tab, app in the background): silence, back when it comes to the front. */
  setHidden(h) {
    this.hidden = h;
    if (!this.ctx) return;
    if (h) {
      this.#savePositions(); // the page may be closed while hidden
      this.ctx.suspend?.().catch(() => {});
    } else if (!this.muted) this.ctx.resume?.().catch(() => {});
  }

  /** Muffled sound 0..1 (0 = clear, 1 = about 450 Hz low-pass), follows the near-death grey. */
  setMuffle(d) {
    if (!this.ctx || !this.muffle) return;
    const v = Math.round(Math.max(0, Math.min(1, d)) * 50) / 50;
    if (v === this.muffleLevel) return;
    this.muffleLevel = v;
    const f = 20000 * Math.pow(450 / 20000, v); // exponential: even steps to the ear
    this.muffle.frequency.setTargetAtTime(f, this.ctx.currentTime, 0.06);
  }

  /** Lazily creates a small pool of continuous WebAudio car engine voices (rumble + tire whoosh + stereo pan). */
  #ensureCarVoices() {
    if (this.carVoices || !this.ctx || !this.noiseBuf) return;
    const c = this.ctx;
    this.carVoices = [];
    for (let i = 0; i < 4; i++) {
      const osc1 = c.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.value = 65;

      const osc2 = c.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.value = 130;

      const g2 = c.createGain();
      g2.gain.value = 0.45;

      // Subtle looping tire/air rush filtered to follow the Doppler shift
      const noise = c.createBufferSource();
      noise.buffer = this.noiseBuf;
      noise.loop = true;
      const noiseFilter = c.createBiquadFilter();
      noiseFilter.type = 'bandpass';
      noiseFilter.frequency.value = 600;
      noiseFilter.Q.value = 1.2;
      const noiseGain = c.createGain();
      noiseGain.gain.value = 0.22;

      const filter = c.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 260;
      filter.Q.value = 2.0;

      const gain = c.createGain();
      gain.gain.value = 0;

      const panner = typeof c.createStereoPanner === 'function' ? c.createStereoPanner() : null;

      osc1.connect(filter);
      osc2.connect(g2).connect(filter);
      noise.connect(noiseFilter).connect(noiseGain).connect(gain);
      filter.connect(gain);
      if (panner) gain.connect(panner).connect(this.master);
      else gain.connect(this.master);

      osc1.start();
      osc2.start();
      noise.start(0, Math.random() * 0.8);
      this.carVoices.push({ key: null, osc1, osc2, filter, noiseFilter, gain, panner });
    }
  }

  /** Continuous engine rumble + physical Doppler shift + stereo panning for nearby cars. */
  updateCars(cars, player, active = true) {
    if (!active) this.passes.clear(); // out of a run (menu, pause, death, a new village): no pass carried over
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    if (!active || this.muted || !player || !cars?.length) {
      if (this.carVoices) {
        for (const v of this.carVoices) {
          v.key = null;
          v.gain.gain.setTargetAtTime(0, t, 0.06);
        }
      }
      return;
    }

    const MAX_DIST = 340;
    const nearby = [];
    for (const car of cars) {
      const dx = car.x - player.x;
      const dy = car.y - player.y;
      const dist = Math.hypot(dx, dy);
      if (dist < MAX_DIST) nearby.push({ car, dx, dy, dist });
    }
    if (!nearby.length) {
      if (this.carVoices) {
        for (const v of this.carVoices) {
          v.key = null;
          v.gain.gain.setTargetAtTime(0, t, 0.06);
        }
      }
      return;
    }

    this.#ensureCarVoices();
    if (!this.carVoices) return;

    nearby.sort((a, b) => a.dist - b.dist);
    const chosen = nearby.slice(0, this.carVoices.length);
    const chosenKeys = new Set(chosen.map((e) => e.car.key));

    // Release voices whose car left the top 4
    for (const v of this.carVoices) {
      if (v.key && !chosenKeys.has(v.key)) {
        v.key = null;
        v.gain.gain.setTargetAtTime(0, t, 0.05);
      }
    }

    const pvx = player.vx || 0;
    const pvy = player.vy || 0;
    for (const entry of chosen) {
      const { car, dx, dy, dist } = entry;
      let v = this.carVoices.find((x) => x.key === car.key);
      if (!v) {
        v = this.carVoices.find((x) => x.key === null);
        if (!v) continue;
        v.key = car.key;
      }

      // higher coming, lower going (relative velocity: a crossroads car's vy and his own move count)
      const doppler = dopplerFactor(dx, dy, car.vx - pvx, (car.vy || 0) - pvy);

      // Base pitch depends on car speed + deterministic per-car timbre (sedan vs heavy truck)
      const speed = Math.hypot(car.vx, car.vy || 0);
      const timbre = 0.84 + ((car.look || 0) % 100) * 0.0032; // ~0.84..1.16
      const baseFreq = (40 + speed * 66) * timbre; // a bit lower than before (less shrill)
      const freq = baseFreq * doppler;

      // Distance attenuation + speed energy
      const prox = Math.max(0, 1 - dist / MAX_DIST);
      const vol = prox * prox * (0.07 + 0.12 * Math.min(1, speed / 0.45));

      // smoothed (~50 ms): the bend glides, no zipper when the car flies past
      v.osc1.frequency.setTargetAtTime(freq, t, 0.05);
      v.osc2.frequency.setTargetAtTime(freq * 1.98, t, 0.05);
      v.filter.frequency.setTargetAtTime((140 + prox * 300) * doppler, t, 0.05);
      v.noiseFilter.frequency.setTargetAtTime((340 + speed * 400) * doppler, t, 0.05);
      v.gain.gain.setTargetAtTime(vol, t, 0.04);
      if (v.panner) v.panner.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, dx / 220)), t, 0.04);
    }
  }

  /**
   * Close calls: a car going past the snowman just beside him may honk, from where it is, with its
   * Doppler. cars: sim.cars ({ key, x, y, vx, vy? }); hits: keys of those that hit him (sim.hitCars).
   */
  honks(cars, player, hits = null) {
    if (!this.ctx || this.muted || this.ctx.state !== 'running' || !player || player.dead) return;
    const t = this.ctx.currentTime;
    for (const v of cars) {
      const { along, aside } = passing(v, player);
      const prev = this.passes.get(v.key);
      const vy = v.vy || 0;
      this.passes.set(v.key, { along, at: t, vx: v.vx, vy });
      if (!prev || t - prev.at > 0.5 || hits?.has(v.key)) continue;
      // a crossroads car turning: its "along" axis moved, no pass to read from it this frame
      if (prev.vx * v.vx + prev.vy * vy < 0.95 * Math.hypot(prev.vx, prev.vy) * Math.hypot(v.vx, vy)) continue;
      if (!isCloseCall(prev.along, along, aside, player)) continue;
      if (t - this.hornAt < HORN.every || Math.random() > HORN.chance) continue;
      this.hornAt = t;
      const dx = v.x - player.x;
      const doppler = dopplerFactor(dx, v.y - player.y, v.vx - (player.vx || 0), (v.vy || 0) - (player.vy || 0));
      this.#horn(t + 0.12, Math.max(-0.9, Math.min(0.9, dx / 220)), doppler);
    }
    if (this.passes.size > 64) for (const [k, e] of this.passes) if (t - e.at > 2) this.passes.delete(k);
  }

  /** A car horn: two tones together (G4 + B4, a major third), beep-beep. */
  #horn(t, pan, doppler) {
    const c = this.ctx;
    const lp = c.createBiquadFilter(); // the horn's body: buzzy, not shrill
    lp.type = 'lowpass';
    lp.frequency.value = 2200;
    lp.Q.value = 0.9;
    const panner = typeof c.createStereoPanner === 'function' ? c.createStereoPanner() : null;
    if (panner) {
      panner.pan.value = pan;
      lp.connect(panner).connect(this.master);
    } else lp.connect(this.master);
    for (const [at, dur] of [
      [0, 0.11],
      [0.17, 0.2],
    ])
      for (const f of [392, 494]) this.#tone(t + at, dur, { type: 'sawtooth', freq: f * doppler, gain: 0.06, attack: 0.012, out: lp });
  }

  #noise(t, dur, { type = 'lowpass', freq = 1000, q = 1, gain = 0.3, sweep = null } = {}) {
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweep) f.frequency.exponentialRampToValueAtTime(sweep, t + dur);
    f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.05);
  }

  #tone(t, dur, { type = 'sine', freq = 440, to = null, gain = 0.2, attack = 0.005, out = this.master } = {}) {
    const c = this.ctx;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  play(name, v = 1) {
    if (!this.ctx || this.muted || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime + 0.005;
    switch (name) {
      case 'snow':
        this.#noise(t, 0.12, { freq: 900 + Math.random() * 500, gain: 0.25 * v });
        this.#tone(t, 0.09, { freq: 520 + Math.random() * 80, to: 760, gain: 0.05 });
        break;
      case 'fire':
        this.#noise(t, 0.35, { type: 'highpass', freq: 2500, gain: 0.18 * v, sweep: 6000 });
        this.#tone(t, 0.2, { type: 'triangle', freq: 300, to: 120, gain: 0.08 });
        break;
      case 'pop':
        // a snowball bursting on a car: a soft muffled puff
        this.#noise(t, 0.09, { type: 'bandpass', freq: 1300, q: 1.2, gain: 0.16 * v, sweep: 500 });
        this.#tone(t, 0.06, { type: 'sine', freq: 180, to: 90, gain: 0.08 * v });
        break;
      case 'fireOut':
        // a fireball dying on a car: a dull thud, then the hiss of a doused flame
        this.#tone(t, 0.1, { type: 'sine', freq: 150, to: 60, gain: 0.16 * v });
        this.#noise(t, 0.08, { type: 'lowpass', freq: 700, gain: 0.12 * v });
        this.#noise(t + 0.03, 0.4, { type: 'highpass', freq: 2800, gain: 0.11 * v, sweep: 5200 });
        break;
      case 'car':
        this.#tone(t, 0.35, { type: 'sine', freq: 140, to: 40, gain: 0.5 });
        this.#noise(t, 0.3, { freq: 1600, gain: 0.45, sweep: 260 });
        this.#tone(t + 0.02, 0.16, { type: 'square', freq: 294, gain: 0.04 });
        this.#tone(t + 0.02, 0.16, { type: 'square', freq: 370, gain: 0.04 });
        break;
      case 'coin':
        this.#tone(t, 0.08, { type: 'triangle', freq: 1320 + Math.random() * 120, gain: 0.08 * v });
        this.#tone(t + 0.06, 0.14, { type: 'triangle', freq: 1760, gain: 0.07 * v });
        break;
      case 'power':
        [523, 659, 880, 1047].forEach((f, i) => this.#tone(t + i * 0.05, 0.18, { type: 'square', freq: f, gain: 0.04 }));
        break;
      case 'woof':
        this.#tone(t, 0.09, { type: 'sawtooth', freq: 420, to: 260, gain: 0.09 });
        this.#tone(t + 0.13, 0.09, { type: 'sawtooth', freq: 400, to: 240, gain: 0.08 });
        break;
      case 'roar':
        // the grizzly stands up: a long low growl rising into a roar, rough breath on top
        this.#tone(t, 0.95, { type: 'sawtooth', freq: 95, to: 150, gain: 0.13, attack: 0.12 });
        this.#tone(t, 0.95, { type: 'sawtooth', freq: 98, to: 140, gain: 0.08, attack: 0.15 });
        this.#tone(t + 0.25, 0.7, { type: 'square', freq: 190, to: 85, gain: 0.05, attack: 0.08 });
        this.#noise(t, 1.0, { type: 'bandpass', freq: 380, q: 1.5, gain: 0.3, sweep: 650 });
        this.#noise(t + 0.3, 0.7, { type: 'lowpass', freq: 900, gain: 0.18, sweep: 250 });
        break;
      case 'maul':
        // the swipe: a heavy thud, the whoosh of the paw, snow flying, a short growl
        this.#noise(t, 0.18, { type: 'bandpass', freq: 600, q: 0.8, gain: 0.3, sweep: 2400 });
        this.#tone(t + 0.04, 0.3, { type: 'sine', freq: 130, to: 45, gain: 0.45 });
        this.#noise(t + 0.04, 0.35, { freq: 1500, gain: 0.35, sweep: 260 });
        this.#tone(t + 0.08, 0.35, { type: 'sawtooth', freq: 120, to: 80, gain: 0.08, attack: 0.03 });
        break;
      case 'splash':
        this.#noise(t, 0.35, { type: 'bandpass', freq: 900, q: 0.8, gain: 0.3, sweep: 300 });
        break;
      case 'sizzle':
        this.#noise(t, 0.45, { type: 'highpass', freq: 3500, gain: 0.14 * v, sweep: 7000 });
        this.#noise(t, 0.25, { type: 'lowpass', freq: 500, gain: 0.08 * v });
        break;
      case 'belt':
        this.#tone(t, 0.07, { type: 'square', freq: 220, gain: 0.03 * v });
        this.#tone(t + 0.06, 0.07, { type: 'square', freq: 330, gain: 0.03 * v });
        break;
      case 'bell':
        this.#tone(t, 0.25, { type: 'square', freq: 1175, gain: 0.05 });
        this.#tone(t, 0.25, { type: 'square', freq: 1480, gain: 0.03 });
        break;
      case 'jump':
        this.#tone(t, 0.18, { type: 'triangle', freq: 380, to: 760, gain: 0.08 });
        break;
      case 'land':
        this.#noise(t, 0.12, { type: 'lowpass', freq: 700, gain: 0.25 });
        break;
      case 'dash':
        this.#noise(t, 0.28, { type: 'bandpass', freq: 700, q: 0.8, gain: 0.2 * v, sweep: 2600 });
        this.#tone(t, 0.16, { type: 'triangle', freq: 330, to: 660, gain: 0.06 });
        break;
      case 'bump':
        this.#tone(t, 0.12, { type: 'sine', freq: 180, to: 90, gain: 0.25 * v });
        this.#noise(t, 0.08, { type: 'lowpass', freq: 600, gain: 0.12 * v });
        break;
      case 'break':
        this.#noise(t, 0.4, { freq: 1200, gain: 0.35, sweep: 250 });
        this.#tone(t, 0.25, { type: 'triangle', freq: 220, to: 70, gain: 0.2 });
        break;
      case 'whoosh':
        this.#noise(t, 0.45, { type: 'bandpass', freq: 400, q: 0.7, gain: 0.12 * v, sweep: 1400 });
        break;
      case 'step':
        this.#noise(t, 0.05, { type: 'bandpass', freq: 1400 + Math.random() * 600, q: 1.5, gain: 0.05 });
        break;
      case 'milestone':
        [784, 988, 1319].forEach((f, i) => this.#tone(t + i * 0.08, 0.3, { type: 'triangle', freq: f, gain: 0.12 }));
        break;
      case 'record':
        [659, 784, 988, 1319, 1568].forEach((f, i) => this.#tone(t + i * 0.09, 0.4, { type: 'triangle', freq: f, gain: 0.13 }));
        break;
      case 'die':
        this.#tone(t, 0.9, { type: 'triangle', freq: 620, to: 90, gain: 0.2 });
        this.#noise(t, 0.6, { freq: 1500, gain: 0.25, sweep: 200 });
        break;
      case 'start':
        [523, 659, 784].forEach((f, i) => this.#tone(t + i * 0.07, 0.22, { type: 'triangle', freq: f, gain: 0.12 }));
        break;
      case 'count':
        this.#tone(t, 0.18, { type: 'square', freq: v > 1 ? 880 : 440, gain: 0.06 });
        break;
      case 'click':
        this.#tone(t, 0.06, { type: 'triangle', freq: 1200, gain: 0.05 });
        break;
      case 'unlock':
        [523, 784, 1047, 1568].forEach((f, i) => this.#tone(t + i * 0.1, 0.5, { type: 'sine', freq: f, gain: 0.14 }));
        break;
      case 'wings':
        for (let i = 0; i < 3; i++) this.#noise(t + i * 0.055, 0.045, { type: 'bandpass', freq: 1100 + i * 180, q: 1.4, gain: 0.05 * v });
        break;
      case 'flock':
        // a whole flock taking off: a soft flutter of many wings, staggered, fading
        for (let i = 0; i < 9; i++)
          this.#noise(t + i * 0.045 + Math.random() * 0.03, 0.05, { type: 'bandpass', freq: 800 + Math.random() * 700, q: 1.2, gain: (0.05 - i * 0.004) * v });
        break;
      case 'quack':
        this.#tone(t, 0.08, { type: 'sawtooth', freq: 520, to: 370, gain: 0.045 * v });
        this.#tone(t + 0.11, 0.07, { type: 'sawtooth', freq: 490, to: 350, gain: 0.035 * v });
        break;
    }
  }
}

export const audio = new Audio();
