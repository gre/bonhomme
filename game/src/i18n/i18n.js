/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The game's texts in the player's language: English (the source, and the fallback for a missing key) and
// French. The language: ?lang=fr|en in the page's address, else the one picked in the Customize panel (kept
// on this device), else the browser's (fr… → fr, anything else → en). Picked once at load: a switch reloads
// the page (the 3D view paints its signs once).
//
// t(key, vars): the text of `key`, with {name} replaced by vars.name. With a number vars.n, a key that has
// plural forms (key.one, key.other) picks one: English 1 is « one », French 0 and 1 are.
// Static HTML: data-i18n="key" (its text), data-i18n-html="key" (its HTML: links, bold), and
// data-i18n-attr="title:key aria-label:key placeholder:key" (attributes), applied by applyI18n() at boot.
import en from './en.js';
import fr from './fr.js';

export const LANGS = ['en', 'fr'];
const TABLES = { en, fr };
const KEY = 'bonhomme:lang';

function pickLang() {
  const ok = (l) => (LANGS.includes(l) ? l : null);
  try {
    const q = ok(new URLSearchParams(globalThis.location?.search || '').get('lang'));
    if (q) return q;
  } catch {}
  try {
    const saved = ok(globalThis.localStorage?.getItem(KEY));
    if (saved) return saved;
  } catch {}
  const nav = globalThis.navigator;
  const prefs = nav?.languages?.length ? nav.languages : nav?.language ? [nav.language] : [];
  for (const l of prefs) {
    const base = String(l).toLowerCase().split('-')[0];
    if (base === 'fr') return 'fr';
    if (base === 'en') return 'en';
  }
  return 'en';
}

/** The language of this page: 'en' or 'fr'. */
export const lang = pickLang();
const table = TABLES[lang];

const pluralOf = (n) => (lang === 'fr' ? (Math.abs(n) < 2 ? 'one' : 'other') : n === 1 ? 'one' : 'other');

/** The text of `key` in the page's language, {vars} filled in. */
export function t(key, vars) {
  let s = table[key] ?? en[key];
  if (s == null && typeof vars?.n === 'number') {
    const k = `${key}.${pluralOf(vars.n)}`;
    s = table[k] ?? en[k];
  }
  if (s == null) return key;
  return vars ? s.replace(/\{(\w+)\}/g, (m, v) => (v in vars ? String(vars[v]) : m)) : s;
}

/** Pick a language (kept on this device): the page reloads in it. */
export function setLang(l) {
  if (!LANGS.includes(l)) return;
  try {
    localStorage.setItem(KEY, l);
  } catch {}
  const u = new URL(location.href);
  const asked = u.searchParams.has('lang');
  u.searchParams.delete('lang'); // the address must not override the choice just made
  if (l !== lang) location.replace(u);
  else if (asked) history.replaceState(history.state, '', u);
}

// numbers: « 1,371 » in English, « 1 371 » in French
const nf = new Intl.NumberFormat(lang === 'fr' ? 'fr-FR' : 'en-US', { maximumFractionDigits: 0 });
/** A whole number in the page's language. */
export const num = (n) => nf.format(Math.round(n));
/** The locale for times of day: French in French, the browser's own in English (as before). */
export const timeLocale = lang === 'fr' ? 'fr-FR' : [];

/** The static texts of the page (data-i18n, data-i18n-html, data-i18n-attr: the meta description too) and its
 *  language (<html lang>). */
export function applyI18n(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-html]')) el.innerHTML = t(el.dataset.i18nHtml);
  for (const el of root.querySelectorAll('[data-i18n-attr]'))
    for (const pair of el.dataset.i18nAttr.trim().split(/\s+/)) {
      const [attr, key] = pair.split(':');
      el.setAttribute(attr, t(key));
    }
  if (root === document) document.documentElement.lang = lang;
}
