import test from 'node:test';
import assert from 'node:assert/strict';
import { occurrencesBetween, occurrenceAt, occurrenceCount, seriesEndedBefore, DAY } from '../shared/occurrences.js';
import { folderFiles, pickForOccurrence } from '../shared/media-order.js';

const at = (y, m, d, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi).getTime();
const HOUR = 3600_000;

test('non-repeating clip has a single occurrence', () => {
  const clip = { start: at(2026, 11, 7, 20), duration: HOUR, repeat: { type: 'none' } };
  assert.equal(occurrencesBetween(clip, at(2026, 11, 1), at(2026, 12, 1)).length, 1);
  assert.equal(occurrenceAt(clip, at(2026, 11, 7, 20, 30))?.index, 0);
  assert.equal(occurrenceAt(clip, at(2026, 11, 7, 21, 30)), null);
});

test('daily repeat yields one per day with increasing index', () => {
  const clip = { start: at(2026, 11, 1, 20), duration: HOUR, repeat: { type: 'daily' } };
  const occ = occurrencesBetween(clip, at(2026, 11, 5), at(2026, 11, 8));
  assert.deepEqual(occ.map((o) => o.index), [4, 5, 6]);
  assert.equal(new Date(occ[0].start).getHours(), 20);
  assert.equal(occurrenceAt(clip, at(2026, 11, 20, 20, 10))?.index, 19);
});

test('weekly repeat on chosen weekdays', () => {
  // 2 Nov 2026 is a Monday. Mon + Wed.
  const clip = { start: at(2026, 11, 2, 9), duration: HOUR, repeat: { type: 'weekly', days: [1, 3] } };
  const occ = occurrencesBetween(clip, at(2026, 11, 2), at(2026, 11, 16));
  assert.deepEqual(occ.map((o) => new Date(o.start).getDate()), [2, 4, 9, 11]);
  assert.deepEqual(occ.map((o) => o.index), [0, 1, 2, 3]);
  // index is counted correctly when skipping ahead
  const later = occurrencesBetween(clip, at(2026, 11, 23), at(2026, 11, 24));
  assert.equal(later[0].index, 6);
});

test('monthly keeps day of month and clamps short months', () => {
  const clip = { start: at(2026, 1, 31, 12), duration: HOUR, repeat: { type: 'monthly' } };
  const occ = occurrencesBetween(clip, at(2026, 2, 1), at(2026, 4, 1));
  assert.deepEqual(occ.map((o) => [new Date(o.start).getMonth() + 1, new Date(o.start).getDate()]), [[2, 28], [3, 31]]);
});

test('until and count stop the series', () => {
  const clip = { start: at(2026, 11, 1, 8), duration: HOUR, repeat: { type: 'daily', count: 3 } };
  assert.equal(occurrencesBetween(clip, 0, at(2027, 1, 1)).length, 3);
  const clip2 = { start: at(2026, 11, 1, 8), duration: HOUR, repeat: { type: 'daily', until: at(2026, 11, 3, 23) } };
  assert.equal(occurrencesBetween(clip2, 0, at(2027, 1, 1)).length, 3);
  assert.equal(seriesEndedBefore(clip, at(2026, 11, 10)), true);
  assert.equal(seriesEndedBefore({ ...clip, repeat: { type: 'daily' } }, at(2030, 1, 1)), false);
});

test('folderFiles orders naturally with season folders first', () => {
  const root = 'C:\\Shows\\Alpha';
  const files = [
    { path: `${root}\\Season 2\\E1.mp4`, name: 'E1.mp4', type: 'video' },
    { path: `${root}\\Season 1\\E10.mp4`, name: 'E10.mp4', type: 'video' },
    { path: `${root}\\Season 1\\E2.mp4`, name: 'E2.mp4', type: 'video' },
    { path: `${root}\\Trailer.mp4`, name: 'Trailer.mp4', type: 'video' },
    { path: `C:\\Shows\\Other\\x.mp4`, name: 'x.mp4', type: 'video' },
  ];
  assert.deepEqual(folderFiles(files, root).map((f) => f.path.slice(root.length + 1)), ['Season 1\\E2.mp4', 'Season 1\\E10.mp4', 'Season 2\\E1.mp4', 'Trailer.mp4']);
});

test('pickForOccurrence sequences and randomizes deterministically', () => {
  const files = [{ path: 'a', name: 'a', type: 'video' }, { path: 'b', name: 'b', type: 'video' }, { path: 'c', name: 'c', type: 'video' }];
  const seq = { mode: 'sequence', path: 'folder', startIndex: 1 };
  assert.deepEqual([0, 1, 2, 3].map((i) => pickForOccurrence(files, seq, i).name), ['b', 'c', 'a', 'b']);
  const rnd = { mode: 'random', path: 'folder' };
  const a = pickForOccurrence(files, rnd, 5, 'clip1'), b = pickForOccurrence(files, rnd, 5, 'clip1');
  assert.equal(a.path, b.path);
  assert.equal(pickForOccurrence(files, { mode: 'file', path: 'z', name: 'z' }, 3).path, 'z');
});

test('a counted series ends after its last airing, not its first', () => {
  const start = at(2026, 11, 2, 20); // a Monday
  const ended = (repeat, cutoff) => seriesEndedBefore({ start, duration: HOUR, repeat }, cutoff);
  const daily = { type: 'daily', count: 30 }; // last: 1 Dec
  assert.equal(ended(daily, at(2026, 11, 4)), false);
  assert.equal(ended(daily, at(2026, 12, 1, 21)), false);
  assert.equal(ended(daily, at(2026, 12, 1, 21, 1)), true);
  const weekly = { type: 'weekly', days: [1, 3], count: 5 }; // last: Mon 16 Nov
  assert.equal(ended(weekly, at(2026, 11, 12)), false);
  assert.equal(ended(weekly, at(2026, 11, 16, 21)), false);
  assert.equal(ended(weekly, at(2026, 11, 16, 21, 1)), true);
  const monthly = { type: 'monthly', count: 3 }; // last: 2 Jan
  assert.equal(ended(monthly, at(2027, 1, 2, 21)), false);
  assert.equal(ended(monthly, at(2027, 1, 2, 21, 1)), true);
  // a card that has not aired yet
  assert.equal(ended(daily, at(2026, 10, 1)), false);
});

test('occurrenceCount counts a series with an end date', () => {
  const count = (repeat) => occurrenceCount({ start: at(2026, 11, 2, 20), duration: HOUR, repeat });
  assert.equal(count({ type: 'daily', until: at(2026, 11, 11, 23) }), 10);
  assert.equal(count({ type: 'daily', until: at(2026, 11, 11, 19) }), 9);
  assert.equal(count({ type: 'daily', until: at(2026, 11, 1) }), 0);
  assert.equal(count({ type: 'weekly', days: [1, 3], until: at(2026, 11, 17) }), 5);
  assert.equal(count({ type: 'weekly', until: at(2026, 12, 6) }), 5);
  assert.equal(count({ type: 'monthly', until: at(2027, 2, 1) }), 3);
  assert.equal(count({ type: 'daily', count: 7 }), 7);
  assert.equal(count({ type: 'daily' }), Infinity);
});

test('occurrencesBetween from -Infinity starts at the first occurrence', () => {
  const start = at(2026, 11, 2, 20);
  for (const type of ['daily', 'weekly', 'monthly', 'yearly']) {
    const occ = occurrencesBetween({ start, duration: HOUR, repeat: { type, count: 4 } }, -Infinity, Infinity);
    assert.deepEqual(occ.map((o) => o.index), [0, 1, 2, 3], type);
    assert.equal(occ[0].start, start);
  }
});
