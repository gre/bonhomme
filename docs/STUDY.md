# The study flags of branch `perf-lab`

Study code, never merged as is. Everything is driven by the page's address and answers with console lines.
With no study flag the game behaves and draws exactly as master (`node --test test/render-budget.test.js`,
`test/render-budget.json` unchanged). Details of the measuring tools: [PERF.md](PERF.md), « Study branch only »
and « The replay and the run-side tools ».

- **runtime**: a toggle of `study-ab.js`. `qx=<name>:<value>` turns it on for the whole page,
  `qx=ab:<name>` (with `?profil=1`) flips it at each profiler window. Off puts back exactly what on changed.
- **page**: fixed when the page loads. Compare two pages: the key against the same address without it.
- In a lab path write `|` as `%7C`. A `+` reads as a space in an address: both are accepted.
- `qx` keys that no toggle has are fields of the quality preset (`pixel`, `flakes`, `fogFarK`…).
- Every toggle is off unless its key is in the address. Several keys: `qx=a:1,b:2`; one alternated on top of
  others that stay on: `qx=progSort:1,ab:tpBands`.
- Always give `q=low` (or the level wanted) once: the level is then fixed as if picked by hand.

## Address keys

| Flag | Kind | What it does | What it prints |
|---|---|---|---|
| `?profil=1` | page | The profiler: 2.5 s windows. | `[perf]` per window, `[perf-caps]` once, `[perf-q]` at quality changes |
| `&cat=1` | page | With `profil`: the category walk (one slow frame per window). | `[perf-cat]` main and shadow |
| `&glcount=1` | page | With `profil`: every WebGL call counted by name. Costs about 0.4 ms a frame: never in a timing job, never with `nullgl`. | `[perf-gl]` |
| `?banc=N` | page | The scene drawn N times per frame (1..16). Holds the quality adaptation. | `banc` in `[perf]` |
| `?fige=N` | page | The run stops stepping at its tick N; the rendering goes on. | `tk` 0 |
| `?q=<level>` | page | Start level as if picked by hand: `low`, `medium`, `high`, `ultra`, `auto`. Only the first `q` counts. | `q` in `[perf]` |
| `?rejoue=A\|B` | page | The page plays a recorded bench run by itself, again and again, keeping nothing. `A:<from>-<to>` loops over those ticks; with `fige=N` it starts 120 ticks before N then freezes: the same picture in every job. | `[perf-rejoue]` at each start and end |
| `?qx=k:v,k:v` | — | The study keys below, and fields of the quality preset on every level. | |

## Alternation (`qx=`)

| Key | What it does | What it prints |
|---|---|---|
| `ab:<name>` | Flips toggle `<name>` at each profiler window: off, on, off… The 15 frames after a flip are left out. Holds the quality adaptation. | `"v"` in `[perf]`; `[perf-ab] {ab, states, kind, lead}` once |
| `ab:<name>,<name>:a%7Cb%7Cc` | A cycle: `"0"`, then each value, then `"0"` again. | `"v":"a"`… |
| `abLead:<n>` | n more windows of `"0"` before the first flip. A replayed run is the same in every job, so each state always meets the same stretch of the run: give `abLead:1` to one job in two. | `lead` in `[perf-ab]` |
| `ab:mix,mix:a=1%7Cb=2%7Cc+d` | A cycle over different toggles or preset fields: each state sets `name=value` (bare name: on), `+` between two set together. | `"v":"a=1"`… |
| `ab:<preset field>,<field>:a%7Cb` | A name no toggle has is a preset field: written on the renderer's preset, then `resize()`. For `pixel`, `trailEvery`, `flakes`. | `kind:"preset"` |

## Measuring toggles (runtime)

| Key | What it does | What it prints |
|---|---|---|
| `null` | Nothing: the A/A noise floor. | |
| `cat` | The category walk as a toggle. | `[perf-cat]` in its windows |
| `cut:nodraw` | Camera on an empty layer: matrices, walk and lights, no draw. | |
| `cut:nowalk` | `scene.visible = false`: matrices, no walk. | |
| `cut:nomw` | No matrix update (frozen frame only). | |
| `cut:fixed` | `nowalk` + `nomw`: an empty render call. | |
| `nullgl:all\|draw\|uniform\|buffer\|state` | WebGL calls replaced by no-ops. Frozen frame only; always with `busy` (or `banc=3` on a device it saturates): see « Reading `nullgl` ». | `[perf-nullgl]` on an unknown set |
| `busy`, `busy:<ms>` | Each frame callback padded with a fixed, timed JavaScript workload until it has lasted `<ms>` (bare: 75 % of the display's frame, found from the step after one frame in 32 left alone; a frame already longer is not padded). The main thread is as busy in every state of an alternation, so the device's clock does not follow the toggle. | `ref` in `[perf]` |
| `finish` | `gl.finish()` after the render, timed apart. | `fin` in `[perf]` |
| `flat` | One `MeshBasicMaterial` per kind of mesh. | `[perf-flat]` |
| `hide:<cat>+<cat>` | Profiler categories out of the frame; also `tp` (see-through), `inst`, `points`. | `[perf-hide] {v, n}` |
| `noHud`, `noHud:all` | The frame's HUD writes left out; `all`: the tick's too. | |
| `noIdle` | Build jobs only inside frames. | |
| `preSplit` | The frame callback timed part by part. | `[perf-pre]` per window |
| `hitch` | One line per run frame over 50 ms (60 at most). | `[perf-hitch]` |
| `falls:<n>` | With `rejoue`: n fall markers of other players (bare: 60). | |

## Experiments

| Key | Kind | What it does | Picture | What to read |
|---|---|---|---|---|
| `progSort` | runtime | Opaque list sorted by shader program, then material (three: material id alone). | same | `sw`, `js[2]` |
| `blobFirst` | runtime | Blob and contact shadows before every other see-through draw. | where a blob lies under another flat decal | `sw` |
| `tpBands` | runtime | See-through list in three bands: flat on the ground, the rest back to front, additive last; by program inside the first and the last. Wins over `blobFirst`. | overlapping ground decals in a fixed order; halos over flakes in front of them | `sw`, a capture |
| `mwDirty` | runtime | Local matrices composed only when position, rotation or scale changed. | same | `js[2]` |
| `fogStep:<s>` | runtime | Fog near/far on a geometric grid of step s (`0.02`; bare: 0.02). | fog at most s/2 off | `js[2]` |
| `trailEvery:<n>` | runtime (preset field) | Trails flushed one frame in n. | groove a frame late | `js[1]`, `pass[2]` |
| `pixel:<r>` | runtime (preset field) | Pixel ratio; the drawing buffer is resized at the flip (`resize()`), and an alternation holds the resolution adaptation as `banc` does. Never above the device's own pixel ratio. In a cycle the state `"0"` is the level's own ratio (0.75 at low): `qx=ab:pixel,pixel:1%7C1.25`. | sharper / softer | `px`, `buf`, `fps`, `gap` |
| `cap:<fps>` | runtime | Steady frame cap: a frame callback before its slot on a grid of 1000/fps ms does nothing; the world clock goes on. Bare: 30. | fewer frames | `fps`, `ft`, `tk` |
| `leanFx` | runtime | Particle and flake loops written straight into the typed arrays. | same | `js[1]`, `[perf-hitch]` |
| `jobSlice` | runtime, on from the load when given | Build jobs in smaller steps (rocks at low, fall batch). Jobs already started keep their steps. | same | `[perf-hitch]` jobs |
| `upMerge` | runtime | An instance or point range that did not change is not sent again. | same | `js[1]`, `js[2]`; `bufferSubData` in `[perf-gl]` |
| `domLean` | runtime | The page written only where something changed: HUD, touch buttons, hints and coach every 6th tick, pockets, gamepad poll. The gauge moves in whole percents. | same HUD | `js[0]`, `js[3]`, `gap` |
| `matte:1` | page | `MeshStandardMaterial` lit as Lambert: no specular lobe, no DFG texture. | no highlights; metals turn dark | `fps` at `pixel` 1.25 and 1.5; `[perf-page]` |
| `matte:2` | page | The same, metals keep their colour. | no highlights | a capture |
| `shaderCheck:0` | page | `checkShaderErrors = false`: no link status nor info log per program. A shader error then shows nothing. | same | load: first `[perf]` windows, long tasks |
| `warmAsync:1` | page | Warm-up through `compileAsync`: no picture while a lot compiles. Useful only with `KHR_parallel_shader_compile` (`ext.psc` in `[perf-caps]`; without it the lots compile at once, as the base does). | blank canvas during the warm-up | `[perf-warm] {t, ms, lots, progs, parallel}` |
| `aa:true\|false` | page | Canvas antialiasing, a context attribute read once when the renderer is built. `qx` fields are laid over every level's preset before that, so `?q=low&qx=aa:true` does create an antialiased context (and `qx=aa:false` a plain one at medium). | smoother edges | `[perf-page] {aa, ctx: {aa, samples}}`: what was asked, what the context answers |
| `shadows`, `winterShadows`, `fogNearK`, `fogFarK`, `flakes`, `gfTex`, `gfRelief`, `pineDensity`, `crowdDensity`… | page (preset fields) | The level's own settings replaced. | | |

Not built (they wait for the diagnostics): `carBake`, `manOne`, `instRepeats`, `stillBake`, `batch`,
`quadBatch`, particle attributes in one interleaved buffer, `lambert` (replaced by `matte:2`).

## Reading `[perf]`

One line per 2.5 s window. Fields added on this branch:

| Field | Meaning |
|---|---|
| `v` | State of the alternated toggle over this window: `"0"` off, `"1"` on, or the cycle's value. Absent without `ab`. |
| `n` | Frames in the window (after a flip: without the 15 left out). |
| `js` | ms per frame: `[0]` before the draw (ticks, sounds, camera), `[1]` the draw without the render call, `[2]` the render call (× `banc`), `[3]` the whole frame callback. |
| `gap` | Mean frame interval minus `js[3]`: what a frame spends outside the callback (page layout and paint, GPU process, idle jobs, waiting). |
| `tk` | Sim ticks stepped per frame. 0 on a frozen frame; about 2 at 30 fps. |
| `fin` | ms of `gl.finish()` per frame (`finish`). In `js[3]`, not in `js[1]` nor `js[2]`. |
| `ref` | With `busy`: ms per 100 000 `Matrix4` products in the frames' padding over this window, the same workload as `cal[0]` of `[perf-caps]`. The CPU's speed in that window: when it differs between two states, so does every `js` value, whatever the toggle did. |
| `sw` | `useProgram` calls per frame. |
| `pass` | Draw calls: main, shadow, trails, post. |
| `px`, `buf` | Pixel ratio and drawing buffer: they follow a `pixel` cycle. |

Alternated lines drop `mpx`, `tex`, `geo` to stay within 300 characters.

Comparing states: use windows of the same job, next to each other. On a frozen frame (`fige`) every window
draws the same picture. In a replayed run the windows cover different stretches: compare a state with its
neighbours, and with the same window of a job run with `abLead:1`.

### Reading `nullgl`

First run in a real browser (Chrome 158, Mac M1, frozen frame at low): `js[2]` went **up** in the `all` windows
(0.93 ms against 0.68) and in `draw` (0.91 against 0.83). In those windows `js[0]` and `js[1]`, which make no
WebGL call on a frozen frame, rose by as much (+47 % and +58 % in `all`, +5 to +10 % in `draw`), and at equal
`js[0]` the `uniform`, `buffer` and `state` windows read 5 to 10 % under the base. The whole thread runs slower
when the page sends nothing to the GPU process; the no-op path is not what costs.

- Never read `js[2]` of a nulled window alone. Give `busy` with it and compare at equal `ref`
  (`qx=busy,ab:nullgl,nullgl:all%7Cdraw%7Cuniform%7Cbuffer%7Cstate`); or `&banc=3` where that fills the frame
  (the tablet, not a desktop). Without either, divide `js[2]` by `js[0] + js[1]` of the same window.
- The same holds, less strongly, for any toggle that removes much work (`cut`, `hide`, `flat`): if `js[0]`
  moves with the state on a frozen frame, the clock moved.
- Left behind by the alternation, in every state of that page: the context object is in V8's dictionary mode
  from the first restore on, and three's call sites have seen two targets. The base of a `nullgl` page may then
  read a little higher than the base of another page: compare states inside the page, and its `"0"` windows
  with those of a `qx=busy,ab:null` page to see how much. On the Mac it did not show.
- `sw` reads 0 in `all` windows (the no-op sits above the profiler's counter).

Other lines:

- `[perf-caps]` once: platform, cores, memory, GPU, extensions (`md`, `psc`, `tq`, `cbf`), precision, and a
  fixed JS workload `cal` in ms (the same in Node: `node test/study/calib.mjs`).
- `[perf-page]` once, with a page-level key: `{aa, matte, shaderCheck, warmAsync, ctx: {aa, samples}}`.
  `ctx.aa` is the context's own answer; `samples` is `gl.SAMPLES` of the canvas.
- `[perf-warm]` once, with `warmAsync`: seconds to the end of the warm-up, ms spent waiting for compiles,
  lots, programs, whether the driver compiles in parallel.
- `[perf-pre]`: `f` ms per frame, `k` ms per tick; `js[0] ≈ sum(f) + tk × sum(k)`.
- `[perf-hitch]`: `dt`, `js` parts, `gap`, the three longest jobs, objects created, bytes sent, `at`.
- `[perf-rejoue]`: `t`, `run`, `pass`, `from`, `to`, `tick`, `ms`, `snd` (1: the sounds play; the hosting page
  decides, compare pages with the same `snd`); then `end`.

## Checks in Node

No browser: the real renderer and the real app on a fake WebGL 2 and a fake page. One process at a time.

```
node --test test/study.test.js            # parsing, registry, each toggle on a reduced renderer
node --test test/render-budget.test.js    # no flag: the budget, unchanged
node test/study/ab-check.mjs [names…]     # renderer-side toggles: counts per state, state "0" equal to a reference page
node test/study/replay-check.mjs [names…] # the app: replay, HUD writes, cap, domLean, busy
```

Only a real GPU compiles the `matte` shader, times anything, or tells whether `warmAsync` frees the thread.
