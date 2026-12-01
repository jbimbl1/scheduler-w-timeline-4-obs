// End-to-end playout of an MPV playlist run through the real Scheduler with a
// simulated mpv source that needs `loadMs` to resolve each URL before it
// plays. Checks that no song is cut off before its end, that songs play in
// order and from their start (no catch-up seek), and that edits mid-song
// still switch at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Scheduler } from '../server/scheduler.js';
import { expandMpvPlaylist } from '../shared/mpv-playlist.js';

const S = 1000;
const layer = { id: 'L1', sourceName: 'mpv', sceneItemId: 1, inputKind: 'obs_mpv_source' };

// Fake OBS whose mpv source opens a URL in `loadMs`, then plays `lengths[url]`.
function fakeMpvObs(lengths, loadMs, { reportDuration = true } = {}) {
  const obs = {
    connected: true,
    clock: 0,
    playing: null,          // { url, loadedAt }
    log: [],                // { url, loadedAt, cutAt, playedMs, length }
    isMediaKind: (k) => /mpv|ffmpeg|vlc/.test(k || ''),
    async loadMpv(name, kind, mpv) { obs.finish(); obs.playing = { url: mpv.url, loadedAt: obs.clock }; },
    async stopMedia() { obs.finish(); },
    async setItemEnabled() {}, async clearFilters() {}, async applyAudio() {}, async applyFilters() {}, async applyTransform() {},
    async seekWhenPlaying() { obs.seeks = (obs.seeks || 0) + 1; return true; },
    async mediaStatus() {
      const p = obs.playing;
      if (!p) return { mediaState: 'OBS_MEDIA_STATE_NONE' };
      const t = obs.clock - p.loadedAt;
      const len = lengths[p.url];
      if (t < loadMs) return { mediaState: 'OBS_MEDIA_STATE_OPENING', mediaCursor: 0, mediaDuration: -1 };
      if (t - loadMs >= len) return { mediaState: 'OBS_MEDIA_STATE_ENDED', mediaCursor: len, mediaDuration: len };
      return { mediaState: 'OBS_MEDIA_STATE_PLAYING', mediaCursor: t - loadMs, mediaDuration: reportDuration ? len : -1 };
    },
    finish() {
      const p = obs.playing;
      if (!p) return;
      const playedMs = Math.max(0, Math.min(lengths[p.url], obs.clock - p.loadedAt - loadMs));
      obs.log.push({ url: p.url, loadedAt: p.loadedAt, cutAt: obs.clock, playedMs, length: lengths[p.url] });
      obs.playing = null;
    },
  };
  return obs;
}

const quiet = { info() {}, warn() {}, error() {} };
let n = 0;
const id = (p = 'c') => `${p}_${++n}`;

function playlistCards(items, loadPadSec = 5) {
  return expandMpvPlaylist({ id: 'd', kind: 'mpv', layerId: 'L1', start: 10 * S, duration: 1, offset: 0, name: 'P', repeat: { type: 'none' }, settings: {},
    mpv: { kind: 'playlist', split: true, quality: '1080', loadPadSec, items } }, id);
}

async function run(clips, obs, until, step = 100) {
  const s = new Scheduler({ obs, getSchedule: () => ({ layers: [layer], clips }), getScene: () => 'S', log: quiet });
  for (let t = 0; t <= until; t += step) { obs.clock = t; await s.tick(t); }
  return s;
}

const items = [
  { url: 'u1', title: 'One', artist: 'A', duration: 30 * S },
  { url: 'u2', title: 'Two', artist: 'B', duration: 20 * S },
  { url: 'u3', title: 'Three', artist: 'C', duration: 25 * S },
];
const lengths = { u1: 30 * S, u2: 20 * S, u3: 25 * S };

for (const loadMs of [1500, 4000, 6000, 9000]) {
  test(`playlist playout with ${loadMs / 1000} s mpv load time: every song plays to its end, in order, from the start`, async () => {
    const obs = fakeMpvObs(lengths, loadMs);
    await run(playlistCards(items, 5), obs, 140 * S);
    assert.deepEqual(obs.log.map((l) => l.url), ['u1', 'u2', 'u3']);
    for (const l of obs.log) assert.equal(l.playedMs, l.length, `${l.url} was cut ${(l.length - l.playedMs) / 1000}s early`);
    assert.equal(obs.seeks || 0, 0, 'no catch-up seek into a song');
  });
}

test('length not reported by mpv (stream): still waits for the song while it plays', async () => {
  const obs = fakeMpvObs(lengths, 7000, { reportDuration: false });
  await run(playlistCards(items, 5), obs, 140 * S);
  for (const l of obs.log) assert.equal(l.playedMs, l.length, `${l.url} was cut early`);
});

test('the overrun is bounded: a load slower than twice the allowance cuts at card end + allowance', async () => {
  const obs = fakeMpvObs({ u1: 30 * S }, 15000);
  const cards = playlistCards([items[0]], 5);   // card 35 s, starts at 10 s → ends 45 s
  await run(cards, obs, 80 * S);
  assert.equal(obs.log.length, 1);
  assert.ok(obs.log[0].cutAt <= 45 * S + 5 * S + 200, `cut at ${obs.log[0].cutAt}`);
});

test('deleting the playing song mid-way switches at once (no waiting for it)', async () => {
  const obs = fakeMpvObs(lengths, 2000);
  let clips = playlistCards(items, 5);
  const s = new Scheduler({ obs, getSchedule: () => ({ layers: [layer], clips }), getScene: () => 'S', log: quiet });
  for (let t = 0; t <= 20 * S; t += 100) { obs.clock = t; await s.tick(t); }
  assert.equal(obs.playing?.url, 'u1');
  clips = clips.filter((c) => c.mpv.url !== 'u1');   // removed (the timeline would also close the gap; here u2 is not due yet)
  obs.clock = 20100; await s.tick(20100);
  assert.equal(obs.playing, null, 'stopped right away');
  assert.equal(obs.log.at(-1).cutAt, 20100);
});

test('old single MPV cards (no load allowance stored) also get the default overrun', async () => {
  const obs = fakeMpvObs({ x: 30 * S }, 3000);
  const clip = { id: 'old', kind: 'mpv', layerId: 'L1', start: 0, duration: 30 * S, offset: 0, name: 'old', repeat: { type: 'none' }, settings: {}, mpv: { url: 'x', quality: '1080' } };
  await run([clip], obs, 45 * S);
  assert.equal(obs.log[0].playedMs, 30 * S);
});

test('12-song run, every load slower than the allowance: still no song cut, drift stays bounded', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ url: `m${i}`, title: `S${i}`, artist: 'A', duration: (20 + i) * S }));
  const lens = Object.fromEntries(many.map((it) => [it.url, it.duration]));
  const obs = fakeMpvObs(lens, 8000);
  const cards = playlistCards(many, 5);
  const runEnd = cards.at(-1).start + cards.at(-1).duration;
  await run(cards, obs, runEnd + 70 * S);
  assert.deepEqual(obs.log.map((l) => l.url), many.map((it) => it.url));
  for (const l of obs.log) assert.equal(l.playedMs, l.length, `${l.url} cut early`);
  assert.ok(obs.log.at(-1).cutAt - runEnd <= 60 * S, 'drift within the 60 s cap');
});

test('12-song run with random 1–6 s loads: all songs complete, in order', async () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const many = Array.from({ length: 12 }, (_, i) => ({ url: `r${i}`, title: `S${i}`, artist: 'A', duration: Math.round((15 + rnd() * 30) * S) }));
  const lens = Object.fromEntries(many.map((it) => [it.url, it.duration]));
  const obs = fakeMpvObs(lens, 0);
  const loads = Object.fromEntries(many.map((it) => [it.url, Math.round((1 + rnd() * 5) * S)]));
  const base = obs.mediaStatus;
  obs.mediaStatus = async () => {   // per-song load time
    const p = obs.playing;
    if (p && obs.clock - p.loadedAt < loads[p.url]) return { mediaState: 'OBS_MEDIA_STATE_OPENING', mediaCursor: 0, mediaDuration: -1 };
    if (!p) return base();
    const t = obs.clock - p.loadedAt - loads[p.url], len = lens[p.url];
    return t >= len ? { mediaState: 'OBS_MEDIA_STATE_ENDED', mediaCursor: len, mediaDuration: len } : { mediaState: 'OBS_MEDIA_STATE_PLAYING', mediaCursor: t, mediaDuration: len };
  };
  obs.finish = () => {
    const p = obs.playing; if (!p) return;
    obs.log.push({ url: p.url, playedMs: Math.max(0, Math.min(lens[p.url], obs.clock - p.loadedAt - loads[p.url])), length: lens[p.url] });
    obs.playing = null;
  };
  const cards = playlistCards(many, 5);
  await run(cards, obs, cards.at(-1).start + cards.at(-1).duration + 20 * S);
  assert.deepEqual(obs.log.map((l) => l.url), many.map((it) => it.url));
  for (const l of obs.log) assert.equal(l.playedMs, l.length, `${l.url} cut early`);
});
