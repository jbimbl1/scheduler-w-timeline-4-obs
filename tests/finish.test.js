import test from 'node:test';
import assert from 'node:assert/strict';
import { Scheduler, shouldLetFinish, effectiveLate, FINISH_GRACE_MS, LATE_JOIN_MS } from '../server/scheduler.js';

const PLAYING = 'OBS_MEDIA_STATE_PLAYING';

test('shouldLetFinish: untrimmed media that is about to end is left alone, bounded by the grace', () => {
  assert.equal(shouldLetFinish({ mediaState: PLAYING, mediaCursor: 9300, mediaDuration: 10000 }, 0), true);
  // trimmed card: the file has much more to play → switch now
  assert.equal(shouldLetFinish({ mediaState: PLAYING, mediaCursor: 10000, mediaDuration: 60000 }, 0), false);
  // media already ended / stopped / unknown → switch now
  assert.equal(shouldLetFinish({ mediaState: 'OBS_MEDIA_STATE_ENDED', mediaCursor: 0, mediaDuration: 10000 }, 0), false);
  assert.equal(shouldLetFinish(null, 0), false);
  // waited long enough → switch even if OBS still reports playing
  assert.equal(shouldLetFinish({ mediaState: PLAYING, mediaCursor: 9300, mediaDuration: 10000 }, FINISH_GRACE_MS + 1), false);
});

test('effectiveLate ignores small lateness so the start of the next clip is not cut', () => {
  assert.equal(effectiveLate(0), 0);
  assert.equal(effectiveLate(700), 0);
  assert.equal(effectiveLate(LATE_JOIN_MS + 1), LATE_JOIN_MS + 1);
});

function fakeObs() {
  const calls = [];
  const obs = {
    connected: true,
    status: { mediaState: 'OBS_MEDIA_STATE_STOPPED', mediaCursor: 0, mediaDuration: 0 },
    calls,
    isMediaKind: (k) => (k || '').startsWith('ffmpeg_source'),
    async setItemEnabled(scene, id, on) { calls.push(['enable', id, on]); },
    async stopMedia(name) { calls.push(['stop', name]); },
    async clearFilters() {},
    async loadMedia(name, kind, path) { calls.push(['load', name, path]); },
    async applyAudio() {}, async applyFilters() {}, async applyTransform() {},
    async seekWhenPlaying() { calls.push(['seek']); return true; },
    async mediaStatus() { calls.push(['status']); return obs.status; },
  };
  return obs;
}

const layer = { id: 'L1', sourceName: 'Media', inputKind: 'ffmpeg_source', sceneItemId: 1 };
const media = (id, start, duration) => ({ id, layerId: 'L1', start, duration, kind: 'media', offset: 0, media: { mode: 'file', path: id + '.mp4', name: id + '.mp4', type: 'video' } });
const quiet = { info() {}, warn() {}, error() {} };

test('back-to-back clips: the first plays to its end before the second is loaded', async () => {
  const obs = fakeObs();
  const schedule = { layers: [layer], clips: [media('a', 0, 10000), media('b', 10000, 10000)] };
  const s = new Scheduler({ obs, getSchedule: () => schedule, getScene: () => 'Scene', log: quiet });
  await s.tick(5);
  assert.deepEqual(obs.calls.filter((c) => c[0] === 'load').map((c) => c[2]), ['a.mp4']);
  // a started ~700 ms late in OBS, so at the card boundary it still has 700 ms to go
  obs.status = { mediaState: PLAYING, mediaCursor: 9300, mediaDuration: 10000 };
  await s.tick(10000);
  await s.tick(10400);
  assert.deepEqual(obs.calls.filter((c) => c[0] === 'load').map((c) => c[2]), ['a.mp4'], 'b must wait while a is finishing');
  obs.status = { mediaState: 'OBS_MEDIA_STATE_ENDED', mediaCursor: 0, mediaDuration: 10000 };
  await s.tick(10700);
  assert.deepEqual(obs.calls.filter((c) => c[0] === 'load').map((c) => c[2]), ['a.mp4', 'b.mp4']);
  assert.equal(s.activeState().L1.startsWith('b:'), true);
});

test('a trimmed clip is switched exactly at its card end', async () => {
  const obs = fakeObs();
  const schedule = { layers: [layer], clips: [media('a', 0, 10000), media('b', 10000, 10000)] };
  const s = new Scheduler({ obs, getSchedule: () => schedule, getScene: () => 'Scene', log: quiet });
  await s.tick(5);
  obs.status = { mediaState: PLAYING, mediaCursor: 9800, mediaDuration: 60000 };
  await s.tick(10000);
  assert.deepEqual(obs.calls.filter((c) => c[0] === 'load').map((c) => c[2]), ['a.mp4', 'b.mp4']);
});

test('the last clip on a layer is stopped only after it finished (within the grace)', async () => {
  const obs = fakeObs();
  const schedule = { layers: [layer], clips: [media('a', 0, 10000)] };
  const s = new Scheduler({ obs, getSchedule: () => schedule, getScene: () => 'Scene', log: quiet });
  await s.tick(5);
  obs.status = { mediaState: PLAYING, mediaCursor: 9500, mediaDuration: 10000 };
  await s.tick(10000);
  assert.equal(obs.calls.some((c) => c[0] === 'enable' && c[2] === false), false);
  await s.tick(10000 + FINISH_GRACE_MS + 100);
  assert.equal(obs.calls.some((c) => c[0] === 'enable' && c[2] === false), true);
});

test('a layer with auto-hide off is left visible when its clip ends', async () => {
  const obs = fakeObs();
  const keep = { ...layer, id: 'L2', sourceName: 'Cam', sceneItemId: 2, inputKind: 'dshow_input', autoHide: false };
  const schedule = { layers: [keep], clips: [{ id: 'k', kind: 'show', layerId: 'L2', start: 0, duration: 1000, repeat: { type: 'none' } }] };
  const s = new Scheduler({ obs, getSchedule: () => schedule, getScene: () => 'Scene', log: quiet });
  await s.tick(5);
  assert.deepEqual(obs.calls.filter((c) => c[0] === 'enable'), [['enable', 2, true]]);
  await s.tick(5000);
  assert.deepEqual(obs.calls.filter((c) => c[0] === 'enable'), [['enable', 2, true]], 'never disabled');
  assert.equal(s.activeState().L2, null, 'but the layer is known idle');
});
