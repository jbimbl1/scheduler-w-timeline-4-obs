import test from 'node:test';
import assert from 'node:assert/strict';
import { episodeInfo, episodeLabel, episodeOrder } from '../shared/media-order.js';
import { planVideo } from '../shared/video-plan.js';

test('episodeInfo reads common naming styles', () => {
  const cases = [
    ['Show.S01E02.720p.mkv', 1, 2],
    ['show s1e2.mp4', 1, 2],
    ['Show - S01 E10 - Title.mp4', 1, 10],
    ['Show.S02.E03.mkv', 2, 3],
    ['Show 1x05 Title.avi', 1, 5],
    ['Show S01E01E02.mkv', 1, 1],
    ['Season 2\\03 - The Title.mkv', 2, 3],
    ['Season 2/Episode 7.mkv', 2, 7],
    ['Series 3/E04.mp4', 3, 4],
    ['Season 01 (2004)/Ep 12 Finale.mp4', 1, 12],
    ['Specials/01 - Christmas.mkv', 0, 1],
    ['Show S03E09/video.mkv', 3, 9],
  ];
  for (const [p, s, e] of cases) assert.deepEqual(episodeInfo(p), { season: s, episode: e }, p);
  assert.equal(episodeInfo('Movie (2019) 1080p.mkv'), null);
  assert.equal(episodeInfo('Extras/Behind the scenes.mkv'), null);
  assert.equal(episodeLabel('Season 1/3 - x.mkv'), 'S01E03');
});

const v = (rel, root = 'C:\\TV\\Show') => ({ path: `${root}\\${rel}`, name: rel.split(/[\\/]/).pop(), type: 'video', duration: 20 * 60_000 });

test('episodeOrder sorts across season folders by number, specials and unnumbered last', () => {
  // natural path order would put "Season 10" after "Season 1", "Pilot" names first, etc.
  const files = [
    v('Extras\\Bloopers.mkv'),
    v('Season 1\\Show S01E10.mkv'),
    v('Season 1\\Show S01E02.mkv'),
    v('Season 10\\Show S10E01.mkv'),
    v('Season 2\\Show S02E01.mkv'),
    v('Specials\\Show S00E01.mkv'),
    v('A pilot S01E01.mkv'),
  ];
  const names = episodeOrder(files, 'C:\\TV\\Show').map((f) => f.name);
  assert.deepEqual(names, ['A pilot S01E01.mkv', 'Show S01E02.mkv', 'Show S01E10.mkv', 'Show S02E01.mkv', 'Show S10E01.mkv', 'Show S00E01.mkv', 'Bloopers.mkv']);
});

test('Sequence folder instances play in episode order; Random keeps folder order', async () => {
  const { instanceFiles, folderFiles, pickForOccurrence } = await import('../shared/media-order.js');
  const files = [
    v('Season 10\\Show S10E01.mkv'),
    v('Season 2\\Show S02E01.mkv'),
    v('Season 1\\Show S01E02.mkv'),
    v('Season 1\\Pilot S01E01.mkv'),
  ];
  const seq = { mode: 'sequence', path: 'C:\\TV\\Show', startIndex: 0 };
  const picks = [0, 1, 2, 3].map((i) => pickForOccurrence(instanceFiles(files, seq), seq, i).name);
  assert.deepEqual(picks, ['Pilot S01E01.mkv', 'Show S01E02.mkv', 'Show S02E01.mkv', 'Show S10E01.mkv']);
  const rnd = { mode: 'random', path: 'C:\\TV\\Show' };
  assert.equal(instanceFiles(files, rnd), folderFiles(files, rnd.path, ['video', 'audio', 'image']));
});

test('video instance plays episodes in order through season folders', () => {
  const files = [
    v('Season 2\\Show S02E01.mkv'),
    v('Season 1\\Show S01E02.mkv'),
    v('Season 1\\Show S01E01.mkv'),
  ];
  const clip = { id: 'tv1', kind: 'video', start: 0, duration: 30 * 60_000, video: { folder: 'C:\\TV\\Show', commercials: 'none' } };
  const played = [0, 1, 2, 3].map((i) => planVideo(clip, i, files));
  assert.deepEqual(played.map((p) => p.episodeLabel), ['S01E01', 'S01E02', 'S02E01', 'S01E01']);
});
