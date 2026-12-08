import test from 'node:test';
import assert from 'node:assert/strict';
import { planVideo } from '../shared/video-plan.js';

const SEC = 1000, MIN = 60 * SEC;
const f = (rel, ms) => ({ path: `C:\\TV\\${rel}`, name: rel.split('\\').pop(), type: 'video', duration: ms });
const shows = [f('Shows\\A.mkv', 22 * MIN), f('Shows\\B.mkv', 21 * MIN), f('Shows\\C.mkv', 23 * MIN), f('Shows\\D.mkv', 20 * MIN)];
// awkward lengths: no mix of them adds up to exactly 2:00
const ads = [f('Ads\\Cola.mp4', 40 * SEC), f('Ads\\Cars.mp4', 45 * SEC), f('Ads\\Soap.mp4', 50 * SEC)];
const bumpers = [f('Bumpers\\Out.mp4', 5 * SEC), f('Bumpers\\Back.mp4', 7 * SEC)];
const files = [...shows, ...ads, ...bumpers];
const OUT = 'C:\\TV\\Bumpers\\Out.mp4', BACK = 'C:\\TV\\Bumpers\\Back.mp4';
const clip = (video, duration, id = 'fit') => ({
  id, kind: 'video', start: 0, duration,
  video: { folder: 'C:\\TV\\Shows', adsFolder: 'C:\\TV\\Ads', breakLength: 2 * MIN, bumperOut: OUT, bumperIn: BACK, ...video },
});

// The breaks of a plan: runs of non-programme segments.
function breaks(p) {
  const out = [];
  let cur = null;
  for (const s of p.segments) {
    if (s.role === 'program') { cur = null; continue; }
    if (!cur) out.push((cur = []));
    cur.push(s);
  }
  return out;
}
const adTime = (b) => b.filter((s) => s.role === 'ad').reduce((t, s) => t + s.end - s.start, 0);

function checkPlan(p, T) {
  let t = 0;
  for (const s of p.segments) {
    assert.ok(Math.abs(s.start - t) < 1, `gap at ${t}`);
    if (s.role === 'ad') assert.equal(s.end - s.start, s.fileDuration, `commercial ${s.name} is cut`);
    t = s.end;
  }
  assert.ok(t <= T, `plan ends at ${t}, past the card's end ${T}`);
}

test('random both: each break plays about the set length of whole commercials, bumpers on top', () => {
  for (let i = 0; i < 6; i++) {
    const T = 2 * 60 * MIN;
    const p = planVideo(clip({ order: 'random', commercials: 'both', breaks: 2 }, T, `rb${i}`), i, files);
    checkPlan(p, T);
    const bs = breaks(p);
    // every break but the one filling the rest of the card: about 2:00 (a break
    // that ran early or late is made up by the next), and never off by more
    // than the shortest commercial; in total within half of it
    let sum = 0;
    bs.slice(0, -1).forEach((b, n) => {
      assert.equal(b[0].name, 'Out.mp4');
      assert.equal(b.at(-1).name, 'Back.mp4');
      assert.ok(Math.abs(adTime(b) - 2 * MIN) < 40 * SEC, `break of ${adTime(b) / SEC}s`);
      sum += adTime(b);
      assert.ok(Math.abs(sum - (n + 1) * 2 * MIN) <= 20 * SEC, `drifted by ${(sum - (n + 1) * 2 * MIN) / SEC}s`);
    });
  }
});

test('breaks that end early or late are made up by the next ones', () => {
  const T = 3 * 60 * MIN;
  const p = planVideo(clip({ order: 'random', commercials: 'within_only', breaks: 3 }, T, 'drift'), 0, files);
  checkPlan(p, T);
  const bs = breaks(p);
  const target = (T - p.programs.reduce((s, x) => s + x.duration, 0)) / bs.length - 12 * SEC;
  const total = bs.reduce((s, b) => s + adTime(b), 0);
  assert.ok(Math.abs(total - target * bs.length) <= 50 * SEC, `drifted by ${(total - target * bs.length) / SEC}s`);
});

test('sequential after_only: commercials, then the return ident, ending by the card end', () => {
  const T = 30 * MIN;
  const p = planVideo(clip({ commercials: 'after_only' }, T), 0, files);
  checkPlan(p, T);
  const roles = p.segments.map((s) => (s.role === 'bumper' ? s.name : s.role));
  assert.equal(roles[0], 'program');
  assert.equal(roles[1], 'Out.mp4');
  assert.equal(roles.at(-1), 'Back.mp4');
  assert.ok(T - p.segments.at(-1).end < 40 * SEC, 'ends no earlier than the shortest commercial');
});

test('after_only without a return ident still ends with commercials', () => {
  const T = 30 * MIN;
  const p = planVideo(clip({ commercials: 'after_only', bumperIn: '' }, T), 0, files);
  checkPlan(p, T);
  assert.equal(p.segments.at(-1).role, 'ad');
});

test('sequential within_only and both: whole commercials, never past the card', () => {
  for (const commercials of ['within_only', 'both']) {
    for (const T of [25 * MIN, 30 * MIN, 45 * MIN, 15 * MIN]) {
      const p = planVideo(clip({ commercials, breaks: 2 }, T, `s${commercials}${T}`), 0, files);
      checkPlan(p, T);
      for (const b of breaks(p).slice(0, 2)) assert.equal(b[0].name, 'Out.mp4');
    }
  }
});

test('a break shorter than every commercial plays the bumpers only, or one commercial if that is closer', () => {
  const T = 3 * 60 * MIN;
  const short = planVideo(clip({ order: 'random', commercials: 'within_only', breaks: 1, breakLength: 15 * SEC }, T, 'short'), 0, [...shows.slice(0, 1), ...ads, ...bumpers]);
  checkPlan(short, T);
  const near = planVideo(clip({ order: 'random', commercials: 'both', breaks: 1, breakLength: 30 * SEC }, 60 * MIN, 'near'), 0, files);
  checkPlan(near, 60 * MIN);
  assert.equal(adTime(breaks(near)[0]), 40 * SEC); // 0:40 is 10s late, closer than none (30s early)
});
