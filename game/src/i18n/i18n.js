/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The game's texts in the player's language. English is the source, in every page, and the fallback for a
// missing key; any other language is a plain static module fetched only by the pages that use it (index.html
// preloads it): a language costs nothing to the players of another. No build step, no server involved.
// The language: ?lang=xx in the page's address, else the one picked in the Customize panel (kept on this
// device), else the browser's, else English. index.html's first script picks it, before the game's modules
// load; English where no page picked one (Node, the server's Worker). Picked once at load: a switch reloads the
// page (the 3D view paints its signs once).
//
// Adding a language: 1. xx.js, the keys of en.js translated (and lang.xx, lang.xx.title in every table);
// 2. 'xx' in LOADERS below and in the LANGS of index.html's first script (test/i18n.test.js checks both).
//
// t(key, vars): the text of `key`, with {name} replaced by vars.name. With a number vars.n, a key that has
// plural forms (key.one, key.other…: the forms of Intl.PluralRules) picks one, else key.other.
// Static HTML: data-i18n="key" (its text), data-i18n-html="key" (its HTML: links, bold), and
// data-i18n-attr="title:key aria-label:key placeholder:key" (attributes), applied by applyI18n() at boot.
import en from './en.js';

// the languages, and how to fetch each table (plain specifiers: tools and the Worker's bundler see them)
const LOADERS = {
  en: null,
  fr: () => import('./fr.js'),
};
export const LANGS = Object.keys(LOADERS);
const KEY = 'bonhomme:lang';

/** A language and its table; English if the table can't be fetched (offline, a missing file): the page runs. */
async function load(l) {
  if (l === 'en') return ['en', en];
  try {
    return [l, (await LOADERS[l]()).default];
  } catch (e) {
    console.warn(`i18n: no ${l} texts, English instead`, e);
    return ['en', en];
  }
}
const picked = globalThis.document?.documentElement?.dataset.lang;
const [here, table] = await load(LANGS.includes(picked) ? picked : 'en');
if (picked && picked !== here) document.documentElement.dataset.lang = here; // the fallback, said

/** The language of this page: one of LANGS. */
export const lang = here;

const plural = new Intl.PluralRules(lang);
const enPlural = new Intl.PluralRules('en');

/** The text of `key` in the page's language, {vars} filled in. */
export function t(key, vars) {
  let s = table[key] ?? en[key];
  if (s == null && typeof vars?.n === 'number')
    s = table[`${key}.${plural.select(vars.n)}`] ?? table[`${key}.other`] ?? en[`${key}.${enPlural.select(vars.n)}`];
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
const nf = new Intl.NumberFormat(lang === 'en' ? 'en-US' : lang, { maximumFractionDigits: 0 });
/** A whole number in the page's language. */
export const num = (n) => nf.format(Math.round(n));
/** The locale for times of day: the page's language, the browser's own in English (as before). */
export const timeLocale = lang === 'en' ? [] : lang;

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
