# Working on Bonhomme

Read `README.md` for the layout.

## One task, one worktree, one PR

- Each task in its own git worktree, on a branch from a fresh `origin/master`. Before opening the PR, rebase on `origin/master` again (other PRs merge meanwhile).
- In a worktree, symlink `node_modules` (and `server/node_modules`) from the main checkout. A branch that changes `package.json` or the lockfile needs its own `pnpm install` (remove the symlinks first).
- Serve the worktree on its own port (`pnpm exec serve -l <port> --no-clipboard .`), and a local server on its own port too (`pnpm exec wrangler dev --port <port> --persist-to <tmp dir>` in `server/`). 4173 and 8787 are the main checkout's. `serve` takes another port without a word if yours is taken: check the port is free, and that the page you capture is the one you meant. Stop your servers (and any browser you launched) once the PR is open.
- Before pushing: run `/code-review` on the branch's diff (or, without the skill, a review sub-agent given the diff, not your conclusions), fix what is real, say in the PR what was left and why.
- `test:protocol` uses fixed ports, `test:e2e` too unless given `E2E_PORT` and `E2E_SERVER_PORT` (`E2E_CPU_THROTTLE=4` to see a slow CI runner): in a worktree, run `pnpm test:sim` (and `pnpm test:server`); CI runs the rest.

## Every PR shows before / after

- Before images on master, after images on the branch: same viewport, same situation. Anything that moves: a GIF (not a strip of frames, and no frames on top of the GIF).
- Drive the game from the page with Playwright, on the GPU: on macOS, chromium with `--use-angle=metal --enable-gpu --ignore-gpu-blocklist` (60 fps headless; software rendering, `--use-angle=swiftshader`, runs at ~1 fps: only for a machine without a GPU). Modules can be imported in `page.evaluate`, e.g. `/game/src/app/state.js`.
- Look at the images before using them. Shrink them (`sips -s format jpeg -s formatOptions 82 -Z 1000 in.png --out out.jpg`).
- Upload them to the `pr-assets` branch (PR images only, never merged), under `<branch>/`, with `gh api -X PUT repos/gre/bonhomme/contents/<branch>/<file> --input body.json`, where body.json is `{"message":"PR images","branch":"pr-assets","content":"<base64>"}` (without `branch`, it lands on master). Retry on 409; a new name to replace one. Link `https://raw.githubusercontent.com/gre/bonhomme/pr-assets/<branch>/<file>` in a Before | After table.

## Rules

- The sim is deterministic and its runs are recorded (`RULES` in `game/src/sim/sim.js`, `test/fixtures/old-rules.json`). Prefer render-only changes; a sim change takes the next rules number and the PR says why. Record the new rules in `old-rules.json` (an entry from `allRuns({ rules })`, `test/lib/determinism.js`, as `test/sim-rules.test.js` reads it); if replays change, `node server/test/make-fixtures.js` too. If `test/coverage.test.js` then misses a rare event, `node test/coverage-search.js` finds new `COVERAGE_RUNS`.
- The server stays compatible with the deployed game: additive changes only. The PR says what to deploy first.
- Format only the files changed: `pnpm exec oxfmt <files>` (`pnpm fmt` on everything rewrites the JSON fixtures).
- Commits and PRs: short, plain English, no attribution lines or trailers. Credit: @greweb only.
