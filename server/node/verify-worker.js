/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The replay of a run on a thread of its own (node/host.js, option `thread`): a 20 minute run takes about a
// second of a fast machine, several of a small one, and the host's other sockets should not wait for it.
import { parentPort } from 'node:worker_threads';
import { verifyRun } from '../src/verify.js';

parentPort.on('message', ({ id, run, opt }) => {
  let result;
  try {
    result = verifyRun(run, opt);
  } catch (err) {
    result = { ok: false, why: 'length', error: String(err) };
  }
  parentPort.postMessage({ id, result });
});
