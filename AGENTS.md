# Working on Bonhomme

Read `README.md` for the layout.

## One task, one worktree, one PR

- Each task in its own git worktree, on a branch from a fresh `origin/master`. Before opening the PR, rebase on `origin/master` again (other PRs merge meanwhile).
- Tools come from mise (`mise.toml`: Bun, and Node for the parity checks and the CLIs). In a worktree: `mise trust && mise install && bun install` (a few seconds). Don't symlink `node_modules` from the main checkout: a `bun install` there would change the main checkout's.
- Serve the worktree on its own port (`bunx serve -l <port> --no-clipboard .`), and a local server on its own port too (`bunx wrangler dev --port <port> --persist-to <tmp dir>` in `server/`). 4173 and 8787 are the main checkout's. `serve` takes another port without a word if yours is taken: check the port is free, and that the page you capture is the one you meant. Stop your servers (and any browser you launched) once the PR is open.
- Before pushing: run `/code-review` on the branch's diff (or, without the skill, a review sub-agent given the diff, not your conclusions), fix what is real, say in the PR what was left and why.
- `test:protocol` uses fixed ports, `test:e2e` too unless given `E2E_PORT` and `E2E_SERVER_PORT` (`E2E_CPU_THROTTLE=4` to see a slow CI runner): in a worktree, run `bun run test:sim` (and `bun run test:server`, `bun run test:parity`); CI runs the rest.

## Every PR shows before / after

- Before images on master, after images on the branch: same viewport, same situation. Anything that moves: a GIF (not a strip of frames, and no frames on top of the GIF).
- Drive the game from the page with Playwright, on the GPU: on macOS, chromium with `--use-angle=metal --enable-gpu --ignore-gpu-blocklist` (60 fps headless; software rendering, `--use-angle=swiftshader`, runs at ~1 fps: only for a machine without a GPU). Modules can be imported in `page.evaluate`, e.g. `/game/src/app/state.js`.
- Look at the images before using them. Shrink them (`sips -s format jpeg -s formatOptions 82 -Z 1000 in.png --out out.jpg`).
- Upload them to the `pr-assets` branch (PR images only, never merged), under `<branch>/`, with `gh api -X PUT repos/gre/bonhomme/contents/<branch>/<file> --input body.json`, where body.json is `{"message":"PR images","branch":"pr-assets","content":"<base64>"}` (without `branch`, it lands on master). Retry on 409; a new name to replace one. Link `https://raw.githubusercontent.com/gre/bonhomme/pr-assets/<branch>/<file>` in a Before | After table.

## Performance

Every feature keeps or improves rendering performance. The reference is the slowest device of the family, a
Mali-T830 tablet (Android 10, Chrome 138): at low it draws only 0.1 Mpx, yet before the December 2026 perf work
it spent ~14 ms a frame in three's `render()` for ~95 draw calls, ~150 µs of JS per draw call (10.4–11.3 ms
since its first lot, docs/PERF.md). It is CPU-bound, and program switches weigh most: the first lot cut them and
`render()` by a quarter, while later merges that removed 10–13 draw calls without fewer switches showed no gain
there, and a culling pass walking every piece each frame cost more than it saved. Keep a perf change only if the
tablet shows it.

- Inside each rigid part, one mesh per material: `mergePivot` (`render3d/models.js`). Repeated things: one `InstancedMesh` (`render3d/instanced.js`). Never the same material on a `Mesh` and an `InstancedMesh` (`withTwin`): three re-selects the program every frame.
- `castShadow` only where the shadow shows. Hide a mesh while it is empty (instance count 0, empty draw range). Per-frame JS that decides what to draw (culling, sorting) costs too: keep it only if the tablet shows a net gain.
- Upload only what changed (`addUpdateRange`). No allocation per frame: reuse arrays, vectors, matrices.
- Build heavy things in steps (`render3d/jobs.js`), ahead of the view. Dispose what you build (geometries, materials, textures) when it goes.
- A quality key must exist in `Q` (`render3d/renderer.js`): never read a key no level defines (`this.q.low` never existed, so its code never ran).
- `test/render-budget.test.js` stays green: draw calls per part of the scene (main and shadow passes), per frame, program switches and re-selections, empty draws, at low, medium and high. A PR that adds or changes something drawn gives its draw calls (main / shadow, per level) from `bun test/render-budget.test.js --print` or `?profil=1`. Raise a budget (`--write`) only in the same PR, with the reason in its body.
- Measure render work on a real device, before and after: the jeux lab's runner on the tablet, `?profil=1` ([docs/PERF.md](docs/PERF.md)). Never conclude on speed from a software renderer.
- A perf-only change draws the same picture: compare a hash of the draw log (every draw call's object, geometry, material values, program key, instance data, on a seeded fake-GL run as `test/lib/render-bench.js` does) and the merged vertices, bit for bit, before and after. Never trade the sim's determinism for speed.

## Rules

- The sim is deterministic and its runs are recorded (`RULES` in `game/src/sim/sim.js`, `test/fixtures/old-rules.json`). Prefer render-only changes; a sim change takes the next rules number and the PR says why. Record the new rules in `old-rules.json` (an entry from `allRuns({ rules })`, `test/lib/determinism.js`, as `test/sim-rules.test.js` reads it); if replays change, `bun server/test/make-fixtures.js` too. If `test/coverage.test.js` then misses a rare event, `bun test/coverage-search.js` finds new `COVERAGE_RUNS`.
- Tests run in Bun (JavaScriptCore), the deployed server is V8 (workerd), and a site may run `server/node` in Node: both must play the same runs. `bun run test:parity` compares them, `bun run test:sim:node` runs the same tests in Node; CI runs both. So tests use `node:test` and `node:assert`, and shared code no `Bun.*` API. Use the `bun run test:*` scripts, not a bare `bun test` (it would also pick the Playwright and Vitest files).
- The server stays compatible with the deployed game: additive changes only (a release deploys the Worker, then the page).
- Format only the files changed: `bunx oxfmt <files>` (`bun run fmt` on everything rewrites the JSON fixtures).
- Commits and PRs: short, plain English, no attribution lines or trailers. Credit: @greweb only.

## Releases

master is preprod (staging); production is a release. See `docs/RELEASING.md`.

- A PR that changes `game/` or the Worker (`server/src/`, `server/wrangler.jsonc`, `server/package.json`) adds one changeset: `bunx changeset --patch bonhomme -m "<what players get, one line>"`. Kind: `--major` breaks old pages or old runs (a new `RULES` number, a server change old pages can't handle), `--minor` a feature players see, `--patch` a fix; `bunx changeset --empty` when players see no difference. CI checks it (`bun run changeset:check` locally).
- A new `RULES` number (or a change to `old-rules.json`) is a major changeset. After rebasing, if master took your number meanwhile, take the next one and record it again.
- Never bump `game/package.json`'s version, edit `game/CHANGELOG.md`, tag or deploy: the « Release » PR and its workflow do.
