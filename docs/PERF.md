# Measuring the renderer

Study tools behind flags of the page's address, to measure the renderer on real devices (by hand, or with
the declarative scenarios of a test lab). Without any of them the game runs as it always does: the flags are
read once (`game/src/render3d/study.js`), the profiler is not even loaded, and the frame loop keeps the same
work (one constant loop bound for `banc`, one comparison per tick for `fige`). They work the same when the
game is hosted on another site (`/bonhomme/?profil=1&qx=shadows:0`): the page's own query string is read.

| Flag              | Effect                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `?profil=1`       | the profiler (`render3d/profiler.js`): every 2.5 s of frames, console lines `[perf]` and, with `&cat=1` (« Study branch only »), `[perf-cat]` (below), and a panel top left (`<pre id="perf">`); `[perf-q]` at each change of level or resolution                                                                                                                                                         |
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

## Study branch only

Measuring tools of the perf study (branch `perf-lab`, never merged as is). All off unless their flag is in the
address; with none of them the game draws exactly as master (`test/render-budget.test.js`, budget unchanged).
The runtime toggles live in `render3d/study-tools.js`, `study-nullgl.js`, `study-flat.js`, registered in
`study-ab.js` (`registerToggle({ name, set(value | false), refresh?() })`: a later toggle registers the same
way and can be alternated at once). `qx=<toggle>:<value>` turns one on for the whole page;
`qx=ab:<toggle>` alternates it inside the page.

| Flag                                | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `&cat=1`                            | with `profil=1`: the category walk and its `[perf-cat]` lines. Without it there is no walk at all (it costs 14–47 ms once a window on the tablet) and no `[perf-cat]` line                                                                                                                                                                                                                                                                                                                                                                                                             |
| `qx=ab:<toggle>`                    | with `profil=1`: the toggle is flipped at each profiler window: off (`"v":"0"`), on (`"v":"1"`), off… The key itself need not be given (`qx=ab:finish`). With the toggle's own values, `\|` between them, a cycle: `qx=ab:cut,cut:nodraw\|nowalk\|nomw` gives `"0"`, `"nodraw"`, `"nowalk"`, `"nomw"`, `"0"`… After each flip the profiler leaves 15 frames out, then measures a full window (2.5 s) of that state: `n` is the frames it holds. A `[perf-ab] {"ab","states","kind"}` line at the first flip. A name no toggle has is a field of the quality preset (below)             |
| `qx=ab:null`                        | the toggle that does nothing: the A/A noise floor of the method                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `qx=ab:cat`                         | the category walk on and off (what the profiler's walk costs: it runs inside the measured window)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `qx=cut:<state>`                    | `nodraw`: the camera on a layer no object is on, the lights kept in: three updates the matrices, walks the graph, sets the lights up, draws nothing (trails and post passes still draw). `nowalk`: `scene.visible = false`: matrices updated, no walk, no light. `nomw`: `scene.matrixWorldAutoUpdate = false`, everything drawn without the matrix update (only right on a frozen frame, `fige`). `fixed`: `nowalk` + `nomw`, a render call with nothing in it. Each is put back exactly                                                                                              |
| `qx=nullgl:<set>`                   | WebGL calls replaced by no-ops, put back exactly (never with `glcount`). `draw`: drawArrays, drawElements, drawArraysInstanced, drawElementsInstanced, drawRangeElements. `uniform`: every `uniform*` upload. `buffer`: bufferSubData. `state`: enable, disable, blend*, depth*, stencil*, cullFace, frontFace, colorMask, polygonOffset, lineWidth, sampleCoverage, viewport, scissor, clear*, blitFramebuffer, invalidate(Sub)Framebuffer. `all`: those four plus the binds (useProgram, bindVertexArray, bindBuffer, bindTexture, activeTexture, bindFramebuffer, bindRenderbuffer) |
| `qx=finish`                         | `gl.finish()` right after the frame's render (once a frame, after the N pictures of `banc`), timed apart: `fin` in `[perf]`                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `qx=flat`                           | every mesh of the scene drawn with one shared `MeshBasicMaterial` per kind (mesh / instanced / instanced with instance colours, each opaque or see-through), swapped per object and put back: the same draw calls, 5 programs or so, almost no material uniform. Points, lines and sprites keep theirs. `[perf-flat] {"on","n","lost"}` at each change                                                                                                                                                                                                                                 |
| `qx=hide:<cat>+<cat>`               | the objects of profiler categories out of the frame (`hide:cars`, `hide:particles+balls+splashes`: one state), by their layers mask, put back exactly. Also `tp` (every see-through mesh or sprite), `inst` (every instanced mesh), `points`. `[perf-hide] {"v","n"}` at each change (`n` objects hidden: 0 means no such category in view). Cycle: `qx=ab:hide,hide:cars\|snowman\|tp`                                                                                                                                                                                                |
| `qx=ab:<preset field>,<field>:a\|b` | a field of the quality preset alternated: written on the renderer's preset, then `resize()`. For fields read at each frame or by `resize()` (`pixel`, `trailEvery`…), not those `setQuality` applies (`shadows`, `glints`), and while the level does not change (`q=low`)                                                                                                                                                                                                                                                                                                              |

`[perf]` gains: `v` (the alternated toggle's state over the window; absent without `ab`), `n` (frames of the
window), `gap` (mean frame interval minus the mean JS of the frame callback: what a frame spends outside it),
`tk` (sim ticks stepped per frame), `fin` (with `finish`: mean ms of `gl.finish()` per frame; counted in
`js[3]`, not in `js[1]` nor `js[2]`). A line with `v` has no `mpx`, `tex`, `geo` (room within 300 characters);
any line that would still pass 300 drops fields rather than be cut (`perfLine` in `profiler.js`).

`[perf-caps] {"plat","chrome","cores","mem","gpu","samples","buf","ext":{"md","psc","tq","cbf"},"prec","cal","cal1"}`
once, when the profiler starts: `navigator.platform` (`armv8l`: a 32-bit Chrome), Chrome's major version, cores,
device memory, the unmasked renderer, `MAX_SAMPLES`, the drawing buffer, whether `WEBGL_multi_draw`,
`KHR_parallel_shader_compile`, `EXT_disjoint_timer_query_webgl2`, `EXT_color_buffer_float` exist, the shader
precision three chose, and a fixed JS workload in ms: `cal` = [100 000 `Matrix4.multiplyMatrices`, a
200 000-entry `Map` filled then read], best of 3 rounds, `cal1` the first round. The same in node:
`node test/study/calib.mjs` (Raspberry Pi 4, node 24: `cal` [8.8, 141], `cal1` [19.7, 144]): device / Pi = the factor of a node timing.

What to know before reading a job:

- `ab` needs `profil=1` (the profiler's windows drive it). The first window is always state `"0"`. An
  alternation holds the quality adaptation as `banc` does (the level and the resolution stay).
- `nullgl`: while a set with `useProgram` is nulled (`all`), `sw` reads 0 (the no-op sits above the profiler's
  counter); draw calls and passes are three's own counts and do not move. The binds are only in `all`: alone
  they would send live uniforms and draws to the wrong program. In `all` the calls that define a GL object
  (a new buffer's data, a vertex array's layout, a texture's pixels, a render target) still run, under the
  binds three asked for. When a set ends, three's state cache and the context are reset together, every
  uniform is sent again, and the buffers whose attribute changed meanwhile are sent again whole: that is paid
  in the 15 frames left out. Meant for a frozen frame: in a run, the trails drawn during a nulled window are
  lost (their texture keeps what it had). Once the calls are no-ops the main thread may idle and the CPU clock
  drop: run it with `banc=3` as well.
- `cut`: what only the cut frames would have drawn is not built (shader warm-up samples): start cuts on a
  frozen frame after the load, or read the first cycle with care.
- `flat` and `hide` take in the objects that appear later at each profiler window (every 2.5 s without the
  profiler), not at each frame: exact on a frozen frame, approximate in a run. With shadows (medium, high),
  after `flat` three may keep another variant of its shared depth program for a shadow draw than it would have
  (which variant a shared material gets depends on what was drawn before it): same draws, same picture.
- `hide` uses layers, not `visible` (the game writes `visible` at each frame): three still walks the hidden
  objects, it does not cull, sort or draw them.

Checked in Node, no browser (`test/study/ab-check.mjs`): each case runs the page as given and « dry » (same
modules and warm-up, the toggles' `set` doing nothing), on a fake context that reflects the programs' real
uniforms and attributes and keeps the GL state (`test/study/track-gl.js`), and compares frame by frame.

```
node test/study/ab-check.mjs            # every case, one process at a time (~6 min on the Raspberry Pi 4)
node test/study/ab-check.mjs nullgl     # the cases whose name contains…
node test/study/ab-check.mjs --list
node test/study/calib.mjs               # the JS calibration workload of [perf-caps], in node
```

## Budget

`test/render-budget.test.js` (run by `pnpm test:sim`, so on every PR) holds the renderer to the draw calls it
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
node test/render-budget.test.js --print   # the numbers now, measured/budget, per level
node test/render-budget.test.js --write   # rewrite test/render-budget.json from them (then oxfmt it)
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
  meshes each, pieces built ahead off screen still drawn, and a quality key no level defines (`this.q.low`; listed
  in the test as a known bug until its fix lands).
- Then, measured against that first lot on the Mali (3 interleaved passes each): merging the grizzly, start
  fence, merchant stall, echoes' depth copies, cannons, roads, scoreboard, barriers and fauna removes 10–13 draw
  calls a frame at low (about 30 at medium/high, shadows included) but leaves program switches at ~40 and
  `render()` unchanged within noise (frozen frame 10.9–11.4 vs 11.0–12.6 ms with a culling pass, 10.6–10.9 without
  it). A culling pass that tested every piece built ahead against the frustum each frame cost 0.5–1 ms more than
  it saved, and was dropped. On this device the lever is program switches, then draw calls.
