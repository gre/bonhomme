/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// What the page hosting the game says of itself. The game's own page says nothing: every field below has the
// default it had before this file. A page that embeds the game on a site of its own (its accounts, its server)
// sets `window.BONHOMME_HOST` before the game's modules load, to an object or a promise of one:
//   server   { http, rooms }: where the online server is (backend/net.js serverUrls). `http` is what the read
//            routes hang under (<http>/api/time…), `rooms` what the rooms' WebSockets do (<rooms>/<room name>);
//            each a full URL or a path of this site. Default: backend/index.js (ONLINE_HOST, ?online=).
//   name     the player's name, given by the site: the game shows no name field and asks for none.
//   modes    the ways to play offered (app/online-ui.js PLAY_MODES), e.g. ['online']. Default: all.
//   screens  [{ id, label, render(el) }]: screens of the site's own, each with a button on the home panel.
//            `render` fills an empty element each time the screen opens; Back, the keyboard and the gamepad
//            work as on the game's screens.
//   telemetry(event, data)  told of what the site may want to measure on its players' devices. For now one
//            event, 'quality': the picture's level or resolution changed (app/quality.js), with data
//            { why: 'start' | 'auto' | 'menu' | 'choice', level, auto, scale, bufferW, bufferH }. Its errors are ignored.
let given = null;
try {
  given = await globalThis.BONHOMME_HOST;
} catch (err) {
  console.warn('host: no configuration, the game as it is', err);
}
const g = given && typeof given === 'object' ? given : {};

export const host = {
  server: g.server && typeof g.server.http === 'string' && typeof g.server.rooms === 'string' ? { http: g.server.http, rooms: g.server.rooms } : null,
  name: typeof g.name === 'string' ? g.name : null,
  modes: Array.isArray(g.modes) && g.modes.length ? g.modes.map(String) : null,
  screens: (Array.isArray(g.screens) ? g.screens : []).filter((s) => s && /^[a-z][a-z0-9-]{0,23}$/.test(s.id) && typeof s.render === 'function'),
  telemetry: typeof g.telemetry === 'function' ? g.telemetry : null,
};
