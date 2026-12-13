/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Player names: the shape is checked by the client too (protocol.js); the words refused are the server's.
import { cleanName, nameShape, DEFAULT_NAME } from '../../game/src/backend/protocol.js';

// Two lists, English and French, the usual suspects. Short on purpose: the restricted characters do most of
// the work, the ban list (BANNED) the rest. Refused: a STEM anywhere (FUCKER, XFUCK, KILLJEWS), a WORD as a
// word or at the end of one (DICK and BIGDICK, not DICKENS; PUTE, not COMPUTER); the name without its
// spaces too (F U C K), and with its digits read as letters (SH1T, N1GGER). RESERVED: names one could take
// for the game's own.
const STEMS = [
  'FUCK',
  'SHIT',
  'CUNT',
  'PUSSY',
  'BITCH',
  'WHORE',
  'NIGG',
  'FAGG',
  'RETARD',
  'NAZI',
  'HITLER',
  'PORN',
  'VAGIN',
  'PUTAIN',
  'SALOP',
  'CONNARD',
  'CONNASSE',
  'ENCUL',
  'BOUGNOUL',
  'TAPETTE',
  'KILLJEW',
  'GASJEW',
  'GASTHEJEW',
  'HEILHITLER',
  'SIEGHEIL',
  'WHITEPOWER',
  'BIGCOCK',
];
const RESERVED = ['ADMIN', 'MODERAT', 'MODO', 'OFFICIAL', 'SYSTEM'];
/** WORDS refused at the end of a word too (BIGCOCK): only those that no common word ends with. */
const ENDS = ['DICK', 'SLUT', 'PENIS', 'FUCK', 'CUNT', 'PUTE', 'MERDE']; // not COCK: PEACOCK
const WORDS = new Set([
  'DICK',
  'DICKS',
  'COCK',
  'COCKS',
  'SLUT',
  'SLUTS',
  'RAPE',
  'RAPIST',
  'PENIS',
  'PUTE',
  'PUTES',
  'BITE',
  'NIQUE',
  'NIQUER',
  'NEGRE',
  'PEDE',
  'PD',
  'MERDE',
  'CHATTE',
  'SS',
  'SS88',
  '88',
  '1488',
  'KKK',
  'HEIL',
]);
const LEET = { 0: 'O', 1: 'I', 3: 'E', 4: 'A', 5: 'S', 7: 'T', 8: 'B', 9: 'G' };
const unleet = (w) => w.replace(/[0-9]/g, (d) => LEET[d] || d);
const bad1 = (w) => WORDS.has(w) || STEMS.some((s) => w.includes(s)) || ENDS.some((e) => w.endsWith(e));
const bad = (w) => bad1(w) || bad1(unleet(w));

/** The name to show for what the player typed: cleaned, or null when refused. */
export function validName(raw) {
  const s = cleanName(raw);
  if (!nameShape(s)) return null;
  const joined = s.replace(/ /g, '');
  if (s.split(' ').some(bad) || bad(joined)) return null;
  if (RESERVED.some((r) => joined.startsWith(r) || unleet(joined).startsWith(r))) return null;
  return s;
}

/** A name from a connection's query: valid, or the default one. */
export const nameOr = (raw) => validName(raw) || DEFAULT_NAME;
