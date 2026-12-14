/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The Hour as a Durable Object (partyserver): core/hour.js on this object's SQLite and alarm. Rooms and the
// Worker call it by RPC.
import { Server } from 'partyserver';
import { stub } from './stub.js';
import { HourCore } from './core/hour.js';

export class Hour extends Server {
  #core = ((self) =>
    new HourCore({
      // from ctx.id.name; read when asked, as before (an alarm of an object made by an older runtime has no name)
      get key() {
        return self.name;
      },
      sql: (q, ...args) => this.ctx.storage.sql.exec(q, ...args).toArray(),
      setAlarm: (ms) => this.ctx.storage.setAlarm(ms),
      deleteAll: () => this.ctx.storage.deleteAll(),
      room: (name) => stub(this.env.Room, name),
      env: this.env,
    }))(this);

  onAlarm() {
    return this.#core.onAlarm();
  }
  setSkew(ms) {
    return this.#core.setSkew(ms);
  }
  info() {
    return this.#core.info();
  }
  join(code) {
    return this.#core.join(code);
  }
  setCount(room, n, shard) {
    return this.#core.setCount(room, n, shard);
  }
  ticket(player, runId, startTick, at) {
    return this.#core.ticket(player, runId, startTick, at);
  }
  end(player, name, runId, run, fromRoom, at) {
    return this.#core.end(player, name, runId, run, fromRoom, at);
  }
  rename(player, name, fromRoom) {
    return this.#core.rename(player, name, fromRoom);
  }
  snapshot() {
    return this.#core.snapshot();
  }
  echo() {
    return this.#core.echo();
  }
  mismatches() {
    return this.#core.mismatches();
  }
  bench(f) {
    return this.#core.bench(f);
  }
}
