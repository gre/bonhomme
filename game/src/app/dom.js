/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Small DOM helpers shared by the screens: lookup, escaping, number format, toasts and banners.
import { num, timeLocale } from '../i18n/i18n.js';

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
/** A whole number in the page's language (« 1,371 », « 1 371 »). */
export const fmt = num;
/** Display size from life (1 = start-ish). */
export const sizeOf = (life) => Math.round((life / 100) * 10) / 10;
/** Local time of day, e.g. « 14:00 ». */
export const clockText = (ms) => new Date(ms).toLocaleTimeString(timeLocale, { hour: '2-digit', minute: '2-digit' });

let toastTimer = 0;
/** A short message at the bottom of the screen. */
export function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 2200);
}

let bannerTimer = 0;
/** A big announcement in the middle of the run (« 500 m! », the 3-2-1 countdown…). */
export function banner(text, cls = '') {
  const b = $('banner');
  const el = document.createElement('div');
  el.className = 'b ' + cls;
  el.textContent = text;
  b.innerHTML = '';
  b.appendChild(el);
  document.body.classList.add('banner-on');
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => document.body.classList.remove('banner-on'), cls.includes('count') ? 950 : 1450);
}
