// Older rules replay exactly as before: the runs and maps of rules 40 and 45 (recorded before rules 46), 46
// (recorded before rules 47), 47 (recorded before rules 48), 48 (recorded before rules 49), 49 (recorded before rules 50), 50 (recorded before rules 51) and 51 (recorded before rules 52) give the same hashes today. A run of the hour is always replayed with the rules
// it was played with. The current rules (52) are recorded too: a change to the sim needs a new rules number,
// else the runs already sent this hour no longer replay to their score.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { allRuns } from './lib/determinism.js';

const golden = JSON.parse(readFileSync(new URL('./fixtures/old-rules.json', import.meta.url)));

for (const rules of Object.keys(golden)) {
  test(`rules ${rules}: same runs and maps as recorded`, () => {
    const now = allRuns({ rules: +rules }).map(({ seed, hashes, map, score, ticks }) => ({ seed, hashes, map, score, ticks }));
    assert.deepEqual(now, golden[rules]);
  });
}
