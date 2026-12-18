import test from 'node:test';
import assert from 'node:assert/strict';
import { Scheduler, resolveActive, diffActive, pruneSchedule, resolveMedia, PAST_RETENTION_MS } from '../server/scheduler.js';

const clip = (id, layerId, start, duration, path = `${id}.mp4`, extra = {}) => ({
  id, layerId, start, duration, kind: 'media', media: { mode: 'file', path, name: path, type: 'video' }, ...extra,
});

test('resolveActive picks the occurrence under now', () => {
  const clips = [clip('a', 'L1', 0, 100), clip('b', 'L1', 100, 100), clip('c', 'L2', 0, 500)];
  assert.equal(resolveActive(clips, 'L1', 50)?.clip.id, 'a');
  assert.equal(resolveActive(clips, 'L1', 100)?.clip.id, 'b');
  assert.equal(resolveActive(clips, 'L1', 250), null);
  assert.equal(resolveActive(clips, 'L2', 250)?.clip.id, 'c');
});

test('resolveActive prefers the most recently started overlapping clip', () => {
  const clips = [clip('a', 'L1', 0, 1000), clip('b', 'L1', 200, 100)];
  assert.equal(resolveActive(clips, 'L1', 250)?.clip.id, 'b');
  assert.equal(resolveActive(clips, 'L1', 350)?.clip.id, 'a');
});

test('diffActive emits start/stop only on change', () => {
  const layers = [{ id: 'L1', sourceName: 'Video' }, { id: 'L2', sourceName: 'Logo' }];
  const clips = [clip('a', 'L1', 0, 100)];
  const r1 = diffActive(layers, clips, {}, 10);
  assert.deepEqual(r1.actions.map((a) => [a.type, a.layer.id]), [['start', 'L1'], ['stop', 'L2']]);
  assert.equal(r1.actions[0].late, 10);
  const r2 = diffActive(layers, clips, r1.next, 20);
  assert.equal(r2.actions.length, 0);
  const r3 = diffActive(layers, clips, r2.next, 150);
  assert.deepEqual(r3.actions.map((a) => [a.type, a.layer.id]), [['stop', 'L1']]);
});

test('diffActive restarts when media, settings or seek of the active clip change', () => {
  const layers = [{ id: 'L1', sourceName: 'Video' }];
  const r1 = diffActive(layers, [clip('a', 'L1', 0, 100, 'x.mp4')], {}, 10);
  const r2 = diffActive(layers, [clip('a', 'L1', 0, 100, 'y.mp4')], r1.next, 20);
  assert.equal(r2.actions[0]?.media.path, 'y.mp4');
  const r3 = diffActive(layers, [clip('a', 'L1', 0, 100, 'y.mp4', { settings: { audio: { muted: true } } })], r2.next, 30);
  assert.equal(r3.actions.length, 1);
  const r4 = diffActive(layers, [clip('a', 'L1', 0, 100, 'y.mp4', { settings: { audio: { muted: true } }, offset: 5000 })], r3.next, 40);
  assert.equal(r4.actions.length, 1);
});

test('repeating clips restart on each occurrence', () => {
  const DAY = 86400000;
  const layers = [{ id: 'L1', sourceName: 'Video' }];
  const base = new Date(2026, 10, 1, 20).getTime();
  const clips = [clip('a', 'L1', base, 3600000, 'show.mp4', { repeat: { type: 'daily' } })];
  const r1 = diffActive(layers, clips, {}, base + 10);
  assert.equal(r1.actions[0].occ.index, 0);
  const r2 = diffActive(layers, clips, r1.next, base + DAY + 10);
  assert.equal(r2.actions.length, 1);
  assert.equal(r2.actions[0].occ.index, 1);
});

test('sequence instances resolve to the next episode per occurrence', () => {
  const files = [
    { path: 'D:\\Show\\S1\\E2.mp4', name: 'E2.mp4', type: 'video' },
    { path: 'D:\\Show\\S1\\E1.mp4', name: 'E1.mp4', type: 'video' },
    { path: 'D:\\Other\\x.mp4', name: 'x.mp4', type: 'video' },
  ];
  const c = clip('s', 'L1', 0, 100, undefined, { media: { mode: 'sequence', path: 'D:\\Show', name: 'Show', type: 'folder' }, repeat: { type: 'daily' } });
  assert.equal(resolveMedia({ clip: c, index: 0 }, files).name, 'E1.mp4');
  assert.equal(resolveMedia({ clip: c, index: 1 }, files).name, 'E2.mp4');
  assert.equal(resolveMedia({ clip: c, index: 2 }, files).name, 'E1.mp4');
});

test('pruneSchedule drops finished clips but keeps open-ended series', () => {
  const now = 10 * PAST_RETENTION_MS;
  const sched = {
    layers: [],
    clips: [
      clip('old', 'L1', 0, 10),
      clip('keep', 'L1', now - PAST_RETENTION_MS, 20),
      clip('future', 'L1', now + 5, 5),
      clip('series', 'L1', 0, 10, undefined, { repeat: { type: 'daily' } }),
    ],
  };
  assert.deepEqual(pruneSchedule(sched, now).clips.map((c) => c.id), ['keep', 'future', 'series']);
});

test('text and show instances start without a media file', () => {
  const layers = [{ id: 'T', sourceName: 'Title', inputKind: 'text_gdiplus_v3' }, { id: 'C', sourceName: 'Cam', inputKind: 'dshow_input' }];
  const clips = [
    { id: 't1', kind: 'text', layerId: 'T', start: 0, duration: 100, text: { text: 'Hello' }, repeat: { type: 'none' } },
    { id: 's1', kind: 'show', layerId: 'C', start: 0, duration: 100, repeat: { type: 'none' } },
  ];
  const r = diffActive(layers, clips, {}, 10, []);
  assert.deepEqual(r.actions.map((a) => [a.type, a.clip?.kind]), [['start', 'text'], ['start', 'show']]);
  assert.equal(r.actions[0].media, null);
  // editing the text re-applies it
  const r2 = diffActive(layers, [{ ...clips[0], text: { text: 'Bye' } }, clips[1]], r.next, 20, []);
  assert.equal(r2.actions.length, 1);
});

test('video block: each programme part / commercial is its own start, with resume seek', async () => {
  const MIN = 60_000;
  const { planVideo } = await import('../shared/video-plan.js');
  const sep = String.fromCharCode(92);
  const p = (...parts) => parts.join(sep);
  const files = [
    { path: p('C:', 'TV', 'E1.mp4'), name: 'E1.mp4', type: 'video', duration: 20 * MIN },
    { path: p('C:', 'Ads', 'A1.mp4'), name: 'A1.mp4', type: 'video', duration: MIN },
  ];
  const layers = [{ id: 'L1', sourceName: 'Video' }];
  const v = { id: 'v', layerId: 'L1', kind: 'video', start: 0, duration: 30 * MIN, video: { folder: p('C:', 'TV'), adsFolder: p('C:', 'Ads'), commercials: 'within_only', breaks: 1 } };
  const plan = planVideo(v, 0, files);
  const r1 = diffActive(layers, [v], {}, 1000, files);
  assert.equal(r1.actions[0].media.name, 'E1.mp4');
  const r2 = diffActive(layers, [v], r1.next, 10 * MIN + 1000, files);
  assert.equal(r2.actions[0].media.role, 'ad');
  const resume = plan.segments.find((s) => s.role === 'program' && s.seek > 0);
  const r3 = diffActive(layers, [v], r2.next, resume.start + 500, files);
  assert.equal(r3.actions[0].media.seek, 10 * MIN);
  assert.equal(r3.actions[0].late, 500);
});

test('pruneSchedule keeps a counted series that still has airings to come', () => {
  const start = new Date(2026, 10, 1, 20).getTime();
  const clips = [clip('d', 'L1', start, 1000, undefined, { repeat: { type: 'daily', count: 30 } }), clip('w', 'L1', start, 1000, undefined, { repeat: { type: 'weekly', count: 4 } })];
  const on = (day) => pruneSchedule({ layers: [], clips }, new Date(2026, 10, day).getTime()).clips.map((c) => c.id);
  assert.deepEqual(on(5), ['d', 'w']);
  assert.deepEqual(on(25), ['d']);
  assert.deepEqual(on(40), []);
});

test('the parts of a split random card play the same file', () => {
  const files = Array.from({ length: 50 }, (_, i) => ({ path: `/m/${i}.mp4`, name: `${i}.mp4`, type: 'video' }));
  const random = (id, extra) => clip(id, 'L1', 0, 100, undefined, { media: { mode: 'random', path: '/m', type: 'folder' }, ...extra });
  const file = (c, index) => resolveMedia({ clip: c, index, start: 0 }, files).name;
  const indexes = [0, 1, 2, 3, 4];
  const whole = indexes.map((i) => file(random('a'), i));
  assert.deepEqual(indexes.map((i) => file(random('b', { seedId: 'a' }), i)), whole);
  assert.notDeepEqual(indexes.map((i) => file(random('b'), i)), whole);
});

// A scheduler on one browser layer whose loads fail while `obs.broken` is set.
function failing() {
  const tries = [];
  const obs = {
    connected: true, broken: true, isMediaKind: () => false,
    async loadBrowser(name, browser) { tries.push(browser.url); if (obs.broken) throw new Error('nope'); },
    async applyAudio() {}, async applyFilters() {}, async applyTransform() {}, async setItemEnabled() {},
  };
  const web = (url) => ({ id: 'w', layerId: 'L1', kind: 'browser', start: 0, duration: 1e6, browser: { url } });
  const schedule = { layers: [{ id: 'L1', sourceName: 'Web', inputKind: 'browser_source', sceneItemId: 1 }], clips: [web('one')] };
  const errors = [];
  const s = new Scheduler({ obs, getSchedule: () => schedule, getScene: () => 'S', log: { info() {}, warn() {}, error: (m) => errors.push(m) } });
  return { s, obs, schedule, web, tries, errors };
}

test('a start that fails is retried every 5 s, not on every tick', async () => {
  const { s, obs, tries, errors } = failing();
  for (let t = 0; t < 5000; t += 100) await s.tick(t);
  assert.equal(tries.length, 1);
  assert.equal(errors.length, 1);
  await s.tick(5000);
  assert.equal(tries.length, 2);
  obs.broken = false;
  await s.tick(5100);
  assert.equal(tries.length, 2);
  await s.tick(10000);
  await s.tick(20000);
  assert.equal(tries.length, 3, 'it worked, so it is not sent again');
  assert.ok(s.activeState().L1);
});

test('a changed card, or a reset, is tried at once after a failure', async () => {
  const { s, schedule, web, tries } = failing();
  await s.tick(0);
  schedule.clips = [web('two')];
  await s.tick(100);
  await s.tick(200);
  assert.deepEqual(tries, ['one', 'two']);
  s.reset();
  await s.tick(300);
  assert.deepEqual(tries, ['one', 'two', 'two']);
});

test('what was sent before a reset() in the middle of a tick is sent again', async () => {
  const { s, obs, tries } = failing();
  obs.broken = false;
  obs.applyAudio = async () => { if (tries.length === 1) s.reset(); };
  await s.tick(0);
  await s.tick(100);
  await s.tick(200);
  assert.equal(tries.length, 2);
});
