/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Wardrobe (« Le chemin des flocons »): the snowman wears a hat, a scarf, something in his
// hands and leaves a trail. Shared by the client (display) and server.js (ownership checks).
//
// No shop: the metres run (one step every PATH_M m) and the golden carrots (10 steps each) move
// the player along a path of 16 gifts. Golden snowflakes only buy objects at the merchant since
// rules 31 (items.js); those collected before still count (totals.flakes, frozen). A gift is earned at its threshold, then opened in the menu (the
// server counts the opened ones); an opened gift's pieces can be worn. Base pieces are always
// owned. Progress, earned and opened gifts are computed by the server only.
//
// The look travels as a short string (« o:hat.scarf.nose.arms.buttons.trail ») stored in
// records, ghosts and boards. Nose and buttons are no longer chosen (invisible from the game
// camera) but stay in the string for compatibility; any unknown or removed id decodes to the
// base piece, so old strings always render.

export const SLOTS = ['hat', 'scarf', 'nose', 'arms', 'buttons', 'trail'];
/** The 4 wardrobe tabs. */
export const TABS = ['hat', 'scarf', 'arms', 'trail'];
export const SLOT_NAMES = { hat: 'Chapeau', scarf: 'Écharpe', arms: 'Mains', trail: 'Traces' };

/** Golden carrot = 10 steps on the path. */
export const GOLD_VALUE = 10;
/** Metres run for one step on the path (rules ≥ 31; about what the golden snowflakes gave before). */
export const PATH_M = 50;

// hidden: drawable (old strings, the family giant) but never in the wardrobe, never owned
export const ITEMS = {
  hat: [
    { id: 'classique', name: 'Tête nue', hat: 'none' },
    { id: 'bonnet', name: 'Bonnet à pompon', hat: 'beanie', hatColor: '#2f6fdf' },
    { id: 'chapka', name: 'Chapka', hat: 'chapka', hatColor: '#5c3b24' },
    { id: 'bob', name: 'Bob de pêcheur', hat: 'bob', hatColor: '#ffc300' },
    { id: 'noel', name: 'Bonnet de Noël', hat: 'noel', hatColor: '#d62839' },
    { id: 'chantier', name: 'Casque de chantier', hat: 'chantier', hatColor: '#ff7b00' },
    { id: 'lutin', name: 'Bonnet de lutin', hat: 'elf', hatColor: '#2e9e4f' },
    { id: 'renne', name: 'Bois de renne', hat: 'renne', hatColor: '#8b5a2b', nose: 'rouge' },
    { id: 'helice', name: 'Bonnet à hélice', hat: 'helice', hatColor: '#3a86ff' },
    { id: 'pompier', name: 'Casque de pompier', hat: 'helmet', hatColor: '#d00000' },
    { id: 'roi', name: 'Couronne', hat: 'crown', hatColor: '#ffc300' },
    { id: 'chapeau', name: 'Haut-de-forme', hat: 'tophat', hatColor: '#26262e', hidden: true },
  ],
  scarf: [
    { id: 'classique', name: 'Écharpe rouge', color: '#e63946' },
    { id: 'bleue', name: 'Écharpe bleue', color: '#2f6fdf' },
    { id: 'sapin', name: 'Écharpe vert sapin', color: '#2c8257' },
    { id: 'or', name: 'Écharpe dorée', color: '#f2b705' },
  ],
  nose: [{ id: 'carotte', name: 'Carotte' }], // the red nose comes with the reindeer antlers (hat.nose)
  arms: [
    { id: 'branches', name: 'Branches' },
    { id: 'moufles', name: 'Moufles' },
    { id: 'lanterne', name: 'Lanterne' },
  ],
  buttons: [{ id: 'charbon', name: 'Charbon' }],
  trail: [
    { id: 'neige', name: 'Sillon' },
    { id: 'pattes', name: 'Pattes' },
    { id: 'paillettes', name: 'Paillettes' },
  ],
};

export const DEFAULT_OUTFIT = { hat: 'classique', scarf: 'classique', nose: 'carotte', arms: 'branches', buttons: 'charbon', trail: 'neige' };

/** The path: gift n is earned when progress ≥ at. pieces: [slot, id]. */
export const GIFTS = [
  { at: 20, pieces: [['hat', 'bonnet']] },
  { at: 50, pieces: [['scarf', 'bleue']] },
  { at: 90, pieces: [['trail', 'pattes']], name: 'Traces de pattes' },
  { at: 140, pieces: [['arms', 'moufles']] },
  { at: 200, pieces: [['hat', 'chapka']] },
  { at: 270, pieces: [['scarf', 'sapin']] },
  { at: 350, pieces: [['hat', 'bob']] },
  { at: 440, pieces: [['trail', 'paillettes']], name: 'Traces à paillettes' },
  { at: 540, pieces: [['hat', 'noel']] },
  { at: 650, pieces: [['hat', 'chantier']] },
  { at: 770, pieces: [['hat', 'lutin']] },
  { at: 900, pieces: [['hat', 'renne']], name: 'Bois de renne et nez rouge' },
  { at: 1050, pieces: [['arms', 'lanterne']] },
  { at: 1220, pieces: [['hat', 'helice']] },
  { at: 1400, pieces: [['hat', 'pompier']] },
  {
    at: 1600,
    pieces: [
      ['hat', 'roi'],
      ['scarf', 'or'],
    ],
    name: 'Couronne et écharpe dorée',
  },
];

export const itemOf = (slot, id) => ITEMS[slot]?.find((i) => i.id === id) || null;
export const giftName = (g) => g.name || itemOf(...g.pieces[0]).name;

/** Index of the gift that gives this piece, -1 if none (base or hidden). */
export const giftIndexOf = (slot, id) => GIFTS.findIndex((g) => g.pieces.some(([s, i]) => s === slot && i === id));

const count = (n) => Math.max(0, Math.floor(Number(n) || 0));
/** Path value from the account totals: golden snowflakes of before rules 31 + 10 per golden carrot + 1 per PATH_M metres since. */
export const progressOf = (totals) => count(totals?.flakes) + GOLD_VALUE * count(totals?.gold) + Math.floor(count(totals?.pathM) / PATH_M);
/** Gifts earned on the path for this progress. */
export const earnedOf = (progress) => GIFTS.filter((g) => progress >= g.at).length;

/** The path as seen by a player: progress, earned, opened, next gift. */
export function pathOf(profile) {
  const progress = progressOf(profile?.totals);
  const earned = earnedOf(progress);
  const opened = earned; // no gifts to open any more (the user found it tedious): earned = owned
  const next = GIFTS[earned] || null;
  const prevAt = earned ? GIFTS[earned - 1].at : 0;
  return {
    progress,
    earned,
    opened,
    pending: earned - opened,
    next,
    nextIndex: next ? earned : -1,
    left: next ? next.at - progress : 0,
    frac: next ? (progress - prevAt) / (next.at - prevAt) : 1,
  };
}

/** Owned: a base piece, or a piece of an opened gift. */
export function owns(profile, slot, id) {
  const it = itemOf(slot, id);
  if (!it || it.hidden) return false;
  if (DEFAULT_OUTFIT[slot] === id) return true;
  const gi = giftIndexOf(slot, id);
  return gi >= 0 && gi < pathOf(profile).opened;
}

/** A wearable outfit: unknown, removed, hidden or not owned pieces fall back to the base ones. */
export function cleanOutfit(o, profile) {
  const out = { ...DEFAULT_OUTFIT };
  for (const s of TABS) {
    const it = o && typeof o[s] === 'string' ? itemOf(s, o[s]) : null;
    if (it && !it.hidden && (!profile || owns(profile, s, o[s]))) out[s] = o[s];
  }
  return out;
}

export const encodeOutfit = (o) => 'o:' + SLOTS.map((s) => o?.[s] || DEFAULT_OUTFIT[s]).join('.');
/** Tolerant: v1 snowman ids, old outfits with removed pieces, garbage → base pieces where unknown. */
export function decodeOutfit(str) {
  const o = { ...DEFAULT_OUTFIT };
  if (typeof str !== 'string') return o;
  if (!str.startsWith('o:')) {
    // a v1 snowman id: its hat, when that hat still exists
    if (itemOf('hat', str)) o.hat = str;
    return o;
  }
  const parts = str.slice(2).split('.');
  SLOTS.forEach((s, i) => {
    if (itemOf(s, parts[i])) o[s] = parts[i];
  });
  return o;
}

/** Everything the renderers need to draw a snowman from a look string. */
export function lookOf(str) {
  const o = decodeOutfit(str);
  const hat = itemOf('hat', o.hat);
  const scarf = itemOf('scarf', o.scarf);
  return { hat: hat.hat, hatColor: hat.hatColor, scarf: scarf.color, nose: hat.nose || 'carotte', arms: o.arms, buttons: 'charbon', trail: o.trail };
}

export function emptyProfile() {
  return {
    skin: encodeOutfit(DEFAULT_OUTFIT),
    totals: { runs: 0, best: 0, distance: 0, roads: 0, snow: 0, fire: 0, cars: 0, maxSize: 0, races: 0, wins: 0, flakes: 0, gold: 0, pathM: 0 },
    opened: 0,
    achievements: [],
    outfit: { ...DEFAULT_OUTFIT },
    month: null,
  };
}
