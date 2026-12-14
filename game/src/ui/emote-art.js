/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The emotes' pictures (backend/protocol.js EMOTES: hello, wow, sorry, brrr), drawn on a canvas (no emoji font):
// above a snowman (render3d/renderer.js, no plate: outlined as the names) and the buttons of the touch wheel (app/emotes.js).

const INK = '#2a3550';
const SUN = '#ffd34d';
const ICE = '#bfe3ff';

function face(c, s, x, y, r, fill) {
  c.fillStyle = fill;
  c.strokeStyle = INK;
  c.lineWidth = s * 0.035;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
  c.stroke();
}
function dot(c, x, y, r, fill = INK) {
  c.fillStyle = fill;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
}
function line(c, w, ...pts) {
  c.lineWidth = w;
  c.beginPath();
  c.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
  c.stroke();
}

/** Emote `e` drawn in the square (0, 0, s, s). */
export function drawEmote(c, e, s) {
  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.strokeStyle = INK;
  const u = s / 100; // a 100 × 100 drawing
  if (e === 0) {
    // hello: a smile, and a red mitten waving
    face(c, s, 42 * u, 56 * u, 32 * u, SUN);
    dot(c, 31 * u, 49 * u, 4 * u);
    dot(c, 53 * u, 49 * u, 4 * u);
    c.beginPath();
    c.arc(42 * u, 58 * u, 16 * u, 0.2 * Math.PI, 0.8 * Math.PI);
    c.lineWidth = 4.5 * u;
    c.stroke();
    c.save();
    c.translate(80 * u, 28 * u);
    c.rotate(0.35);
    c.fillStyle = '#e8433a';
    c.lineWidth = 3.5 * u;
    c.beginPath();
    c.roundRect(-10 * u, -14 * u, 20 * u, 28 * u, 10 * u);
    c.fill();
    c.stroke();
    c.beginPath();
    c.ellipse(-12 * u, 2 * u, 5 * u, 8 * u, -0.5, 0, Math.PI * 2); // the thumb
    c.fill();
    c.stroke();
    c.fillStyle = '#fff';
    c.fillRect(-10 * u, 10 * u, 20 * u, 6 * u); // the cuff
    c.strokeRect(-10 * u, 10 * u, 20 * u, 6 * u);
    c.restore();
    c.lineWidth = 3 * u;
    c.beginPath();
    c.arc(80 * u, 28 * u, 22 * u, -0.95 * Math.PI, -0.7 * Math.PI);
    c.stroke();
    c.beginPath();
    c.arc(80 * u, 28 * u, 22 * u, -0.3 * Math.PI, -0.05 * Math.PI);
    c.stroke();
  } else if (e === 1) {
    // wow: big eyes, raised brows, a round mouth
    face(c, s, 50 * u, 54 * u, 36 * u, SUN);
    for (const x of [36, 64]) {
      dot(c, x * u, 46 * u, 9 * u, '#fff');
      c.lineWidth = 3 * u;
      c.beginPath();
      c.arc(x * u, 46 * u, 9 * u, 0, Math.PI * 2);
      c.stroke();
      dot(c, x * u, 47 * u, 4.5 * u);
      c.beginPath();
      c.arc(x * u, 40 * u, 13 * u, 1.2 * Math.PI, 1.8 * Math.PI);
      c.lineWidth = 4 * u;
      c.stroke();
    }
    c.fillStyle = INK;
    c.beginPath();
    c.ellipse(50 * u, 72 * u, 7 * u, 9 * u, 0, 0, Math.PI * 2);
    c.fill();
  } else if (e === 2) {
    // sorry: worried brows, eyes shut, pink cheeks, a small wobbly mouth
    face(c, s, 50 * u, 54 * u, 36 * u, SUN);
    for (const x of [35, 65]) dot(c, x * u, 62 * u, 7 * u, 'rgba(240,110,120,0.55)');
    line(c, 4 * u, 26 * u, 40 * u, 42 * u, 34 * u);
    line(c, 4 * u, 74 * u, 40 * u, 58 * u, 34 * u);
    for (const x of [36, 64]) {
      c.beginPath();
      c.arc(x * u, 46 * u, 6 * u, 0.15 * Math.PI, 0.85 * Math.PI);
      c.lineWidth = 4 * u;
      c.stroke();
    }
    line(c, 4 * u, 40 * u, 74 * u, 45 * u, 70 * u, 50 * u, 74 * u, 55 * u, 70 * u, 60 * u, 74 * u);
    // a drop of sweat
    c.fillStyle = '#6cc0ff';
    c.lineWidth = 3 * u;
    c.beginPath();
    c.moveTo(82 * u, 18 * u);
    c.quadraticCurveTo(92 * u, 34 * u, 82 * u, 36 * u);
    c.quadraticCurveTo(72 * u, 34 * u, 82 * u, 18 * u);
    c.fill();
    c.stroke();
  } else {
    // brrr: a cold blue face, eyes squeezed, teeth chattering, shaking
    face(c, s, 50 * u, 54 * u, 34 * u, ICE);
    line(c, 4 * u, 30 * u, 40 * u, 40 * u, 46 * u, 30 * u, 52 * u);
    line(c, 4 * u, 70 * u, 40 * u, 60 * u, 46 * u, 70 * u, 52 * u);
    c.fillStyle = '#fff';
    c.lineWidth = 3.5 * u;
    c.beginPath();
    c.roundRect(32 * u, 62 * u, 36 * u, 14 * u, 4 * u);
    c.fill();
    c.stroke();
    for (const x of [41, 50, 59]) line(c, 2.5 * u, x * u, 62 * u, x * u, 76 * u);
    line(c, 2.5 * u, 32 * u, 69 * u, 68 * u, 69 * u);
    for (const sx of [-1, 1]) {
      const x = 50 + sx * 44;
      line(c, 3.5 * u, x * u, 40 * u, (x - sx * 4) * u, 46 * u, x * u, 52 * u, (x - sx * 4) * u, 58 * u, x * u, 64 * u);
    }
  }
  c.restore();
}

/** A canvas: emote `e` alone, no plate, readable on the snow as the players' names are (a soft dark
 *  outline and a shadow under it). */
export function emoteSprite(e, size = 128) {
  // the art with a margin all around: hello's wave goes a little past its box, the outline and the shadow
  // need room too
  const k = Math.round(size * 0.72);
  const o = (size - k) / 2;
  const canvas = () => Object.assign(document.createElement('canvas'), { width: size, height: size });
  const art = canvas();
  const ac = art.getContext('2d');
  ac.translate(o, o - size * 0.01); // a little high: room for the shadow below
  drawEmote(ac, e, k);
  // the outline: its silhouette, opaque, around it (8 copies), then drawn once, light, with one soft shadow
  const ring = canvas();
  const rc = ring.getContext('2d');
  const w = size * 0.015;
  for (let a = 0; a < 8; a++) rc.drawImage(art, Math.cos((a * Math.PI) / 4) * w, Math.sin((a * Math.PI) / 4) * w);
  rc.globalCompositeOperation = 'source-in';
  rc.fillStyle = 'rgb(20,32,56)';
  rc.fillRect(0, 0, size, size);
  const cv = canvas();
  const c = cv.getContext('2d');
  c.globalAlpha = 0.4;
  c.shadowColor = 'rgba(10,20,40,0.55)';
  c.shadowBlur = size * 0.05;
  c.shadowOffsetY = size * 0.015;
  c.drawImage(ring, 0, 0);
  c.globalAlpha = 1;
  c.shadowColor = 'transparent';
  c.drawImage(art, 0, 0);
  return cv;
}
