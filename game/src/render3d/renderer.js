/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// three.js renderer: a tilted top-down view of a snowy winter landscape lit by a low sun.
// Purely cosmetic: it reads the simulation (and computes the pure world for what is visible)
// but never changes it. Math.random is fine here.
//
// Quality levels:
//   high   : soft shadows 2048, bloom (fire, lights) + grade and vignette, glints, 2x pixels,
//            full light effect (lumiere.js: tilt-shift « Maquette » by default)
//   medium : shadows 1024, glints, 1.5x pixels, a milder light effect (a single full-screen pass)
//   low    : no real-time shadows (blob shadows instead), 0.75x pixels, no post-processing, ground
//            without the normal map of the snow grain (one texture and the per-pixel tangent frame
//            less on the biggest surface; the albedo grain and the trails' relief stay)
// The look v2 (gfx2.js, flags in gfxflags.js) is the default; ?gfx=v1&trace=0 shows the v1 look.
import * as THREE from '../../vendor/three/three.module.min.js';
import { InstancedMesh, withTwin, twinOf } from './instanced.js';
import {
  W,
  CHUNK,
  ROAD_H,
  MAX_MOVE_BACK,
  TICK_MS,
  SLED,
  spawnerFires,
  rng,
  rngInt,
  hashStr,
  playerSize,
  FENCE_X,
  ballHalf,
  trainAt,
  trainArmsPhase,
  laneAt,
  laneFronts,
  plowPiles,
  plowRidge,
  plowStacks,
  stackLayers,
  pileKey,
  saltStrip,
  sunPatches,
  dashTicks,
  generateChunk,
  airLiftScale,
  TOWN_SIGN,
  villageAltitude,
} from '../sim/sim.js';
import { lookOf } from '../sim/look.js';
import { t, num } from '../i18n/i18n.js';
import { Trails, snowGroundMaterial, snowGroundLite, setGroundLights, roadTrailMaterial } from './trails.js';
import { gfx } from './flags.js';
import * as G2 from './models.js';
import * as B from './biomes.js';
import { TownSign, buildSignDecor } from './signs.js';
import { Decor, signsOf } from './decor.js';
import { StartFence } from './start-fence.js';
import { createLookStack } from './looks.js';
import { Jobs } from './jobs.js';
import { CarFleet, FlakeFleet, sendFirst, carMotion } from './fleets.js';
import { FallBatch, bakeMarkerSteps } from './fall-markers.js';
import { buildCarrefourSteps, crossBlocks, moundHeight } from './crossroads.js';
import { crossCars, makeCrossing } from '../sim/crossroads.js';
import { ShopLayer } from './merchant.js';
import { EdgeRopes, postPose } from './edges.js';
import { Jalons } from './milestones.js';
import { Reactifs } from './reactives.js';
import { Faune } from './fauna.js';
import { Flocks } from './flocks.js';
import { buildUfo } from './ufo.js';
import { buildGrizzly } from './grizzly.js';
import { Splashes } from './splashes.js';
import { emoteSprite } from '../ui/emote-art.js';
import { EMOTE_MS } from '../backend/protocol.js';
import { Wildfire, BURN_MS, fireMaterials, flicker, treeFx, catchFx } from './wildfire.js';
import { STUDY } from './study.js';
// the grounds that are not snow (a snowball leaves a stain there, not a heap: #snowAt)
const HARD_ZONES = new Set(['lake', 'river', 'train', 'lava', 'workshop', 'carrefour']);
// shared time for the v2 shaders (wind in the pines, river flow)
const gfxTime = { value: 0 };
// The world's animations (belts, water, lava, floes, lamps, spectators…) follow the shared world clock
// (sim.t, the same on every device), not the device's own clock. Shaders get it wrapped: a float32 keeps
// its precision (one jump every ~70 min, at the same moment for everybody).
const SHADER_WRAP = 4194304; // ms (2^22)
const shaderMs = (wt) => ((wt % SHADER_WRAP) + SHADER_WRAP) % SHADER_WRAP;

const TAU = Math.PI * 2;
const FONT = '"Baloo 2", "Nunito", ui-rounded, "Arial Rounded MT Bold", "Trebuchet MS", system-ui, sans-serif';
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
// the camera: 60° down, 34° field of view, normal haze
const PITCH = (60 * Math.PI) / 180;
const FOV = 34;
const BRUME = 1;
// retour #28: on the sled run (slalom) the camera dives: lower and wider, the run is seen racing away and
// the flags in perspective; it comes back up at the exit (render only, the simulation is the same)
const DIVE_PITCH = (46 * Math.PI) / 180;
const DIVE_FOV = 42;
const DIVE_IN = 40; // starts this much before the entrance of the run (y1), so it is under way as one enters
// the camera breathes (render only): it pulls back a little when the situation asks for a wider view, on top
// of the speed zoom (not on the sled run: the dive frames it). A crossing or a train line ahead: from ~650 before its near edge, full
// 200 before it, through it, back over 220 after; a big snowman: from width 120 to 280.
const BREATH = { rond: 0.14, cross: 0.09, train: 0.08, big: 0.1, max: 0.16, far: 650, near: 200, after: 220 };
const BREATH_CAP = 1.26; // speed zoom × breath, at most (the bounce lift is apart)
// going forward fast, the frame leads: the room kept behind him (the move-back reach) shrinks by up to this
// much (never the pad under his feet), from a walk (0.26 px/ms) to a roll or cocoa (0.52)
const LEAD = 48;
const smooth01 = (v) => (v <= 0 ? 0 : v >= 1 ? 1 : v * v * (3 - 2 * v));
/** Critically damped step of x (velocity v) toward `to`, smooth time st (s), dt (ms): [x, v]. No overshoot, no jitter. */
function damp(x, v, to, st, dt) {
  const o = 2 / st;
  const k = o * (dt / 1000);
  const e = 1 / (1 + k + 0.48 * k * k + 0.235 * k * k * k);
  const c = x - to;
  const tmp = (v + o * c) * (dt / 1000);
  return [to + (c + tmp) * e, (v - o * tmp) * e];
}
const ECHO_COLOR = new THREE.Color('#9cc8ff');
const ECHO_GLOW = new THREE.Color(0x1c3d66);
/** A ghost's colours: blue (my echo), or its own tint (the period's best run: world-view.js). */
const echoLook = (tint) =>
  tint ? { color: new THREE.Color(tint), mix: 0.8, glow: new THREE.Color(tint).multiplyScalar(0.3) } : { color: ECHO_COLOR, mix: 0.55, glow: ECHO_GLOW };
const ECHO_ALPHA = 0.3;
const ECHO_LABEL_ALPHA = 0.55; // the names over the ghosts: the live players' style, only slightly visible
const OTHER_DEATH_MS = 3200; // somebody else's death animation, then his remains sink into the snow
const OTHER_TRAIL = 0.45; // the trails of the other live players: this much of the depth of ours
const CAR_EXT = 1100; // cars are drawn this far beyond their simulated spawn/despawn points

// 'ultra' (« Très haute »): high plus 4× MSAA on the scene target behind the composer (the canvas antialiasing
// is lost there: jagged fences, trees, signs). About twice the frame cost of high on an M1: only when picked
// by hand, never by auto (defaultQuality, and auto never climbs above its starting level).
export const QUALITIES = ['low', 'medium', 'high', 'ultra'];
/** The level the shared parts know (trails, looks): 'ultra' is 'high' for them. */
export const tierOf = (level) => (level === 'ultra' ? 'high' : level);
// No point/spot lights any more (fireLights, carLights = 0): their unshadowed pools on the snow read as
// fake light patches (choice of Dec 2026). Lamps glow (emissive + sprites), they don't paint the ground.
const Q = {
  low: {
    // 0.75: the Mali-T830 is fill-rate bound once the CPU work is trimmed (race 25.7 -> 30.9 fps)
    pixel: 0.75,
    shadows: 0,
    fireLights: 0,
    carLights: 0,
    carShadows: 0,
    glints: true,
    bloom: false,
    light: '',
    flakes: 120,
    aa: false,
    groundLite: true,
    groundFlat: true,
    flatDom: true,
    liteEchoes: true,
    pineDensity: 0.4,
    pineMounds: 0,
    crowdDensity: 0.35,
    carExt: 380,
    carZPad: 40,
    ahead: 300,
    viewMargin: 80,
    fogNearK: 0.95,
    fogFarK: 0.72,
    plowLo: 1,
    snowballLo: 1,
    winterShadows: 0,
    gfTex: 1,
    gfRelief: 0,
    roadTrail: 1,
  },
  medium: { pixel: 1.5, shadows: 1024, fireLights: 0, carLights: 0, carShadows: 0, glints: true, bloom: false, light: 'mild', flakes: 260, aa: true },
  // maxPx: at most this many pixels drawn (never under 1 per CSS pixel): a big retina window asks over 5 million,
  // 22 ms of GPU a frame on an A18 Pro
  high: { pixel: 2, maxPx: 3e6, shadows: 2048, fireLights: 0, carLights: 0, carShadows: 1, glints: true, bloom: true, light: 'full', flakes: 420, aa: true },
};
Q.ultra = { ...Q.high, maxPx: 0, msaa: 4 }; // picked by hand for the best picture: no pixel cap
/** The settings of a level: Q[level], with the fields of ?qx= on top (perf study, study.js). */
const presetOf = (level) => (STUDY.qx ? { ...Q[level], ...STUDY.qx } : Q[level]);
// #83 contrast white on white (every level): a cold contact shadow under the snowman, the snowballs and
// the pickups, an ice-blue gradient at the bottom of the snowballs and the snowman, a darker off-piste.
// Built once (materials, shaders): ?qx=contrast:0 shows the look before it.
const CONTRAST = presetOf('high').contrast !== 0;
// ?banc=N (perf study): the scene is drawn N times per frame, the last one shown, so that a GPU held back by
// the screen's refresh rate shows the cost of a change in the frame time (frame time / N ≈ GPU per picture)
const BANC = STUDY.banc;

/** Light effects (lumiere.js); 'reve' (Rêveur) is the game's fixed look. */
export const LIGHT_LOOKS = [
  { id: 'reve', name: 'Rêveur' },
  { id: 'maquette', name: 'Maquette' },
  { id: 'doree', name: 'Heure dorée' },
  { id: 'teal', name: 'Ciné bleu-orange' },
  { id: 'aucun', name: 'Aucun' },
];

let gpuName = '';
/** WebGL 2 available? (probe without three, so no console error when it is not; notes the GPU's name) */
export function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      gpuName = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
    }
    return Boolean(gl);
  } catch {
    return false;
  }
}

// Old mobile GPUs (Mali Midgard « Mali-T… » and Utgard « Mali-4xx », the small Bifrost Mali-G31/G51/G52,
// Adreno 3xx–5xx, PowerVR/SGX): far too slow for high (a Mali-T830 tablet: 18 fps even in low).
export const WEAK_GPU = /Mali-(T\d|4\d\d|G(31|51|52)\b)|Adreno \(TM\) [345]\d\d|PowerVR|SGX/i;

// High everywhere, phones and tablets included (the user's choice); the frame-time governor in
// main.js (adaptQuality) still steps down if a device can't keep up. Except an old mobile GPU: it
// starts in low, without stuttering through high and medium first (and compiling the shaders of each).
export function defaultQuality() {
  return WEAK_GPU.test(gpuName) ? 'low' : 'high';
}

// ── textures ─────────────────────────────────────────────────────────────
function canvasTex(size, draw, { srgb = true, repeat = true } = {}) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
/** A copy of a shared texture, for its own repeat / offset / rotation: the same image on the GPU.
 *  (Texture.clone() and needsUpdate mark the shared image for upload again: the whole canvas and its
 *  mipmaps were re-sent on the frame each road, crossing or fence was built.) */
export function texCopy(t) {
  const v = t.source.version;
  const c = t.clone();
  c.source.version = v;
  return c;
}
function noiseField(size, octaves, seed) {
  // tileable value noise
  const r = rng('tex' + seed);
  const out = new Float32Array(size * size);
  let amp = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const g = 4 << o;
    const grid = new Float32Array(g * g).map(() => r());
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * g;
        const fy = (y / size) * g;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const tx = fx - x0;
        const ty = fy - y0;
        const sx = tx * tx * (3 - 2 * tx);
        const sy = ty * ty * (3 - 2 * ty);
        const v = (a, b) => grid[((b + g) % g) * g + ((a + g) % g)];
        out[y * size + x] += amp * lerp(lerp(v(x0, y0), v(x0 + 1, y0), sx), lerp(v(x0, y0 + 1), v(x0 + 1, y0 + 1), sx), sy);
      }
    total += amp;
    amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}
function snowTextures() {
  const N = 256;
  const h = noiseField(N, 5, 'snow');
  const albedo = canvasTex(N, (c) => {
    const img = c.createImageData(N, N);
    for (let i = 0; i < N * N; i++) {
      const v = h[i];
      img.data[i * 4] = 226 + v * 26;
      img.data[i * 4 + 1] = 234 + v * 20;
      img.data[i * 4 + 2] = 244 + v * 11;
      img.data[i * 4 + 3] = 255;
    }
    c.putImageData(img, 0, 0);
  });
  const normal = canvasTex(
    N,
    (c) => {
      const img = c.createImageData(N, N);
      const at = (x, y) => h[((y + N) % N) * N + ((x + N) % N)];
      for (let y = 0; y < N; y++)
        for (let x = 0; x < N; x++) {
          const dx = (at(x + 1, y) - at(x - 1, y)) * 3;
          const dy = (at(x, y + 1) - at(x, y - 1)) * 3;
          const i = (y * N + x) * 4;
          img.data[i] = 128 - dx * 127;
          img.data[i + 1] = 128 - dy * 127;
          img.data[i + 2] = 255;
          img.data[i + 3] = 255;
        }
      c.putImageData(img, 0, 0);
    },
    { srgb: false },
  );
  return { albedo, normal };
}
function asphaltTexture(marked = true) {
  const N = 256;
  const h = noiseField(N, 4, 'asphalt');
  const h2 = noiseField(N, 3, 'salt');
  return canvasTex(N, (c) => {
    const img = c.createImageData(N, N);
    const r = rng('grit');
    // Tire-rut centers across the 0..1 road width (two pairs of wheel tracks)
    const ruts = [0.21, 0.36, 0.64, 0.79];
    for (let y = 0; y < N; y++) {
      const v = y / (N - 1);
      // Tire track darkening profile (Gaussian bands)
      let rut = 0;
      if (marked) {
        for (const rc of ruts) {
          const d = (v - rc) / 0.052;
          rut = Math.max(rut, Math.exp(-d * d));
        }
      }
      // Snow/salt accumulation along road shoulders, median, and lightly between wheel tracks
      const edgeSnow = marked ? Math.max(1 - smooth(0.0, 0.14, v), smooth(0.86, 1.0, v)) : 0;
      const midSnow = marked ? Math.exp(-(((v - 0.5) / 0.075) ** 2)) * 0.65 : 0;
      const interRutSnow = marked ? (Math.exp(-(((v - 0.285) / 0.032) ** 2)) + Math.exp(-(((v - 0.715) / 0.032) ** 2))) * 0.35 : 0;
      const saltZone = Math.min(1, edgeSnow + midSnow + interRutSnow);
      // Edge line mask (thin worn sidelines near v = 0.085 and v = 0.915)
      const edgeLine = marked ? Math.max(Math.exp(-(((v - 0.085) / 0.013) ** 2)), Math.exp(-(((v - 0.915) / 0.013) ** 2))) : 0;
      // Center dashed line mask (around v = 0.50)
      const centerBand = marked ? Math.exp(-(((v - 0.5) / 0.017) ** 2)) : 0;
      for (let x = 0; x < N; x++) {
        const i = y * N + x;
        const g = r() < 0.09 ? (r() - 0.5) * 48 : 0;
        const n1 = h[i];
        const n2 = h2[i];
        // Base winter asphalt with darker polished tire ruts
        let base = 66 + n1 * 26 + g - rut * (18 + n1 * 8);
        let R = base;
        let G = base + 3;
        let B = base + 10;
        // Patchy frost / road-salt deposits
        const saltNoise = smooth(0.42, 0.78, n2 + (r() - 0.5) * 0.12);
        const saltAmt = marked ? saltZone * saltNoise * 0.48 + (1 - rut) * smooth(0.72, 0.95, n2) * 0.14 : smooth(0.74, 0.95, n2) * 0.16;
        if (saltAmt > 0.01) {
          R = lerp(R, 212, saltAmt);
          G = lerp(G, 222, saltAmt);
          B = lerp(B, 236, saltAmt);
        }
        // Thin weathered edge lines
        if (edgeLine > 0.05) {
          const wear = smooth(0.22, 0.62, n1 * 0.7 + n2 * 0.45);
          const a = edgeLine * wear * 0.72;
          R = lerp(R, 224, a);
          G = lerp(G, 230, a);
          B = lerp(B, 238, a);
        }
        // Worn dashed centerline (2 dashes per 256px tile)
        if (centerBand > 0.05) {
          const phase = (x % 128) / 128;
          const dash = smooth(0.08, 0.13, phase) * (1 - smooth(0.6, 0.65, phase));
          if (dash > 0.02) {
            const wear = smooth(0.18, 0.58, n1 * 0.65 + n2 * 0.5);
            const a = centerBand * dash * wear * 0.82;
            R = lerp(R, 234, a);
            G = lerp(G, 238, a);
            B = lerp(B, 242, a);
          }
        }
        const o = i * 4;
        img.data[o] = clamp(Math.round(R), 0, 255);
        img.data[o + 1] = clamp(Math.round(G), 0, 255);
        img.data[o + 2] = clamp(Math.round(B), 0, 255);
        img.data[o + 3] = 255;
      }
    }
    c.putImageData(img, 0, 0);
  });
}
function winterShadowTex() {
  // Oval/conical directional winter-blue (#4a6fa5) shadow quad: base near u = 0.15, tapers toward u = 1
  return canvasTex(
    128,
    (c, n) => {
      const img = c.createImageData(n, n);
      for (let y = 0; y < n; y++) {
        const v = (y / (n - 1)) * 2 - 1;
        for (let x = 0; x < n; x++) {
          const u = x / (n - 1);
          // Conical-oval silhouette: rounded base around u=0.18, tapering smoothly to tip at u=0.96
          const baseFade = smooth(0.02, 0.18, u);
          const tipFade = 1 - smooth(0.55, 0.98, u);
          const half = 0.92 * Math.sin(Math.min(1, u / 0.28) * (Math.PI / 2)) * (1 - 0.68 * smooth(0.22, 0.98, u));
          const across = half > 0.01 ? Math.max(0, 1 - (v / half) ** 2) : 0;
          const a = across * Math.sqrt(across) * baseFade * (0.35 + 0.65 * tipFade);
          const i = (y * n + x) * 4;
          img.data[i] = 74; // #4a6fa5
          img.data[i + 1] = 111;
          img.data[i + 2] = 165;
          img.data[i + 3] = Math.round(255 * clamp(a * 1.15, 0, 1));
        }
      }
      c.putImageData(img, 0, 0);
    },
    { repeat: false },
  );
}
function radialTex(stops) {
  return canvasTex(
    128,
    (c, n) => {
      const g = c.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
      for (const [o, col] of stops) g.addColorStop(o, col);
      c.fillStyle = g;
      c.fillRect(0, 0, n, n);
    },
    { repeat: false },
  );
}
function beamTex() {
  return canvasTex(
    128,
    (c, n) => {
      // a soft pool of light: widens and fades with distance, no hard edge
      const img = c.createImageData(n, n);
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          const u = x / (n - 1);
          const v = (y / (n - 1)) * 2 - 1;
          const half = 0.18 + 0.82 * u;
          const across = Math.max(0, 1 - (v / half) ** 2);
          const along = Math.min(1, u * 6) * (1 - u) ** 1.6;
          const a = across * across * along;
          const i = (y * n + x) * 4;
          img.data[i] = 255;
          img.data[i + 1] = 238;
          img.data[i + 2] = 200;
          img.data[i + 3] = Math.round(255 * Math.min(1, a * 1.6));
        }
      c.putImageData(img, 0, 0);
    },
    { repeat: false },
  );
}

function shoulderTex() {
  const r = rng('shoulder');
  return canvasTex(
    256,
    (c, n) => {
      const img = c.createImageData(n, n);
      const bumps = Array.from({ length: 12 }, () => [r() * n, r() * 0.5 + 0.2, r() * TAU]);
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          // y = 0: open snow, y = n: asphalt. Crisper ploughed snowbank ridge, tileable along x.
          let edge = 0.56;
          for (const [f, a, p] of bumps.slice(0, 4)) edge += Math.sin((x / n) * TAU * Math.round(f / 40 + 1) + p) * a * 0.055;
          const v = y / n;
          const grain = (r() - 0.5) * 0.065;
          const a = smooth(0.0, 0.16, v) * (1 - smooth(edge - 0.075, edge + 0.055, v + grain));
          // Subtle sunlit snowbank crest and cool winter-blue shadow lip right against the asphalt
          const crest = Math.exp(-(((v - (edge - 0.17)) / 0.11) ** 2));
          const lip = smooth(edge - 0.11, edge + 0.01, v);
          const i = (y * n + x) * 4;
          const jitter = (r() - 0.5) * 10;
          const baseR = lerp(236 + crest * 16, 186, lip * 0.65) + jitter;
          const baseG = lerp(241 + crest * 12, 204, lip * 0.55) + jitter;
          const baseB = lerp(248 + crest * 6, 228, lip * 0.35) + jitter;
          img.data[i] = clamp(Math.round(baseR), 0, 255);
          img.data[i + 1] = clamp(Math.round(baseG), 0, 255);
          img.data[i + 2] = clamp(Math.round(baseB), 0, 255);
          img.data[i + 3] = Math.round(255 * clamp(a, 0, 1));
        }
      c.putImageData(img, 0, 0);
    },
    { repeat: true },
  );
}
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Cars to draw at world time t: the simulation's cars (carsAt) extended before their spawn and
 *  after their despawn by `ext` units, so they never pop in or out in view. Render only. */
function carsVisual(chunk, t, ext, out) {
  for (const s of chunk.spawners) {
    if (s.kind !== 'car') continue;
    const vx = s.ang === 0 ? s.vel : -s.vel;
    const pre = ext / s.vel;
    const life = s.life + pre;
    for (let k = Math.floor((t - life) / s.speed); k <= Math.floor((t + pre) / s.speed); k++) {
      const born = k * s.speed;
      if (t < born - pre || t >= born + life || !spawnerFires(s, k)) continue;
      out.push({
        key: s.seed + ':' + k,
        k,
        x: s.x + vx * (t - born),
        y: s.y,
        vx,
        look: (rngInt(s.seed ^ Math.imul(k, 0x9e3779b1))() * 1e9) >>> 0,
        road: s.road.id,
      });
    }
  }
  return out;
}

function roundRectShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}
/** Rounded slab lying on the ground (x length, z width), from y=0 to y=height. */
function slab(w, d, h, r, bevel = 2) {
  const g = new THREE.ExtrudeGeometry(roundRectShape(w, d, r), {
    depth: Math.max(0.1, h - bevel * 2),
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel * 0.8,
    bevelSegments: 2,
    curveSegments: 6,
  });
  g.rotateX(Math.PI / 2);
  g.translate(0, h - bevel, 0);
  return g;
}

/** Text label as a sprite (cached textures). */
const labelCache = new Map();
function labelTexture(text, color = '#ffffff', bg = 'rgba(18,28,48,0.72)', size = 40) {
  const key = text + '|' + (bg === OUTLINED ? '' : color) + '|' + bg + '|' + size;
  let e = labelCache.get(key);
  if (e) return e;
  if (bg === OUTLINED) return cacheLabel(key, outlinedLabel(text, size));
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  ctx.font = `800 ${size}px ${FONT}`;
  const w = Math.ceil(ctx.measureText(text).width + size * 0.9);
  const h = Math.ceil(size * 1.5);
  c.width = w;
  c.height = h + 6;
  ctx.font = `800 ${size}px ${FONT}`;
  ctx.fillStyle = bg;
  const r = h / 2;
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, r);
  ctx.fill();
  if (color) {
    ctx.fillStyle = color;
    ctx.fillRect(r * 0.6, h - 5, w - r * 1.2, 4);
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (bg === 'rgba(0,0,0,0)') {
    // floating numbers: dark outline (stays dark when the sprite is tinted)
    ctx.lineWidth = size * 0.22;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(16,24,40,0.85)';
    ctx.strokeText(text, w / 2, h / 2 + 1);
  }
  ctx.fillStyle = '#fff';
  ctx.fillText(text, w / 2, h / 2 + 1);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return cacheLabel(key, { tex: t, aspect: w / (h + 6) });
}
function cacheLabel(key, e) {
  labelCache.set(key, e);
  if (labelCache.size > 200) {
    const [k, v] = labelCache.entries().next().value;
    v.tex.dispose();
    labelCache.delete(k);
  }
  return e;
}
/** The name over another player: no plate, white letters in a soft dark outline (part of the scene). */
const OUTLINED = 'outlined';
function outlinedLabel(text, size) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  ctx.font = `800 ${size}px ${FONT}`;
  const w = Math.ceil(ctx.measureText(text).width + size * 1.2);
  const h = Math.ceil(size * 1.6);
  c.width = w;
  c.height = h;
  ctx.font = `800 ${size}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.shadowColor = 'rgba(10,20,40,0.55)';
  ctx.shadowBlur = size * 0.25;
  ctx.shadowOffsetY = size * 0.06;
  ctx.lineWidth = size * 0.16;
  ctx.strokeStyle = 'rgba(20,32,56,0.8)';
  ctx.strokeText(text, w / 2, h / 2 - 2); // a little high: room for the shadow below
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = '#fff';
  ctx.fillText(text, w / 2, h / 2 - 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return { tex: t, aspect: w / h };
}
function makeLabel(height = 15) {
  const m = new THREE.SpriteMaterial({ depthTest: false, depthWrite: false, transparent: true });
  const s = new THREE.Sprite(m);
  s.renderOrder = 10;
  s.userData.h = height;
  s.center.set(0.5, 0);
  return s;
}
function setLabel(sprite, text, color, bg, size) {
  if (sprite.userData.text === text + color + bg) return;
  sprite.userData.text = text + color + bg;
  const e = labelTexture(text, color, bg, size);
  sprite.material.map = e.tex;
  sprite.material.needsUpdate = true;
  sprite.scale.set(sprite.userData.h * e.aspect, sprite.userData.h, 1);
}

/** The emotes' pictures (ui/emote-art.js, outlined, no plate): one texture each, made when first shown. */
const emoteTex = [];
function emoteTexture(e) {
  if (!emoteTex[e]) {
    const cv = emoteSprite(e, 128);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    emoteTex[e] = { tex, aspect: cv.width / cv.height };
  }
  return emoteTex[e];
}
/** Emotes above a head: this tall (world units), and a pop in, a fade out. */
const EMOTE_H = 54;
const EMOTE_POP = 220;
const EMOTE_FADE = 450;

function carLook(look) {
  // the 2014 car colours: reds more often, greys for dark/bright paints
  const r = rng('car' + look);
  const a = r(),
    b = r(),
    c = r(),
    d = r(),
    e = r(),
    f = r();
  const hue = a * a;
  let sat = 0.6 - 0.5 * b * hue + d * d * d;
  let lum = 0.2 * (e + f) + (1.2 + 0.5 * c) * (0.5 - Math.abs(hue - 0.3));
  if (lum < 0.3) ((lum *= 0.5), (sat *= 0.3));
  else if (lum > 0.85) sat *= 0.5;
  else if (sat > 0.5 && lum < 0.7) sat = 1;
  return { color: new THREE.Color().setHSL(hue, clamp(sat, 0, 1) * 0.85, clamp(lum, 0.14, 0.8)), stripe: r() < 0.25, van: r() < 0.15 };
}

const hash2 = (a, b) => {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

// ── shared materials & geometries ──────────────────────────────────────────
function makeKit(quality) {
  const snow = snowTextures();
  snow.albedo.repeat.set(1, 1);
  const kit = {
    snowTex: snow,
    snowMat: withTwin(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.78,
        metalness: 0,
        normalMap: snow.normal,
        normalScale: new THREE.Vector2(0.35, 0.35),
      }),
    ),
    snowSmooth: withTwin(new THREE.MeshStandardMaterial({ color: 0xf7fbff, roughness: 0.62 })),
    coal: new THREE.MeshStandardMaterial({ color: 0x14161c, roughness: 0.5 }),
    carrot: new THREE.MeshStandardMaterial({ color: 0xff7a12, roughness: 0.55 }),
    leaf: new THREE.MeshStandardMaterial({ color: 0x2f8f46, roughness: 0.7 }),
    wood: withTwin(new THREE.MeshStandardMaterial({ color: 0x6a4a2e, roughness: 0.9 })),
    stick: new THREE.MeshStandardMaterial({ color: 0x5a3d24, roughness: 0.95 }),
    glass: withTwin(new THREE.MeshStandardMaterial({ color: 0x18202e, roughness: 0.12, metalness: 0.7 })),
    rubber: withTwin(new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.85 })),
    headlight: withTwin(new THREE.MeshStandardMaterial({ color: 0xfff6dc, emissive: 0xfff0c8, emissiveIntensity: 3 })),
    taillight: withTwin(new THREE.MeshStandardMaterial({ color: 0x8a0f16, emissive: 0xff2a2a, emissiveIntensity: 2 })),
    // cannons: glossy painted bodies (blue = snow, red = fire), dark gunmetal barrels, glowing cores
    snowPaint: new THREE.MeshStandardMaterial({ color: 0x2a86f0, roughness: 0.32, metalness: 0.15 }),
    firePaint: new THREE.MeshStandardMaterial({ color: 0xe0281a, roughness: 0.34, metalness: 0.15 }),
    snowTrim: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, emissive: 0x7fc8ff, emissiveIntensity: 0.25 }),
    fireTrim: new THREE.MeshStandardMaterial({ color: 0xffc21a, roughness: 0.4, emissive: 0xff9a00, emissiveIntensity: 0.35 }),
    gunmetal: withTwin(new THREE.MeshStandardMaterial({ color: 0x2e3442, roughness: 0.42, metalness: 0.55 })),
    outline: new THREE.MeshBasicMaterial({ color: 0x14203a, side: THREE.BackSide }),
    ice: new THREE.MeshStandardMaterial({ color: 0xd8f4ff, roughness: 0.15, metalness: 0, emissive: 0x38b6ff, emissiveIntensity: 0.9 }),
    ember: new THREE.MeshStandardMaterial({ color: 0xff9a1a, emissive: 0xff6000, emissiveIntensity: 1.8 }),
    asphalt: new THREE.MeshStandardMaterial({ map: asphaltTexture(false), roughness: 0.72, metalness: 0.05, color: 0xd4dbe8 }),
    roadAsphalt: (() => {
      const m = asphaltTexture(true);
      m.repeat.set(2600 / 128, 1);
      return new THREE.MeshStandardMaterial({ map: m, roughness: 0.72, metalness: 0.05, color: 0xd8dfec });
    })(),
    paint: withTwin(new THREE.MeshStandardMaterial({ color: 0xf4f6fa, roughness: 0.5, emissive: 0x30343c, emissiveIntensity: 0.25 })),
    pineA: withTwin(new THREE.MeshStandardMaterial({ color: 0x1f6646, roughness: 0.9, flatShading: true })),
    pineB: withTwin(new THREE.MeshStandardMaterial({ color: 0x2c8257, roughness: 0.9, flatShading: true })),
    blob: withTwin(
      new THREE.MeshBasicMaterial({
        map: radialTex([
          [0, 'rgba(54,84,132,0.44)'],
          [0.55, 'rgba(64,98,150,0.22)'],
          [1, 'rgba(74,111,165,0)'],
        ]),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    ),
    // #83: contact shadow, right under a shape (every level, real shadows or not): small, dense, night blue
    contact: withTwin(
      new THREE.MeshBasicMaterial({
        map: radialTex([
          [0, 'rgba(20,48,96,0.52)'],
          [0.5, 'rgba(20,48,96,0.48)'],
          [0.75, 'rgba(20,48,96,0.2)'],
          [1, 'rgba(20,48,96,0)'],
        ]),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      }),
    ),
    contrast: CONTRAST,
    pineShadow: new THREE.MeshBasicMaterial({
      map: winterShadowTex(),
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
    glowTex: radialTex([
      [0, 'rgba(255,255,255,1)'],
      [0.25, 'rgba(255,255,255,0.55)'],
      [1, 'rgba(255,255,255,0)'],
    ]),
    beamTex: beamTex(),
    shoulderTex: shoulderTex(),
    lampGlow: new THREE.SpriteMaterial({ color: 0xfff1cf, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }),
    geo: {
      sphere: new THREE.SphereGeometry(1, 24, 16),
      sphereLo: new THREE.SphereGeometry(1, 12, 8),
      sphereTiny: new THREE.SphereGeometry(1, 8, 6),
      cyl: new THREE.CylinderGeometry(1, 1, 1, 14),
      cone: new THREE.ConeGeometry(1, 1, 14),
      cone7: new THREE.ConeGeometry(1, 1, 7),
      box: new THREE.BoxGeometry(1, 1, 1),
      disc: new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2),
      plane: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    },
  };
  kit.snowMat.map = null;
  return kit;
}

// ── snowman model (unit: body radius = 1, forward = -z) ───────────────────
function std(color, o = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...o });
}
/** std(), one per colour and options for all the snowmen (the hats): shared, never changed (the echoes and
 *  the faded players take their own copies, buildSnowman's M). */
function kstd(kit, color, o = {}) {
  const k = color + JSON.stringify(o);
  return (kit.stdMats ||= new Map()).get(k) || kit.stdMats.set(k, std(color, o)).get(k);
}
/** The lantern's materials: its frame, its lit glass, and the glass of one left in the snow (a dim ember). */
function lampMats(kit) {
  return (kit.lamp ||= {
    frame: std('#2b2d42', { metalness: 0.6, roughness: 0.4 }),
    glass: std('#ffd166', { emissive: 0xffa000, emissiveIntensity: 1.6, roughness: 0.3 }),
    ember: std('#d9a54a', { emissive: 0xff8a00, emissiveIntensity: 0.3, roughness: 0.4 }),
  });
}
/** The lantern (unit: body radius = 1, its glass at the origin, its ring on top). */
function buildLantern(kit, frame, glass) {
  const g = kit.geo;
  const lamp = new THREE.Group();
  lamp.userData.part = 'lamp';
  const add = (geo, mat, x, y, z, sx, sy = sx, sz = sx) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    lamp.add(m);
    return m;
  };
  // (its cap narrower than the glass: from the game camera, high above, the glass shows around it)
  add(g.box, glass, 0, 0, 0, 0.28, 0.3, 0.28);
  add(g.cyl, frame, 0, -0.17, 0, 0.16, 0.05, 0.16);
  add(g.cone, frame, 0, 0.22, 0, 0.15, 0.14, 0.15);
  add(g.box, frame, 0, 0.4, 0, 0.03, 0.18, 0.03);
  return lamp;
}
const IDENTITY = new THREE.Matrix4();
/** A mesh whose depth copy can share a buffer: whole plain float positions, no instances, no morphs. */
function plainPositions(o) {
  const g = o.geometry;
  const P = g.attributes.position;
  return (
    !o.isInstancedMesh &&
    !g.morphAttributes.position &&
    g.drawRange.start === 0 &&
    g.drawRange.count === Infinity &&
    !P.isInterleavedBufferAttribute &&
    P.array instanceof Float32Array
  );
}
/** The positions of these geometries end to end, bit for bit, and their triangles in the same order. */
function concatPositions(geos) {
  let nv = 0;
  let ni = 0;
  for (const g of geos) {
    nv += g.attributes.position.count;
    ni += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(nv * 3);
  const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let at = 0;
  let oi = 0;
  for (const g of geos) {
    const P = g.attributes.position;
    pos.set(P.array.subarray(0, P.count * 3), at * 3);
    if (g.index) for (let k = 0; k < g.index.count; k++) idx[oi++] = at + g.index.getX(k);
    else for (let k = 0; k < P.count; k++) idx[oi++] = at + k;
    at += P.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingSphere();
  return out;
}
/** `merge` (the snowmen of the run, not the previews nor the giant, which pick parts by name): the
 *  still parts are merged per material (~38 meshes → ~12; a ghost's own translucent copies are shared
 *  per source material for that). Same picture: the body moves as a whole, arms and scarf tail stay apart. */
function buildSnowman(kit, skinId, echo = false, merge = false, lite = false, fade = false, tint = null) {
  const skin = lookOf(skinId);
  const look = echoLook(tint);
  const g = kit.geo;
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const mats = [];
  const echoOf = new Map(); // merge: one translucent copy per source material
  const M = (m) => {
    if (echo && merge && echoOf.has(m)) return echoOf.get(m);
    if (echo) {
      const src = m;
      m = m.clone();
      echoOf.set(src, m);
      m.transparent = true;
      m.opacity = ECHO_ALPHA;
      m.depthWrite = false;
      if (m.color) m.color.lerp(look.color, look.mix);
      m.emissive = look.glow.clone();
      m.emissiveIntensity = 0.6;
    } else if (fade) {
      // another live player: his own copy of each material, so that he can fade when we cross him
      if (echoOf.has(m)) return echoOf.get(m);
      const src = m;
      m = m.clone();
      echoOf.set(src, m);
      m.transparent = true;
      m.depthWrite = true;
    }
    mats.push(m);
    return m;
  };
  let part = 'body'; // body, face, scarf, hat (the family giant is built part by part)
  const mesh = (geo, mat, x, y, z, sx, sy = sx, sz = sx) => {
    const m = new THREE.Mesh(geo, M(mat));
    m.userData.part = part;
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    m.castShadow = !echo;
    body.add(m);
    return m;
  };
  const snowM = gfx('man') && !echo ? G2.manSnowMaterial(kit) : kit.snowSmooth;
  mesh(g.sphere, snowM, 0, 0.95, 0, 1, 0.95, 1);
  part = 'face';
  mesh(g.sphere, snowM, 0, 1.78, -0.04, 0.64);
  part = 'body';
  // coal buttons, eyes, nose
  mesh(g.sphereLo, kit.coal, 0, 1.15, -0.93, 0.08);
  mesh(g.sphereLo, kit.coal, 0, 0.85, -0.98, 0.08);
  part = 'face';
  if (gfx('man') && !echo) {
    // rosy cheeks (no snow heap around his base any more: it read as a white halo on the ground)
    kit.cheek ||= new THREE.MeshStandardMaterial({ color: 0xff8fa3, roughness: 0.9, transparent: true, opacity: 0.75 });
    for (const sx of [-1, 1]) mesh(g.sphereLo, kit.cheek, sx * 0.4, 1.73, -0.55, 0.13, 0.09, 0.06).rotation.y = sx * 0.65;
  }
  mesh(g.sphereLo, kit.coal, -0.22, 1.92, -0.6, 0.075);
  mesh(g.sphereLo, kit.coal, 0.22, 1.92, -0.6, 0.075);
  let nose;
  if (skin.nose === 'rouge') {
    // a round, shiny red nose (comes with the reindeer antlers)
    nose = mesh(g.sphereLo, kstd(kit, '#e5002b', { roughness: 0.2, emissive: 0x900010, emissiveIntensity: 0.7 }), 0, 1.78, -0.66, 0.17);
  } else nose = mesh(g.cone, kit.carrot, 0, 1.8, -0.9, 0.1, 0.62, 0.1);
  nose.rotation.x = -Math.PI / 2;
  // scarf
  part = 'scarf';
  const knit = gfx('man') ? { map: G2.knitTex() } : {};
  // the golden scarf (last gift) shines a little
  const scarfMats = [
    std(skin.scarf, {
      roughness: 0.85,
      ...(skin.scarf === '#f2b705' ? { metalness: 0.35, roughness: 0.45, emissive: 0x4a3000, emissiveIntensity: 0.35 } : knit),
    }),
  ];
  for (const m of scarfMats) m.userData.perMan = true; // this snowman's own (disposed with him: drawMe)
  const segs = scarfMats.length;
  scarfMats.forEach((sm, i) => {
    // at the neck, where the head meets the body (it used to sit inside the body, hidden)
    const tg = new THREE.TorusGeometry(0.6, 0.15, 8, 24 / segs + 4, TAU / segs + 0.02);
    const t = new THREE.Mesh(tg, M(sm));
    t.rotation.x = Math.PI / 2;
    t.rotation.z = (i * TAU) / segs;
    t.position.y = 1.62;
    t.castShadow = !echo;
    t.userData.part = 'scarf';
    body.add(t);
  });
  const tail = mesh(g.box, scarfMats[0], 0.3, 1.3, 0.62, 0.22, 0.06, 0.62);
  tail.rotation.x = 0.7;
  if (gfx('man')) {
    // fringe at the end of the scarf
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Mesh(g.box, M(scarfMats[0]));
      f.scale.set(0.035, 1, 0.12);
      f.position.set(-0.4 + i * 0.27, 0, 0.58);
      tail.add(f);
    }
  }
  // arms
  const arms = [];
  for (const side of [-1, 1]) {
    const arm = new THREE.Group();
    arm.position.set(side * 0.82, 1.15, 0);
    const a = new THREE.Mesh(g.cyl, M(kit.stick));
    a.scale.set(0.05, 1.05, 0.05);
    a.position.set(side * 0.45, 0.22, 0);
    a.rotation.z = -side * 1.1;
    a.castShadow = !echo;
    const f1 = new THREE.Mesh(g.cyl, M(kit.stick));
    f1.scale.set(0.035, 0.3, 0.035);
    f1.position.set(side * 0.85, 0.52, -0.06);
    f1.rotation.z = -side * 0.3;
    const f2 = f1.clone();
    f2.position.set(side * 0.9, 0.4, 0.08);
    f2.rotation.z = -side * 1.6;
    if (skin.arms === 'moufles') {
      // red knitted mittens instead of twigs
      f1.visible = f2.visible = false;
      const m = new THREE.Mesh(g.sphereLo, M(kit.mitten || (kit.mitten = std('#d62839', { roughness: 0.95 }))));
      m.scale.set(0.22, 0.18, 0.16); // big, with a white cuff: readable from the game camera
      m.position.set(side * 0.95, 0.52, 0);
      const th = new THREE.Mesh(g.sphereLo, M(kit.mitten));
      th.scale.set(0.09, 0.09, 0.08);
      th.position.set(side * 0.86, 0.64, -0.1);
      const cuff = new THREE.Mesh(g.sphereLo, M(kit.cuff || (kit.cuff = std('#ffffff', { roughness: 1 }))));
      cuff.scale.set(0.1, 0.15, 0.15);
      cuff.position.set(side * 0.76, 0.42, 0);
      arm.add(m, th, cuff);
    } else if (skin.arms === 'lanterne' && side > 0) {
      // a lit lantern hanging from the right twig
      const lamp = buildLantern(kit, M(lampMats(kit).frame), M(lampMats(kit).glass));
      lamp.position.set(0.95, 0.12, -0.08);
      lamp.scale.setScalar(1.45);
      arm.add(lamp);
    }
    arm.add(a, f1, f2);
    body.add(arm);
    arms.push(arm);
  }
  // hat
  part = 'hat';
  const hy = 2.28;
  const S = (c, o) => kstd(kit, c, o);
  const hc = skin.hatColor || '#333';
  const hatM = S(hc, { roughness: 0.75 });
  switch (skin.hat) {
    case 'beanie':
      mesh(g.sphere, hatM, 0, hy - 0.12, 0.04, 0.58, 0.42, 0.58);
      mesh(g.sphereLo, S('#ffffff', { roughness: 0.95 }), 0, hy + 0.32, 0.04, 0.2);
      break;
    case 'elf': {
      const c = mesh(g.cone, hatM, 0, hy + 0.3, 0.25, 0.52, 1.1, 0.52);
      c.rotation.x = 0.55;
      mesh(g.sphereLo, S('#ffd60a'), 0, hy + 0.62, 0.78, 0.14);
      mesh(g.cyl, S('#d62839'), 0, hy - 0.16, 0.04, 0.56, 0.14, 0.56);
      break;
    }
    case 'tophat':
      mesh(g.cyl, S('#111114', { roughness: 0.5 }), 0, hy - 0.12, 0.03, 0.86, 0.05, 0.86);
      mesh(g.cyl, S(hc, { roughness: 0.45 }), 0, hy + 0.25, 0.03, 0.48, 0.72, 0.48);
      mesh(g.cyl, S('#b0101a'), 0, hy + 0.0, 0.03, 0.5, 0.14, 0.5);
      break;
    case 'earmuffs': {
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.05, 6, 20, Math.PI), M(S('#adb5bd', { metalness: 0.5, roughness: 0.4 })));
      band.position.set(0, 1.82, 0.02);
      body.add(band);
      mesh(g.sphere, hatM, -0.64, 1.8, 0.02, 0.22);
      mesh(g.sphere, hatM, 0.64, 1.8, 0.02, 0.22);
      break;
    }
    case 'helmet':
      mesh(g.sphere, hatM, 0, hy - 0.12, 0.06, 0.66, 0.45, 0.72);
      mesh(g.cyl, S('#8d0208'), 0, hy - 0.22, 0.3, 0.8, 0.04, 0.72);
      mesh(g.box, S('#ffba08', { metalness: 0.6, roughness: 0.3 }), 0, hy, -0.6, 0.22, 0.26, 0.05);
      break;
    case 'viking': {
      mesh(g.sphere, S('#8d99ae', { metalness: 0.7, roughness: 0.35 }), 0, hy - 0.12, 0.03, 0.62, 0.45, 0.62);
      for (const s of [-1, 1]) {
        const h = mesh(g.cone, S('#efe2c4', { roughness: 0.5 }), s * 0.66, hy + 0.12, 0, 0.13, 0.62, 0.13);
        h.rotation.z = -s * 0.75;
      }
      break;
    }
    case 'pirate': {
      const t = mesh(g.cyl, hatM, 0, hy - 0.06, 0.04, 0.82, 0.2, 0.62);
      t.rotation.y = 0.05;
      mesh(g.cyl, hatM, 0, hy + 0.14, 0.06, 0.48, 0.32, 0.48);
      mesh(g.sphereLo, S('#f4f4f4'), 0, hy + 0.06, -0.58, 0.12);
      break;
    }
    case 'cap':
      mesh(g.sphere, hatM, 0, hy - 0.12, 0.03, 0.6, 0.38, 0.6);
      mesh(g.cyl, hatM, 0, hy - 0.18, 0.62, 0.42, 0.04, 0.42);
      break;
    // ── hats of the path of gifts ──
    case 'chapka': {
      const fur = S('#e3d3b4', { roughness: 1, flatShading: true });
      mesh(g.sphere, hatM, 0, hy - 0.08, 0.03, 0.62, 0.46, 0.62);
      const trim = new THREE.Mesh(new THREE.TorusGeometry(0.6, 0.13, 8, 24), M(fur));
      trim.rotation.x = Math.PI / 2;
      trim.position.set(0, hy - 0.2, 0.03);
      trim.castShadow = !echo;
      trim.userData.part = 'hat';
      body.add(trim);
      for (const s of [-1, 1]) mesh(g.sphere, fur, s * 0.63, 1.9, 0.08, 0.14, 0.32, 0.3).rotation.z = s * 0.15;
      mesh(g.sphere, fur, 0, hy + 0.04, -0.5, 0.42, 0.2, 0.12).rotation.x = -0.35;
      mesh(g.sphereLo, S('#c1121f', { metalness: 0.5, roughness: 0.3 }), 0, hy + 0.06, -0.62, 0.06);
      break;
    }
    case 'bob': {
      const brim = mesh(new THREE.CylinderGeometry(0.62, 0.92, 0.2, 28, 1, true), S(hc, { roughness: 0.8, side: THREE.DoubleSide }), 0, hy - 0.16, 0.03, 1);
      brim.castShadow = !echo;
      mesh(new THREE.CylinderGeometry(0.5, 0.62, 0.42, 28), S(hc, { roughness: 0.8 }), 0, hy + 0.13, 0.03, 1);
      mesh(g.cyl, S('#1d3557', { roughness: 0.8 }), 0, hy, 0.03, 0.612, 0.1, 0.612);
      break;
    }
    case 'noel': {
      const fur = S('#ffffff', { roughness: 1 });
      const trim = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.15, 8, 24), M(fur));
      trim.rotation.x = Math.PI / 2;
      trim.position.set(0, hy - 0.16, 0.04);
      trim.castShadow = !echo;
      trim.userData.part = 'hat';
      body.add(trim);
      mesh(g.sphere, hatM, 0, hy - 0.06, 0.04, 0.56, 0.3, 0.56);
      // a soft cone leaning to one side, its pompom hanging low
      const th = 0.85;
      const c = mesh(g.cone, hatM, Math.sin(th) * 0.42, hy - 0.06 + Math.cos(th) * 0.42, 0.1, 0.5, 0.9, 0.5);
      c.rotation.set(0.25, 0, -th);
      mesh(g.sphere, fur, Math.sin(th) * 0.86 + 0.04, hy - 0.08 + Math.cos(th) * 0.86, 0.18, 0.18);
      break;
    }
    case 'renne': {
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.05, 6, 20, Math.PI), M(S('#5a3d24')));
      band.position.set(0, 1.9, 0.08);
      body.add(band);
      const horn = S(hc, { roughness: 0.75 });
      for (const s of [-1, 1]) {
        const beam = mesh(g.cyl, horn, s * 0.62, hy + 0.12, 0.05, 0.075, 0.75, 0.075);
        beam.rotation.z = -s * 0.5;
        const t1 = mesh(g.cyl, horn, s * 0.5, hy + 0.2, -0.12, 0.055, 0.38, 0.055);
        t1.rotation.set(-0.7, 0, s * 0.25);
        const t2 = mesh(g.cyl, horn, s * 0.92, hy + 0.32, 0.05, 0.055, 0.36, 0.055);
        t2.rotation.z = -s * 1.25;
        const t3 = mesh(g.cyl, horn, s * 0.8, hy + 0.45, 0.2, 0.05, 0.3, 0.05);
        t3.rotation.set(0.6, 0, -s * 0.2);
        const ear = mesh(g.sphereLo, S('#a47148', { roughness: 0.9 }), s * 0.55, 2.12, 0.15, 0.08, 0.17, 0.12);
        ear.rotation.z = -s * 0.9;
      }
      break;
    }
    case 'chantier': {
      const shell = S(hc, { roughness: 0.35 });
      mesh(g.sphere, shell, 0, hy - 0.12, 0.03, 0.64, 0.44, 0.66);
      mesh(g.cyl, shell, 0, hy - 0.22, -0.02, 0.76, 0.04, 0.82);
      mesh(g.box, shell, 0, hy + 0.24, 0.03, 0.14, 0.12, 0.9);
      mesh(g.cyl, S('#2b2d42', { roughness: 0.5 }), 0, hy + 0.32, 0.03, 0.16, 0.08, 0.16);
      mesh(g.sphere, S('#ffb703', { emissive: 0xff8a00, emissiveIntensity: 1.8, roughness: 0.2 }), 0, hy + 0.42, 0.03, 0.15, 0.17, 0.15);
      break;
    }
    case 'helice': {
      const cols = ['#e63946', '#ffc300', '#3a86ff', '#2ec4b6'];
      cols.forEach((c, i) => {
        const q = mesh(new THREE.SphereGeometry(1, 10, 8, (i * TAU) / 4, TAU / 4, 0, Math.PI / 2), S(c, { roughness: 0.7 }), 0, hy - 0.2, 0.04, 0.6, 0.5, 0.6);
        q.castShadow = !echo;
      });
      mesh(g.cyl, S('#e63946', { roughness: 0.7 }), 0, hy - 0.2, 0.04, 0.62, 0.08, 0.62);
      mesh(g.cyl, S('#adb5bd', { metalness: 0.6, roughness: 0.3 }), 0, hy + 0.38, 0.04, 0.04, 0.22, 0.04);
      const prop = S('#ffc300', { roughness: 0.4 });
      for (const a of [0.35, 0.35 + Math.PI]) {
        const b = mesh(g.sphereLo, a > 1 ? S('#e63946', { roughness: 0.4 }) : prop, Math.cos(a) * 0.32, hy + 0.5, 0.04 + Math.sin(a) * 0.32, 0.34, 0.03, 0.1);
        b.rotation.y = -a;
      }
      break;
    }
    case 'crown': {
      const gold = S('#ffc300', { metalness: 0.85, roughness: 0.28, emissive: 0x3a2600, emissiveIntensity: 0.4 });
      mesh(new THREE.CylinderGeometry(1, 1, 1, 18, 1, true), gold, 0, hy - 0.02, 0.03, 0.46, 0.3, 0.46);
      for (let i = 0; i < 6; i++) {
        const a = (i * TAU) / 6;
        mesh(g.cone7, gold, Math.cos(a) * 0.46, hy + 0.22, 0.03 + Math.sin(a) * 0.46, 0.08, 0.2, 0.08);
      }
      mesh(g.sphereLo, S('#e63946', { emissive: 0x600000, roughness: 0.2 }), 0, hy - 0.02, -0.47, 0.08);
      break;
    }
  }
  if (merge) {
    G2.mergeStatic(body, new Set([...arms, tail]));
    // the moving parts keep their pivot: inside each, the pieces with the same material and shadow
    // flag become one (fringe of the scarf tail, twig fingers, mitten and thumb)
    for (const pivot of [...arms, tail]) G2.mergePivot(pivot);
  }
  let mats2 = mats;
  if (echo && lite) {
    // low (weak tablets): the whole echo becomes one mesh (colours in the vertices, arms and scarf
    // tail frozen in their rest pose) and one depth-only copy: 2 draw calls instead of ~16, for up to
    // 4 echoes on screen. The same translucent blue-tinted look, without the per-part shine.
    body.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(body.matrixWorld).invert();
    const parts = [];
    const cols = [];
    const olds = [];
    body.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh || !o.visible || Array.isArray(o.material)) return;
      parts.push([o.geometry, new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld)]);
      cols.push([o.geometry.attributes.position.count, o.material.color || look.color]);
      olds.push(o);
    });
    for (const o of olds) {
      o.parent.remove(o);
      if (o.userData.ownGeo) o.geometry.dispose();
    }
    const geo = G2.mergeGeos(parts);
    const col = new Float32Array(geo.attributes.position.count * 3);
    let at = 0;
    for (const [n, c] of cols) for (let i = 0; i < n; i++, at++) ((col[at * 3] = c.r), (col[at * 3 + 1] = c.g), (col[at * 3 + 2] = c.b));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    kit.echoLite ||= new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.6,
      transparent: true,
      opacity: ECHO_ALPHA,
      depthWrite: false,
      emissive: 0x1c3d66,
      emissiveIntensity: 0.6,
    });
    const mat = kit.echoLite.clone(); // own opacity (fades with the echo), own glow (its tint)
    mat.emissive.copy(look.glow);
    const m = new THREE.Mesh(geo, mat);
    m.userData.ownGeo = true;
    m.castShadow = false;
    body.add(m);
    mats2 = [mat];
  }
  if (echo) {
    // Whole-object transparency: a depth-only copy is drawn at the end of the opaque pass, then
    // the translucent colours only keep the front surface (no inner parts seen through).
    // One copy per part that moves as one (the body, each arm, the scarf tail) for its meshes placed in
    // it with no transform of their own (the merged ones, the tail itself): their vertices copied as they
    // are, drawn with the same matrix, so the copy writes exactly the depths their colours are tested
    // against. Any other mesh keeps its own copy.
    const depthOnly = (kit.depthOnly ||= new THREE.MeshBasicMaterial({ colorWrite: false }));
    const frames = new Map([body, ...arms, tail].map((f) => [f, []]));
    const own = [];
    body.traverse((o) => {
      if (!o.isMesh) return;
      o.renderOrder = 11;
      const f = o === tail ? tail : o.parent;
      if (frames.has(f) && o.visible && (o === tail || (o.updateMatrix(), o.matrix.equals(IDENTITY))) && plainPositions(o)) frames.get(f).push(o);
      else own.push(o);
    });
    for (const [f, list] of frames) {
      if (list.length < 2) {
        own.push(...list);
        continue;
      }
      const t = new THREE.Mesh(concatPositions(list.map((o) => o.geometry)), depthOnly);
      t.renderOrder = 10;
      t.userData.ownGeo = true;
      f.add(t);
    }
    for (const o of own) {
      const t = new THREE.Mesh(o.geometry, depthOnly);
      t.renderOrder = 10;
      o.add(t);
    }
  }
  body.rotation.order = 'YXZ'; // yaw (facing) first, then the roll around its own side axis
  return { root, body, arms, tail, mats: mats2, skin: skinId, echo, lite, fade, tint };
}

// ── car model (length along x, facing +x) ────────────────────────────────
function buildCar(kit, carGeo) {
  const paint = new THREE.MeshStandardMaterial({ color: 0xcc2222, roughness: 0.32, metalness: 0.45 });
  const root = new THREE.Group();
  const lower = new THREE.Mesh(carGeo.lower, paint);
  const cabin = new THREE.Mesh(carGeo.cabin, kit.glass);
  const roof = new THREE.Mesh(carGeo.roof, paint);
  const stripe = new THREE.Mesh(kit.geo.box, kit.paint);
  stripe.scale.set(78, 0.4, 7);
  stripe.position.set(0, 12.2, 0);
  for (const m of [lower, cabin, roof]) ((m.castShadow = true), (m.receiveShadow = true));
  root.add(lower, cabin, roof, stripe);
  for (const x of [-26, 26])
    for (const z of [-20, 20]) {
      const w = new THREE.Mesh(kit.geo.cyl, kit.rubber);
      w.rotation.x = Math.PI / 2;
      w.scale.set(7.5, 6, 7.5);
      w.position.set(x, 7, z);
      root.add(w);
    }
  for (const z of [-13, 13]) {
    const h = new THREE.Mesh(kit.geo.box, kit.headlight);
    h.scale.set(2, 3.5, 7);
    h.position.set(42, 8.5, z);
    const t = new THREE.Mesh(kit.geo.box, kit.taillight);
    t.scale.set(2, 3, 6);
    t.position.set(-42, 9, z);
    root.add(h, t);
  }
  // soft pools of light on the ground (cheap; the nearest cars also get a real spot light)
  const beamMat =
    kit.beamMat ||
    (kit.beamMat = new THREE.MeshBasicMaterial({ map: kit.beamTex, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending }));
  for (const z of [-13, 13]) {
    const beam = new THREE.Mesh(kit.geo.plane, beamMat);
    beam.scale.set(150, 1, 64);
    beam.position.set(42 + 75, 0.6, z * 1.3);
    root.add(beam);
    if (!kit.lampGlow.map) kit.lampGlow.map = kit.glowTex;
    const halo = new THREE.Sprite(kit.lampGlow);
    halo.scale.set(16, 16, 1);
    halo.position.set(45, 9, z);
    root.add(halo);
  }
  const blob = new THREE.Mesh(kit.geo.plane, kit.blob);
  blob.scale.set(110, 1, 70);
  blob.position.set(4, 0.3, 5);
  root.add(blob);
  return { root, paint, cabin, roof, stripe, blob };
}
function carGeometries() {
  return {
    lower: slab(84, 40, 13, 10, 3).translate(0, 3, 0),
    cabin: slab(44, 34, 9, 9, 2).translate(-4, 15, 0),
    roof: slab(30, 31, 2, 7, 0.8).translate(-5, 24, 0),
    vanCabin: slab(66, 36, 14, 8, 2).translate(-7, 15, 0),
    vanRoof: slab(56, 34, 2, 7, 0.8).translate(-9, 29, 0),
  };
}

// ── cannon model ─────────────────────────────────────────────────────────
/** Drawing scale of a cannon from the size of its shots (spawner.scale at a mid draw, sim.js): a cannon
 *  of big fireballs looks bigger than one of small snowballs. Drawing only (no collision involved). */
export function cannonScale(s) {
  if (typeof s.scale !== 'function') return 1;
  const r = ballHalf({ kind: s.kind === 'snow' ? 0 : 1, scale: s.scale(() => 0.5) }) * 1.25; // drawn radius
  return Math.min(1.8, Math.max(0.85, 0.62 + r * 0.04));
}
function buildCannon(kit, fire, count) {
  const root = new THREE.Group();
  const g = kit.geo;
  const paint = fire ? kit.firePaint : kit.snowPaint;
  const base = new THREE.Mesh(g.cyl, paint);
  base.scale.set(17, 8, 17);
  base.position.y = 4;
  const trim = new THREE.Mesh(g.cyl, fire ? kit.fireTrim : kit.snowTrim);
  trim.scale.set(17.6, 2.2, 17.6);
  trim.position.y = 6.2;
  const dome = new THREE.Mesh(g.sphere, paint);
  dome.scale.set(12, 9, 12);
  dome.position.y = 8;
  const core = new THREE.Mesh(g.sphere, fire ? kit.ember : kit.ice);
  core.scale.setScalar(fire ? 6.5 : 6);
  core.position.y = 15;
  for (const m of [base, dome]) ((m.castShadow = true), (m.receiveShadow = true));
  // thin dark contour (inverted hull): reads like a toy, keeps the shading
  const rim = new THREE.Mesh(g.cyl, kit.outline);
  rim.scale.set(18.6, 8.6, 18.6);
  rim.position.y = 4;
  const domeRim = new THREE.Mesh(g.sphere, kit.outline);
  domeRim.scale.set(13, 10, 13);
  domeRim.position.y = 8;
  root.add(base, trim, dome, core, rim, domeRim);
  const head = new THREE.Group();
  head.position.y = 10;
  const barrels = [];
  const nb = Math.max(1, count); // rules ≥ 21: 8 at most (sim.js)
  for (let j = 0; j < nb; j++) {
    const b = new THREE.Group();
    b.rotation.y = (-j * TAU) / nb;
    const tube = new THREE.Mesh(g.cyl, kit.gunmetal);
    tube.rotation.z = Math.PI / 2;
    tube.scale.set(3.8, 18, 3.8);
    tube.position.x = 16;
    tube.castShadow = true;
    const tip = new THREE.Mesh(g.cyl, fire ? kit.ember : kit.ice);
    tip.rotation.z = Math.PI / 2;
    tip.scale.set(4.6, 3, 4.6);
    tip.position.x = 25;
    const inner = new THREE.Group();
    inner.add(tube, tip);
    b.add(inner);
    head.add(b);
    barrels.push(inner);
  }
  root.add(head);
  const blob = new THREE.Mesh(g.plane, kit.blob);
  blob.scale.set(56, 1, 56);
  blob.position.set(4, 0.25, 5);
  root.add(blob);
  return { root, head, barrels, core, blob };
}
/** One mesh per material inside each part that moves as one: the body (base and dome, their two
 *  outlines), and under the turning head the barrels that never move on their own, flattened into the
 *  head (all of them when the cannon never recoils: only barrel 0 does, and only for a fast cannon,
 *  #updateCannons). The merged geometries are shared by every cannon of the same build (`cache`):
 *  nothing to dispose. Called once the cannon is upgraded (its crystals, rivets and glow are in). */
function mergeCannon(v, recoils, cache) {
  const keep = recoils ? 1 : 0;
  for (let j = keep; j < v.barrels.length; j++) {
    const inner = v.barrels[j];
    const b = inner.parent;
    b.updateMatrix();
    inner.updateMatrix();
    for (const m of [...inner.children]) {
      m.updateMatrix();
      m.matrix.premultiply(inner.matrix).premultiply(b.matrix);
      m.matrix.decompose(m.position, m.quaternion, m.scale);
      v.head.add(m);
    }
    v.head.remove(b);
  }
  v.barrels.length = keep;
  G2.mergePivot(v.root, 'ownGeo', cache);
  G2.mergePivot(v.head, 'ownGeo', cache);
}

// ── barriers: orange snow fence (slats between wooden posts) or hay bale, snow on top ──
function slatTex() {
  return canvasTex(64, (c, n) => {
    c.clearRect(0, 0, n, n);
    c.fillStyle = '#ff7a1a';
    for (let x = 0; x < n; x += 16) c.fillRect(x + 2, 0, 9, n);
    c.fillRect(0, 6, n, 6);
    c.fillRect(0, n - 12, n, 6);
  });
}
function buildBarrier(kit, b) {
  const g = kit.geo;
  const root = new THREE.Group();
  root.position.set(b.x, 0, b.y);
  root.rotation.y = -(b.a || 0); // rules 22: a fence may stand at an angle
  if (b.kind === 'fence') {
    if (!kit.fenceMat) {
      const t = slatTex();
      kit.fenceMat = new THREE.MeshStandardMaterial({
        map: t,
        alphaTest: 0.5,
        side: THREE.DoubleSide,
        roughness: 0.6,
        emissive: 0x401000,
        emissiveIntensity: 0.25,
      });
    }
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(b.w, 20), kit.fenceMat.clone());
    panel.material.map = kit.fenceMat.map.clone();
    panel.material.map.repeat.set(b.w / 40, 1);
    panel.material.map.needsUpdate = true;
    panel.position.y = 13;
    panel.castShadow = true;
    root.add(panel);
    // orange top rail with a snow line: readable from above
    kit.fenceRail ||= new THREE.MeshStandardMaterial({ color: 0xff6a10, roughness: 0.5, emissive: 0x401000, emissiveIntensity: 0.3 });
    const rail = new THREE.Mesh(g.box, kit.fenceRail);
    rail.scale.set(b.w, 3, 4);
    rail.position.y = 22.5;
    rail.castShadow = true;
    const snowLine = new THREE.Mesh(g.box, kit.snowSmooth);
    snowLine.scale.set(b.w - 2, 1.6, 3);
    snowLine.position.y = 24.6;
    root.add(rail, snowLine);
    const posts = Math.max(2, Math.round(b.w / 38) + 1);
    for (let i = 0; i < posts; i++) {
      const x = -b.w / 2 + (i * b.w) / (posts - 1);
      const post = new THREE.Mesh(g.cyl, kit.wood);
      post.scale.set(2.2, 27, 2.2);
      post.position.set(x, 13.5, 0);
      post.castShadow = true;
      const cap = new THREE.Mesh(g.sphereLo, kit.snowSmooth);
      cap.scale.set(3.2, 2.2, 3.2);
      cap.position.set(x, 27.5, 0);
      root.add(post, cap);
    }
    // a little snow drift piled against it
    const drift = new THREE.Mesh(g.sphere, kit.snowSmooth);
    drift.scale.set(b.w / 2 + 4, 5, 9);
    drift.position.set(0, -1, 4);
    drift.receiveShadow = true;
    root.add(drift);
  } else {
    kit.hay ||= new THREE.MeshStandardMaterial({ color: 0xe8b84a, roughness: 0.95, flatShading: true });
    const bale = new THREE.Mesh(g.box, kit.hay);
    bale.scale.set(b.w, 24, b.h);
    bale.position.y = 12;
    bale.castShadow = bale.receiveShadow = true;
    const band = new THREE.Mesh(g.box, kit.wood);
    band.scale.set(b.w + 0.6, 24.6, 2);
    band.position.y = 12;
    const cap = new THREE.Mesh(g.box, kit.snowSmooth);
    cap.scale.set(b.w - 3, 4, b.h - 3);
    cap.position.y = 25.5;
    cap.castShadow = true;
    root.add(bale, band, cap);
  }
  const blob = new THREE.Mesh(g.plane, kit.blob);
  blob.scale.set(b.w + 30, 1, b.h + 34);
  blob.position.set(4, 0.25, 6);
  root.add(blob);
  return { root, blob };
}

/** Rules ≥ 49: what is left of a hay bale a vehicle burst: the bale goes, a flat mat of straw with a few
 *  tufts and crumbs of its snow cap stays (laid out the same for everyone: from its id). */
function flatBale(kit, v, st, id) {
  const g = kit.geo;
  kit.strawFlat ||= new THREE.MeshStandardMaterial({ color: 0xdcae4c, roughness: 0.95, flatShading: true });
  for (const o of v.root.children) if (o !== v.blob) o.visible = false;
  const w = st.w || 40;
  const h = st.h || 30;
  v.blob.scale.set(w + 6, 1, h + 8); // a flat thing: a small shadow
  const flat = new THREE.Group();
  const mat = new THREE.Mesh(g.sphereLo, kit.strawFlat);
  mat.scale.set(w * 0.78, 2.6, h * 0.95);
  mat.position.y = 0.6;
  mat.receiveShadow = true;
  flat.add(mat);
  let s = (id * 2654435761) >>> 0;
  const r = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < 9; i++) {
    const a = r() * TAU;
    const d = 0.55 + r() * 0.6;
    const snow = i % 3 === 2;
    const m = new THREE.Mesh(g.sphereLo, snow ? kit.snowSmooth : kit.strawFlat);
    const sz = snow ? 3 + r() * 3 : 5 + r() * 6;
    m.scale.set(sz, snow ? 2 : 1.6 + r() * 1.4, sz * (0.5 + r() * 0.5));
    m.rotation.y = r() * TAU;
    m.position.set(Math.cos(a) * w * 0.6 * d, 0.8, Math.sin(a) * h * 0.75 * d);
    m.castShadow = !snow;
    flat.add(m);
  }
  G2.mergePivot(flat); // one mesh per material (its geometries go with the barrier's merged ones)
  v.root.add(flat);
  return flat;
}

// ── map pieces: frozen lake, sled run, river and bridges, pine forest, village, railway ──
function stripeTex(colors, n = 64) {
  return canvasTex(n, (c, s) => {
    const w = s / colors.length;
    colors.forEach((col, i) => ((c.fillStyle = col), c.fillRect(i * w, 0, w + 1, s)));
  });
}
function iceTex() {
  const r = rng('ice');
  return canvasTex(256, (c, n) => {
    const g = c.createLinearGradient(0, 0, n, n);
    g.addColorStop(0, '#d9f1ff');
    g.addColorStop(0.5, '#bfe4fb');
    g.addColorStop(1, '#d4eeff');
    c.fillStyle = g;
    c.fillRect(0, 0, n, n);
    c.strokeStyle = 'rgba(255,255,255,0.75)';
    c.lineWidth = 1.2;
    for (let k = 0; k < 14; k++) {
      let x = r() * n;
      let y = r() * n;
      c.beginPath();
      c.moveTo(x, y);
      for (let j = 0; j < 5; j++) c.lineTo((x += (r() - 0.5) * 60), (y += (r() - 0.5) * 60));
      c.stroke();
    }
  });
}
function waterTex() {
  const r = rng('water');
  return canvasTex(128, (c, n) => {
    c.fillStyle = '#2f79b4';
    c.fillRect(0, 0, n, n);
    c.strokeStyle = 'rgba(190,230,255,0.45)';
    c.lineWidth = 2;
    for (let k = 0; k < 18; k++) {
      const x = r() * n;
      const y = r() * n;
      c.beginPath();
      c.moveTo(x, y);
      c.quadraticCurveTo(x + 10, y - 3, x + 20, y);
      c.stroke();
    }
  });
}
function laneTex() {
  return canvasTex(64, (c, n) => {
    // packed, slightly blue tyre tracks, fading out on both sides (the plough's lane)
    const g = c.createLinearGradient(0, 0, n, 0);
    g.addColorStop(0, 'rgba(226,238,252,0)');
    g.addColorStop(0.15, 'rgba(226,238,252,1)');
    g.addColorStop(0.85, 'rgba(226,238,252,1)');
    g.addColorStop(1, 'rgba(226,238,252,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, n, n);
    c.fillStyle = 'rgba(130,165,210,0.5)';
    for (const x of [16, 22, 42, 48]) c.fillRect(x, 0, 2.5, n);
  });
}
const SALT_TILE = 150; // world units of the salt's picture along the lane (it repeats, locked to the ground)
function saltTex() {
  // the salt spread on the snow: grains sown across the lane, piled up in a ragged line along both
  // edges, and the damp spots where they melt the snow; transparent around (seamless along u)
  return canvasTex(128, (c, n) => {
    const w = n * 4; // drawn on a 512 x 128 canvas
    c.canvas.width = w;
    c.clearRect(0, 0, w, n);
    const r = rng('salt-grains');
    const edge = (u, side) => n * (side < 0 ? 0.1 : 0.9) + side * (Math.sin(u * 0.05) * 2 + Math.sin(u * 0.13 + side) * 1.5);
    const wrap = (x, draw) => [x - w, x, x + w].forEach((xx) => xx > -30 && xx < w + 30 && draw(xx));
    // the wet sheet: the snow melting under the salt, between the two lines
    c.fillStyle = 'rgba(150,182,228,0.38)';
    c.beginPath();
    for (let u = -4; u <= w + 4; u += 4) c.lineTo(u, edge(u, -1));
    for (let u = w + 4; u >= -4; u -= 4) c.lineTo(u, edge(u, 1));
    c.fill();
    // damp spots, darker
    for (let k = 0; k < 60; k++) {
      const x = r() * w;
      const y = n * (0.22 + 0.56 * r());
      const rad = 6 + r() * 12;
      wrap(x, (xx) => {
        const g = c.createRadialGradient(xx, y, 0, xx, y, rad);
        g.addColorStop(0, 'rgba(105,140,195,0.3)');
        g.addColorStop(1, 'rgba(105,140,195,0)');
        c.fillStyle = g;
        c.fillRect(xx - rad, y - rad, rad * 2, rad * 2);
      });
    }
    const grain = (x, y, s) =>
      wrap(x, (xx) => {
        const a = r() * Math.PI;
        const pts = [0, 1, 2, 3].map((j) => {
          const t = a + (j * Math.PI) / 2;
          const d = s * (0.7 + 0.5 * r());
          return [xx + Math.cos(t) * d, y + Math.sin(t) * d * 0.8];
        });
        const poly = (dx, dy) => {
          c.beginPath();
          pts.forEach(([px, py], j) => (j ? c.lineTo(px + dx, py + dy) : c.moveTo(px + dx, py + dy)));
          c.closePath();
          c.fill();
        };
        c.fillStyle = 'rgba(55,80,125,0.6)'; // its shadow, to read on the snow
        poly(1, 1.6);
        c.fillStyle = r() < 0.25 ? '#e9eef6' : '#ffffff';
        poly(0, 0);
      });
    // sown grains across the lane, sparse
    for (let k = 0; k < 110; k++) grain(r() * w, n * (0.18 + 0.64 * r()), 2.4 + r() * 2);
    // the line of salt on each edge: a wet seam, then dense grains on it, a few big crystals
    c.strokeStyle = 'rgba(85,120,180,0.5)';
    c.lineWidth = 3;
    for (const side of [-1, 1]) {
      c.beginPath();
      for (let u = -4; u <= w + 4; u += 4) c.lineTo(u, edge(u, side) + side);
      c.stroke();
    }
    for (const side of [-1, 1]) {
      for (let k = 0; k < 300; k++) {
        const u = r() * w;
        const off = (r() + r() + r() - 1.5) * 3.5; // bunched on the line
        grain(u, edge(u, side) + off, r() < 0.1 ? 5 + r() * 2.5 : 2.4 + r() * 2);
      }
    }
  });
}
function sledTex() {
  // retour 28: no packed strip of another colour, the snow of the field shows through; only the grooves
  // left by sleds that went down before, long gentle curves (one picture for the whole run, faded at both
  // ends: seamless)
  return canvasTex(256, (c, n) => {
    const H = n * 4; // drawn on a 256 x 1024 canvas
    c.canvas.height = H;
    c.clearRect(0, 0, n, H);
    let sd = 11;
    const rnd = () => ((sd = (sd * 16807) % 2147483647) - 1) / 2147483646;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (let k = 0; k < 6; k++) {
      const x0 = n * (0.18 + 0.64 * rnd());
      const amp = n * (0.03 + 0.07 * rnd());
      const f = ((0.5 + 0.9 * rnd()) * Math.PI) / H;
      const ph = rnd() * 6.3;
      const from = H * 0.2 * rnd();
      const to = H * (0.8 + 0.2 * rnd());
      const a = 0.3 + 0.3 * rnd();
      for (const side of [-1, 1]) {
        for (const [dx, col, w] of [
          [0, `rgba(118,152,204,${a})`, 2.4],
          [1.5, `rgba(255,255,255,${a + 0.2})`, 1.2],
        ]) {
          c.strokeStyle = col;
          c.lineWidth = w;
          c.beginPath();
          for (let y = from; y <= to; y += 6) {
            const x = x0 + amp * Math.sin(y * f + ph) + side * 5.5 + dx;
            if (y === from) c.moveTo(x, y);
            else c.lineTo(x, y);
          }
          c.stroke();
        }
      }
    }
    // fade out at both ends of the run
    const g = c.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.1, 'rgba(0,0,0,1)');
    g.addColorStop(0.9, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.globalCompositeOperation = 'destination-in';
    c.fillStyle = g;
    c.fillRect(0, 0, n, H);
    c.globalCompositeOperation = 'source-over';
  });
}
/** A wooden sled with red runners (about 20 × 30), its front toward -z (up the screen). */
function sledModel(kit) {
  const g = new THREE.Group();
  kit.sledRed ||= new THREE.MeshStandardMaterial({ color: '#c1121f', roughness: 0.5 });
  kit.sledWood ||= new THREE.MeshStandardMaterial({ color: '#b07a45', roughness: 0.7 });
  kit.sledSlat ||= new THREE.MeshStandardMaterial({ color: '#8a5a2b', roughness: 0.75 });
  const box = kit.geo.box;
  const put = (mat, x, y, z, sx, sy, sz, rx = 0) => {
    const m = new THREE.Mesh(box, mat);
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    m.rotation.x = rx;
    m.castShadow = true;
    g.add(m);
    return m;
  };
  for (const x of [-7, 7]) {
    put(kit.sledRed, x, 1, 1, 1.6, 2, 28);
    put(kit.sledRed, x, 3.4, -13.6, 1.6, 2, 6, -0.9); // curled up front
    put(kit.sledRed, x, 2.6, -4, 1.2, 2.4, 1.2);
    put(kit.sledRed, x, 2.6, 8, 1.2, 2.4, 1.2);
  }
  put(kit.sledWood, 0, 4.2, 1, 17, 1.4, 24);
  for (const z of [-7, 0, 7]) put(kit.sledSlat, 0, 5.05, z, 17.4, 0.5, 2.2);
  return g;
}
function softEdge(kit, len, y, side) {
  if (!kit.edgeMat) {
    const t = texCopy(kit.shoulderTex);
    t.repeat.set(len / 256, 1);
    kit.edgeMat = new THREE.MeshStandardMaterial({
      map: t,
      transparent: true,
      depthWrite: false,
      roughness: 0.8,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
  }
  const m = new THREE.Mesh(kit.geo.plane, kit.edgeMat);
  m.scale.set(len, 1, 24);
  m.rotation.y = side < 0 ? 0 : Math.PI;
  m.position.set(W / 2, 0.45, y - side * 5);
  return m;
}
function pineMesh(kit, r) {
  const g = new THREE.Group();
  const trunk = new THREE.Mesh(kit.geo.cyl, kit.wood);
  trunk.scale.set(r * 0.22, r * 0.9, r * 0.22);
  trunk.position.y = r * 0.45;
  g.add(trunk);
  [
    [1.25, 1.3, 1.1],
    [1.0, 1.1, 2.0],
    [0.7, 1.0, 2.8],
  ].forEach(([sw, sh, y], i) => {
    const c = new THREE.Mesh(kit.geo.cone7, i % 2 ? kit.pineB : kit.pineA);
    c.scale.set(r * sw, r * sh, r * sw);
    c.position.y = r * y;
    c.castShadow = true;
    c.receiveShadow = true;
    g.add(c);
  });
  const cap = new THREE.Mesh(kit.geo.cone7, kit.snowSmooth);
  cap.scale.set(r * 0.55, r * 0.55, r * 0.55);
  cap.position.y = r * 3.35;
  g.add(cap);
  return { g, cap };
}
const HOUSE_COLORS = ['#f3e3c3', '#f2c6c2', '#c9dcf0', '#f6e08a'];
const ROOF_COLORS = ['#b23a48', '#3d5a80', '#6a4c93', '#7f5539'];
const buildZone = (kit, z) => G2.drain(buildZoneSteps(kit, z));
/** The giant snowman of a roundabout's statue (w: its width), facing the camera. */
function statueMan(kit, w) {
  const v = buildSnowman(kit, 'o:chapeau.classique.carotte.branches.charbon.neige'); // the top hat of the family giant
  v.body.scale.setScalar(w * 0.25);
  v.body.rotation.y = Math.PI;
  v.root.traverse((o) => o.isMesh && (o.castShadow = o.receiveShadow = true));
  return v.root;
}
const M4 = (x, y, z, sx, sy, sz) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz));
/** A soft snow drift (world coordinates): flat across |x - cx| < a, then rounded over rx; along z over
 *  rzA toward -z and rzB toward +z; height h·(1 - r²)², tangent to the ground at its rim (no visible
 *  edge), its base at y0. */
function driftGeo(cx, cz, a, rx, rzA, rzB, h, y0, nx = 10, nz = 8) {
  const geo = new THREE.PlaneGeometry(2 * (a + rx), rzA + rzB, nx, nz).rotateX(-Math.PI / 2).translate(0, 0, (rzB - rzA) / 2);
  const P = geo.attributes.position;
  for (let i = 0; i < P.count; i++) {
    const x = P.getX(i);
    const z = P.getZ(i);
    const dx = Math.max(0, Math.abs(x) - a) / rx;
    const dz = z / (z < 0 ? rzA : rzB);
    const r2 = Math.min(1, dx * dx + dz * dz);
    P.setXYZ(i, cx + x, r2 >= 1 ? y0 - 0.3 : y0 + h * (1 - r2) * (1 - r2), cz + z);
  }
  geo.computeVertexNormals();
  return geo;
}
/** Retour 185: the snow of a bridge deck, plus a drift at both ends (it covers the end of the planks and
 *  ramps down gently onto the bank), snow piled at the foot of each rail end and a low bank along the
 *  first metres of the rails, inside. One merged mesh in the snow material: no extra draw call. `top`:
 *  height of the deck's snow; `deck`: [geometry, matrix] of that snow layer. Render only. */
function* bridgeSnowSteps(kit, b, bz, bd, top, deck) {
  const id = new THREE.Matrix4();
  const parts = [deck];
  const half = (bd + 22) / 2; // the deck's half length (its ends)
  for (const s of [-1, 1]) {
    yield;
    const e = bz + s * half;
    // the drift: a lip just above the deck snow over the end of the planks, a long gentle slope onto the bank
    const [rIn, rOut] = [12, 28]; // inward over the planks, outward down onto the bank
    parts.push([driftGeo(b.x, e, b.w / 2 - 10, 20, s < 0 ? rOut : rIn, s < 0 ? rIn : rOut, top + 0.7, 0, 14, 14), id]);
    for (const sx of [-1, 1]) {
      const rx = b.x + (sx * b.w) / 2;
      // piled against the end of the rail (its post)
      parts.push([driftGeo(rx + sx, e, 0, 7, 9, 12, top + 2.2, 0, 8, 8), id]);
      // blown along the inner foot of the rail, fading toward the middle of the span
      parts.push([driftGeo(rx - sx * 2.5, e - s * 12, 0, 3.5, 18, 18, 1.6, top - 0.5, 4, 10), id]);
    }
  }
  yield;
  const m = new THREE.Mesh(yield* G2.mergeGeosSteps(parts), kit.snowSmooth);
  m.userData.ownGeo = true;
  m.receiveShadow = true;
  for (const [g] of parts.slice(1)) g.dispose();
  return m;
}
/** A map piece, in small steps (a generator: see the build jobs, Renderer3D.#job). */
function* buildZoneSteps(kit, z) {
  // rules ≥ 23: a road crossing (carrefour3d.js); the statue of a roundabout is a big snowman
  if (z.kind === 'carrefour') return yield* buildCarrefourSteps(kit, z, (w) => statueMan(kit, w));
  const g = kit.geo;
  const root = new THREE.Group();
  const v = { root };
  const h = z.y1 - z.y0;
  const cy = (z.y0 + z.y1) / 2;
  const LEN = 2200;
  if (z.kind === 'lake' && gfx('water')) {
    G2.buildLake2(kit, z, root);
  } else if (z.kind === 'river' && gfx('water')) {
    v.water = yield* G2.buildRiver2Steps(kit, z, root, v, gfxTime);
    for (const b of z.bridges) {
      yield;
      const [bz, bd, bs] = G2.bridgeSpan(z, b);
      const bg = G2.bridgeGroup(b, bz, bs);
      root.add(bg);
      G2.bridgeShade(kit, root, b, bz, bd);
      const deck = new THREE.Mesh(g.box, kit.wood);
      deck.scale.set(b.w, 3, bd + 22);
      deck.position.set(b.x, 1.5, bz);
      deck.castShadow = deck.receiveShadow = true;
      yield 'pont';
      const top = slab(b.w - 6, bd + 18, 1.6, 3, 0.8);
      yield 'pont';
      const snow = yield* bridgeSnowSteps(kit, b, bz, bd, 4.2, [top, new THREE.Matrix4().makeTranslation(b.x, 2.6, bz)]);
      bg.add(deck, snow);
      for (const sx of [-1, 1]) {
        const rail = new THREE.Mesh(g.box, kit.wood);
        rail.scale.set(2.4, 10, bd + 22);
        rail.position.set(b.x + (sx * b.w) / 2, 7, bz);
        rail.castShadow = true;
        const cap = new THREE.Mesh(g.box, kit.snowSmooth);
        cap.scale.set(3.4, 1.4, bd + 20);
        cap.position.set(b.x + (sx * b.w) / 2, 12.6, bz);
        bg.add(rail, cap);
      }
    }
  } else if (z.kind === 'sled' && gfx('sled')) {
    G2.buildSled2(kit, z, root, v);
  } else if (z.kind === 'village' && gfx('house')) {
    yield* G2.buildVillage2Steps(kit, z, root, v);
  } else if (z.kind === 'train' && gfx('rail')) {
    yield* G2.buildRail2Steps(kit, z, v, root);
  } else if (z.kind === 'workshop') {
    yield* B.buildWorkshopSteps(kit, z, root, v, gfxTime);
  } else if (z.kind === 'lava') {
    yield* B.buildLavaSteps(kit, z, root, v, gfxTime);
  } else if (z.kind === 'lake') {
    kit.iceMat ||= new THREE.MeshStandardMaterial({ map: iceTex(), roughness: 0.08, metalness: 0.15 });
    const ice = new THREE.Mesh(g.plane, kit.iceMat.clone());
    ice.material.map = texCopy(kit.iceMat.map);
    ice.material.map.repeat.set(LEN / 300, h / 300);
    ice.scale.set(LEN, 1, h);
    ice.position.set(W / 2, 0.3, cy);
    ice.receiveShadow = true;
    root.add(ice, softEdge(kit, LEN, z.y0, -1), softEdge(kit, LEN, z.y1, 1));
  } else if (z.kind === 'sled') {
    // the same snow as everywhere, with the grooves of sleds that went down before (one shared material)
    kit.sledMat ||= new THREE.MeshStandardMaterial({
      map: sledTex(),
      roughness: 0.8,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const track = new THREE.Mesh(g.plane, kit.sledMat);
    track.scale.set(W - 30, 1, h);
    track.position.set(W / 2, 0.3, cy);
    track.receiveShadow = true;
    root.add(track);
    G2.sledWalls(kit, z, root);
    v.gates = [];
    (z.gates || []).forEach((gt, k) => {
      const flagMat = new THREE.MeshStandardMaterial({
        color: k % 2 ? '#2f6fdf' : '#e63946',
        emissive: k % 2 ? 0x2f6fdf : 0xe63946,
        emissiveIntensity: 0.35,
        side: THREE.DoubleSide,
        roughness: 0.6,
      });
      for (const sx of [-1, 1]) {
        const post = new THREE.Mesh(g.cyl, kit.snowTrim);
        post.scale.set(2.2, 40, 2.2);

        post.position.set(gt.x + (sx * gt.gap) / 2, 20, gt.y);
        post.castShadow = true;
        const flag = new THREE.Mesh(new THREE.PlaneGeometry(20, 14), flagMat);
        flag.position.set(gt.x + (sx * gt.gap) / 2 + sx * 10, 32, gt.y);
        flag.castShadow = true;
        root.add(post, flag);
      }
      v.gates.push({ id: gt.id, flagMat });
    });
  } else if (z.kind === 'river') {
    kit.waterMat ||= new THREE.MeshStandardMaterial({ map: waterTex(), roughness: 0.15, metalness: 0.25 });
    const water = new THREE.Mesh(g.plane, kit.waterMat.clone());
    water.material.map = texCopy(kit.waterMat.map);
    water.material.map.repeat.set(LEN / 128, 1);
    yield;
    if (z.shape) {
      // rules ≥ 22: a winding ribbon, snowy banks along it, maybe an island
      water.geometry = yield* G2.riverStripSteps(z, W / 2 - LEN / 2, W / 2 + LEN / 2, G2.RIVER_WATER);
      water.material.map.repeat.set(LEN / 128, 1);
      water.position.y = 0.12;
      root.add(water);
      yield* G2.riverBanksSteps(kit, z, root, LEN, (r) => pineMesh(kit, r));
    } else {
      water.scale.set(LEN, 1, h);
      water.position.set(W / 2, 0.32, cy);
      root.add(water, softEdge(kit, LEN, z.y0, -1), softEdge(kit, LEN, z.y1, 1));
    }
    v.water = water;
    for (const b of z.bridges) {
      yield;
      const [bz, bd, bs] = G2.bridgeSpan(z, b);
      const bg = G2.bridgeGroup(b, bz, bs);
      root.add(bg);
      G2.bridgeShade(kit, root, b, bz, bd);
      const deck = new THREE.Mesh(g.box, kit.wood);
      deck.scale.set(b.w, 3, bd + 22);
      deck.position.set(b.x, 1.5, bz);
      deck.castShadow = deck.receiveShadow = true;
      const snow = yield* bridgeSnowSteps(kit, b, bz, bd, 3.6, [g.box, M4(b.x, 3.2, bz, b.w - 8, 0.8, bd + 18)]);
      bg.add(deck, snow);
      for (const sx of [-1, 1]) {
        const rail = new THREE.Mesh(g.box, kit.wood);
        rail.scale.set(2.4, 10, bd + 22);
        rail.position.set(b.x + (sx * b.w) / 2, 7, bz);
        rail.castShadow = true;
        bg.add(rail);
      }
    }
  } else if (z.kind === 'forest') {
    v.trees = [];
    for (const t of z.solids) {
      if (v.trees.length % 8 === 7) yield;
      const { g: tree, cap } = gfx('tree') ? G2.pineMesh2(kit, t.r * 1.55, gfxTime) : pineMesh(kit, t.r * 1.55); // the canopy overhangs the solid trunk area
      tree.position.set(t.x, 0, t.y);
      root.add(tree);
      v.trees.push({ id: t.id, cap, g: tree, x: t.x, y: t.y, r: t.r * 1.55, st: 0 }); // st: green, burning, burnt (wildfire.js)
    }
  } else if (z.kind === 'village') {
    kit.windowMat ||= new THREE.MeshStandardMaterial({ color: 0xffe9a8, emissive: 0xffb84a, emissiveIntensity: 1.1 });
    kit.doorMat ||= new THREE.MeshStandardMaterial({ color: 0x6b3f22, roughness: 0.8 });
    kit.prism ||= new THREE.CylinderGeometry(1, 1, 1, 3).rotateZ(Math.PI / 2);
    for (const o of z.solids) {
      if (o.kind !== 'house') continue;
      const wall = new THREE.Mesh(g.box, std(HOUSE_COLORS[o.color % 4], { roughness: 0.85 }));
      wall.scale.set(o.w, 30, o.h);
      wall.position.set(o.x, 15, o.y);
      wall.castShadow = wall.receiveShadow = true;
      const roof = new THREE.Mesh(kit.prism, std(ROOF_COLORS[o.color % 4], { roughness: 0.7 }));
      roof.scale.set(o.w + 8, o.h * 0.62, o.h * 0.62);
      roof.rotation.x = -Math.PI / 2;
      roof.rotation.z = 0;
      roof.position.set(o.x, 38, o.y);
      roof.castShadow = true;
      const snow = new THREE.Mesh(kit.prism, kit.snowSmooth);
      // the top of the roof under snow, the coloured eaves below
      snow.scale.set(o.w + 9, o.h * 0.53, o.h * 0.53);
      snow.rotation.x = -Math.PI / 2;
      snow.position.set(o.x, 38 + o.h * 0.19, o.y);
      const door = new THREE.Mesh(g.box, kit.doorMat);
      door.scale.set(9, 16, 1);
      door.position.set(o.x - o.w * 0.2, 8, o.y + (o.row ? -1 : 1) * (o.h / 2 + 0.3));
      root.add(wall, roof, snow, door);
      for (const wx of [0.12, 0.32]) {
        const win = new THREE.Mesh(g.box, kit.windowMat);
        win.scale.set(8, 8, 1);
        win.position.set(o.x + o.w * wx, 17, o.y + (o.row ? -1 : 1) * (o.h / 2 + 0.3));
        root.add(win);
      }
    }
    for (const c of z.chimneys || []) {
      const ch = new THREE.Mesh(g.box, kit.gunmetal);
      ch.scale.set(7, 16, 7);
      ch.position.set(c.x, 48, c.y + 2);
      ch.castShadow = true;
      const glow = new THREE.Mesh(
        g.plane,
        new THREE.MeshBasicMaterial({ map: kit.glowTex, color: '#ff8a2a', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      glow.scale.set(22, 1, 22);
      glow.position.set(c.x, 56.5, c.y + 2);
      root.add(ch, glow);
    }
    kit.awning ||= new THREE.MeshStandardMaterial({ map: stripeTex(['#e63946', '#ffffff', '#e63946', '#ffffff', '#e63946', '#ffffff']), roughness: 0.7 });
    for (const m of z.market || []) {
      const table = new THREE.Mesh(g.box, kit.wood);
      table.scale.set(30, 10, 14);
      table.position.set(m.x, 5, m.y);
      table.castShadow = true;
      const top = new THREE.Mesh(g.box, kit.awning);
      top.scale.set(34, 2, 18);
      top.position.set(m.x, 24, m.y);
      top.rotation.x = -0.25;
      top.castShadow = true;
      for (const sx of [-1, 1]) {
        const pole = new THREE.Mesh(g.cyl, kit.wood);
        pole.scale.set(1, 22, 1);
        pole.position.set(m.x + sx * 15, 11, m.y + 6);
        root.add(pole);
      }
      root.add(table, top);
    }
  } else if (z.kind === 'train') {
    // ballast, two rails and sleepers, crossing signs with red lamps, the train itself
    kit.ballast ||= new THREE.MeshStandardMaterial({ color: 0x8b8f98, roughness: 1 });
    kit.rail ||= new THREE.MeshStandardMaterial({ color: 0xa9b3c2, roughness: 0.3, metalness: 0.8 });
    const bed = new THREE.Mesh(g.plane, kit.ballast);
    bed.scale.set(LEN, 1, h);
    bed.position.set(W / 2, 0.25, cy);
    bed.receiveShadow = true;
    root.add(bed, softEdge(kit, LEN, z.y0, -1), softEdge(kit, LEN, z.y1, 1));
    const sleepers = new InstancedMesh(g.box, kit.wood, 110);
    const m4 = new THREE.Matrix4();
    for (let k = 0; k < 110; k++)
      sleepers.setMatrixAt(k, m4.compose(new THREE.Vector3(-900 + k * 20, 0.8, cy), new THREE.Quaternion(), new THREE.Vector3(7, 1.2, h - 8)));
    sleepers.receiveShadow = true;
    root.add(sleepers);
    for (const dz of [-9, 9]) {
      const rail = new THREE.Mesh(g.box, kit.rail);
      rail.scale.set(LEN, 2, 2);
      rail.position.set(W / 2, 2.2, cy + dz);
      root.add(rail);
    }
    v.lamps = [0, 1]
      .map(() => new THREE.MeshStandardMaterial({ color: 0x5a0000, emissive: 0xff1a1a, emissiveIntensity: 0.1 }))
      .map((mat) => ({ material: mat }));
    for (const sx of [-16, W + 16]) {
      const post = new THREE.Mesh(g.cyl, kit.snowTrim);
      post.scale.set(2, 44, 2);
      post.position.set(sx, 22, z.y1 + 10);
      post.castShadow = true;
      const cross = stripeTex(['#e63946', '#ffffff', '#e63946', '#ffffff']);
      for (const a of [0.6, -0.6]) {
        const bar = new THREE.Mesh(g.box, new THREE.MeshStandardMaterial({ map: cross, roughness: 0.5 }));
        bar.scale.set(26, 4, 1.5);
        bar.position.set(sx, 40, z.y1 + 10);
        bar.rotation.z = a;
        root.add(bar);
      }
      v.lamps.forEach((l, k) => {
        const lamp = new THREE.Mesh(g.sphereLo, l.material);
        lamp.scale.setScalar(3.2);
        lamp.position.set(sx + (k ? 5 : -5), 30, z.y1 + 11.5);
        root.add(lamp);
      });
      root.add(post);
    }
    // the train: a red locomotive and green / blue wagons (length TRAIN_LEN, along +x from x0)
    const train = new THREE.Group();
    const dir = z.train.dir;
    const L = 720;
    const cars = 8;
    const cw = L / cars;
    for (let k = 0; k < cars; k++) {
      const loco = dir > 0 ? k === cars - 1 : k === 0;
      const body = new THREE.Mesh(g.box, std(loco ? '#c1121f' : ['#2a9d8f', '#3d5a80', '#e9c46a'][k % 3], { roughness: 0.45, metalness: 0.2 }));
      body.scale.set(cw - 6, loco ? 30 : 34, h - 6);
      body.position.set(k * cw + cw / 2, loco ? 19 : 21, 0);
      body.castShadow = true;
      const roof = new THREE.Mesh(g.box, kit.snowSmooth);
      roof.scale.set(cw - 8, 2, h - 8);
      roof.position.set(k * cw + cw / 2, (loco ? 34 : 38) + 1, 0);
      train.add(body, roof);
      if (loco) {
        const cab = new THREE.Mesh(g.box, std('#1d3557', { roughness: 0.4 }));
        cab.scale.set(cw * 0.35, 16, h - 10);
        cab.position.set(k * cw + cw / 2 - dir * cw * 0.25, 42, 0);
        const lamp = new THREE.Mesh(g.sphereLo, kit.headlight);
        lamp.scale.setScalar(3.5);
        lamp.position.set(k * cw + cw / 2 + dir * (cw / 2 - 2), 14, 0);
        train.add(cab, lamp);
      }
    }
    train.position.set(0, 0, cy);
    train.visible = false;
    root.add(train);
    v.train = train;
  }
  return v;
}

// ── hazards: snowplough, salt spreader, neighbour's dog, sun patches ──
const LANE_EXT = 900; // drawing: the plough / salt truck drives this far beyond the lane's ends (out of sight)
const RIDGE_EXT = 760; // rules ≥ 24: the ridges beside a plough lane go this far beyond the field
// rules ≥ 24: a pile of the plough, its lumps: [dx, dy, dz, sx, sy, sz, layer] (layer 2 on top of layer 1)
const STACK_LUMPS = [
  [0, 0, 0, 15, 10, 12, 1],
  [11, 0, 3, 9, 6.5, 8, 1],
  [-10, 0, -4, 6, 4.5, 5, 1],
  [-3, 7, 1, 11, 8, 9, 2],
  [7, 5, -3, 7, 5.5, 6, 2],
  [-12, 2, 5, 7, 5, 6, 2],
];
/** The salt's sheet over [xa, xb] of its lane: short fade at the front (behind the truck), longer at
 *  the tail where the old salt is gone; u in world units, so the grains don't slide as it stretches. */
function saltStripMesh(strip, [xa, xb], dir) {
  const len = Math.max(1, xb - xa);
  const fa = Math.min(len / 2, dir > 0 ? 24 : 8);
  const fb = Math.min(len / 2, dir > 0 ? 8 : 24);
  const xs = [xa, xa + fa, xb - fb, xb];
  const hw = strip.userData.hw;
  const pos = strip.geometry.attributes.position;
  const uv = strip.geometry.attributes.uv;
  xs.forEach((x, c) => {
    for (const row of [0, 1]) {
      pos.setXYZ(c * 2 + row, x, 0, row ? hw : -hw);
      uv.setXY(c * 2 + row, x / SALT_TILE, row);
    }
  });
  pos.needsUpdate = uv.needsUpdate = true;
}
function buildHazard(kit, h, opt = {}) {
  const g = kit.geo;
  const plowLo = Boolean(opt.plowLo);
  const ridgeGeo = plowLo ? g.sphereTiny : g.sphere;
  const waveGeo = plowLo ? g.sphereLo : g.sphere;
  const root = new THREE.Group();
  const v = { root };
  if (h.kind === 'plow' || h.kind === 'salt') {
    const plow = h.kind === 'plow';
    const vehicle = new THREE.Group();
    vehicle.position.set(0, 0, h.y);
    const d = h.dir;
    const body = new THREE.Mesh(g.box, std(plow ? '#f77f00' : '#2f6fdf', { roughness: 0.45, metalness: 0.2 }));
    body.scale.set(plow ? 54 : 44, 20, h.h - 6);
    body.position.set(-d * (plow ? 30 : 26), 14, 0);
    const cab = new THREE.Mesh(g.box, std(plow ? '#ffb703' : '#e9ecf2', { roughness: 0.4 }));
    cab.scale.set(20, 16, h.h - 10);
    cab.position.set(-d * 12, 30, 0);
    const glass = new THREE.Mesh(g.box, kit.glass);
    glass.scale.set(2, 8, h.h - 14);
    glass.position.set(-d * 1.5, 32, 0);
    const beacon = new THREE.Mesh(g.sphereLo, new THREE.MeshStandardMaterial({ color: 0xff8c00, emissive: 0xff7a00, emissiveIntensity: 2 }));
    beacon.scale.setScalar(3.4);
    beacon.position.set(-d * 12, 40, 0);
    for (const m of [body, cab]) m.castShadow = true;
    vehicle.add(body, cab, glass, beacon);
    for (const wx of [-48, -14]) {
      for (const wz of [-1, 1]) {
        const wheel = new THREE.Mesh(g.cyl, kit.rubber);
        wheel.rotation.x = Math.PI / 2;
        wheel.scale.set(7, 5, 7);
        wheel.position.set(d * wx, 7, (wz * (h.h - 6)) / 2);
        vehicle.add(wheel);
      }
    }
    if (plow) {
      // the yellow blade and the wave of snow it pushes
      const blade = new THREE.Mesh(g.box, std('#ffd60a', { roughness: 0.4, metalness: 0.3 }));
      blade.scale.set(5, 16, h.h + 10);
      blade.position.set(d * 4, 9, 0);
      blade.rotation.z = d * 0.3;
      blade.castShadow = true;
      const wave = new THREE.Mesh(waveGeo, kit.snowSmooth);
      wave.scale.set(34, 18, h.h * 0.8);
      wave.position.set(d * 28, 1, 0);
      wave.castShadow = wave.receiveShadow = true;
      const wave2 = new THREE.Mesh(waveGeo, kit.snowSmooth);
      wave2.scale.set(18, 12, h.h * 0.55);
      wave2.position.set(d * 50, 0, 0);
      wave2.castShadow = wave2.receiveShadow = true;
      vehicle.add(blade, wave, wave2);
      // rules ≥ 22: the piles of snow it leaves beside its lane (placed by plowPiles)
      // the ridge it pushes aside: lumps of mixed sizes, shown from where it came in to its blade
      const LUMPS = 52;
      v.ridge = new InstancedMesh(ridgeGeo, kit.snowSmooth, LUMPS);
      v.ridge.castShadow = v.ridge.receiveShadow = true;
      v.ridge.frustumCulled = false;
      v.ridge.visible = false;
      v.ridgeLumps = Array.from({ length: LUMPS }, (_, i) => {
        const big = (i * 7) % 5 === 0;
        return {
          x: -200 + ((i + 0.5) * (W + 400)) / LUMPS + ((i * 13) % 7) - 3,
          sx: big ? 10 + ((i * 3) % 4) : 6 + ((i * 5) % 4),
          sy: big ? 6 : 3 + ((i * 3) % 3) * 0.8,
          sz: big ? 8 : 5 + ((i * 7) % 3),
          dz: ((i * 11) % 7) - 3,
        };
      });
      v.ridgeKey = '';
      root.add(v.ridge);
      // rules ≥ 24 (retour 29): a ridge on each side that stays, from beyond the screen's edges; the piles
      // stay too, two layers at most, in one draw call
      const SL = 120;
      v.ridge2 = new InstancedMesh(ridgeGeo, kit.snowSmooth, SL * 2);
      v.ridge2.castShadow = v.ridge2.receiveShadow = true;
      v.ridge2.frustumCulled = false;
      v.ridge2.visible = false;
      v.ridge2Lumps = Array.from({ length: SL }, (_, i) => {
        const big = (i * 7) % 5 === 0;
        return {
          x: -RIDGE_EXT + ((i + 0.5) * (W + 2 * RIDGE_EXT)) / SL + ((i * 13) % 7) - 3,
          sx: big ? 10 + ((i * 3) % 4) : 6 + ((i * 5) % 4),
          sy: big ? 6 : 3 + ((i * 3) % 3) * 0.8,
          sz: big ? 8 : 5 + ((i * 7) % 3),
          dz: ((i * 11) % 7) - 3,
        };
      });
      v.ridge2Key = '';
      root.add(v.ridge2);
      v.stacks = new InstancedMesh(ridgeGeo, kit.snowSmooth, 6 * STACK_LUMPS.length);
      v.stacks.castShadow = v.stacks.receiveShadow = true;
      v.stacks.frustumCulled = false;
      v.stacks.visible = false;
      v.stacksKey = '';
      root.add(v.stacks);
      v.piles = Array.from({ length: 4 }, (_, j) => {
        const pile = new THREE.Group();
        const big = new THREE.Mesh(waveGeo, kit.snowSmooth);
        big.scale.set(15, 10, 12);
        const small = new THREE.Mesh(waveGeo, kit.snowSmooth);
        small.scale.set(9, 6.5, 8);
        small.position.set(j % 2 ? 11 : -11, 0, 3);
        const tiny = new THREE.Mesh(waveGeo, kit.snowSmooth);
        tiny.scale.set(6, 4.5, 5);
        tiny.position.set(j % 2 ? -10 : 10, 0, -4);
        for (const m of [big, small, tiny]) ((m.castShadow = m.receiveShadow = true), pile.add(m));
        pile.visible = false;
        root.add(pile);
        return pile;
      });
    } else {
      // salt hopper and spinner at the back
      const hopper = new THREE.Mesh(g.box, std('#ffd60a', { roughness: 0.5 }));
      hopper.scale.set(26, 12, h.h - 10);
      hopper.position.set(-d * 34, 30, 0);
      vehicle.add(hopper);
      // the salt it leaves: a flat sheet of grains on the ground, stretched with the salty part of the
      // lane (saltStripMesh); its picture stays put on the ground, the ends fade (vertex alpha)
      kit.saltMat ||= new THREE.MeshStandardMaterial({ map: saltTex(), roughness: 0.6, transparent: true, depthWrite: false, vertexColors: true });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(8 * 3), 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(8 * 2), 2));
      const up = new Float32Array(8 * 3).map((_, i) => (i % 3 === 1 ? 1 : 0));
      const rgba = new Float32Array(8 * 4).map((_, i) => (i % 4 < 3 || (i >> 3) % 3 ? 1 : 0)); // 4 columns of 2: the end ones clear
      geo.setAttribute('normal', new THREE.BufferAttribute(up, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(rgba, 4));
      geo.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4, 4, 3, 5, 4, 5, 6, 6, 5, 7]);
      const strip = new THREE.Mesh(geo, kit.saltMat);
      strip.position.set(0, 0.6, h.y);
      strip.frustumCulled = false;
      strip.visible = false;
      strip.userData.hw = h.h / 2 + 4; // a little wider than the lane: the lines of salt sit on its edges
      root.add(strip);
      v.strip = strip;
      v.dispose = () => geo.dispose();
    }
    vehicle.visible = false;
    root.add(vehicle);
    // the lane: packed tyre tracks across the field, and a warning sign on each side
    kit.laneMat ||= new THREE.MeshStandardMaterial({ map: laneTex(), roughness: 0.5, transparent: true, depthWrite: false, opacity: 0.8 });
    const lane = new THREE.Mesh(g.plane, kit.laneMat);
    lane.scale.set(h.h, 1, 2400);
    lane.rotation.y = Math.PI / 2;
    lane.position.set(W / 2, 0.4, h.y);
    root.add(lane);
    for (const sx of [-14, W + 14]) {
      const post = new THREE.Mesh(g.cyl, kit.snowTrim);
      post.scale.set(1.8, 34, 1.8);
      post.position.set(sx, 17, h.y - h.h / 2 - 12);
      const sign = new THREE.Mesh(g.box, std(plow ? '#f77f00' : '#2f6fdf', { roughness: 0.5, emissive: plow ? 0x4a2000 : 0x0a1a40, emissiveIntensity: 0.4 }));
      sign.scale.set(14, 14, 1.5);
      sign.rotation.z = Math.PI / 4;
      sign.position.set(sx, 36, h.y - h.h / 2 - 11);
      post.castShadow = sign.castShadow = true;
      root.add(post, sign);
    }
    v.vehicle = vehicle;
    v.beacon = beacon;
    // a second one (same meshes): the next pass may already come in out of sight while this one leaves
    v.vehicle2 = vehicle.clone();
    v.vehicle2.visible = false;
    root.add(v.vehicle2);
  } else if (h.kind === 'dog') {
    // the kennel and a cheerful brown dog
    const kennel = new THREE.Group();
    kennel.position.set(h.x, 0, h.y);
    const box = new THREE.Mesh(g.box, std('#a0522d', { roughness: 0.9 }));
    box.scale.set(22, 16, 20);
    box.position.y = 8;
    kit.prism ||= new THREE.CylinderGeometry(1, 1, 1, 3).rotateZ(Math.PI / 2);
    const roof = new THREE.Mesh(kit.prism, std('#b23a48', { roughness: 0.7 }));
    roof.scale.set(26, 13, 13);
    roof.rotation.x = -Math.PI / 2;
    roof.position.y = 20;
    const door = new THREE.Mesh(g.box, kit.coal);
    door.scale.set(1, 9, 8);
    door.position.set(h.x < 160 ? 11.2 : -11.2, 5, 0);
    for (const m of [box, roof]) m.castShadow = true;
    kennel.add(box, roof, door);
    const dog = new THREE.Group();
    const fur = std('#8b5a2b', { roughness: 0.9 });
    const body = new THREE.Group();
    const torso = new THREE.Mesh(g.sphere, fur);
    torso.scale.set(11, 6.5, 6.5);
    const head = new THREE.Mesh(g.sphere, fur);
    head.scale.setScalar(5.5);
    head.position.set(11, 4, 0);
    const snout = new THREE.Mesh(g.sphereLo, std('#c08a5a'));
    snout.scale.set(3, 2.4, 2.6);
    snout.position.set(15.5, 3, 0);
    const nose = new THREE.Mesh(g.sphereLo, kit.coal);
    nose.scale.setScalar(1.1);
    nose.position.set(18.2, 3.6, 0);
    const tail = new THREE.Group();
    tail.position.set(-10, 3, 0);
    const tailM = new THREE.Mesh(g.cyl, fur);
    tailM.scale.set(1.2, 8, 1.2);
    tailM.rotation.z = 0.9;
    tailM.position.set(-3, 3, 0);
    tail.add(tailM);
    body.add(torso, head, snout, nose, tail);
    for (const ez of [-1, 1]) {
      const ear = new THREE.Mesh(g.sphereLo, std('#5c3a1e'));
      ear.scale.set(1.6, 4, 2.4);
      ear.position.set(10, 7, ez * 3.6);
      body.add(ear);
    }
    for (const [lx, lz] of [
      [6, -3.5],
      [6, 3.5],
      [-6, -3.5],
      [-6, 3.5],
    ]) {
      const leg = new THREE.Mesh(g.cyl, fur);
      leg.scale.set(1.5, 7, 1.5);
      leg.position.set(lx, -5, lz);
      body.add(leg);
    }
    body.traverse((o) => o.isMesh && (o.castShadow = true));
    dog.add(body);
    dog.position.set(h.x + (h.x < 160 ? 22 : -22), 0, h.y + 6); // asleep in front of his kennel
    root.add(kennel, dog);
    Object.assign(v, { dog, body, tail });
  } else if (h.kind === 'sun') {
    // warm light through a gap in the clouds
    v.patches = h.patches.map(() => {
      const m = new THREE.Mesh(
        g.plane,
        new THREE.MeshBasicMaterial({
          map: kit.glowTex,
          color: '#ffc85a',
          transparent: true,
          opacity: 0.8,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      root.add(m);
      return m;
    });
  } else if (h.kind === 'ufo') {
    // the saucer or one of the robots, its flame beam and the fire it leaves on the ground (ufo3d.js)
    return buildUfo(kit, h);
  } else if (h.kind === 'grizzly') {
    // rules ≥ 52: the grizzly of the forest and his den (grizzly.js)
    return buildGrizzly(kit, h);
  }
  return v;
}

// ── pickups: golden snowflake, golden carrot, magic scarf, magnet, hot chocolate ──
const AURA = { scarf: '#ffb52e', magnet: '#4aa3ff', cocoa: '#ff9a55' };
const HALO = { flake: '#ffcf3a', gold: '#ffc21a', scarf: '#ff5a5a', magnet: '#4aa3ff', cocoa: '#ffae6b' };
function buildPickup(kit, it) {
  const g = kit.geo;
  const root = new THREE.Group();
  root.position.set(it.x, 0, it.y);
  const spin = new THREE.Group();
  root.add(spin);
  kit.goldMat ||= withTwin(new THREE.MeshStandardMaterial({ color: 0xffc94a, emissive: 0xc07a00, emissiveIntensity: 0.7, roughness: 0.25, metalness: 0.6 }));
  let h = 10;
  if (it.kind === 'flake') {
    for (let k = 0; k < 3; k++) {
      const arm = new THREE.Mesh(g.box, kit.goldMat);
      arm.scale.set(18, 2, 3);
      arm.rotation.y = (k * Math.PI) / 3;
      spin.add(arm);
    }
    spin.rotation.x = 0;
    h = 9;
  } else if (it.kind === 'gold') {
    const c = new THREE.Mesh(g.cone, kit.goldMat);
    c.scale.set(5, 22, 5);
    c.rotation.z = Math.PI;
    const top = new THREE.Mesh(g.cone7, kit.leaf);
    top.scale.set(4, 8, 4);
    top.position.y = 14;
    spin.add(c, top);
    h = 14;
  } else if (it.kind === 'scarf') {
    kit.scarfRed ||= new THREE.MeshStandardMaterial({ color: 0xe63946, roughness: 0.8, emissive: 0x5a0a10, emissiveIntensity: 0.4 });
    kit.scarfWhite ||= new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 });
    const ring = new THREE.Mesh((kit.torusGeo ||= new THREE.TorusGeometry(1, 0.38, 8, 20)), kit.scarfRed);
    ring.scale.setScalar(9);
    ring.rotation.x = Math.PI / 2.4;
    const band = new THREE.Mesh(kit.torusGeo, kit.scarfWhite);
    band.scale.set(9.3, 9.3, 4);
    band.rotation.x = Math.PI / 2.4;
    const tail = new THREE.Mesh(g.box, kit.scarfRed);
    tail.scale.set(5, 2, 12);
    tail.position.set(5, -4, 6);
    tail.rotation.y = 0.5;
    spin.add(ring, band, tail);
    h = 12;
  } else if (it.kind === 'magnet') {
    kit.magRed ||= new THREE.MeshStandardMaterial({ color: 0xd62828, roughness: 0.35, metalness: 0.3 });
    kit.magTip ||= new THREE.MeshStandardMaterial({ color: 0xe6edf5, roughness: 0.25, metalness: 0.8 });
    const arc = new THREE.Mesh((kit.halfTorus ||= new THREE.TorusGeometry(1, 0.4, 8, 16, Math.PI)), kit.magRed);
    arc.scale.setScalar(9);
    for (const sx of [-9, 9]) {
      const leg = new THREE.Mesh(g.box, kit.magRed);
      leg.scale.set(7, 7, 7);
      leg.position.set(sx, -3.5, 0);
      const tip = new THREE.Mesh(g.box, kit.magTip);
      tip.scale.set(7.4, 4, 7.4);
      tip.position.set(sx, -8.5, 0);
      spin.add(leg, tip);
    }
    spin.add(arc);
    h = 16;
  } else {
    kit.mugMat ||= new THREE.MeshStandardMaterial({ color: 0xf5f0e8, roughness: 0.4 });
    kit.cocoaMat ||= new THREE.MeshStandardMaterial({ color: 0x6b3a1e, roughness: 0.3 });
    const mug = new THREE.Mesh(g.cyl, kit.mugMat);
    mug.scale.set(7, 12, 7);
    const top = new THREE.Mesh(g.cyl, kit.cocoaMat);
    top.scale.set(6.2, 0.6, 6.2);
    top.position.y = 6;
    const handle = new THREE.Mesh(kit.torusGeo || (kit.torusGeo = new THREE.TorusGeometry(1, 0.38, 8, 20)), kit.mugMat);
    handle.scale.set(3.5, 3.5, 3);
    handle.position.set(7.5, 0, 0);
    const band = new THREE.Mesh(g.cyl, kit.scarfRed || (kit.scarfRed = new THREE.MeshStandardMaterial({ color: 0xe63946, roughness: 0.8 })));
    band.scale.set(7.2, 2, 7.2);
    band.position.y = -1;
    spin.add(mug, top, handle, band);
    h = 9;
  }
  spin.traverse((o) => o.isMesh && (o.castShadow = false)); // collectibles cast no shadow (user's choice)
  const halo = new THREE.Mesh(
    g.plane,
    new THREE.MeshBasicMaterial({
      map: kit.glowTex,
      color: HALO[it.kind],
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  const hs = it.kind === 'flake' ? 30 : 46;
  halo.scale.set(hs, 1, hs);
  halo.position.y = 0.8;
  root.add(halo);
  return { root, spin, halo, h };
}

// ── fireballs: white-yellow hot centre, orange body, red rim, flicker (not tone mapped) ──
function fireballMaterial() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: `
      uniform float uTime;
      varying float vF; varying float vN;
      void main(){
        vec4 p = vec4(position, 1.0);
        vec3 n = normal;
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
          n = mat3(instanceMatrix) * n;
          vN = fract(instanceMatrix[3].x * 0.137 + instanceMatrix[3].z * 0.071);
        #else
          vN = 0.0;
        #endif
        vec4 mv = modelViewMatrix * p;
        vF = clamp(normalize(normalMatrix * n).z, 0.0, 1.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform float uTime;
      varying float vF; varying float vN;
      void main(){
        float fl = 0.88 + 0.12 * sin(uTime * 0.025 + vN * 40.0);
        float f = pow(vF, 1.6) * fl;
        vec3 rim = vec3(0.9, 0.08, 0.01);
        vec3 body = vec3(1.0, 0.42, 0.02);
        vec3 hot = vec3(1.0, 0.93, 0.55);
        vec3 c = mix(rim, body, smoothstep(0.0, 0.45, f));
        c = mix(c, hot, smoothstep(0.55, 0.95, f));
        gl_FragColor = vec4(c * 1.08, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  return mat;
}

// ── points with soft round sprites (particles, snowfall, glints) ──────────
function pointsMaterial({ additive = false, twinkle = false, depthFade = false } = {}) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: { uScale: { value: 400 }, uTime: { value: 0 }, uCamDist: { value: 800 } },
    vertexShader: `
      attribute float size; attribute vec4 rgba;
      uniform float uScale; uniform float uTime; uniform float uCamDist;
      varying vec4 vC; varying float vSoft;
      void main(){
        vec4 mv = modelViewMatrix * vec4(position,1.0);
        float d = -mv.z;
        float a = rgba.a;
        ${twinkle ? 'float ph = fract(sin(dot(position.xz, vec2(12.9898,78.233))) * 43758.5453); a *= pow(max(0.0, sin(uTime*(1.5+ph*2.0) + ph*40.0)), 24.0);' : ''}
        ${depthFade ? 'vSoft = clamp((uCamDist*0.45 - d) / (uCamDist*0.35), 0.0, 1.0); a *= mix(1.0, 0.35, vSoft);' : 'vSoft = 0.0;'}
        vC = vec4(rgba.rgb, a);
        gl_PointSize = size * uScale / d * (1.0 + vSoft * 1.5);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec4 vC; varying float vSoft;
      void main(){
        vec2 p = gl_PointCoord - 0.5;
        float r = length(p) * 2.0;
        float edge = mix(0.15, 0.85, vSoft);
        float a = vC.a * (1.0 - smoothstep(1.0 - edge, 1.0, r));
        if (a < 0.004) discard;
        gl_FragColor = vec4(vC.rgb, a);
        #include <colorspace_fragment>
      }`,
  });
}
class PointBuffer {
  constructor(n, mat) {
    this.n = n;
    this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(n * 3);
    this.size = new Float32Array(n);
    this.rgba = new Float32Array(n * 4);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('rgba', new THREE.BufferAttribute(this.rgba, 4).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.count = 0;
  }
  set(i, x, y, z, size, r, g, b, a) {
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.size[i] = size;
    this.rgba[i * 4] = r;
    this.rgba[i * 4 + 1] = g;
    this.rgba[i * 4 + 2] = b;
    this.rgba[i * 4 + 3] = a;
  }
  /** `keep`: stays in the frame with no point (the shader warm-up: its program compiles), otherwise out of it. */
  commit(count, keep = false) {
    const was = this.count;
    this.count = count;
    this.geo.setDrawRange(0, count);
    this.points.visible = count > 0 || keep; // nothing to draw: three would still set up its program
    if (!count && !was) return; // nothing drawn, nothing to send
    // only the points in use go to the GPU (fire glows: 1500 slots, 48 kB, usually a few dozen in use)
    for (const k of ['position', 'size', 'rgba']) sendFirst(this.geo.attributes[k], count);
  }
}

/** The ways a scarf lies in the snow (marker units, the carrot's foot at the origin, a mound of radius ~7):
 *  points of its middle line, x/z. */
const SCARF_LIES = [
  // dropped: a lazy S beside the mound
  (r) => [
    [-16, 9],
    [-8, 11 + r() * 3],
    [0, 8],
    [8, 11 - r() * 3],
    [16, 7],
  ],
  // curled half around the mound, one end running off
  (r) => {
    const pts = [];
    const a0 = r() * 0.6;
    for (let i = 0; i <= 6; i++) pts.push([Math.cos(a0 + i * 0.55) * 10, Math.sin(a0 + i * 0.55) * 10]);
    const [x, z] = pts[pts.length - 1];
    pts.push([x * 1.7, z * 1.7 + 4]);
    return pts;
  },
  // the loop it was around his neck, open, its two ends crossing
  (r) => {
    const pts = [[-4, 18]];
    for (let i = 0; i <= 7; i++) {
      const a = Math.PI * 0.75 + i * 0.8;
      pts.push([12 + Math.cos(a) * 7, 4 + Math.sin(a) * 5.5]);
    }
    pts.push([24 + r() * 4, 14]);
    return pts;
  },
  // thrown down: crumpled, zigzag
  (r) => [
    [-14, -12],
    [-6, -14 + r() * 4],
    [-2, -8],
    [6, -13 + r() * 3],
    [10, -6],
    [18, -9],
  ],
  // draped over the mound, across the carrot's foot
  (r) => [
    [-17, -6],
    [-9, -3 + r() * 2],
    [0, 1],
    [9, 3 - r() * 2],
    [16, 8],
    [20, 4],
  ],
];
/** The snow mound at the carrot's foot (buildFallMarker: a sphere scaled 7.5 × 3.2 × 6.5): its height. */
const moundAt = (x, z) => 3.2 * Math.sqrt(Math.max(0, 1 - (x / 7.5) ** 2 - (z / 6.5) ** 2));

/** His scarf spread in the snow, added to `root`: a flat knitted ribbon along one of SCARF_LIES (turned,
 *  bent a little by `r`), fringes at both ends. The meshes whose geometry is its own are returned. */
/** `buried`: mostly under the snow, only a short end of it showing, from under the mound outwards. */
function groundScarf(kit, root, color, r, buried = false) {
  const FLAT = 0.2; // its thickness, of its width
  const mat = ((kit.groundScarves ||= {})[color] ||= std(color, {
    roughness: 0.85,
    ...(color === '#f2b705' ? { metalness: 0.35, roughness: 0.45, emissive: 0x4a3000, emissiveIntensity: 0.35 } : gfx('man') ? { map: G2.knitTex() } : {}),
  }));
  mat.userData.groundSnow = true; // spots of snow on it (fall-markers.js bakeMarker)
  const lie = SCARF_LIES[Math.floor(r() * SCARF_LIES.length)](r);
  const turn = r() * TAU;
  const cs = Math.cos(turn);
  const sn = Math.sin(turn);
  // a little crumpled: it rises and sinks along its length
  const raw = new THREE.CatmullRomCurve3(lie.map(([x, z]) => new THREE.Vector3(x * cs - z * sn + (r() - 0.5) * 2, 0, x * sn + z * cs + (r() - 0.5) * 2)));
  // on top of the snow that holds the carrot, never through it (the tube is flattened ×FLAT below: its
  // middle line goes higher by as much)
  // (its inner edge too, 2.2 nearer the carrot: at most a little sunk in the mound's side)
  let pts = raw.getSpacedPoints(36).map((v, i) => {
    const k = Math.max(0, 1 - 2.2 / Math.max(Math.hypot(v.x, v.z), 1e-3));
    return v.setY(Math.max(0.45 + 0.15 * Math.sin(i * 0.9), moundAt(v.x, v.z) + 0.6, moundAt(v.x * k, v.z * k) + 0.1) / FLAT);
  });
  if (buried) {
    // a quarter of it, from its point nearest the carrot toward its longer side; its first points sunk
    // inside the mound: it comes out from under the carrot
    let i0 = 0;
    for (let i = 1; i < pts.length; i++) if (Math.hypot(pts[i].x, pts[i].z) < Math.hypot(pts[i0].x, pts[i0].z)) i0 = i;
    const out = i0 < pts.length / 2 ? pts.slice(i0, i0 + 10) : pts.slice(Math.max(0, i0 - 9), i0 + 1).reverse();
    // it starts under the carrot: a first point inside the mound, sunk, toward its nearest point
    const n = out[0];
    const k = 3 / Math.max(Math.hypot(n.x, n.z), 3);
    const foot = new THREE.Vector3(n.x * k, 0, n.z * k);
    pts = [foot.setY((moundAt(foot.x, foot.z) - 0.8) / FLAT), ...out];
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 60, 2.2, 6, false), mat);
  tube.scale.y = FLAT; // flat: knitted wool lying down, sunk in the snow
  tube.castShadow = true;
  tube.receiveShadow = true;
  tube.userData.ownGeo = true;
  root.add(tube);
  // fringes at both ends, along the scarf
  for (const t of buried ? [1] : [0, 1]) {
    const p = curve.getPointAt(t);
    const d = curve.getTangentAt(t).multiplyScalar(t ? 1 : -1);
    const side = new THREE.Vector3(-d.z, 0, d.x);
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Mesh(kit.geo.box, mat);
      const o = (i - 1.5) * 0.9;
      const fx = p.x + side.x * o * 1.2 + d.x * 1.6;
      const fz = p.z + side.z * o * 1.2 + d.z * 1.6;
      f.position.set(fx, Math.max(p.y * FLAT - 0.2, moundAt(fx, fz) + 0.1), fz);
      f.rotation.y = Math.atan2(d.x, d.z);
      f.scale.set(0.35, 0.2, 2.4);
      f.castShadow = true;
      root.add(f);
    }
  }
  return [tube];
}

/** A fall marker (see Renderer3D#updateCarrots). Deterministic: no Math.random. Its meshes are baked
 *  into `parts` (fallbatch.js: drawn with the other markers, a few calls in all); no name, no distance. */
function* buildFallMarker(kit, c, seed) {
  const r = rngInt(hashStr(`fall|${seed}|${c.u || c.name}|${c.score}`));
  const skin = lookOf(c.skin || 'classique');
  const g = new THREE.Group();
  g.position.set(c.x, 0, c.y);
  const root = new THREE.Group(); // merged
  root.scale.setScalar(1.45);
  g.add(root);
  const geo = kit.geo;
  const R = 7; // ~ the size of a small snowman's head
  // the planted nose, tip up, slightly tilted
  const nose = new THREE.Group();
  nose.rotation.set((r() - 0.5) * 0.5, r() * TAU, (r() - 0.5) * 0.5);
  root.add(nose);
  const part = (gm, mat, x, y, z, sx, sy, sz) => {
    const m = new THREE.Mesh(gm, mat);
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  };
  if (skin.nose === 'rouge')
    nose.add(part(geo.sphereLo, (kit.redNose ||= std('#e5002b', { roughness: 0.2, emissive: 0x900010, emissiveIntensity: 0.7 })), 0, 3, 0, 4, 4, 4));
  else nose.add(part(geo.cone, kit.carrot, 0, 8, 0, 3, 16, 3));
  // a little mound of snow pushed up around its foot
  root.add(part(geo.sphereLo, kit.snowSmooth, 0, 0, 0, 7.5, 3.2, 6.5));
  // his scarf, always, spread at the carrot's foot: its shape from where he fell (the same carrot, the same
  // scarf, on every device and every visit)
  // (one fall in two, from where he fell: mostly buried, only an end of it showing from under the carrot)
  yield;
  const buried = !c.warm && rngInt(hashStr(`bury|${Math.round(c.x)}|${Math.round(c.y)}`))() < 0.5;
  const own = groundScarf(kit, root, skin.scarf, rngInt(hashStr(`scarf|${Math.round(c.x)}|${Math.round(c.y)}`)), buried);
  // how much snow has settled on it, in spots (fall-markers.js): some scarves hardly any, some more
  g.userData.snow = rngInt(hashStr(`snow|${Math.round(c.x)}|${Math.round(c.y)}`))();
  // What else he leaves (many falls in a village: kept sparse, and small): the lantern always, lying on its
  // side, its glass a dim ember; the crown always; the other hats one fall in four; never the mittens.
  const at = rngInt(hashStr(`left|${Math.round(c.x)}|${Math.round(c.y)}`));
  const hatAt = at() * TAU;
  const keepHat = skin.hat !== 'none' && (c.warm || skin.hat === 'crown' || at() < 0.25);
  if (keepHat) {
    yield;
    const v = buildSnowman(kit, c.skin || 'classique');
    const keep = v.body.children.filter((o) => o.userData.part === 'hat');
    if (keep.length) {
      const piece = new THREE.Group();
      const inner = new THREE.Group();
      for (const o of keep) inner.add(o);
      piece.add(inner);
      const d = 11 + r() * 3;
      inner.position.y = -2.28; // hat centre at the origin
      piece.rotation.set(0, r() * TAU, (r() < 0.5 ? -1 : 1) * (1.2 + r() * 0.35)); // on its side
      piece.position.set(Math.cos(hatAt) * d, R * 0.3, Math.sin(hatAt) * d);
      piece.scale.setScalar(R * (skin.hat === 'crown' ? 0.9 : 0.7));
      root.add(piece);
    }
  }
  if (skin.arms === 'lanterne') {
    const m = lampMats(kit);
    const lamp = buildLantern(kit, m.frame, m.ember);
    const a = hatAt + Math.PI * (0.6 + at() * 0.8); // away from the hat
    const d = 15 + at() * 3;
    const s = R * 1.6;
    lamp.rotation.set(0, at() * TAU, 0);
    lamp.rotateZ(Math.PI / 2); // on its side, on the rim of its base (radius 0.16, the widest)
    lamp.position.set(Math.cos(a) * d, 0.16 * s, Math.sin(a) * d);
    lamp.scale.setScalar(s);
    for (const o of lamp.children) o.castShadow = o.receiveShadow = true;
    root.add(lamp);
  }
  yield;
  yield* G2.mergeStaticSteps(root);
  for (const m of own) if (!m.parent) m.geometry.dispose(); // merged into another: its own geometry goes
  yield;
  const parts = yield* bakeMarkerSteps(g);
  return { parts };
}
/** For the build-cost bench (tests/build-bench.mjs): the builders of the map pieces, without a GPU. */
export const builders = { makeKit, buildZone, buildZoneSteps, buildHazard, buildPickup, buildFallMarker };

/** One step of a particle (smoke, steam, sparks, powder). */
function stepParticle(p, dt) {
  p.age += dt;
  p.x += p.vx * dt;
  p.z += p.vz * dt;
  p.y = Math.max(0.5, p.y + p.vy * dt);
  p.vy -= 0.0006 * dt * (p.add ? 0.2 : p.grow >= 1.8 ? -0.08 : 1);
  const k = Math.pow(p.drag, dt / 16.7);
  p.vx *= k;
  p.vz *= k;
}
const P0 = () => performance.now();
/** Colours shared by the particles of the emitters that run every frame (never changed: only read, by
 *  #updateParticles), instead of a new array per particle. */
const FIRE_SPARKS = [Object.freeze([1, 0.82, 0.2]), Object.freeze([1, 0.38, 0.04])];
const AHEAD = 520; // world units built and running beyond the top edge of the view
/** World units beyond the top edge of the view where the build jobs of the map pieces and decor start
 *  (jobs.js): finished long before they come into view, even at full speed on a belt or a roll. */
const JOB_AHEAD = 1800;
/** A piece this close to the top edge of the view (or in it) must be complete: its job is finished at once. */
const DEADLINE = 60;
const UPLOAD_BYTES = 192 * 1024; // sent ahead to the GPU per frame, about (a mesh goes whole)

// Impact frames: our snowman hit by a vehicle. The drawn picture holds (the sim and the world clock go on
// underneath) and the camera punches in along the hit, then catches up with the live view.
// s: the strength, 0.6 a survived car, 0.8 a plough / train, 1 a hit that kills.
const IMPACT_HOLD = (s) => 40 + 50 * s; // ms the picture holds: 70 (car), 80, 90 (killed)
const IMPACT_PUNCH_MS = 220; // the camera eases back from the punch
const reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

// ── the renderer ─────────────────────────────────────────────────────────

export class Renderer3D {
  constructor(canvas, quality = defaultQuality(), lightLook = 'reve') {
    this.canvas = canvas;
    this.kind = '3d';
    this.quality = Q[quality] ? quality : 'medium';
    this.q = presetOf(this.quality);
    this._plowLo = Boolean(this.q.plowLo);
    this._snowballLo = Boolean(this.q.snowballLo);
    this.lightLook = LIGHT_LOOKS.some((l) => l.id === lightLook) ? lightLook : 'reve';
    this.postGen = 0;
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: this.q.aa, powerPreference: 'high-performance' });
    this.gl.outputColorSpace = THREE.SRGBColorSpace;
    // Neutral keeps hues saturated (ACES washed the reds and oranges out)
    this.gl.toneMapping = THREE.NeutralToneMapping;
    this.gl.toneMappingExposure = 1.38;
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = THREE.PCFShadowMap; // soft since r182 (PCFSoftShadowMap is gone), radius = sun.shadow.radius
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#d9e6f6');
    this.scene.fog = new THREE.Fog('#d9e6f6', 800, 1800);
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 10, 6000);
    this.kit = makeKit(quality);
    this.carGeo = carGeometries();
    this.camBottom = 500;
    this.speedZoom = 1;
    this.breath = 1; // situation zoom (#updateBreath), and its velocity (critically damped)
    this.breathV = 0;
    this.lead = 0; // look-ahead at speed (follow), and its velocity
    this.leadV = 0;
    this.camAlt = 0;
    this.dive = 0; // camera dive on the sled run (0..1)
    this.shake = 0;
    this.time = 0;
    this.fx = [];
    this.texts = [];
    this.deathAnims = new Map(); // id ('me', or the trail id of another live player) → death animation
    this.frameN = 0;
    this.trails = new Trails(this.gl, tierOf(quality));
    this.jobs = new Jobs(); // costly pieces built in small steps, ahead (jobs.js)
    this.#setupLights();
    this.#setupGround();
    this.#setupProps();
    this.#setupBalls();
    this.#setupParticles();
    this.roads = new Map();
    this.cannons = new Map();
    this.cannonGeo = new Map(); // the cannons' merged geometries, shared by every cannon (mergeCannon)
    this.cars = new Map();
    this.carPool = [];
    this.men = new Map(); // id -> snowman view
    this.carrots = [];
    this.markers = new Map();
    this.resize();
    this.setQuality(quality, true);
    // ?profil=1 (perf study): draw calls, programs and times of every frame, reported every 2.5 s (profiler.js)
    if (STUDY.profil) import('./profiler.js').then((m) => m.attachProfiler(this, STUDY)).catch((e) => console.warn('profiler', e));
  }

  // ── setup ──
  #setupLights() {
    // cool sky fill (blue shadows on the snow), warm low sun
    const hemi = new THREE.HemisphereLight('#c6dcff', '#b9c8e2', 1.3);
    const sun = new THREE.DirectionalLight('#ffd8a6', 2.5);
    sun.castShadow = true;
    const sc = sun.shadow.camera;
    sc.left = -560;
    sc.right = 560;
    sc.top = 560;
    sc.bottom = -560;
    sc.near = 10;
    sc.far = 2200;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 1.2;
    sun.shadow.radius = 3;
    this.scene.add(hemi, sun, sun.target);
    this.sun = sun;
    this.hemi = hemi;
    this.sunDir = new THREE.Vector3(-0.55, 0.42, -0.72).normalize();
    const sky = G2.SKIES[gfx('sky')];
    if (sky) {
      sun.color.set(sky.sun);
      sun.intensity = sky.sunI;
      hemi.color.set(sky.sky);
      hemi.groundColor.set(sky.ground);
      hemi.intensity = sky.hemiI;
      this.sunDir.set(...sky.sunDir).normalize();
      this.scene.background.set(sky.bg);
      this.scene.fog.color.set(sky.bg);
      this.gl.toneMappingExposure = sky.exposure;
      if (sky.night) {
        // blue hour: the warm lights carry the scene
        this.kit.windowMat ||= new THREE.MeshStandardMaterial({ color: 0xffe9a8, emissive: 0xffb84a, emissiveIntensity: 2.4 });
        this.kit.windowMat2 ||= new THREE.MeshStandardMaterial({ color: 0xffe9a8, emissive: 0xffb84a, emissiveIntensity: 2.6 });
        twinOf(this.kit.headlight).emissiveIntensity = this.kit.headlight.emissiveIntensity = 5;
        this.kit.lampGlow.opacity = 1;
        this.night = true;
      }
    }
    // Sun-opposite XZ direction for fake winter shadows and stretched blobs (no shadowMap path)
    const shLen = Math.hypot(this.sunDir.x, this.sunDir.z) || 1;
    this.shDx = -this.sunDir.x / shLen;
    this.shDz = -this.sunDir.z / shLen;
    this.shAngle = Math.atan2(-this.shDz, this.shDx);
    this.shQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.shAngle);
    this.shStretch = clamp(shLen / Math.max(0.35, this.sunDir.y), 1.1, 1.85);
    // real headlights: a few spot lights given to the cars nearest the snowman
    this.carLights = [];
    for (let i = 0; i < 3; i++) {
      const s = new THREE.SpotLight('#fff0d2', 0, 300, 0.55, 0.75, 1.4);
      s.shadow.mapSize.set(512, 512);
      s.shadow.camera.near = 4;
      s.shadow.camera.far = 320;
      s.shadow.bias = -0.0008;
      this.scene.add(s, s.target);
      this.carLights.push(s);
    }
    this.fireLights = [];
    for (let i = 0; i < 4; i++) {
      const l = new THREE.PointLight('#ff6a1c', 0, 170, 1.6);
      this.scene.add(l);
      this.fireLights.push(l);
    }
  }

  #setupGround() {
    const { kit } = this;
    const tex = kit.snowTex;
    // the author’s 2014 snow texture (assets/textures/snow.png), sampled in world coordinates at two scales
    const snowTex = new THREE.TextureLoader().load('assets/textures/snow.png');
    snowTex.colorSpace = THREE.SRGBColorSpace;
    snowTex.wrapS = snowTex.wrapT = THREE.RepeatWrapping;
    snowTex.anisotropy = 8;
    const macro = noiseField(128, 3, 'macro');
    const macroTex = canvasTex(
      128,
      (c, n) => {
        const img = c.createImageData(n, n);
        for (let i = 0; i < n * n; i++) {
          const v = Math.round(macro[i] * 255);
          img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
          img.data[i * 4 + 3] = 255;
        }
        c.putImageData(img, 0, 0);
      },
      { srgb: false },
    );
    // world-anchored tiling of the fine grain normals: the plane moves by whole tiles
    tex.normal.repeat.set(4096 / 128, 4096 / 128);
    const groundMat = snowGroundMaterial({ snowTex, macroTex, normalTex: tex.normal, trails: this.trails, fieldW: W, contrast: CONTRAST });
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(4096, 4096).rotateX(-Math.PI / 2), groundMat);
    this.ground.receiveShadow = true;
    // low: the same snow and trails with flat lighting (trails.js snowGroundLite), built on first use
    this.groundMats = {
      full: groundMat,
      flat: null,
      make: () =>
        snowGroundLite({
          snowTex,
          macroTex,
          trails: this.trails,
          fieldW: W,
          study: { tex: this.q.gfTex, relief: this.q.gfRelief, trail: this.q.gfTrail },
          contrast: CONTRAST,
        }),
    };
    this.scene.add(this.ground);
    // start line + village sign
    const check = canvasTex(64, (c, n) => {
      for (let i = 0; i < 8; i++) for (let j = 0; j < 2; j++) ((c.fillStyle = (i + j) % 2 ? '#242936' : '#f4f6fa'), c.fillRect(i * 8, j * 32, 8, 32));
    });
    check.repeat.set(5, 1);
    const start = new THREE.Mesh(kit.geo.plane, new THREE.MeshStandardMaterial({ map: check, roughness: 0.6 }));
    start.scale.set(W, 1, 9);
    start.position.set(W / 2, 0.15, 0);
    start.receiveShadow = true;
    this.scene.add(start);
    this.sign = new TownSign(kit, this.scene, TOWN_SIGN); // « Bienvenue à … », its look picked from the village name (panneaux3d.js)
    this.crowd = new B.Crowd(kit, this.scene);
    this.decor = new Decor(kit, this.scene); // garlands and rare festive props (decor3d.js)
    this.startFence = new StartFence(kit, this.scene); // the fence closing the start area (start-fence.js)
    this.jalons = new Jalons(kit, this.scene); // every 1 000 m: crowd and a ribbon to tear (jalons3d.js)
    this.mounds = new B.Mounds(kit, this.scene);
    this.fogBanks = new B.FogBanks(this.scene, gfxTime, 10);
    this.storm = 0; // 0..1, eased: snowstorm over some map pieces (seeded, the same for everybody)
    this.scoreboard = this.#buildScoreboard();
    this.scene.add(this.scoreboard.root);
    this.flags = new Map();
    this.glints = new PointBuffer(2400, pointsMaterial({ additive: true, twinkle: true }));
    const r = rng('glints');
    for (let i = 0; i < 2400; i++) this.glints.set(i, r() * 1536 - 768, 0.6, r() * 1536 - 768, 2.2 + r() * 1.5, 1, 1, 1, 0.9);
    this.glints.commit(2400);
    this.scene.add(this.glints.points);
  }

  // ── « Classement du jour »: a snow-capped wooden chalkboard beside the start area (left side) ──
  #buildScoreboard() {
    const root = new THREE.Group();
    const { kit } = this;
    const BW = 170; // board width
    const BH = 200; // board height
    const lift = 20; // bottom of the board above the snow
    const tilt = new THREE.Group(); // leans back like an easel: easier to read from the high camera
    tilt.position.y = lift;
    tilt.rotation.x = -0.55;
    const frameMat = new THREE.MeshStandardMaterial({ color: '#8a5a32', roughness: 0.85 });
    const frame = new THREE.Mesh(kit.geo.box, frameMat);
    frame.scale.set(BW + 12, BH + 12, 6);
    frame.position.set(0, BH / 2, -1);
    frame.castShadow = true;
    frame.receiveShadow = true;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ roughness: 0.9, color: '#ffffff' }));
    face.scale.set(BW, BH, 1);
    face.position.set(0, BH / 2, 2.1);
    face.receiveShadow = true;
    // snow on the top edge, with a few blobs hanging over
    const cap = new THREE.Mesh(kit.geo.sphere, kit.snowSmooth);
    cap.scale.set(BW / 2 + 10, 7, 7);
    cap.position.set(0, BH + 7, 0);
    cap.castShadow = true;
    tilt.add(frame, face, cap);
    for (const [x, r] of [
      [-74, 7],
      [70, 6],
      [-56, 4.5],
    ]) {
      const drip = new THREE.Mesh(kit.geo.sphereLo, kit.snowSmooth);
      drip.scale.set(r, r * 1.2, r * 0.8);
      drip.position.set(x, BH + 3, 4);
      drip.castShadow = true;
      tilt.add(drip);
    }
    root.add(tilt);
    // legs (follow the lean), snow mounds at their feet
    const lean = Math.sin(0.55);
    for (const x of [-BW / 2 + 12, BW / 2 - 12]) {
      const leg = new THREE.Mesh(kit.geo.box, kit.wood);
      const len = lift + BH * 0.55;
      leg.scale.set(6, len, 6);
      leg.rotation.x = -0.55;
      leg.position.set(x, (len / 2) * Math.cos(0.55), -(len / 2) * lean - 3);
      leg.castShadow = true;
      const mound = new THREE.Mesh(kit.geo.sphereLo, kit.snowMat);
      mound.scale.set(14, 6, 11);
      mound.position.set(x, 0, 0);
      mound.receiveShadow = true;
      root.add(leg, mound);
    }
    // back strut (an easel) so the board does not look like it floats
    const strut = new THREE.Mesh(kit.geo.box, kit.wood);
    strut.scale.set(5, 136, 5);
    strut.rotation.x = 0.56;
    strut.position.set(0, 58, -116); // from the snow behind up to the back of the board
    strut.castShadow = true;
    root.add(strut);
    const blob = new THREE.Mesh(kit.geo.plane, kit.blob);
    blob.scale.set(BW + 50, 1, 150);
    blob.position.set(0, 0.35, -60);
    root.add(blob);
    // one mesh per material inside each part that moves as one (the board leans as one, the whole easel
    // is placed, turned and scaled as one): the snow on top and its drips, the legs and the strut, the
    // two mounds (12 draw calls to 6 with the blob shadow, 8 shadow casters to 3)
    G2.mergePivot(tilt);
    G2.mergePivot(root);
    root.visible = false;
    return { root, face, blob, key: null, w: BW };
  }

  /** Draw the period's top 5 on the chalkboard (only when it changes); `when`: « today », « this hour »;
   *  `foot`: a line under the rows (the village of the period before, under its podium) and « Your turn! ». */
  #setScoreboard(rows, title = [t('period.hourly.local1'), t('period.hourly.local2')], when = t('period.hourly.this'), foot = null) {
    const key = JSON.stringify([title, when, foot, rows.map((r) => [r.name, r.score, r.me ? 1 : 0, r.color])]);
    if (this.scoreboard.key === key) return;
    this.scoreboard.key = key;
    const Wc = 512;
    const Hc = 600;
    const c = document.createElement('canvas');
    c.width = Wc;
    c.height = Hc;
    const ctx = c.getContext('2d');
    // chalkboard: dark green with a soft vignette and chalk dust
    const g = ctx.createRadialGradient(Wc / 2, Hc * 0.4, 60, Wc / 2, Hc / 2, Hc * 0.75);
    g.addColorStop(0, '#2f5a48');
    g.addColorStop(1, '#1c3a2f');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, Wc, Hc);
    const r = rng('chalk');
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    for (let i = 0; i < 260; i++) ctx.fillRect(r() * Wc, r() * Hc, 2 + r() * 10, 1 + r() * 2);
    ctx.textBaseline = 'middle';
    // title
    ctx.fillStyle = '#ffe27a';
    ctx.textAlign = 'center';
    let size = 50;
    ctx.font = `800 ${size}px ${FONT}`;
    ctx.fillText(title[0], Wc / 2, 54);
    ctx.font = `700 36px ${FONT}`;
    ctx.fillStyle = '#f4f1e4';
    ctx.fillText(title[1], Wc / 2, 100);
    ctx.strokeStyle = 'rgba(244,241,228,0.55)';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(70, 132);
    ctx.quadraticCurveTo(Wc / 2, 124, Wc - 70, 134);
    ctx.stroke();
    const MEDAL = ['#ffd34d', '#dfe6ee', '#e3a16b'];
    if (!rows.length) {
      ctx.fillStyle = '#f4f1e4';
      ctx.font = `700 38px ${FONT}`;
      ctx.fillText(t('board.noRun'), Wc / 2, 300);
      ctx.fillText(t('board.when', { when }), Wc / 2, 348);
      ctx.fillStyle = '#ffb36b';
      ctx.font = `800 46px ${FONT}`;
      ctx.fillText(t('board.yourTurn'), Wc / 2, 430);
    }
    rows.slice(0, 5).forEach((e, i) => {
      const y = 190 + i * 86;
      if (e.me) {
        ctx.fillStyle = 'rgba(255,140,50,0.28)';
        ctx.beginPath();
        ctx.roundRect(18, y - 38, Wc - 36, 76, 18);
        ctx.fill();
        ctx.strokeStyle = '#ff9b45';
        ctx.lineWidth = 4;
        ctx.stroke();
      }
      // rank: a medal for the podium, chalk number otherwise
      ctx.textAlign = 'center';
      if (i < 3) {
        ctx.fillStyle = MEDAL[i];
        ctx.beginPath();
        ctx.arc(56, y, 25, 0, TAU);
        ctx.fill();
        ctx.fillStyle = '#3a2a10';
        ctx.font = `800 30px ${FONT}`;
        ctx.fillText(String(i + 1), 56, y + 2);
      } else {
        ctx.fillStyle = '#f4f1e4';
        ctx.font = `800 32px ${FONT}`;
        ctx.fillText(String(i + 1), 56, y + 2);
      }
      // colour dot, name, distance
      ctx.fillStyle = e.color || '#9aa6b8';
      ctx.beginPath();
      ctx.arc(102, y, 9, 0, TAU);
      ctx.fill();
      const dist = `${num(e.score)} m`;
      ctx.textAlign = 'right';
      ctx.font = `800 36px ${FONT}`;
      ctx.fillStyle = e.me ? '#ffd2a6' : '#ffe27a';
      ctx.fillText(dist, Wc - 34, y + 2);
      const room = Wc - 34 - ctx.measureText(dist).width - 18 - 122;
      ctx.textAlign = 'left';
      let fs = 38;
      ctx.font = `800 ${fs}px ${FONT}`;
      while (ctx.measureText(e.name).width > room && fs > 22) ctx.font = `800 ${--fs}px ${FONT}`;
      let name = e.name;
      while (ctx.measureText(name).width > room && name.length > 2) name = name.slice(0, -2) + '…';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(name, 122, y + 2);
    });
    if (foot && rows.length && rows.length <= 3) {
      const y = 190 + rows.length * 86;
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(244,241,228,0.8)';
      let fs = 34;
      ctx.font = `700 ${fs}px ${FONT}`;
      while (ctx.measureText(foot).width > Wc - 60 && fs > 20) ctx.font = `700 ${--fs}px ${FONT}`;
      ctx.fillText(foot, Wc / 2, y - 6);
      ctx.fillStyle = '#ffb36b';
      ctx.font = `800 46px ${FONT}`;
      ctx.fillText(t('board.yourTurn'), Wc / 2, Math.min(Hc - 40, y + 70));
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const m = this.scoreboard.face.material;
    m.map?.dispose();
    m.map = tex;
    m.needsUpdate = true;
  }

  #updateScoreboard(board, zTop, zBot) {
    const sb = this.scoreboard;
    // left of the track, beside the start area; on a portrait screen the margins are not visible,
    // so it steps onto the (empty) start area, still left of the snowman's starting spot
    // rules ≥ 9: a solid easel at a fixed place in the start area (the simulation knows it)
    const solid = this.solidBoard;
    const portrait = this.camera.aspect < 1;
    const x = solid ? solid.x : portrait ? 62 : -122;
    const z = solid ? solid.y + solid.h / 2 - 3 : portrait ? 340 : 330;
    sb.root.visible = Boolean(board || solid) && z > zTop - 200 && z < zBot + 200;
    if (!sb.root.visible) return;
    board ||= { rows: [] };
    sb.root.position.set(x, 0, z);
    sb.root.rotation.y = solid ? 0.06 : portrait ? 0.08 : 0.3;
    const k = solid ? 0.62 : portrait ? 0.6 : 1;
    sb.root.scale.set(k, k, k);
    sb.blob.visible = this.blobs;
    this.#setScoreboard(board.rows, board.title, board.when, board.foot);
    this.boardSpot = { x0: x - 130 * k, x1: x + 130 * k, z0: z - 190 * k, z1: z + 60 };
  }

  /** Small flags on the left edge where today's top players stopped (names on them). */
  #updateFlags(list, zTop, zBot) {
    const want = new Map();
    for (const e of list) {
      const z = -e.score * 10;
      if (e.score < 5 || z < zTop - 80 || z > zBot + 80) continue;
      want.set(e.name + '|' + e.score, { ...e, z });
    }
    for (const [k, v] of this.flags) {
      if (want.has(k)) continue;
      this.scene.remove(v.g);
      v.cloth.material.dispose();
      this.flags.delete(k);
    }
    for (const [k, e] of want) {
      if (this.flags.has(k)) continue;
      const g = new THREE.Group();
      const pole = new THREE.Mesh(this.kit.geo.cyl, this.kit.wood);
      pole.scale.set(1.8, 50, 1.8);
      pole.position.y = 25;
      pole.castShadow = true;
      const cloth = new THREE.Mesh(this.kit.geo.box, new THREE.MeshStandardMaterial({ color: e.color || '#2f6fdf', roughness: 0.7 }));
      cloth.scale.set(24, 15, 0.8);
      cloth.position.set(13, 41, 0);
      cloth.rotation.y = -0.25;
      cloth.castShadow = true;
      const mound = new THREE.Mesh(this.kit.geo.sphereLo, this.kit.snowMat);
      mound.scale.set(8, 4, 8);
      const label = makeLabel(17);
      setLabel(label, `${e.rank}. ${e.name} · ${Math.round(e.score)} m`, e.color, undefined, 34);
      label.position.set(0, 54, 0);
      label.center.set(0.12, 0);
      g.add(pole, cloth, mound, label);
      g.position.set(-14, 0, e.z);
      this.scene.add(g);
      this.flags.set(k, { g, cloth });
    }
  }

  #setupProps() {
    const { kit } = this;
    const g = kit.geo;
    // fences
    this.posts = new InstancedMesh(g.cyl, kit.wood, 120);
    this.postCaps = new InstancedMesh(g.sphereLo, kit.snowSmooth, 120);
    this.posts.castShadow = true;
    this.posts.frustumCulled = this.postCaps.frustumCulled = false;
    this.edgeRopes = new EdgeRopes(kit.wood, this.scene); // retour #45: posts that lean, rope sagging between them (bords3d.js)
    this.scene.add(this.posts, this.postCaps);
    // pines: trunk + 3 foliage layers + snow, instanced
    const N = 220;
    this.pines = {
      trunk: new InstancedMesh(g.cyl, kit.wood, N),
      a: new InstancedMesh(g.cone7, kit.pineA, N),
      b: new InstancedMesh(g.cone7, kit.pineB, N),
      c: new InstancedMesh(g.cone7, kit.pineA, N),
      s1: new InstancedMesh(g.cone7, kit.snowSmooth, N),
      s2: new InstancedMesh(g.cone7, kit.snowSmooth, N),
      mound: new InstancedMesh(g.sphereLo, kit.snowMat, N),
    };
    for (const m of Object.values(this.pines)) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
      if (!gfx('tree')) this.scene.add(m);
    }
    if (gfx('tree')) this.trees2 = new G2.Trees2(kit, this.scene, gfxTime);
    // the pines that caught fire (wildfire.js): taken out of the instances above, drawn here (3 draw calls
    // when there are some, none otherwise)
    fireMaterials(kit);
    this.wildfire = new Wildfire();
    this.borderPines = [];
    this.charPines = {
      trunk: new InstancedMesh(g.cyl, kit.charWood, 48),
      burn: new InstancedMesh(g.cone7, kit.burnPine, 144),
      char: new InstancedMesh(g.cone7, kit.charPine, 144),
    };
    for (const m of Object.values(this.charPines)) {
      m.castShadow = m.receiveShadow = true;
      m.frustumCulled = false;
      m.count = 0;
      m.visible = false;
      this.scene.add(m);
    }
    this.pineCell = null;
    this.fenceCell = null;
    this.pineShadows = new InstancedMesh(g.plane, kit.pineShadow, 512);
    this.pineShadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pineShadows.frustumCulled = false;
    this.pineShadows.count = 0;
    this.pineShadows.visible = false;
    this.scene.add(this.pineShadows);
    this.borderPineShadows = [];
    this._visFlakes = [];
    this._visPickups = [];
  }

  #setupBalls() {
    const { kit } = this;
    this.snowballs = new InstancedMesh(this.q?.snowballLo ? kit.geo.sphereLo : kit.geo.sphere, gfx('ball') ? G2.snowballMaterial(kit) : kit.snowSmooth, 1500);
    this.snowballs.castShadow = true;
    this.snowballs.receiveShadow = true;
    this.snowballs.frustumCulled = false;
    this.fireballs = new InstancedMesh(kit.geo.sphereLo, fireballMaterial(), 1500);
    this.fireballs.frustumCulled = false;
    this.fireGlow = new PointBuffer(1500, pointsMaterial());
    this.fireHalo = new PointBuffer(1500, pointsMaterial({ additive: true }));
    this.scene.add(this.fireHalo.points);
    this.ballBlobs = new InstancedMesh(kit.geo.plane, kit.blob, 1500);
    this.ballBlobs.frustumCulled = false;
    // #83: contact shadows of the snowballs and the pickups (every level), one draw call
    this.contacts = new InstancedMesh(kit.geo.plane, kit.contact, 1600);
    this.contacts.frustumCulled = false;
    this.contacts.count = 0;
    this.contacts.visible = CONTRAST;
    this.scene.add(this.snowballs, this.fireballs, this.fireGlow.points, this.ballBlobs, this.contacts);
    this.splashes = new Splashes(kit, this.scene); // the shots that die burst on the ground
  }

  #setupParticles() {
    this.puffs = new PointBuffer(900, pointsMaterial());
    this.sparks = new PointBuffer(600, pointsMaterial());
    this.flakes = new PointBuffer(680, pointsMaterial({ depthFade: true }));
    this.flakeData = [];
    for (let i = 0; i < 680; i++)
      this.flakeData.push({ x: Math.random(), y: Math.random(), z: Math.random(), s: 1.4 + Math.random() * 2.6, p: Math.random() * TAU });
    this.scene.add(this.puffs.points, this.sparks.points, this.flakes.points);
  }

  // ── quality ──
  setQuality(level, force = false) {
    if (!Q[level]) level = 'medium';
    if (level === this.quality && !force) return;
    this.quality = level;
    const q = presetOf(level);
    this.q = q;
    this.gl.shadowMap.enabled = q.shadows > 0;
    this.sun.castShadow = q.shadows > 0;
    if (q.shadows) {
      this.sun.shadow.mapSize.set(q.shadows, q.shadows);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    this.gl.shadowMap.type = THREE.PCFShadowMap; // one type for every level (r182+: PCF is the soft one)
    // low: the page drops its blurred glass (backdrop-filter re-blurs the moving game under every HUD
    // chip and button at each frame: style.css « html.flat ») and its full-screen vignette overlay
    document.documentElement.classList.toggle('flat', Boolean(q.flatDom));
    this.glints.points.visible = Boolean(q.glints);
    if (this.ground) {
      const gm = this.groundMats;
      this.ground.material = q.groundFlat ? (gm.flat ||= gm.make()) : gm.full; // low: flat lighting (snowGroundLite)
      gm.full.normalMap = q.groundLite ? null : this.kit.snowTex.normal; // grain relief of the snow
      gm.full.needsUpdate = true;
    }
    this.trails?.setQuality(tierOf(level));
    const wantSnowballLo = Boolean(q.snowballLo);
    if (this.snowballs && wantSnowballLo !== this._snowballLo) {
      this._snowballLo = wantSnowballLo;
      this.snowballs.geometry = wantSnowballLo ? this.kit.geo.sphereLo : this.kit.geo.sphere;
    }
    const wantPlowLo = Boolean(q.plowLo);
    if (wantPlowLo !== this._plowLo) {
      this._plowLo = wantPlowLo;
      if (this.hazards?.size) {
        for (const [, v] of this.hazards) this.scene.remove(v.root);
        this.hazards.clear();
      }
    }
    this.pineCell = null;
    this.fenceCell = null;
    this.blobs = !q.shadows;
    this.ballBlobs.visible = this.blobs;
    if (this.pineShadows) this.pineShadows.visible = this.blobs && (q.winterShadows ?? 1) !== 0;
    if (this.kit.roadTrailMat) this.kit.roadTrailMat.visible = (q.roadTrail ?? 1) !== 0;
    for (const [, c] of this.cars) c.blob.visible = this.blobs;
    for (const [, c] of this.cannons) c.blob.visible = this.blobs;
    for (const [, c] of this.barriers || []) c.blob.visible = this.blobs;
    for (let i = 0; i < this.fireLights.length; i++) this.fireLights[i].visible = i < q.fireLights;
    this.carLights.forEach((s, i) => ((s.visible = i < q.carLights), (s.castShadow = i < q.carShadows && q.shadows > 0)));
    this.scene.traverse((o) => o.material && (o.material.needsUpdate = true));
    this.#dropComposer();
    this.#loadPost();
    this.warm = null; // the programs depend on the quality (shadows, composer): warm up again
    this.warmWait = 0;
    this.resize();
  }

  /** Light effect of this device: 'maquette' | 'doree' | 'reve' | 'teal' | 'aucun'. */
  setLightLook(id) {
    if (!LIGHT_LOOKS.some((l) => l.id === id) || id === this.lightLook) return;
    this.lightLook = id;
    if (this.lightPass && id !== 'aucun') return this.lightPass.setLook(id); // same pipeline, new shader
    if (this.q.bloom && this.composer) return; // high: the pass just fades out (or the pipeline is rebuilt below)
    this.#dropComposer();
    this.#loadPost();
  }

  #dropComposer() {
    this.postGen++;
    for (const p of this.composer?.passes || []) p.dispose?.(); // the light pass too
    this.composer?.dispose?.();
    this.composer = null;
    this.lightPass = null;
  }

  // high: render → bloom → finish (finish.js: grade, output, contact shadows) → looks (/_sdk/fx/looks.js) → light effect
  // medium: render (MSAA target, tone mapped like the canvas) → light effect (one full-resolution pass)
  // low, or medium without a light effect: no composer, straight to the screen
  async #loadPost() {
    const gen = this.postGen;
    const q = this.q;
    const light = q.light && this.lightLook !== 'aucun';
    if (!q.bloom && !light) return;
    try {
      const [{ EffectComposer }, { RenderPass }, { LightPass }] = await Promise.all([
        import('../../vendor/three/addons/postprocessing/EffectComposer.js'),
        import('../../vendor/three/addons/postprocessing/RenderPass.js'),
        import('./light.js'),
      ]);
      if (gen !== this.postGen) return;
      const size = this.gl.getSize(new THREE.Vector2());
      let comp;
      if (q.bloom) {
        const { BloomPass, FinishPass } = await import('./finish.js');
        if (gen !== this.postGen) return;
        // ultra: MSAA scene target. Same linear half-float target as the composer's default, only multisampled
        // (depth resolved too, for the looks). ?qx=msaa:8 to try 8×.
        const pr = this.gl.getPixelRatio();
        comp = new EffectComposer(
          this.gl,
          q.msaa ? new THREE.WebGLRenderTarget(size.x * pr, size.y * pr, { type: THREE.HalfFloatType, samples: q.msaa }) : undefined,
        );
        comp.addPass(new RenderPass(this.scene, this.camera));
        const bloom = new BloomPass(new THREE.Vector2(size.x / 2, size.y / 2), gfx('post') ? 0.55 : 0.42, 0.4, gfx('post') ? 0.92 : 1.0);
        bloom.enabled = q.bloomPass !== 0;
        comp.addPass(bloom);
        const ao = { radius: 16, strength: 0.75, pairs: 6 }; // contact shadows
        comp.addPass(new FinishPass(comp, { scene: this.scene, camera: this.camera, bloom, grade: gfx('post'), ao }));
        await this.#attachLooks(comp);
      } else {
        // Scene target that behaves like the screen: multisampled (the canvas antialiasing), and flagged
        // as an "XR" target so three's materials tone map and sRGB-encode into it as they do on the
        // canvas. Transparent things (fog banks, snow, halos) then blend in display space exactly as
        // without the effect; a plain linear target made the whole image milky. Half float: no sRGB
        // texture format, so the pass reads the encoded values as they are.
        const pr = this.gl.getPixelRatio();
        const rt = new THREE.WebGLRenderTarget(size.x * pr, size.y * pr, { type: THREE.HalfFloatType, samples: 4 });
        rt.texture.colorSpace = THREE.SRGBColorSpace;
        rt.isXRRenderTarget = true;
        comp = new EffectComposer(this.gl, rt);
        comp.renderTarget2.isXRRenderTarget = true; // the clone doesn't keep it, and RenderPass draws into this one
        comp.addPass(new RenderPass(this.scene, this.camera));
      }
      // last pass: high always has it (it fades in and out), medium only with an effect
      const lp = new LightPass({ look: light ? this.lightLook : 'reve', level: q.light });
      lp.always = !q.bloom; // medium: the last pass, the only way to the screen
      lp.mix = light ? 1 : 0;
      lp.enabled = light;
      comp.addPass(lp);
      if (gen !== this.postGen) return (comp.dispose(), lp.dispose());
      comp.setPixelRatio(this.gl.getPixelRatio());
      comp.setSize(size.x, size.y);
      this.composer = comp;
      this.lightPass = lp;
    } catch {
      this.composer = null; // post-processing is a bonus: never break the game
      this.lightPass = null;
    }
  }

  // Final-render looks (/_sdk/fx/looks.js), on the composer (so 'high' only): frost on the frozen lake, heat over the lava,
  // a live oil painting behind the menu, the pause and the end screen (frozen one on a slow device).
  async #attachLooks(comp) {
    try {
      if (!this.looks) {
        this.looks = createLookStack(THREE, this.gl, { quality: this.quality });
        this.fxl = {
          frost: this.looks.add('givre', { amount: 0.55 }),
          heat: this.looks.add('braise', { amount: 0.6 }),
          danger: this.looks.add('fondu', { amount: 1, rate: 0.6 }),
          paint: this.looks.add('huile', {}),
          // menu, pause, end: the same painting, live (a smaller brush: 49 taps instead of 121)
          live: this.looks.add('huile', { live: true, anyTier: true, radius: 3 }),
        };
      }
      this.looks.setQuality(tierOf(this.quality));
      this.looks.attachComposer(comp, { scene: this.scene, camera: this.camera });
    } catch {
      this.looks = null; // looks are a bonus: never break the game
    }
  }

  // light effect: fades out behind the pause / end painting (high), follows the snowman on screen
  #updateLight(view) {
    const lp = this.lightPass;
    if (!lp) return;
    const now = performance.now();
    const dt = Math.min(0.1, (now - (this.lightT || now)) / 1000);
    this.lightT = now;
    const want = this.lightLook !== 'aucun' && !(this.q.bloom && view.moment) ? 1 : 0;
    lp.mix = want > lp.mix ? Math.min(want, lp.mix + dt / 0.5) : Math.max(want, lp.mix - dt / 0.3);
    lp.enabled = lp.mix > 0.001 || lp.always;
    // where the camera keeps the snowman (follow(): camBottom = his feet + pad), so menus and ?voir= views match the run
    let y = 0.2;
    if (Number.isFinite(this.camBottom)) {
      const v = (this.tmpLight ||= new THREE.Vector3()).set(W / 2, 0, this.camBottom - (this.camPad ?? 70)).project(this.camera);
      if (Number.isFinite(v.y)) y = clamp(v.y * 0.5 + 0.5, 0.06, 0.45);
    }
    lp.focusY += (y - lp.focusY) * Math.min(1, dt * 4);
  }

  #updateLooks(view) {
    this.#updateLight(view);
    const f = this.fxl;
    if (!f) return;
    const p = view.sim.p;
    f.frost.to(p.zone === 'lake' && !(p.cocoa > 0) && view.moment !== 'fin' ? 1 : 0, p.zone === 'lake' ? 1.6 : 0.8);
    // heat on the screen edges over the lava field (a bit stronger while he stands on the lava itself)
    f.heat.to(p.zone === 'lava' && !p.dead && view.moment !== 'fin' ? (p.lava ? 1 : 0.75) : 0, p.zone === 'lava' ? 1.2 : 0.9);
    // low snow: the view blurs into a tunnel, frost and drips creep in, a slow heartbeat (on top of the frost / fire, which fade a bit)
    const dg = view.moment ? 0 : view.danger || 0;
    f.danger.set({ rate: dg > 0.72 ? 0.85 : 0.6 }).to(dg, 0.15); // slow, soft heartbeat
    if (view.moment || view.sim?.p?.dead) f.danger.mix = 0; // at once: the frozen painting of the end screen / pause must not keep the grey
    if (dg > 0.3) {
      f.frost.to(Math.min(f.frost.target, 0.6), 0.5);
      f.heat.to(Math.min(f.heat.target, 0.6), 0.5);
    }
    // menu (attract mode), pause and end screen: the same live painting (brush 3) over the world that keeps
    // going; never during the run. A device too slow for it (view.still): a frozen painting for pause / end.
    const painted = view.moment === 'menu' || view.moment === 'pause' || view.moment === 'fin';
    const live = painted && (view.moment === 'menu' || !view.still);
    f.paint.to(painted && !live ? 1 : 0, 0.9);
    f.live.to(live ? 1 : 0, painted ? 0.8 : 0.4);
    // shader warm-up: each look the run may need (ice, lava, low snow, frozen painting) drawn once, far too
    // faint to be seen, instead of compiled in the frame where the snowman walks onto the first lava field
    // (a look already showing is left alone: the warm-up runs again when the quality changes)
    const w = this.warm;
    if (w && !w.done) {
      const looks = [f.frost, f.heat, f.danger, f.paint];
      if (w.raised && !w.raised.target) w.raised.mix = 0;
      w.raised = null;
      const next = looks[w.look];
      if (next && !next.mix && !next.target) (w.raised = next).mix = next.target = 0.002;
      if (w.look < looks.length) w.look++;
    }
  }

  resize() {
    if (this.impact?.drawn) ((this.impact.holding = false), (this.impact.age = Math.max(this.impact.age, IMPACT_HOLD(this.impact.s)))); // a new size clears the canvas: no held picture to keep
    const cw = this.canvas.clientWidth || innerWidth;
    const ch = this.canvas.clientHeight || innerHeight;
    this.cw = cw;
    this.ch = ch;
    const most = this.q?.maxPx ? Math.max(1, Math.sqrt(this.q.maxPx / (cw * ch))) : Infinity;
    const pr = Math.min(window.devicePixelRatio || 1, this.q?.pixel ?? 1, most) * (this.pixelScale || 1);
    this.gl.setPixelRatio(pr);
    this.gl.setSize(cw, ch, false);
    this.composer?.setPixelRatio(pr);
    this.composer?.setSize(cw, ch);
    this.camera.aspect = cw / ch;
    this.pr = pr;
    this.lensDive = -1;
    this.#lens(this.dive || 0);
  }

  /** Camera framing for a dive amount (0: the usual camera, 1: dived on the sled run): pitch, field of view,
   *  distance (the field, plus margins, fits in width and enough ground is visible ahead). The haze stays
   *  that of the usual camera, so the far end of the run is not more veiled when the camera dives. */
  #lens(d) {
    if (d === this.lensDive) return;
    this.lensDive = d;
    const s = d * d * (3 - 2 * d);
    this.pitch = lerp(PITCH, DIVE_PITCH, s);
    this.fov = lerp(FOV, DIVE_FOV, s);
    const ch = this.ch;
    const pr = this.pr;
    // portrait (phone): a wider view (field + ~70 on each side, about a car length), so cars are seen
    // coming like on a desktop screen; blended from aspect 0.9 (squarish) to 0.55 (phone)
    const narrow = Math.max(0, Math.min(1, (0.9 - this.camera.aspect) / 0.35));
    const needW = 352 + 108 * narrow;
    const needL = 820;
    const distOf = (pitch, fov) => {
      const t = Math.tan(((fov / 2) * Math.PI) / 180);
      return Math.max(needW / (2 * t * this.camera.aspect), (needL * Math.sin(pitch)) / (2 * t));
    };
    const tanH = Math.tan(((this.fov / 2) * Math.PI) / 180);
    this.dist = distOf(this.pitch, this.fov);
    const base = d ? distOf(PITCH, FOV) : this.dist;
    this.groundL = (2 * this.dist * tanH) / Math.sin(this.pitch);
    this.camera.fov = this.fov;
    this.camera.near = this.dist * 0.3;
    // a little more haze toward the top of the screen (far ahead), still clear where hazards come in
    this.fogNear = base * 0.92 * BRUME * (this.q?.fogNearK ?? 1);
    this.fogFar = base * 1.85 * (1 + (BRUME - 1) * 0.6) * (this.q?.fogFarK ?? 1);
    this.scene.fog.near = this.fogNear;
    this.scene.fog.far = this.fogFar;
    const farClip = this.q?.farClip ?? 0;
    if (farClip) {
      const k = farClip === 1 ? 1.12 : farClip;
      const topFarOf = (d0, p0, f0) => (d0 * 1.46 * Math.sin(p0)) / Math.sin(Math.max(0.2, p0 - ((f0 / 2) * Math.PI) / 180));
      const normalFar = Math.max(this.fogFar * k, topFarOf(base, PITCH, FOV));
      const diveDist = distOf(DIVE_PITCH, DIVE_FOV);
      const diveFar = Math.max(this.fogFar * k, topFarOf(diveDist, DIVE_PITCH, DIVE_FOV));
      this.lensFar = this.camera.far = lerp(normalFar, diveFar, s);
    } else {
      this.lensFar = this.camera.far = Math.max(this.dist, base) * 3;
    }
    this.camera.updateProjectionMatrix();
    const scale = ch / (2 * tanH) / 1;
    for (const pb of [this.puffs, this.sparks, this.flakes, this.glints, this.fireGlow, this.fireHalo]) {
      pb.points.material.uniforms.uScale.value = scale * pr;
      pb.points.material.uniforms.uCamDist.value = this.dist;
    }
  }

  /** Dive of the camera on the sled run (retour #28): eases in near the entrance, out after the exit. */
  #updateDive(sim, dt) {
    const y = this.followY;
    let on = false;
    if (y != null && sim?.chunk) {
      const i0 = Math.floor(-y / CHUNK);
      for (let i = i0 - 1; i <= i0 + 2 && !on; i++) {
        const z = sim.chunk(i)?.zone;
        if (z?.kind === 'sled' && y < z.y1 + DIVE_IN && y > z.y0) on = true;
      }
      if (sim.p?.sled > 0 && !sim.p.dead) on = true; // rules ≥ 32: as long as he rides the sled
    }
    const target = on ? 1 : 0;
    const d = this.diveSnap ? target : this.dive + (target - this.dive) * (1 - Math.pow(0.955, dt / 16.7));
    this.diveSnap = false;
    this.dive = Math.abs(d - target) < 0.002 ? target : d;
    this.#lens(this.dive);
  }

  /** How much wider the situation wants the view (0: none): a crossing (a roundabout most) or a train line
   *  coming, or a big snowman. Continuous in his position and size, so the target never jumps. */
  #breathWant(sim, p) {
    if (!(p?.w > 0) || p.dead || !sim?.chunk) return 0; // the menu's camera point has no snowman
    let haz = 0;
    const i0 = Math.floor(-p.y / CHUNK);
    for (let i = i0 - 1; i <= i0 + 3; i++) {
      const z = sim.chunk(i)?.zone;
      const k = z?.kind === 'carrefour' ? (z.type === 'rond' ? BREATH.rond : BREATH.cross) : z?.kind === 'train' ? BREATH.train : 0;
      if (!k || (z.kind === 'train' && sim.derailedZones?.has(z.id))) continue; // a derailed line is no danger any more
      const ahead = p.y - z.y1; // > 0: its near edge is still ahead of him
      const past = z.y0 - p.y; // > 0: he is beyond its far edge
      const w = ahead > 0 ? smooth01((BREATH.far - ahead) / (BREATH.far - BREATH.near)) : past > 0 ? smooth01(1 - past / BREATH.after) : 1;
      haz = Math.max(haz, k * w);
    }
    const big = BREATH.big * smooth01((p.w - 120) / 160);
    return Math.min(BREATH.max, haz + big) * (1 - this.dive); // the sled run keeps its own dive framing
  }

  /** The camera breathes: eases (critically damped) toward the zoom the situation wants; out faster than back
   *  in, so a danger is seen early. prefers-reduced-motion: half as much, and slower. */
  #updateBreath(sim, dt) {
    const calm = this.#calm();
    const target = 1 + this.#breathWant(sim, this.followP) * (calm ? 0.5 : 1);
    if (this.breathSnap) {
      this.breathSnap = false;
      // portrait: the snap of follow() counted the pad at the old breath; the same snap, at the new one
      this.camBottom += (this.padBase || 0) * (target - this.breath);
      this.camPad = this.padBase ? this.padBase * target : this.camPad;
      this.breath = target;
      this.breathV = 0;
      return;
    }
    const st = (target > this.breath ? 0.6 : 1.2) * (calm ? 2.5 : 1); // smooth time (s)
    [this.breath, this.breathV] = damp(this.breath, this.breathV, target, st, dt);
  }

  /** prefers-reduced-motion: the camera breathes less, and slower. */
  #calm() {
    this.reduceMq ||= typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    return !!this.reduceMq?.matches;
  }

  /** Lower the internal resolution further (very slow devices). */
  setPixelScale(s) {
    this.pixelScale = s;
    this.resize();
  }

  // ── camera ──
  follow(p, dt, snap = false, dying = false) {
    if (!snap && this.impact?.holding) return; // the held frame: the camera waits too
    // Keep comfortable room below the snowman (extra on portrait/mobile so it sits cleanly above the action buttons).
    const portrait = this.cw && this.ch && this.cw < this.ch;
    // portrait: the pad (room above the action buttons) keeps its size on screen when the camera breathes out
    this.padBase = portrait ? 135 : 0;
    const pad = portrait ? 135 * this.breath : 70;
    this.camPad = pad;
    // practice village (below the start): he walks down, the camera shows what lies below him
    const t = Math.max(0, Math.min(1, (p.y - 470) / 180));
    const below = t * t * (3 - 2 * t) * (portrait ? 330 : 240);
    // look-ahead going forward fast: eats only the move-back room behind him, never the pad under his feet
    const calm = this.#calm();
    const leadTo = p.w > 0 && !dying ? LEAD * (calm ? 0.5 : 1) * (portrait ? 0.5 : 1) * (1 - this.dive) * smooth01((-(p.vy || 0) - 0.26) / 0.26) : 0;
    if (snap) ((this.lead = leadTo), (this.leadV = 0));
    else [this.lead, this.leadV] = damp(this.lead, this.leadV, leadTo, (leadTo > this.lead ? 0.5 : 0.9) * (calm ? 2.5 : 1), dt);
    const feet = p.y + p.h * 0.65 + pad;
    const target = dying ? feet + 60 : Math.max(feet, Math.max(p.y + p.h * 0.65, p.maxProgress + MAX_MOVE_BACK * 0.85) + pad - this.lead) + below;
    this.camBottom = snap ? target : lerp(this.camBottom, target, 1 - Math.pow(0.93, dt / 16.7));
    this.followY = p.y;
    this.followP = p;
    if (snap) this.diveSnap = this.breathSnap = true;
    // Subtle zoom-out when moving faster (continuous momentum, sled, cocoa, or roll)
    const spd = Math.hypot(p.vx || 0, p.vy || 0);
    // dying: the camera slowly pulls back while the death animation plays
    const zTarget = dying ? 1.28 : 1 + clamp((spd - 0.24) / 0.56, 0, 1) * 0.16;
    const rate = dying ? 0.985 : zTarget > this.speedZoom ? 0.94 : 0.965;
    this.speedZoom = snap ? 1 : lerp(this.speedZoom, zTarget, 1 - Math.pow(rate, dt / 16.7));
    if (snap) this.camAlt = 0;
  }

  /** Where a point of the field (x, y, at height h) is on the screen, in CSS pixels (HUD effects). */
  screenOf(x, y, h = 10) {
    const v = (this.tmpScreen ||= new THREE.Vector3()).set(x, h, y).project(this.camera);
    return { x: ((v.x + 1) / 2) * this.cw, y: ((1 - v.y) / 2) * this.ch };
  }

  // ── effects API (same as the 2D renderer) ──
  clearFx() {
    this.fx = [];
    if (this.ballsAway) this.ballsAway.length = 0;
    this.splashes.clear();
    for (const w of this.wrecks || []) this.scene.remove(w.g);
    this.wrecks = [];
    if (this.debris) ((this.debris.live = 0), this.debris.list.forEach((d) => (d.age = d.life)));
    if (this.otherLoose) {
      for (const l of this.otherLoose.values()) this.scene.remove(l.mesh);
      this.otherLoose.clear();
    }
    this.speedZoom = 1;
    this.breath = 1;
    this.breathV = 0;
    this.lead = this.leadV = 0;
    this.zoom = this.zoomAll = undefined;
    this.camAlt = 0;
    this.impact = this.heldPath = this.heldDash = null;
    for (const id of [...this.deathAnims.keys()]) this.#clearDeathAnim(id);
    this.trails.reset();
    for (const t of this.texts) t.sprite.visible = false;
    this.fenceCell = null;
    this.crossPosts?.clear();
  }

  #clearDeathAnim(id) {
    const a = this.deathAnims.get(id);
    if (!a) return;
    if (a.group) this.scene.remove(a.group);
    this.deathAnims.delete(id);
  }

  /** other: somebody else's death (it sinks into the snow after a while, ours stays until the next run).
   *  v: the 'die' event: { vx, vy } the vehicle's velocity, { pvx, pvy } his own, at the impact (px/ms); w: the tick. */
  #spawnDeathAnim(id, x, z, R, cause, v = {}, other = false) {
    this.#clearDeathAnim(id);
    const group = new THREE.Group();
    this.scene.add(group);
    const pieces = [];
    const snowMat = this.kit.snowSmooth;
    const carrotMat = new THREE.MeshStandardMaterial({ color: '#ff7b1c', roughness: 0.55 });
    const woodMat = new THREE.MeshStandardMaterial({ color: '#6b4226', roughness: 0.85 });
    const darkMat = new THREE.MeshStandardMaterial({ color: '#1b2434', roughness: 0.6 });

    if (cause === 'car' || cause === 'train' || cause === 'plow') {
      // Launch high into the air and break apart into spinning 3D pieces. Each piece takes his own velocity,
      // plus the vehicle's (it pushes them along: a slow car still gives a good kick), plus a radial spread:
      // the spray fans out where the vehicle goes, skewed by where he was going. Seeded by the tick and the
      // spot, so it falls the same way for everyone.
      const rnd = G2.seededRand(`burst|${v.w}|${Math.round(x)}|${Math.round(z)}`);
      let cx = v.vx || 0,
        cz = v.vy || 0;
      const cs = Math.hypot(cx, cz);
      if (cs > 1e-6) ((cx /= cs), (cz /= cs));
      else ((cx = rnd() < 0.5 ? 1 : -1), (cz = 0)); // no known vehicle velocity: one side or the other
      const kick = Math.max(0.3, cs);
      const pvx = v.pvx || 0,
        pvz = v.pvy || 0;
      const addPiece = (mesh, r, ox, oy, oz, extraVy = 0) => {
        mesh.position.set(x + ox, Math.max(r, oy), z + oz);
        mesh.castShadow = true;
        group.add(mesh);
        const k = kick * (0.6 + rnd() * 0.7);
        const a = rnd() * TAU,
          s = 0.05 + rnd() * 0.11;
        pieces.push({
          mesh,
          r,
          vx: cx * k + pvx + Math.cos(a) * s,
          vy: 0.32 + rnd() * 0.18 + extraVy,
          vz: cz * k + pvz + Math.sin(a) * s,
          rx: (rnd() - 0.5) * 0.02,
          ry: (rnd() - 0.5) * 0.02,
          rz: (rnd() - 0.5) * 0.02,
          bounces: 0,
        });
      };
      // Torso
      const torso = new THREE.Mesh(this.kit.geo.sphere, snowMat);
      torso.scale.setScalar(R * 0.92);
      addPiece(torso, R * 0.92, 0, R, 0, 0.04);
      // Head with carrot nose + eyes
      const head = new THREE.Group();
      const headBall = new THREE.Mesh(this.kit.geo.sphere, snowMat);
      headBall.scale.setScalar(R * 0.64);
      head.add(headBall);
      const nose = new THREE.Mesh(this.kit.geo.cone, carrotMat);
      nose.scale.set(R * 0.18, R * 0.55, R * 0.18);
      nose.rotation.x = Math.PI / 2;
      nose.position.set(0, 0, R * 0.72);
      head.add(nose);
      for (const sx of [-1, 1]) {
        const eye = new THREE.Mesh(this.kit.geo.sphere, darkMat);
        eye.scale.setScalar(R * 0.1);
        eye.position.set(sx * R * 0.22, R * 0.16, R * 0.56);
        head.add(eye);
      }
      addPiece(head, R * 0.64, 0, R * 2.1, 0, 0.12);
      // Two branch arms
      for (const sx of [-1, 1]) {
        const arm = new THREE.Mesh(this.kit.geo.cyl, woodMat);
        arm.scale.set(R * 0.1, R * 1.1, R * 0.1);
        arm.rotation.z = sx * 1.1;
        addPiece(arm, R * 0.25, sx * R * 0.9, R * 1.4, 0, 0.08);
      }
      // Flying snow chunks
      for (let i = 0; i < 5; i++) {
        const cr = R * (0.25 + rnd() * 0.22);
        const chunk = new THREE.Mesh(this.kit.geo.sphere, snowMat);
        chunk.scale.setScalar(cr);
        addPiece(chunk, cr, (rnd() - 0.5) * R, R * (0.6 + rnd() * 1.2), (rnd() - 0.5) * R, 0.05);
      }
      this.deathAnims.set(id, { cause, group, pieces, x, z, R, age: 0, dur: 2600, smokeAcc: 0, other });
    } else {
      // Burned or melted: shrinking snowman body, a brief puff of smoke / steam at first (no puddle)
      const body = new THREE.Mesh(this.kit.geo.sphere, cause === 'fire' ? new THREE.MeshStandardMaterial({ color: '#c8cdd6', roughness: 0.9 }) : snowMat);
      body.scale.set(R * 1.1, R * 0.85, R * 1.1);
      body.position.set(x, R * 0.65, z);
      group.add(body);
      const nose = new THREE.Mesh(this.kit.geo.cone, carrotMat);
      nose.scale.set(R * 0.18, R * 0.55, R * 0.18);
      nose.rotation.x = Math.PI / 2;
      nose.position.set(x, R * 0.85, z + R * 0.5);
      group.add(nose);
      this.deathAnims.set(id, { cause, group, body, nose, x, z, R, age: 0, dur: 2600, smokeAcc: 0, other });
    }
  }

  #updateDeathAnim(id, a, dt) {
    a.age += dt;
    if (a.other && a.age > OTHER_DEATH_MS) {
      // somebody else's remains sink into the snow, then go
      const k = (a.age - OTHER_DEATH_MS) / 700;
      if (k >= 1) return this.#clearDeathAnim(id);
      a.group.position.y = -k * a.R * 3;
    }
    if (a.pieces) {
      for (const pc of a.pieces) {
        pc.mesh.position.x += pc.vx * dt;
        pc.mesh.position.z += pc.vz * dt;
        pc.mesh.position.y += pc.vy * dt;
        pc.vy -= 0.00075 * dt;
        pc.mesh.rotation.x += pc.rx * dt;
        pc.mesh.rotation.y += pc.ry * dt;
        pc.mesh.rotation.z += pc.rz * dt;
        if (pc.mesh.position.y <= pc.r) {
          pc.mesh.position.y = pc.r;
          if (Math.abs(pc.vy) > 0.06 && pc.bounces < 3) {
            pc.vy = -pc.vy * 0.42;
            pc.vx *= 0.68;
            pc.vz *= 0.68;
            pc.bounces++;
            this.burst(pc.mesh.position.x, pc.mesh.position.z, 5, { color: [1, 1, 1], speed: 0.09, size: pc.r * 0.45, life: 450, up: 0.08 });
          } else {
            pc.vy = 0;
            pc.vx *= 0.85;
            pc.vz *= 0.85;
            pc.rx *= 0.85;
            pc.ry *= 0.85;
            pc.rz *= 0.85;
          }
        } else if (a.age < 1100 && Math.random() < 0.28) {
          this.fx.push({
            x: pc.mesh.position.x,
            y: pc.mesh.position.y,
            z: pc.mesh.position.z,
            vx: 0,
            vz: 0,
            vy: 0.02,
            age: 0,
            life: 380,
            size: 3.5,
            color: [1, 1, 1],
            add: false,
            drag: 0.94,
            grow: 1.2,
            alpha: 0.8,
          });
        }
      }
    } else if (a.body) {
      const k = clamp(a.age / 1200, 0, 1);
      const flat = 1 - k * 0.88;
      a.body.scale.set(a.R * (1.1 + k * 0.7), Math.max(0.4, a.R * 0.85 * flat), a.R * (1.1 + k * 0.7));
      a.body.position.y = Math.max(0.4, a.R * 0.65 * flat);
      a.nose.position.y = Math.max(1.8, a.R * 0.85 * flat);
      a.smokeAcc += dt;
      if (a.cause === 'fire' && a.age < 350 && a.smokeAcc > 90) {
        a.smokeAcc = 0;
        // Thick rising smoke + steam + occasional ember
        this.fx.push({
          x: a.x + (Math.random() - 0.5) * a.R * 1.1,
          y: 4 + Math.random() * 6,
          z: a.z + (Math.random() - 0.5) * a.R * 1.1,
          vx: (Math.random() - 0.5) * 0.025,
          vz: (Math.random() - 0.5) * 0.025,
          vy: 0.065 + Math.random() * 0.04,
          age: 0,
          life: 1150,
          size: 9 + Math.random() * 7,
          color: Math.random() < 0.6 ? [0.42, 0.46, 0.52] : [0.76, 0.8, 0.86],
          add: false,
          drag: 0.985,
          grow: 2.1,
          alpha: 0.68,
        });
        if (Math.random() < 0.45) {
          this.fx.push({
            x: a.x + (Math.random() - 0.5) * a.R * 0.9,
            y: 4,
            z: a.z + (Math.random() - 0.5) * a.R * 0.9,
            vx: (Math.random() - 0.5) * 0.04,
            vz: (Math.random() - 0.5) * 0.04,
            vy: 0.09 + Math.random() * 0.05,
            age: 0,
            life: 620,
            size: 2.8,
            color: [1, 0.48, 0.08],
            add: true,
            drag: 0.97,
            grow: 0,
            alpha: 0.95,
          });
        }
      } else if (a.cause !== 'fire' && a.age < 350 && a.smokeAcc > 140) {
        a.smokeAcc = 0;
        this.fx.push({
          x: a.x + (Math.random() - 0.5) * a.R * 1.2,
          y: 3,
          z: a.z + (Math.random() - 0.5) * a.R * 1.2,
          vx: (Math.random() - 0.5) * 0.015,
          vz: (Math.random() - 0.5) * 0.015,
          vy: 0.04,
          age: 0,
          life: 850,
          size: 8 + Math.random() * 5,
          color: [0.82, 0.92, 1],
          add: false,
          drag: 0.98,
          grow: 1.6,
          alpha: 0.45,
        });
      }
    }
  }

  /** Effects of simulation events. opt.other: somebody else's (live player, see client/live.js):
   *  same effects at his position, but no screen shake, no numbers, lighter prints in the snow. */
  onEvents(events, sim, opt = {}) {
    const other = !!opt.other;
    const quake = (v) => {
      if (!other) this.shake = Math.max(this.shake, v);
    };
    const num = (x, z, str, color, big) => {
      if (!other) this.text(x, z, str, color, big);
    };
    for (const e of events) {
      // a shot that ends on the snowman (eaten, burning him) leaves no splash on the ground (#updateBalls);
      // the others' events are about their own copy of the world, not the balls drawn here
      if ((e.k === 'snow' || e.k === 'fire') && !other) (this.ballsAway ||= []).push(e.x, e.y);
      if (!other && (e.k === 'car' || e.k === 'truck' || e.k === 'plow' || e.k === 'train')) this.#impact(e, sim);
      if (e.k === 'snow') {
        this.burst(e.x, e.y, 9, { color: [1, 1, 1], speed: 0.09, size: 4 + 6 * e.s, life: 520, up: 0.12 });
        num(e.x, e.y, '+' + Math.max(1, Math.round(e.v)), '#2b7bd6');
      } else if (e.k === 'fire') {
        this.burst(e.x, e.y, 10, { color: [1, 0.72, 0.12], speed: 0.13, size: 3 + 4 * e.s, life: 420, add: true, up: 0.1 });
        this.burst(e.x, e.y, 8, { color: [1, 0.3, 0.04], speed: 0.1, size: 4 + 5 * e.s, life: 520, add: true, up: 0.12 });
        this.burst(e.x, e.y, 3, { color: [0.82, 0.86, 0.92], speed: 0.04, size: 6 + 5 * e.s, life: 420, grow: 1.1, up: 0.08, alpha: 0.4 }); // a brief puff, nothing lingering
        num(e.x, e.y, '−' + Math.max(1, Math.round(-e.v)), '#e63946');
      } else if (e.k === 'pick' && e.kind === 'mound') {
        this.burst(e.x, e.y, 26, { color: [1, 1, 1], speed: 0.13, size: 4 + Math.random() * 5, life: 800, up: 0.2, drag: 0.93 });
        this.burst(e.x, e.y, 10, { color: [0.7, 0.9, 1], speed: 0.1, size: 2.5, life: 600, add: true, up: 0.15 });
        num(e.x, e.y, '+' + e.v, '#2b7bd6', 1.15);
      } else if (e.k === 'belt') {
        this.burst(e.x, e.y, 5, { color: [1, 0.85, 0.3], speed: 0.06, size: 2, life: 300, add: true, up: 0.06 });
      } else if (e.k === 'lava') {
        this.burst(e.x, e.y, 14, { color: [0.9, 0.93, 0.97], speed: 0.05, size: 7 + Math.random() * 4, life: 1000, grow: 1.8, up: 0.1, alpha: 0.55 });
        this.burst(e.x, e.y, 10, { color: [1, 0.5, 0.08], speed: 0.1, size: 2, life: 400, add: true, up: 0.12 });
      } else if (e.k === 'pick') {
        if (e.kind === 'flake') this.burst(e.x, e.y, 8, { color: [1, 0.82, 0.25], speed: 0.1, size: 2.5, life: 450, add: true, up: 0.12 });
        else {
          const c = e.kind === 'gold' ? [1, 0.8, 0.2] : e.kind === 'magnet' ? [0.4, 0.7, 1] : e.kind === 'scarf' ? [1, 0.4, 0.35] : [1, 0.7, 0.45];
          this.burst(e.x, e.y, e.kind === 'gold' ? 34 : 20, { color: c, speed: 0.16, size: 3 + Math.random() * 3, life: 800, add: true, up: 0.2, drag: 0.94 });
          // no « Carotte dorée ! » text: the carrot and its « +10 » flakes fly to the HUD (objets.js)
        }
      } else if (e.k === 'deflect') {
        // the fireball bounces off the magic scarf
        if (!other) (this.ballsAway ||= []).push(e.x, e.y); // it flies away: no splash (#updateBalls)
        for (let i = 0; i < 12; i++)
          this.fx.push({
            x: e.x,
            y: 10,
            z: e.y,
            vx: e.vx * 1.6 + (Math.random() - 0.5) * 0.12,
            vz: e.vy * 1.6 + (Math.random() - 0.5) * 0.12,
            vy: 0.04,
            age: 0,
            life: 420,
            size: 3 + Math.random() * 3,
            color: [1, 0.55, 0.1],
            add: true,
            drag: 0.95,
            grow: 0,
            alpha: 1,
          });
        this.burst(e.x, e.y, 6, { color: [1, 0.9, 0.5], speed: 0.06, size: 3, life: 300, add: true, up: 0.1 });
      } else if (e.k === 'dash') {
        this.burst(e.x, e.y, 22, { color: [1, 1, 1], speed: 0.18, size: 4 + Math.random() * 5, life: 620, drag: 0.92, up: 0.16 });
        this.burst(e.x, e.y, 10, { color: [0.65, 0.9, 1], speed: 0.15, size: 2.5 + Math.random() * 2.5, life: 520, add: true, drag: 0.94, up: 0.18 });
      } else if (e.k === 'rollSmash') {
        if (e.what === 'fire' && !other) (this.ballsAway ||= []).push(e.x, e.y); // a roll blows the fireball out: no scorch
        const heavy = e.what === 'car' || e.what === 'train' || e.what === 'plow' || e.what === 'salt' || e.what === 'house';
        if (heavy) quake(6);
        this.burst(e.x, e.y, heavy ? 34 : 20, {
          color: [1, 1, 1],
          speed: heavy ? 0.24 : 0.17,
          size: (heavy ? 5 : 4) + Math.random() * 5,
          life: heavy ? 860 : 620,
          drag: 0.92,
          up: heavy ? 0.28 : 0.18,
        });
        this.burst(e.x, e.y, heavy ? 16 : 9, {
          color: [0.68, 0.92, 1],
          speed: heavy ? 0.2 : 0.14,
          size: 2.5 + Math.random() * 3,
          life: 650,
          add: true,
          drag: 0.94,
          up: 0.22,
        });
        if (e.what === 'car' || e.what === 'train' || e.what === 'plow') this.text(e.x, e.y, t('fx.poof'), '#2b7bd6', 1.25);
      } else if (e.k === 'pile') {
        this.burst(e.x, e.y, 18, { color: [1, 1, 1], speed: 0.12, size: 4 + Math.random() * 4, life: 700, up: 0.2, drag: 0.93 });
        this.text(e.x, e.y, t('fx.snow'), '#2b7bd6', 1);
      } else if (e.k === 'wave') {
        this.burst(e.x, e.y, 24, { color: [1, 1, 1], speed: 0.14, size: 4 + Math.random() * 5, life: 800, up: 0.15, drag: 0.94 });
        this.text(e.x, e.y, t('fx.wave'), '#2b7bd6', 1.1);
      } else if (e.k === 'plow' || e.k === 'truck') {
        quake(e.k === 'plow' ? 12 : 6);
        this.burst(e.x, e.y, 26, { color: [1, 1, 1], speed: 0.2, size: 4 + Math.random() * 5, life: 800, drag: 0.94, up: 0.25 });
        this.text(e.x, e.y, t(e.k === 'plow' ? 'fx.boom' : 'fx.ouch'), '#ff6b00', 1.3);
      } else if (e.k === 'salt') {
        this.burst(e.x, e.y, 10, { color: [0.75, 0.85, 0.95], speed: 0.05, size: 6 + Math.random() * 4, life: 900, grow: 1.5, up: 0.08, alpha: 0.6 });
        this.text(e.x, e.y, t('fx.salt'), '#3d5a80', 1.1);
      } else if (e.k === 'woof') {
        this.text(e.x, e.y, t('fx.woof'), '#8b5a2b', 1.2);
      } else if (e.k === 'roar') {
        // rules ≥ 52: the grizzly stands up (the tell)
        quake(4);
        this.burst(e.x, e.y, 18, { color: [1, 1, 1], speed: 0.16, size: 3 + Math.random() * 4, life: 700, drag: 0.92, up: 0.1 });
        this.text(e.x, e.y - 20, t('fx.roar'), '#5b3b24', 1.5);
      } else if (e.k === 'maul') {
        quake(10);
        this.burst(e.x, e.y, 26, { color: [1, 1, 1], speed: 0.2, size: 4 + Math.random() * 5, life: 800, drag: 0.93, up: 0.25 });
        this.text(e.x, e.y - 24, t('fx.maul'), '#c1121f', 1.4);
        num(e.x, e.y, '−' + -e.v, '#e63946');
      } else if (e.k === 'dog') {
        // rules ≥ 51 the dog keeps biting (e.n: which bite): a smaller puff on the next bites
        const first = !(e.n > 1);
        this.burst(e.x, e.y, first ? 16 : 9, { color: [1, 1, 1], speed: first ? 0.14 : 0.1, size: 3 + Math.random() * 4, life: 600, drag: 0.93, up: 0.15 });
        num(e.x, e.y, '−' + -e.v, '#e63946');
      } else if (e.k === 'splash') {
        this.burst(e.x, e.y, 16, { color: [0.7, 0.85, 1], speed: 0.12, size: 3 + Math.random() * 3, life: 600, up: 0.2, drag: 0.94 });
      } else if (e.k === 'gate') {
        this.burst(e.x, e.y, 16, { color: [1, 0.85, 0.3], speed: 0.12, size: 3, life: 600, add: true, up: 0.15 });
        num(e.x, e.y, '+' + e.v, '#2b7bd6');
        if (e.boost) this.text(e.x, e.y - 30, t('fx.faster'), '#2b7bd6', 1.1); // rules ≥ 32: on the sled
      } else if (e.k === 'sledOn' || e.k === 'sledOff') {
        // rules ≥ 32: climbs on the sled / gets off
        this.burst(e.x, e.y, e.k === 'sledOn' ? 20 : 12, { color: [1, 1, 1], speed: 0.12, size: 3 + Math.random() * 4, life: 600, drag: 0.93, up: 0.12 });
        if (other && opt.id) this.#otherSledEvent(opt.id, e, opt.r || 13);
      } else if (e.k === 'summit') {
        this.burst(e.x, e.y, 22, { color: [1, 1, 1], speed: 0.12, size: 4 + Math.random() * 4, life: 800, up: 0.3, drag: 0.93 });
        num(e.x, e.y, '+' + e.v, '#2b7bd6');
      } else if (e.k === 'treeSnow') {
        this.burst(e.x, e.y, 28, { color: [1, 1, 1], speed: 0.1, size: 4 + Math.random() * 5, life: 900, up: 0.02, drag: 0.95 });
        num(e.x, e.y, '+' + e.v, '#2b7bd6');
      } else if (e.k === 'train') {
        quake(14);
        this.burst(e.x, e.y, 34, { color: [1, 1, 1], speed: 0.24, size: 4 + Math.random() * 5, life: 900, drag: 0.93, up: 0.3 });
        this.text(e.x, e.y, t('fx.choo'), '#c1121f', 1.5);
      } else if (e.k === 'jump') {
        this.burst(e.x, e.y, 8, { color: [1, 1, 1], speed: 0.07, size: 3 + Math.random() * 3, life: 360, up: 0.05 });
      } else if (e.k === 'land') {
        // he lands and packs the snow: a puff and a round print
        const R = (e.w || 60) * 0.25;
        this.burst(e.x, e.y, 14, { color: [1, 1, 1], speed: 0.12, size: 3 + Math.random() * 4, life: 520, drag: 0.92, up: 0.06 });
        this.trails.gain = other ? OTHER_TRAIL : 1;
        this.trails.stamp(e.x, e.y, R * 1.45, 0.55, 1, 0);
        this.trails.gain = 1;
      } else if (e.k === 'bump') {
        this.burst(e.x, e.y, 6, { color: [1, 1, 1], speed: 0.08, size: 3 + Math.random() * 3, life: 380, up: 0.1 });
      } else if (e.k === 'collapse') {
        // rules ≥ 33 (retour 41): the house / chalet a roll went through collapses in a cloud of snow
        quake(e.what === 'house' ? 10 : 6);
        this.#wreckAnim(e);
      } else if (e.k === 'baleFlat') {
        // rules ≥ 49: a vehicle bursts a hay bale (it lies flat for the run, #updateBarriers)
        this.burst(e.x, e.y, 30, { color: [0.91, 0.75, 0.35], speed: 0.18, size: 2 + Math.random() * 3, life: 1000, drag: 0.93, up: 0.24 });
        this.burst(e.x, e.y, 10, { color: [1, 1, 1], speed: 0.12, size: 4 + Math.random() * 4, life: 700, drag: 0.93, up: 0.18 });
      } else if (e.k === 'bale' || e.k === 'baleHit') {
        this.burst(e.x, e.y, e.k === 'bale' ? 8 : 5, { color: [0.91, 0.75, 0.35], speed: 0.07, size: 2 + Math.random() * 2, life: 500, drag: 0.93, up: 0.14 });
      } else if (e.k === 'break') {
        quake(6);
        const c = e.kind === 'fence' ? [1, 0.48, 0.1] : [0.91, 0.72, 0.29];
        this.burst(e.x, e.y, 22, { color: c, speed: 0.2, size: 3 + Math.random() * 4, life: 900, drag: 0.93, up: 0.22 });
        this.burst(e.x, e.y, 14, { color: [1, 1, 1], speed: 0.14, size: 4 + Math.random() * 5, life: 700, drag: 0.93, up: 0.2 });
        this.text(e.x, e.y, t('fx.crack'), '#ff6b00', 1.3);
      } else if (e.k === 'pop') {
        if (e.kind === 0) this.burst(e.x, e.y, 6, { color: [1, 1, 1], speed: 0.08, size: 3 + 5 * e.s, life: 400, up: 0.1 });
        else {
          this.burst(e.x, e.y, 8, { color: [1, 0.5, 0.06], speed: 0.1, size: 2 + 3 * e.s, life: 340, add: true, up: 0.08 });
          this.burst(e.x, e.y, 4, { color: [0.4, 0.4, 0.44], speed: 0.03, size: 5 + 4 * e.s, life: 900, grow: 1.8, up: 0.06, alpha: 0.45 });
        }
      } else if (e.k === 'car') {
        quake(e.life > 0 ? 7 : 12);
        this.burst(e.x, e.y, 26, { color: [1, 1, 1], speed: 0.2, size: 4 + Math.random() * 5, life: 800, drag: 0.94, up: 0.25 });
        this.text(e.x, e.y, t('fx.bam'), '#ff6b00', 1.4);
      } else if (e.k === 'die') {
        const hit = e.cause === 'car' || e.cause === 'train' || e.cause === 'plow';
        quake(hit ? 16 : 10);
        const R = Math.max(14, playerSize(Math.max(other ? 0 : sim.p.life, 40)).w * 0.25);
        this.#spawnDeathAnim(other ? opt.id : 'me', e.x, e.y, R, e.cause || 'melt', { ...e, w: sim.w }, other);
        if (e.cause === 'fire') {
          this.burst(e.x, e.y, 8, { color: [0.45, 0.48, 0.54], speed: 0.1, size: R * 0.5, life: 700, grow: 1.4, up: 0.14, alpha: 0.55 }); // short, not continuous
          this.burst(e.x, e.y, 18, { color: [1, 0.45, 0.08], speed: 0.14, size: 4, life: 700, add: true, up: 0.18 });
        } else {
          // hit by a vehicle: the snow cloud drifts with the pieces (half the vehicle's velocity plus his own)
          const dx = hit ? 0.5 * (e.vx || 0) + (e.pvx || 0) : 0,
            dz = hit ? 0.5 * (e.vy || 0) + (e.pvy || 0) : 0;
          this.burst(e.x, e.y, 40, { color: [1, 1, 1], speed: 0.24, size: R * 0.36, life: 1300, drag: 0.93, up: 0.32, vx: dx, vz: dz });
          this.burst(e.x, e.y, 16, { color: [0.7, 0.85, 1], speed: 0.1, size: R * 0.5, life: 1500, grow: 1.4, up: 0.05, alpha: 0.6 });
        }
      }
    }
  }

  /** Our snowman hit by a vehicle (e: its sim event): the impact frame (see IMPACT_HOLD). */
  #impact(e, sim) {
    const s = e.life > 0 ? (e.k === 'car' || e.k === 'truck' ? 0.6 : 0.8) : 1;
    if (this.impact && this.impact.s > s) return; // a weaker hit right after a stronger one: the stronger one goes on
    const c = e.k === 'car' ? e : sim.lastCause || {};
    const v = Math.hypot(c.vx || 0, c.vy || 0);
    const calm = !!reducedMotion?.matches; // no punch
    this.impact = { s, age: 0, drawn: false, dx: v ? c.vx / v : 0, dz: v ? (c.vy || 0) / v : 0, punch: calm ? 0 : s };
  }

  /** Time of the impact frame, once its picture is drawn. True while the picture holds. */
  #stepImpact(dt) {
    const im = this.impact;
    if (!im?.drawn) return false;
    im.age += dt;
    const after = im.age - IMPACT_HOLD(im.s);
    // it holds until the frame nearest the end (the held picture shows from the frame before the first step)
    im.holding = after + dt / 2 < 0;
    if (im.holding) return true;
    if (after > IMPACT_PUNCH_MS) this.impact = null;
    return false;
  }

  /** The camera punch of the impact frame, 1 → 0 (eased back after the hold). */
  #punch() {
    const im = this.impact;
    if (!im?.punch) return 0;
    const u = Math.max(0, im.age - IMPACT_HOLD(im.s)) / IMPACT_PUNCH_MS;
    return u >= 1 ? 0 : im.punch * (1 - u) ** 3;
  }

  burst(x, z, n, o) {
    if (this.fx.length > 1400) return;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU;
      const v = o.speed * (0.3 + Math.random() * 0.9);
      this.fx.push({
        x,
        y: 6 + Math.random() * 8,
        z,
        vx: Math.cos(a) * v + (o.vx || 0),
        vz: Math.sin(a) * v + (o.vz || 0),
        vy: (o.up || 0) * (0.5 + Math.random()),
        age: 0,
        life: o.life * (0.6 + Math.random() * 0.6),
        size: o.size * (0.6 + Math.random() * 0.7),
        color: o.color,
        add: !!o.add,
        drag: o.drag || 0.96,
        grow: o.grow || 0,
        alpha: o.alpha ?? 0.95,
      });
    }
  }

  text(x, z, str, color, big = 1) {
    // Feedback #69: no floating onomatopoeia/text popups (visual & audio feedback is already clear)
    return;
    const m = /^([+−])(\d+)$/.exec(str);
    if (m) {
      for (const t of this.texts) {
        if (t.sprite.visible && t.sign === m[1] && t.age < 350 && Math.abs(t.x - x) < 70 && Math.abs(t.z - z) < 70) {
          t.n += +m[2];
          t.age = 0;
          t.x = x;
          t.z = z;
          setLabel(t.sprite, m[1] + t.n, null, 'rgba(0,0,0,0)', 56);
          t.sprite.material.color.set(color);
          return;
        }
      }
    }
    let t = this.texts.find((q) => !q.sprite.visible);
    if (!t) {
      if (this.texts.length > 16) return;
      const sprite = makeLabel(16);
      sprite.material = new THREE.SpriteMaterial({ depthTest: false, depthWrite: false, transparent: true });
      this.scene.add(sprite);
      t = { sprite };
      this.texts.push(t);
    }
    Object.assign(t, { x, z, age: 0, sign: m?.[1], n: m ? +m[2] : 0, big });
    t.sprite.userData.h = 18 * big;
    t.sprite.userData.text = null;
    setLabel(t.sprite, str, null, 'rgba(0,0,0,0)', 56);
    t.sprite.material.color.set(color);
    t.sprite.visible = true;
  }

  foot() {} // the trails texture records every move (see trails.js)

  update(dt) {
    if (this.#stepImpact(dt)) return; // the held frame: nothing of the picture moves
    this.time += dt;
    for (const [id, a] of this.deathAnims) this.#updateDeathAnim(id, a, dt);
    if (this.wrecks?.length || this.debris?.live) this.#stepWrecks(dt);
    // stepped and the dead ones dropped in place (no new array every frame)
    const fx = this.fx;
    let w = 0;
    for (let i = 0; i < fx.length; i++) {
      const p = fx[i];
      stepParticle(p, dt);
      if (p.age < p.life) fx[w++] = p;
    }
    fx.length = w;
    this.splashes.update(dt);
    for (const t of this.texts) {
      if (!t.sprite.visible) continue;
      t.age += dt;
      if (t.age > 900) t.sprite.visible = false;
    }
    this.shake = Math.max(0, this.shake - dt * 0.03);
  }

  /** Ready to play: the shader warm-up is over (the Play button waits for it, main.js). */
  get ready() {
    return Boolean(this.warm?.done);
  }

  /** Shader warm-up, over the first frames (again after a quality change): one map piece of every kind
   *  (lava, workshop, train, river…), every hazard and pickup are built far behind the camera and drawn
   *  through the normal pipeline, frustum culling off (the GPU clips them: nothing shows). Their shader
   *  programs (and shadow-depth variants) are compiled and their shared textures uploaded now, at load,
   *  instead of in the frame where the first lava field comes into view. The programs stay cached
   *  (the samples' materials are never disposed, only their own geometries). */
  #warmStep(sim) {
    const w = this.warm;
    if (w?.done) return;
    const post = this.q.bloom || (this.q.light && this.lightLook !== 'aucun');
    if (post && !this.composer && (this.warmWait = (this.warmWait || 0) + 1) < 600) return; // wait for the composer (its render target changes the programs), not forever
    if (w?.group) {
      this.scene.remove(w.group);
      w.group.traverse((o) => (o.userData.ownGeo && o.geometry.dispose(), o.material?.userData?.own && o.material.map?.dispose())); // (sign materials kept: their programs stay cached)
      w.group = null;
    }
    if (!w) return void (this.warm = { queue: this.#warmSamples(sim), group: null, done: false, look: 0 });
    const next = w.queue.shift();
    if (!next) return void (w.done = true);
    const group = new THREE.Group();
    group.position.set(W / 2, 0, 1e5); // behind the camera, beyond everything
    try {
      for (const make of next) group.add(make());
    } catch {
      return; // a sample that cannot be built here: skipped (warm-up only, never fatal)
    }
    group.traverse((o) => ((o.frustumCulled = false), (o.visible = true)));
    this.scene.add(group);
    w.group = group;
  }

  /** What #warmStep builds, one list of builders per frame: a zone of each kind (one per frame, they are
   *  the heavy ones), then the hazards, pickups and barriers together. */
  #warmSamples(sim) {
    const kit = this.kit;
    const zones = new Map();
    const hazards = new Map();
    const pickups = new Map();
    const barriers = new Map(); // a hay bale and a snow fence (its net: a program of its own)
    const signs = new Map(); // a decoration sign of each kind: its materials, and the fonts of its painting
    const seeds = [sim.seed, 'chauffe:1', 'chauffe:2', 'chauffe:3'];
    for (const seed of seeds) {
      for (let i = 1; i < 90 && zones.size < 8; i++) {
        const c = seed === sim.seed ? sim.chunk(i) : generateChunk(seed, i, sim.rules);
        if (this.quality !== 'low') for (const sg of signsOf(seed, c)) if (!signs.has(sg.kind)) signs.set(sg.kind, sg);
        if (c.zone && c.zone.kind !== 'carrefour' && !zones.has(c.zone.kind)) zones.set(c.zone.kind, c.zone);
        for (const h of c.hazards || []) if (!hazards.has(h.kind)) hazards.set(h.kind, h);
        for (const it of c.pickups || []) if (it.kind !== 'mound' && !pickups.has(it.kind)) pickups.set(it.kind, it);
        for (const b of c.barriers || []) if (!barriers.has(b.kind)) barriers.set(b.kind, b);
      }
      if (zones.size >= 8) break;
    }
    const at0 = (o) => ({ ...o, x: o.x ?? 0, y: 0 });
    const list = [...zones.values()].map((z) => [() => buildZone(kit, z).root]);
    const small = [];
    for (const h of hazards.values()) small.push(() => buildHazard(kit, { ...h, y: h.y ?? 0 }, { plowLo: Boolean(this.q?.plowLo) }).root);
    for (const it of pickups.values())
      small.push(() => {
        const v = buildPickup(kit, at0(it));
        if (gfx('pickup')) G2.upgradePickup(kit, v, HALO[it.kind], it.kind);
        return v.root;
      });
    const anyBarrier = barriers.values().next().value;
    if (anyBarrier && !barriers.has('fence')) barriers.set('fence', { ...anyBarrier, kind: 'fence' });
    for (const b of barriers.values()) small.push(() => (gfx('barrier') ? G2.buildBarrier2(kit, b) : buildBarrier(kit, b)).root);
    for (const fire of [false, true])
      small.push(() => {
        const v = buildCannon(kit, fire, 1);
        if (gfx('cannon')) G2.upgradeCannon(kit, v, fire);
        mergeCannon(v, false, this.cannonGeo);
        return v.root;
      });
    if (this.quality !== 'low') small.push(() => this.decor.sample());
    if (sim.shops) small.push(() => (this.shopLayer ||= new ShopLayer(this)).sample());
    if (small.length) list.push(small);
    for (const sg of signs.values()) list.push([() => buildSignDecor(kit, sg.kind, 0, 0, sg.txt).root]);
    // rules ≥ 23: the road crossings (their materials, the sign and lamp textures), one per frame
    if (sim.rules >= 23) {
      const base = { biais: false, centre: null, main: 'A', phase: 0, gift: 'scarf' };
      for (const sp of [
        { type: 'rond', centre: 'sapin' },
        { type: 'rond', centre: 'fontaine' },
        { type: 'rond', centre: 'statue' },
        { type: 'feux', biais: true },
        { type: 'stop' },
      ]) {
        if (this.trails) (kit.roadTrailMat ||= roadTrailMaterial(this.trails)).visible = (this.q?.roadTrail ?? 1) !== 0;
        list.push([() => buildZone(kit, makeCrossing({ ...base, ...sp }, 0)).root]);
      }
    }
    if (sim.rules >= 33) list.push([() => this.#wreckSample()]); // rules ≥ 33: the wrecks (retour 41)
    // fall markers: the batch's materials (vertex colours, with and without the knitted scarf texture)
    list.push([
      () => {
        const parts = [];
        const skins = [
          'o:bonnet.classique.carotte.branches.charbon.neige',
          'o:chapka.sapin.carotte.moufles.charbon.neige',
          'o:roi.or.carotte.lanterne.charbon.neige',
          'o:pirate.pirate.piment.balai.etoiles.coeurs',
        ];
        skins.forEach((skin, k) =>
          parts.push(...G2.drain(buildFallMarker(kit, { x: 0, y: 0, skin, score: k, u: 'chauffe' + k, warm: true }, 'chauffe')).parts),
        );
        return this.#falls().sample(parts);
      },
    ]);
    return list;
  }

  /** A piece built ahead, out of view: on a later frame it is drawn once with frustum culling off (the
   *  GPU clips it, nothing shows), so its vertex buffers and textures go to the GPU then, and not in the
   *  frame it comes into view (three.js uploads lazily, on the first draw). One piece at a time, a few of its
   *  meshes per frame (UPLOAD_BYTES). */
  upload(root) {
    (this.uploads ||= []).push({ root, n: this.drawN });
  }
  #uploadBegin() {
    const q = this.uploads;
    while (q?.length && !q[0].root.parent) q.shift(); // dropped meanwhile
    if (!q?.length || q[0].n >= this.drawN) return null;
    const u = q[0];
    if (!u.list) {
      u.list = [];
      u.root.traverse((o) => o.frustumCulled && (o.isMesh || o.isPoints || o.isLine) && u.list.push(o));
    }
    const out = [];
    for (let bytes = 0; u.list.length && bytes < UPLOAD_BYTES;) {
      const o = u.list.pop();
      for (const k in o.geometry.attributes) bytes += o.geometry.attributes[k].array?.byteLength || 0;
      o.frustumCulled = false;
      out.push(o);
    }
    if (!u.list.length) q.shift();
    return out;
  }

  /** Runs an emitter for `ms` (as if it had been there all along): its particles are spread out and
   *  aged like on screen. Only for things built ahead, out of view. In small steps (a build job). */
  *#prewarm(emit, ms) {
    const dt = 1000 / 60;
    const fx = []; // its own, added to the live ones at the end (those go on meanwhile)
    let dead = 0; // dropped as soon as they die instead of being stepped to the end (same result)
    let k = 0;
    for (let t = 0; t < ms && this.fx.length + fx.length + dead < 1000; t += dt) {
      if (++k % 24 === 0) yield;
      const live = this.fx;
      this.fx = fx;
      try {
        emit(dt, t);
      } finally {
        this.fx = live;
      }
      let w = 0;
      for (let i = 0; i < fx.length; i++) {
        const p = fx[i];
        stepParticle(p, dt);
        if (p.age < p.life) fx[w++] = p;
      }
      dead += fx.length - w;
      fx.length = w;
    }
    for (const p of fx) this.fx.push(p);
  }

  // ── frame ──
  draw(view) {
    // the impact frame: the picture of the hit stays on the canvas while it holds (the world goes on)
    if (this.impact && !this.impact.drawn) this.impact.drawn = true;
    else if (this.impact?.holding) {
      // the grooves of the held ticks are drawn with the next picture
      if (view.me?.path?.length) ((this.heldPath ||= []).push(...view.me.path), (this.heldDash ||= []).push(...(view.me.dashPath || [])));
      this.lastTime = view.time; // the camera's eases (breath, dive, height) wait too: no catch-up step after the hold
      return;
    }
    if (this.heldPath && view.me) {
      view.me.path = this.heldPath.concat(view.me.path || []);
      view.me.dashPath = this.heldDash.concat(view.me.dashPath || []);
    }
    this.heldPath = this.heldDash = null;
    this.drawN = (this.drawN || 0) + 1;
    this.drawAt = P0();
    const sim = view.sim;
    this.#warmStep(sim);
    const time = view.time; // the device's clock: frame steps, particles, the players' own animations
    const wt = view.wtime ?? time; // the world clock (sim.t): everything of the world that moves
    this.wt = wt;
    this.lastDt = Math.min(100, time - (this.lastTime ?? time)) || 16;
    this.lastTime = time;
    gfxTime.value = shaderMs(wt) / 1000;
    this.fireballs.material.uniforms.uTime.value = shaderMs(wt);
    // camera (with subtle dynamic zoom-out when moving fast; dived on the sled run; follows high spring bounces)
    this.#updateDive(sim, this.lastDt);
    this.#updateBreath(sim, this.lastDt);
    const PITCH = this.pitch;
    const meAlt =
      !sim.p.dead && sim.p.air > 0 && sim.p.airMax > 0
        ? Math.sin((1 - sim.p.air / sim.p.airMax) * Math.PI) * airLiftScale(sim.p, sim.rules) * Math.max(38, sim.p.w * 0.33 * 1.65)
        : 0;
    const altTarget = meAlt > 50 ? (meAlt - 50) * 0.72 : 0; // rules ≥ 35 (B18): camera follows height on high spring bounces
    const altRate = altTarget > (this.camAlt || 0) ? 0.84 : 0.9;
    this.camAlt = lerp(this.camAlt || 0, altTarget, 1 - Math.pow(altRate, this.lastDt / 16.7));
    if (this.camAlt < 0.2) this.camAlt = 0;
    const altZoom = 1 + clamp(this.camAlt / 130, 0, 1) * 0.26;
    // speed zoom × the breath (capped, continuous; nothing on top of the death pull-back)
    this.zoom = this.speedZoom * Math.min(this.breath, Math.max(1, BREATH_CAP / this.speedZoom));
    // with a high bounce on top, no further than before (×1.46, what #visHalfX counts on), unless the speed / death zoom is
    this.zoomAll = Math.min(this.zoom * altZoom, Math.max(1.46, this.speedZoom * altZoom));
    const punch = this.#punch();
    const dist = this.dist * this.zoomAll * (1 - 0.07 * punch); // the punch: in closer (inside the ×1.46 bound)…
    const tanH = Math.tan(((this.fov / 2) * Math.PI) / 180);
    const hf = ((this.fov / 2) * Math.PI) / 180;
    // the bottom edge of the screen sees exactly camBottom (lowest point the snowman can go back to)
    const focusZ = this.camBottom - dist * (Math.cos(PITCH) - Math.sin(PITCH) / Math.tan(PITCH + hf));
    const shx = this.shake ? (Math.random() - 0.5) * this.shake : 0;
    const shy = this.shake ? (Math.random() - 0.5) * this.shake : 0;
    const pux = punch && this.impact.dx * 9 * punch; // …and shoved along the hit
    const puz = punch && this.impact.dz * 9 * punch;
    this.camera.position.set(W / 2 + shx + pux, dist * Math.sin(PITCH) + this.camAlt + shy, focusZ + dist * Math.cos(PITCH) + puz);
    this.camera.lookAt(W / 2 + shx * 0.5 + pux, this.camAlt * 0.55, focusZ + puz);
    this.viewTop = focusZ + dist * (Math.cos(PITCH) - Math.sin(PITCH) / Math.tan(PITCH - hf)); // ground at the top edge
    this.viewBottom = this.camBottom;
    if (this.q.farClip) {
      const topDist = (dist * Math.sin(PITCH) + this.camAlt) / Math.sin(Math.max(0.2, PITCH - hf)) + 60;
      const wantFar = Math.max(this.lensFar || 0, topDist);
      if (Math.abs(this.camera.far - wantFar) > 1) {
        this.camera.far = wantFar;
        this.camera.updateProjectionMatrix();
      }
    }
    const vm = this.q.viewMargin;
    const zTop = this.viewTop - (vm ?? 150); // far edge (+margin)
    const zBot = this.camBottom + (vm != null ? Math.max(80, Math.min(160, vm)) : 160);
    const halfW = dist * tanH * this.camera.aspect * 1.6 + 200;
    for (const pb of [this.puffs, this.sparks, this.flakes, this.glints, this.fireGlow, this.fireHalo]) {
      pb.points.material.uniforms.uCamDist.value = dist;
    }
    void tanH;
    // sun & shadows follow the view (snapped to limit shimmering)
    const fz = Math.round(focusZ / 8) * 8;
    this.sun.target.position.set(W / 2, 0, fz);
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.sunDir, 1000);
    // ground tiles
    const gx = Math.round(W / 2 / 128) * 128;
    const gz = Math.round(focusZ / 128) * 128;
    this.ground.position.set(gx, 0, gz);
    if (this.ground.material === this.groundMats.flat) setGroundLights(this.ground.material, this.hemi, this.sun, 1.018); // +1.8 %: the sheen the PBR ground had
    this.glints.points.position.set(Math.round(W / 2 / 512) * 512, 0, Math.round(focusZ / 512) * 512);
    this.glints.points.material.uniforms.uTime.value = shaderMs(wt) / 1000;

    // chunks in view, and further ahead: what comes next is built (a little per frame) and its smoke,
    // sparks and embers are already flowing before it enters the screen (no pop-in at the top edge,
    // even on a tall portrait view or when a roll / a belt carries the snowman fast)
    const zPre = zTop - (this.q.ahead ?? AHEAD);
    this.zVis = zTop;
    const chunks = [];
    for (let i = Math.max(0, Math.floor(-zBot / CHUNK)); i <= Math.floor(-zPre / CHUNK) + 1; i++) chunks.push(sim.chunk(i));
    // further still: the build jobs of the next map pieces and decor (put on the scene once in range)
    const far = [];
    for (let i = Math.floor(-zPre / CHUNK) + 2; i <= Math.floor(-(zTop - JOB_AHEAD) / CHUNK) + 1; i++) {
      if (sim.chunkCache.has(i)) far.push(sim.chunk(i));
      else this.#mapJob(sim, i);
    }
    for (const c of far) if (c.zone && !this.zones?.has(c.zone.id)) this.#zoneJob(c.zone, sim.seed);
    this.decor.ahead(this, far, sim.seed);
    this.#updateRoads(chunks, zPre, zBot);
    this.solidBoard = sim.startSolids?.find((o) => o.kind === 'board') || null;
    this.viewZ = [zPre, zBot];
    this.#updateScoreboard(view.board, zTop, zBot);
    this.#wildfire(sim, wt, zPre, zBot);
    this.crowd.holes = this.decor.fans?.holes;
    this.crowd.update(wt, zTop, zBot, view.me && !sim.p.dead && sim.tick > 0 ? sim.p : null, this.q.crowdDensity ?? 1, this.fires);
    this.mounds.update(this, chunks, sim, zPre, zBot, wt);
    this.fogBanks.update(sim.seed, chunks, zPre, zBot, this.q.fogBanks ?? this.quality !== 'low');
    {
      // empty: out of the frame, except during the shader warm-up (as the balls, #updateBalls)
      const warm = !this.warm?.done;
      this.mounds.heap.visible = this.mounds.heap.count > 0 || warm;
      this.mounds.shovel.visible = this.mounds.shovel.count > 0 || warm;
      this.fogBanks.mesh.visible = this.fogBanks.mesh.count > 0 || warm;
    }
    // snowstorm: over the map piece the view is centred on
    let stormT = 0;
    const midZ = (zTop + zBot) / 2;
    for (const c of chunks)
      if (c.zone && midZ > c.zone.y0 - 120 && midZ < c.zone.y1 + 120 && B.stormOf(sim.seed, c.zone, Math.floor(-c.zone.y0 / CHUNK))) stormT = 1;
    this.storm += (stormT - this.storm) * (1 - Math.pow(0.985, this.lastDt / 16.7));
    const gust = this.storm * (0.75 + 0.25 * Math.sin(wt * 0.0011) * Math.sin(wt * 0.00037 + 1.3));
    this.gust = gust;
    const fb = this.zoom / this.speedZoom || 1; // the haze moves back with the breath: what it reveals is not veiled
    this.scene.fog.near = this.fogNear * fb * (1 - 0.22 * gust); // slight whiteout
    this.scene.fog.far = this.fogFar * fb * (1 - 0.12 * gust);
    this.#updateFlags(view.board?.flags || [], zTop, zBot);
    this.#updateFences(zTop, zBot, chunks);
    this.decor.update(this, chunks, view, zPre, zBot, time, shaderMs(wt));
    if (!this.reactifs) this.reactifs = new Reactifs(this.kit, this.scene);
    this.reactifs.update(this, chunks, view, zPre, zBot, time, this.lastDt || 16);
    if (!this.faune) this.faune = new Faune(this.kit, this.scene);
    this.faune.update(this, chunks, view, zPre, zBot, time, this.lastDt || 16);
    (this.flocks ||= new Flocks(this.scene)).update(this, sim, chunks, view, zPre, zBot);
    this.startFence.update(sim.rules, zPre, zBot);
    this.jalons.update(this, view, this.decor, zPre, zBot, wt); // world clock: the same crowd and ribbon on every screen
    this.#updatePines(zTop, zBot, halfW, chunks);
    this.#updateCannons(chunks, sim, zPre, zBot);
    this.#updateBarriers(chunks, sim, zPre, zBot);
    this.#updatePushBalls(sim, zPre, zBot);
    this.#updatePickups(chunks, sim, zPre, zBot, wt);
    this.#updateZones(chunks, sim, zPre, zBot, wt);
    this.#updateWinterShadows(chunks, zPre, zBot);
    this.#updateHazards(chunks, sim, zPre, zBot, wt);
    this.#updateCars(chunks, sim, zPre, zBot);
    this.#updateBalls(sim, zPre, zBot);
    this.splashes.mesh.visible = this.splashes.mesh.count > 0 || !this.warm?.done; // (as the balls)
    this.#updateMarkers(view, zTop, zBot);
    this.#updateCarrots(view.carrots || [], zTop, zBot, sim.seed, zPre);
    this.sign.set(view.village || '', view.village && view.village !== 'Course !' ? villageAltitude(view.village) : 0); // altitude from the name: the same for everybody
    this.sign.root.visible = Boolean(view.village);
    this.#updateMen(view, time, zTop, zBot);
    (this.shopLayer ||= new ShopLayer(this)).update(this, view, chunks, zPre, zBot, wt); // rules ≥ 31: merchant, stone, wrecks
    // small grooves of the snow lost in a crash, wet streaks under the fireballs
    for (const b of sim.own) this.trails.trace('b:' + b.id, b.x, b.y, ballHalf(b) * 1.2, 0.75, 0.8, 0);
    if (this.frameN++ % 2 === 0) {
      for (const b of sim.own) if (b.kind === 1 && b.y > zTop && b.y < zBot) this.trails.stamp(b.x, b.y, ballHalf(b) * 2.2, 0, 0, 0.22);
      for (const cw of sim.active.values())
        for (const b of cw.balls) if (b.kind === 1 && b.y > zTop && b.y < zBot) this.trails.stamp(b.x, b.y, ballHalf(b) * 2.2, 0, 0, 0.22);
    }
    if (this.frameN % (this.q.trailEvery || 1) === 0) this.trails.flush(zTop, zBot);
    this.#updateParticles(focusZ);
    for (const t of this.texts)
      if (t.sprite.visible) (t.sprite.position.set(t.x, 34 + t.age * 0.035, t.z), (t.sprite.material.opacity = 1 - (t.age / 900) ** 2));

    this.#updateLooks(view);
    if (this.q.unshare && this.frameN % 30 === 0) this.#unshareInstanced();
    const touched = this.#uploadBegin();
    for (let b = 0; b < BANC; b++) {
      if (this.composer) this.composer.render();
      else this.gl.render(this.scene, this.camera);
    }
    if (touched) for (const o of touched) o.frustumCulled = true;
    // build jobs: what this frame has left of its 1/60 s (the menus, at 30 fps or less, have time to spare),
    // the rest in the idle time between frames (jobs.js)
    if (this.idle) this.jobs.run(8);
    else this.jobs.share(P0() - (this.frameAt ?? this.drawAt), 2.5, this.zVis);
    this.jobs.endFrame();
  }

  #updateRoads(chunks, zTop, zBot) {
    const { kit } = this;
    const want = new Set();
    let changed = false;
    for (const c of chunks) {
      const ys = new Set(c.roads.map((r) => r.y));
      for (const r of c.roads) {
        if (r.y > zBot + 100 || r.y + ROAD_H < zTop - 100) continue;
        want.add(r.id);
        if (this.roads.has(r.id)) continue;
        changed = true;
        const g = new THREE.Group();
        const LEN = 2600;
        // its asphalt top, lane dashes (a road right above it) and trail overlay: merged with those of the
        // other roads in range (#mergeRoads); its shoulders stay here
        g.userData.road = { y: r.y, dashes: ys.has(r.y - ROAD_H) };
        for (const [edge, side] of [
          [r.y, -1],
          [r.y + ROAD_H, 1],
        ]) {
          if ((side < 0 && ys.has(r.y - ROAD_H)) || (side > 0 && ys.has(r.y + ROAD_H))) continue;
          // soft shoulder: the snow creeps onto the asphalt with an irregular, grainy edge
          if (!kit.shoulderMat) {
            const t = texCopy(kit.shoulderTex);
            t.repeat.set(LEN / 256, 1);
            kit.shoulderMat = new THREE.MeshStandardMaterial({
              map: t,
              transparent: true,
              depthWrite: false,
              roughness: 0.8,
              polygonOffset: true,
              polygonOffsetFactor: -2,
            });
          }
          const sh = new THREE.Mesh(kit.geo.plane, kit.shoulderMat);
          sh.scale.set(LEN, 1, 26);
          sh.rotation.y = side < 0 ? 0 : Math.PI;
          sh.position.set(W / 2, 0.25, edge + side * -5);
          sh.receiveShadow = true;
          g.add(sh);
        }
        this.scene.add(g);
        this.roads.set(r.id, g);
      }
    }
    for (const [id, g] of this.roads) {
      if (want.has(id)) continue;
      changed = true;
      this.scene.remove(g);
      g.traverse((o) => {
        if (o.isInstancedMesh) o.dispose();
        const mat = o.material;
        if (
          mat &&
          mat !== this.kit.asphalt &&
          mat !== this.kit.roadAsphalt &&
          mat !== this.kit.shoulderMat &&
          mat !== this.kit.roadTrailMat &&
          mat !== this.kit.paint &&
          mat.map &&
          mat.map !== this.kit.asphalt?.map &&
          mat.map !== this.kit.roadAsphalt?.map &&
          mat.map !== this.kit.shoulderMat?.map
        ) {
          mat.map.dispose();
          mat.dispose();
        }
      });
      this.roads.delete(id);
    }
    if (changed) this.#mergeRoads();
  }

  /** The asphalt tops, the lane dashes and the trail overlays of all the roads in range: one draw call
   *  each instead of one per road (roads never move, and share these materials), built again when the set
   *  of roads changes (a few times per km: a few boxes and planes). The tops and the overlays are merged in
   *  world space, from the matrices the separate meshes had; the dashes stay instances, with the same
   *  instance matrices. The tops nearest the camera first: the order three drew the separate tops in (same
   *  material: sorted near to far). The overlays never overlap one another. The shoulders stay one mesh
   *  each (see-through: three sorts them one by one against the other see-through things). */
  #mergeRoads() {
    const { kit } = this;
    const all = (this.roadsAll ||= new THREE.Group());
    if (!all.parent) this.scene.add(all);
    for (const o of [...all.children]) {
      all.remove(o);
      if (o.isInstancedMesh) o.dispose();
      else o.geometry.dispose();
    }
    const list = [...this.roads.values()].map((g) => g.userData.road).sort((a, b) => b.y - a.y);
    if (!list.length) return;
    const q0 = new THREE.Quaternion();
    const at = (x, y, z, sx, sy, sz) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q0, new THREE.Vector3(sx, sy, sz));
    const top = new THREE.Mesh(G2.mergeGeos(list.map((r) => [kit.geo.box, at(W / 2, -0.45, r.y + ROAD_H / 2, 2600, 1, ROAD_H)])), kit.roadAsphalt);
    top.receiveShadow = true;
    all.add(top);
    const dashed = list.filter((r) => r.dashes);
    if (dashed.length) {
      const dashes = new InstancedMesh(kit.geo.box, kit.paint, 66 * dashed.length);
      const m = new THREE.Matrix4();
      let k = 0;
      for (const r of dashed)
        for (let i = 0; i < 66; i++) dashes.setMatrixAt(k++, m.compose(new THREE.Vector3(-1000 + i * 40, 0.2, r.y), q0, new THREE.Vector3(22, 0.3, 2.4)));
      dashes.receiveShadow = true;
      all.add(dashes);
    }
    // the snowmen's trails stay visible on the asphalt, a little melted (trails.js, roadTrailMaterial)
    if (this.trails) {
      (kit.roadTrailMat ||= roadTrailMaterial(this.trails)).visible = (this.q?.roadTrail ?? 1) !== 0;
      const tl = new THREE.Mesh(G2.mergeGeos(list.map((r) => [kit.geo.plane, at(W / 2, 0.4, r.y + ROAD_H / 2, W + 400, 1, ROAD_H)])), kit.roadTrailMat);
      tl.receiveShadow = true;
      tl.renderOrder = 1;
      all.add(tl);
    }
  }

  #updateFences(zTop, zBot, chunks = []) {
    const zStart = Math.floor(zTop / 36) * 36 - 36;
    const zEnd = Math.ceil((zBot + 36) / 36) * 36;
    let crossKey = '';
    for (let i = 0; i < chunks.length; i++) {
      const cz = chunks[i].zone;
      if (cz?.kind === 'carrefour') crossKey += (crossKey ? ',' : '') + cz.id;
    }
    const key = `${zStart}:${zEnd}:${crossKey}`;
    if (key === this.fenceCell) return;
    this.fenceCell = key;
    const m = (this._m4 ||= new THREE.Matrix4());
    const q = (this._q4 ||= new THREE.Quaternion());
    q.identity();
    const v3 = (this._v3 ||= new THREE.Vector3());
    const s3 = (this._s3 ||= new THREE.Vector3());
    let n = 0;
    // rules ≥ 23: no fence post on the roads of a crossing (once per crossing and post)
    const cross = this.crossPosts || (this.crossPosts = new Map());
    const roadAt = (x, z) => {
      const i = Math.floor(-z / CHUNK) + 1;
      const c = chunks.find((q) => q.i === i);
      const cz = c?.zone?.kind === 'carrefour' ? c.zone : null;
      if (!cz) return false;
      const k = cz.id + ':' + x + ':' + z;
      if (!cross.has(k)) {
        if (cross.size > 600) cross.clear();
        cross.set(k, crossBlocks(cz, x, z, 2));
      }
      return cross.get(k);
    };
    const spans = (this.ropeSpans ||= []);
    const last = [null, null];
    let ns = 0;
    for (let z = zStart; z < zEnd && n < 118; z += 36) {
      for (let k = 0; k < 2; k++) {
        const x = k ? W + FENCE_X : -FENCE_X;
        if (roadAt(x, z)) {
          last[k] = null;
          continue;
        }
        const P = postPose(x, z);
        if (last[k]) {
          let pair = spans[ns];
          if (!pair) pair = spans[ns] = [null, null];
          pair[0] = last[k];
          pair[1] = P;
          ns++;
        }
        last[k] = P;
        this.posts.setMatrixAt(n, m.compose(v3.set(P.centre[0], P.centre[1], P.centre[2]), P.q, s3.set(2.2, P.h, 2.2)));
        this.postCaps.setMatrixAt(n, m.compose(v3.set(P.top[0], P.top[1], P.top[2]), q, s3.set(2.8, 1.8, 2.8)));
        n++;
      }
    }
    this.edgeRopes.set(spans, ns);
    this.posts.count = this.postCaps.count = n;
    this.posts.instanceMatrix.needsUpdate = this.postCaps.instanceMatrix.needsUpdate = true;
  }

  #updatePines(zTop, zBot, halfW, chunks) {
    const bands = chunks.flatMap((c) => c.roads.map((r) => [r.y - 30, r.y + ROAD_H + 30]));
    for (const c of chunks) if (c.zone && ['lake', 'river', 'train', 'lava', 'workshop'].includes(c.zone.kind)) bands.push([c.zone.y0 - 20, c.zone.y1 + 20]); // nor on the ice, the water, the rails, the lava or the workshop
    const cell = 70;
    const crossings = chunks.filter((c) => c.zone?.kind === 'carrefour').map((c) => c.zone); // rules ≥ 23: pines between their roads
    const pineKeep = clamp(this.q.pineDensity ?? 1, 0, 1);
    const pineMounds = (this.q.pineMounds ?? 1) ? 1 : 0;
    // the pines on fire, burnt (wildfire.js): a new layout when one catches or burns out
    // (how many caught, and which of the last ones are still burning: bounded, whatever the length of the run)
    let fireSig = String(this.wildfire.pines.length);
    for (let i = this.wildfire.pines.length - 1; i >= 0 && this.wt - this.wildfire.lit.get(this.wildfire.pines[i]) < BURN_MS; i--) fireSig += 'b';
    const key = `${fireSig}|${Math.floor(zTop / cell)}:${Math.floor(zBot / cell)}:${Math.round(halfW / 50)}:${bands.length}:${this.scoreboard.root.visible ? this.boardSpot?.x0 : ''}:${crossings.map((z) => z.id).join(',')}:${this.jalons.key}:${pineKeep}:${pineMounds}`;
    if (key === this.pineCell) return;
    this.pineCell = key;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const P = this.pines;
    let n = 0;
    const N = P.a.instanceMatrix.count;
    this.borderPineShadows.length = 0;
    this.borderPines.length = 0;
    const C = this.charPines;
    let nc = 0;
    let nb = 0;
    let nt = 0;
    const set = (mesh, i, x, y, z, sx, sy, sz, rot = 0) =>
      mesh.setMatrixAt(i, m.compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot), new THREE.Vector3(sx, sy, sz)));
    for (let j = Math.floor(zTop / cell); j <= Math.floor(zBot / cell) && n < N; j++) {
      for (const side of [-1, 1]) {
        for (let k = 0; k < 4 && n < N; k++) {
          const h = hash2(j * 7 + k, side);
          if (h < 0.3) continue;
          if (pineKeep <= 0 || (pineKeep < 1 && hash2(j * 17 + k, side + 3) >= pineKeep)) continue;
          const dist = 40 + hash2(j, k * 13 + side) * Math.min(halfW - W / 2, 520);
          const x = side < 0 ? -dist : W + dist;
          const z = j * cell + hash2(k, j) * cell;
          const r = 13 + h * 15;
          if (bands.some(([a, b]) => z > a - r && z < b + r)) continue; // no trees on the roads
          if (crossings.some((cz) => crossBlocks(cz, x, z, r))) continue; // nor on a crossing's
          const sb = this.scoreboard.root.visible && this.boardSpot;
          if (sb && x > sb.x0 - r && x < sb.x1 + r && z > sb.z0 - r && z < sb.z1 + r) continue; // nor in the scoreboard
          if (z > 180 - r && z < 520 + r && (x < 0 ? x > -110 - r : x < W + 110 + r)) continue; // nor in the cheering crowd
          if (this.decor.blocks(x, z, r) || this.jalons.blocks(x, z, r)) continue; // nor on a festive prop
          this.borderPineShadows.push({ x, z, r });
          const rot = h * 20;
          const id = `p${j}:${k}:${side}`;
          this.borderPines.push({ id, x, y: z, r });
          const age = this.wildfire.age(id, this.wt);
          const burning = age < BURN_MS;
          const cones = burning ? C.burn : C.char;
          let i = burning ? nb : nc;
          if (age >= 0 && nt < C.trunk.instanceMatrix.count && i + 3 <= cones.instanceMatrix.count) {
            // on fire or burnt: a charred trunk, thinner blackened layers, no snow (green again if too many)
            set(C.trunk, nt++, x, r * 0.4, z, r * 0.16, r * 0.8, r * 0.16);
            const thin = burning ? 0.85 : 0.72;
            set(cones, i++, x, r * 1.15, z, r * 1.05 * thin, r * 1.3, r * 1.05 * thin, rot);
            set(cones, i++, x, r * 1.85, z, r * 0.8 * thin, r * 1.1, r * 0.8 * thin, rot + 1);
            set(cones, i++, x, r * 2.45, z, r * 0.52 * thin, r * 0.9, r * 0.52 * thin, rot + 2);
            if (burning) nb = i;
            else nc = i;
            continue;
          }
          if (this.trees2) {
            if (n === 0) this.trees2.begin();
            this.trees2.put(x, z, r, h);
            n++;
            continue;
          }
          set(P.trunk, n, x, r * 0.4, z, r * 0.16, r * 0.8, r * 0.16);
          set(P.a, n, x, r * 1.15, z, r * 1.05, r * 1.3, r * 1.05, rot);
          set(P.b, n, x, r * 1.85, z, r * 0.8, r * 1.1, r * 0.8, rot + 1);
          set(P.c, n, x, r * 2.45, z, r * 0.52, r * 0.9, r * 0.52, rot + 2);
          set(P.s1, n, x, r * 1.55, z, r * 0.7, r * 0.5, r * 0.7, rot);
          set(P.s2, n, x, r * 2.75, z, r * 0.32, r * 0.4, r * 0.32, rot + 2);
          if (pineMounds) set(P.mound, n, x + 6, 0, z + 4, r * 1.3, r * 0.35, r * 1.1);
          n++;
        }
      }
    }
    for (const [mesh, count] of [
      [C.trunk, nt],
      [C.burn, nb],
      [C.char, nc],
    ]) {
      mesh.count = count;
      mesh.visible = count > 0;
      mesh.instanceMatrix.needsUpdate = true;
    }
    if (this.trees2) {
      if (n === 0) this.trees2.begin();
      return this.trees2.end();
    }
    for (const mesh of Object.values(P)) {
      const count = mesh === P.mound && !pineMounds ? 0 : n;
      mesh.count = count;
      mesh.visible = count > 0;
      if (count > 0) mesh.instanceMatrix.needsUpdate = true;
    }
  }

  #updateBarriers(chunks, sim, zTop, zBot) {
    this.barriers ||= new Map();
    const seen = new Set();
    const ensure = (b) => {
      if (this.barriers.has(b.id)) return void seen.add(b.id);
      const v = this.#piece(`barriere|${sim.seed}|${b.id}`, b.y, 'barriere', () =>
        gfx('barrier') ? G2.buildBarrier2(this.kit, b) : buildBarrier(this.kit, b),
      );
      if (!v) return;
      seen.add(b.id);
      v.blob.visible = this.blobs;
      v.blob.position.set(this.shDx * 12, 0.25, this.shDz * 12);
      this.scene.add(v.root);
      this.barriers.set(b.id, v);
    };
    for (const c of chunks) {
      for (const b of c.barriers || []) {
        const st = b.kind === 'bale' ? sim.bales?.get(b.id) : null;
        if (sim.broken?.has(b.id) && st?.flat == null) continue;
        const by = st ? st.y : b.y;
        if (by < zTop - 60 || by > zBot + 60) continue;
        ensure(b);
      }
    }
    // rules ≥ 33 (retour 39) & rules ≥ 35 (B13): the hay bales he pushed persist across chunks
    if (sim.bales?.size) {
      for (const [id, st] of sim.bales) {
        if ((sim.broken?.has(id) && st.flat == null) || st.y < zTop - 60 || st.y > zBot + 60) continue;
        if (!seen.has(id)) ensure({ id, kind: 'bale', x: st.x, y: st.y, w: st.w || 40, h: st.h || 30, a: st.a });
        const v = this.barriers.get(id);
        if (!v) continue;
        v.root.position.set(st.x, 0, st.y);
        v.root.rotation.y = -st.a;
        for (const m of v.rollers || []) m.rotation.y = -st.roll;
        // rules ≥ 49: burst under a vehicle, it lies flat, spread on the ground, for the rest of the run
        if (st.flat != null) {
          v.flat ||= flatBale(this.kit, v, st, id);
          const k = Math.min(1, (sim.t - st.flat) / 160);
          v.flat.scale.setScalar(0.55 + 0.45 * k + Math.sin(k * Math.PI) * 0.1);
        }
      }
    }
    for (const [id, v] of this.barriers) {
      if (seen.has(id)) continue;
      this.scene.remove(v.root);
      v.root.traverse((o) => o.userData.ownGeo && o.geometry.dispose()); // merged meshes (gfx2.js)
      this.barriers.delete(id);
    }
  }

  /** Rules ≥ 35 (B13, retour #60) & ≥ 41 (Kanban #122): persistent pushable giant snowballs (from fallen roundabout statues). */
  #updatePushBalls(sim, zTop, zBot) {
    this.pushBallMeshes ||= new Map();
    const seen = new Set();
    if (sim.pushBalls?.size) {
      const g = this.kit.geo;
      for (const [id, sb] of sim.pushBalls) {
        if (sb.y < zTop - 60 || sb.y > zBot + 60) continue;
        // rules ≥ 41 (#122): wait until the slower toppling statue hits the ground before showing its broken balls
        if (sim.rules >= 41 && sb.t != null && sim.t - sb.t < 900) continue;
        seen.add(id);
        let v = this.pushBallMeshes.get(id);
        if (!v) {
          const root = new THREE.Group();
          const ball = new THREE.Group();
          const main = new THREE.Mesh(g.sphere, this.kit.snowSmooth);
          main.scale.setScalar(sb.r);
          main.castShadow = main.receiveShadow = true;
          ball.add(main);
          // small snow lumps & coal specks so its rotation is clearly readable as it rolls
          const lumpMat = this.kit.snowSmooth;
          const coalMat = this.#wreckMat('#23252c');
          for (const [lx, ly, lz, lr, coal] of [
            [0.62, 0.45, 0.35, 0.28, false],
            [-0.55, 0.3, -0.5, 0.25, false],
            [0.2, -0.6, 0.45, 0.24, false],
            [0.35, 0.72, 0.42, 0.1, true],
            [-0.35, 0.65, -0.45, 0.1, true],
          ]) {
            const m = new THREE.Mesh(g.sphereLo, coal ? coalMat : lumpMat);
            m.scale.setScalar(sb.r * lr);
            m.position.set(lx * sb.r, ly * sb.r, lz * sb.r);
            ball.add(m);
          }
          if (sb.part === 'head') {
            // head piece of the fallen giant snowman: carrot nose + coal eyes
            const nose = new THREE.Mesh(g.cone, this.kit.carrot);
            nose.scale.set(sb.r * 0.16, sb.r * 0.65, sb.r * 0.16);
            nose.rotation.x = Math.PI / 2;
            nose.position.set(0, 0.05 * sb.r, sb.r * 1.12);
            ball.add(nose);
            for (const sx of [-0.32, 0.32]) {
              const eye = new THREE.Mesh(g.sphereLo, coalMat);
              eye.scale.setScalar(sb.r * 0.13);
              eye.position.set(sx * sb.r, 0.25 * sb.r, sb.r * 0.88);
              ball.add(eye);
            }
          }
          ball.position.y = sb.r * 0.92;
          const blob = new THREE.Mesh(g.plane, this.kit.blob);
          blob.position.y = 0.25;
          blob.scale.set(sb.r * 2.5, 1, sb.r * 2.3);
          blob.visible = this.blobs;
          root.add(ball, blob);
          if (CONTRAST) {
            const contact = new THREE.Mesh(g.plane, this.kit.contact); // #83
            contact.position.y = 0.34;
            contact.scale.set(sb.r * 2.7, 1, sb.r * 2.7);
            root.add(contact);
          }
          this.scene.add(root);
          v = { root, ball, blob };
          this.pushBallMeshes.set(id, v);
        }
        v.root.position.set(sb.x, 0, sb.y);
        v.ball.rotation.set(sb.rx || 0, 0, sb.rz || 0);
        if (Math.abs(sb.vx) + Math.abs(sb.vy) > 0.01) this.trails.trace('sb:' + id, sb.x, sb.y, sb.r * 0.9, 0.55, 1, 0, 'neige');
      }
    }
    for (const [id, v] of this.pushBallMeshes) {
      if (seen.has(id)) continue;
      this.scene.remove(v.root);
      this.pushBallMeshes.delete(id);
    }
  }

  #updatePickups(chunks, sim, zTop, zBot, time) {
    this.pickups ||= new Map();
    const seen = new Set();
    const flakes = gfx('pickup') ? [] : null; // v2 gold flakes: all instanced (fleets.js)
    this._visFlakes.length = 0;
    this._visPickups.length = 0;
    for (const c of chunks) {
      for (const it of c.pickups || []) {
        if (it.kind === 'mound' || it.y < zTop - 40 || it.y > zBot + 40 || sim.taken?.has(it.id)) continue;
        if (flakes && it.kind === 'flake') {
          flakes.push({ x: it.x, y: it.y, ph: it.x * 0.37 + it.y * 0.11 });
          this._visFlakes.push(it);
          continue;
        }
        this._visPickups.push(it);
        let v = this.pickups.get(it.id);
        if (!v) {
          v = this.#piece(`bonus|${sim.seed}|${it.id}`, it.y, 'bonus', () => {
            const p = buildPickup(this.kit, it);
            if (gfx('pickup')) G2.upgradePickup(this.kit, p, HALO[it.kind], it.kind);
            p.root.traverse((o) => o.isMesh && (o.castShadow = false));
            return p;
          });
          if (!v) continue;
          this.scene.add(v.root);
          this.pickups.set(it.id, v);
        }
        seen.add(it.id);
        const ph = it.x * 0.37 + it.y * 0.11;
        v.spin.rotation.y = time * (it.kind === 'flake' ? 0.0025 : 0.0012) + ph;
        v.spin.position.y = v.h + Math.sin(time * 0.004 + ph) * 2.2;
        v.halo.material.opacity = 0.55 + Math.sin(time * 0.006 + ph) * 0.2;
        v.tick?.(time, ph);
        if (it.kind === 'cocoa' && Math.random() < 0.04)
          this.burst(it.x, it.y, 1, { color: [1, 1, 1], speed: 0.005, size: 5, life: 900, up: 0.05, grow: 1.8, alpha: 0.5 });
      }
    }
    for (const [id, v] of this.pickups) {
      if (seen.has(id)) continue;
      this.scene.remove(v.root);
      this.pickups.delete(id);
    }
    if (flakes) {
      this.kit.goldMat ||= withTwin(
        new THREE.MeshStandardMaterial({ color: 0xffc94a, emissive: 0xc07a00, emissiveIntensity: 0.7, roughness: 0.25, metalness: 0.6 }),
      ); // as buildPickup
      (this.flakeFleet ||= new FlakeFleet(this.kit, this.scene, HALO.flake)).update(flakes, time, !this.warm?.done);
    }
  }

  /** Single InstancedMesh of sun-aligned fake winter-blue shadows (pines, houses, pickups) when shadowMap is off. */
  #updateWinterShadows(chunks, zTop, zBot) {
    const mesh = this.pineShadows;
    if (!mesh) return;
    if (!this.blobs || (this.q.winterShadows ?? 1) === 0) {
      mesh.count = 0;
      mesh.visible = false;
      return;
    }
    const max = mesh.instanceMatrix.count;
    const m = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const dx = this.shDx;
    const dz = this.shDz;
    const q = this.shQuat;
    const stretch = this.shStretch;
    let n = 0;
    const put = (x, z, len, width, off = len * 0.42) => {
      if (n >= max) return;
      mesh.setMatrixAt(n++, m.compose(pos.set(x + dx * off, 0.22, z + dz * off), q, scl.set(len, 1, width)));
    };
    // Border pines
    for (const p of this.borderPineShadows) {
      const len = p.r * 2.55 * stretch;
      put(p.x, p.z, len, p.r * 1.75);
    }
    // Forest trees and village houses in visible chunks
    for (const c of chunks) {
      const z = c.zone;
      if (!z || z.y1 < zTop - 80 || z.y0 > zBot + 80) continue;
      if (z.kind === 'forest') {
        for (const t of z.solids) {
          if (t.y < zTop - 80 || t.y > zBot + 80) continue;
          const r = t.r * 1.4;
          put(t.x, t.y, r * 2.55 * stretch, r * 1.75);
        }
      } else if (z.kind === 'village') {
        for (const o of z.solids) {
          if (o.kind !== 'house' || o.y < zTop - 100 || o.y > zBot + 100) continue;
          const base = Math.max(o.w, o.h);
          put(o.x, o.y, base * 1.35 * stretch + 24, base * 1.18, base * 0.45);
        }
      }
    }
    // Gold flakes & other pickups (grounded under floating pickups)
    for (const f of this._visFlakes) put(f.x, f.y, 24, 15, 7);
    for (const it of this._visPickups) put(it.x, it.y, 30, 19, 9);
    if (!this.warm?.done && n === 0) {
      mesh.setMatrixAt(n++, m.makeTranslation(0, 0, 1e5));
    }
    mesh.count = n;
    mesh.visible = n > 0;
    sendFirst(mesh.instanceMatrix, n);
  }

  /** Trees that catch fire (wildfire.js): the fireballs of the world against the forest trees of the live
   *  map pieces and the border pines; the flames of the pines; the fire the crowd runs from (this.fires). */
  #wildfire(sim, wt, zTop, zBot) {
    const trees = (this.fireTrees ||= []);
    trees.length = 0;
    this.forestTrees ||= new WeakMap(); // zone -> its trees, canopy-sized
    for (const i of sim.active?.keys() || []) {
      const z = sim.chunk(i).zone;
      if (z?.kind !== 'forest') continue;
      let list = this.forestTrees.get(z);
      if (!list) this.forestTrees.set(z, (list = z.solids.filter((o) => o.kind === 'tree').map((o) => ({ id: o.id, x: o.x, y: o.y, r: o.r * 1.5 }))));
      for (const t of list) trees.push(t);
    }
    for (const t of this.borderPines) trees.push(t);
    this.wildfire.scan(sim, trees);
    flicker(this.kit, wt);
    const dt = this.lastDt || 16;
    for (const t of this.borderPines) {
      const age = this.wildfire.age(t.id, wt);
      if (age < 0 || t.y < zTop || t.y > zBot) continue;
      if (!this.wildfire.shown.has(t.id)) (this.wildfire.shown.add(t.id), age < 600 && catchFx(this, t.x, t.y, t.r));
      treeFx(this, t.x, t.y, t.r * 0.87, age, dt);
    }
    // what the crowd runs from: fireballs flying out by the edges, trees on fire
    const fires = (this.fires ||= []);
    fires.length = 0;
    for (const cw of sim.active?.values() || [])
      for (const b of cw.balls) if (b.kind === 1 && (b.x < 40 || b.x > W - 40)) fires.push({ x: b.x, z: b.y, r: 48 + ballHalf(b) });
    if (this.wildfire.lit.size) this.wildfire.sources(trees, wt, fires);
  }

  /** The trees of a forest: green, on fire (flames, needles glowing and thinning, the snow gone), burnt. */
  #burnForest(v, sim, wt, zTop, zBot) {
    const kit = this.kit;
    const dt = this.lastDt || 16;
    for (const t of v.trees) {
      const age = this.wildfire.age(t.id, wt);
      const st = age < 0 ? 0 : age < BURN_MS ? 1 : 2;
      if (st !== t.st) {
        if (st === 1 && age < 400 && t.y > zTop && t.y < zBot) catchFx(this, t.x, t.y, t.r);
        for (const c of t.g.children) {
          if (c === t.cap) continue;
          const u = c.userData;
          u.mat0 ||= c.material;
          u.s0 ||= c.scale.clone();
          c.material = st === 0 ? u.mat0 : u.mat0 === kit.wood ? kit.charWood : st === 1 ? kit.burnPine : kit.charPine;
          c.scale.copy(u.s0);
        }
        t.st = st;
      }
      if (st > 0) {
        // the needles thin out as they burn
        const thin = 1 - 0.28 * Math.min(1, age / BURN_MS);
        for (const c of t.g.children)
          if (c !== t.cap && c.userData.mat0 !== kit.wood) c.scale.set(c.userData.s0.x * thin, c.userData.s0.y, c.userData.s0.z * thin);
        if (t.y > zTop && t.y < zBot) treeFx(this, t.x, t.y, t.r, age, dt);
      }
      t.cap.visible = st === 0 && !sim.shaken?.has(t.id);
    }
  }

  /** A piece built by its job (jobs.js): its value once complete, or at once if it is about to come into view
   *  (`y`: its near edge), else null (not yet). Ask every frame until it is there. */
  #piece(key, y, label, make) {
    const j = this.jobs.want(key, y, label, make);
    if (!j.done && y < this.zVis - DEADLINE) return null;
    this.jobs.finish(j);
    return this.jobs.take(j) ?? true;
  }

  /** Chunk `i` of the map itself, worked out before anything asks for it (a chunk is a pure function of the
   *  village and i: when it is made changes nothing). */
  #mapJob(sim, i) {
    if (sim !== this.mapSim) ((this.mapSim = sim), (this.mapN = (this.mapN || 0) + 1));
    this.jobs.want(`carte|${this.mapN}|${i}`, -i * CHUNK + 2 * CHUNK, 'carte', function* () {
      sim.maker.raw(i);
      yield;
      sim.shops?.upTo(-(i * CHUNK) - 2500); // the merchants around it (as calmChunk asks)
      yield;
      sim.chunk(i);
    });
  }

  #zoneJob(z, seed) {
    if (z.kind === 'carrefour' && this.trails) (this.kit.roadTrailMat ||= roadTrailMaterial(this.trails)).visible = (this.q?.roadTrail ?? 1) !== 0; // trails on its asphalt too
    return this.jobs.want(`zone|${seed}|${z.id}`, z.y1, 'zone-' + z.kind, () => buildZoneSteps(this.kit, z));
  }

  #updateZones(chunks, sim, zTop, zBot, time) {
    this.zones ||= new Map();
    const seen = new Set();
    this.trainWarn = false;
    for (const c of chunks) {
      const z = c.zone;
      if (!z || z.y0 > zBot + 80 || z.y1 < zTop - 80) continue;
      let v = this.zones.get(z.id);
      if (!v) {
        // built by its job, in small steps (jobs.js): on the scene once complete, finished at once if
        // it is about to come into view
        const j = this.#zoneJob(z, sim.seed);
        if (!j.done && z.y1 < this.zVis - DEADLINE) continue;
        this.jobs.finish(j);
        v = this.jobs.take(j);
        this.scene.add(v.root);
        if (z.y1 < this.zVis - 60) this.upload(v.root); // built ahead
        this.zones.set(z.id, v);
        v.cold = Boolean(v.tick); // its smoke and embers: on a later frame than the build (unless in view)
      }
      if ((z.kind === 'village' || z.kind === 'carrefour') && sim.wrecked && (sim.wrecked.size || v.wsig)) {
        // rules ≥ 33 (retour 41): what a roll wrecked here is folded away (gfx2.setWrecked: no rebuild, no
        // extra draw call), under the cloud of the collapse; back again when the practice village's return
        const mine = [...sim.wrecked].filter((k) => +k.split(':')[1] === z.id);
        const sig = mine.sort().join();
        if (sig !== (v.wsig || '')) {
          const now = new Set(mine.map((k) => k.replace(/:-?\d+:/, ':')));
          if (v.off) {
            for (const t of v.off) if (!now.has(t)) (G2.setWrecked(v.root, t, false), v.off.delete(t));
            for (const t of now) if (!v.off.has(t)) (G2.setWrecked(v.root, t, true), v.off.add(t));
            this.#syncRubble(v, z, now);
            v.wsig = sig;
          } else if (z.kind === 'village') {
            // the v1 village (?gfx=v1): built again without them
            const has = (k) => sim.wrecked.has(k);
            const z2 = {
              ...z,
              solids: z.solids.filter((o, i) => !has(`h:${z.id}:${i}`)),
              market: (z.market || []).filter((m, k) => !has(`m:${z.id}:${k}`)),
              chimneys: (z.chimneys || []).filter((c, j) => !has(`c:${z.id}:${j}`)),
            };
            const nv = buildZone(this.kit, z2);
            this.scene.remove(v.root);
            if (v.rubble) for (const im of v.rubble.values()) im.dispose();
            v.root.traverse((o) => o.userData.ownGeo && o.geometry.dispose());
            this.scene.add(nv.root);
            this.#syncRubble(nv, z, now);
            nv.wsig = sig;
            this.zones.set(z.id, (v = nv));
          }
        }
      }
      seen.add(z.id);
      // smoke and embers already there
      if (v.cold && this.#piece(`fumee|${sim.seed}|${z.id}`, z.y1, 'fumee', () => this.#prewarm((dt, t) => v.tick(this, sim, time - 3000 + t, dt), 3000)))
        v.cold = false;
      if (v.water?.material.map) v.water.material.map.offset.x = (time * 0.00002) % 1;
      v.tick?.(this, sim, time, this.lastDt || 16);
      if (z.kind === 'train') {
        const derailed = sim.derailedZones?.has(z.id);
        const tr = derailed ? { warn: false, on: false, front: 0, x0: 0 } : trainAt(z, sim.t);
        const blink = tr.warn && Math.floor(time / 380) % 2 === 0;
        v.lamps[0].material.emissiveIntensity = blink ? 3 : 0.1;
        v.lamps[1].material.emissiveIntensity = !blink && tr.warn ? 3 : 0.1;
        v.train.visible = tr.on;
        if (tr.on) v.train.position.x = tr.x0;
        if (tr.warn) this.trainWarn = true;
        v.trainTick?.(this, tr, time, this.lastDt || 16, derailed ? 0 : trainArmsPhase(z, sim.t));
      }
      if (z.kind === 'forest') this.#burnForest(v, sim, time, zTop, zBot);
      if (z.kind === 'sled' && sim.gates) for (const g of v.gates) g.flagMat.emissiveIntensity = sim.gates.has(g.id) ? 0.05 : 0.35;
      if (z.sled) {
        // rules ≥ 32: the sled waiting at the start of the run (until he takes it)
        if (!v.sled) {
          v.sled = sledModel(this.kit);
          v.sled.position.set(z.sled.x, 0, z.sled.y);
          v.root.add(v.sled);
        }
        v.sled.visible = !sim.sleds?.has(z.id);
      }
    }
    for (const [id, v] of this.zones) {
      if (seen.has(id)) continue;
      this.scene.remove(v.root);
      if (v.rubble) for (const im of v.rubble.values()) im.dispose();
      v.root.traverse((o) => o.userData.ownGeo && o.geometry.dispose()); // merged meshes (gfx2.js)
      this.zones.delete(id);
    }
  }

  /** Persistent snowy rubble piles left by wrecked houses, market chalets and statues (B12, retour #54).
   *  Synced with sim.wrecked so piles persist for the run (even after scrolling off-screen and back)
   *  and disappear when the practice village restores the intact buildings. */
  #syncRubble(v, z, now) {
    v.rubble ||= new Map();
    for (const [t, im] of v.rubble) {
      if (now.has(t)) continue;
      v.root.remove(im);
      im.dispose();
      v.rubble.delete(t);
    }
    for (const t of now) {
      if (v.rubble.has(t)) continue;
      const [tag, idxStr] = t.split(':');
      if (tag === 'c') continue; // chimney falls with its house
      const im = this.#buildRubble(z, tag, +idxStr);
      if (im) (v.root.add(im), v.rubble.set(t, im));
    }
  }

  /** Deterministic snowy rubble pile (1 InstancedMesh, 1 draw call, shared #wreckMat shader) for a wrecked building. */
  #buildRubble(z, tag, idx) {
    const rnd = G2.seededRand(`rubble|${z.id}|${tag}|${idx}`);
    const low = this.quality === 'low';
    const items = [];
    const add = (x, y, z0, sx, sy, sz, rx, ry, rz, color) => items.push({ x, y, z: z0, sx, sy, sz, rx, ry, rz, color });
    let bx = 0;
    let bz = 0;
    const snowC = '#eef4fc';
    const snowShade = '#d6e4f4';
    const woodC = '#8a5a2b';
    const darkWoodC = '#6b4226';

    if (tag === 'h' || tag === 'm') {
      const house = tag === 'h';
      const src = house ? z.solids?.[idx] : z.market?.[idx];
      if (!src) return null;
      bx = src.x;
      bz = src.y;
      const w = house ? src.w : 30;
      const h = house ? src.h : 14;
      const wallC = house ? HOUSE_COLORS[(src.color || 0) % 4] : '#b07a4a';
      const roofC = house ? ROOF_COLORS[(src.color || 0) % 4] : '#7f5539';
      // packed snow mound at the base
      add(0, 1.5, 0, w * 0.92, 3.2, h * 0.92, 0, (rnd() - 0.5) * 0.18, 0, snowC);
      if (low) {
        // low quality: simple low-cost pile (4 boxes total)
        add((rnd() - 0.5) * w * 0.25, 3.0, (rnd() - 0.5) * h * 0.2, w * 0.42, 2.6, h * 0.36, 0.22, rnd() * TAU, -0.18, wallC);
        add((rnd() - 0.5) * w * 0.3, 3.6, (rnd() - 0.5) * h * 0.25, w * 0.48, 1.4, h * 0.34, -0.28, rnd() * TAU, 0.24, roofC);
        add((rnd() - 0.5) * w * 0.3, 3.8, (rnd() - 0.5) * h * 0.25, w * 0.45, 1.2, 2.2, 0.15, rnd() * TAU, 0.2, woodC);
      } else {
        // secondary snow drifts around the base
        const drifts = house ? 3 : 2;
        for (let i = 0; i < drifts; i++) {
          add(
            (rnd() - 0.5) * w * 0.55,
            1.3 + rnd() * 1.1,
            (rnd() - 0.5) * h * 0.55,
            w * (0.35 + rnd() * 0.25),
            2.4 + rnd() * 1.8,
            h * (0.35 + rnd() * 0.25),
            (rnd() - 0.5) * 0.15,
            rnd() * TAU,
            (rnd() - 0.5) * 0.15,
            i % 2 ? snowShade : snowC,
          );
        }
        // broken wall chunks half-buried in the snow
        const walls = house ? 4 : 2;
        for (let i = 0; i < walls; i++) {
          const sx = (house ? 8 : 6) + rnd() * (house ? 9 : 5);
          const sy = (house ? 3.2 : 2.2) + rnd() * (house ? 3.2 : 1.8);
          const sz = (house ? 6 : 4.5) + rnd() * (house ? 7 : 4);
          add((rnd() - 0.5) * w * 0.65, 1.8 + rnd() * 2.4, (rnd() - 0.5) * h * 0.65, sx, sy, sz, (rnd() - 0.5) * 0.7, rnd() * TAU, (rnd() - 0.5) * 0.7, wallC);
        }
        // fallen roof slabs / tiles
        const roofs = house ? 6 : 3;
        for (let i = 0; i < roofs; i++) {
          const sx = (house ? 7 : 5) + rnd() * (house ? 9 : 5);
          const sz = (house ? 5 : 3.5) + rnd() * (house ? 6 : 3.5);
          add(
            (rnd() - 0.5) * w * 0.7,
            2.4 + rnd() * 2.8,
            (rnd() - 0.5) * h * 0.7,
            sx,
            1.1 + rnd() * 0.9,
            sz,
            (rnd() - 0.5) * 0.85,
            rnd() * TAU,
            (rnd() - 0.5) * 0.85,
            roofC,
          );
        }
        // scattered wooden planks and beams
        const planks = house ? 7 : 4;
        for (let i = 0; i < planks; i++) {
          const len = (house ? 10 : 7) + rnd() * (house ? 11 : 6);
          add(
            (rnd() - 0.5) * w * 0.75,
            2.2 + rnd() * 3.0,
            (rnd() - 0.5) * h * 0.75,
            len,
            1.0 + rnd() * 0.7,
            1.6 + rnd() * 1.1,
            (rnd() - 0.5) * 0.6,
            rnd() * TAU,
            (rnd() - 0.5) * 0.65,
            i % 2 ? woodC : darkWoodC,
          );
        }
        // snow patches resting on top of the debris
        const caps = house ? 3 : 2;
        for (let i = 0; i < caps; i++) {
          add(
            (rnd() - 0.5) * w * 0.5,
            3.8 + rnd() * 1.6,
            (rnd() - 0.5) * h * 0.5,
            (house ? 6 : 4) + rnd() * 6,
            1.4 + rnd() * 1.2,
            (house ? 5 : 3.5) + rnd() * 5,
            (rnd() - 0.5) * 0.3,
            rnd() * TAU,
            (rnd() - 0.5) * 0.3,
            snowC,
          );
        }
      }
    } else if (tag === 's') {
      const src = z.solids?.[idx];
      if (!src) return null;
      // match #statueFall's topple direction so the fallen snow heap sits where it landed beside the plinth
      const fallRnd = G2.seededRand(`wreck|${z.id}|s|${idx}`);
      const side = fallRnd() < 0.5 ? -1 : 1;
      bx = src.x + side * 44;
      bz = src.y;
      add(0, 2.2, 0, 34, 4.8, 28, 0, (rnd() - 0.5) * 0.3, 0, snowC);
      if (low) {
        add(side * 8, 3.6, (rnd() - 0.5) * 8, 18, 4.4, 16, 0.2, rnd() * TAU, -0.2, snowShade);
        add(side * 12, 4.2, (rnd() - 0.5) * 10, 9, 8, 9, 0.7, rnd() * TAU, 0.5, '#1d1d22');
      } else {
        for (let i = 0; i < 6; i++) {
          const s = 9 + rnd() * 11;
          add(
            (rnd() - 0.5) * 34,
            2.0 + rnd() * 3.5,
            (rnd() - 0.5) * 24,
            s * 1.15,
            s * 0.55,
            s,
            (rnd() - 0.5) * 0.5,
            rnd() * TAU,
            (rnd() - 0.5) * 0.5,
            i % 2 ? snowC : snowShade,
          );
        }
        // toppled black top hat (brim + crown) and orange carrot nose poking out of the snow
        const hx = side * (10 + rnd() * 8);
        const hz = (rnd() - 0.5) * 14;
        add(hx, 3.8, hz, 12, 1.8, 12, 0.85, rnd() * TAU, 0.45, '#1d1d22');
        add(hx + side * 2, 5.2, hz, 8.5, 9, 8.5, 0.85, rnd() * TAU, 0.45, '#1d1d22');
        add(side * (6 + rnd() * 10), 4.8, (rnd() - 0.5) * 12, 11, 2.6, 2.6, 0.2, rnd() * TAU, 0.35, '#ff7a1a');
        for (let i = 0; i < 2; i++) add((rnd() - 0.5) * 22, 4.2, (rnd() - 0.5) * 16, 2.6, 2.6, 2.6, rnd(), rnd(), rnd(), '#1d1d22');
      }
    } else {
      return null;
    }

    const im = new InstancedMesh(this.kit.geo.box, this.#wreckMat('#ffffff'), items.length);
    const m = (this._m4r ||= new THREE.Matrix4());
    const q = (this._qr ||= new THREE.Quaternion());
    const eu = (this._er ||= new THREE.Euler());
    const pos = (this._pr ||= new THREE.Vector3());
    const sc = (this._sr ||= new THREE.Vector3());
    const col = (this._cr ||= new THREE.Color());
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      m.compose(pos.set(it.x, it.y, it.z), q.setFromEuler(eu.set(it.rx, it.ry, it.rz)), sc.set(it.sx, it.sy, it.sz));
      im.setMatrixAt(i, m);
      im.setColorAt(i, col.set(it.color));
    }
    im.position.set(bx, 0, bz);
    im.castShadow = !low;
    im.receiveShadow = true;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    return im;
  }

  /** Rules ≥ 28 (retour 41): a wrecked house or chalet: a stand-in of it that sinks, tilts and squashes
   *  into the snow (~0.7 s), planks and tiles flying (pooled debris, 1.4 s at most), a cloud of snow. */
  #wreckAnim(e) {
    const rnd = G2.seededRand(`wreck|${e.zone}|${e.tag}|${e.i}`); // the same collapse on every screen
    const g = this.kit.geo;
    if (e.what === 'statue') return this.#statueFall(e);
    const house = e.what === 'house';
    const wallC = house ? HOUSE_COLORS[e.color % 4] : '#b07a4a';
    const roofC = house ? ROOF_COLORS[e.color % 4] : '#7f5539';
    const mat = (c) => this.#wreckMat(c);
    this.kit.prism ||= new THREE.CylinderGeometry(1, 1, 1, 3).rotateZ(Math.PI / 2);
    const root = new THREE.Group();
    const hgt = house ? 30 : 16;
    const wall = new THREE.Mesh(g.box, mat(wallC));
    wall.scale.set(e.w, hgt, e.h);
    wall.position.y = hgt / 2;
    const roof = new THREE.Mesh(this.kit.prism, mat(roofC));
    roof.scale.set(e.w + 8, e.h * 0.62, e.h * 0.62);
    roof.rotation.x = -Math.PI / 2;
    roof.position.y = hgt + e.h * 0.2;
    const snow = new THREE.Mesh(this.kit.prism, this.kit.snowSmooth);
    snow.scale.set(e.w + 9, e.h * 0.5, e.h * 0.5);
    snow.rotation.x = -Math.PI / 2;
    snow.position.y = hgt + e.h * 0.34;
    for (const m of [wall, roof, snow]) ((m.castShadow = true), root.add(m));
    root.position.set(e.x, 0, e.y);
    this.scene.add(root);
    (this.wrecks ||= []).push({ g: root, age: 0, tilt: (rnd() < 0.5 ? -1 : 1) * (0.18 + rnd() * 0.2) });
    // debris: planks / tiles / snow lumps, from the walls and the roof
    const n = house ? 26 : 14;
    for (let i = 0; i < n; i++) {
      const a = rnd() * TAU;
      const sp = 0.05 + rnd() * 0.13;
      const c = i % 3 === 0 ? roofC : i % 3 === 1 ? wallC : '#f4f8ff';
      this.#debris(
        e.x + (rnd() - 0.5) * e.w * 0.8,
        8 + rnd() * hgt,
        e.y + (rnd() - 0.5) * e.h * 0.8,
        Math.cos(a) * sp,
        0.12 + rnd() * 0.22,
        Math.sin(a) * sp,
        c,
        2.5 + rnd() * 4.5,
      );
    }
    // the cloud of snow it falls into
    this.burst(e.x, e.y, house ? 30 : 16, { color: [1, 1, 1], speed: 0.09, size: 9 + rnd() * 8, life: 1300, drag: 0.95, up: 0.06, grow: 2.2, alpha: 0.7 });
    this.burst(e.x, e.y, house ? 18 : 10, { color: [0.93, 0.96, 1], speed: 0.2, size: 4 + rnd() * 4, life: 800, drag: 0.93, up: 0.22 });
  }

  /** Rules ≥ 33 & #122: the giant snowman of a roundabout's statue topples off its plinth at the exact same
   *  size (statueMan(kit, 190)), a bit slower, then breaks into its persistent colliding snowballs on impact. */
  #statueFall(e) {
    const rnd = G2.seededRand(`wreck|${e.zone}|${e.tag}|${e.i}`); // the same collapse on every screen
    const root = new THREE.Group();
    const piv = new THREE.Group(); // pivot at the plinth's top
    piv.position.set(0, 18, 0);
    root.add(piv);
    const ux = e.ux ?? (rnd() < 0.5 ? -1 : 1);
    const uy = e.uy ?? 0;
    const yaw = -Math.atan2(uy, ux); // local +X points toward (ux, 0, uy)
    root.rotation.y = yaw;
    const s = statueMan(this.kit, 190); // exact same size and outfit as the standing statue
    s.rotation.y = -yaw; // keep initial world orientation identical so there is zero pop on hit
    piv.add(s);
    root.position.set(e.x, 0, e.y);
    this.scene.add(root);
    const toppleDur = 950;
    (this.wrecks ||= []).push({
      g: root,
      piv,
      age: 0,
      toppleDur,
      dur: 1020,
      topple: -1.48,
      landX: e.x + ux * 68,
      landY: e.y + uy * 68,
      ux,
      uy,
      landed: false,
      rnd,
    });
    // initial snow puff at the plinth as it begins to tip
    this.burst(e.x, e.y, 16, { color: [1, 1, 1], speed: 0.08, size: 8 + rnd() * 6, life: 1100, drag: 0.95, up: 0.06, grow: 1.8, alpha: 0.65 });
  }

  /** The flat-shaded materials of the wrecks (one per colour: they share one shader program). */
  #wreckMat(c) {
    const mats = (this.wreckMats ||= new Map());
    if (!mats.has(c)) mats.set(c, new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, flatShading: true }));
    return mats.get(c);
  }

  /** For the warm-up (#warmSamples): a wreck stand-in and a debris instance, so that the first house a roll
   *  wrecks does not compile its shaders in the middle of the run (a long hitch on a slow GPU). */
  #wreckSample() {
    const g = new THREE.Group();
    const wall = new THREE.Mesh(this.kit.geo.box, this.#wreckMat('#b07a4a'));
    wall.castShadow = true;
    const im = new InstancedMesh(this.kit.geo.box, this.#wreckMat('#ffffff'), 1);
    im.setMatrixAt(0, new THREE.Matrix4());
    im.setColorAt(0, new THREE.Color(1, 1, 1));
    im.castShadow = true;
    g.add(wall, im);
    return g;
  }

  #debris(x, y, z, vx, vy, vz, color, size) {
    const N = 96;
    if (!this.debris) {
      const mesh = new InstancedMesh(this.kit.geo.box, this.#wreckMat('#ffffff'), N);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      for (let i = 0; i < N; i++) mesh.setColorAt(i, new THREE.Color(1, 1, 1));
      this.scene.add(mesh);
      this.debris = { mesh, list: Array.from({ length: N }, () => ({ age: 1, life: 0 })), next: 0, live: 0 };
    }
    const D = this.debris;
    const di = D.next;
    const d = D.list[di];
    D.next = (di + 1) % N; // the oldest one is reused
    Object.assign(d, {
      x,
      y,
      z,
      vx,
      vy,
      vz,
      size,
      age: 0,
      life: 900 + Math.random() * 500,
      rx: Math.random() * TAU,
      ry: Math.random() * TAU,
      spin: (Math.random() - 0.5) * 0.02,
      flat: 0.25 + Math.random() * 0.3,
    });
    D.mesh.setColorAt(di, (this._dc ||= new THREE.Color()).set(color));
    D.mesh.instanceColor.needsUpdate = true;
    D.live = 1;
  }

  #stepWrecks(dt) {
    for (const w of this.wrecks) {
      w.age += dt;
      if (w.piv) {
        // the statue: tips over steadily (slower fall, #122), bursts into debris & persistent balls on impact
        const td = w.toppleDur || 950;
        const k = Math.min(1, w.age / td);
        w.piv.rotation.z = w.topple * k * k;
        if (!w.landed && w.age >= td * 0.94) {
          w.landed = true;
          const rnd = w.rnd || Math.random;
          for (let i = 0; i < 28; i++) {
            const a = rnd() * TAU;
            const sp = 0.05 + rnd() * 0.14;
            const c = i < 3 ? '#1d1d22' : i < 5 ? '#d92828' : '#f4f8ff';
            this.#debris(
              w.landX + (rnd() - 0.5) * 35,
              10 + rnd() * 35,
              w.landY + (rnd() - 0.5) * 35,
              Math.cos(a) * sp + w.ux * 0.04,
              0.1 + rnd() * 0.18,
              Math.sin(a) * sp + w.uy * 0.04,
              c,
              3 + rnd() * 5,
            );
          }
          this.burst(w.landX, w.landY, 32, { color: [1, 1, 1], speed: 0.11, size: 11 + rnd() * 8, life: 1400, drag: 0.95, up: 0.07, grow: 2.2, alpha: 0.72 });
        }
        if (w.age >= w.dur) this.scene.remove(w.g);
        continue;
      }
      const k = Math.min(1, w.age / 700);
      const e = k * k;
      w.g.scale.set(1 + 0.12 * e, Math.max(0.02, 1 - e), 1 + 0.12 * e);
      w.g.rotation.z = w.tilt * e;
      w.g.position.y = -4 * e;
      if (k >= 1) this.scene.remove(w.g);
    }
    this.wrecks = this.wrecks.filter((w) => w.age < (w.dur || 700));
    const D = this.debris;
    if (!D) return;
    const m = (this._m4d ||= new THREE.Matrix4());
    const q = (this._qd ||= new THREE.Quaternion());
    const eu = (this._ed ||= new THREE.Euler());
    const pos = (this._pd ||= new THREE.Vector3());
    const sc = (this._sd ||= new THREE.Vector3());
    let n = 0;
    for (let i = 0; i < D.list.length; i++) {
      const d = D.list[i];
      if (d.age >= d.life) {
        D.mesh.setMatrixAt(i, m.makeScale(0, 0, 0));
        continue;
      }
      d.age += dt;
      d.vy -= 0.0009 * dt;
      d.x += d.vx * dt;
      d.z += d.vz * dt;
      d.y += d.vy * dt;
      if (d.y < 1) ((d.y = 1), (d.vy *= -0.25), (d.vx *= 0.6), (d.vz *= 0.6), (d.spin *= 0.5));
      d.rx += d.spin * dt;
      d.ry += d.spin * 0.7 * dt;
      const s = Math.max(0, d.size * Math.min(1, (d.life - d.age) / 300)); // shrinks away at the end
      m.compose(pos.set(d.x, d.y, d.z), q.setFromEuler(eu.set(d.rx, d.ry, 0)), sc.set(s, s * d.flat, s * 0.6));
      D.mesh.setMatrixAt(i, m);
      n++;
    }
    D.mesh.count = D.list.length; // the dead ones are scaled to nothing
    D.mesh.instanceMatrix.needsUpdate = true;
    D.mesh.visible = n > 0; // all of them scaled to nothing: nothing to draw
    D.live = n > 0 ? 1 : 0;
  }

  #visHalfX() {
    const hf = ((this.fov / 2) * Math.PI) / 180;
    const maxDist = Math.max(this.dist * (this.zoomAll ?? this.speedZoom * (1 + clamp(this.camAlt / 130, 0, 1) * 0.26)), this.dist * 1.46);
    const topDepth = (maxDist * Math.sin(this.pitch) + (this.camAlt || 0)) / Math.sin(Math.max(0.2, this.pitch - hf));
    return topDepth * Math.tan(hf) * this.camera.aspect * 1.15;
  }

  /** Give each shared static InstancedMesh geometry its own clone so every mesh keeps its VAO. */
  #unshareInstanced() {
    const users = new Map();
    this.scene.traverse((o) => {
      if (!o.isInstancedMesh) return;
      const g = o.geometry;
      (users.get(g) || users.set(g, []).get(g)).push(o);
    });
    const copies = (this.instCopies ||= []);
    for (const [g, list] of users) {
      if (list.length < 2 || g.userData.instCopy) continue;
      if (Object.values(g.attributes).some((a) => a.usage !== THREE.StaticDrawUsage || a.isInterleavedBufferAttribute)) continue;
      for (const o of list.slice(1)) {
        const c = g.clone();
        c.userData.instCopy = true;
        o.geometry = c;
        copies.push(o);
      }
    }
    for (let i = copies.length - 1; i >= 0; i--) {
      const o = copies[i];
      let top = o;
      while (top.parent) top = top.parent;
      if (top === this.scene) continue;
      o.geometry.dispose();
      copies.splice(i, 1);
    }
  }

  /** Rules ≥ 24: the plough's ridges (both sides, they stay) and its piles (two layers at most). */
  #plowStacks(h, v, sim, onZ = true) {
    const plowLo = Boolean(this.q.plowLo);
    if (plowLo && !onZ) {
      v.ridge2.visible = false;
      v.stacks.visible = false;
      return;
    }
    const m = (this._m4 ||= new THREE.Matrix4());
    const q = (this._q4 ||= new THREE.Quaternion());
    const pos = (this._p4 ||= new THREE.Vector3());
    const sc = (this._s4 ||= new THREE.Vector3());
    // the ridges stay (snow from the passes before): built once, on both sides
    const maxHalfX = plowLo ? Math.max((this.q.carExt ?? 380) + W / 2, Math.ceil(this.#visHalfX() + 120)) : Infinity;
    const rk2 = plowLo ? 'lo:' + Math.ceil(maxHalfX / 50) : 'built';
    if (v.ridge2Key !== rk2) {
      v.ridge2Key = rk2;
      let n2 = 0;
      [-1, 1].forEach((side, si) => {
        const y = h.y + side * (h.h / 2 + 15);
        v.ridge2Lumps.forEach((l) => {
          if (plowLo && Math.abs(l.x - W / 2) > maxHalfX) return;
          m.compose(pos.set(l.x, -0.5, y + l.dz * side), q, sc.set(l.sx, l.sy * (si ? 1.1 : 0.95), l.sz));
          v.ridge2.setMatrixAt(n2++, m);
        });
      });
      v.ridge2.count = n2;
      v.ridge2.instanceMatrix.needsUpdate = n2 > 0;
    }
    v.ridge2.visible = v.ridge2.count > 0;
    const piles = plowStacks(h, sim.t);
    const layers = piles.map((pl) => stackLayers(sim.piles, h, pl));
    const key = (plowLo ? 'lo:' : '') + piles.map((pl, i) => pl.k + '.' + layers[i]).join(',');
    if (key !== v.stacksKey) {
      v.stacksKey = key;
      let i = 0;
      piles.forEach((pl, pi) => {
        for (const [dx, dy, dz, sx, sy, sz, layer] of STACK_LUMPS) {
          if (plowLo && layer > layers[pi]) continue;
          const s = layer <= layers[pi] ? pl.size : 0;
          m.compose(pos.set(pl.x + dx * pl.size * (pl.j % 2 ? -1 : 1), dy * pl.size, pl.y + dz * pl.size), q, sc.set(sx * s, sy * s, sz * s));
          v.stacks.setMatrixAt(i++, m);
        }
      });
      if (plowLo) {
        v.stacks.count = i;
        v.stacks.instanceMatrix.needsUpdate = i > 0;
      } else {
        v.stacks.instanceMatrix.needsUpdate = true;
      }
    }
    v.stacks.visible = plowLo ? v.stacks.count > 0 : true;
  }

  #updateHazards(chunks, sim, zTop, zBot, time) {
    this.hazards ||= new Map();
    const seen = new Set();
    const plowLo = Boolean(this.q.plowLo);
    const zPad = plowLo ? 160 : 300;
    for (const c of chunks) {
      for (const h of c.hazards || []) {
        const y = h.y ?? (c.i - 0.5) * -CHUNK;
        // rules ≥ 52: a grizzly charges far from his den: kept while the den or the bear is around
        const by = h.kind === 'grizzly' ? (sim.bears?.get(h.id)?.y ?? y) : y;
        const out = (yy) => yy < zTop - zPad || yy > zBot + zPad;
        if (out(y) && out(by)) continue;
        let v = this.hazards.get(h.id);
        if (!v) {
          v = this.#piece(`danger|${sim.seed}|${h.id}|${plowLo}`, Math.max(y, by), 'danger', () => buildHazard(this.kit, h, { plowLo }));
          if (!v) continue;
          this.scene.add(v.root);
          this.hazards.set(h.id, v);
        }
        seen.add(h.id);
        if (h.kind === 'plow' || h.kind === 'salt') {
          const L = laneAt(h, sim.t);
          const onZ = !plowLo || (h.y + (h.h || 60) > this.viewTop - 160 && h.y - (h.h || 60) < this.camBottom + 160);
          if (v.ridge2 && sim.rules >= 24) this.#plowStacks(h, v, sim, onZ);
          if (v.ridge) {
            const rd = sim.rules >= 22 && sim.rules < 24 ? plowRidge(h, sim.t) : null;
            v.ridge.visible = Boolean(rd) && onZ;
            const rk = rd ? `${rd.k}:${Math.round(rd.x0 / 4)}:${Math.round(rd.x1 / 4)}` : '';
            if (rd && onZ && rk !== v.ridgeKey) {
              v.ridgeKey = rk;
              const m = new THREE.Matrix4();
              const q = new THREE.Quaternion();
              const pos = new THREE.Vector3();
              const sc = new THREE.Vector3();
              if (plowLo) {
                let nr = 0;
                v.ridgeLumps.forEach((l) => {
                  if (l.x < rd.x0 || l.x > rd.x1) return;
                  m.compose(pos.set(l.x, -0.5, rd.y + l.dz * rd.side), q, sc.set(l.sx, l.sy, l.sz));
                  v.ridge.setMatrixAt(nr++, m);
                });
                v.ridge.count = nr;
                v.ridge.visible = nr > 0;
                v.ridge.instanceMatrix.needsUpdate = nr > 0;
              } else {
                v.ridgeLumps.forEach((l, i) => {
                  const on = l.x >= rd.x0 && l.x <= rd.x1;
                  m.compose(pos.set(l.x, -0.5, rd.y + l.dz * rd.side), q, on ? sc.set(l.sx, l.sy, l.sz) : sc.set(0, 0, 0));
                  v.ridge.setMatrixAt(i, m);
                });
                v.ridge.instanceMatrix.needsUpdate = true;
              }
            }
          }
          if (v.piles) {
            for (const pile of v.piles) pile.visible = false;
            if (sim.rules >= 22 && sim.rules < 24)
              for (const pl of plowPiles(h, sim.t)) {
                const pile = v.piles[pl.j];
                pile.visible = !sim.piles.has(pileKey(h, pl));
                pile.position.set(pl.x, 0, pl.y);
              }
          }
          // drawn also before it enters and after it leaves the lane, out of sight (retour 29)
          const passes = laneFronts(h, sim.t, LANE_EXT);
          v.vehicle.visible = passes.length > 0;
          v.vehicle2.visible = passes.length > 1;
          if (passes[0]) v.vehicle.position.x = passes[0].front;
          if (passes[1]) v.vehicle2.position.x = passes[1].front;
          if (passes.length) v.beacon.material.emissiveIntensity = Math.floor(time / 250) % 2 ? 3 : 0.2;
          if (L.on) {
            if (h.kind === 'plow' && Math.random() < 0.6)
              this.fx.push({
                x: L.front + h.dir * (30 + Math.random() * 20),
                y: 6 + Math.random() * 10,
                z: h.y + (Math.random() - 0.5) * h.h,
                vx: h.dir * (0.1 + Math.random() * 0.1),
                vz: (Math.random() - 0.5) * 0.08,
                vy: 0.08 + Math.random() * 0.06,
                age: 0,
                life: 600,
                size: 4 + Math.random() * 4,
                color: [1, 1, 1],
                add: false,
                drag: 0.95,
                grow: 0.3,
                alpha: 0.9,
              });
          }
          if (v.strip) {
            const st = saltStrip(h, sim.t);
            v.strip.visible = Boolean(st);
            if (st) saltStripMesh(v.strip, st, h.dir);
          }
        } else if (h.kind === 'dog') {
          const d = sim.dogs?.get(h.id);
          const home = d?.mode === 'home' || !d;
          let x = home ? h.x + (h.x < 160 ? 22 : -22) : d.x;
          let z = home ? h.y + 6 : d.y;
          // on him (the sim keeps him a little inside the snowman's body): drawn at its edge, his snout in the snow
          const me = sim.p;
          const ex = x - me.x;
          const ez = z - me.y;
          const ed = Math.sqrt(ex * ex + ez * ez);
          const edge = me.w * 0.33 + 14;
          const onHim = !home && !me.dead && ed < edge; // chasing, or given up right there
          if (onHim && ed > 0.01) ((x = me.x + (ex / ed) * edge), (z = me.y + (ez / ed) * edge));
          const px = v.dog.position.x;
          const pz = v.dog.position.z;
          if (onHim && d.mode === 'chase') v.dog.rotation.y = Math.atan2(-(me.y - z), me.x - x);
          else if (Math.abs(x - px) + Math.abs(z - pz) > 0.2) v.dog.rotation.y = Math.atan2(-(z - pz), x - px);
          v.dog.position.set(x, 0, z);
          const run = d?.mode === 'chase';
          // rules ≥ 51: a quick lunge, head down, on each bite (d.bit: sim time of the last one)
          const k = run && d.bites ? (sim.t - d.bit) / 220 : 1;
          const lunge = k >= 0 && k < 1 ? Math.sin(Math.PI * k) : 0;
          v.body.position.y = 7 + (run ? Math.abs(Math.sin(time * 0.03)) * 3 : 0) - lunge * 2;
          v.body.position.x = lunge * 6;
          v.body.rotation.z = -lunge * 0.45;
          v.tail.rotation.y = Math.sin(time * (run ? (d.bites ? 0.09 : 0.05) : 0.015)) * 0.7;
        } else if (h.kind === 'sun') {
          const ps = sunPatches(h, sim.t);
          ps.forEach((p, k) => {
            v.patches[k].position.set(p.x, 0.7, p.y);
            v.patches[k].scale.set(p.r * 2.6, 1, p.r * 2.6);
          });
        } else if (h.kind === 'ufo') {
          v.update(sim, time, this.fx, this.quality === 'low');
        } else if (h.kind === 'grizzly') {
          v.update(sim, time, this.trails, zTop, zBot);
        }
      }
    }
    for (const [id, v] of this.hazards) {
      if (seen.has(id)) continue;
      this.scene.remove(v.root);
      v.dispose?.();
      this.hazards.delete(id);
    }
  }

  /** Active power-up or invulnerable roll: a glowing ring under the snowman, and its particles. */
  #aura(v, p, R) {
    const rolling = p.dash > 0;
    const kind = rolling ? 'roll' : p.scarf > 0 ? 'scarf' : p.magnet > 0 ? 'magnet' : p.aimant > 0 ? 'aimant' : p.cocoa > 0 ? 'cocoa' : null;
    if (!v.aura) {
      v.aura = new THREE.Mesh(
        this.kit.geo.plane,
        new THREE.MeshBasicMaterial({ map: this.kit.glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      v.aura.position.y = 0.7;
      v.root.add(v.aura);
    }
    v.aura.visible = Boolean(kind);
    if (!kind) return;
    if (rolling) {
      const pulse = 0.72 + 0.28 * Math.sin(this.time * 0.035);
      v.aura.material.color.set('#8ee0ff');
      v.aura.material.opacity = 0.85 * pulse;
      v.aura.scale.set(R * 5, 1, R * 5);
      return;
    }
    const left = p[kind] / { scarf: 360, magnet: 480, aimant: 720, cocoa: 240 }[kind];
    const blink = left < 0.25 ? 0.5 + 0.5 * Math.sin(this.time * 0.03) : 1; // about to end: it blinks
    v.aura.material.color.set(kind === 'aimant' ? '#f2a900' : AURA[kind]);
    v.aura.material.opacity = 0.75 * blink;
    v.aura.scale.set(R * 4.2, 1, R * 4.2);
    if (kind === 'magnet' || kind === 'aimant') {
      // little blue/gold sparks spiralling in
      if (Math.random() < 0.55 && this.fx.length < 1300) {
        const a = Math.random() * TAU;
        const d = kind === 'aimant' ? 85 : 110;
        const col = kind === 'aimant' ? [1, 0.82, 0.25] : [0.45, 0.75, 1];
        this.fx.push({
          x: p.x + Math.cos(a) * d,
          y: 3 + Math.random() * 8,
          z: p.y + Math.sin(a) * d,
          vx: -Math.cos(a) * 0.18,
          vz: -Math.sin(a) * 0.18,
          vy: 0,
          age: 0,
          life: 450,
          size: 2.2,
          color: col,
          add: true,
          drag: 1,
          grow: 0,
          alpha: 0.9,
        });
      }
      // visible snow grains lifted from the ground around the snowman and pulled inward (0 extra draw calls)
      if (p.fresh >= 2 && !(p.air > 0) && this.fx.length < 1300) {
        const n = this.quality === 'low' ? 1 : 3;
        for (let i = 0; i < n; i++) {
          const a = Math.random() * TAU;
          const d = R * 1.4 + Math.random() * 72;
          const spd = 0.2 + Math.random() * 0.09;
          this.fx.push({
            x: p.x + Math.cos(a) * d,
            y: 1 + Math.random() * 3.5,
            z: p.y + Math.sin(a) * d,
            vx: -Math.cos(a) * spd,
            vz: -Math.sin(a) * spd,
            vy: 0.03 + Math.random() * 0.03,
            age: 0,
            life: 320 + Math.random() * 140,
            size: 3.4 + Math.random() * 2.4,
            color: [0.96, 0.99, 1],
            add: false,
            drag: 1,
            grow: 0,
            alpha: 0.96,
          });
        }
      }
    } else if (kind === 'scarf' && Math.random() < 0.35) {
      this.fx.push({
        x: p.x + (Math.random() - 0.5) * R * 2,
        y: R * 1.6 + Math.random() * R,
        z: p.y + (Math.random() - 0.5) * R * 2,
        vx: 0,
        vz: 0,
        vy: 0.03,
        age: 0,
        life: 500,
        size: 2,
        color: [1, 0.85, 0.3],
        add: true,
        drag: 0.97,
        grow: 0,
        alpha: 1,
      });
    } else if (kind === 'cocoa' && Math.random() < 0.2) {
      this.burst(p.x, p.y, 1, { color: [1, 1, 1], speed: 0.01, size: 6, life: 800, up: 0.06, grow: 1.6, alpha: 0.5 });
    }
  }

  /** A cannon, in small steps (a build job). */
  *#cannonSteps(s, t) {
    const v = buildCannon(this.kit, s.kind === 'fire', s.count);
    yield;
    if (gfx('cannon')) G2.upgradeCannon(this.kit, v, s.kind === 'fire');
    yield;
    mergeCannon(v, s.speed > 70, this.cannonGeo);
    v.root.position.set(s.x, 0, s.y);
    v.root.scale.setScalar(cannonScale(s));
    v.blob.rotation.y = this.shAngle;
    v.blob.scale.set(74, 1, 52);
    v.blob.position.set(this.shDx * 14, 0.25, this.shDz * 14);
    yield;
    if (v.tick) yield* this.#prewarm(() => v.tick(this, t), 2500); // its smoke / cold breath already rising
    return v;
  }

  #updateCannons(chunks, sim, zTop, zBot) {
    const t = sim.t;
    const seen = new Set();
    for (const c of chunks) {
      c.spawners.forEach((s, si) => {
        if (s.kind === 'car' || s.chimney || s.y < zTop - 60 || s.y > zBot + 60) return;
        const key = `${sim.seed}|${c.i}:${si}`;
        let v = this.cannons.get(key);
        if (!v) {
          v = this.#piece('canon|' + key, s.y, 'canon', () => this.#cannonSteps(s, t));
          if (!v) return;
          v.blob.visible = this.blobs;
          this.scene.add(v.root);
          this.cannons.set(key, v);
        }
        seen.add(key);
        const b = t / s.speed;
        const k = Math.floor(b);
        const theta = s.ang + s.rot * k;
        v.head.rotation.y = -theta;
        const recoil = s.speed > 70 && spawnerFires(s, k) ? 1 - (b - k) : 0;
        v.barrels.forEach((br, j) => (br.position.x = j === 0 ? -recoil * 4 : 0));
        if (s.kind === 'fire') v.core.material.emissiveIntensity = 1.8 + Math.sin(t * 0.012 + s.x) * 0.45 + Math.sin(t * 0.031 + s.y) * 0.2;
        v.tick?.(this, t);
      });
    }
    for (const [key, v] of this.cannons) {
      if (seen.has(key)) continue;
      this.scene.remove(v.root);
      this.cannons.delete(key);
    }
  }

  #updateCars(chunks, sim, zTop, zBot) {
    const list = [];
    const visHalfX = this.#visHalfX();
    const czPad = this.q.carZPad;
    const czTop = czPad != null ? this.viewTop - czPad : zTop - 80;
    const czBot = czPad != null ? this.camBottom + czPad : zBot + 80;
    const ext = this.q.carExt != null ? Math.max(this.q.carExt, Math.ceil(visHalfX - W / 2 + 120)) : CAR_EXT;
    for (const c of chunks) if (c.roads.some((r) => r.y < czBot && r.y + ROAD_H > czTop)) carsVisual(c, sim.t, ext, list);
    // rules ≥ 23: the cars of a road crossing, any heading, on their whole way (in and out of view)
    for (const c of chunks)
      if (c.zone?.kind === 'carrefour' && c.zone.y0 < czBot + 300 && c.zone.y1 > czTop - 300) {
        const from = list.length;
        crossCars(c.zone, sim.t, list, false);
        if (gfx('car')) carMotion(c.zone, sim.t, list, from); // braking, waiting, pulling away (pitch, brake lights)
      }
    const maxX = this.q.carMaxX > 0 ? Math.max(this.q.carMaxX, visHalfX + 120, W / 2 + ext) : 0;
    if (czPad != null || maxX > 0) {
      for (let i = list.length; i--;) {
        const c = list[i];
        if ((czPad != null && (c.y < czTop - 160 || c.y > czBot + 160)) || (maxX > 0 && Math.abs(c.x - W / 2) > maxX)) list.splice(i, 1);
      }
    }
    if (sim.wrecks?.size) for (let i = list.length; i--;) if (sim.wrecks.has(list[i].key)) list.splice(i, 1); // rules ≥ 31: broken on a stone (marchand3d.js)
    const seen = new Set();
    if (gfx('car')) {
      // v2 cars: all instanced (fleets.js), their look kept while they are around
      this.carFleet ||= new CarFleet(this.kit, this.scene);
      const looks = (this.carLooks ||= new Map());
      for (const c of list) {
        seen.add(c.key);
        let look = looks.get(c.key);
        if (!look) looks.set(c.key, (look = carLook(c.look)));
        c.look = look;
      }
      for (const k of looks.keys()) if (!seen.has(k)) looks.delete(k);
      this.carFleet.update(list, this.camera, this.blobs, !this.warm?.done, this.shDx, this.shDz, {
        halos: (this.q.carHalos ?? 1) !== 0,
        cones: (this.q.carCones ?? 1) !== 0,
      });
      this.#exhaust(list, zTop, zBot);
    }
    for (const c of gfx('car') ? [] : list) {
      seen.add(c.key);
      let v = this.cars.get(c.key);
      if (!v) {
        v = this.carPool.pop() || buildCar(this.kit, this.carGeo); // v1 look (?gfx=v1)
        const look = carLook(c.look);
        v.paint.color.copy(look.color);
        v.stripe.visible = look.stripe;
        v.cabin.geometry = look.van ? this.carGeo.vanCabin : this.carGeo.cabin;
        v.roof.geometry = look.van ? this.carGeo.vanRoof : this.carGeo.roof;
        v.setVan?.(look.van);
        v.blob.visible = this.blobs;
        v.root.rotation.y = c.vx > 0 ? 0 : Math.PI;
        this.scene.add(v.root);
        this.cars.set(c.key, v);
      }
      v.root.position.set(c.x, 0, c.y);
    }
    // spot lights: the cars nearest the snowman (in front of the field first); none shown on any level
    // (q.carLights 0): no cars to sort then
    let lit = false;
    for (const s of this.carLights) lit ||= s.visible;
    const p = sim.p;
    const near = lit ? list.filter((c) => c.x > -260 && c.x < W + 260 && c.y > zTop && c.y < zBot) : [];
    if (lit) near.sort((a, b) => Math.abs(a.y - p.y) + Math.abs(a.x - W / 2) * 0.3 - (Math.abs(b.y - p.y) + Math.abs(b.x - W / 2) * 0.3));
    this.carLights.forEach((s, i) => {
      const c = near[i];
      if (!c || !s.visible) return void (s.intensity = 0);
      const fx = c.cross ? c.ca : Math.sign(c.vx);
      const fy = c.cross ? c.sa : 0;
      s.position.set(c.x + fx * 40, 13, c.y + fy * 40);
      s.target.position.set(c.x + fx * 170, 0, c.y + fy * 170);
      s.intensity = this.night ? 9000 : 5200;
    });
    for (const [key, v] of this.cars) {
      if (seen.has(key)) continue;
      this.scene.remove(v.root);
      this.cars.delete(key);
      this.carPool.push(v);
    }
  }

  /** Exhaust in the cold: a faint puff now and then from the cars in view, a few more from one
   *  pulling away (pitch > 0), fewer from one that brakes or waits. At most 3 a frame, the crossing cars
   *  (at the end of the list) first. */
  #exhaust(list, zTop, zBot) {
    if (this.quality === 'low') return;
    const dt = this.lastDt || 16;
    let left = 3;
    for (let i = list.length; i--;) {
      const c = list[i];
      if (c.y < zTop - 40 || c.y > zBot + 40 || c.x < -40 || c.x > W + 40) continue;
      const pull = c.pitch > 0.2 ? c.pitch : 0;
      const rate = c.brake ? 0.0004 : pull ? 0.012 * pull : 0.0012; // puffs per ms
      if (Math.random() > rate * dt) continue;
      const fx = c.cross ? c.ca : Math.sign(c.vx) || 1;
      const fy = c.cross ? c.sa : 0;
      // the pipe: under the back bumper, on the right side (local x -47, z 11)
      G2.puff(this, c.x - 47 * fx - 11 * fy, 3, c.y - 47 * fy + 11 * fx, {
        vx: -fx * 0.02 + (Math.random() - 0.5) * 0.01,
        vz: -fy * 0.02 + (Math.random() - 0.5) * 0.01,
        vy: 0.015,
        size: 3 + Math.random() * 2 + 2 * pull,
        grow: 2,
        life: 900 + 500 * pull,
        alpha: 0.28 + 0.2 * pull,
        color: [0.86, 0.88, 0.92],
      });
      if (!--left) break;
    }
  }

  #updateBalls(sim, zTop, zBot) {
    const m = (this._m4 ||= new THREE.Matrix4());
    const q = (this._q4 ||= new THREE.Quaternion());
    q.identity();
    const v3 = (this._v3 ||= new THREE.Vector3());
    const s3 = (this._s3 ||= new THREE.Vector3());
    let ns = 0;
    let nf = 0;
    let nb = 0;
    let nc = 0;
    if (CONTRAST) {
      // under the pickups (floating: a small soft dot that says where they are on the snow)
      for (const f of this._visFlakes) if (nc < 1600) this.contacts.setMatrixAt(nc++, m.compose(v3.set(f.x, 0.34, f.y), q, s3.set(15, 1, 15)));
      for (const it of this._visPickups) if (nc < 1600) this.contacts.setMatrixAt(nc++, m.compose(v3.set(it.x, 0.34, it.y), q, s3.set(20, 1, 20)));
    }
    const fires = (this._fires ||= []);
    fires.length = 0;
    const visitBall = (b) => {
      if (b.y < zTop || b.y > zBot) return;
      const r = ballHalf(b) * 1.25;
      if (b.kind === 0) {
        if (ns >= 1500) return;
        this.snowballs.setMatrixAt(ns++, m.compose(v3.set(b.x, r, b.y), q, s3.set(r, r, r)));
        if (gfx('ball')) G2.ballFx(this, b, false, r);
        if (this.blobs && nb < 1500)
          this.ballBlobs.setMatrixAt(
            nb++,
            m.compose(v3.set(b.x + this.shDx * r * 0.85, 0.3, b.y + this.shDz * r * 0.85), this.shQuat, s3.set(r * 3.5, 1, r * 2.5)),
          );
        if (CONTRAST && nc < 1600) this.contacts.setMatrixAt(nc++, m.compose(v3.set(b.x, 0.34, b.y), q, s3.set(r * 3, 1, r * 3)));
      } else {
        if (nf >= 1500) return;
        const fr = ballHalf(b) * 1.4;
        const fl = 1 + Math.sin(this.wt * 0.03 + b.spin * 50) * 0.08;
        this.fireballs.setMatrixAt(nf, m.compose(v3.set(b.x, 8, b.y), q, s3.set(fr * fl, fr * fl, fr * fl)));
        this.fireGlow.set(nf, b.x, 6, b.y, fr * 2.2 * fl, 1, 0.36, 0.04, 0.3); // small: a wide orange disc on the snow read as a fake light
        this.fireHalo.set(nf, b.x, 8, b.y, fr * 2.0 * fl, 0.55, 0.22, 0.02, 0.5);
        if (gfx('ball')) G2.ballFx(this, b, true, fr);
        if (Math.random() < (gfx('ball') ? 0.3 : 0.12) && this.fx.length < 1100)
          this.fx.push({
            x: b.x + (Math.random() - 0.5) * fr,
            y: 10 + Math.random() * 6,
            z: b.y + (Math.random() - 0.5) * fr,
            vx: (Math.random() - 0.5) * 0.03,
            vz: (Math.random() - 0.5) * 0.03,
            vy: 0.02 + Math.random() * 0.03,
            age: 0,
            life: 380 + Math.random() * 300,
            size: 1.2 + Math.random() * 1.4,
            color: FIRE_SPARKS[Math.random() < 0.5 ? 0 : 1],
            add: true,
            drag: 0.97,
            grow: 0,
            alpha: 1,
          });
        nf++;
        fires.push(b);
      }
    };
    for (const b of sim.own) visitBall(b);
    for (const cw of sim.active.values()) for (const b of cw.balls) visitBall(b);
    // shots gone since the last frame (on a car, a hay bale, the snowman, at the end of their life, out
    // of the field) burst and spread on the ground (splashes.js); not when a run starts or the clock jumps
    const prevSeen = this.ballSeen;
    const live = (this._ballSeenNext ||= new Map());
    live.clear();
    for (const b of sim.own) live.set(b.id, b);
    for (const cw of sim.active.values()) for (const b of cw.balls) live.set(b.id, b);
    const away = this.ballsAway || [];
    let added = 0;
    if (prevSeen && this.ballSim === sim && sim.t >= this.ballT && sim.t - this.ballT < 1000) {
      for (const [id, b] of prevSeen) {
        if (live.has(id) || b.y < zTop || b.y > zBot) continue;
        if (id[0] !== 'o' && !sim.active.has(parseInt(id, 10))) continue; // its piece of the map is no longer simulated
        if (id[0] === 'o' && sim.p.dead) continue; // the snow he lost: nothing on the ground at his death
        let gone = false; // on the snowman, deflected or rolled through (the event is at its last place)
        for (let i = 0; i < away.length && !gone; i += 2) gone = Math.abs(away[i] - b.x) < 1 && Math.abs(away[i + 1] - b.y) < 1;
        if (gone) continue;
        const fire = b.kind === 1;
        this.splashes.add(this.fx, b, ballHalf(b) * (fire ? 1.4 : 1.25), fire, !fire && this.#snowAt(sim, b.x, b.y));
        added++;
        // a fireball that just went out on the snow (not eaten, not on a car): steam and a wet print
        if (fire && sim.t >= b.die - 60 && b.x > -20 && b.x < W + 20) {
          G2.fireFizzle(this, b.x, b.y, b.scale);
          this.trails.stamp(b.x, b.y, ballHalf(b) * 2.6, 0, 0, 0.5);
        }
      }
    }
    away.length = 0;
    if (added) this.splashes.update(0); // drawn from this frame on
    this.ballSeen = live;
    this._ballSeenNext = prevSeen || new Map();
    this.ballSim = sim;
    this.ballT = sim.t;
    // the balls of those splashes flatten on the ground (their first frames)
    this.splashes.squash((x, y, z, sxz, sy, fire) => {
      if (fire) {
        if (nf >= 1500) return;
        this.fireballs.setMatrixAt(nf, m.compose(v3.set(x, y, z), q, s3.set(sxz, sy, sxz)));
        this.fireGlow.set(nf, x, y, z, sxz * 2.2, 1, 0.36, 0.04, 0.3);
        this.fireHalo.set(nf++, x, y, z, sxz * 2.0, 0.55, 0.22, 0.02, 0.5);
      } else if (ns < 1500) this.snowballs.setMatrixAt(ns++, m.compose(v3.set(x, y, z), q, s3.set(sxz, sy, sxz)));
    });
    // an empty one is left out of the frame (three would still set up its program, in each pass), except
    // during the shader warm-up (its program compiles then); only the instances in use go to the GPU
    const warm = !this.warm?.done;
    this.snowballs.count = ns;
    this.fireballs.count = nf;
    this.ballBlobs.count = nb;
    this.snowballs.visible = ns > 0 || warm;
    this.fireballs.visible = nf > 0 || warm;
    this.ballBlobs.visible = this.blobs && (nb > 0 || warm);
    if (CONTRAST) {
      this.contacts.count = nc;
      this.contacts.visible = nc > 0 || warm;
      sendFirst(this.contacts.instanceMatrix, nc);
    }
    sendFirst(this.snowballs.instanceMatrix, ns);
    sendFirst(this.fireballs.instanceMatrix, nf);
    sendFirst(this.ballBlobs.instanceMatrix, nb);
    this.fireGlow.commit(nf, warm);
    this.fireHalo.commit(nf, warm);
    // the nearest fireballs light the snow (skip work when all fire lights are hidden, e.g. low quality)
    let anyLight = false;
    for (let i = 0; i < this.fireLights.length; i++) {
      if (this.fireLights[i].visible) {
        anyLight = true;
        break;
      }
    }
    if (anyLight) {
      const p = sim.p;
      const k = this.fireLights.length;
      for (let i = 0; i < k && i < fires.length; i++) {
        let best = i;
        let bestD = (fires[i].x - p.x) ** 2 + (fires[i].y - p.y) ** 2;
        for (let j = i + 1; j < fires.length; j++) {
          const d = (fires[j].x - p.x) ** 2 + (fires[j].y - p.y) ** 2;
          if (d < bestD) {
            bestD = d;
            best = j;
          }
        }
        if (best !== i) {
          const tmp = fires[i];
          fires[i] = fires[best];
          fires[best] = tmp;
        }
      }
      for (let i = 0; i < k; i++) {
        const l = this.fireLights[i];
        if (!l.visible) continue;
        const b = fires[i];
        if (b) {
          l.position.set(b.x, 22, b.y);
          l.intensity = 420 * Math.min(1.2, b.scale);
        } else l.intensity = 0;
      }
    }
  }

  /** The ground at (x, y) is snow: no road, no lake, river, rails, lava, workshop, crossing or salt
   *  there. For the splash of a snowball (splashes.js). */
  #snowAt(sim, x, y) {
    for (const cw of sim.active.values()) {
      const c = cw.chunk;
      for (const r of c.roads) if (y > r.y - 4 && y < r.y + ROAD_H + 4) return false;
      const z = c.zone;
      if (z && y > z.y0 && y < z.y1 && HARD_ZONES.has(z.kind)) return false;
      for (const h of c.hazards || []) {
        if (h.kind !== 'salt' || Math.abs(y - h.y) >= h.h / 2) continue;
        const st = saltStrip(h, sim.t);
        if (st && x > st[0] && x < st[1]) return false;
      }
    }
    return true;
  }

  /** A line across the field and its label, in small steps (a build job). */
  *#lineSteps(d) {
    const g = new THREE.Group();
    const dash = canvasTex(64, (c) => ((c.fillStyle = d.color), c.fillRect(0, 0, 36, 64)));
    dash.repeat.set(W / 24, 1);
    const line = new THREE.Mesh(this.kit.geo.plane, new THREE.MeshBasicMaterial({ map: dash, transparent: true, opacity: 0.75, depthWrite: false }));
    line.scale.set(W, 1, 2.6);
    line.position.set(W / 2, 0.4, d.z);
    yield;
    const label = makeLabel(16);
    setLabel(label, d.label, d.color, d.color, 40);
    label.position.set(d.right ? W - 40 : 34, 2, d.z);
    label.material.depthTest = true;
    g.add(line, label);
    return g;
  }

  #updateMarkers(view, zTop, zBot) {
    const want = new Map();
    for (let m = Math.max(1, Math.floor(-zBot / 1000)); m <= Math.floor(-zTop / 1000) + 1; m++)
      want.set('m' + m, { z: -m * 1000, label: `${m * 100} m`, color: '#2f6fdf' });
    for (const l of view.lines || []) want.set('l' + l.label, { z: l.y, label: l.label, color: l.color, right: true });
    for (const [k, v] of this.markers) {
      if (want.has(k)) continue;
      this.scene.remove(v);
      this.markers.delete(k);
    }
    for (const [k, d] of want) {
      if (this.markers.has(k)) continue;
      const g = this.#piece(`trait|${k}|${d.z}`, d.z, 'trait', () => this.#lineSteps(d));
      if (!g) continue;
      this.scene.add(g);
      this.markers.set(k, g);
    }
  }

  /** The fall markers' batch (fallbatch.js). */
  #falls() {
    return (this.fallBatch ||= new FallBatch(this.scene, 30, this.trails));
  }
  /** Where someone fell today: their nose (carrot, chili, cork, golden carrot) planted tip up in a
   *  little snow mound, and their hat tipped over or their scarf lying beside it. Angles, item and
   *  placement come from a hash of (village seed, player, distance): everybody sees the same scene. */
  #updateCarrots(list, zTop, zBot, seed, zPre = zTop) {
    this.carrotViews ||= new Map();
    const want = new Set();
    const batch = [];
    let inView = 0;
    let ahead = 0;
    // B6: give fall-marker jobs extra lead distance, so markers and FallBatch are built in spare frames
    // before entering the screen. (A longer lead at low, 520, showed no gain on the Mali tablet.)
    const fallPre = zPre - 240;
    for (const c of list) {
      // the falls in view (40 at most), and those coming next: built ahead within the frame budget (a
      // cluster of falls at a hard spot, the lava, cost one snowman each in a single frame before)
      const seen = c.y >= zTop - 40 && c.y <= zBot + 40;
      if (seen ? inView >= 40 : c.y < fallPre - 40 || c.y > zBot + 40 || ahead >= 40) continue;
      const key = `${seed}|${c.u || c.name}|${c.score}|${Math.round(c.x)}|${Math.round(c.y)}`;
      let v = this.carrotViews.get(key);
      if (!v) {
        // built by its job (jobs.js), finished at once when it comes into view
        const j = this.jobs.want('fall|' + key, c.y, 'chute', () => buildFallMarker(this.kit, c, seed));
        if (!j.done && c.y < this.zVis - DEADLINE) {
          ahead++;
          continue;
        }
        this.jobs.finish(j);
        v = this.jobs.take(j);
        this.carrotViews.set(key, v);
      }
      seen ? inView++ : ahead++;
      want.add(key);
      batch.push({ id: key, parts: v.parts, seen });
    }
    for (const key of this.carrotViews.keys()) if (!want.has(key) && this.carrotViews.size > 80) this.carrotViews.delete(key); // (its geometries went into the batch)
    this.#falls().sync(batch, this.jobs, zTop);
  }

  #snowman(id, skin, echo, fade = false, tint = null) {
    let v = this.men.get(id);
    const lite = echo && Boolean(this.q.liteEchoes); // low: echoes in 2 draw calls (buildSnowman)
    fade = fade && !echo;
    tint = (echo && tint) || null;
    if (v && (v.skin !== skin || v.echo !== echo || Boolean(v.lite) !== lite || Boolean(v.fade) !== fade || v.tint !== tint)) {
      this.#poolMan(v);
      this.men.delete(id);
      v = null;
    }
    // a snowman of the same look put aside (a ghost of the last run, the menu's bot): no rebuild
    // (buildSnowman is ~25 ms for a few ghosts on the Mali tablet, at every run start)
    if (!v) {
      const key = `${skin}|${Boolean(echo)}|${lite}|${fade}|${tint}`;
      v = this.manPool?.get(key)?.pop();
      if (v) {
        v.root.visible = true;
        this.men.set(id, v);
      }
    }
    if (!v) {
      v = buildSnowman(this.kit, skin, echo, true, lite, fade, tint);
      v.poolKey = `${skin}|${Boolean(echo)}|${lite}|${fade}|${tint}`;
      v.label = makeLabel(13);
      v.puddle = new THREE.Mesh(
        this.kit.geo.disc,
        new THREE.MeshStandardMaterial({ color: '#8fc0ea', roughness: 0.05, metalness: 0.3, transparent: true, opacity: 0.6, depthWrite: false }),
      );
      v.blob = new THREE.Mesh(this.kit.geo.plane, this.kit.blob);
      v.root.add(v.puddle, v.blob);
      if (CONTRAST && !echo) v.root.add((v.contact = new THREE.Mesh(this.kit.geo.plane, this.kit.contact))); // #83
      this.scene.add(v.root, v.label);
      this.men.set(id, v);
    }
    v.used = true;
    return v;
  }

  #placeMan(v, { x, y, w, face, walk, squash = 0, melt = 0, alpha = 1 }) {
    const R = w * 0.25;
    v.root.position.set(x, 0, y);
    v.body.rotation.y = -(face + Math.PI / 2);
    const sq = 1 + squash * 0.18;
    v.body.scale.set(R * sq, R / sq, R * sq);
    v.arms[0].rotation.x = Math.sin(walk) * 0.5;
    v.arms[1].rotation.x = -Math.sin(walk) * 0.5;
    v.tail.rotation.z = Math.sin(this.time * 0.012 + walk) * 0.25;
    v.body.position.y = Math.abs(Math.sin(walk)) * R * 0.06;
    v.puddle.visible = melt > 0;
    v.puddle.scale.set(R * (1.6 + melt), 1, R * (1.4 + melt));
    v.puddle.position.y = 0.2;
    v.blob.visible = this.blobs && !v.echo;
    v.blob.rotation.y = this.shAngle;
    v.blob.scale.set(R * 3.8, 1, R * 2.5);
    v.blob.position.set(this.shDx * R * 0.95, 0.25, this.shDz * R * 0.95);
    if (v.contact) {
      v.contact.scale.set(R * 3.1, 1, R * 2.9);
      v.contact.position.set(0, 0.34, 0);
    }
    if (v.echo) for (const m of v.mats) m.opacity = ECHO_ALPHA * alpha;
    else if (v.fade) {
      // a live player is always a little see-through, and fades out as we cross him (as in 2014). He still
      // writes depth: only what is behind him shows through, never his own far side (the back of his scarf
      // through his body)
      for (const m of v.mats) m.opacity = alpha;
      v.blob.visible &&= alpha > 0.5;
      if (v.contact) v.contact.visible = alpha > 0.5;
    }
    return R;
  }

  /** Rolling: fast multi-spin tumble tucked into a snowball (k = progress of the roll, 0..1). */
  #rollPose(v, R, k, rules) {
    const spins = rules >= 7 ? 2.5 : 1;
    v.body.rotation.x = -k * TAU * spins;
    const tuck = rules >= 7 ? Math.sin(k * Math.PI) : 0;
    v.body.scale.set(R * (1 + tuck * 0.14), R * (1 - tuck * 0.1), R * (1 + tuck * 0.14));
    const C = R * 1.05;
    const off = new THREE.Vector3(0, -C, 0).applyEuler(v.body.rotation);
    v.body.position.set(off.x, C + off.y + Math.abs(Math.sin(k * Math.PI * spins)) * R * 0.34, off.z);
  }

  /** Small jump (h = arc 0..1 × jumpLiftScale): clear arc well above flames (shadow stays on the ground and shrinks with altitude). */
  #airPose(v, R, h, ground = 0) {
    const lift = h * Math.max(38, R * 1.65);
    v.root.position.y = lift + ground; // ground: on a roundabout's tumulus (rules ≥ 23)
    v.root.renderOrder = h > 0 ? 20 : 0;
    v.blob.position.set(this.shDx * (R * 0.95 + lift * 0.35), 0.25 - lift, this.shDz * (R * 0.95 + lift * 0.35));
    if (h > 0) {
      const sh = 1 - Math.min(0.52, h * 0.28);
      v.blob.scale.set(R * 3.8 * sh, 1, R * 2.5 * sh);
    }
    if (v.contact) {
      // in the air: the contact shadow stays on the snow and shrinks
      const k = 1 - Math.min(0.6, h * 0.45);
      v.contact.position.y = 0.34 - lift;
      v.contact.scale.set(R * 3.1 * k, 1, R * 2.9 * k);
    }
    v.puddle.position.y = 0.2 - lift;
  }

  #updateMen(view, time, zTop = -Infinity, zBot = Infinity) {
    for (const v of this.men.values()) {
      v.used = false;
      if (v.bubble) v.bubble.visible = false;
    }
    if (this.rideSled) this.rideSled.visible = this.looseSled.visible = false; // (shown again by #updateSleds)
    const sim = view.sim;
    const p = sim.p;
    // rules ≥ 23: the snowmen stand on the snow of a roundabout's tumulus or curved sled trough
    const mounds = [];
    const sleds = [];
    for (const cw of sim.active?.values() || []) {
      const z = cw.chunk.zone;
      if (sim.rules >= 23 && z?.centre === 'tumulus') mounds.push(z);
      if (z?.kind === 'sled' && !z.curve) sleds.push(z);
    }
    const ground = (x, y) => {
      let g = mounds.length ? Math.max(0, ...mounds.map((z) => moundHeight(z, x, y))) : 0;
      for (const z of sleds) if (y >= z.y0 && y <= z.y1) g = Math.max(g, G2.sledTroughY(z, x, y));
      return g;
    };
    const sledBank = (x, y) => {
      for (const z of sleds) if (y >= z.y0 && y <= z.y1) return G2.sledTroughBank(z, x, y);
      return 0;
    };
    if (!p.dead && view.me) {
      const v = this.#snowman('me', view.me.skin, false);
      const R = this.#placeMan(v, {
        x: p.x,
        y: p.y,
        w: p.w,
        face: view.me.face,
        walk: view.me.walk,
        squash: view.me.squash,
        melt: clamp((70 - p.life) / 70, 0, 1),
      });
      // low on snow: he drips, and leaves a wet darker trail
      const dg = view.danger || 0;
      if (dg > 0 && !view.me.frozen) {
        if (Math.random() < 0.15 + 0.5 * dg)
          this.fx.length < 1300 &&
            this.fx.push({
              x: p.x + (Math.random() - 0.5) * R * 1.3,
              y: R * (0.6 + Math.random() * 0.9),
              z: p.y + (Math.random() - 0.5) * R * 0.8,
              vx: 0,
              vz: 0,
              vy: -0.02,
              age: 0,
              life: 420,
              size: 1.3 + Math.random() * 0.9,
              color: [0.45, 0.7, 1],
              drag: 1,
              grow: 0,
              alpha: 0.9,
            });
        if (this.frameN % 3 === 0) this.trails.stamp(p.x + (Math.random() - 0.5) * R * 0.5, p.y + R * 0.2, R * (0.35 + 0.35 * dg), 0, 0, 0.25 + 0.35 * dg);
      }
      // on the lava he steams and sizzles
      if (p.lava && Math.random() < 0.5)
        G2.puff(this, p.x + (Math.random() - 0.5) * R * 1.6, R * 0.6, p.y + (Math.random() - 0.5) * R, {
          vy: 0.04 + Math.random() * 0.03,
          size: R * (0.25 + Math.random() * 0.2),
          grow: 2,
          life: 900,
          alpha: 0.5,
          color: [0.92, 0.94, 0.98],
        });
      // roll: fast multi-spin tumble tucked into a snowball, with continuous snow wake
      if (p.dash > 0) {
        this.#rollPose(v, R, clamp(1 - p.dash / dashTicks(sim.rules), 0, 1), sim.rules);
        // billowing snow spray trailing behind the rolling snowman
        const bx = -p.vx * 0.22;
        const bz = -p.vy * 0.22;
        for (let s = 0; s < 2; s++) {
          this.fx.push({
            x: p.x + (Math.random() - 0.5) * R * 1.5,
            y: 2 + Math.random() * R * 0.9,
            z: p.y + (Math.random() - 0.5) * R * 1.5,
            vx: bx + (Math.random() - 0.5) * 0.08,
            vz: bz + (Math.random() - 0.5) * 0.08,
            vy: 0.05 + Math.random() * 0.08,
            age: 0,
            life: 360 + Math.random() * 200,
            size: 3.5 + Math.random() * 3.5,
            color: [1, 1, 1],
            add: false,
            drag: 0.93,
            grow: 1.35,
            alpha: 0.9,
          });
        }
        if (Math.random() < 0.7) {
          this.fx.push({
            x: p.x + (Math.random() - 0.5) * R * 1.8,
            y: 4 + Math.random() * R,
            z: p.y + (Math.random() - 0.5) * R * 1.8,
            vx: bx * 0.6 + (Math.random() - 0.5) * 0.06,
            vz: bz * 0.6 + (Math.random() - 0.5) * 0.06,
            vy: 0.06 + Math.random() * 0.06,
            age: 0,
            life: 340,
            size: 2.2,
            color: [0.68, 0.92, 1],
            add: true,
            drag: 0.95,
            grow: 0,
            alpha: 1,
          });
        }
      } else v.body.rotation.x = 0;
      // rules ≥ 18 (and rules ≥ 35 spring bounces): the height follows the airtime / bounce lift
      this.#airPose(v, R, p.air > 0 ? Math.sin((1 - p.air / p.airMax) * Math.PI) * airLiftScale(p, sim.rules) : 0, ground(p.x, p.y) + (p.sled ? 5 : 0));
      this.#updateSleds(sim, p, R, ground, sledBank);
      // fresh snow under his feet: a few sparkles (he is growing)
      if (p.fresh && Math.random() < 0.25)
        this.fx.push({
          x: p.x + (Math.random() - 0.5) * R * 1.6,
          y: 1.5,
          z: p.y + R * 0.6,
          vx: 0,
          vz: 0,
          vy: 0.02,
          age: 0,
          life: 380,
          size: 1.6,
          color: [0.85, 0.95, 1],
          add: true,
          drag: 0.96,
          grow: 0,
          alpha: 0.9,
        });
      v.root.visible = true;
      v.label.visible = false;
      this.#bubble(v, view.me.emote, p.x, (v.root.position.y || 0) + R * 2.9, p.y, 1); // (the picture has a margin under it)
      // paused (frozen, invulnerable): slow blink
      v.root.visible = !(view.me.frozen && Math.floor(time / 300) % 2);
      // the groove he digs: as wide as he is, wet when he melts
      // every simulated tick of this frame (continuous whatever the frame rate)
      const path = view.me.path?.length ? view.me.path : [p.x, p.y, p.w, p.life];
      const dashes = view.me.dashPath || [];
      const trailLook = lookOf(view.me.skin).trail;
      this.#aura(v, p, R);
      const magVacuum = sim.rules >= 35 && (p.aimant > 0 || p.magnet > 0) && p.fresh >= 2 && !(p.air > 0);
      for (let i = 0; i + 3 < path.length && !p.sled; i += 4) {
        // (on the sled: only its runners leave grooves, #updateSleds)
        const melt = clamp((70 - path[i + 3]) / 70, 0, 1);
        // a roll or magnet ground-snow vacuum flattens a wide packed band (distinct from the walking groove)
        if (dashes[i / 4] || (!view.me.path?.length && p.dash > 0))
          this.trails.trace('me', path[i], path[i + 1], path[i + 2] * 0.25 * 1.4, 0.45, 1, melt * 0.7, trailLook === 'pattes' ? 'neige' : trailLook);
        else if (magVacuum)
          this.trails.trace(
            'me',
            path[i],
            path[i + 1],
            path[i + 2] * 0.25 * (sim.rules >= 42 ? 1.95 : 1.65),
            0.45,
            1,
            melt * 0.7,
            trailLook === 'pattes' ? 'neige' : trailLook,
          );
        else this.trails.trace('me', path[i], path[i + 1], path[i + 2] * 0.25 * 1.05, 1, 1, melt * 0.7, trailLook);
      }
    }
    // who walks on the ground (the workshop's riding gifts get crushed or knocked off: biomes3d.js)
    const wk = (this.walkers ||= []);
    wk.length = 0;
    if (!sim.p.dead) wk.push({ x: sim.p.x, y: sim.p.y, r: playerSize(Math.max(sim.p.life, 1)).w * 0.32, air: sim.p.air > 0, me: true });
    for (const o of view.others || [])
      if (!o.echo && !o.hidden) wk.push({ x: o.x, y: o.y, r: playerSize(Math.max(o.life, 1)).w * 0.32, air: (o.air || 0) > 0 });
    for (const o of view.others || []) {
      const w = playerSize(Math.max(o.life, 1)).w;
      // live players: their events (car, train, jump, death, sled…) with the same effects as ours (client/live.js)
      if (o.events) this.onEvents(o.events, sim, { other: true, id: o.trail?.id || o.id, r: w * 0.25 });
      if (o.hidden) continue; // just died: his death animation stands in for him
      const v = this.#snowman(o.id, o.skin || 'classique', Boolean(o.echo), !o.echo, o.tint);
      const R = this.#placeMan(v, { x: o.x, y: o.y, w, face: o.face, walk: o.walk, alpha: o.echo ? 1 : (o.alpha ?? 1) });
      if (o.roll >= 0) this.#rollPose(v, R, o.roll, sim.rules);
      else v.body.rotation.x = 0;
      const riding = Boolean(o.sled) && !o.echo;
      this.#airPose(v, R, o.air || 0, ground(o.x, o.y) + (riding ? 5 : 0));
      if (riding) {
        if (!v.sled) {
          v.sled = sledModel(this.kit);
          this.scene.add(v.sled);
        }
        const k = Math.max(1, R / 13);
        v.sled.visible = true;
        v.sled.scale.setScalar(k);
        v.sled.position.set(o.x, ground(o.x, o.y), o.y + R * 0.15);
        v.sled.rotation.set(0, -(o.face + Math.PI / 2), 0);
        if (Math.random() < 0.45 && this.fx.length < 1200) {
          const sx = (Math.random() < 0.5 ? -1 : 1) * 6 * k;
          this.fx.push({
            x: o.x + sx,
            y: 1.5,
            z: o.y + 14 * k,
            vx: sx * 0.004 + (Math.random() - 0.5) * 0.03,
            vz: 0.05 + Math.random() * 0.05,
            vy: 0.04 + Math.random() * 0.05,
            age: 0,
            life: 420,
            size: 2.5 + Math.random() * 2.5,
            color: [1, 1, 1],
            add: false,
            drag: 0.94,
            grow: 1.4,
            alpha: 0.8,
          });
        }
        if (o.trail) {
          this.trails.gain = OTHER_TRAIL;
          this.trails.trace(o.trail.id + ':sL', o.x - 6 * k, o.y + 8 * k, 2.2 * k, 0.5, 1, 0, 'neige');
          this.trails.trace(o.trail.id + ':sR', o.x + 6 * k, o.y + 8 * k, 2.2 * k, 0.5, 1, 0, 'neige');
          this.trails.gain = 1;
        }
      } else if (v.sled) {
        v.sled.visible = false;
      }
      v.root.visible = true;
      v.label.visible = true;
      setLabel(v.label, o.name, o.color, OUTLINED, 40);
      v.label.position.set(o.x, R * 2.9 + 6 + (v.root.position.y || 0), o.y);
      v.label.material.opacity = o.echo ? ECHO_LABEL_ALPHA : (o.alpha ?? 1); // his name fades with him; a ghost's, faint
      if (o.emote) this.#bubble(v, o.emote, o.x, v.label.position.y + 11, o.y, Math.max(0.6, o.alpha ?? 1)); // above his name
      // Live players dig the snow too, but lighter than us (ours stays the most visible); echoes
      // (other moments of the world) leave none. Not in the air; one trail per run (o.trail.id).
      if (o.trail && !o.echo) {
        const look = lookOf(o.skin || 'classique').trail;
        const melt = clamp((70 - o.life) / 70, 0, 1) * 0.7;
        const path = o.trail.path?.length ? o.trail.path : [o.x, o.y, (o.roll >= 0 ? 1 : 0) | (o.air > 0 ? 2 : 0)];
        this.trails.gain = OTHER_TRAIL;
        for (let i = 0; i + 2 < path.length; i += 3) {
          const f = path[i + 2];
          if (f & ~1) continue; // in the air (client/live.js flags)
          if (f & 1) this.trails.trace(o.trail.id, path[i], path[i + 1], R * 1.4, 0.45, 1, melt, look === 'pattes' ? 'neige' : look);
          else this.trails.trace(o.trail.id, path[i], path[i + 1], R * 1.05, 1, 1, melt, look);
        }
        this.trails.gain = 1;
      }
    }
    this.#updateOtherLoose(this.lastDt || 16, zTop, zBot);
    if (view.demo) this.#demo(view.demo);
    for (const [id, v] of this.men) {
      if (v.used) continue;
      if (id === 'me') {
        v.root.visible = false;
        continue;
      }
      this.#poolMan(v);
      this.men.delete(id);
    }
  }

  /** Rules ≥ 29: the sled he rides (under him, leaning into the turns, snow spray behind) and the one he left. */
  #updateSleds(sim, p, R, ground = () => 0, sledBank = () => 0) {
    if (!this.rideSled) {
      this.rideSled = sledModel(this.kit);
      this.looseSled = sledModel(this.kit);
      this.scene.add(this.rideSled, this.looseSled);
    }
    const ride = this.rideSled;
    ride.visible = p.sled > 0 && !p.dead;
    if (ride.visible) {
      const k = Math.max(1, R / 13);
      const gy = ground(p.x, p.y);
      ride.scale.setScalar(k);
      ride.position.set(p.x, gy, p.y + R * 0.15);
      ride.rotation.set(0, -(p.svx || 0) * 0.9, -(p.svx || 0) * 0.5 + sledBank(p.x, p.y));
      if (Math.random() < 0.6 && this.fx.length < 1200) {
        const sx = (Math.random() < 0.5 ? -1 : 1) * 6 * k;
        this.fx.push({
          x: p.x + sx,
          y: gy + 1.5,
          z: p.y + 14 * k,
          vx: sx * 0.004 + (Math.random() - 0.5) * 0.03,
          vz: 0.05 + Math.random() * 0.05,
          vy: 0.04 + Math.random() * 0.05,
          age: 0,
          life: 420,
          size: 2.5 + Math.random() * 2.5,
          color: [1, 1, 1],
          add: false,
          drag: 0.94,
          grow: 1.4,
          alpha: 0.8,
        });
      }
      this.trails.trace('sledL', p.x - 6 * k, p.y + 8 * k, 2.2 * k, 0.5, 1, 0, 'neige'); // the two runners' grooves
      this.trails.trace('sledR', p.x + 6 * k, p.y + 8 * k, 2.2 * k, 0.5, 1, 0, 'neige');
    }
    const left = this.looseSled;
    const l = sim.loose;
    left.visible = Boolean(l) && !(p.sled > 0);
    if (left.visible) {
      left.scale.setScalar(Math.max(1, R / 13));
      left.position.set(l.x, ground(l.x, l.y), l.y);
      left.rotation.set(0, 0.25, 0);
    }
  }

  /** Another player got on or off his sled (B1): spawn his loose sled when he leaves it, clear it if he mounts another. */
  #otherSledEvent(id, e, R) {
    this.otherLoose ||= new Map();
    const prev = this.otherLoose.get(id);
    if (prev) (this.scene.remove(prev.mesh), this.otherLoose.delete(id));
    if (e.k !== 'sledOff') return;
    const mesh = sledModel(this.kit);
    const scale = Math.max(1, R / 13);
    mesh.scale.setScalar(scale);
    mesh.position.set(e.x, 0, e.y);
    mesh.rotation.set(0, 0.25, 0);
    this.scene.add(mesh);
    this.otherLoose.set(id, { x: e.x, y: e.y, v: e.v || 0, vx: e.vx || 0, scale, mesh });
  }

  /** Step other players' loose sleds (sliding to a stop like sim.loose, kept until out of view). */
  #updateOtherLoose(dt, zTop, zBot) {
    if (!this.otherLoose?.size) return;
    for (const [id, l] of this.otherLoose) {
      if (l.v > 0) {
        l.v = Math.max(0, l.v - SLED.decel * 1.6 * dt);
        l.vx *= Math.pow(0.96, dt / TICK_MS);
        l.y -= l.v * dt;
        l.x = Math.max(12, Math.min(W - 12, l.x + l.vx * dt));
      }
      if (l.y > zBot + 120 || l.y < zTop - 120) {
        this.scene.remove(l.mesh);
        this.otherLoose.delete(id);
        continue;
      }
      l.mesh.position.set(l.x, 0, l.y);
    }
  }

  /** An emote ({ e, age } of backend/online.js) above a snowman's head (x, y, z: the middle of its bottom). */
  #bubble(v, emote, x, y, z, alpha) {
    if (!emote || emote.age >= EMOTE_MS) return;
    if (!v.bubble) {
      v.bubble = makeLabel(EMOTE_H);
      v.bubble.renderOrder = 11; // over the names
      v.bubble.material.toneMapped = false; // its own colours, not the scene's light
      v.bubble.material.fog = false;
      this.scene.add(v.bubble);
    }
    const b = v.bubble;
    const tex = emoteTexture(emote.e);
    if (b.material.map !== tex.tex) ((b.material.map = tex.tex), (b.material.needsUpdate = true));
    const a = emote.age;
    // pop: overshoots a little, then settles; the last moments fade
    const k = a < EMOTE_POP ? Math.sin((a / EMOTE_POP) * Math.PI * 0.75) / Math.sin(Math.PI * 0.75) : 1;
    // a gentle bounce: halfway between that overshoot and a plain rise
    const pop = a < EMOTE_POP ? 0.5 * (k * (1 + 0.25 * Math.sin((a / EMOTE_POP) * Math.PI)) + Math.sin(((a / EMOTE_POP) * Math.PI) / 2)) : 1;
    b.scale.set(EMOTE_H * tex.aspect * pop, EMOTE_H * pop, 1);
    const shake = emote.e === 3 ? Math.sin(a * 0.09) * 1.2 : 0; // brrr: he shivers
    b.position.set(x + shake, y + Math.sin(a * 0.004) * 0.75, z);
    b.material.opacity = alpha * clamp((EMOTE_MS - a) / EMOTE_FADE, 0, 1);
    b.visible = true;
  }

  /** A snowman no longer drawn: hidden and kept for the next one of the same look (12 at most). */
  #poolMan(v) {
    this.manPool ||= new Map();
    let n = 0;
    for (const a of this.manPool.values()) n += a.length;
    if (n >= 12 || !v.poolKey) {
      this.scene.remove(v.root, v.label);
      if (v.bubble) (this.scene.remove(v.bubble), v.bubble.material.dispose(), (v.bubble = null));
      if (v.sled) (this.scene.remove(v.sled), (v.sled = null));
      v.root.traverse((o) => o.userData.ownGeo && o.geometry.dispose()); // merged parts (buildSnowman)
      return;
    }
    v.root.visible = false;
    v.label.visible = false;
    if (v.bubble) v.bubble.visible = false;
    if (v.sled) v.sled.visible = false;
    if (!this.manPool.has(v.poolKey)) this.manPool.set(v.poolKey, []);
    this.manPool.get(v.poolKey).push(v);
  }

  /** Visual study (?voir=traces): a snowman walks a scripted winding path in front of the camera,
   *  rolls once and lands a jump, so every trail look can be compared on the same path. */
  #demo(d) {
    const v = this.#snowman('demo', d.skin, false);
    const w = playerSize(120).w;
    const END = 8;
    const at = (t) => ({ x: 160 + 80 * Math.sin(t * 1.05) + 22 * Math.sin(t * 2.7 + 1), y: -6 - t * 42 });
    const t1 = Math.min(d.t / 1000, END);
    let t0 = this.demoT ?? 0;
    if (t1 < t0) ((t0 = 0), this.trails.last.delete('demo'));
    for (let t = t0; t < t1; t = Math.min(t1, t + 1 / 60)) {
      const q = at(Math.min(t1, t + 1 / 60));
      const roll = t > 3.4 && t < 3.75;
      if (t > 5.6 && t <= 5.62 + 1 / 60 && !this.demoLand) {
        this.demoLand = true;
        this.trails.stamp(q.x, q.y, w * 0.25 * 1.45, 0.55, 1, 0);
      }
      if (t > 5.0 && t < 5.6) continue; // in the air
      this.trails.trace('demo', q.x, q.y, w * 0.25 * (roll ? 1.4 : 1.05), roll ? 0.45 : 1, 1, 0, d.trail || 'neige');
    }
    if (t1 < 5.6) this.demoLand = false;
    this.demoT = t1;
    const a = at(t1);
    const b = at(Math.max(0, t1 - 0.05));
    const air = t1 > 5.0 && t1 < 5.6 ? Math.sin(((t1 - 5.0) / 0.6) * Math.PI) : 0;
    const R = this.#placeMan(v, { x: a.x, y: a.y, w, face: Math.atan2(a.y - b.y, a.x - b.x || 1e-6), walk: t1 < END ? t1 * 18 : 0 });
    v.root.position.y = air * Math.max(38, R * 1.65);
    v.label.visible = false;
    v.root.visible = true;
  }

  #updateParticles(focusZ) {
    let a = 0;
    let s = 0;
    for (const p of this.fx) {
      const k = p.age / p.life;
      const size = p.size * (1 + p.grow * k) * 2.2;
      const [r, g, b] = p.color;
      if (p.add) {
        if (s < 600) this.sparks.set(s++, p.x, p.y, p.z, size, r, g, b, (1 - k) * p.alpha);
      } else if (a < 900) this.puffs.set(a++, p.x, p.y, p.z, size, r, g, b, (1 - k) * p.alpha);
    }
    const warm = !this.warm?.done;
    this.puffs.commit(a, warm);
    this.sparks.commit(s, warm);
    // snowfall around the camera, with depth (near flakes big and soft)
    const g = this.gust || 0;
    const n = Math.min(this.flakeData.length, Math.round(this.q.flakes * (1 + 0.6 * g)));
    const cam = this.camera.position;
    const t = this.time;
    // the storm's wind: one integrated offset so flakes don't jump when it changes
    this.windX = ((this.windX || 0) + this.lastDt * g * 0.00028) % 1;
    this.fallT = (this.fallT || 0) + this.lastDt * (1 + 2.2 * g);
    for (let i = 0; i < n; i++) {
      const f = this.flakeData[i];
      const fy = (((f.y - this.fallT * 0.00004 * (0.6 + f.s * 0.2)) % 1) + 1) % 1;
      const wx = (((f.x + this.windX * (0.7 + f.s * 0.15) + fy * g * 0.12) % 1) + 1) % 1;
      const x = W / 2 + (wx - 0.5) * 1300 + Math.sin(t * 0.0006 + f.p) * 18;
      const z = focusZ + (f.z - 0.55) * 1500;
      this.flakes.set(i, x, fy * cam.y * 0.95, z, f.s * (1 + 0.25 * g), 1, 1, 1, 0.85);
    }
    this.flakes.commit(n, warm);
  }
}

// ── pictures of the collectibles (help legend, hints), from a small offscreen renderer ───────
let preview = null;
function previewScene() {
  if (preview) return preview;
  const S = 192;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const gl = new THREE.WebGLRenderer({ canvas: c, antialias: true, alpha: true, preserveDrawingBuffer: true });
  gl.outputColorSpace = THREE.SRGBColorSpace;
  gl.toneMapping = THREE.ACESFilmicToneMapping;
  gl.setPixelRatio(1);
  gl.setSize(S, S, false);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight('#e3eeff', '#b8c4d4', 1.5));
  const sun = new THREE.DirectionalLight('#ffe2bd', 2.4);
  sun.position.set(-4, 6, 3);
  scene.add(sun);
  return (preview = { gl, scene, kit: makeKit('low') });
}

/** A picture of a collectible as it looks in the game (menu legend, hints): a data URL, cached. */
const objetPics = new Map();
export function drawObjet3D(kind) {
  if (objetPics.has(kind)) return objetPics.get(kind);
  previewScene();
  preview.objCam ||= new THREE.PerspectiveCamera(30, 1, 1, 400);
  const cam = preview.objCam;
  let root;
  if (kind === 'mound') {
    root = B.moundGroup(preview.kit);
    cam.position.set(0, 52, 62);
    cam.lookAt(0, 4, 0);
  } else {
    const v = buildPickup(preview.kit, { kind, x: 0, y: 0 });
    v.halo.material.opacity = 0.55;
    v.spin.position.y = v.h;
    v.spin.rotation.y = kind === 'flake' ? 0.5 : kind === 'cocoa' ? -0.6 : 0.35;
    if (kind === 'gold') v.spin.rotation.z = 1.05; // tilted on its side: reads as a carrot
    root = v.root;
    if (kind === 'flake') {
      cam.position.set(0, 40, 14); // seen from above, as in the game: a star
      cam.lookAt(0, v.h, 0);
    } else {
      const d = kind === 'gold' ? 46 : 54;
      cam.position.set(0, d * 0.62, d);
      cam.lookAt(0, v.h * 0.9, 0);
    }
  }
  preview.scene.children.filter((o) => o.isGroup).forEach((o) => preview.scene.remove(o));
  preview.scene.add(root);
  preview.gl.render(preview.scene, cam);
  preview.scene.remove(root);
  const url = preview.gl.domElement.toDataURL('image/png');
  objetPics.set(kind, url);
  return url;
}

/** My snowman as I dress him (the Customize panel): drawn by the pictures' small renderer, then copied into
 *  `canvas` (2D, square). One frame per call: the caller draws only while the panel is open. `t`: ms. */
export function drawMe(canvas, skin, t) {
  previewScene();
  const p = preview;
  if (p.gl.getContext().isContextLost()) throw new Error('WebGL context lost');
  const key = `${skin}|${gfx('man')}`; // (the quality changes his snow and knit too)
  if (p.me?.key !== key) {
    if (p.me) {
      p.me.root.removeFromParent();
      const shared = new Set(Object.values(p.kit.geo));
      p.me.root.traverse((o) => {
        if (!o.isMesh) return;
        if (!shared.has(o.geometry)) o.geometry.dispose();
        if (o.material.userData.perMan) o.material.dispose();
      });
    }
    p.me = buildSnowman(p.kit, skin);
    p.me.key = key;
  }
  const v = p.me;
  if (v.root.parent !== p.scene) p.scene.add(v.root); // (drawObjet3D takes its groups out)
  if (!p.meCam) {
    p.meCam = new THREE.PerspectiveCamera(26, 1, 0.5, 60);
    p.meCam.position.set(0, 2.4, -8.4); // in front of him (he faces -z), a little above
    p.meCam.lookAt(0, 1.5, 0);
  }
  // turning a little to each side, his arms swinging gently
  v.body.rotation.y = Math.sin(t * 0.0007) * 0.65;
  v.arms[0].rotation.x = Math.sin(t * 0.0024) * 0.22;
  v.arms[1].rotation.x = -Math.sin(t * 0.0024) * 0.22;
  v.tail.rotation.z = Math.sin(t * 0.0031) * 0.12;
  p.gl.render(p.scene, p.meCam);
  const c2 = canvas.getContext('2d');
  c2.clearRect(0, 0, canvas.width, canvas.height);
  c2.drawImage(p.gl.domElement, 0, 0, canvas.width, canvas.height);
}

// helpers shared with the v2 models (models.js)
export { canvasTex, noiseField, slab, radialTex, std, sledTex };
