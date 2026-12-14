/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

// SQLite for the Node host, as the core wants it (core/hour.js HourHost.sql): the rows of a statement, blobs as
// ArrayBuffers both ways. Two drivers, the same shape: open(file) → { sql(q, ...args), close() }.

const toBlob = (a) => (a instanceof ArrayBuffer ? new Uint8Array(a) : a);
function fromBlobs(rows) {
  for (const row of rows)
    for (const k in row) {
      const v = row[k];
      if (v instanceof Uint8Array) row[k] = v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
    }
  return rows;
}
/** Several statements in one string (a schema): no rows, no arguments. */
const isScript = (q, args) => !args.length && /;\s*\S/.test(q);

/** Node's own driver (node:sqlite, Node 22.5 and later). */
export async function nodeSqlite() {
  const { DatabaseSync } = await import('node:sqlite');
  return (file) => {
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL');
    return {
      sql(q, ...args) {
        if (isScript(q, args)) return (db.exec(q), []);
        return fromBlobs(db.prepare(q).all(...args.map(toBlob)));
      },
      close: () => db.close(),
    };
  };
}

/** better-sqlite3, given by the caller (`betterSqlite(Database)`): this package does not depend on it. */
export function betterSqlite(Database) {
  return (file) => {
    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    return {
      sql(q, ...args) {
        if (isScript(q, args)) return (db.exec(q), []);
        const st = db.prepare(q);
        const a = args.map((v) => (v instanceof ArrayBuffer ? Buffer.from(v) : v));
        if (!st.reader) return (st.run(...a), []);
        return fromBlobs(st.all(...a));
      },
      close: () => db.close(),
    };
  };
}
