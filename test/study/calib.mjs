// The profiler's JS calibration workload ([perf-caps] "cal", game/src/render3d/study-calib.js) run in node:
// the device / this machine factor of every node timing.   node test/study/calib.mjs
import { calibrate } from '../../game/src/render3d/study-calib.js';

const c = calibrate();
console.log(`[perf-caps] ${JSON.stringify({ plat: `${process.platform} ${process.arch}`, node: process.version, cal: [c.mat, c.map], cal1: c.first })}`);
