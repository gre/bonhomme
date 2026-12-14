// Replay of recorded runs (fixtures/, made by make-fixtures.js), inside workerd: the expected score, and
// a rejection for a truncated rle, a changed score or a wrong number of ticks.
import { describe, test, expect } from 'vitest';
import { replay, verifyRun } from '../src/verify.js';
import { encodeRle, decodeRle } from '../../game/src/sim/sim.js';
import melt00 from './fixtures/melt-00.json';
import melt10 from './fixtures/melt-10.json';
import melt15 from './fixtures/melt-15.json';
import quit20 from './fixtures/quit-20.json';

const runs = [melt00, melt10, melt15, quit20];

describe('replay', () => {
  for (const f of runs)
    test(`${f.name}: ${f.score} m in ${f.ticks} ticks`, () => {
      const r = replay(f.seed, f.startTick, f.rules, f.rle);
      expect({ score: r.score, ticks: r.ticks, dead: r.dead }).toEqual({ score: f.score, ticks: f.ticks, dead: f.dead });
      expect(verifyRun(f)).toMatchObject({ ok: true, score: f.score });
    });

  test('the trace of the echo: one sample every 4 ticks', () => {
    const r = verifyRun(melt15, { track: true });
    expect(r.track.length).toBe(Math.floor(melt15.ticks / 4) * 3);
  });
});

describe('rejections', () => {
  const f = melt15;
  test('truncated rle', () => {
    const inputs = decodeRle(f.rle);
    expect(verifyRun({ ...f, rle: encodeRle(inputs.slice(0, -300)) })).toMatchObject({ ok: false, why: 'length' });
  });
  test('truncated rle, with the ticks that go with it', () => {
    // 10 s off: a run may end with a few seconds that gain no ground (melt-15 under rules 51 does)
    const inputs = decodeRle(f.rle).slice(0, -600);
    expect(verifyRun({ ...f, rle: encodeRle(inputs), ticks: inputs.length })).toMatchObject({ ok: false, why: 'mismatch' });
  });
  test('score changed by hand', () => {
    expect(verifyRun({ ...f, score: f.score + 1 })).toMatchObject({ ok: false, why: 'mismatch', score: f.score });
  });
  test('wrong number of ticks', () => {
    expect(verifyRun({ ...f, ticks: f.ticks + 1 })).toMatchObject({ ok: false, why: 'length' });
    expect(verifyRun({ ...f, ticks: 0 })).toMatchObject({ ok: false, why: 'length' });
  });
  test('inputs after his death', () => {
    const inputs = [...decodeRle(f.rle), ...Array(120).fill(25)];
    expect(verifyRun({ ...f, rle: encodeRle(inputs), ticks: inputs.length })).toMatchObject({ ok: false, why: 'mismatch' });
  });
  test('another start tick (another world)', () => {
    expect(verifyRun({ ...f, startTick: f.startTick + 600 }).ok).toBe(false);
  });
  test('not an rle', () => {
    expect(verifyRun({ ...f, rle: 'x' })).toMatchObject({ ok: false, why: 'length' });
  });
});
