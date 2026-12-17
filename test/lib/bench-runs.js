// The recorded runs of the render bench (render-bench.js) and of the page's replay (?rejoue=A|B, perf study:
// game/src/app/study-replay-data.js is generated from them by `node test/study/gen-replay.mjs`). Each is a run
// of the determinism and coverage tests (test/lib/coverage.js), replayed from its recorded inputs.
export const RUN_A = { seed: 'jour:2026121303', botSeed: 4, startTick: 4_752_000 + 3 * 12_345 }; // village, forest, grizzly
export const RUN_B = { seed: 'jour:2026121215', botSeed: 280, startTick: 8196255, ticks: 7200, shop: true }; // merchant, lava
export const RUNS = { A: RUN_A, B: RUN_B };
