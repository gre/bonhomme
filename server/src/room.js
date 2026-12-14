/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// The Room as a Durable Object (partyserver, hibernating between messages): core/room.js on this object's
// WebSockets. Each connection's state is kept through hibernation.
import { Server } from 'partyserver';
import { stub } from './stub.js';
import { RoomCore } from './core/room.js';

export class Room extends Server {
  static options = { hibernate: true };

  #core = ((self) =>
    new RoomCore({
      get name() {
        return self.name;
      },
      connections: () => this.getConnections(),
      broadcast: (text, except) => this.broadcast(text, except),
      hour: (key) => stub(this.env.Hour, key),
      env: this.env,
    }))(this);

  onConnect(conn, ctx) {
    return this.#core.onConnect(conn, ctx.request.url);
  }
  onMessage(conn, raw) {
    return this.#core.onMessage(conn, raw);
  }
  onClose(conn) {
    return this.#core.onClose(conn);
  }
  onError(conn) {
    return this.#core.onError(conn);
  }
  /** Hour: its players now. */
  headcount() {
    return this.#core.headcount();
  }
  /** Hour: the ranking of the hour changed. */
  bump(rev) {
    return this.#core.bump(rev);
  }
}
