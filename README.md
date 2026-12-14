# Bonhomme ☃ by @greweb

A snowman runner: walk your snowman as far as you can through a snowy village before it melts.

**[Play](https://gre.github.io/bonhomme/game/)**

> XMASXP 2026 Edition : A new village every day, or every hour (Daily / Hourly, UTC): the same village for everybody, each with its own scores. Play Offline (your runs stay in this browser), Online (the ranking with everyone, the other players of your village) or in a Private room with friends. The echo of your best run runs beside you, and online the golden ghost of the best run of the village.
>
> **One world, in sync, with no server**: the village runs on the clock. Every car, train and fireball is at the same place at the same moment on every screen.

[![Bonhomme](docs/screenshots/key-art.jpg)](https://gre.github.io/bonhomme/game/)

## History

<img src="docs/screenshots/ld31-2014.jpg" alt="Bonhomme in 2014, the Ludum Dare 31 version" width="200" align="right">

In 2014, a month after my father passed away, I made Bonhomme ☃, a little game that has always held a special place in my heart, as a tribute to him. It was made in 48 hours, solo, for [Ludum Dare 31](https://web.archive.org/web/2015/http://ludumdare.com/compo/ludum-dare-31/?action=preview&uid=18803) (theme: _Entire Game on One Screen_). The menu and high scores lived at the start of the road, and every spot where a player melted stayed on the map: a "death trail" players loved. A new map every day, the same for everybody. The original 2D version (Pixi.js, Node.js) is on the [`ludumdare` branch](https://github.com/gre/bonhomme/tree/ludumdare).

In 2026 the game was rebuilt in 3D with three.js, with great help of Claude Code. A first version was published for the [Christmas Experiments 2026](https://github.com/Makio64/xmasxp2026-xps) (XmasXP 2026), and it may keep improving in the future.

## How to play

Go up the map as far as you can before you melt.

| Input        | Controls                                                                                                              |
| ------------ | --------------------------------------------------------------------------------------------------------------------- |
| Keyboard     | Arrows or WASD: move · Space: jump · C or Shift: roll · V B N: use an item · 1 2 3 4: emotes · Esc or P: pause        |
| Touch, mouse | Swipe or drag to steer · Jump and Roll at the bottom right (or left: Customize) · on touch, the smiley button: emotes |
| Gamepad      | Left stick: move · A: jump · B or X: roll · LB, Y, RB: use an item · right stick: emotes · Start: pause               |

Online, the emotes (hello, wow, sorry, brrr) pop above your snowman for the other players of your room.

Rules:

- Snowballs make your snowman grow. The bigger he is, the easier he gets hit.
- Fire, sun and lava melt him.
- Cars squash him.
- The merchant sells items for golden snowflakes. Items go in your pockets and are used with V B N.
- Each village hides 3 golden carrots.

![In the game: lava, crossroads, a UFO, the start line and its crowd, a sled run](docs/screenshots/bonhomme.jpg)

## Run locally

No build step. From the repository root:

```sh
bunx serve .
```

Then open `/game/` on the address it prints. Opening `game/index.html` from `file://` does not work, because the game uses native ES modules.

### Online, locally

The online part (rooms, the ranking of the day or the hour, runs verified by the server) is a Cloudflare Worker in `server/`. It runs on your machine with `wrangler dev`, with no Cloudflare account. The tools come from [mise](https://mise.jdx.dev):

```sh
mise trust && mise run setup   # Bun and Node (mise.toml), the packages, the browsers of the tests
bun run dev:server             # the Worker on http://localhost:8787
bun run dev:game               # the game on http://localhost:4173
```

Then open `http://localhost:4173/game/index.html?online=localhost:8787`. Two browsers (or a private window) are two players. `&room=CODE` joins a private room, `&period=hourly` (or `daily`) opens that period, and `?offline` plays without the server. Without the `online` parameter, the game uses the host set in `game/src/backend/index.js`. If the server can't be reached, the game plays locally.

### Hosting the game

The server also runs outside Cloudflare, in Node or Bun, with the same rooms and the same replay (`server/src/core`), one SQLite file per day or hour:

```sh
bun run dev:server:node   # http://localhost:8787, like the Worker (node server/node/serve.js --port … --dir … --thread --ghosts 8)
bun run dev:server:bun    # the same, run by Bun
```

A site can also run it inside its own process: `createHost()` of `server/node/host.js` answers the read routes (`api()`) and takes the sockets the site accepted (`connect()`); the site may name the player itself, and is told of each verified run (`onRun`). `ghosts` keeps the trace of the best run of each of the first players, and the game shows them all.

A page that hosts the game sets `window.BONHOMME_HOST` (an object, or a promise of one) before the game's modules load, see `game/src/app/host.js`: where its server is, the player's name, which ways to play it offers, and screens of its own, reached from the home screen, and a `telemetry` hook (told of the picture's quality changes). Without it, the game is the public one.

### Measuring the renderer

`?profil=1` prints draw calls, programs and frame times every 2.5 s (console and a small panel); `?banc=N`, `?qx=`, `?fige=` and `?q=` are for A/B measures on real devices. See [docs/PERF.md](docs/PERF.md).

### Tests

```sh
bun run test:sim        # the simulation: old rules still replay as recorded (test:sim:node: the same tests in Node)
bun run test:parity     # Bun and Node play the same runs, hash for hash
bun run test:server     # the Worker's Durable Objects, in workerd (Vitest)
bun run test:protocol   # scripted players against a local wrangler dev (test:protocol:node, test:protocol:bun: against server/node)
bun run test:e2e        # the browsers: same simulation in Chromium, Firefox, WebKit; the online game
bun run test:fuzz       # random villages: same hashes in Bun, Node and the browsers, replayed by the server to the same score (nightly)
bun run bench           # what replaying a run costs the server
```

`mise run setup` fetched the browsers (alone: `bunx playwright install`).

### Releases

master is deployed to staging; production is a release (a version, a changelog, the Worker then the page). Each PR adds a changeset (`bunx changeset`). See [docs/RELEASING.md](docs/RELEASING.md).

## Architecture

```
game/
  index.html
  src/
    sim/        pure deterministic simulation (no DOM, no three.js)
    render3d/   three.js rendering
    app/        boot, loop, screens, run
    backend/    local.js (this device), online.js (the server's), net.js, protocol.js (shared with server/)
    local/      periods (daily, hourly) and their seeds, scores and echo in localStorage
    audio/      music, sound effects, wind
    input/      keyboard, touch, gamepad, pockets
    ui/         icons and objects
    i18n/       the texts: en.js (in every page), one file per other language, fetched only by its players
  styles/  assets/  vendor/three/
server/          Room (a relay, one per room) and Hour (one per day or hour, SQLite: tickets, replay, ranking,
                 carrots, echo) in src/core, with no word of where they run; src/ wraps them as the Worker's
                 Durable Objects (partyserver), node/ runs them in Node or Bun. Runs are replayed with game/src/sim,
                 imported as it is
test/            simulation, protocol and browser tests
```

Adding a language: `game/src/i18n/xx.js` (the keys of `en.js`, translated), then `'xx'` in the two lists named at the top of `game/src/i18n/i18n.js`.

Layers: `sim/` ← `render3d/` ← `app/`. The renderer reads the simulation and never writes it; `app/` wires everything. `backend/`, `local/`, `audio/`, `input/` and `ui/` are leaves.

The game is derived from a larger online version that keeps evolving; its fixes and improvements are brought here over time.

## Credits

| Asset                     | Author                                                 | License          |
| ------------------------- | ------------------------------------------------------ | ---------------- |
| Code, textures, icons     | [@greweb](https://greweb.me)                           | GPL-3.0-or-later |
| three.js r187 and addons  | three.js authors                                       | MIT              |
| Luckiest Guy font         | Astigmatic                                             | Apache 2.0       |
| "Snow City Theme" (music) | Tarush Singhal, [OpenGameArt](https://opengameart.org) | CC0              |
| "Icy Heights" (music)     | Écrivain, [OpenGameArt](https://opengameart.org)       | CC0              |
| Sound effects, wind       | synthesised with WebAudio                              | part of the code |

## License

GPL-3.0-or-later, see [LICENSE](LICENSE). Third-party assets keep their own licenses (see Credits).
