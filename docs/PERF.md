# Measuring the renderer

Study tools behind flags of the page's address, to measure the renderer on real devices (by hand, or with
the declarative scenarios of a test lab). Without any of them the game runs as it always does: the flags are
read once (`game/src/render3d/study.js`), the profiler is not even loaded, and the frame loop keeps the same
work (one constant loop bound for `banc`, one comparison per tick for `fige`). They work the same when the
game is hosted on another site (`/bonhomme/?profil=1&qx=shadows:0`): the page's own query string is read.

| Flag              | Effect                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `?profil=1`       | the profiler (`render3d/profiler.js`): every 2.5 s of frames, console lines `[perf]` and `[perf-cat]` (below), and a panel top left (`<pre id="perf">`); `[perf-q]` at each change of level or resolution                                                                                                                                                                                                 |
| `&glcount=1`      | with `profil=1`: every WebGL call counted by name, `[perf-gl] {"n": calls per frame, "<call>": per frame, …}` (biggest first)                                                                                                                                                                                                                                                                             |
| `?banc=N`         | the scene, its whole pipeline (shadows, composer, post), drawn N times per frame (1 to 16), the last one shown: a GPU held back by the screen's refresh rate shows the cost of a change in the frame time (frame time / N ≈ GPU per picture). Any `banc`, even `banc=1`, holds the quality adaptation: the level and the resolution measured stay                                                         |
| `?qx=key:value,…` | fields of the quality preset (`Q` in `render3d/renderer.js`) replaced, on every level, at each quality change: numbers, `true`/`false`, else a string; `key:` is `''`, a bare `key` is `true`; unknown keys are kept (for A/B toggles to come). E.g. `qx=shadows:0`, `qx=pixel:1,glints:0`, `qx=light:`, `qx=msaa:8`, `qx=contrast:0`                                                                     |
| `?fige=N`         | the run stops stepping after its tick N (60 ticks a second from the start of the run): the snowman, the world and the world clock stand still, the rendering goes on (the camera, the particles and the device's own animations too). Client only: the flag is never sent, and a frozen run left for the menu is neither kept nor sent (its start and its moves up to tick N are, online, as for any run) |
| `?q=<level>`      | `auto`, `low`, `medium`, `high` or `ultra`: this page starts there as if picked by hand (the resolution may still adapt, unless `banc`); the device's saved choice and memory are left as they were                                                                                                                                                                                                       |

## The lines

Means per frame over the window (2.5 s, the window of `adapt.js`), one JSON object a line, never over 300
characters (what a test lab may keep of a console line; a long `[perf-cat]` goes on over more lines with
the same `pass`).

`[perf] {"t":16.2,"m":"run","tick":882,"q":"medium","auto":1,"px":1.5,"scale":1,"buf":"1620x2340","mpx":3.79,"fps":59.8,"ft":[16.7,17.4,33.3],"js":[1.2,2.4,3.1,7.2],"calls":182,"ktri":244.5,"pass":[137,40,2,4],"progs":72,"sw":65,"tex":56,"geo":203}`

| Field                       | Meaning                                                                                                                                                                                                                                                                                       |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `t`                         | seconds since the page loaded, at the end of the window                                                                                                                                                                                                                                       |
| `m`                         | what was drawn last: `menu`, `run`, or a painted moment (`pause`, `fin`, `menu` painting)                                                                                                                                                                                                     |
| `tick`                      | the run's tick (frozen with `fige`)                                                                                                                                                                                                                                                           |
| `q`, `auto`                 | level, and 1 in auto / 0 picked by hand                                                                                                                                                                                                                                                       |
| `px`, `scale`, `buf`, `mpx` | pixel ratio drawn, the adaptive resolution scale, the drawing buffer and its megapixels                                                                                                                                                                                                       |
| `banc`                      | only with `banc` > 1: every count below includes the N pictures                                                                                                                                                                                                                               |
| `fps`, `ft`                 | frames drawn a second; frame interval p50 / p95 / max (ms; the menus are capped at 30 or 10 fps on purpose)                                                                                                                                                                                   |
| `js`                        | JS ms: before the draw (simulation steps, sounds, camera, loot and pockets), the draw without the render call (scene update, trails, build jobs), the render call alone (three's whole pipeline, × banc), the whole frame callback (so also what comes after the draw: the HUD, the joystick) |
| `calls`, `ktri`             | `renderer.info` for the whole frame: draw calls, thousands of triangles                                                                                                                                                                                                                       |
| `pass`                      | draw calls of the main pass, the shadow pass, the trails (their own targets) and the rest (post-processing, looks)                                                                                                                                                                            |
| `progs`, `sw`, `tex`, `geo` | shader programs compiled so far, program switches per frame (`useProgram` calls), textures and geometries alive                                                                                                                                                                               |

`[perf-cat] {"pass":"main","tag":3.4,"fauna":24,"roads":19,"cars":17.9,…}` then `{"pass":"shadow",…}`: draw
calls per frame of each part of the scene, biggest first. `tag` (first main line only, not a category): ms
spent over the window walking the renderer to find the categories (between frames when the device has idle
time, else inside a frame: a large `tag` can show in `ft`). Categories (the renderer's field that holds the object):
`ground`, `zones` (map pieces), `crossroads`, `decor` (merged decor of each chunk: houses, props, rocks,
garlands), `signs` (decor signs), `placards` (the crowd's), `roads`, `cars` (traffic and fleets), `pines`,
`wildfire` (burning trees, fire halos), `crowd`, `fauna`, `flocks`, `reactives`, `snowman` (ours), `echoes`
(ghosts of best runs), `players` (other live players), `sleds`, `falls` (fall markers), `lines` (distance
lines), `particles`, `splashes`, `balls` (snowballs, fireballs and their blobs), `cannons`, `barriers`,
`hazards`, `ufo`, `grizzly`, `merchant` (stall, stone shells, wrecks), `fence` (start fence), `fences` (edge
posts and ropes), `board` (scoreboard, flags), `milestones`, `gold` (golden flakes), `items` (pickups),
`mounds`, `fog`, `texts`, `deaths`, `debris`, `warmup` (shader warm-up at load). A field not listed shows
under its own name; `other`: what no field holds (the start line), or something built in the last ~250 ms.
The rocks are merged into the decor's meshes: they count in `decor`.

A private room's link (the address and the link copied to share) drops these flags: a friend who opens it
plays as usual.

## In a test lab

A lab that drives the page with declarative steps (load, click `#btn-play`, hold a gamepad stick, wait,
screenshot) only needs the address: e.g. `/bonhomme/?profil=1&q=high&qx=shadows:0` on the site that hosts the
game, or `/game/?profil=1&fige=600` here. Read the `[perf…]` lines from the console it records.

A/B rules: two passes at least per variant, the reference again at the end; GPU costs from `banc` runs on a
real GPU, never from a software renderer.

## Budget

`test/render-budget.test.js` (run by `bun run test:sim`, so on every PR) holds the renderer to the draw calls it
makes today. It runs the real renderer (`render3d/renderer.js`, three.js and all) in Node, on a fake WebGL 2
context that draws nothing and counts everything (`test/lib/fake-webgl.js`, `fake-dom.js`, `render-bench.js`):
Math.random seeded, the clocks fake, the runs replayed from the recorded inputs of the determinism and coverage
bots. Counts only, never times: the same code gives the same numbers on every run. Each level (low, medium,
high) runs in its own process, side by side (~30 s on the Raspberry Pi 4, less on CI), over four situations:

| Situation  | What is drawn                                                                              |
| ---------- | ------------------------------------------------------------------------------------------ |
| `menu`     | the menu: the camera still at the start line, the world going on                           |
| `start`    | a run's first ticks (30 to 150): start line, start fence, crowd, board, first map pieces   |
| `grizzly`  | a village, the forest and its grizzly (run `jour:2026121303`, ticks 2240 to 2380)          |
| `merchant` | the merchant's stall and the lava field's edge (run `jour:2026121215`, ticks 1840 to 1960) |

2 sim ticks a frame (30 fps: the slow devices), a window of 600×900 at pixel ratio 1, fall markers of 60
players on the way. It checks, per level:

- each category of the scene (the profiler's, `[perf-cat]` above), main pass and shadow pass: the most draw
  calls it made in one frame, in any situation, at or under its budget. A category not in the budget fails;
- per situation, the median GL draw calls and program switches (`useProgram`) per frame;
- three never looks a program up again for a material it already drew (a material on both a `Mesh` and an
  `InstancedMesh`, or one whose `needsUpdate` is set every frame): 0 over the measured frames;
- no draw of an empty mesh (instance count 0, empty draw range), no GL draw call of nothing;
- and every quality key the renderer reads is defined by a level of `Q` (study toggles that only `qx` sets
  are listed in the test, with known bugs and their fixes).

The budget is `test/render-budget.json`: `[measured, budget]` pairs, budget = measured + 10 % (at least 1).

A failure says what grew, where, and by how much, then what to do:

```
low main: "fence" makes 32 draw calls in a frame (situation menu): +29 over the 3 measured before, budget 4
```

Merge per material inside each rigid part (`mergePivot`), instance repeats, never one material on a `Mesh`
and an `InstancedMesh` (`withTwin`), hide what is empty, keep what is off screen out of the passes, cast
shadows only where they show (AGENTS.md « Performance »). If the cost is worth it, raise the budget in the
same PR and say why in its body:

```
bun test/render-budget.test.js --print   # the numbers now, measured/budget, per level
bun test/render-budget.test.js --write   # rewrite test/render-budget.json from them (then oxfmt it)
```

`--write` lowers the budget too: after a change that saves draw calls, write it, so the saving is kept. A
situation or a run can be added in `test/lib/render-bench.js` (`SITUATIONS`), then `--write`.

### Measured on devices (Dec 16, 2026)

The test counts; the cost of a count comes from real devices (lab runner, `?profil=1`, 2 passes):

- Mali-T830 tablet (Android 10, Chrome 138), the slowest of the family, the reference: at low it draws only
  0.1 Mpx, yet before the first lot below it spent ~14 ms a frame in `render()` for ~95 draw calls, ~150 µs of
  JS per draw call. CPU-bound: every draw call and every program switch counts.
- Adreno 619 phone: medium / high at ~14 fps (more pixels, the composer, shadows).
- The first lot of this work (material twins so that three stops re-selecting programs, empty instanced
  meshes hidden, partial buffer uploads, less garbage) took `render()` on the Mali from 14.2–15.2 ms to
  10.4–11.3 ms on a frozen frame (`fige`, +20 % fps), and from 16.8 to 12 ms in a run (median frame 34 → 22 ms).
- What had grown since the previous perf pass (each of them would fail this test now): features built one mesh
  per part (grizzly 41 draw calls, start fence 32, merchant stall 43, cannons 16 each, scoreboard 12, elves 27),
  materials shared between a `Mesh` and an `InstancedMesh` (a program re-selected every frame), roads in 3 to 5
  meshes each, pieces built ahead off screen still drawn, and a quality key no level defines (`this.q.low`, now
  removed: the longer lead it meant for the fall markers at low showed no gain on the Mali).
- Then, measured against that first lot on the Mali (3 interleaved passes each): merging the grizzly, start
  fence, merchant stall, echoes' depth copies, cannons, roads, scoreboard, barriers and fauna removes 10–13 draw
  calls a frame at low (about 30 at medium/high, shadows included) but leaves program switches at ~40 and
  `render()` unchanged within noise (frozen frame 10.9–11.4 vs 11.0–12.6 ms with a culling pass, 10.6–10.9 without
  it). A culling pass that tested every piece built ahead against the frustum each frame cost 0.5–1 ms more than
  it saved, and was dropped. On this device the lever is program switches, then draw calls.
