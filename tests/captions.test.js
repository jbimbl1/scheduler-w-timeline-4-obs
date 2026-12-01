import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  DEFAULT_CAPTIONS, cleanTitle, splitArtistTitle, describeFromName, planCaptionSequence,
  sanitizeCaptions, CaptionRunner,
} from '../server/captions.js';

test('cleanTitle strips the usual YouTube noise', () => {
  const cases = [
    ['Artist - Song (Official Music Video)', 'Artist - Song'],
    ['Artist - Song [Official Video] HD', 'Artist - Song'],
    ['Artist - Song (Official Audio) 4K', 'Artist - Song'],
    ['Artist - Song (Lyric Video)', 'Artist - Song'],
    ['Artist - Song | Official Video', 'Artist - Song'],
    ['Artist - Song (Visualizer)', 'Artist - Song'],
    ['Artist - Song (feat. Someone) (Official Video)', 'Artist - Song (feat. Someone)'],
    ['Artist - Song [1080p]', 'Artist - Song'],
    ['   Artist   -   Song   ', 'Artist - Song'],
    ['Artist - Song -', 'Artist - Song'],
  ];
  for (const [input, expected] of cases) assert.equal(cleanTitle(input), expected, input);
});

test('cleanTitle accepts a custom pattern list and ignores invalid ones', () => {
  assert.equal(cleanTitle('Song (Remix) HD', ['\\(remix\\)']), 'Song HD');
  assert.equal(cleanTitle('Song [bad', ['[unclosed']), 'Song [bad');
  assert.equal(cleanTitle('', DEFAULT_CAPTIONS.cleanupPatterns), '');
});

test('splitArtistTitle splits on the first dash with spaces', () => {
  assert.deepEqual(splitArtistTitle('Daft Punk - Get Lucky'), { artist: 'Daft Punk', title: 'Get Lucky' });
  assert.deepEqual(splitArtistTitle('Daft Punk – Get Lucky'), { artist: 'Daft Punk', title: 'Get Lucky' });
  assert.deepEqual(splitArtistTitle('A - B - C'), { artist: 'A', title: 'B - C' });
  assert.deepEqual(splitArtistTitle('Just a title'), { artist: '', title: 'Just a title' });
  assert.deepEqual(splitArtistTitle('Re-Education'), { artist: '', title: 'Re-Education' });
});

test('describeFromName cleans a file name and splits it', () => {
  assert.deepEqual(describeFromName('Daft Punk - Get Lucky (Official Video).mp4'), { artist: 'Daft Punk', title: 'Get Lucky' });
  assert.deepEqual(describeFromName('C:\\Music\\Intro.mkv'), { artist: '', title: 'Intro' });
});

const cfg = { ...DEFAULT_CAPTIONS, startDelaySec: 5, endOffsetSec: 30, holdSec: 8, gapSec: 3 };
const S = 1000;

test('planCaptionSequence: now then next at the start and again before the end', () => {
  const start = 100 * S, end = start + 240 * S;
  const ev = planCaptionSequence({ start, end, now: start, hasNext: true }, cfg);
  assert.deepEqual(ev.map((e) => [Math.round((e.at - start) / S), e.which, e.action]), [
    [5, 'now', 'show'], [13, 'now', 'hide'], [16, 'next', 'show'], [24, 'next', 'hide'],
    [210, 'now', 'show'], [218, 'now', 'hide'], [221, 'next', 'show'], [229, 'next', 'hide'],
  ]);
});

test('planCaptionSequence: no next info drops the next bug', () => {
  const start = 0, end = 240 * S;
  const ev = planCaptionSequence({ start, end, now: start, hasNext: false }, cfg);
  assert.deepEqual(ev.map((e) => [e.which, e.action]), [['now', 'show'], ['now', 'hide'], ['now', 'show'], ['now', 'hide']]);
  assert.equal(ev[2].at, end - 30 * S);
});

test('planCaptionSequence: short clips skip the end sequence, very short clips skip all', () => {
  // 50 s: start sequence ends at 24 s; end sequence would start at 20 s → overlaps → skipped
  assert.equal(planCaptionSequence({ start: 0, end: 50 * S, now: 0, hasNext: true }, cfg).length, 4);
  // 20 s: the start sequence would not finish before the end → nothing
  assert.equal(planCaptionSequence({ start: 0, end: 20 * S, now: 0, hasNext: true }, cfg).length, 0);
});

test('planCaptionSequence: joining late skips past events but keeps a pending hide', () => {
  const start = 0, end = 240 * S;
  // joined at 14 s: start "now" already over, "next" still to come
  const ev = planCaptionSequence({ start, end, now: 14 * S, hasNext: true }, cfg);
  assert.deepEqual(ev.slice(0, 2).map((e) => [e.which, e.action]), [['next', 'show'], ['next', 'hide']]);
  // joined in the middle of a "show": the matching hide is still emitted
  const ev2 = planCaptionSequence({ start, end, now: 7 * S, hasNext: true }, cfg);
  assert.deepEqual(ev2[0], { at: 13 * S, which: 'now', action: 'hide' });
});

test('sanitizeCaptions fills defaults and coerces types', () => {
  const c = sanitizeCaptions({ enabled: 'yes', holdSec: '6', layerIds: ['L1', 2], titleIndent: '2', cleanupPatterns: 'a\n\nb' });
  assert.equal(c.enabled, true);
  assert.equal(c.holdSec, 6);
  assert.deepEqual(c.layerIds, ['L1', '2']);
  assert.equal(c.titlePrefix, '  ');
  assert.deepEqual(c.cleanupPatterns, ['a', 'b']);
  assert.equal(c.titleSource, 'music_title');
  assert.equal(sanitizeCaptions(undefined).holdSec, DEFAULT_CAPTIONS.holdSec);
  assert.equal(sanitizeCaptions({ holdSec: -5 }).holdSec, DEFAULT_CAPTIONS.holdSec);
});

// Fake OBS bridge recording calls; items resolved from a fake scene.
function fakeObs() {
  const calls = [];
  return {
    calls,
    connected: true,
    async getSceneSources() {
      return [
        { sourceName: 'music_title', sceneItemId: 11 },
        { sourceName: 'music_subtitle', sceneItemId: 12 },
        { sourceName: 'now_next', sceneItemId: 13 },
        { sourceName: 'Media', sceneItemId: 1 },
      ];
    },
    async call(name, args) { calls.push([name, args]); },
    async setItemEnabled(scene, id, enabled) { calls.push(['SetSceneItemEnabled', { scene, id, enabled }]); },
  };
}

test('CaptionRunner shows now, hides, shows next, hides, only touching text and file', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const obs = fakeObs();
  const runner = new CaptionRunner({ obs, getScene: () => 'Scene', log: { warn() {}, info() {}, error() {} } });
  const c = { ...cfg, bugsFolder: 'C:\\bugs', titlePrefix: '    ' };
  const start = 0, end = 240 * S;
  runner.start({ layerId: 'L1', start, end, now: { artist: 'Daft Punk', title: 'Get Lucky' }, next: { artist: 'Queen', title: 'Flash' }, cfg: c, at: 0 });

  t.mock.timers.tick(5 * S + 1);
  await flush();
  const settings = (name) => obs.calls.filter(([n, a]) => n === 'SetInputSettings' && a.inputName === name).map(([, a]) => a.inputSettings);
  assert.deepEqual(settings('now_next'), [{ file: path.join('C:\\bugs', 'now.png') }]);
  assert.deepEqual(settings('music_title'), [{ text: '    Get Lucky' }]);
  assert.deepEqual(settings('music_subtitle'), [{ text: 'Daft Punk' }]);
  assert.ok(obs.calls.every(([n, a]) => n !== 'SetInputSettings' || a.overlay === true), 'overlay keeps font/colour');
  assert.deepEqual(obs.calls.filter(([n]) => n === 'SetSceneItemEnabled').map(([, a]) => [a.id, a.enabled]), [[13, true], [11, true], [12, true]]);

  obs.calls.length = 0;
  t.mock.timers.tick(8 * S);
  await flush();
  assert.deepEqual(obs.calls.filter(([n]) => n === 'SetSceneItemEnabled').map(([, a]) => a.enabled), [false, false, false]);

  obs.calls.length = 0;
  t.mock.timers.tick(3 * S);
  await flush();
  assert.deepEqual(settings('now_next'), [{ file: path.join('C:\\bugs', 'next.png') }]);
  assert.deepEqual(settings('music_title'), [{ text: '    Flash' }]);
  assert.deepEqual(settings('music_subtitle'), [{ text: 'Queen' }]);

  // stopping while visible hides everything and cancels the rest
  obs.calls.length = 0;
  await runner.stop('L1');
  assert.deepEqual(obs.calls.filter(([n]) => n === 'SetSceneItemEnabled').map(([, a]) => a.enabled), [false, false, false]);
  obs.calls.length = 0;
  t.mock.timers.tick(300 * S);
  await flush();
  assert.equal(obs.calls.length, 0);
});

test('CaptionRunner warns once and does nothing when a source is missing from the scene', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const obs = fakeObs();
  obs.getSceneSources = async () => [{ sourceName: 'Media', sceneItemId: 1 }];
  const warnings = [];
  const runner = new CaptionRunner({ obs, getScene: () => 'Scene', log: { warn: (m) => warnings.push(m), info() {}, error() {} } });
  runner.start({ layerId: 'L1', start: 0, end: 240 * S, now: { artist: '', title: 'X' }, next: null, cfg, at: 0 });
  t.mock.timers.tick(6 * S);
  await flush();
  t.mock.timers.tick(10 * S);
  await flush();
  assert.equal(obs.calls.filter(([n]) => n === 'SetInputSettings').length, 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /music_title/);
});

// Let pending promise chains settle (several microtask turns).
async function flush() {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}
