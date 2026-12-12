/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Blizzard wind ambience, fully synthesised: one stereo pink-noise loop (generated once, seamless),
// two band-passed sides panned a little left/right, and slow detuned LFOs that make it breathe in gusts
// (louder + brighter), with a faint whistle that only comes in on the strongest gusts.
// Everything runs on the audio thread (no ScriptProcessor, no per-frame JS): the game only sets a level.
// Works with any BaseAudioContext, so it can be rendered offline for listening/measuring.

const LOOP_S = 6; // noise loop length (s)
const XFADE_S = 0.25; // crossfade folded into the loop start so the wrap is seamless

/** Stereo pink noise (Paul Kellet's filter), two decorrelated channels, seamless when looped. */
function pinkLoop(ctx) {
  const sr = ctx.sampleRate;
  const n = Math.round(LOOP_S * sr);
  const m = Math.round(XFADE_S * sr);
  const buf = ctx.createBuffer(2, n, sr);
  for (let ch = 0; ch < 2; ch++) {
    const raw = new Float32Array(n + m);
    let b0 = 0,
      b1 = 0,
      b2 = 0,
      b3 = 0,
      b4 = 0,
      b5 = 0,
      b6 = 0;
    for (let i = 0; i < n + m; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
    // the tail (n..n+m) continues the signal past the end: fold it over the head with an equal-power
    // crossfade, so sample n-1 -> sample 0 is the natural continuation of the noise (no click)
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) d[i] = raw[i];
    for (let i = 0; i < m; i++) {
      const a = (i + 0.5) / m;
      d[i] = raw[n + i] * Math.cos(a * Math.PI * 0.5) + raw[i] * Math.sin(a * Math.PI * 0.5);
    }
  }
  return buf;
}

/** Wave-shaper curve mapping the LFO sum (-1..1) to 0..1 raised to `pow` (peaky gusts). */
function curve(pow) {
  const c = new Float32Array(257);
  for (let i = 0; i < c.length; i++) c[i] = Math.pow(i / (c.length - 1), pow);
  return c;
}

/**
 * Builds the wind graph into `out` (silent until setLevel). Returns { setLevel(level, tau) }.
 * level: 0..~1.3 (1 = in the run, open snowfield).
 */
export function createWind(ctx, out, { fadeIn = 2.5 } = {}) {
  const t0 = ctx.currentTime;
  const osc = (f, amp, into) => {
    const o = ctx.createOscillator();
    o.frequency.value = f * (0.93 + 0.14 * Math.random()); // a different weather each session
    const g = ctx.createGain();
    g.gain.value = amp;
    o.connect(g).connect(into);
    o.start(t0);
    return o;
  };

  // gust signal: sum of slow detuned sines (never periodic to the ear), shaped to 0..1 peaks
  const sum = ctx.createGain();
  osc(0.071, 0.42, sum);
  osc(0.113, 0.3, sum);
  osc(0.187, 0.18, sum);
  osc(0.029, 0.22, sum); // long swells
  const gust = ctx.createWaveShaper();
  gust.curve = curve(2);
  const whistleEnv = ctx.createWaveShaper();
  whistleEnv.curve = curve(5); // only the top of the strongest gusts
  sum.connect(gust);
  sum.connect(whistleEnv);

  const bus = ctx.createGain(); // overall level (menu / run / shelter), fades in
  bus.gain.value = 0;
  // final gentle low-pass: keeps the 2-5 kHz region (the tiring part of a hiss) well down
  const soft = ctx.createBiquadFilter();
  soft.type = 'lowpass';
  soft.frequency.value = 1200;
  soft.Q.value = 0.5;
  bus.connect(soft).connect(out);

  const src = ctx.createBufferSource();
  src.buffer = pinkLoop(ctx);
  src.loop = true;
  const split = ctx.createChannelSplitter(2);
  src.connect(split);

  const sides = [
    { ch: 0, pan: -0.55, wob: 0.093, f: 320 },
    { ch: 1, pan: 0.55, wob: 0.131, f: 350 },
  ];
  for (const s of sides) {
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = s.f; // + gust * 480 Hz: brighter when it blows
    bp.Q.value = 0.8;
    gust.connect(scale(ctx, 480)).connect(bp.frequency);
    osc(s.wob, 50, bp.frequency); // each side drifts on its own: wide, moving stereo
    const g = ctx.createGain();
    g.gain.value = 0.18; // + gust * 0.82: calm and gust about 10 dB apart
    gust.connect(scale(ctx, 0.82)).connect(g.gain);
    osc(s.wob * 1.37, 0.08, g.gain);
    const p = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    split.connect(bp, s.ch);
    bp.connect(g);
    if (p) {
      p.pan.value = s.pan;
      g.connect(p).connect(bus);
    } else g.connect(bus);
  }

  // faint whistle on gusts: narrow band around 750-1000 Hz (below the harsh range), mostly centred
  const wbp = ctx.createBiquadFilter();
  wbp.type = 'bandpass';
  wbp.frequency.value = 820;
  wbp.Q.value = 16;
  osc(0.047, 110, wbp.frequency);
  const wg = ctx.createGain();
  wg.gain.value = 0;
  whistleEnv.connect(scale(ctx, 1.1)).connect(wg.gain);
  split.connect(wbp, 0);
  wbp.connect(wg).connect(bus);

  src.start(t0);

  let level = 0;
  let fadeEnd = -1;
  const GAIN = 0.13; // bus gain at level 1 (measured: well under the effects)
  return {
    setLevel(l, tau = 0.8) {
      const now = ctx.currentTime;
      if (fadeEnd < 0) {
        level = l;
        fadeEnd = now + fadeIn;
        bus.gain.setValueAtTime(0, now);
        bus.gain.linearRampToValueAtTime(l * GAIN, fadeEnd);
        return;
      }
      if (now < fadeEnd || Math.abs(l - level) < 0.02) return; // cheap: only real changes touch the param
      level = l;
      bus.gain.setTargetAtTime(l * GAIN, now, tau);
    },
  };
}

function scale(ctx, k) {
  const g = ctx.createGain();
  g.gain.value = k;
  return g;
}
