import test from 'node:test';
import assert from 'node:assert/strict';
import { planVideo, segmentAt } from '../shared/video-plan.js';

const MIN = 60_000;
const f = (name, mins, dir = 'C:\\m\\Shows') => ({ path: `${dir}\\${name}.mp4`, name: `${name}.mp4`, type: 'video', duration: mins * MIN, root: 'C:\\m', relative: `${dir.slice(5)}\\${name}.mp4` });
// the ads folder sits inside the show folder: its files must never play as programme
const files = [f('E1', 22), f('E2', 22), f('E3', 22), f('A1', 0.5, 'C:\\m\\Shows\\Ads'), f('A2', 1, 'C:\\m\\Shows\\Ads'), f('A3', 0.25, 'C:\\m\\Shows\\Ads')];
const clip = (video, duration = 30 * MIN, id = 'v1') => ({ id, kind: 'video', start: 0, duration, video: { folder: 'C:\\m\\Shows', adsFolder: 'C:\\m\\Shows\\Ads', ...video } });
const programNames = (p) => [...new Set(p.segments.filter((s) => s.role === 'program').map((s) => s.name))];

function checkContiguous(plan, T) {
  let t = 0;
  for (const s of plan.segments) { assert.ok(Math.abs(s.start - t) < 1, `gap at ${t}`); assert.ok(s.end > s.start); t = s.end; }
  // whole commercials only: the card may end early by less than the shortest commercial (A3), never late
  assert.ok(t <= T && T - t < 0.25 * MIN, `ends at ${t}, card ${T}`);
}

test('none: one video; layer idles after it when the card is longer', () => {
  const p = planVideo(clip({ commercials: 'none' }), 0, files);
  assert.deepEqual(p.segments.map((s) => s.name), ['E1.mp4']);
  assert.equal(p.segments[0].end, 22 * MIN);
  assert.equal(p.adCount, 0);
});

test('none: a video longer than the card is cut at the end', () => {
  const p = planVideo(clip({ commercials: 'none' }, 10 * MIN), 0, files);
  assert.equal(p.segments[0].end, 10 * MIN);
});

test('after_only: the video, then commercials fill the rest of the card', () => {
  const p = planVideo(clip({ commercials: 'after_only' }), 0, files);
  assert.equal(p.segments[0].name, 'E1.mp4');
  assert.ok(p.segments.slice(1).every((s) => s.role === 'ad'));
  assert.ok(p.adCount > 0);
  checkContiguous(p, 30 * MIN);
});

test('within_only: breaks share the leftover, video resumes where it left off', () => {
  const p = planVideo(clip({ commercials: 'within_only', breaks: 2 }), 0, files);
  const e1 = p.segments.filter((s) => s.name === 'E1.mp4');
  assert.equal(e1.length, 3);
  assert.equal(e1[0].seek, 0);
  assert.equal(e1[1].seek, e1[0].end - e1[0].start);
  assert.equal(e1[2].seek, e1[1].seek + (e1[1].end - e1[1].start));
  assert.equal(p.segments.at(-1).role, 'program'); // nothing after the video
  assert.equal(p.breakCount, 2);
  checkContiguous(p, 30 * MIN);
});

test('both: fixed-length breaks inside, the rest after', () => {
  const p = planVideo(clip({ commercials: 'both', breaks: 1, breakLength: 2 * MIN }), 0, files);
  assert.deepEqual(programNames(p), ['E1.mp4']);
  assert.equal(p.breakCount, 1);
  assert.equal(p.segments.at(-1).role, 'ad');
  checkContiguous(p, 30 * MIN);
});

test('a video longer than the card is cut, breaks still happen', () => {
  const p = planVideo(clip({ commercials: 'within_only', breaks: 2 }, 15 * MIN), 0, files);
  assert.ok(p.adCount > 0);
  checkContiguous(p, 15 * MIN);
});

test('sequential: each occurrence plays the next episode, wrapping around', () => {
  const c = clip({ commercials: 'after_only' });
  assert.deepEqual([0, 1, 2, 3].map((i) => programNames(planVideo(c, i, files))[0]), ['E1.mp4', 'E2.mp4', 'E3.mp4', 'E1.mp4']);
  const from2 = clip({ startIndex: 1 }, 30 * MIN, 'v3');
  assert.equal(programNames(planVideo(from2, 0, files))[0], 'E2.mp4');
});

test('random: stable per occurrence, never the same video twice in a row', () => {
  const r = clip({ order: 'random', commercials: 'both', breaks: 2 }, 30 * MIN, 'r1');
  assert.deepEqual(planVideo(r, 3, files).segments, planVideo(r, 3, [...files]).segments);
  for (let i = 1; i < 30; i++) assert.notEqual(programNames(planVideo(r, i, files))[0], programNames(planVideo(r, i - 1, files))[0]);
});

test('no commercials found → plays like none; segmentAt finds the segment', () => {
  const p = planVideo({ ...clip({ commercials: 'both' }), id: 'v2', video: { folder: 'C:\\m\\Shows', adsFolder: 'C:\\m\\Nope', commercials: 'both' } }, 0, files);
  assert.equal(p.mode, 'none');
  assert.ok(p.warnings.length);
  assert.equal(segmentAt(p, 10 * MIN).role, 'program');
  // after the video ends the last segment is held (no restart, layer just idles)
  assert.equal(segmentAt(p, 29 * MIN).index, p.segments.length - 1);
});

test('bumpers: out at the start of each break, back right before the video resumes', () => {
  const B = (n, mins) => f(n, mins, 'C:/m/Bumpers');
  const withB = [...files, B('Out', 0.1), B('Back', 0.1)];
  const p = planVideo(clip({ commercials: 'both', breaks: 1, breakLength: 2 * MIN, bumperOut: 'C:/m/Bumpers/Out.mp4', bumperIn: 'C:/m/Bumpers/Back.mp4' }, 30 * MIN, 'b1'), 0, withB);
  const roles = p.segments.map((s) => (s.role === 'bumper' ? s.name : s.role));
  const brk = roles.indexOf('Out.mp4');
  assert.equal(roles[brk - 1], 'program');
  assert.equal(roles[brk + 1], 'ad');
  const back = roles.indexOf('Back.mp4');
  assert.equal(roles[back + 1], 'program');
  assert.equal(roles.lastIndexOf('Out.mp4') > back, true); // after-video block starts with the out bumper
  assert.equal(roles.at(-1), 'ad');                         // and has no back bumper
  checkContiguous(p, 30 * MIN);
});

test('custom splits: each part resumes at the split, breaks sit between parts', () => {
  const p = planVideo(clip({ commercials: 'within_only', breaks: 2, splitAt: [5 * MIN, 15 * MIN] }), 0, files);
  const parts = p.segments.filter((s) => s.role === 'program');
  assert.deepEqual(parts.map((s) => s.seek), [0, 5 * MIN, 15 * MIN]);
  assert.deepEqual(parts.map((s) => s.end - s.start), [5 * MIN, 10 * MIN, 7 * MIN]);
  assert.deepEqual(parts.map((s) => s.part), [1, 2, 3]);
  // 8 min of leftover shared by the two breaks: part 2 goes on air after 5 + 4 min
  assert.equal(parts[1].start, 9 * MIN);
  assert.equal(parts[2].start, 23 * MIN);
  checkContiguous(p, 30 * MIN);
});

test('custom splits: unsorted input is sorted; a count mismatch falls back to even spacing', () => {
  const sorted = planVideo(clip({ commercials: 'within_only', breaks: 2, splitAt: [15 * MIN, 5 * MIN] }), 0, files);
  assert.deepEqual(sorted.segments.filter((s) => s.role === 'program').map((s) => s.seek), [0, 5 * MIN, 15 * MIN]);
  const even = planVideo(clip({ commercials: 'within_only', breaks: 1, splitAt: [5 * MIN, 15 * MIN] }), 0, files);
  assert.deepEqual(even.segments.filter((s) => s.role === 'program').map((s) => s.seek), [0, 11 * MIN]);
});

test('custom splits: a split past the end of the video puts that break after it', () => {
  const p = planVideo(clip({ commercials: 'within_only', breaks: 2, splitAt: [10 * MIN, 40 * MIN] }), 0, files);
  const parts = p.segments.filter((s) => s.role === 'program');
  assert.deepEqual(parts.map((s) => s.seek), [0, 10 * MIN]);
  assert.equal(p.segments.at(-1).role === 'program', false);
  checkContiguous(p, 30 * MIN);
});

test('custom splits apply to random picks too', () => {
  const p = planVideo(clip({ order: 'random', commercials: 'within_only', breaks: 1, breakLength: MIN, splitAt: [7 * MIN] }, 30 * MIN, 'rs'), 0, files);
  const parts = p.segments.filter((s) => s.role === 'program');
  assert.deepEqual(parts.map((s) => s.seek), [0, 7 * MIN]);
});
