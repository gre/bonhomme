/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// Small line icons (24×24, stroke = currentColor), drawn for this game. Replace the emojis.
const P = {
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4h12l-2.5 4L17 12H5"/>',
  hat: '<path d="M7 16V7.5A2.5 2.5 0 0 1 9.5 5h5A2.5 2.5 0 0 1 17 7.5V16"/><path d="M3 16h18"/><path d="M7 12h10"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4"/><path d="M12 13v4M8 20h8M10 17h4"/>',
  snow: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/><path d="M9.5 4.5 12 6.5l2.5-2M9.5 19.5 12 17.5l2.5 2"/>',
  flame:
    '<path d="M12 21c-3.9 0-6.5-2.7-6.5-6.2 0-3.8 3-5.6 3.6-9.3 2.4 1.5 3.4 3.6 3.2 5.6 1-.6 1.7-1.8 1.9-3.2 2 1.7 3.3 4.3 3.3 6.9 0 3.5-2.6 6.2-5.5 6.2z"/>',
  car: '<path d="M5 16v-4l2-4.5h10l2 4.5v4"/><path d="M3 16h18v2H3z"/><circle cx="7.5" cy="18.5" r="1.5"/><circle cx="16.5" cy="18.5" r="1.5"/><path d="M6 12h12"/>',
  sound: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
  ghost:
    '<path d="M5.5 20V11a6.5 6.5 0 0 1 13 0v9l-2.2-1.6L14.2 20 12 18.4 9.8 20l-2.1-1.6z"/><circle cx="9.7" cy="11" r=".6" fill="currentColor"/><circle cx="14.3" cy="11" r=".6" fill="currentColor"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  again: '<path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5"/><path d="M4 4v4.5h4.5"/>',
  crown: '<path d="M4 18h16M5 15 3.5 7l5 4L12 5l3.5 6 5-4L19 15z"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  dash: '<path d="M13 5.5a6.5 6.5 0 1 1-4.6 11.1"/><path d="M3 8h6M2 12h5M3 16h4"/><path d="M13 9v3.5l2.5 1.5"/>',
  medal:
    '<path d="M8 3l2.5 6M16 3l-2.5 6"/><circle cx="12" cy="15" r="5.5"/><path d="M12 12.3l.9 1.8 2 .3-1.5 1.4.4 2-1.8-1-1.8 1 .4-2-1.5-1.4 2-.3z" fill="currentColor" stroke="none"/>',
  album: '<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M8 3.5v17"/><path d="M11 8h6M11 12h6"/>',
  flake:
    '<path d="M12 2.5v19M3.8 7.25l16.4 9.5M3.8 16.75l16.4-9.5"/><path d="M9.6 4.2 12 6.2l2.4-2M9.6 19.8l2.4-2 2.4 2M4.6 11.2l2.9 1-.6 3M19.4 12.8l-2.9-1 .6-3"/>',
  carrot:
    '<path d="M14.5 9.5 4 20l2.2-6.8L13 6.5z" fill="currentColor" stroke-linejoin="round"/><path d="M14 6.5c0-2 1-3.5 2.5-4M16 8.5c2 0 3.5-1 4.5-2.5M15 7.5l3.5-3.5"/>',
  scarf: '<path d="M5 8c4 2.5 10 2.5 14 0v3c-4 2.5-10 2.5-14 0z"/><path d="M14 12.2V21l3-1.5V11.5"/>',
  magnet: '<path d="M6 4v8a6 6 0 0 0 12 0V4"/><path d="M6 4h4v8a2 2 0 0 0 4 0V4h4"/><path d="M6 8h4M14 8h4"/>',
  cup: '<path d="M5 10h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z"/><path d="M16 12h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M8.5 7c0-1.2 1-1.5 1-2.7M12 7c0-1.2 1-1.5 1-2.7"/>',
  jump: '<path d="M12 4l-5 5M12 4l5 5M12 4v9"/><path d="M5 20c2.5-3 11.5-3 14 0"/>',
  gift: '<rect x="3.5" y="8" width="17" height="4" rx="1"/><path d="M5 12v8h14v-8M12 8v12"/><path d="M12 8C10.5 4 7 4 7 6s3 2 5 2c2 0 5 0 5-2s-3.5-2-5 2"/>',
  // what the snowman wears (the Customize panel): head and hands
  head: '<circle cx="12" cy="13" r="7"/><circle cx="9.5" cy="12" r=".6" fill="currentColor"/><circle cx="14.5" cy="12" r=".6" fill="currentColor"/>',
  santa: '<rect x="3.5" y="16" width="14" height="4" rx="2"/><path d="M5 16c.5-6 3.5-10 8-10 3 0 5 2 6 5.5"/><circle cx="19" cy="14" r="1.8"/>',
  chapka: '<path d="M6 12.5a6 6 0 0 1 12 0"/><rect x="4" y="12" width="16" height="3.5" rx="1.75"/><path d="M5.5 15.5v4.5M18.5 15.5v4.5"/>',
  antlers:
    '<path d="M6 21a6 6 0 0 1 12 0"/><path d="M8.5 16.5 6 10 3.5 8M6 10l.5-5.5M7 12.5 3.5 13"/><path d="M15.5 16.5 18 10l2.5-2M18 10l-.5-5.5M17 12.5l3.5.5"/>',
  elf: '<rect x="4" y="16.5" width="15" height="3.5" rx="1.75"/><path d="M6 16.5C7 10 10 5.5 17 4c-2 3.5-1.5 8.5 0 12.5"/><circle cx="18.5" cy="4" r="1.5"/>',
  twig: '<path d="M4 20 19.5 4.5"/><path d="M14 10l5 1.5M10 14 9 9"/>',
  lantern:
    '<path d="M12 2.5v2.5"/><path d="M8 7.5h8L14.5 5h-5z"/><rect x="8.5" y="7.5" width="7" height="10" rx="1"/><path d="M7.5 20h9M10 17.5v2.5M14 17.5v2.5"/><path d="M12 10.5c1.2 1.3 1.2 2.6 0 3.8-1.2-1.2-1.2-2.5 0-3.8z" fill="currentColor"/>',
  mitten: '<path d="M8 21v-3.5L5.6 12a3 3 0 0 1 5.2-2.8V6.5a3.5 3.5 0 0 1 7 0V15a6 6 0 0 1-2.3 4.7V21z"/><path d="M8 18h8"/>',
  bear: '<circle cx="6.5" cy="6.5" r="3"/><circle cx="17.5" cy="6.5" r="3"/><ellipse cx="12" cy="13.5" rx="8" ry="7.5"/>',
  paw: '<ellipse cx="12" cy="16" rx="4" ry="3.5"/><circle cx="6" cy="10.5" r="1.8"/><circle cx="9.5" cy="6.5" r="1.8"/><circle cx="14.5" cy="6.5" r="1.8"/><circle cx="18" cy="10.5" r="1.8"/>',
  star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z"/>',
  brush: '<path d="M19.5 3.5 11 12"/><path d="M11 12l1.5 1.5"/><path d="M9.5 13c-2.5 0-4 1.5-4 4 0 1.5-1 2.5-2 3 3 .5 7 0 7.5-3.5.2-1.4-.2-2.6-1.5-3.5z"/>',
  road: '<path d="M8 3 5 21M16 3l3 18M12 4v3M12 10.5v3M12 17v3"/>',
  pencil: '<path d="M15.5 4.5l4 4L8.5 19.5 3.5 20.5l1-5z"/><path d="M13 7l4 4"/>',
  // the objects legend and hints (what each thing does)
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.4 9.4a2.7 2.7 0 0 1 5.2 1c0 1.9-2.6 2.2-2.6 4.1"/><circle cx="12" cy="17.6" r=".8" fill="currentColor"/>',
  grow: '<circle cx="5.5" cy="15.5" r="2.5"/><path d="M9.5 15.5h2.2M10.5 14l1.5 1.5-1.5 1.5"/><circle cx="17.5" cy="13.5" r="4.8"/>',
  melt: '<path d="M12 3.5c3 4 5.5 7 5.5 10.5a5.5 5.5 0 0 1-11 0C6.5 10.5 9 7.5 12 3.5z"/>',
  fast: '<path d="M4.5 6l6 6-6 6M12 6l6 6-6 6"/>',
  noflame:
    '<path d="M12 21c-3.9 0-6.5-2.7-6.5-6.2 0-3.8 3-5.6 3.6-9.3 2.4 1.5 3.4 3.6 3.2 5.6 1-.6 1.7-1.8 1.9-3.2 2 1.7 3.3 4.3 3.3 6.9 0 3.5-2.6 6.2-5.5 6.2z"/><path d="M3.5 3.5l17 17"/>',
  pull: '<path d="M3 12h10M9.5 8.5 13 12l-3.5 3.5"/><circle cx="18.5" cy="12" r="2.5"/>',
  arrow: '<path d="M5 12h13M13 7l5 5-5 5"/>',
  tree: '<path d="M12 3 6.5 10h3L6 15h4l-3.5 4h11L14 15h4l-3.5-5h3z"/><path d="M12 19v2.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>',
  salt: '<path d="M8 10h8l-1 10.5H9z"/><path d="M8.5 10a3.5 3.5 0 0 1 7 0"/><path d="M10 4.5h.01M14 4.5h.01M12 2.8h.01" stroke-width="2.6"/>',
  wave: '<path d="M2.5 16c2.4 0 2.4-2.5 4.8-2.5s2.4 2.5 4.7 2.5 2.4-2.5 4.8-2.5 2.3 2.5 4.7 2.5"/><path d="M5 12.5c.5-4 3.5-6.5 7.5-6.5 2.5 0 4.5 1 5.5 2.5-2.5-.5-4.5.5-5 3"/>',
  water:
    '<path d="M2.5 9c2.4 0 2.4-2 4.8-2s2.4 2 4.7 2 2.4-2 4.8-2 2.3 2 4.7 2M2.5 14c2.4 0 2.4-2 4.8-2s2.4 2 4.7 2 2.4-2 4.8-2 2.3 2 4.7 2M2.5 19c2.4 0 2.4-2 4.8-2s2.4 2 4.7 2 2.4-2 4.8-2 2.3 2 4.7 2"/>',
  slide: '<path d="M3 19.5h18"/><path d="M4 15.5c5 0 9-2.5 12-8"/><path d="M12.5 7.5 16 7.5l.3 3.6"/>',
  train:
    '<rect x="6" y="3.5" width="12" height="13" rx="3"/><path d="M6 10h12"/><circle cx="9" cy="13.4" r=".9" fill="currentColor"/><circle cx="15" cy="13.4" r=".9" fill="currentColor"/><path d="M8.5 16.5 6.5 20.5M15.5 16.5l2 4"/>',
  belt: '<rect x="2.5" y="9" width="19" height="7.5" rx="3.75"/><path d="M7.5 12.75h8M13 10.5l2.5 2.25L13 15"/>',
  lava: '<path d="M2.5 19c2-1 3-5 5.5-5s2.5 3.5 4.5 3.5 3-6 5.5-6 2.5 4 3.5 7.5"/><circle cx="7" cy="7.5" r="1.6"/><circle cx="15.5" cy="5" r="1.2"/>',
};

/** Inline SVG markup for an icon. */
export function icon(name, { size = 22, label = '' } = {}) {
  const body = P[name] || '';
  const aria = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"';
  return `<svg class="ico" ${aria} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

/** Fill every [data-icon] element: <span data-icon="flag"></span>. */
export function mountIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) el.innerHTML = icon(el.dataset.icon, { size: Number(el.dataset.size) || 22 });
}
