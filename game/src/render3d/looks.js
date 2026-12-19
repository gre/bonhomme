/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Final-render "looks": one full-screen pass applied to the finished image (after tone mapping, sRGB),
// optionally reading the scene depth. From the upstream jeux SDK (fx/looks.js).
// No three.js import: every factory takes the game's own THREE.
//
//   createLook(THREE, renderer, name, opts) → look
//     look.render({ src, depth, camera, target, dt, scene }) — src: display-referred texture,
//     depth: DepthTexture of the same scene (optional, looks that need it fall back to screen-space guesses)
//     look.needsDepth · look.uniforms · look.dispose()
//   With installPostFX: post.setLook(name, opts) (see post.js) — nothing else to do.
//   With three's EffectComposer: addLook(composer, name, { THREE, ShaderPass, camera, depthTexture, scene })
//     appends a ShaderPass (after OutputPass) that keeps its uniforms in sync every frame.
//
// Common opts: mix (0..1, blend with the original), split (0..1, left part of the screen stays original),
// plus the per-look options listed in LOOKS[name].opts.

// URL flags read at import time: the jeux SDK rewrites the address to ?room=… once the room is joined

const QUAD_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const COMMON = /* glsl */ `
#ifndef TAPS
#define TAPS 24
#endif
uniform sampler2D tDiffuse, tDepth, tPre;
uniform vec2 uRes, uFocus, uPreTexel;
uniform float uTime, uNear, uFar, uOrtho, uHasDepth, uMix, uSplit, uScale, uPixAngle, uSkyDist, uFocusZ;
uniform vec3 uSun;
uniform mat4 uInvProj, uCamWorld;
varying vec2 vUv;
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return s; }
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 tex(vec2 uv) { return texture2D(tDiffuse, uv).rgb; }
vec3 sat(vec3 c, float k) { return max(mix(vec3(lum(c)), c, k), 0.0); }
float rawDepth(vec2 uv) { return texture2D(tDepth, uv).x; }
// linear view distance (world units); without depth: a plausible "ground plane" guess from screen height
float linDepth(vec2 uv) {
  if (uHasDepth < 0.5) return 6.0 + 80.0 * uv.y * uv.y;
  float d = rawDepth(uv);
  if (uOrtho > 0.5) return uNear + d * (uFar - uNear);
  return uNear * uFar / (uFar - d * (uFar - uNear));
}
bool isSkyZ(float rawD, float z) { return rawD > 0.99999 || z > uSkyDist; }
bool isSky(vec2 uv) { if (uHasDepth < 0.5) return false; float d = rawDepth(uv); return isSkyZ(d, linDepth(uv)); }
vec3 viewPos(vec2 uv) { float d = rawDepth(uv); vec4 v = uInvProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); return v.xyz / v.w; }
// size of one pixel in world units at distance z
float pxWorld(float z) { return uOrtho > 0.5 ? uPixAngle : z * uPixAngle; }
// ink edges from depth: second difference of 1/z is zero on any plane (affine in screen space),
// so only silhouettes and creases light up, whatever the viewing angle
float depthEdge(vec2 uv, float thick) {
  if (uHasDepth < 0.5) return 0.0;
  vec2 px = thick * uScale / uRes;
  float c = 1.0 / linDepth(uv);
  float l = 1.0 / linDepth(uv - vec2(px.x, 0.0)), r = 1.0 / linDepth(uv + vec2(px.x, 0.0));
  float d = 1.0 / linDepth(uv - vec2(0.0, px.y)), u = 1.0 / linDepth(uv + vec2(0.0, px.y));
  float e = max(abs(l + r - 2.0 * c), abs(d + u - 2.0 * c)) / c;
  return smoothstep(0.04, 0.14, e);
}
float colorEdge(vec2 uv, float thick) {
  vec2 px = thick * uScale / uRes;
  float gx = lum(tex(uv + vec2(px.x, 0.0))) - lum(tex(uv - vec2(px.x, 0.0)));
  float gy = lum(tex(uv + vec2(0.0, px.y))) - lum(tex(uv - vec2(0.0, px.y)));
  return length(vec2(gx, gy));
}
// focus distance: nearest of 5 probes around uFocus (a camera focuses on the subject, not on the gap behind it)
// (uFocusZ > 0: the game gives the focus distance itself, e.g. the player, smoothed)
float focusDepth() {
  if (uFocusZ > 0.0) return uFocusZ;
  float z = linDepth(uFocus);
  z = min(z, linDepth(uFocus + vec2(0.05, 0.0))); z = min(z, linDepth(uFocus - vec2(0.05, 0.0)));
  z = min(z, linDepth(uFocus + vec2(0.0, 0.06))); z = min(z, linDepth(uFocus - vec2(0.0, 0.06)));
  return z;
}
// golden-angle disc gather, radius in pixels
vec3 discBlur(vec2 uv, float rpx) {
  vec3 acc = vec3(0.0); float ws = 0.0;
  for (int i = 0; i < TAPS; i++) {
    float fi = float(i) + 0.5;
    float a = fi * 2.39996;
    vec2 o = vec2(cos(a), sin(a)) * sqrt(fi / float(TAPS)) * rpx / uRes;
    vec3 s = tex(uv + o);
    float w = 1.0 + 2.0 * smoothstep(0.75, 1.0, lum(s));
    acc += s * w; ws += w;
  }
  return acc / ws;
}
`;

const MAIN = /* glsl */ `
void main() {
  vec3 o = tex(vUv);
  vec3 c = look(vUv);
  c = mix(o, c, uMix);
  if (vUv.x < uSplit) c = o;
  if (uSplit > 0.0 && abs(vUv.x - uSplit) * uRes.x < 1.5 * uScale) c = vec3(1.0);
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;

// ---------------------------------------------------------------------------------------------
// The looks. body = GLSL defining `vec3 look(vec2 uv)`; uniforms(opts) = extra uniforms;
// taps = texture fetches per pixel (order of magnitude, for the cost table).

const L = {};

// 7-tap separable bilateral blur of the half resolution AO (r = ao, g = linear depth)
const BILATERAL = /* glsl */ `
vec4 pre(vec2 uv) {
  vec4 c = texture2D(tPre, uv);
  float acc = c.r, ws = 1.0;
  for (int i = -3; i <= 3; i++) {
    if (i == 0) continue;
    vec4 t = texture2D(tPre, uv + BDIR * float(i) * uPreTexel);
    float w = exp(-abs(t.g - c.g) / (c.g * 0.04 + 1e-3)) * (1.0 - abs(float(i)) / 4.0);
    acc += t.r * w; ws += w;
  }
  return vec4(acc / ws, c.g, 0.0, 1.0);
}`;

L.aucun = { label: 'Aucun (copie)', depth: false, taps: 1, body: `vec3 look(vec2 uv) { return tex(uv); }` };

L.huile = {
  label: 'Peinture à l’huile (Kuwahara)',
  depth: false,
  taps: 121,
  static: true, // too expensive per frame: in a stack it paints one frozen image and fades it in
  opts: { radius: 'rayon du pinceau en px (5)' },
  defines: (o) => ({ KR: Math.max(2, Math.min(6, Math.round(o.radius ?? 5))) }),
  body: /* glsl */ `
vec3 look(vec2 uv) {
  // classic 4-quadrant Kuwahara: each pixel takes the mean of its least varied quadrant →
  // flat strokes, edges kept. One loop over (2R+1)² taps, each tap feeds up to 4 quadrants.
  vec2 t = uScale / uRes;
  vec3 m0 = vec3(0.0), m1 = vec3(0.0), m2 = vec3(0.0), m3 = vec3(0.0);
  vec3 s0 = vec3(0.0), s1 = vec3(0.0), s2 = vec3(0.0), s3 = vec3(0.0);
  for (int j = -KR; j <= KR; j++) for (int i = -KR; i <= KR; i++) {
    vec3 c = tex(uv + vec2(float(i), float(j)) * t), c2 = c * c;
    if (i <= 0 && j <= 0) { m0 += c; s0 += c2; }
    if (i >= 0 && j <= 0) { m1 += c; s1 += c2; }
    if (i <= 0 && j >= 0) { m2 += c; s2 += c2; }
    if (i >= 0 && j >= 0) { m3 += c; s3 += c2; }
  }
  float n = float((KR + 1) * (KR + 1));
  m0 /= n; m1 /= n; m2 /= n; m3 /= n;
  vec3 v0 = abs(s0 / n - m0 * m0), v1 = abs(s1 / n - m1 * m1), v2 = abs(s2 / n - m2 * m2), v3 = abs(s3 / n - m3 * m3);
  float a = v0.r + v0.g + v0.b, b = v1.r + v1.g + v1.b, c = v2.r + v2.g + v2.b, d = v3.r + v3.g + v3.b;
  vec3 col = m0; float best = a;
  if (b < best) { best = b; col = m1; }
  if (c < best) { best = c; col = m2; }
  if (d < best) { best = d; col = m3; }
  // canvas weave + a touch of saturation
  vec2 fc = gl_FragCoord.xy / uScale;
  float weave = 0.5 + 0.25 * (sin(fc.x * 1.9) + sin(fc.y * 1.9));
  col *= 0.95 + 0.06 * mix(weave, vnoise(fc * 0.6), 0.5);
  return sat(col, 1.18);
}`,
};

L.aquarelle = {
  label: 'Aquarelle',
  depth: false,
  taps: 9,
  body: /* glsl */ `
vec3 look(vec2 uv) {
  vec2 px = uScale / uRes;
  vec2 fc = gl_FragCoord.xy / uScale;
  // wobbly, hand-painted boundaries
  vec2 w = (vec2(fbm(fc * 0.02), fbm(fc * 0.02 + 7.3)) - 0.5) * 7.0 * px;
  vec2 u = uv + w;
  // pigment simplification: small soft blur
  vec3 c = tex(u) * 0.4 + (tex(u + vec2(2.0, 0.0) * px) + tex(u - vec2(2.0, 0.0) * px) + tex(u + vec2(0.0, 2.0) * px) + tex(u - vec2(0.0, 2.0) * px)) * 0.15;
  vec3 b = (tex(u + vec2(5.0, 5.0) * px) + tex(u + vec2(-5.0, 5.0) * px) + tex(u + vec2(5.0, -5.0) * px) + tex(u + vec2(-5.0, -5.0) * px)) * 0.25;
  // edge darkening: pigment piles up where the wash stops
  float edge = clamp(length(c - b) * 1.6, 0.0, 1.0);
  c = mix(c, floor(c * 7.0 + 0.5) / 7.0, 0.12);
  c = mix(c, vec3(1.0), 0.1); // transparent washes
  // Bousseau et al. 2006 density model: C' = C - (C - C²)(d - 1)
  float turb = fbm(fc * 0.011), gran = vnoise(fc * 0.75);
  float d = 1.0 + (turb - 0.5) * 0.9 + (gran - 0.5) * 0.4 + edge * 0.75;
  c = c - (c - c * c) * (d - 1.0);
  // paper
  float paper = 0.93 + 0.07 * fbm(fc * 0.35);
  return c * paper * vec3(1.0, 0.99, 0.96);
}`,
};

L.encre = {
  label: 'Contours à l’encre',
  depth: true,
  taps: 13,
  opts: { thick: 'épaisseur du trait (1.2)', fade: 'distance où les traits s’effacent (150)' },
  uniforms: (o) => ({ uThick: o.thick ?? 1.2, uFade: o.fade ?? 150 }),
  body: /* glsl */ `
uniform float uThick, uFade;
vec3 look(vec2 uv) {
  vec2 fc = gl_FragCoord.xy / uScale;
  // slight wobble: hand-inked lines
  vec2 w = (vec2(vnoise(fc * 0.07), vnoise(fc * 0.07 + 9.1)) - 0.5) * 1.6 * uScale / uRes;
  float e = depthEdge(uv + w, uThick);
  e = max(e, smoothstep(0.16, 0.4, colorEdge(uv + w, uThick)) * 0.55);
  e *= 1.0 - smoothstep(uFade * 0.5, uFade, linDepth(uv)) * 0.8;
  vec3 c = tex(uv);
  vec3 ink = c * c * 0.25 + vec3(0.04, 0.035, 0.05);
  return mix(sat(c, 1.08), ink, e * 0.9);
}`,
};

L.cel = {
  label: 'Cel-shading (aplats)',
  depth: true,
  taps: 6,
  opts: { bands: 'nombre de paliers de lumière (4)' },
  uniforms: (o) => ({ uBands: o.bands ?? 4 }),
  body: /* glsl */ `
uniform float uBands;
vec3 look(vec2 uv) {
  vec3 c = tex(uv);
  float l = lum(c);
  // quantize the light, keep the hue: c = chroma × banded luminance (soft 10 % transitions)
  float x = l * uBands;
  float q = (floor(x) + smoothstep(0.45, 0.55, fract(x))) / uBands;
  vec3 r = c / max(l, 1e-3) * max(q, 0.03);
  r = sat(r, 1.2);
  if (isSky(uv)) r = sat(c, 1.1);
  float e = depthEdge(uv, 1.0);
  return mix(r, r * 0.18, e * 0.85);
}`,
};

L.bd = {
  label: 'Bande dessinée (trame)',
  depth: true,
  taps: 6,
  opts: { cell: 'taille des points de trame en px (5)' },
  uniforms: (o) => ({ uCell: o.cell ?? 5 }),
  body: /* glsl */ `
uniform float uCell;
vec3 look(vec2 uv) {
  vec3 c = tex(uv);
  float l = lum(c);
  // flat colours in 3 lights
  float q = (floor(l * 3.0) + smoothstep(0.4, 0.6, fract(l * 3.0))) / 3.0;
  vec3 r = sat(c / max(l, 1e-3) * max(q + 0.05, 0.05), 1.35);
  if (isSky(uv)) r = sat(c, 1.2);
  // halftone dots only in the shadows (45° screen)
  vec2 fc = gl_FragCoord.xy;
  float cell = uCell * uScale;
  vec2 p = mat2(0.7071, -0.7071, 0.7071, 0.7071) * fc / cell;
  float dist = length(fract(p) - 0.5);
  float cover = clamp((0.55 - l) * 1.6, 0.0, 1.0);
  float rad = sqrt(cover) * 0.62;
  float aa = 1.2 / cell;
  float dotk = 1.0 - smoothstep(rad - aa, rad + aa, dist);
  r = mix(r, r * 0.25, dotk * 0.85);
  // paper tint in the highlights + heavy ink
  r = mix(r, r * vec3(1.0, 0.97, 0.88), smoothstep(0.6, 1.0, l));
  float e = max(depthEdge(uv, 1.6), smoothstep(0.25, 0.5, colorEdge(uv, 1.0)) * 0.6);
  return mix(r, vec3(0.05, 0.04, 0.06), e);
}`,
};

L.croquis = {
  label: 'Croquis aux crayons de couleur',
  depth: true,
  taps: 10,
  opts: { color: 'part de couleur gardée (0.45)' },
  uniforms: (o) => ({ uColor: o.color ?? 0.45 }),
  body: /* glsl */ `
uniform float uColor;
float hatch(vec2 fc, float ang, float sp, float dark, float wob) {
  float p = dot(fc, vec2(cos(ang), sin(ang))) / sp + wob;
  float d = abs(fract(p) - 0.5) * sp;           // distance to the line (px)
  float width = dark * sp * 0.42;               // darker → thicker
  return (1.0 - smoothstep(width - 0.6, width + 0.6, d)) * step(0.001, dark);
}
vec3 look(vec2 uv) {
  vec2 fc = gl_FragCoord.xy / uScale;
  vec3 c = tex(uv);
  float l = lum(c);
  float wob = (vnoise(fc * 0.04) - 0.5) * 0.6;
  float ink = 0.0;
  ink = max(ink, hatch(fc, 0.785, 6.0, clamp((0.85 - l) / 0.5, 0.0, 1.0), wob));
  ink = max(ink, hatch(fc, -0.785, 6.0, clamp((0.6 - l) / 0.45, 0.0, 1.0), wob * 1.3));
  ink = max(ink, hatch(fc, 0.15, 5.0, clamp((0.35 - l) / 0.35, 0.0, 1.0), wob * 0.7));
  ink *= 0.55 + 0.45 * vnoise(fc * vec2(0.9, 0.25)); // graphite grain
  if (isSky(uv)) ink *= 0.15;
  float e = max(depthEdge(uv, 1.1), smoothstep(0.15, 0.4, colorEdge(uv, 1.0)) * 0.7);
  ink = max(ink, e);
  vec3 paper = vec3(0.97, 0.955, 0.92) * (0.96 + 0.04 * fbm(fc * 0.3));
  vec3 wash = mix(paper, sat(c, 1.2) * 0.35 + paper * 0.7, uColor);
  return mix(wash, vec3(0.18, 0.17, 0.22), ink * 0.85);
}`,
};

const PIXEL = {
  depth: false,
  taps: 1,
  opts: { rows: 'nombre de pixels en hauteur (200)' },
  uniforms: (o) => ({ uRows: o.rows ?? 200 }),
  body: /* glsl */ `
uniform float uRows;
// Sweetie 16 palette (GrafxKid, CC0)
const vec3 PAL[16] = vec3[16](
  vec3(0.102, 0.110, 0.173), vec3(0.365, 0.153, 0.365), vec3(0.694, 0.243, 0.325), vec3(0.937, 0.490, 0.341),
  vec3(1.000, 0.804, 0.459), vec3(0.655, 0.941, 0.439), vec3(0.220, 0.718, 0.392), vec3(0.145, 0.443, 0.475),
  vec3(0.161, 0.212, 0.435), vec3(0.231, 0.365, 0.788), vec3(0.255, 0.651, 0.965), vec3(0.451, 0.937, 0.969),
  vec3(0.957, 0.957, 0.957), vec3(0.580, 0.690, 0.761), vec3(0.337, 0.424, 0.525), vec3(0.200, 0.235, 0.341));
float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
vec3 look(vec2 uv) {
  float cell = max(1.0, floor(uRes.y / uRows + 0.5));
  vec2 cp = floor(gl_FragCoord.xy / cell);
  vec3 c = tex((cp + 0.5) * cell / uRes);
  c = sat(c * 1.08, 1.15);
#if PALETTE == 0
  // 6 levels per channel + ordered dithering: faithful colours, chunky pixels
  return floor(c * 5.0 + bayer4(cp) * 0.999) / 5.0;
#endif
  c += (bayer4(cp) - 0.5) * 0.11;
  vec3 best = PAL[0]; float bd = 1e9;
  for (int i = 0; i < 16; i++) {
    vec3 d = (c - PAL[i]) * vec3(0.55, 0.77, 0.34);
    float dd = dot(d, d);
    if (dd < bd) { bd = dd; best = PAL[i]; }
  }
  return best;
}`,
};
L.pixel = { ...PIXEL, label: 'Pixel art (couleurs fidèles)', defines: () => ({ PALETTE: 0 }) };
L['pixel-palette'] = { ...PIXEL, label: 'Pixel art (palette Sweetie 16)', defines: () => ({ PALETTE: 1 }) };

L.maquette = {
  label: 'Maquette (tilt-shift)',
  depth: true,
  taps: 26,
  defines: (o) => ({ TAPS: o.taps ?? 24 }),
  opts: {
    blur: 'flou max en px (9)',
    focus: 'point net [x, y] écran (0.5, 0.4) — ou handle.focus = point du monde',
    band: 'demi-hauteur nette autour du point net, fraction d’écran (0.1)',
    depthK: 'force du flou selon la profondeur (1.6)',
    sat: 'saturation (1.35, 1 = aucune retouche de couleur)',
    contrast: 'contraste (1.08)',
  },
  uniforms: (o) => ({ uBlur: o.blur ?? 9, uBand: o.band ?? 0.1, uDepthK: o.depthK ?? 1.6, uSat: o.sat ?? 1.35, uContrast: o.contrast ?? 1.08 }),
  body: /* glsl */ `
uniform float uBlur, uBand, uDepthK, uSat, uContrast;
vec3 look(vec2 uv) {
  float zf = focusDepth(), z = linDepth(uv);
  float band = smoothstep(uBand, uBand + 0.32, abs(uv.y - uFocus.y));
  float coc = uHasDepth > 0.5 ? max(clamp(abs(log(z / zf)) * uDepthK, 0.0, 1.0) * band, band * 0.6) : band;
  if (uHasDepth > 0.5 && isSky(uv)) coc = max(coc, band);
  vec3 c = coc > 0.04 ? discBlur(uv, coc * uBlur * uScale) : tex(uv);
  c = sat(c, uSat);
  return (c - 0.5) * uContrast + 0.5;
}`,
};

L.bokeh = {
  label: 'Profondeur de champ (bokeh)',
  depth: true,
  taps: 80,
  defines: (o) => ({ TAPS: o.taps ?? 40 }),
  opts: { blur: 'flou max en px (14)', focus: 'point net [x, y] écran (0.5, 0.45)', aperture: 'ouverture (1)' },
  uniforms: (o) => ({ uBlur: o.blur ?? 14, uAperture: o.aperture ?? 1 }),
  body: /* glsl */ `
uniform float uBlur, uAperture;
float coc(float z, float zf) { return clamp(abs(z - zf) / z * 2.2 * uAperture, 0.0, 1.0); }
vec3 look(vec2 uv) {
  float zf = focusDepth(), z0 = linDepth(uv);
  float c0 = coc(z0, zf);
  float R = uBlur * uScale;
  vec3 acc = tex(uv); float ws = 1.0;
  for (int i = 0; i < TAPS; i++) {
    float fi = float(i) + 0.5;
    float rr = sqrt(fi / float(TAPS));
    float a = fi * 2.39996;
    vec2 o = vec2(cos(a), sin(a)) * rr * R / uRes;
    float z = linDepth(uv + o);
    float cs = coc(z, zf);
    // scatter-as-gather: a sample counts if its own blur disc reaches us; background never bleeds onto a sharp foreground
    float reach = z < z0 ? cs : min(cs, c0);
    float cov = smoothstep(rr - 0.12, rr, reach);
    vec3 s = tex(uv + o);
    float w = cov * (1.0 + 4.0 * smoothstep(0.7, 1.0, lum(s)));
    acc += s * w; ws += w;
  }
  return acc / ws;
}`,
};

L.cinema = {
  label: 'Cinéma (grain, aberration, halation)',
  depth: false,
  taps: 11,
  opts: { bars: 'bandes noires 0..1 (1)' },
  grow: 'uBars', // in a stack the bars slide in
  uniforms: (o) => ({ uBars: o.bars ?? 1 }),
  body: /* glsl */ `
uniform float uBars;
vec3 look(vec2 uv) {
  vec2 dc = uv - 0.5;
  float asp = uRes.x / uRes.y;
  float r2 = dot(dc * vec2(asp, 1.0), dc * vec2(asp, 1.0));
  float k = 0.012 * r2;
  vec3 c = vec3(tex(uv - dc * k).r, tex(uv).g, tex(uv + dc * k).b);
  // halation: red-orange glow around bright areas (film emulsion)
  vec3 h = vec3(0.0);
  for (int i = 0; i < 8; i++) { float a = float(i) * 0.785 + 0.3; h += max(tex(uv + vec2(cos(a), sin(a)) * 7.0 * uScale / uRes) - 0.72, 0.0); }
  c += h / 8.0 * vec3(1.0, 0.38, 0.16) * 1.4;
  // teal shadows / warm highlights, gentle S-curve
  float l = lum(c);
  c *= mix(vec3(0.92, 1.0, 1.07), vec3(1.07, 1.0, 0.9), smoothstep(0.15, 0.85, l));
  c = mix(c, c * c * (3.0 - 2.0 * c), 0.35);
  // grain at 24 images/s, mostly in the mid-tones
  float t = floor(uTime * 24.0);
  float g = vnoise(gl_FragCoord.xy / (1.3 * uScale) + t * 17.13) - 0.5;
  c += g * 0.09 * (1.0 - abs(l - 0.5) * 1.4);
  c *= 1.0 - 0.38 * smoothstep(0.12, 0.75, r2);
  // 2.2:1 bars
  float hh = min(1.0, asp / 2.2);
  if (abs(uv.y - 0.5) > mix(0.5, hh * 0.5, clamp(uBars, 0.0, 1.0))) c = vec3(0.0);
  return c;
}`,
};

// Colour grading presets, analytic (no LUT texture): one look per preset, same shader
const GRADE = /* glsl */ `
vec3 look(vec2 uv) {
  vec3 c = tex(uv);
  float l = lum(c);
#if PRESET == 0
  // chaud: golden hour
  c = c * vec3(1.08, 1.0, 0.84) + vec3(0.03, 0.012, -0.01) * (1.0 - l);
  c = sat(c, 1.12);
#elif PRESET == 1
  // froid: winter morning
  c = sat(c, 0.85) * vec3(0.9, 0.98, 1.1) + vec3(0.0, 0.01, 0.035);
  c = mix(c, c * vec3(0.92, 1.02, 1.06), smoothstep(0.5, 1.0, l));
#elif PRESET == 2
  // vintage: faded print, lifted blacks, yellow-green cast
  c = sat(c, 0.7);
  c = 0.08 + c * 0.84;
  c *= vec3(1.06, 1.02, 0.82);
  c = mix(c, c * c * (3.0 - 2.0 * c), 0.25);
#elif PRESET == 3
  // pastel: soft, light, low contrast, candy colours
  c = sat(c, 1.25);
  c = mix(c, vec3(1.0), 0.18);
  c = 0.5 + (c - 0.5) * 0.85;
  c *= vec3(1.02, 0.99, 1.04);
#else
  // nuit américaine: day-for-night (blue, dark, highlights kept as moonlight)
  vec3 b = vec3(l) * vec3(0.55, 0.72, 1.05);
  c = mix(b, c * vec3(0.45, 0.55, 0.85), 0.3) * 0.55;
  c += vec3(0.75, 0.85, 1.0) * smoothstep(0.75, 1.0, l) * 0.35;
#endif
  return c;
}`;
const presets = ['chaud', 'froid', 'vintage', 'pastel', 'nuit'];
presets.forEach((p, i) => {
  L[`etal-${p}`] = { label: `Étalonnage ${p}`, depth: false, taps: 1, defines: () => ({ PRESET: i }), body: GRADE };
});

L.givre = {
  label: 'Givre sur l’écran',
  depth: false,
  taps: 7,
  opts: { amount: 'avancée du givre 0..1 (0.6)' },
  grow: 'uAmount', // in a stack the frost grows from the borders instead of fading in
  uniforms: (o) => ({ uAmount: o.amount ?? 0.6 }),
  body: /* glsl */ `
uniform float uAmount;
float ridged(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * (1.0 - abs(vnoise(p) * 2.0 - 1.0)); p = p * 2.1 + 3.7; a *= 0.5; } return s; }
vec3 look(vec2 uv) {
  vec2 asp = vec2(uRes.x / uRes.y, 1.0);
  vec2 e2 = min(uv, 1.0 - uv) * asp;
  // distance to the border, shorter in the corners (frost grows from them)
  float edge = min(e2.x, e2.y) * (0.6 + 0.4 * smoothstep(0.0, 0.35, max(e2.x, e2.y) - 0.05));
  float reach = 0.04 + 0.22 * uAmount;
  if (edge > reach + 0.08) return tex(uv); // too far for any frost, whatever the noise: most of the screen
  float n = fbm(uv * asp * 4.0);
  float cr = ridged(uv * asp * 18.0 + n * 2.0);
  float m = 1.0 - smoothstep(reach * 0.45, reach, edge + (n - 0.5) * 0.1 - (cr - 0.5) * 0.05);
  vec3 o = tex(uv);
  if (m < 0.002) return o;
  vec2 fc = gl_FragCoord.xy / uScale;
  vec2 off = (vec2(vnoise(fc * 0.12), vnoise(fc * 0.12 + 13.0)) - 0.5) * 22.0 * m * uScale / uRes;
  vec3 b = vec3(0.0);
  for (int i = 0; i < 6; i++) { float a = float(i) * 1.047 + hash12(fc) * 6.28; b += tex(uv + off + vec2(cos(a), sin(a)) * 6.0 * m * uScale / uRes); }
  b /= 6.0;
  float veins = smoothstep(0.62, 0.8, cr);
  vec3 frost = mix(b, vec3(0.88, 0.94, 1.0), 0.3 * m + 0.4 * veins * m);
  frost += vec3(0.95, 0.98, 1.0) * pow(hash12(floor(fc * 0.7)), 40.0) * m * 0.8; // ice glints
  return mix(o, frost, smoothstep(0.0, 0.3, m));
}`,
};

L.braise = {
  label: 'Braises sur les bords',
  depth: false,
  taps: 2,
  opts: { amount: 'avancée du feu 0..1 (0.6)' },
  grow: 'uAmount', // like the frost: the fire creeps in from the borders as it fades in
  uniforms: (o) => ({ uAmount: o.amount ?? 0.6 }),
  body: /* glsl */ `
uniform float uAmount;
vec3 look(vec2 uv) {
  vec2 asp = vec2(uRes.x / uRes.y, 1.0);
  vec2 e2 = min(uv, 1.0 - uv) * asp;
  // heat rises: flames from the bottom and the sides, barely at the top
  if (uv.y > 0.5) e2.y *= 2.2;
  float edge = min(e2.x, e2.y);
  float t = uTime;
  float reach = 0.02 + 0.1 * uAmount;
  float near = 1.0 - smoothstep(0.0, reach * 3.0, edge);
  // shimmering air near the fire
  vec2 fc = gl_FragCoord.xy / uScale;
  vec2 n = vec2(vnoise(fc * vec2(0.035, 0.07) + vec2(0.0, -t * 3.0)), vnoise(fc * vec2(0.045, 0.09) + vec2(7.1, -t * 3.7))) - 0.5;
  vec2 off = n * (1.0 + 7.0 * near) * uScale / uRes * min(1.0, uAmount * 2.0);
  vec3 c = tex(uv + off);
  if (edge > reach * 3.0) return c; // too far for any flame, glow or ember, whatever the noise: most of the screen
  // tongues of flame: a rising noise, stretched upwards, cut by the distance to the border
  vec2 p = uv * asp;
  vec2 q = vec2(p.x * 9.0, p.y * 3.5 - t * 1.6);
  float f = fbm(q + vec2(fbm(q * 1.9 + vec2(0.0, -t * 0.8)) * 1.2, 0.0));
  float tongue = edge / max(reach, 1e-3) - (f - 0.35) * 2.8;
  float m = 1.0 - smoothstep(0.0, 1.0, tongue);
  m *= m;
  vec3 col = mix(vec3(0.85, 0.12, 0.01), vec3(1.0, 0.5, 0.08), smoothstep(0.2, 0.7, m));
  col = mix(col, vec3(1.0, 0.82, 0.42), smoothstep(0.85, 1.0, m));
  c = mix(c, c * 0.55 + col * 0.75, m * 0.85);
  // a faint warm glow towards the borders
  c += vec3(0.16, 0.045, 0.0) * near * uAmount;
  // a few embers drifting up near the borders
  vec2 ec = vec2(fc.x * 0.03, fc.y * 0.03 - t * 1.2);
  vec2 ci = floor(ec);
  vec2 cf = fract(ec) - vec2(0.2 + 0.6 * hash12(ci + 3.1), 0.2 + 0.6 * hash12(ci + 7.7));
  float h = hash12(ci);
  float ember = step(0.9, h) * (1.0 - smoothstep(0.015, 0.05, length(cf))) * near;
  c += vec3(1.0, 0.55, 0.15) * ember * (0.6 + 0.4 * sin(t * 9.0 + h * 60.0));
  return c;
}`,
};

L.fonte = {
  label: 'Danger : l’image passe au gris',
  depth: false,
  taps: 1,
  opts: {
    amount: 'danger 0..1 (1 = tout gris)',
    rate: 'battements de cœur par seconde (1)',
    grey: 'part de gris 0..1 (1)',
    vignette: 'force de la vignette (1)',
  },
  grow: 'uAmount', // the grey creeps in from the borders, then takes the whole frame
  uniforms: (o) => ({ uAmount: o.amount ?? 1, uRate: o.rate ?? 1, uGrey: o.grey ?? 1, uVig: o.vignette ?? 1 }),
  body: /* glsl */ `
uniform float uAmount, uRate, uGrey, uVig;
vec3 look(vec2 uv) {
  vec3 c = tex(uv);
  vec2 asp = vec2(uRes.x / uRes.y, 1.0);
  float d = length((uv - 0.5) * asp) / length(0.5 * asp); // 0 centre, 1 corners
  // heartbeat: a double « boum-boum » pulse
  float ph = fract(uTime * uRate);
  float beat = exp(-pow((ph - 0.05) * 22.0, 2.0)) + 0.6 * exp(-pow((ph - 0.22) * 22.0, 2.0));
  // greyscale: the borders first, the whole frame at 1 (luminance kept: everything stays readable)
  float g = clamp(uAmount * 1.4 - 0.4 * (1.0 - smoothstep(0.25, 0.9, d)), 0.0, 1.0);
  g = clamp(g + beat * 0.12 * uAmount, 0.0, 1.0);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(c, vec3(l) * vec3(0.97, 0.99, 1.03), g * uGrey);
  // a dark vignette, pulsing with the heart (closes in further when uVig > 1)
  float v = smoothstep(0.45 - 0.12 * (uVig - 1.0) * uAmount, 1.05, d) * uAmount * (0.32 + 0.18 * beat) * uVig;
  return c * (1.0 - clamp(v, 0.0, 0.92));
}`,
};

L.fondu = {
  label: 'Danger : la vue se brouille (tunnel, givre, fonte)',
  depth: false,
  taps: 24,
  opts: { amount: 'danger 0..1', rate: 'battements de cœur par seconde (0.7, lents et doux)' },
  grow: 'uAmount',
  uniforms: (o) => ({ uAmount: o.amount ?? 1, uRate: o.rate ?? 0.7 }),
  body: /* glsl */ `
uniform float uAmount, uRate;
vec3 look(vec2 uv) {
  vec2 asp = vec2(uRes.x / uRes.y, 1.0);
  float d = length((uv - 0.5) * asp) / length(0.5 * asp); // 0 centre, 1 corners
  float a = uAmount;
  // a slow, soft heartbeat (no fast blinking)
  float ph = fract(uTime * uRate);
  float beat = exp(-pow((ph - 0.08) * 9.0, 2.0)) + 0.5 * exp(-pow((ph - 0.32) * 9.0, 2.0));
  // melting: drips run down from the top edge
  float n = vnoise(vec2(uv.x * 14.0, 0.0)) * 0.6 + vnoise(vec2(uv.x * 46.0, 3.0)) * 0.4;
  float len = a * (0.06 + 0.45 * n * n) + 0.02 * sin(uTime * 0.8 + n * 9.0) * a;
  float drip = smoothstep(1.0 - len - 0.03, 1.0 - len + 0.03, uv.y);
  // tunnel: the borders blur towards the centre, colours split a little
  float k = smoothstep(0.25, 1.0, d) * a;
  vec2 dir = uv - 0.5;
  vec2 wob = vec2(sin(uv.y * 50.0 - uTime * 3.0) * 0.004, 0.0) * drip;
  float ca = k * 0.006 * (1.0 + 0.5 * beat);
  vec3 c;
  if (k > 0.0) {
    vec3 s = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float t = float(i) / 7.0;
      vec2 q = uv + wob - dir * t * k * 0.07;
      s += vec3(tex(q + dir * ca).r, tex(q).g, tex(q - dir * ca).b);
    }
    c = s / 8.0;
  } else c = tex(uv + wob); // the middle: no blur
  c = mix(c, c * vec3(0.55, 0.68, 0.88), drip * 0.6); // wet, bluish
  // frost crystals creeping in from the corners
  float from = mix(1.25, 0.55, a);
  // else no frost, whatever the noise (a faint danger puts from over 1.15: the smoothstep turns round, a light veil everywhere)
  if (d + 0.35 > from || from > 1.14) {
    vec2 p = uv * asp * 9.0;
    float f = fbm(p + fbm(p * 1.7) * 1.5);
    float fr = smoothstep(from, 1.15, d + f * 0.35) * a;
    c = mix(c, mix(c, vec3(0.86, 0.93, 1.0), 0.6), fr);
    if (fr > 0.0) c += vec3(0.9, 0.97, 1.0) * smoothstep(0.55, 0.62, fbm(p * 3.1)) * fr * 0.35;
  }
  // a dark tunnel vignette that breathes slowly
  float v = smoothstep(mix(1.05, 0.35, a) - 0.04 * beat * a, 1.2, d);
  return c * (1.0 - v * 0.85);
}`,
};

L.paillettes = {
  label: 'Neige scintillante',
  depth: true,
  taps: 10,
  opts: { density: 'grains par mètre (9)', amount: 'force (1)' },
  uniforms: (o) => ({ uDensity: o.density ?? 9, uAmount: o.amount ?? 1 }),
  body: /* glsl */ `
uniform float uDensity, uAmount;
float glintAt(vec2 uv) {
  float d = rawDepth(uv);
  float z = linDepth(uv);
  if (isSkyZ(d, z)) return 0.0;
  vec3 vp = viewPos(uv);
  vec3 wp = (uCamWorld * vec4(vp, 1.0)).xyz;
  vec3 cam = uCamWorld[3].xyz;
  // one candidate grain per cell (3D cells: works on the ground and on snow caps)
  // one candidate grain per horizontal cell (y split in coarse layers: ground, snow caps, roofs)
  vec3 cell = vec3(floor(wp.xz * uDensity), floor(wp.y * 1.5)).xzy;
  float h = hash13(cell);
  if (h < 0.85) return 0.0;
  vec2 ctr = (cell.xz + vec2(hash13(cell + 1.3), hash13(cell + 2.7))) / uDensity;
  float r = max(0.06 / uDensity, pxWorld(z) * 1.2);
  float dd = length(wp.xz - ctr) / r;
  if (dd > 1.0) return 0.0;
  // facet orientation: shines only for some view angles → twinkles when the camera moves
  vec3 fn = normalize(vec3(hash13(cell + 7.7), hash13(cell + 8.9), hash13(cell + 9.4)) - 0.5);
  float a = dot(normalize(cam - wp), fn);
  float s = pow(max(0.0, sin(a * 40.0 + h * 300.0 + uTime * 1.3)), 10.0);
  return s * (1.0 - dd * dd) * (1.0 - smoothstep(25.0, 60.0, z));
}
vec3 look(vec2 uv) {
  vec3 c = tex(uv);
  if (uHasDepth < 0.5) return c;
  vec2 px = uScale / uRes;
  float g = glintAt(uv);
  // four-point star: same grain seen from the neighbours
  float st = 0.0;
  st += glintAt(uv + vec2(2.5, 0.0) * px) + glintAt(uv - vec2(2.5, 0.0) * px);
  st += glintAt(uv + vec2(0.0, 2.5) * px) + glintAt(uv - vec2(0.0, 2.5) * px);
  st += 0.5 * (glintAt(uv + vec2(5.0, 0.0) * px) + glintAt(uv - vec2(5.0, 0.0) * px) + glintAt(uv + vec2(0.0, 5.0) * px) + glintAt(uv - vec2(0.0, 5.0) * px));
  // only on snow-like pixels (bright, unsaturated)
  float l = lum(c);
  float chroma = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
  float snow = smoothstep(0.5, 0.75, l) * (1.0 - smoothstep(0.12, 0.3, chroma));
  // a hint of prismatic colour makes the grains readable on near-white snow
  vec3 tint = mix(vec3(1.0), 0.6 + 0.4 * cos(6.2832 * (hash12(floor(gl_FragCoord.xy / (4.0 * uScale))) + vec3(0.0, 0.33, 0.67))), 0.45);
  vec3 add = tint * (g * 2.2 + st * 0.7) * snow * uAmount;
  return mix(c, tint, clamp(g * snow * uAmount, 0.0, 1.0) * 0.6) + add * 0.5;
}`,
};

L.chaleur = {
  label: 'Brume de chaleur',
  depth: true,
  taps: 3,
  opts: { strength: 'force (1)', near: 'début en m (15)', far: 'plein effet en m (120)' },
  uniforms: (o) => ({ uStrength: o.strength ?? 1, uHNear: o.near ?? 15, uHFar: o.far ?? 120 }),
  body: /* glsl */ `
uniform float uStrength, uHNear, uHFar;
vec3 look(vec2 uv) {
  float z = linDepth(uv);
  float k = smoothstep(uHNear, uHFar, z);
  if (isSky(uv)) {
    // just above the horizon the air still shimmers (mirage), higher up it does not
    float zb = linDepth(uv - vec2(0.0, 0.04));
    k = isSky(uv - vec2(0.0, 0.04)) ? 0.0 : smoothstep(uHNear, uHFar, zb) * 0.8;
  }
  vec2 fc = gl_FragCoord.xy / uScale;
  vec2 n = vec2(vnoise(fc * vec2(0.05, 0.11) + vec2(0.0, -uTime * 2.2)), vnoise(fc * vec2(0.06, 0.14) + vec2(5.2, -uTime * 2.9))) - 0.5;
  vec2 off = n * vec2(4.0, 7.0) * uScale / uRes * k * uStrength;
  vec3 c = tex(uv + off);
  // dusty warm air in the distance
  return mix(c, c * vec3(1.04, 0.98, 0.88) + vec3(0.05, 0.03, 0.0), k * 0.45);
}`,
};

L.rayons = {
  label: 'Rayons de soleil (god rays)',
  depth: true,
  taps: 33,
  opts: { strength: 'force (0.8)', color: '[r, g, b] (chaud)', steps: 'pas de la marche radiale (32)' },
  uniforms: (o, THREE) => ({ uStrength: o.strength ?? 0.8, uRayColor: new THREE.Vector3(...(o.color || [1.0, 0.86, 0.6])) }),
  // nothing to do while the sun is off screen (the pass is skipped: zero cost)
  skip: (u) => u.uSun.value.z < 0.01 || u.uSun.value.x < -0.15 || u.uSun.value.x > 1.15 || u.uSun.value.y < -0.15 || u.uSun.value.y > 1.15,
  // half resolution march towards the sun; only partly blocked paths light up, so an open sky gives no milky veil
  pre: [
    {
      res: 0.5,
      defines: (o) => ({ STEPS: o.steps ?? 32 }),
      body: /* glsl */ `
vec4 pre(vec2 uv) {
  vec2 d = (uSun.xy - uv) / float(STEPS) * 0.95;
  vec2 p = uv + d * hash12(gl_FragCoord.xy);
  float illum = 0.0, open = 0.0, decay = 1.0;
  for (int i = 0; i < STEPS; i++) {
    p += d;
    float o = uHasDepth > 0.5 ? (isSky(p) ? 1.0 : 0.0) : smoothstep(0.75, 0.95, lum(tex(p)));
    float prox = exp(-length((p - uSun.xy) * vec2(uRes.x / uRes.y, 1.0)) * 2.5);
    illum += o * prox * decay;
    open += o;
    decay *= 0.965;
  }
  float f = open / float(STEPS);
  return vec4(illum / float(STEPS) * (1.0 - f * f * f) * 2.0, 0.0, 0.0, 1.0);
}`,
    },
  ],
  body: /* glsl */ `
uniform float uStrength;
uniform vec3 uRayColor;
vec3 look(vec2 uv) {
  vec3 c = tex(uv);
  vec2 t = uPreTexel;
  float r = (texture2D(tPre, uv + vec2(t.x, t.y) * 0.5).r + texture2D(tPre, uv + vec2(-t.x, t.y) * 0.5).r
    + texture2D(tPre, uv + vec2(t.x, -t.y) * 0.5).r + texture2D(tPre, uv - t * 0.5).r) * 0.25;
  vec3 add = clamp(uRayColor * r * uStrength * uSun.z * 2.2, 0.0, 1.0);
  return 1.0 - (1.0 - c) * (1.0 - add); // screen blend: never clips to white
}`,
};

L.ao = {
  label: 'Ombres de contact (SSAO léger)',
  depth: true,
  taps: 13,
  opts: { radius: 'rayon en unités du monde (0.8)', strength: 'force (0.85)', pairs: 'paires d’échantillons (6)' },
  uniforms: (o) => ({ uRadius: o.radius ?? 0.8, uStrength: o.strength ?? 0.85 }),
  // half resolution AO (ao in r, linear depth in g), then a separable bilateral blur, then the composite
  pre: [
    {
      res: 0.5,
      defines: (o) => ({ PAIRS: o.pairs ?? 6 }),
      body: /* glsl */ `
uniform float uRadius;
vec4 pre(vec2 uv) {
  if (uHasDepth < 0.5) return vec4(1.0, 1.0, 0.0, 1.0);
  float z = linDepth(uv), iz = 1.0 / z;
  if (isSky(uv)) return vec4(1.0, z, 0.0, 1.0);
  float rpx = clamp(uRadius / pxWorld(z), 3.0 * uScale, 28.0 * uScale);
  float ang = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2832;
  float occ = 0.0;
  for (int i = 0; i < PAIRS; i++) {
    float fi = (float(i) + 0.5) / float(PAIRS);
    float a = ang + float(i) * 2.39996;
    vec2 o = vec2(cos(a), sin(a)) * sqrt(fi) * rpx / uRes;
    float z1 = linDepth(uv + o), z2 = linDepth(uv - o);
    // pairs in 1/z: a plane gives exactly the middle value → no false occlusion on slopes
    float conc = ((1.0 / z1 + 1.0 / z2) * 0.5 - iz) / iz;
    float range = 1.0 - smoothstep(uRadius, uRadius * 2.5, max(abs(z - z1), abs(z - z2)));
    occ += clamp(conc * 6.0, 0.0, 1.0) * range;
  }
  return vec4(1.0 - occ / float(PAIRS) * 0.9, z, 0.0, 1.0);
}`,
    },
    { res: 0.5, defines: () => ({ BDIR: 'vec2(1.0, 0.0)' }), body: BILATERAL },
    { res: 0.5, defines: () => ({ BDIR: 'vec2(0.0, 1.0)' }), body: BILATERAL },
  ],
  body: /* glsl */ `
uniform float uStrength;
float contact(vec2 uv) {
  vec4 a = texture2D(tPre, uv);
  // depth-aware upsampling: across a silhouette the half resolution value is not ours
  float z = linDepth(uv);
  float ok = 1.0 - smoothstep(0.04, 0.12, abs(a.g - z) / z);
  float ao = mix(1.0, a.r, ok);
  return mix(1.0, ao, uStrength);
}`,
  main: 'vec3 look(vec2 uv) { return tex(uv) * contact(uv); }',
};

L.crt = {
  label: 'Télé cathodique (CRT)',
  depth: false,
  taps: 7,
  body: /* glsl */ `
vec3 look(vec2 uv) {
  vec2 q = uv * 2.0 - 1.0;
  q *= 1.0 + 0.07 * vec2(q.y * q.y, q.x * q.x);
  q *= 0.965;
  vec2 u = q * 0.5 + 0.5;
  vec2 b = smoothstep(vec2(0.0), vec2(0.012), u) * smoothstep(vec2(0.0), vec2(0.012), 1.0 - u);
  if (u.x < 0.0 || u.y < 0.0 || u.x > 1.0 || u.y > 1.0) return vec3(0.0);
  vec2 px = uScale / uRes;
  vec3 c = vec3(tex(u + vec2(px.x, 0.0)).r, tex(u).g, tex(u - vec2(px.x, 0.0)).b);
  vec3 glow = (tex(u + vec2(3.0, 0.0) * px) + tex(u - vec2(3.0, 0.0) * px) + tex(u + vec2(0.0, 3.0) * px) + tex(u - vec2(0.0, 3.0) * px)) * 0.25;
  c = mix(c, max(c, glow), 0.5);
  float lines = uRes.y / (3.0 * uScale);
  float scan = 0.72 + 0.28 * sin(u.y * lines * 6.2832);
  float m = mod(gl_FragCoord.x / max(1.0, floor(uScale + 0.5)), 3.0);
  vec3 mask = m < 1.0 ? vec3(1.0, 0.82, 0.82) : m < 2.0 ? vec3(0.82, 1.0, 0.82) : vec3(0.82, 0.82, 1.0);
  c *= scan * mask * 1.25;
  c *= 0.97 + 0.03 * sin(uTime * 50.0);
  c *= 1.0 - 0.45 * dot(q * 0.6, q * 0.6);
  return c * b.x * b.y;
}`,
};

L.kaleido = {
  label: 'Kaléidoscope (menus)',
  depth: false,
  taps: 1,
  opts: { segments: 'nombre de miroirs (8)' },
  uniforms: (o) => ({ uSeg: o.segments ?? 8 }),
  body: /* glsl */ `
uniform float uSeg;
vec3 look(vec2 uv) {
  vec2 p = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  float r = length(p), a = atan(p.y, p.x) + uTime * 0.08;
  float seg = 6.28318 / uSeg;
  a = mod(a, seg); a = abs(a - seg * 0.5);
  vec2 q = vec2(cos(a), sin(a)) * r * 0.9 + vec2(0.5, 0.45) + vec2(sin(uTime * 0.21), cos(uTime * 0.17)) * 0.08;
  q = abs(mod(q + 1.0, 2.0) - 1.0);
  return sat(tex(q), 1.2);
}`,
};

L.diorama = {
  label: 'Diorama (maquette + aplats + traits)',
  depth: true,
  taps: 31,
  defines: (o) => ({ TAPS: o.taps ?? 24 }),
  opts: { blur: 'flou max en px (8)', band: 'demi-hauteur nette (0.12)', depthK: 'force du flou selon la profondeur (1.5)' },
  uniforms: (o) => ({ uBlur: o.blur ?? 8, uBand: o.band ?? 0.12, uDepthK: o.depthK ?? 1.5 }),
  body: /* glsl */ `
uniform float uBlur, uBand, uDepthK;
vec3 look(vec2 uv) {
  float zf = focusDepth(), z = linDepth(uv);
  float band = smoothstep(uBand, uBand + 0.33, abs(uv.y - uFocus.y));
  float coc = uHasDepth > 0.5 ? max(clamp(abs(log(z / zf)) * uDepthK, 0.0, 1.0) * band, band * 0.5) : band;
  vec3 c = coc > 0.04 ? discBlur(uv, coc * uBlur * uScale) : tex(uv);
  // soft toon: 5 light bands blended at 50 %
  float l = lum(c);
  float x = l * 5.0;
  float q = (floor(x) + smoothstep(0.35, 0.65, fract(x))) / 5.0;
  if (!isSky(uv)) c = mix(c, c / max(l, 1e-3) * max(q, 0.03), 0.5);
  c = sat(c, 1.4);
  c = (c - 0.5) * 1.1 + 0.52;
  float e = depthEdge(uv, 1.0) * (1.0 - coc);
  c = mix(c, c * 0.35, e * 0.6);
  vec2 dc = uv - 0.5;
  return c * (1.0 - 0.25 * smoothstep(0.1, 0.5, dot(dc, dc)));
}`,
};

L.papier = {
  label: 'Papier découpé',
  depth: true,
  taps: 12,
  opts: { bands: 'paliers (4)' },
  uniforms: (o) => ({ uBands: o.bands ?? 4 }),
  body: /* glsl */ `
uniform float uBands;
vec3 look(vec2 uv) {
  vec2 px = uScale / uRes;
  vec2 fc = gl_FragCoord.xy / uScale;
  // scissor-cut boundaries
  vec2 w = (vec2(vnoise(fc * 0.09), vnoise(fc * 0.09 + 4.0)) - 0.5) * 3.0 * px;
  vec3 c = tex(uv + w);
  float l = lum(c);
  float q = (floor(l * uBands) + 0.5) / uBands;
  bool skyp = isSky(uv + w);
  c = skyp ? sat(c, 1.1) : sat(c / max(l, 1e-3) * q, 1.15);
  // each cut layer casts a soft shadow down-right on the layers behind it
  float z = linDepth(uv + w), sh = 0.0;
  for (int i = 1; i <= 3; i++) {
    float zo = linDepth(uv + w + vec2(-3.0, 3.5) * float(i) * px);
    sh += smoothstep(0.02, 0.08, (z - zo) / z);
  }
  sh = uHasDepth > 0.5 ? sh / 3.0 : 0.0;
  c *= 1.0 - 0.42 * sh;
  // white cut edge (paper core) + fibres
  float e = depthEdge(uv + w, 1.0);
  c = mix(c, vec3(0.98, 0.96, 0.92), e * 0.55);
  float fib = fbm(fc * 0.45 + (skyp ? 0.0 : floor(q * uBands) * 13.0));
  return c * (0.9 + 0.12 * fib);
}`,
};

/** Look list (id → { label, depth, taps, opts }). */
export const LOOKS = Object.fromEntries(Object.entries(L).map(([k, v]) => [k, { label: v.label, depth: v.depth, taps: v.taps, opts: v.opts || {} }]));
export const LOOK_NAMES = Object.keys(L).filter((k) => k !== 'aucun');

function shaderDef(THREE, name, opts) {
  const def = L[name];
  if (!def) throw new Error(`look inconnu : ${name} (${Object.keys(L).join(', ')})`);
  const extra = def.uniforms ? def.uniforms(opts, THREE) : {};
  const uniforms = {
    tDiffuse: { value: null },
    tDepth: { value: null },
    tPre: { value: null },
    uPreTexel: { value: new THREE.Vector2(1, 1) },
    uRes: { value: new THREE.Vector2(1, 1) },
    uFocus: { value: new THREE.Vector2(...(opts.focus || [0.5, 0.4])) },
    uTime: { value: 0 },
    uNear: { value: 0.1 },
    uFar: { value: 1000 },
    uOrtho: { value: 0 },
    uHasDepth: { value: 0 },
    uMix: { value: opts.mix ?? 1 },
    uSplit: { value: opts.split ?? 0 },
    uScale: { value: 1 },
    uPixAngle: { value: 0.001 },
    uSkyDist: { value: 1e9 },
    uFocusZ: { value: 0 },
    uSun: { value: new THREE.Vector3() },
    uInvProj: { value: new THREE.Matrix4() },
    uCamWorld: { value: new THREE.Matrix4() },
  };
  for (const [k, v] of Object.entries(extra)) uniforms[k] = { value: v };
  const defines = def.defines ? def.defines(opts) : {};
  const pre = (def.pre || []).map((p) => ({
    res: p.res ?? 1,
    defines: { ...defines, ...(p.defines ? p.defines(opts) : {}) },
    fragmentShader: COMMON + p.body + '\nvoid main() { gl_FragColor = pre(vUv); }\n',
  }));
  return {
    def,
    uniforms,
    defines,
    pre,
    vertexShader: QUAD_VERT,
    body: COMMON + def.body,
    fragmentShader: COMMON + def.body + (def.main || '') + MAIN,
    needsDepth: !!def.depth,
  };
}

/** Finds the scene's main DirectionalLight and returns its direction (towards the light) in `out`. */
function sunFromScene(THREE, scene, out, st) {
  // cached: a full traversal of a big scene every frame is not free
  const now = typeof performance !== 'undefined' ? performance.now() : 0;
  if (!st._light || st._lightScene !== scene || now - (st._lightAt || 0) > 2000) {
    let best = null;
    scene?.traverse?.((o) => {
      if (o.isDirectionalLight && o.visible && (!best || o.intensity > best.intensity)) best = o;
    });
    st._light = best;
    st._lightScene = scene;
    st._lightAt = now;
  }
  const best = st._light;
  if (!best) return false;
  const a = new THREE.Vector3(),
    b = new THREE.Vector3();
  best.getWorldPosition(a);
  best.target.getWorldPosition(b);
  out.copy(a.sub(b)).normalize();
  return true;
}

/**
 * Updates the per-frame uniforms of a look (shared by createLook and addLook).
 * state: { camera, depth (DepthTexture|null), width, height, dt, scene, sunDir (Vector3|null), skyDist }
 */
export function updateLookUniforms(THREE, u, st) {
  const { camera } = st;
  u.uRes.value.set(st.width, st.height);
  u.uScale.value = Math.max(1, st.height / 720);
  u.uTime.value += st.dt ?? 1 / 60;
  u.tDepth.value = st.depth || null;
  u.uHasDepth.value = st.depth && camera ? 1 : 0;
  if (!camera) return;
  u.uNear.value = camera.near;
  u.uFar.value = camera.far;
  u.uOrtho.value = camera.isOrthographicCamera ? 1 : 0;
  u.uSkyDist.value = st.skyDist ?? camera.far * 0.3;
  u.uPixAngle.value = camera.isOrthographicCamera
    ? (camera.top - camera.bottom) / (camera.zoom || 1) / st.height
    : (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / (camera.zoom || 1) / st.height;
  u.uInvProj.value.copy(camera.projectionMatrixInverse);
  u.uCamWorld.value.copy(camera.matrixWorld);
  // sun on screen (god rays)
  const dir = st._sun || (st._sun = new THREE.Vector3());
  const ok = st.sunDir ? (dir.copy(st.sunDir).normalize(), true) : sunFromScene(THREE, st.scene, dir, st);
  if (ok) {
    const cp = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const p = cp.addScaledVector(dir, camera.far * 0.5).project(camera);
    const front = dir.dot(new THREE.Vector3(0, 0, -1).transformDirection(camera.matrixWorld));
    const off = Math.max(Math.abs(p.x), Math.abs(p.y));
    const vis = front > 0 ? Math.max(0, Math.min(1, (1.6 - off) / 0.6)) * Math.min(1, front * 3) : 0;
    u.uSun.value.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5, vis);
  } else u.uSun.value.set(0.5, 0.9, 0);
}

function makeQuad(THREE) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const quad = new THREE.Mesh(geo);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  return { geo, quad, scene, cam };
}
const shaderMat = (THREE, vs, fs, uniforms, defines) =>
  new THREE.ShaderMaterial({
    vertexShader: vs,
    fragmentShader: fs,
    uniforms,
    defines,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

/** createLook(THREE, renderer, name, opts) → { name, needsDepth, uniforms, material, render(), dispose() } */
export function createLook(THREE, renderer, name, opts = {}) {
  const d = shaderDef(THREE, name, opts);
  const material = shaderMat(THREE, d.vertexShader, d.fragmentShader, d.uniforms, d.defines);
  const preMats = d.pre.map((p) => shaderMat(THREE, d.vertexShader, p.fragmentShader, d.uniforms, p.defines));
  const preRTs = d.pre.map(() => null);
  const Q = makeQuad(THREE);
  const state = { sunDir: opts.sunDir || null, skyDist: opts.skyDist };
  const draw = (mat, target) => {
    Q.quad.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(Q.scene, Q.cam);
  };
  const look = {
    name,
    def: d.def,
    body: d.body, // the look's functions without its main(), for a pass that does more at once (finish.js)
    needsDepth: d.needsDepth,
    uniforms: d.uniforms,
    material,
    state,
    /** Uniforms only (sun, camera…): lets a caller test def.skip before rendering. */
    update({ src, depth = null, camera = null, dt, scene = null, width, height }) {
      state.camera = camera;
      state.depth = d.needsDepth ? depth : null;
      state.dt = dt;
      state.scene = scene;
      state.width = width || src?.image?.width || 1;
      state.height = height || src?.image?.height || 1;
      updateLookUniforms(THREE, d.uniforms, state);
      d.uniforms.tDiffuse.value = src;
    },
    /** The pre passes alone, with the uniforms of the last update(): their result stays in tPre. */
    drawPre() {
      // pre passes (half resolution AO, god rays…): each reads the previous one through tPre
      let prev = null;
      for (let i = 0; i < preMats.length; i++) {
        const w = Math.max(1, Math.round(state.width * d.pre[i].res)),
          h = Math.max(1, Math.round(state.height * d.pre[i].res));
        let rt = preRTs[i];
        if (!rt || rt.width !== w || rt.height !== h) {
          rt?.dispose();
          rt = preRTs[i] = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false });
          rt.texture.minFilter = rt.texture.magFilter = THREE.LinearFilter;
        }
        d.uniforms.tPre.value = prev;
        d.uniforms.uPreTexel.value.set(1 / (prev ? prev.image.width : w), 1 / (prev ? prev.image.height : h));
        draw(preMats[i], rt);
        prev = rt.texture;
      }
      if (prev) {
        d.uniforms.tPre.value = prev;
        d.uniforms.uPreTexel.value.set(1 / prev.image.width, 1 / prev.image.height);
      }
    },
    /** Draws with the uniforms of the last update(). */
    draw(target) {
      look.drawPre();
      draw(material, target);
    },
    /** src: texture of the finished image; target: render target or null (screen). */
    render(args) {
      look.update(args);
      look.draw(args.target ?? null);
    },
    dispose() {
      material.dispose();
      for (const m of preMats) m.dispose();
      for (const r of preRTs) r?.dispose();
      Q.geo.dispose();
    },
  };
  return look;
}

/** ShaderPass-compatible definition ({ uniforms, defines, vertexShader, fragmentShader }) for EffectComposer users (single-pass looks only). */
export function lookShader(THREE, name, opts = {}) {
  const d = shaderDef(THREE, name, opts);
  return { name: `look-${name}`, uniforms: d.uniforms, defines: d.defines, vertexShader: d.vertexShader, fragmentShader: d.fragmentShader };
}

// ---------------------------------------------------------------------------------------------
// Look stack: the shipped way to use looks in a game. Several looks, each with a fade (0..1),
// gated by quality tier, applied in a fixed order. Zero cost when every look is at 0.

/** Per-tier settings (false = never on that tier; low is never used: no post-processing there). */
export const TIERS = {
  ao: { high: { pairs: 6 }, medium: { pairs: 4 } },
  maquette: { high: { taps: 24 }, medium: { taps: 12 } },
  diorama: { high: { taps: 24 }, medium: { taps: 12 } },
  rayons: { high: { steps: 32 }, medium: { steps: 20 } },
  chaleur: { high: {}, medium: false },
  bokeh: { high: { taps: 40 }, medium: { taps: 20 } },
  huile: { high: { radius: 5 }, medium: { radius: 4 } },
};
/** Order of application (earlier = closer to the scene). */
export const ORDER = [
  'ao',
  'rayons',
  'chaleur',
  'etal-chaud',
  'etal-froid',
  'etal-vintage',
  'etal-pastel',
  'etal-nuit',
  'maquette',
  'diorama',
  'bokeh',
  'givre',
  'braise',
  'fonte',
  'fondu',
  'aquarelle',
  'pixel',
  'pixel-palette',
  'croquis',
  'huile',
  'cinema',
];

const BLEND_FRAG = /* glsl */ `
uniform sampler2D tDiffuse, tCache; uniform float uMix; varying vec2 vUv;
void main() { gl_FragColor = vec4(mix(texture2D(tDiffuse, vUv).rgb, texture2D(tCache, vUv).rgb, uMix), 1.0); }
`;

/**
 * createLookStack(THREE, renderer, { quality }) → stack
 *   const h = stack.add('ao', { radius: 0.8, on: 1 })   on = starting level (default 0)
 *   live: true = a « static » look (huile) painted every frame instead of once (costly: a small radius)
 *   h.to(1, 0.6) fades to 1 in 0.6 s (idempotent: call it every frame with the wanted state)
 *   h.set({ strength: 0.5 }) changes options (uniforms) · h.focus = Vector3 (world point kept sharp, smoothed)
 *   h.sunDir = Vector3 (else the scene's main DirectionalLight) · h.remove()
 *   stack.setQuality('low'|'medium'|'high') (see TIERS) · stack.enabled = false (also ?looks=0 in the URL;
 *   ?lookOn=a,b:8 forces look a on, and b on after 8 s, for screenshots)
 * With installPostFX: post.looks is a stack (created on first use). With EffectComposer: stack.attachComposer(composer, { scene, camera }).
 */
export function createLookStack(THREE, renderer, { quality = 'medium' } = {}) {
  let tier = quality;
  const handles = [];
  let rtA = null,
    rtB = null,
    w = 0,
    h = 0;
  const Q = makeQuad(THREE);
  const blendU = { tDiffuse: { value: null }, tCache: { value: null }, uMix: { value: 0 } };
  const blendMat = shaderMat(THREE, QUAD_VERT, BLEND_FRAG, blendU, {});
  const disabled = false;
  const forced = []; // looks forced on (upstream test screenshots): none here
  const vtmp = new THREE.Vector3();

  function ensureRTs(width, height) {
    if (rtA && w === width && h === height) return;
    rtA?.dispose();
    rtB?.dispose();
    w = width;
    h = height;
    const mk = () => {
      const t = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false });
      t.texture.minFilter = t.texture.magFilter = THREE.LinearFilter;
      return t;
    };
    rtA = mk();
    rtB = mk();
  }
  function tierOpts(hd) {
    if (hd.opts.anyTier) return {};
    if (tier === 'low') return false;
    const t = TIERS[hd.name];
    if (!t) return {};
    return t[tier] ?? false;
  }
  function lookOf(hd) {
    const t = tierOpts(hd);
    if (t === false) return null;
    if (!hd.look || hd.lookTier !== tier) {
      hd.look?.dispose();
      const { on, anyTier, ...o } = hd.opts;
      hd.look = createLook(THREE, renderer, hd.name, { ...o, ...t });
      hd.lookTier = tier;
    }
    return hd.look;
  }
  const order = (n) => {
    const i = ORDER.indexOf(n);
    return i < 0 ? ORDER.length : i;
  };

  const stack = {
    get enabled() {
      return !disabled;
    },
    set enabled(v) {
      disabled = !v;
    },
    get quality() {
      return tier;
    },
    setQuality(level) {
      tier = level;
    },
    add(name, opts = {}) {
      if (!L[name]) throw new Error(`look inconnu : ${name}`);
      const hd = {
        name,
        opts,
        mix: opts.on ?? 0,
        target: opts.on ?? 0,
        speed: 0,
        focus: null,
        sunDir: null,
        look: null,
        lookTier: null,
        cache: null,
        cached: false,
        _fz: 0,
        _fy: null,
        to(target, seconds = 0.6) {
          if (target === hd.target) return hd;
          hd.target = target;
          hd.speed = Math.abs(target - hd.mix) / Math.max(1e-3, seconds);
          return hd;
        },
        set(o) {
          Object.assign(hd.opts, o);
          const extra = L[name].uniforms ? L[name].uniforms(hd.opts, THREE) : {};
          if (hd.look) for (const [k, v] of Object.entries(extra)) if (hd.look.uniforms[k]) hd.look.uniforms[k].value = v;
          return hd;
        },
        remove() {
          const i = handles.indexOf(hd);
          if (i >= 0) handles.splice(i, 1);
          hd.look?.dispose();
          hd.cache?.dispose();
          hd.look = null;
        },
      };
      handles.push(hd);
      handles.sort((a, b) => order(a.name) - order(b.name));
      return hd;
    },
    /** True when a look at > 0 needs the scene depth (so the caller keeps a depth texture). */
    get needsDepth() {
      return handles.some((hd) => (hd.mix > 0 || hd.target > 0) && L[hd.name].depth);
    },
    /** Advances the fades; returns the handles to draw this frame (empty = render as usual). */
    prepare(dt = 1 / 60) {
      const live = [];
      for (const hd of handles) {
        if (forced.some((f) => f.n === hd.name && performance.now() >= f.at)) hd.mix = hd.target = 1;
        if (hd.mix !== hd.target) {
          const step = (hd.speed || 1e3) * dt;
          hd.mix = hd.mix < hd.target ? Math.min(hd.target, hd.mix + step) : Math.max(hd.target, hd.mix - step);
        }
        if (hd.mix <= 0.001) {
          hd.cached = false;
          continue;
        }
        if (disabled || !lookOf(hd)) continue;
        live.push(hd);
      }
      return live;
    },
    /** Draws the prepared handles: src (display-referred texture) → target (null = screen). Returns false if nothing was drawn. */
    run(live, { src, depth = null, camera, scene, dt = 1 / 60, target = null, width, height }) {
      width = width || src.image.width;
      height = height || src.image.height;
      // skip looks with nothing to do (god rays without the sun on screen…)
      const todo = [];
      for (const hd of live) {
        const L0 = hd.look;
        L0.state.sunDir = hd.sunDir || hd.opts.sunDir || null;
        L0.update({ src, depth, camera, dt, scene, width, height });
        if (L[hd.name].skip?.(L0.uniforms)) continue;
        todo.push(hd);
      }
      if (!todo.length) return false;
      ensureRTs(width, height);
      let input = src,
        ping = rtA,
        pong = rtB;
      for (let i = 0; i < todo.length; i++) {
        const hd = todo[i],
          lk = hd.look,
          u = lk.uniforms,
          def = L[hd.name];
        const out = i === todo.length - 1 ? target : ping;
        lk.update({ src: input, depth, camera, dt: 0, scene, width, height });
        // focus: the game's world point, smoothed (no jumps from one object to another)
        if (hd.focus && camera) {
          vtmp.copy(hd.focus).applyMatrix4(camera.matrixWorldInverse);
          const z = Math.max(camera.near, -vtmp.z);
          const k = 1 - Math.exp(-dt * 4);
          hd._fz = hd._fz > 0 ? hd._fz + (z - hd._fz) * k : z;
          vtmp.copy(hd.focus).project(camera);
          const y = vtmp.y * 0.5 + 0.5;
          hd._fy = hd._fy == null ? y : hd._fy + (y - hd._fy) * k;
          u.uFocusZ.value = hd._fz;
          u.uFocus.value.set(vtmp.x * 0.5 + 0.5, hd._fy);
        } else u.uFocusZ.value = 0;
        // fade: either a growing parameter (frost, cinema bars) or a crossfade
        if (def.grow) {
          u[def.grow].value = (hd.opts[def.grow === 'uAmount' ? 'amount' : 'bars'] ?? (def.grow === 'uAmount' ? 0.6 : 1)) * hd.mix;
          u.uMix.value = Math.min(1, hd.mix * 3);
        } else u.uMix.value = hd.mix;
        if (def.static && !hd.opts.live) {
          // paint once, then crossfade the frozen painting (opts.live: painted every frame instead)
          if (!hd.cache || hd.cache.width !== width || hd.cache.height !== height) {
            hd.cache?.dispose();
            hd.cache = new THREE.WebGLRenderTarget(width, height, { depthBuffer: false });
            hd.cached = false;
          }
          if (!hd.cached) {
            u.uMix.value = 1;
            lk.draw(hd.cache);
            hd.cached = true;
          }
          blendU.tDiffuse.value = input;
          blendU.tCache.value = hd.cache.texture;
          blendU.uMix.value = hd.mix;
          Q.quad.material = blendMat;
          renderer.setRenderTarget(out);
          renderer.render(Q.scene, Q.cam);
        } else lk.draw(out);
        input = ping.texture;
        [ping, pong] = [pong, ping];
      }
      return true;
    },
    /**
     * EffectComposer: captures the depth after the RenderPass (into a float texture: the composer's own
     * buffers are reused by later passes) and appends the stack as the last pass (after OutputPass).
     */
    attachComposer(composer, { scene, camera }) {
      const gl = renderer.getContext();
      const floatOK = renderer.capabilities.isWebGL2 && !!renderer.extensions.get('EXT_color_buffer_float');
      for (const rt of [composer.renderTarget1, composer.renderTarget2]) {
        if (!rt.depthTexture) {
          rt.depthTexture = new THREE.DepthTexture(rt.width, rt.height, THREE.UnsignedIntType);
          rt.depthBuffer = true;
        }
      }
      void gl;
      let depthRT = null;
      const capU = { tDepth: { value: null } };
      const capMat = shaderMat(
        THREE,
        QUAD_VERT,
        'uniform sampler2D tDepth; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(tDepth, vUv).x, 0.0, 0.0, 1.0); }',
        capU,
        {},
      );
      let live = [];
      const capture = {
        enabled: false,
        needsSwap: false,
        clear: false,
        renderToScreen: false,
        setSize() {},
        dispose() {
          capMat.dispose();
          depthRT?.dispose();
        },
        render(r, writeBuffer, readBuffer) {
          if (!floatOK || !readBuffer.depthTexture) return;
          if (!depthRT || depthRT.width !== readBuffer.width || depthRT.height !== readBuffer.height) {
            depthRT?.dispose();
            depthRT = new THREE.WebGLRenderTarget(readBuffer.width, readBuffer.height, { type: THREE.FloatType, format: THREE.RedFormat, depthBuffer: false });
            depthRT.texture.minFilter = depthRT.texture.magFilter = THREE.NearestFilter;
          }
          capU.tDepth.value = readBuffer.depthTexture;
          Q.quad.material = capMat;
          r.setRenderTarget(depthRT);
          r.render(Q.scene, Q.cam);
        },
      };
      let lastT = performance.now();
      const looksPass = {
        enabled: false,
        needsSwap: true,
        clear: false,
        renderToScreen: false,
        setSize() {},
        dispose() {},
        render(r, writeBuffer, readBuffer) {
          const now = performance.now(),
            dt = Math.min(0.1, (now - lastT) / 1000);
          lastT = now;
          const drawn = stack.run(live, {
            src: readBuffer.texture,
            depth: floatOK && capture.enabled ? depthRT?.texture : null,
            camera,
            scene,
            dt,
            target: looksPass.renderToScreen ? null : writeBuffer,
            width: readBuffer.width,
            height: readBuffer.height,
          });
          if (!drawn) {
            // nothing to do this frame (sun off screen…): plain copy
            blendU.tDiffuse.value = readBuffer.texture;
            blendU.tCache.value = readBuffer.texture;
            blendU.uMix.value = 0;
            Q.quad.material = blendMat;
            r.setRenderTarget(looksPass.renderToScreen ? null : writeBuffer);
            r.render(Q.scene, Q.cam);
          }
        },
      };
      const ri = composer.passes.findIndex((p) => p.scene);
      composer.insertPass(capture, ri + 1);
      composer.addPass(looksPass);
      const render = composer.render.bind(composer);
      let lastP = performance.now();
      composer.render = (dt) => {
        const now = performance.now(),
          d = Math.min(0.1, (now - lastP) / 1000);
        lastP = now;
        live = stack.prepare(d);
        looksPass.enabled = live.length > 0;
        capture.enabled = looksPass.enabled && live.some((hd) => L[hd.name].depth);
        render(dt);
      };
      return { capture, looksPass };
    },
    /** Plain copy of a texture (to target, null = screen). */
    copy(tex, target = null) {
      blendU.tDiffuse.value = tex;
      blendU.tCache.value = tex;
      blendU.uMix.value = 0;
      Q.quad.material = blendMat;
      renderer.setRenderTarget(target);
      renderer.render(Q.scene, Q.cam);
    },
    dispose() {
      for (const hd of [...handles]) hd.remove();
      rtA?.dispose();
      rtB?.dispose();
      blendMat.dispose();
      Q.geo.dispose();
    },
  };
  return stack;
}

/**
 * addLook(target, name, opts)
 *   target = post (installPostFX): post.looks.add(name, { on: 1, ...opts }) → handle.
 *   target = EffectComposer: opts { THREE, renderer, scene, camera, quality } — attaches a stack (once) → handle.
 */
export function addLook(target, name, opts = {}) {
  if (target?.looks?.add) return target.looks.add(name, { on: 1, ...opts });
  const { THREE, renderer, scene, camera } = opts;
  if (!THREE || !renderer || !target?.addPass) throw new Error('addLook : installPostFX ou EffectComposer (+ THREE, renderer, scene, camera) attendus');
  if (!target.__looks) {
    target.__looks = createLookStack(THREE, renderer, { quality: opts.quality });
    target.__looks.attachComposer(target, { scene, camera });
  }
  return target.__looks.add(name, { on: 1, ...opts });
}
