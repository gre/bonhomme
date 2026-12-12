# Bonhomme ☃ by @greweb

A snowman runner: walk your snowman as far as you can through a snowy village before it melts.

**[Play](https://gre.github.io/bonhomme/game/)**

> XMASXP 2026 Edition : A new village every hour (UTC): the same village for everybody during that hour. Scores are local: your best runs of the hour are kept in this browser only (no names, no server), and the echo of your best run of the hour runs beside you.
>
> **One world, in sync, with no server**: the village runs on the clock. Every car, train and fireball is at the same place at the same moment on every screen.

[![Bonhomme](docs/screenshots/key-art.jpg)](https://gre.github.io/bonhomme/game/)

## History

<img src="docs/screenshots/ld31-2014.jpg" alt="Bonhomme in 2014, the Ludum Dare 31 version" width="200" align="right">

In 2014, a month after my father passed away, I made Bonhomme ☃, a little game that has always held a special place in my heart, as a tribute to him. It was made in 48 hours, solo, for [Ludum Dare 31](https://web.archive.org/web/2015/http://ludumdare.com/compo/ludum-dare-31/?action=preview&uid=18803) (theme: _Entire Game on One Screen_). The menu and high scores lived at the start of the road, and every spot where a player melted stayed on the map: a "death trail" players loved. A new map every day, the same for everybody. The original 2D version (Pixi.js, Node.js) is on the [`ludumdare` branch](https://github.com/gre/bonhomme/tree/ludumdare).

In 2026 the game was rebuilt in 3D with three.js, with great help of Claude Code. A first version was published for the [Christmas Experiments 2026](https://github.com/Makio64/xmasxp2026-xps) (XmasXP 2026), and it may keep improving in the future.

## How to play

Go up the map as far as you can before you melt.

| Input        | Controls                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------- |
| Keyboard     | Arrows or WASD: move · Space: jump · C or Shift: roll · V B N: use an item · Esc or P: pause |
| Touch, mouse | Swipe or drag to steer · Jump and Roll buttons at the bottom right                           |
| Gamepad      | Left stick: move · A: jump · B or X: roll · LB, Y, RB: use an item · Start: pause            |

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
npx serve .
```

Then open `/game/` on the address it prints. Opening `game/index.html` from `file://` does not work, because the game uses native ES modules.

## Architecture

```
game/
  index.html
  src/
    sim/        pure deterministic simulation (no DOM, no three.js)
    render3d/   three.js rendering
    app/        boot, loop, screens, run
    backend/    the local backend; an online one could implement the same interface later
    local/      hourly seed, scores and echo in localStorage
    audio/      music, sound effects, wind
    input/      keyboard, touch, gamepad, pockets
    ui/         icons and objects
  styles/  assets/  vendor/three/
```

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
