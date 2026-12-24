/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The online server as a plain Node (or Bun) process, for this machine and the tests (the Worker's routes, the same
// paths): node server/node/serve.js [--port 8787] [--dir <folder>] [--thread] [--ghosts <n>]
// Then the game on http://localhost:4173/game/?online=localhost:8787. Needs Node 22.5 (node:sqlite) and the
// `ws` package.
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { createHost } from './host.js';
import { nodeSqlite } from './sqlite.js';
import { allowedOrigin } from '../src/core/api.js';
import { parseRoom, MAX_MESSAGE } from '../../game/src/backend/protocol.js';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const port = Number(arg('port', 8787));
const dir = arg('dir', path.join(os.tmpdir(), `bonhomme-node-${port}`));
const host = createHost({
  open: await nodeSqlite(),
  dir,
  allowedOrigin,
  thread: process.argv.includes('--thread'),
  ghosts: Number(arg('ghosts', 1)),
  env: { BANNED: process.env.BANNED || '', TEST: process.env.TEST || '0', BENCH: process.env.BENCH || '0' },
});

const server = http.createServer(async (req, res) => {
  try {
    const r = await host.api(req.method, new URL(req.url, 'http://localhost'), req.headers.origin || null);
    res.writeHead(r.status, r.headers).end(r.body);
  } catch (err) {
    console.error(err);
    res.writeHead(500).end();
  }
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * MAX_MESSAGE });
server.on('upgrade', (req, socket, head) => {
  const refuse = (status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return refuse('400 Bad Request'); // (a path that is no URL, "//": not an error of ours)
  }
  const m = /^\/parties\/room\/([^/]+)$/.exec(url.pathname);
  if (!m || !parseRoom(m[1])) return refuse('404 Not Found');
  if (!allowedOrigin(req.headers.origin)) return refuse('403 Forbidden');
  wss.handleUpgrade(req, socket, head, (ws) => host.connect(ws, m[1], url.searchParams));
});
server.listen(port, () => console.log(`bonhomme (node) on http://localhost:${port}, data in ${dir}`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => host.close().then(() => process.exit(0)));
