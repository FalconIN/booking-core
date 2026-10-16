import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { planRetention, parseBackupTime } from '../../scripts/lib/retention.mjs';

const name = (iso) => `venue-${iso.replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}.sql.gpg`;

describe('backup retention (7 daily, 4 weekly, 6 monthly)', () => {
  test('parses the timestamp in a backup name', () => {
    assert.equal(parseBackupTime('venue-20261017-020000.sql.gpg').toISOString(), '2026-10-17T02:00:00.000Z');
    assert.equal(parseBackupTime('notes.txt'), null);
  });

  test('keeps the newest of each of the last 7 days and removes extras on the same day', () => {
    const names = [name('2026-10-17T02:00:00'), name('2026-10-17T14:00:00'), name('2026-10-16T02:00:00')];
    const { keep, remove } = planRetention(names);
    assert.ok(keep.includes(name('2026-10-17T14:00:00')));
    assert.deepEqual(remove, [name('2026-10-17T02:00:00')]);
  });

  test('a year of nightly backups collapses to roughly 7 + 4 + 6 files', () => {
    const names = [];
    for (let d = 0; d < 365; d += 1) names.push(name(new Date(Date.UTC(2026, 9, 17) - d * 86_400_000).toISOString().replace(/\.\d+Z$/, '')));
    const { keep, remove } = planRetention(names);
    assert.ok(keep.length >= 13 && keep.length <= 17, `kept ${keep.length}`);
    assert.equal(keep.length + remove.length, 365);
    // the most recent 7 days are all kept
    for (let d = 0; d < 7; d += 1) assert.ok(keep.includes(names[d]));
    // something from ~5 months ago survives (monthly tier), something from 11 months ago does not
    assert.ok(keep.some((n) => n.startsWith('venue-202605')));
    assert.ok(!keep.some((n) => n.startsWith('venue-202511')));
  });

  test('never deletes a file whose name it cannot parse', () => {
    const { keep, remove } = planRetention(['venue-20261017-020000.sql.gpg', 'mystery.bin']);
    assert.ok(keep.includes('mystery.bin'));
    assert.ok(!remove.includes('mystery.bin'));
  });
});
