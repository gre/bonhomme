/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The crowd's placards at the start (retour 33): which names, what they say, and how a name fits in its
// box. Pure (no DOM, no three.js) so that tests/pancartes.mjs checks the very same layout code.

import { t } from '../i18n/i18n.js';

/** The placards change at most once per window of 5 minutes, and only when a new run starts. */
export const FAN_WINDOW = 5 * 60 * 1000;
/** A cheer is kept only if its text is at least this big (× the box height); else a shorter one. */
export const LEGIBLE = 0.34;
export const MIN_FONT = 14;

/** Text boxes of the placards (canvas pixels), as painted in panneaux3d.js: [maxW, maxS]. */
export const FAN_BOX = {
  bonhommes: [1024 * 0.8, Math.round((1024 * 29) / 63) * 0.5],
  banderole: [1024 * 0.86, Math.round((1024 * 26) / 70) * 0.42],
  ampoules: [72 * 12, 15 * 12],
};

const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

/** Up to four names for the window `key`: the same pick on every device that knows the same names. */
export function pickFans(names, key) {
  const N = [...new Set(names.filter(Boolean).map(String))].sort();
  let s = hash('fans|' + key) || 1;
  const r = () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) ^ Math.imul(s ^ (s >>> 13), 3266489909)), ((s >>>= 0) % 100000) / 100000);
  for (let i = N.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [N[i], N[j]] = [N[j], N[i]];
  }
  return N.slice(0, 4);
}

/** The placards for these names: each its own look, as if rival fan clubs. A name is never cut:
 *  `name` is a list of variants, from the fullest cheer to the bare name (layoutName picks one). */
export function crowdSigns(names, W) {
  const N = names.slice(0, 4).map((n) => String(n).toLocaleUpperCase('en'));
  if (!N.length) return [{ kind: 'bonhommes', x: W + 180, z: 330, txt: { name: t('placard.goGo') } }];
  // the words in the page's language (i18n placard.*); '|': where a two-line variant breaks
  const say = (k, name) => t(k, { name }).replace('|', '\n');
  const spots = [
    (n) => ({ kind: 'bonhommes', x: W + 180, z: 330, txt: { name: [say('placard.goName', n), say('placard.goName2', n), say('placard.name', n), n] } }),
    (n) => ({ kind: 'banderole', x: -175, z: 300, txt: { top: t('placard.fanClubTop'), name: [say('placard.champion', n), say('placard.champion2', n), n] } }),
    (n) => ({ kind: 'ampoules', x: W + 186, z: 470, txt: { top: '★ ★ ★', name: [n], sub: t('placard.faster') } }),
    (n) => ({ kind: 'bonhommes', x: -180, z: 470, txt: { name: [say('placard.comeOn', n), say('placard.comeOn2', n), say('placard.name', n), n] } }),
  ];
  return N.map((n, k) => spots[k](n));
}

/** The biggest font size (≤ maxS) at which str fits in maxW; width(str, size) measures a line. */
export function fitSize(str, maxW, maxS, width, minS = MIN_FONT) {
  const top = Math.round(maxS);
  const w0 = width(str, top);
  if (w0 <= maxW || top <= minS) return top;
  let s = Math.max(minS, Math.min(top - 1, Math.floor((top * maxW) / w0)));
  if (width(str, s) > maxW) while (s > minS && width(str, --s) > maxW);
  else while (s + 1 < top && width(str, s + 1) <= maxW) s++;
  return s;
}

function layoutOne(name, maxW, maxS, width, minS) {
  const two = (a, b) => ({ lines: [a, b], size: Math.min(fitSize(a, maxW, maxS * 0.56, width, minS), fitSize(b, maxW, maxS * 0.56, width, minS)) });
  const nl = name.indexOf('\n');
  if (nl >= 0) return two(name.slice(0, nl), name.slice(nl + 1));
  const s1 = fitSize(name, maxW, maxS, width, minS);
  const best = (ch) => {
    let cut = -1;
    for (let i = 3; i < name.length - 2; i++) if (name[i] === ch && (cut < 0 || Math.abs(i - name.length / 2) < Math.abs(cut - name.length / 2))) cut = i;
    return cut;
  };
  const hy = best('-');
  const cut = hy > 0 ? hy : best(' ');
  if (s1 < maxS * 0.66 && cut > 0) return two(name.slice(0, hy > 0 ? cut + 1 : cut), name.slice(cut + 1));
  return { lines: [name], size: s1 };
}

/** A name in a box: one line, or two (at a '\n', else at the hyphen or space nearest the middle when
 *  one line would be too small). A list of variants: the first one that stays legible (≥ LEGIBLE ×
 *  maxS), else the last one. Returns { lines, size, text }. */
export function layoutName(name, maxW, maxS, width, minS = MIN_FONT) {
  const list = Array.isArray(name) ? name : [name];
  let out = null;
  for (const text of list) {
    out = { ...layoutOne(text, maxW, maxS, width, minS), text };
    if (list.length === 1 || out.size >= maxS * LEGIBLE) break;
  }
  return out;
}
