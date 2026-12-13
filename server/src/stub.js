/*
 * Bonhomme: a snowman runner. https://github.com/gre/bonhomme
 * Copyright (C) 2014-2026 @greweb
 *
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE.
 */

/**
 * The Durable Object of `name`, for an RPC. partyserver's getServerByName first sends a `setName` RPC (to run
 * `onStart`, which Room and Hour do not have; `this.name` comes from `ctx.id.name` anyway): a request for
 * nothing on every call, half of the requests between our objects.
 */
export const stub = (ns, name) => ns.get(ns.idFromName(name));
