import test from 'node:test';
import assert from 'node:assert/strict';
import { expandMpvPlaylist, closePlaylistGaps, reorderPlaylistCard, playlistLength, mpvCardLength, loadPadMs, DEFAULT_LOAD_PAD_SEC, UNKNOWN_SONG_MS } from '../shared/mpv-playlist.js';
import { shouldLetFinish, FINISH_GRACE_MS } from '../server/scheduler.js';

let n = 0;
const id = (p = 'c') => `${p}_${++n}`;
const S = 1000;

const draft = (items, extra = {}) => ({
  id: 'draft', kind: 'mpv', layerId: 'L1', start: 100 * S, duration: 1, offset: 0, name: 'Hits',
  repeat: { type: 'none' }, settings: { audio: { volumeDb: -3 } },
  mpv: { url: 'https://www.youtube.com/playlist?list=X', kind: 'playlist', split: true, quality: '720', loadPadSec: 5, items, ...extra },
});

test('load allowance: default, clamped, added to each card', () => {
  assert.equal(loadPadMs({}), DEFAULT_LOAD_PAD_SEC * S);
  assert.equal(loadPadMs({ loadPadSec: 0 }), 0);
  assert.equal(loadPadMs({ loadPadSec: 999 }), 60 * S);
  assert.equal(mpvCardLength(200 * S, { loadPadSec: 5 }), 205 * S);
  assert.equal(mpvCardLength(null, { loadPadSec: 5 }), UNKNOWN_SONG_MS + 5 * S);
});

test('expandMpvPlaylist: one card per song, back to back, each with song + allowance', () => {
  const items = [
    { url: 'u1', title: 'Get Lucky', artist: 'Daft Punk', duration: 248 * S },
    { url: 'u2', title: 'Midnight City', artist: 'M83', duration: 243 * S },
    { url: '', title: 'broken' },
  ];
  const cards = expandMpvPlaylist(draft(items), id);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].start, 100 * S);
  assert.equal(cards[0].duration, 253 * S);
  assert.equal(cards[1].start, 353 * S);
  assert.equal(cards[1].duration, 248 * S);
  assert.equal(cards[0].name, 'Daft Punk - Get Lucky');
  assert.deepEqual(cards[0].mpv, { url: 'u1', title: 'Get Lucky', artist: 'Daft Punk', quality: '720', loop: false, shuffle: false, kind: 'video', entries: 1, duration: 248 * S, loadPadSec: 5, playlistTitle: '' });
  assert.equal(cards[0].playlistId, cards[1].playlistId);
  assert.notEqual(cards[0].id, cards[1].id);
  assert.deepEqual(cards[1].settings, { audio: { volumeDb: -3 } });
  assert.notEqual(cards[0].settings, cards[1].settings, 'settings are copied, not shared');
  assert.equal(playlistLength(items.slice(0, 2), { loadPadSec: 5 }), 501 * S);
});

const run = () => {
  const mk = (i, start, duration) => ({ id: `s${i}`, layerId: 'L1', playlistId: 'P', start, duration });
  return [mk(1, 0, 10), mk(2, 10, 20), mk(3, 30, 5), mk(4, 35, 10), { id: 'other', layerId: 'L1', start: 100, duration: 10 }];
};

test('closePlaylistGaps: removing a song pulls the later songs of that playlist back', () => {
  const clips = run();
  const removed = clips.splice(1, 1);
  closePlaylistGaps(clips, removed);
  assert.deepEqual(clips.map((c) => [c.id, c.start]), [['s1', 0], ['s3', 10], ['s4', 15], ['other', 100]]);
});

test('closePlaylistGaps: several removed at once', () => {
  const clips = run();
  const removed = [clips[0], clips[2]];
  const rest = clips.filter((c) => !removed.includes(c));
  closePlaylistGaps(rest, removed);
  assert.deepEqual(rest.map((c) => [c.id, c.start]), [['s2', 0], ['s4', 20], ['other', 100]]);
});

test('reorderPlaylistCard: dropping a song inside the run takes that slot and repacks', () => {
  const clips = run();
  const s1 = clips[0];
  s1.start = 33;   // dragged: its centre (38) falls after s3's centre (32.5), before s4's (40)
  assert.equal(reorderPlaylistCard(clips, s1, 0), true);
  const order = clips.filter((c) => c.playlistId).sort((a, b) => a.start - b.start).map((c) => [c.id, c.start]);
  assert.deepEqual(order, [['s2', 0], ['s3', 20], ['s1', 25], ['s4', 35]]);
});

test('reorderPlaylistCard: dropped outside the run does nothing', () => {
  const clips = run();
  clips[0].start = 500;
  assert.equal(reorderPlaylistCard(clips, clips[0], 0), false);
});

test('shouldLetFinish: mpv waits while opening / buffering / playing, up to its allowance', () => {
  const grace = 5000;
  assert.equal(shouldLetFinish({ mediaState: 'OBS_MEDIA_STATE_OPENING' }, 1000, grace, { stream: true }), true);
  assert.equal(shouldLetFinish({ mediaState: 'OBS_MEDIA_STATE_BUFFERING' }, 1000, grace, { stream: true }), true);
  // length unknown, still playing
  assert.equal(shouldLetFinish({ mediaState: 'OBS_MEDIA_STATE_PLAYING', mediaDuration: -1 }, 4000, grace, { stream: true }), true);
  // 4 s left of the song, 3 s past the card: still within the allowance
  assert.equal(shouldLetFinish({ mediaState: 'OBS_MEDIA_STATE_PLAYING', mediaCursor: 200000, mediaDuration: 204000 }, 3000, grace, { stream: true }), true);
  // card trimmed far shorter than the video → cut
  assert.equal(shouldLetFinish({ mediaState: 'OBS_MEDIA_STATE_PLAYING', mediaCursor: 10000, mediaDuration: 204000 }, 0, grace, { stream: true }), false);
  // ended, or past the allowance → move on
  assert.equal(shouldLetFinish({ mediaState: 'OBS_MEDIA_STATE_ENDED' }, 100, grace, { stream: true }), false);
  assert.equal(shouldLetFinish({ mediaState: 'OBS_MEDIA_STATE_PLAYING', mediaDuration: -1 }, grace + 1, grace, { stream: true }), false);
  // files keep the old behaviour
  assert.equal(shouldLetFinish({ mediaState: 'OBS_MEDIA_STATE_OPENING' }, 100), false);
  assert.equal(shouldLetFinish({ mediaState: 'OBS_MEDIA_STATE_PLAYING', mediaDuration: 0 }, 100), false);
  assert.equal(FINISH_GRACE_MS, 2000);
});

test('shouldLetFinish: a mid-card edit on an mpv stream switches right away', () => {
  assert.equal(shouldLetFinish({ mediaState: 'OBS_MEDIA_STATE_PLAYING', mediaDuration: -1 }, -60000, 5000, { stream: true }), false);
  assert.equal(shouldLetFinish({ mediaState: 'OBS_MEDIA_STATE_OPENING' }, -60000, 5000, { stream: true }), false);
});

test('MPV captions: an already split title is not split again', async () => {
  const { describeClip } = await import('../server/captions.js');
  assert.deepEqual(await describeClip({ kind: 'mpv', mpv: { url: 'u', title: 'Song - Remix', artist: 'Artist' } }), { artist: 'Artist', title: 'Song - Remix' });
  assert.deepEqual(await describeClip({ kind: 'mpv', mpv: { url: 'u', title: 'Daft Punk - Get Lucky (Official Video)', artist: 'Daft Punk' } }), { artist: 'Daft Punk', title: 'Get Lucky' });
  assert.deepEqual(await describeClip({ kind: 'mpv', mpv: { url: 'u', title: 'Daft Punk - Get Lucky' } }), { artist: 'Daft Punk', title: 'Get Lucky' });
});
